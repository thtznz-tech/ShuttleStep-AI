import type { CalibratedSample, FootSide, Handedness } from "@/types/badminton";
import { FEATURE_NAMES, computeEffectiveInversionDeg, isLoadedSample } from "@/types/badminton";

export interface EventWindowMetrics {
  leftPeakG: number;
  rightPeakG: number;
  domPeakG: number;
  nonDomPeakG: number;
  peakGRatio: number;
  domPitchMaxDeg: number;
  domPitchMinDeg: number;
  nonDomPitchMaxDeg: number;
  nonDomPitchMinDeg: number;
  domRollAbsMaxDeg: number;
  nonDomRollAbsMaxDeg: number;
  domYawRateAbsMaxDps: number;
  nonDomYawRateAbsMaxDps: number;
  bilateralDeltaTMs: number;
  bilateralAirTimeMs: number;
  domAirTimeMs: number;
  nonDomAirTimeMs: number;
  domContactMs: number;
  nonDomContactMs: number;
  stepIntervalMs: number;
  midAirYawDeg: number;
  domSwingGyroRmsDps: number;
  nonDomSwingGyroRmsDps: number;
  domIsLeading: number;
}

// Each reading covers at most one 100 Hz period. Missing packets never
// extend a low-g interval. Count the longest single shared phase, not two hops.
export function sharedLowGMs(left: CalibratedSample[], right: CalibratedSample[]): number {
  let i = 0, j = 0, duration = 0, longest = 0, previousEnd = -Infinity;
  const low = (s: CalibratedSample) => s.accMagG < 0.72 && !s.busFault && !s.scaleBlanking;
  while (i < left.length && j < right.length) {
    const a = left[i], b = right[j];
    const endA = Math.min(a.tMs + 10, left[i + 1]?.tMs ?? Infinity);
    const endB = Math.min(b.tMs + 10, right[j + 1]?.tMs ?? Infinity);
    const start = Math.max(a.tMs, b.tMs);
    const end = Math.min(endA, endB);
    if (end > start && low(a) && low(b)) {
      duration = (start === previousEnd ? duration : 0) + end - start;
      previousEnd = end;
      longest = Math.max(longest, duration);
    }
    if (endA <= endB) i++;
    if (endB <= endA) j++;
  }
  return longest;
}

function statsForFoot(samples: CalibratedSample[]) {
  if (samples.length === 0) {
    return {
      peakG: 1.0,
      peakIdx: 0,
      peakTMs: 0,
      pitchMax: 0,
      pitchMin: 0,
      rollAbsMax: 0,
      yawRateAbsMax: 0,
      airMs: 0,
      contactMs: 120,
      yawSpanDeg: 0,
      gyroRms: 0,
    };
  }

  let peakG = 0;
  let peakIdx = 0;
  let pitchMax = -Infinity;
  let pitchMin = Infinity;
  let rollAbsMax = 0;
  let yawRateAbsMax = 0;
  let airSamples = 0;
  let contactSamples = 0;
  let gyroSqSum = 0;
  let yawIntDeg = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.accMagG > peakG) {
      peakG = s.accMagG;
      peakIdx = i;
    }
    if (s.pitchDeg > pitchMax) pitchMax = s.pitchDeg;
    if (s.pitchDeg < pitchMin) pitchMin = s.pitchDeg;
    // Load and angle must occur in the same sample on the same shoe.
    if (isLoadedSample(s)) {
      const effInversion = computeEffectiveInversionDeg(s.foot, s.rollDeg);
      if (effInversion > rollAbsMax) rollAbsMax = effInversion;
    }
    const yawRateAbs = Math.abs(s.gzDps);
    if (yawRateAbs > yawRateAbsMax) yawRateAbsMax = yawRateAbs;
    if (s.accMagG < 0.72) airSamples++;
    if (s.accMagG > 1.8) contactSamples++;
    gyroSqSum += s.gyroMagDps * s.gyroMagDps;
    if (i > 0) {
      const dt = Math.max(0.005, Math.min(0.05, (s.tMs - samples[i - 1].tMs) / 1000));
      yawIntDeg += s.gzDps * dt;
    }
  }

  return {
    peakG,
    peakIdx,
    peakTMs: samples[peakIdx].tMs,
    pitchMax: Number.isFinite(pitchMax) ? pitchMax : 0,
    pitchMin: Number.isFinite(pitchMin) ? pitchMin : 0,
    rollAbsMax,
    yawRateAbsMax,
    airMs: airSamples * 10,
    contactMs: Math.max(40, contactSamples * 10),
    yawSpanDeg: Math.abs(yawIntDeg),
    gyroRms: Math.sqrt(gyroSqSum / samples.length),
  };
}

