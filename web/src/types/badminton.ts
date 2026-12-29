import { z } from "zod";

export const FOOTWORK_CLASSES = [
  "split_step",
  "lunge",
  "chasse",
  "crossover",
  "jump_scissor",
] as const;

export type FootworkClass = (typeof FOOTWORK_CLASSES)[number];

export const FOOTWORK_LABELS: Record<
  FootworkClass,
  { zh: string; short: string; en: string; color: string; description: string }
> = {
  split_step: {
    zh: "啟動步",
    short: "啟動",
    en: "Split Step",
    color: "#38BDF8",
    description: "雙腳同時微跳落地，對齊時差 Δt 決定第一步啟動爆發力。",
  },
  lunge: {
    zh: "弓箭步煞車",
    short: "弓箭",
    en: "Lunge Brake",
    color: "#10B981",
    description: "慣用腳前伸大衝擊煞車，關注腳跟著地角度與膝踝緩衝。",
  },
  chasse: {
    zh: "並步／墊步",
    short: "並步",
    en: "Chasse Step",
    color: "#A78BFA",
    description: "雙腳不交叉快速側移或前後追球，維持重心平穩與高步頻。",
  },
  crossover: {
    zh: "交叉步",
    short: "交叉",
    en: "Crossover Step",
    color: "#F59E0B",
    description: "非慣用腳跨過身體轉髖長距離覆蓋，具明顯偏航角速度。",
  },
  jump_scissor: {
    zh: "後場起跳／剪刀腳",
    short: "起跳",
    en: "Jump / Scissor",
    color: "#F43F5E",
    description: "雙腳明顯騰空並於空中轉髖交換前後腳落地。",
  },
};

export const DRILL_CONTEXTS = [
  "free_rally",
  "six_point",
  "front_net",
  "rear_court",
] as const;

export type DrillContext = (typeof DRILL_CONTEXTS)[number];

export const DRILL_LABELS: Record<DrillContext, { zh: string; desc: string }> = {
  free_rally: { zh: "自由對打", desc: "綜合多拍節奏與隨機啟動分析" },
  six_point: { zh: "米字步六點", desc: "全方位啟動、上網與後場回中循環" },
  front_net: { zh: "上網專項", desc: "著重啟動步銜接弓箭步煞車與腳踝穩定" },
  rear_court: { zh: "後場專項", desc: "著重交叉後退、剪刀腳起跳與轉髖落地" },
};

export type FootSide = "left" | "right";
export type Handedness = "right" | "left";
export type ClassifierMode = "physics" | "custom_ml";

// Version 2 uses the extended bilateral window and same-sample loaded roll.
// Feature order and the JSON envelope remain compatible with older exports.
export const FEATURE_VERSION = 2;

