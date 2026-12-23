import type {
  AnomalyFlag,
  CalibratedSample,
  ClassifierMode,
  CustomMLModel,
  FootworkClass,
  FootworkEvent,
  Handedness,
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
    metrics.domPeakG >= 5.2 &&
    (metrics.peakGRatio >= 1.45 || metrics.domPitchMaxDeg >= 13) &&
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
    metrics.peakGRatio < 1.75 &&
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
    Math.max(metrics.domYawRateAbsMaxDps, metrics.nonDomYawRateAbsMaxDps) >= 340 ||
    metrics.midAirYawDeg >= 35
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
  if (maxRoll >= 16) {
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
  baseG: number;
  rearmed: boolean;
  quietCount: number;
  prevDynG: number;
}

function createFootTriggerState(): FootTriggerState {
  return {
    baseG: 1.0,
    rearmed: true,
    quietCount: 0,
    prevDynG: 0,
  };
}

export class FootworkAnalyzer {
  private handedness: Handedness;
  private mode: ClassifierMode = "physics";
  private customModel: CustomMLModel | null = null;
  private leftHistory: CalibratedSample[] = [];
  private rightHistory: CalibratedSample[] = [];
  private leftTrigger: FootTriggerState = createFootTriggerState();
  private rightTrigger: FootTriggerState = createFootTriggerState();
  private lastEventTMs = -Infinity;
  private lastPeakTMs = -Infinity;
  private eventCounter = 0;

  // Strict Court-Match Biomechanical Thresholds:
  // - Dynamic impulse above adaptive gravity baseline >= 1.6g (~2.6g total impact)
  // - Must be sustained across >= 2 consecutive samples (rejects 1-sample electrical spikes)
  // - Must return below +0.55g dynamic for >= 30ms before re-arming (Schmitt trigger prevents DC auto-repeat)
  // - Window must exhibit real foot-swing / landing angular velocity >= 70 deg/s
  private readonly triggerDynG = 1.6;
  private readonly sustainDynG = 0.65;
  private readonly rearmDynG = 0.55;
  private readonly minCourtGyroDps = 70.0;
  private readonly refractoryMs = 340;
  private readonly windowBeforeMs = 260;
  private readonly windowAfterMs = 140;
  private pendingTriggerTMs: number | null = null;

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
    this.lastEventTMs = -Infinity;
    this.lastPeakTMs = -Infinity;
    this.eventCounter = 0;
    this.pendingTriggerTMs = null;
  }

  pushSample(sample: CalibratedSample): FootworkEvent | null {
    const st = sample.foot === "left" ? this.leftTrigger : this.rightTrigger;
    if (sample.foot === "left") {
      this.leftHistory.push(sample);
      if (this.leftHistory.length > 220) this.leftHistory.shift();
    } else {
      this.rightHistory.push(sample);
      if (this.rightHistory.length > 220) this.rightHistory.shift();
    }

    // Track resting gravity baseline slowly during low-jerk intervals so static DC offset cancels out
    if (Math.abs(sample.accMagG - st.baseG) < 0.35 || sample.isStationary) {
      st.baseG = 0.95 * st.baseG + 0.05 * sample.accMagG;
    }

    const dynG = sample.accMagG - st.baseG;

    // Schmitt-trigger hysteresis: must return near gravity baseline before re-arming
    if (!st.rearmed) {
      if (dynG < this.rearmDynG) {
        st.quietCount++;
        if (st.quietCount >= 3) {
          st.rearmed = true;
        }
      } else {
        st.quietCount = 0;
      }
    }

    // Trigger a pending footwork window ONLY on a sustained (>=2 sample) dynamic impact when not stationary
    if (
      this.pendingTriggerTMs === null &&
      !sample.isStationary &&
      st.rearmed &&
      dynG >= this.triggerDynG &&
      st.prevDynG >= this.sustainDynG &&
      sample.tMs - this.lastEventTMs >= this.refractoryMs
    ) {
      this.pendingTriggerTMs = sample.tMs;
      st.rearmed = false;
      st.quietCount = 0;
    }

    st.prevDynG = dynG;

    // Finalize event once enough post-impact samples arrive
    if (
      this.pendingTriggerTMs !== null &&
      sample.tMs >= this.pendingTriggerTMs + this.windowAfterMs
    ) {
      const centerTMs = this.pendingTriggerTMs;
      this.pendingTriggerTMs = null;
      return this.finalizeWindow(centerTMs);
    }

    return null;
  }

  flush(): FootworkEvent | null {
    if (this.pendingTriggerTMs === null) return null;
    const centerTMs = this.pendingTriggerTMs;
    this.pendingTriggerTMs = null;
    return this.finalizeWindow(centerTMs);
  }

  private finalizeWindow(centerTMs: number): FootworkEvent | null {
    const startTMs = centerTMs - this.windowBeforeMs;
    const endTMs = centerTMs + this.windowAfterMs;

    const leftWin = this.leftHistory.filter((s) => s.tMs >= startTMs && s.tMs <= endTMs);
    const rightWin = this.rightHistory.filter((s) => s.tMs >= startTMs && s.tMs <= endTMs);

    if (leftWin.length < 3 && rightWin.length < 3) return null;

    // Court-Match Biomechanical Gate: verify dynamic swing + multi-sample impact energy
    const allWin = [...leftWin, ...rightWin];
    let maxAccG = 0;
    let minAccG = Infinity;
    let maxGyroDps = 0;
    let highImpactCount = 0;

    for (const s of allWin) {
      if (s.accMagG > maxAccG) maxAccG = s.accMagG;
      if (s.accMagG < minAccG) minAccG = s.accMagG;
      if (s.gyroMagDps > maxGyroDps) maxGyroDps = s.gyroMagDps;
      if (s.accMagG >= 2.15) highImpactCount++;
    }

    const dynamicSpanG = maxAccG - Math.min(1.15, minAccG);
    if (
      dynamicSpanG < this.triggerDynG ||
      highImpactCount < 2 ||
      maxGyroDps < this.minCourtGyroDps
    ) {
      return null;
    }

    const stepIntervalMs = Number.isFinite(this.lastPeakTMs)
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

    this.lastEventTMs = centerTMs;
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
