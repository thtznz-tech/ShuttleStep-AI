import {
  ANKLE_INVERSION_WARN_DEG,
  type AnomalyFlag,
  type CalibratedSample,
  type ClassifierMode,
  type CustomMLModel,
  type FootSide,
  type FootworkClass,
  type FootworkEvent,
  type Handedness,
} from "@/types/badminton";
import { extractEventFeaturesFromWindow, type EventWindowMetrics } from "./features";
import { predictWithCustomModel } from "./mlClassifier";

export function classifyPhysicsRule(
  metrics: EventWindowMetrics
): { footworkClass: FootworkClass; confidence: number } {
  const maxPeakG = Math.max(metrics.domPeakG, metrics.nonDomPeakG);

  // 1. 後場起跳／剪刀腳: clear bilateral air time + strong landing + mid-air yaw rotation
  if (
    metrics.bilateralAirTimeMs >= 130 ||
    (metrics.bilateralAirTimeMs >= 95 && metrics.midAirYawDeg >= 38 && maxPeakG >= 6.0)
  ) {
    return {
      footworkClass: "jump_scissor",
      confidence: Math.min(0.95, 0.72 + (metrics.bilateralAirTimeMs - 90) / 400),
    };
  }

  // 2. 弓箭步煞車: strong dominant-leg braking impact, high ratio over non-dominant, heel strike
  if (
    metrics.domPeakG >= 5.0 &&
    (metrics.peakGRatio >= 1.42 || metrics.domPitchMaxDeg >= 12.5) &&
    metrics.domIsLeading === 1
  ) {
    return {
      footworkClass: "lunge",
      confidence: Math.min(0.94, 0.74 + (metrics.domPeakG - 5.0) / 20),
    };
  }

  // 3. 啟動步: bilateral landing (including slightly late split steps up to 85ms when preceded by clear bilateral hop)
  if (
    maxPeakG >= 2.2 &&
    metrics.peakGRatio < 1.78 &&
    (metrics.bilateralDeltaTMs <= 55 ||
      (metrics.bilateralDeltaTMs <= 85 &&
        Math.max(metrics.domAirTimeMs, metrics.nonDomAirTimeMs) >= 30))
  ) {
    return {
      footworkClass: "split_step",
      confidence: Math.min(0.95, Math.max(0.68, 0.88 - metrics.bilateralDeltaTMs / 250)),
    };
  }

  // 4. 交叉步: noticeable yaw angular velocity & hip rotation without high bilateral jump
  if (
    Math.max(metrics.domYawRateAbsMaxDps, metrics.nonDomYawRateAbsMaxDps) >= 330 ||
    metrics.midAirYawDeg >= 34
  ) {
    return {
      footworkClass: "crossover",
      confidence: Math.min(0.91, 0.68 + metrics.midAirYawDeg / 180),
    };
  }

  // 5. 並步／墊步: rhythmic low-yaw lateral/linear transition
  return {
    footworkClass: "chasse",
    confidence: 0.76,
  };
}

export function evaluateAnomalyFlags(
  cls: FootworkClass,
  metrics: EventWindowMetrics
): AnomalyFlag[] {
  const flags: AnomalyFlag[] = [];
  const maxRoll = Math.max(metrics.domRollAbsMaxDeg, metrics.nonDomRollAbsMaxDeg);

  if (cls === "split_step" && metrics.bilateralDeltaTMs > 38) {
    flags.push("late_split_step");
  }
  if (maxRoll >= ANKLE_INVERSION_WARN_DEG && Math.max(metrics.domPeakG, metrics.nonDomPeakG) >= 2.35) {
    flags.push("high_ankle_roll");
  }
  if (cls === "lunge" && (metrics.domPeakG >= 8.2 || metrics.domPitchMaxDeg >= 24)) {
    flags.push("hard_heel_impact");
  }
  if (
    cls === "split_step" &&
    Math.abs(metrics.leftPeakG - metrics.rightPeakG) /
      Math.max(1.0, (metrics.leftPeakG + metrics.rightPeakG) / 2) >
      0.3
  ) {
    flags.push("asymmetric_landing");
  }
  if (cls === "jump_scissor" && metrics.domPeakG >= 9.0) {
    flags.push("low_jump_control");
  }

  return flags;
}

interface FootTriggerState {
  bootSamples: number;
  magWindow: number[];
  baseG: number;
  rearmed: boolean;
  quietCount: number;
  prevDynG: number;
  lastSampleTMs: number | null;
  lastFootEventTMs: number;
  blankSamples: number;
}

