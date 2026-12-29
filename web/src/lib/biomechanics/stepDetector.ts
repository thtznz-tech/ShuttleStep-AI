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
  type TimingQuality,
} from "@/types/badminton";
import { extractEventFeaturesFromWindow, sharedLowGMs, type EventWindowMetrics } from "./features";
import { predictWithCustomModel } from "./mlClassifier";

export function classifyPhysicsRule(
  metrics: EventWindowMetrics,
  timingQuality: TimingQuality = "ok"
): { footworkClass: FootworkClass | null; confidence: number } {
  const maxPeakG = Math.max(metrics.domPeakG, metrics.nonDomPeakG);

  const yawRate = Math.max(metrics.domYawRateAbsMaxDps, metrics.nonDomYawRateAbsMaxDps);
  const strongTurn = yawRate >= 330 || metrics.midAirYawDeg >= 34 ||
    (yawRate >= 200 && metrics.midAirYawDeg >= 22);
  const shorterLowG = Math.min(metrics.domAirTimeMs, metrics.nonDomAirTimeMs);
  const bothImpacts = Math.min(metrics.domPeakG, metrics.nonDomPeakG) >= 1.6;
  // Offset landings can still share flight, but alternating foot lifts do not.
  const rotatingJump = metrics.bilateralAirTimeMs >= 20 && shorterLowG >= 90 &&
    metrics.midAirYawDeg >= 38 && maxPeakG >= 4.5;
  // Dropped batches can hide one impact or interrupt a shared flight.
  // Keep the observed duration. Never fill gaps with estimated flight.
  const interruptedJump = metrics.bilateralAirTimeMs >= (bothImpacts ? 10 : 45) &&
    Math.max(metrics.domAirTimeMs, metrics.nonDomAirTimeMs) >= 140 && shorterLowG >= 45 &&
    Math.min(metrics.domYawRateAbsMaxDps, metrics.nonDomYawRateAbsMaxDps) >= 250 &&
    metrics.midAirYawDeg >= 55 && maxPeakG >= 5;
  if (interruptedJump || (bothImpacts && (metrics.bilateralAirTimeMs >= 125 || rotatingJump))) {
    return {
      footworkClass: "jump_scissor",
      confidence: Math.min(0.95, 0.68 + metrics.bilateralAirTimeMs / 500),
    };
  }

  // A softer braking step needs corroborating pitch, timing AND asymmetry.
  const strongBrake = !strongTurn && metrics.domPeakG >= 5 &&
    (metrics.peakGRatio >= 1.42 || metrics.domPitchMaxDeg >= 12.5);
  const softBrake = !strongTurn && metrics.domPeakG >= 4 && metrics.peakGRatio >= 1.6 &&
    metrics.domPitchMaxDeg >= 10 && metrics.bilateralDeltaTMs >= 80;
  // A sliding trailing shoe may rotate at roughly 1 g with no landing
  // peak. Never compare its noise maximum with the braking foot's peak.
  const trailingDrag = !strongTurn && metrics.nonDomPeakG < 1.6 && metrics.domPeakG >= 4 &&
    metrics.domPitchMaxDeg >= 10 && metrics.domAirTimeMs >= 20 &&
    metrics.nonDomSwingGyroRmsDps >= 20;
  if (trailingDrag || (bothImpacts && metrics.domIsLeading === 1 && (strongBrake || softBrake))) {
    return {
      footworkClass: "lunge",
      confidence: !trailingDrag && strongBrake ? Math.min(0.94, 0.74 + (metrics.domPeakG - 5) / 20) : 0.68,
    };
  }

  if (!bothImpacts || (shorterLowG >= 115 && metrics.bilateralAirTimeMs < 25)) {
    return { footworkClass: null, confidence: 0 };
  }

  // A sustained turn can outlast a low peak rate. Test it before the timing
  // rule so a short inter-foot delay alone cannot override a clear turn.
  if (strongTurn) {
    return {
      footworkClass: "crossover",
      confidence: Math.min(0.91, 0.68 + metrics.midAirYawDeg / 180),
    };
  }

  // When receiver timing is suspect, do not infer a short or long inter-foot
  // delay. Use per-shoe unloading and rotation, or abstain near their boundary.
  const balance = Math.min(metrics.domPeakG, metrics.nonDomPeakG) / maxPeakG;
  if (timingQuality === "suspect") {
    if (shorterLowG >= 45 && shorterLowG <= 110 && yawRate < 150 && balance >= 0.52)
      return { footworkClass: "split_step", confidence: 0.6 };
    if (shorterLowG < 45 && yawRate >= 85 && yawRate < 270 &&
        balance >= 0.6 && metrics.domPitchMaxDeg < 13)
      return { footworkClass: "chasse", confidence: 0.6 };
    return { footworkClass: null, confidence: 0 };
  }

  // A longer, low-rotation hop is stronger evidence than landing times alone.
  const pairedHop = yawRate < 180 && (metrics.bilateralAirTimeMs >= 40 ||
    (shorterLowG >= 45 && shorterLowG <= 110));
  const partialHop = metrics.bilateralAirTimeMs >= 10 && shorterLowG >= 30 &&
    Math.max(metrics.domAirTimeMs, metrics.nonDomAirTimeMs) >= 60 &&
    yawRate < 90 && metrics.bilateralDeltaTMs <= 80;
  const closeLanding = metrics.bilateralDeltaTMs <= 55 &&
    (Math.max(metrics.domAirTimeMs, metrics.nonDomAirTimeMs) >= 40 || yawRate < 90);
  if (
    (maxPeakG >= 2.2 || (metrics.bilateralAirTimeMs >= 25 && maxPeakG >= 1.85)) &&
    metrics.peakGRatio < 1.78 &&
    (closeLanding || partialHop || (pairedHop && metrics.bilateralDeltaTMs <= 120))
  ) {
    return {
      footworkClass: "split_step",
      confidence: Math.min(0.95, Math.max(0.68, 0.88 - metrics.bilateralDeltaTMs / 250)),
    };
  }

  // A shuffle needs positive evidence of two staggered, comparable contacts.
  if (metrics.bilateralDeltaTMs >= 35 && metrics.bilateralDeltaTMs <= 200 &&
      balance >= 0.52 && yawRate < 270 && metrics.midAirYawDeg < 30 &&
      shorterLowG < 115 && metrics.domPitchMaxDeg < 13) {
    return { footworkClass: "chasse", confidence: 0.76 };
  }
  return { footworkClass: null, confidence: 0 };
}