export const FEATURE_NAMES = [
  "left_peak_g",
  "right_peak_g",
  "dom_peak_g",
  "non_dom_peak_g",
  "peak_g_ratio",
  "dom_pitch_max_deg",
  "dom_pitch_min_deg",
  "non_dom_pitch_max_deg",
  "non_dom_pitch_min_deg",
  "dom_roll_abs_max_deg",
  "non_dom_roll_abs_max_deg",
  "dom_yaw_rate_abs_max_dps",
  "non_dom_yaw_rate_abs_max_dps",
  "bilateral_delta_t_ms",
  "bilateral_air_time_ms",
  "dom_air_time_ms",
  "non_dom_air_time_ms",
  "dom_contact_ms",
  "non_dom_contact_ms",
  "step_interval_ms",
  "mid_air_yaw_deg",
  "dom_swing_gyro_rms_dps",
  "non_dom_swing_gyro_rms_dps",
  "dom_is_leading",
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

export interface ImuSample {
  foot: FootSide;
  tMs: number;
  seq: number;
  axG: number;
  ayG: number;
  azG: number;
  gxDps: number;
  gyDps: number;
  gzDps: number;
  scaleBlanking?: boolean;
  busFault?: boolean;
}

export interface FootOrientation {
  pitchDeg: number; // + = toe up (heel strike), - = toe down (forefoot/push-off)
  rollDeg: number;  // + = right edge down (lateral inversion on RIGHT foot; medial eversion on LEFT foot)
  yawDeg: number;   // relative heading drift
}

// Clinical shoe-mounted IMU lateral ankle inversion thresholds (only meaningful under ground-impact loading)
export const ANKLE_INVERSION_WARN_DEG = 22;
export const ANKLE_INVERSION_DANGER_DEG = 27;
export const ANKLE_IMPACT_LOAD_MIN_G = 2.35;

/**
 * Computes effective ankle sprain-risk roll angle (degrees):
 * - Lateral inversion (outer shoe edge rolling under: +rollDeg on RIGHT foot, -rollDeg on LEFT foot)
 *   carries 1.0x clinical weight (accounts for >85% of badminton lateral ankle sprains).
 * - Medial eversion / pronation (inner edge touching floor: -rollDeg on RIGHT, +rollDeg on LEFT)
 *   occurs naturally on the trailing foot during wide lunges and is discounted by 0.52x.
 */
export function computeEffectiveInversionDeg(
  foot: FootSide,
  rollDeg: number
): number {
  const signedLateralInversion = foot === "right" ? rollDeg : -rollDeg;
  if (signedLateralInversion >= 0) {
    return signedLateralInversion;
  }
  return Math.abs(signedLateralInversion) * 0.52;
}

export function isLoadedSample(sample: CalibratedSample): boolean {
  return !sample.isStationary && !sample.busFault && !sample.scaleBlanking &&
    sample.accMagG >= ANKLE_IMPACT_LOAD_MIN_G;
}

export type ScaleRangeStatus =
  | "16g_ok"
  | "8g_mismatch"
  | "4g_mismatch"
  | "2g_mismatch";

export interface FootSensorDiagnostics {
  foot: FootSide;
  rawAccMagG: number;
  normAccMagG: number;
  axG: number;
  ayG: number;
  azG: number;
  gyroMagDps: number;
  pitchDeg: number;
  rollDeg: number;
  isStationary: boolean;
  scaleDivisor: 1 | 2 | 4 | 8;
  rangeStatus: ScaleRangeStatus;
  busFault?: boolean;
  updatedAtMs: number;
}

export interface CalibratedSample extends ImuSample {
  pitchDeg: number;
  rollDeg: number;
  yawDeg: number;
  linAxG: number;
  linAyG: number;
  linAzG: number;
  accMagG: number;
  gyroMagDps: number;
  isStationary?: boolean;
}

export interface CalibrationState {
  leftOffsetPitchDeg: number;
  leftOffsetRollDeg: number;
  rightOffsetPitchDeg: number;
  rightOffsetRollDeg: number;
  leftQMountInv: [number, number, number, number];
  rightQMountInv: [number, number, number, number];
  calibratedAt: string;
}

export type AnomalyFlag =
  | "late_split_step"
  | "high_ankle_roll"
  | "hard_heel_impact"
  | "asymmetric_landing"
  | "low_jump_control";

export const ANOMALY_LABELS: Record<
  AnomalyFlag,
  { zh: string; severity: "warning" | "danger" }
> = {
  late_split_step: { zh: "啟動步雙腳不同步", severity: "warning" },
  high_ankle_roll: { zh: "腳踝翻轉風險偏高", severity: "danger" },
  hard_heel_impact: { zh: "煞車衝擊過大／過度腳跟敲地", severity: "warning" },
  asymmetric_landing: { zh: "左右腳衝擊明顯不對稱", severity: "warning" },
  low_jump_control: { zh: "起跳落地緩衝不足", severity: "danger" },
};

export type TimingQuality = "ok" | "unknown" | "suspect";

export interface FootworkEvent {
  timingQuality?: TimingQuality;
  unclassifiedReason?: "missing_foot" | "uncertain";
  id: string;
  index: number;
  tMs: number;
  footworkClass: FootworkClass | null;
  bilateralAvailable?: boolean;
  confidence: number;
  classifierSource: ClassifierMode;
  leadingFoot: FootSide;
  leftPeakG: number | null;
  rightPeakG: number | null;
  splitStepDeltaMs: number | null;
  brakingPeakG: number;
  heelStrikePitchDeg: number;
  ankleRollPeakDeg: number;
  airTimeMs: number | null;
  contactMs: number | null;
  stepIntervalMs: number;
  midAirYawDeg: number;
  flags: AnomalyFlag[];
  features: number[];
}

export interface RadarScores {
  splitSync: number | null;
  impactAbsorption: number;
  ankleStability: number;
  cadenceRhythm: number;
  bilateralSymmetry: number;
}

export const RADAR_AXIS_LABELS: Record<keyof RadarScores, string> = {
  splitSync: "啟動同步",
  impactAbsorption: "落地緩衝",
  ankleStability: "腳踝穩定",
  cadenceRhythm: "步頻節奏",
  bilateralSymmetry: "左右對稱",
};

export interface FatigueComparison {
  firstHalfCount: number;
  secondHalfCount: number;
  firstHalfSplitDeltaMs: number | null;
  secondHalfSplitDeltaMs: number | null;
  splitDeltaDecayPct: number | null;
  firstHalfPeakG: number;
  secondHalfPeakG: number;
  firstHalfAnkleRollDeg: number;
  secondHalfAnkleRollDeg: number;
  ankleRollIncreaseDeg: number;
  fatigueAlert: boolean;
}

export interface ClassDistribution {
  count: number;
  ratioPct: number;
  avgPeakG: number;
  avgAnkleRollDeg: number;
  avgDeltaTMs: number | null;
}

export interface SessionBiomechanicalSummary {
  durationSec: number;
  totalSteps: number;
  drillContext: DrillContext;
  handedness: Handedness;
  classifierMode: ClassifierMode;
  overallScore: number;
  radar: RadarScores;
  avgSplitStepDeltaMs: number | null;
  avgBrakingPeakG: number;
  maxBrakingPeakG: number;
  maxAnkleRollDeg: number;
  avgAnkleRollDeg: number;
  avgHeelStrikePitchDeg: number;
  avgStepIntervalMs: number;
  asymmetryPct: number;
  anomalyCount: number;
  distribution: Record<FootworkClass, ClassDistribution>;
  fatigue: FatigueComparison;
  topAnomalies: Array<{
    eventId: string;
    index: number;
    tSec: number;
    footworkClass: FootworkClass;
    flags: AnomalyFlag[];
    splitStepDeltaMs: number | null;
    brakingPeakG: number;
    ankleRollPeakDeg: number;
    heelStrikePitchDeg: number;
    note: string;
  }>;
  highlights: Array<{
    eventId: string;
    index: number;
    tSec: number;
    footworkClass: FootworkClass;
    note: string;
  }>;
}

export const TreeNodeSchema = z.object({
  f: z.number().int().min(-1).max(FEATURE_NAMES.length - 1),
  t: z.number().finite(),
  l: z.number().int().min(-1),
  r: z.number().int().min(-1),
  v: z.array(z.number().finite().min(0).max(1)).length(FOOTWORK_CLASSES.length).optional(),
});

export type TreeNode = z.infer<typeof TreeNodeSchema>;

const SampleCountsSchema = z.object({
  sampleCount: z.number().int().positive(),
  perClassCounts: z.record(z.string(), z.number().int().nonnegative()),
  simulationSamples: z.number().int().nonnegative().optional(),
});

export const CustomMLModelSchema = z.object({
  schemaVersion: z.literal(1),
  featureVersion: z.number().int().positive().optional(),
  trainedAt: z.string(),
  backend: z.enum(["sklearn_rf", "pure_python_rf"]),
  classes: z.array(z.enum(FOOTWORK_CLASSES)).length(FOOTWORK_CLASSES.length),
  featureNames: z.array(z.string()).length(FEATURE_NAMES.length),
  scaler: z.object({
    mean: z.array(z.number().finite()).length(FEATURE_NAMES.length),
    std: z.array(z.number().finite().positive()).length(FEATURE_NAMES.length),
  }),
  trees: z.array(z.array(TreeNodeSchema).min(1)).min(1),
  metrics: z.union([
    SampleCountsSchema.extend({
      cvStrategy: z.literal("grouped").optional(), // Older models used row-wise folds.
      cvFolds: z.number().int().min(2),
      cvAccuracy: z.number().min(0).max(1),
      confusionMatrix: z
        .array(z.array(z.number().int().nonnegative()).length(FOOTWORK_CLASSES.length))
        .length(FOOTWORK_CLASSES.length),
    }),
    SampleCountsSchema.extend({
      cvStrategy: z.literal("unavailable"),
      cvFolds: z.literal(0),
      cvAccuracy: z.null(),
      confusionMatrix: z.null(),
    }),
  ]),
});

export type CustomMLModel = z.infer<typeof CustomMLModelSchema>;

export interface StoredMLModelRecord {
  id: string;
  name: string;
  importedAt: string;
  model: CustomMLModel;
}

export interface LiveFootworkEvent extends FootworkEvent {
  source: "usb" | "simulator";
  sessionId: string;
}

export interface LabeledSample {
  featureVersion?: number;
  id: string;
  label: FootworkClass;
  features: number[];
  recordedAt: string;
  source: "usb" | "simulator";
  participantId?: string;
  sessionId?: string;
  tMs?: number;
  summaryText: string;
}

export const CoachStrengthSchema = z.object({
  title: z.string(),
  evidence: z.string(),
  impact: z.string(),
});

export const CoachWeaknessSchema = z.object({
  title: z.string(),
  severity: z.enum(["low", "medium", "high"]),
  injuryRisk: z.string(),
  rootCause: z.string(),
  evidence: z.string(),
});

export const CoachTimelineCalloutSchema = z.object({
  eventIndex: z.number().int().nonnegative(),
  tSec: z.number().nonnegative(),
  footworkClass: z.string(),
  verdict: z.enum(["good", "warn", "risk"]),
  comment: z.string(),
});

export const CoachDrillPlanSchema = z.object({
  name: z.string(),
  target: z.string(),
  setsReps: z.string(),
  cue: z.string(),
});

export const CoachReportSchema = z.object({
  source: z.enum(["gemini", "offline_heuristic"]).default("gemini"),
  model: z.string().optional(),
  generatedAt: z.string().optional(),
  overallScore: z.number().min(0).max(100),
  levelAssessment: z.string(),
  executiveSummary: z.string(),
  radarScores: z.object({
    splitSync: z.number().min(0).max(100).nullable(),
    impactAbsorption: z.number().min(0).max(100),
    ankleStability: z.number().min(0).max(100),
    cadenceRhythm: z.number().min(0).max(100),
    bilateralSymmetry: z.number().min(0).max(100),
  }),
  strengths: z.array(CoachStrengthSchema).min(1).max(6),
  weaknesses: z.array(CoachWeaknessSchema).min(1).max(6),
  timelineCallouts: z.array(CoachTimelineCalloutSchema).max(12),
  drillPlans: z.array(CoachDrillPlanSchema).min(1).max(6),
  trendComparison: z.string().optional(),
});

export type CoachReport = z.infer<typeof CoachReportSchema>;

// Reserved v2 multimodal extension hook (smartphone side-view video cross-validation)
export const VideoMediaContextSchema = z.object({
  type: z.literal("video_ref"),
  mimeType: z.string(),
  uri: z.string(),
  syncOffsetMs: z.number().finite(),
});

export const CoachAnalysisRequestSchema = z.object({
  sessionId: z.string().min(1),
  sessionTitle: z.string().min(1),
  summary: z.object({
    durationSec: z.number().positive(),
    totalSteps: z.number().int().nonnegative(),
    drillContext: z.enum(DRILL_CONTEXTS),
    handedness: z.enum(["right", "left"]),
    classifierMode: z.enum(["physics", "custom_ml"]),
    overallScore: z.number().min(0).max(100),
    radar: z.object({
      splitSync: z.number().min(0).max(100).nullable(),
      impactAbsorption: z.number().min(0).max(100),
      ankleStability: z.number().min(0).max(100),
      cadenceRhythm: z.number().min(0).max(100),
      bilateralSymmetry: z.number().min(0).max(100),
    }),
    avgSplitStepDeltaMs: z.number().nullable(),
    avgBrakingPeakG: z.number(),
    maxBrakingPeakG: z.number(),
    maxAnkleRollDeg: z.number(),
    avgAnkleRollDeg: z.number(),
    avgHeelStrikePitchDeg: z.number(),
    avgStepIntervalMs: z.number(),
    asymmetryPct: z.number(),
    anomalyCount: z.number().int().nonnegative(),
    distribution: z.record(z.string(), z.any()),
    fatigue: z.object({
      firstHalfCount: z.number(),
      secondHalfCount: z.number(),
      firstHalfSplitDeltaMs: z.number().nullable(),
      secondHalfSplitDeltaMs: z.number().nullable(),
      splitDeltaDecayPct: z.number().nullable(),
      firstHalfPeakG: z.number(),
      secondHalfPeakG: z.number(),
      firstHalfAnkleRollDeg: z.number(),
      secondHalfAnkleRollDeg: z.number(),
      ankleRollIncreaseDeg: z.number(),
      fatigueAlert: z.boolean(),
    }),
    topAnomalies: z.array(z.any()),
    highlights: z.array(z.any()),
  }),
  previousSummary: z
    .object({
      sessionTitle: z.string(),
      overallScore: z.number(),
      avgSplitStepDeltaMs: z.number().nullable(),
      maxAnkleRollDeg: z.number(),
      asymmetryPct: z.number(),
    })
    .optional(),
  mediaContext: VideoMediaContextSchema.optional(),
});

export type CoachAnalysisRequest = z.infer<typeof CoachAnalysisRequestSchema>;

export interface TrainingSession {
  id: string;
  title: string;
  recordedAt: string;
  source: "usb" | "simulator";
  drillContext: DrillContext;
  handedness: Handedness;
  classifierMode: ClassifierMode;
  customModelName?: string;
  durationSec: number;
  events: FootworkEvent[];
  summary: SessionBiomechanicalSummary;
  coachReport?: CoachReport;
  mediaContext?: z.infer<typeof VideoMediaContextSchema>;
}

export interface ReceiverStatus {
  leftAgeMs: number | null;
  rightAgeMs: number | null;
  uptimeMs: number;
  leftHz: number;
  rightHz: number;
  leftLoss: number;
  rightLoss: number;
  rxMac: string;
  lastUpdatedAt: number;
}