function createFootTriggerState(): FootTriggerState {
  return {
    bootSamples: 0,
    magWindow: [],
    baseG: 1.0,
    rearmed: true,
    quietCount: 0,
    prevDynG: 0,
    lastSampleTMs: null,
    lastFootEventTMs: -Infinity,
    blankSamples: 0,
  };
}

function medianOfArray(arr: number[]): number {
  if (arr.length === 0) return 1.0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 !== 0
    ? sorted[mid]
    : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

export class FootworkAnalyzer {
  private handedness: Handedness;
  private mode: ClassifierMode = "physics";
  private customModel: CustomMLModel | null = null;
  private leftHistory: CalibratedSample[] = [];
  private rightHistory: CalibratedSample[] = [];
  private leftTrigger: FootTriggerState = createFootTriggerState();
  private rightTrigger: FootTriggerState = createFootTriggerState();
  private lastEventWallIndex = -1000;
  private sampleTickCounter = 0;
  private lastPeakTMs = -Infinity;
  private eventCounter = 0;

  // 5-Gate Court-Match Biomechanical Thresholds:
  // 1) Dynamic impulse above unconditional rolling-median baseline >= 1.48g (peak >= 2.42g)
  // 2) Multi-sample impulse area >= 0.036 g*s (>= 3 samples >= 1.75g)
  // 3) Peak swing/landing angular velocity >= 76 deg/s
  // 4) Symmetric turnaround vector angular excursion >= 7.2 deg AND directional coherence >= 0.40
  //    (eliminates seated leg bouncing 抖腳, desk knocks, and RF/EMI oscillation by phase orthogonality)
  // 5) Schmitt hysteresis recovery (< +0.48g dynamic for >= 4 samples) + per-foot clock jump immunity
  private readonly triggerDynG = 1.48;
  private readonly sustainDynG = 0.62;
  private readonly rearmDynG = 0.48;
  private readonly minPeakAccG = 2.42;
  private readonly minImpulseAreaGs = 0.036;
  private readonly minCourtGyroDps = 76.0;
  private readonly minNetExcursionDeg = 7.2;
  private readonly minDirectionalCoherence = 0.48;
  private readonly refractoryMs = 340;
  private readonly windowBeforeMs = 260;
  private readonly windowAfterMs = 165;
  private pendingTriggerTMs: number | null = null;
  private pendingTriggerFoot: FootSide | null = null;

  constructor(handedness: Handedness = "right") {
    this.handedness = handedness;
  }

  setHandedness(handedness: Handedness): void {
    this.handedness = handedness;
  }

  setMode(mode: ClassifierMode): void {
    if (mode === "custom_ml" && !this.customModel) {
      this.mode = "physics";
      return;
    }
    this.mode = mode;
  }

  getMode(): ClassifierMode {
    return this.mode;
  }

  setCustomModel(model: CustomMLModel | null): void {
    this.customModel = model;
    if (!model && this.mode === "custom_ml") {
      this.mode = "physics";
    }
  }

  reset(): void {
    this.leftHistory = [];
    this.rightHistory = [];
    this.leftTrigger = createFootTriggerState();
    this.rightTrigger = createFootTriggerState();
    this.lastEventWallIndex = -1000;
    this.sampleTickCounter = 0;
    this.lastPeakTMs = -Infinity;
    this.eventCounter = 0;
    this.pendingTriggerTMs = null;
    this.pendingTriggerFoot = null;
  }

  pushSample(sample: CalibratedSample): FootworkEvent | null {
    this.sampleTickCounter++;
    const isLeft = sample.foot === "left";
    const st = isLeft ? this.leftTrigger : this.rightTrigger;
    const hist = isLeft ? this.leftHistory : this.rightHistory;

    // 1. Per-foot monotonic clock & SYNC_BEACON / watchdog reboot jump protection
    if (st.lastSampleTMs !== null) {
      const dt = sample.tMs - st.lastSampleTMs;
      if (dt < -20 || dt > 1500) {
        hist.length = 0;
        st.magWindow = [];
        st.rearmed = false;
        st.quietCount = 0;
        st.prevDynG = 0;
        st.blankSamples = 22;
        st.lastFootEventTMs = -Infinity;
        if (this.pendingTriggerFoot === sample.foot) {
          this.pendingTriggerTMs = null;
          this.pendingTriggerFoot = null;
        }
      }
    }
    st.lastSampleTMs = sample.tMs;

    // 2. Hardware scale-transition or I2C bus-fault blanking
    if (sample.busFault || sample.scaleBlanking) {
      st.blankSamples = Math.max(st.blankSamples, 22);
      st.rearmed = false;
      st.quietCount = 0;
      st.prevDynG = 0;
      if (this.pendingTriggerFoot === sample.foot) {
        this.pendingTriggerTMs = null;
        this.pendingTriggerFoot = null;
      }
      return null;
    }

    hist.push(sample);
    if (hist.length > 240) hist.shift();
    st.bootSamples++;

    // 3. Unconditional 45-sample rolling-median gravity baseline (never locks out!)
    st.magWindow.push(sample.accMagG);
    if (st.magWindow.length > 45) st.magWindow.shift();
    if (st.magWindow.length >= 9) {
      const med = medianOfArray(st.magWindow);
      st.baseG = Math.max(0.85, Math.min(1.22, med));
    }

    // Allow initial 240ms (24 samples, matching AHRS ZUPT window) stream settling on port open before arming triggers
    if (st.bootSamples < 24) {
      st.prevDynG = 0;
      return null;
    }

    if (st.blankSamples > 0) {
      st.blankSamples--;
      st.prevDynG = 0;
      return null;
    }

    const dynG = sample.accMagG - st.baseG;

    // 4. Schmitt-trigger hysteresis recovery (< +0.48g dynamic for >= 4 samples)
    if (!st.rearmed) {
      if (dynG < this.rearmDynG) {
        st.quietCount++;
        if (st.quietCount >= 4) {
          st.rearmed = true;
        }
      } else {
        st.quietCount = 0;
      }
    }

    const otherSt = isLeft ? this.rightTrigger : this.leftTrigger;
    const clocksSynced =
      otherSt.lastSampleTMs !== null &&
      Math.abs(sample.tMs - otherSt.lastSampleTMs) <= 2000;
    const refractoryClear =
      sample.tMs - st.lastFootEventTMs >= this.refractoryMs &&
      (!clocksSynced || sample.tMs - otherSt.lastFootEventTMs >= this.refractoryMs);

    // 5. Trigger pending window on sustained (>=2 sample) dynamic impact when non-stationary
    if (
      this.pendingTriggerTMs === null &&
      !sample.isStationary &&
      st.rearmed &&
      dynG >= this.triggerDynG &&
      st.prevDynG >= this.sustainDynG &&
      refractoryClear
    ) {
      this.pendingTriggerTMs = sample.tMs;
      this.pendingTriggerFoot = sample.foot;
      st.rearmed = false;
      st.quietCount = 0;
    }

    st.prevDynG = dynG;

    // Finalize event once the TRIGGERING foot's clock advances by windowAfterMs
    if (
      this.pendingTriggerTMs !== null &&
      sample.foot === this.pendingTriggerFoot &&
      sample.tMs >= this.pendingTriggerTMs + this.windowAfterMs
    ) {
      const centerTMs = this.pendingTriggerTMs;
      const trigFoot = this.pendingTriggerFoot;
      this.pendingTriggerTMs = null;
      this.pendingTriggerFoot = null;
      return this.finalizeWindow(centerTMs, trigFoot);
    }

    return null;
  }

  flush(): FootworkEvent | null {
    if (this.pendingTriggerTMs === null || this.pendingTriggerFoot === null) {
      return null;
    }
    const centerTMs = this.pendingTriggerTMs;
    const trigFoot = this.pendingTriggerFoot;
    this.pendingTriggerTMs = null;
    this.pendingTriggerFoot = null;
    return this.finalizeWindow(centerTMs, trigFoot);
  }

  private validateFootKinematics(
    win: CalibratedSample[],
    centerTMs: number
  ): {
    valid: boolean;
    peakG: number;
    minG: number;
    maxGyroDps: number;
    impulseAreaGs: number;
    netExcursionDeg: number;
    coherence: number;
  } {
    if (win.length < 4) {
      return {
        valid: false,
        peakG: 0,
        minG: 1,
        maxGyroDps: 0,
        impulseAreaGs: 0,
        netExcursionDeg: 0,
        coherence: 0,
      };
    }

    let peakG = 0;
    let peakIdx = 0;
    let minG = Infinity;
    let maxGyroDps = 0;
    let highCount = 0;
    let impulseAreaGs = 0;
    let signFlips = 0;
    let diffSteps = 0;
    let prevDiff = 0;

    for (let i = 0; i < win.length; i++) {
      const s = win[i];
      if (s.busFault || s.scaleBlanking) {
        return {
          valid: false,
          peakG: 0,
          minG: 1,
          maxGyroDps: 0,
          impulseAreaGs: 0,
          netExcursionDeg: 0,
          coherence: 0,
        };
      }
      if (Math.abs(s.tMs - centerTMs) <= 115 && s.accMagG > peakG) {
        peakG = s.accMagG;
        peakIdx = i;
      }
      if (s.accMagG < minG) minG = s.accMagG;
      if (s.gyroMagDps > maxGyroDps) maxGyroDps = s.gyroMagDps;
      if (s.accMagG >= 1.75) highCount++;

      const dtSec =
        i > 0
          ? Math.max(0.005, Math.min(0.04, (s.tMs - win[i - 1].tMs) / 1000))
          : 0.01;
      if (s.accMagG > 1.22) {
        impulseAreaGs += (s.accMagG - 1.22) * dtSec;
      }

      if (i > 0) {
        const diff = s.accMagG - win[i - 1].accMagG;
        if (Math.abs(diff) > 0.45 && Math.abs(prevDiff) > 0.45) {
          diffSteps++;
          if (diff * prevDiff < 0) signFlips++;
        }
        if (Math.abs(diff) > 0.2) prevDiff = diff;
      }
    }

    // Strictly symmetric turnaround window [peakTMs - R, peakTMs + R] around peakTMs!
    // By trigonometric symmetry sin(pi/2 + 2*pi*f*R) == sin(pi/2 - 2*pi*f*R), ANY harmonic oscillation
    // (seated leg bouncing 抖腳 at any frequency/force, desk knock, EMI) integrates to ~0 net excursion!
    const peakTMs = win[peakIdx].tMs;
    const preSpanMs = peakTMs - win[0].tMs;
    const postSpanMs = win[win.length - 1].tMs - peakTMs;
    const symRadiusMs = Math.min(120, preSpanMs, postSpanMs);
    if (symRadiusMs < 40) {
      return {
        valid: false,
        peakG,
        minG,
        maxGyroDps,
        impulseAreaGs,
        netExcursionDeg: 0,
        coherence: 0,
      };
    }

    let preIx = 0, preIy = 0, preIz = 0;
    let postIx = 0, postIy = 0, postIz = 0;
    let pathDeg = 0;
    let prevTurnTMs: number | null = null;

    for (const s of win) {
      if (s.tMs >= peakTMs - symRadiusMs && s.tMs <= peakTMs + symRadiusMs) {
        const dtSec =
          prevTurnTMs !== null
            ? Math.max(0.005, Math.min(0.04, (s.tMs - prevTurnTMs) / 1000))
            : 0.01;
        prevTurnTMs = s.tMs;
        if (s.tMs < peakTMs) {
          preIx += s.gxDps * dtSec;
          preIy += s.gyDps * dtSec;
          preIz += s.gzDps * dtSec;
        } else if (s.tMs > peakTMs) {
          postIx += s.gxDps * dtSec;
          postIy += s.gyDps * dtSec;
          postIz += s.gzDps * dtSec;
        } else {
          // Split exact peak sample evenly between pre and post halves
          preIx += 0.5 * s.gxDps * dtSec;
          preIy += 0.5 * s.gyDps * dtSec;
          preIz += 0.5 * s.gzDps * dtSec;
          postIx += 0.5 * s.gxDps * dtSec;
          postIy += 0.5 * s.gyDps * dtSec;
          postIz += 0.5 * s.gzDps * dtSec;
        }
        pathDeg += s.gyroMagDps * dtSec;
      }
    }

    const ix = preIx + postIx;
    const iy = preIy + postIy;
    const iz = preIz + postIz;
    const preNorm = Math.hypot(preIx, preIy, preIz);
    const postNorm = Math.hypot(postIx, postIy, postIz);
    const preDotPost = preIx * postIx + preIy * postIy + preIz * postIz;
    // Elastic harmonic bounce (seated 抖腳): angular velocity reverses strongly right across peak acceleration,
    // unlike an inelastic court landing where the shoe plants on the floor without immediate reverse rebound.
    const isElasticBounce =
      preNorm > 1.2 &&
      postNorm > 0.35 * preNorm &&
      preDotPost < -0.25 * preNorm * postNorm;

    const netExcursionDeg = Math.hypot(ix, iy, iz);
    const coherence = netExcursionDeg / Math.max(1e-3, pathDeg);
    const chatterRejected = diffSteps >= 6 && signFlips / diffSteps >= 0.65;
    const dynamicSpanG = peakG - Math.min(1.15, minG);

    const valid =
      !chatterRejected &&
      !isElasticBounce &&
      peakG >= this.minPeakAccG &&
      dynamicSpanG >= this.triggerDynG &&
      highCount >= 3 &&
      impulseAreaGs >= this.minImpulseAreaGs &&
      maxGyroDps >= this.minCourtGyroDps &&
      netExcursionDeg >= this.minNetExcursionDeg &&
      coherence >= this.minDirectionalCoherence;

    return {
      valid,
      peakG,
      minG,
      maxGyroDps,
      impulseAreaGs,
      netExcursionDeg,
      coherence,
    };
  }

  private finalizeWindow(
    centerTMs: number,
    triggerFoot: FootSide
  ): FootworkEvent | null {
    const startTMs = centerTMs - this.windowBeforeMs;
    const endTMs = centerTMs + this.windowAfterMs;

    const clocksSynced =
      this.leftTrigger.lastSampleTMs !== null &&
      this.rightTrigger.lastSampleTMs !== null &&
      Math.abs(this.leftTrigger.lastSampleTMs - this.rightTrigger.lastSampleTMs) <=
        2000;

    const leftWin =
      triggerFoot === "left" || clocksSynced
        ? this.leftHistory.filter((s) => s.tMs >= startTMs && s.tMs <= endTMs)
        : [];
    const rightWin =
      triggerFoot === "right" || clocksSynced
        ? this.rightHistory.filter((s) => s.tMs >= startTMs && s.tMs <= endTMs)
        : [];

    if (leftWin.length < 4 && rightWin.length < 4) return null;

    // 5-Gate Court-Match Kinematic Validation (protects BOTH physics and custom_ml modes)
    const leftKin = this.validateFootKinematics(leftWin, centerTMs);
    const rightKin = this.validateFootKinematics(rightWin, centerTMs);
    if (!leftKin.valid && !rightKin.valid) {
      return null;
    }

    const stepIntervalMs =
      Number.isFinite(this.lastPeakTMs) && centerTMs > this.lastPeakTMs
        ? Math.max(180, centerTMs - this.lastPeakTMs)
        : 680;

    const { features, metrics, leadingFoot } = extractEventFeaturesFromWindow(
      leftWin,
      rightWin,
      this.handedness,
      stepIntervalMs
    );

    const activeMode: ClassifierMode =
      this.mode === "custom_ml" && this.customModel ? "custom_ml" : "physics";

    const prediction =
      activeMode === "custom_ml" && this.customModel
        ? predictWithCustomModel(this.customModel, features)
        : classifyPhysicsRule(metrics);

    const flags = evaluateAnomalyFlags(prediction.footworkClass, metrics);

    if (leftWin.length > 0) this.leftTrigger.lastFootEventTMs = centerTMs;
    if (rightWin.length > 0) this.rightTrigger.lastFootEventTMs = centerTMs;
    this.lastEventWallIndex = this.sampleTickCounter;
    this.lastPeakTMs = centerTMs;
    this.eventCounter++;

    const maxRoll = Math.max(metrics.domRollAbsMaxDeg, metrics.nonDomRollAbsMaxDeg);

    return {
      id: `evt_${this.eventCounter}_${Math.round(centerTMs)}`,
      index: this.eventCounter,
      tMs: centerTMs,
      footworkClass: prediction.footworkClass,
      confidence: prediction.confidence,
      classifierSource: activeMode,
      leadingFoot,
      leftPeakG: metrics.leftPeakG,
      rightPeakG: metrics.rightPeakG,
      splitStepDeltaMs: metrics.bilateralDeltaTMs,
      brakingPeakG: Math.max(metrics.domPeakG, metrics.nonDomPeakG),
      heelStrikePitchDeg: metrics.domPitchMaxDeg,
      ankleRollPeakDeg: maxRoll,
      airTimeMs: metrics.bilateralAirTimeMs,
      contactMs: Math.round((metrics.domContactMs + metrics.nonDomContactMs) / 2),
      stepIntervalMs: Math.round(stepIntervalMs),
      midAirYawDeg: metrics.midAirYawDeg,
      flags,
      features,
    };
  }
}