export function extractEventFeaturesFromWindow(
  leftWindow: CalibratedSample[],
  rightWindow: CalibratedSample[],
  handedness: Handedness,
  stepIntervalMs: number
): { features: number[]; metrics: EventWindowMetrics; leadingFoot: FootSide } {
  const left = statsForFoot(leftWindow);
  const right = statsForFoot(rightWindow);

  const domFoot: FootSide = handedness === "right" ? "right" : "left";
  const dom = domFoot === "right" ? right : left;
  const nonDom = domFoot === "right" ? left : right;

  const hasBothFeet = leftWindow.length > 0 && rightWindow.length > 0;
  const bilateralDeltaTMs = hasBothFeet
    ? Math.abs(left.peakTMs - right.peakTMs)
    : 0;
  const leadingFoot: FootSide = !hasBothFeet
    ? leftWindow.length > 0
      ? "left"
      : "right"
    : left.peakTMs <= right.peakTMs
      ? "left"
      : "right";
  const domIsLeading = leadingFoot === domFoot ? 1 : 0;

  const metrics: EventWindowMetrics = {
    leftPeakG: round2(left.peakG),
    rightPeakG: round2(right.peakG),
    domPeakG: round2(dom.peakG),
    nonDomPeakG: round2(nonDom.peakG),
    peakGRatio: round2(dom.peakG / Math.max(0.5, nonDom.peakG)),
    domPitchMaxDeg: round2(dom.pitchMax),
    domPitchMinDeg: round2(dom.pitchMin),
    nonDomPitchMaxDeg: round2(nonDom.pitchMax),
    nonDomPitchMinDeg: round2(nonDom.pitchMin),
    domRollAbsMaxDeg: round2(dom.rollAbsMax),
    nonDomRollAbsMaxDeg: round2(nonDom.rollAbsMax),
    domYawRateAbsMaxDps: round2(dom.yawRateAbsMax),
    nonDomYawRateAbsMaxDps: round2(nonDom.yawRateAbsMax),
    bilateralDeltaTMs: round2(bilateralDeltaTMs),
    bilateralAirTimeMs: sharedLowGMs(leftWindow, rightWindow),
    domAirTimeMs: round2(dom.airMs),
    nonDomAirTimeMs: round2(nonDom.airMs),
    domContactMs: round2(dom.contactMs),
    nonDomContactMs: round2(nonDom.contactMs),
    stepIntervalMs: round2(Math.max(120, Math.min(3000, stepIntervalMs))),
    midAirYawDeg: round2(Math.max(dom.yawSpanDeg, nonDom.yawSpanDeg)),
    domSwingGyroRmsDps: round2(dom.gyroRms),
    nonDomSwingGyroRmsDps: round2(nonDom.gyroRms),
    domIsLeading,
  };

  // Strict 24-feature ordering matching FEATURE_NAMES and ml/train_classifier.py
  const features = [
    metrics.leftPeakG,
    metrics.rightPeakG,
    metrics.domPeakG,
    metrics.nonDomPeakG,
    metrics.peakGRatio,
    metrics.domPitchMaxDeg,
    metrics.domPitchMinDeg,
    metrics.nonDomPitchMaxDeg,
    metrics.nonDomPitchMinDeg,
    metrics.domRollAbsMaxDeg,
    metrics.nonDomRollAbsMaxDeg,
    metrics.domYawRateAbsMaxDps,
    metrics.nonDomYawRateAbsMaxDps,
    metrics.bilateralDeltaTMs,
    // Preserve the historical v2 model contract at index 14. The physical
    // rules and displayed duration use the measured overlap above.
    Math.min(metrics.domAirTimeMs, metrics.nonDomAirTimeMs),
    metrics.domAirTimeMs,
    metrics.nonDomAirTimeMs,
    metrics.domContactMs,
    metrics.nonDomContactMs,
    metrics.stepIntervalMs,
    metrics.midAirYawDeg,
    metrics.domSwingGyroRmsDps,
    metrics.nonDomSwingGyroRmsDps,
    metrics.domIsLeading,
  ];

  if (features.length !== FEATURE_NAMES.length) {
    throw new Error("Feature vector length mismatch");
  }

  return { features, metrics, leadingFoot };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