export function evaluateAnomalyFlags(
  cls: FootworkClass | null,
  metrics: EventWindowMetrics
): AnomalyFlag[] {
  const flags: AnomalyFlag[] = [];
  const maxRoll = Math.max(metrics.domRollAbsMaxDeg, metrics.nonDomRollAbsMaxDeg);

  if (cls === "split_step" && metrics.bilateralDeltaTMs > 38) {
    flags.push("late_split_step");
  }
  if (maxRoll >= ANKLE_INVERSION_WARN_DEG) {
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
  private timingQuality: TimingQuality = "ok";
  private pendingQuality: TimingQuality = "ok";
  private recentSplitPeaks: number[] = [];
  private lastQuickStep = false;
  private lastPairedPeak = -Infinity;

  // Called on the USB path only. Simulated samples share one clock.
  setTimingQuality(quality: TimingQuality): void {
    this.timingQuality = quality;
    if (this.pendingTriggerTMs !== null && quality !== "ok" && this.pendingQuality !== "suspect") {
      this.pendingQuality = quality;
    }
  }

  private clearSequence(): void {
    this.recentSplitPeaks = [];
    this.lastQuickStep = false;
    this.lastPairedPeak = -Infinity;
  }

  // Normal impact thresholds. A paired low-g hop has separate bounds below.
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
  // Late trailing impacts can peak 170 ms after the leading peak, plus trigger lead time.
  private readonly windowAfterMs = 240;
  private readonly missingFootGraceMs = 60;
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
    this.clearSequence();
    this.timingQuality = "ok";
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
        this.clearSequence();
        this.lastPeakTMs = -Infinity;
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
      this.clearSequence();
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
    const unloaded = () => hist.slice(-16).some((s, i, tail) =>
      i > 0 && sample.tMs - s.tMs <= 145 && s.tMs - tail[i - 1].tMs <= 15 &&
      s.accMagG < 0.72 && tail[i - 1].accMagG < 0.72);
    // Only shorten the holdoff after a paired quick step and a fresh lift.
    const quick = this.lastQuickStep && sample.tMs - this.lastPeakTMs < this.refractoryMs &&
      sample.tMs - this.lastPeakTMs >= 270 && this.timingQuality === "ok" && unloaded();
    const holdoff = quick ? 270 : this.refractoryMs;
    const refractoryClear =
      sample.tMs - st.lastFootEventTMs >= holdoff &&
      (!clocksSynced || sample.tMs - otherSt.lastFootEventTMs >= holdoff);
    // Learn only from recent confirmed split steps. A softer trigger waits for
    // a local maximum so it cannot move the normal threshold crossing earlier.
    const softPeak = () => {
      if (st.prevDynG < 0.88 || st.prevDynG >= this.triggerDynG || dynG > st.prevDynG ||
          dynG < this.sustainDynG || !clocksSynced || !unloaded()) return false;
      const threshold = this.recentSplitPeaks.length >= 3
        ? Math.min(1.12, Math.max(0.88, (medianOfArray(this.recentSplitPeaks) - 1) * 0.5))
        : 1.04;
      return st.prevDynG >= threshold;
    };

    // 5. Trigger pending window on sustained (>=2 sample) dynamic impact when non-stationary
    if (
      this.pendingTriggerTMs === null &&
      !sample.isStationary &&
      st.rearmed &&
      refractoryClear && st.prevDynG >= this.sustainDynG &&
      (dynG >= this.triggerDynG || softPeak())
    ) {
      this.pendingQuality = this.timingQuality;
      this.pendingTriggerTMs = sample.tMs;
      this.pendingTriggerFoot = sample.foot;
      st.rearmed = false;
      st.quietCount = 0;
    }

    st.prevDynG = dynG;

    // Allow either stream to expire the window if the triggering shoe disappears.
    if (this.pendingTriggerTMs !== null) {
      const end = this.pendingTriggerTMs + this.windowAfterMs;
      const otherReady = otherSt.lastSampleTMs !== null && otherSt.lastSampleTMs >= end;
      if (sample.tMs >= end && (otherReady || sample.tMs >= end + this.missingFootGraceMs)) {
        return this.flush();
      }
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
    centerTMs: number,
    lightPair: boolean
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

    // Opposing angular velocities around the peak reduce the net excursion.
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

    // A short, continuous unloading phase before the impact corroborates
    // low-amplitude hops. A single bad reading cannot unlock the softer gate.
    const airborne = win.some((s, i) => i > 0 && s.tMs < peakTMs &&
      peakTMs - s.tMs <= 150 && s.tMs - win[i - 1].tMs <= 15 &&
      s.accMagG < 0.72 && win[i - 1].accMagG < 0.72);
    const swing = maxGyroDps >= this.minCourtGyroDps && netExcursionDeg >= this.minNetExcursionDeg;
    const lightHop = airborne && maxGyroDps >= 55 && netExcursionDeg >= 4 && coherence >= 0.55;
    const valid =
      !chatterRejected &&
      !isElasticBounce &&
      ((peakG >= this.minPeakAccG && dynamicSpanG >= this.triggerDynG) ||
        (lightPair && lightHop && peakG >= 1.85 && dynamicSpanG >= 1.15)) &&
      highCount >= 3 &&
      impulseAreaGs >= (lightPair && lightHop ? 0.024 : this.minImpulseAreaGs) &&
      (swing || lightHop) &&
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
    const rapid = centerTMs > this.lastPeakTMs && centerTMs - this.lastPeakTMs < this.refractoryMs;
    // Exclude the preceding trailing contact in short, alternating sequences.
    const startTMs = Math.max(centerTMs - this.windowBeforeMs, this.lastPairedPeak + 45);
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
    const pairedLift = sharedLowGMs(leftWin.filter(s => s.tMs <= centerTMs),
      rightWin.filter(s => s.tMs <= centerTMs)) >= 20;
    const hasContact = (win: CalibratedSample[]) => win.filter(s =>
      Math.abs(s.tMs - centerTMs) <= 85 && s.accMagG >= 1.6).length >= 2;
    const lightPair = pairedLift && hasContact(leftWin) && hasContact(rightWin);
    const leftKin = this.validateFootKinematics(leftWin, centerTMs, lightPair);
    const rightKin = this.validateFootKinematics(rightWin, centerTMs, lightPair);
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

    // A stale tail from a disconnected shoe does not establish bilateral timing.
    const coversImpact = (win: CalibratedSample[]) =>
      win.length >= 8 && win[0].tMs <= centerTMs && win[win.length - 1].tMs >= centerTMs + 110;
    const bilateralAvailable = coversImpact(leftWin) && coversImpact(rightWin);
    const prediction = !bilateralAvailable
      ? { footworkClass: null, confidence: 0 }
      : activeMode === "custom_ml" && this.customModel
        ? predictWithCustomModel(this.customModel, features)
        : classifyPhysicsRule(metrics, this.pendingQuality);

    const peakOf = (win: CalibratedSample[]) => win.reduce((best, s) =>
      s.accMagG > best.accMagG ? s : best);
    const paired = bilateralAvailable && Math.min(metrics.leftPeakG, metrics.rightPeakG) >= 1.6;
    const reliable = paired && this.pendingQuality === "ok";
    const fastClass = prediction.footworkClass === "chasse" || prediction.footworkClass === "split_step";
    if (rapid && (!fastClass || !reliable)) return null;
    this.lastQuickStep = reliable && fastClass;
    this.lastPairedPeak = this.lastQuickStep
      ? Math.max(peakOf(leftWin).tMs, peakOf(rightWin).tMs) : -Infinity;
    if (reliable && prediction.footworkClass === "split_step" && lightPair && metrics.bilateralDeltaTMs <= 55) {
      this.recentSplitPeaks.push(Math.max(metrics.leftPeakG, metrics.rightPeakG));
      if (this.recentSplitPeaks.length > 7) this.recentSplitPeaks.shift();
    }
    const flags = evaluateAnomalyFlags(prediction.footworkClass, metrics)
      .filter(flag => reliable || flag !== "late_split_step");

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
      bilateralAvailable,
      leftPeakG: leftWin.length ? metrics.leftPeakG : null,
      rightPeakG: rightWin.length ? metrics.rightPeakG : null,
      timingQuality: this.pendingQuality,
      unclassifiedReason: !bilateralAvailable ? "missing_foot" : !prediction.footworkClass ? "uncertain" : undefined,
      splitStepDeltaMs: reliable ? metrics.bilateralDeltaTMs : null,
      brakingPeakG: Math.max(metrics.domPeakG, metrics.nonDomPeakG),
      heelStrikePitchDeg: metrics.domPitchMaxDeg,
      ankleRollPeakDeg: maxRoll,
      airTimeMs: bilateralAvailable && this.pendingQuality === "ok" ? metrics.bilateralAirTimeMs : null,
      contactMs: bilateralAvailable ? Math.round((metrics.domContactMs + metrics.nonDomContactMs) / 2) : null,
      stepIntervalMs: Math.round(stepIntervalMs),
      midAirYawDeg: metrics.midAirYawDeg,
      flags,
      features: bilateralAvailable ? features : [],
    };
  }
}
