import {
  ANKLE_INVERSION_WARN_DEG,
  CoachReportSchema,
  DRILL_LABELS,
  type CoachAnalysisRequest,
  type CoachReport,
} from "@/types/badminton";

export const COACH_SYSTEM_INSTRUCTION = `你是一位資深的國際羽球體能與生物力學教練，專精於透過雙腳鞋背 100Hz IMU（ESP32 + MPU6050）數據分析羽球五大核心步伐（啟動步、弓箭步煞車、並步／墊步、交叉步、後場起跳／剪刀腳）。

請嚴格遵守以下原則：
1. 僅使用「繁體中文（台灣羽球術語）」撰寫所有欄位。
2. 每個優點、缺點、傷病風險與時間軸點評都必須「引用輸入中的精確量化數據」（例如啟動時差 Δt ms、煞車峰值 g、腳踝翻轉角 °、腳跟俯仰角 °、不對稱率 %、前後半段疲勞衰退幅度），嚴禁憑空編造未出現的數字。
3. 提醒羽球生物力學關鍵閾值：啟動步 Δt > 38 ms 屬不同步偏慢；負重落地有效腳踝內翻角 >= ${ANKLE_INVERSION_WARN_DEG}° 為內翻扭傷警戒區（已排除空中擺腿與後腳內側拖地外翻）；弓箭步峰值 >= 8.2g 或腳跟俯仰 >= 24° 表示煞車過硬。
4. 修正課表需具體可執行（含組數／次數與清楚的動作口訣 Cue）。
5. null 表示資料不足，不能當成零或自行補值。若啟動時差為 null，省略 radarScores.splitSync，沿用輸入的四項評分與總分，不評論同步表現。衰退率為 null 時不要比較前後段啟動同步。前次或本次時差為 null 時不要比較兩場啟動同步。
6. 僅輸出符合 JSON Schema 的純 JSON 物件。`;

export function buildCoachUserInput(req: CoachAnalysisRequest): string {
  const { summary, previousSummary, mediaContext, sessionTitle } = req;
  const drillName = DRILL_LABELS[summary.drillContext]?.zh ?? summary.drillContext;
  const handedZh = summary.handedness === "right" ? "右手持拍（右腳主導）" : "左手持拍（左腳主導）";

  const payload = {
    sessionTitle,
    drillContext: drillName,
    handedness: handedZh,
    classifierMode: summary.classifierMode === "custom_ml" ? "自訓 ML 模型" : "物理生物力學演算法",
    metrics: {
      durationSec: summary.durationSec,
      totalSteps: summary.totalSteps,
      overallScore: summary.overallScore,
      radar: summary.radar,
      avgSplitStepDeltaMs: summary.avgSplitStepDeltaMs,
      avgBrakingPeakG: summary.avgBrakingPeakG,
      maxBrakingPeakG: summary.maxBrakingPeakG,
      avgAnkleRollDeg: summary.avgAnkleRollDeg,
      maxAnkleRollDeg: summary.maxAnkleRollDeg,
      avgHeelStrikePitchDeg: summary.avgHeelStrikePitchDeg,
      avgStepIntervalMs: summary.avgStepIntervalMs,
      asymmetryPct: summary.asymmetryPct,
      anomalyCount: summary.anomalyCount,
    },
    distribution: summary.distribution,
    fatigueFirstVsSecondHalf: summary.fatigue,
    topAnomalies: summary.topAnomalies,
    highlights: summary.highlights,
    previousBaseline: previousSummary ?? null,
    v2MediaContextNote: mediaContext
      ? "（已附帶 v2 影片參考資訊，目前版本仍以 IMU 數據為主進行分析）"
      : null,
  };

  return `請根據以下雙腳 ESP32 + MPU6050 羽球訓練生物力學摘要，產生深度教練分析報告：\n\n${JSON.stringify(payload, null, 2)}`;
}

// Flat, Gemini Interactions API compatible JSON Schema (no $schema or complex nested maxItems)
export const COACH_REPORT_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    overallScore: { type: "number" },
    levelAssessment: { type: "string" },
    executiveSummary: { type: "string" },
    radarScores: {
      type: "object",
      properties: {
        splitSync: { type: "number" },
        impactAbsorption: { type: "number" },
        ankleStability: { type: "number" },
        cadenceRhythm: { type: "number" },
        bilateralSymmetry: { type: "number" },
      },
      required: [
        "impactAbsorption",
        "ankleStability",
        "cadenceRhythm",
        "bilateralSymmetry",
      ],
    },
    strengths: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          evidence: { type: "string" },
          impact: { type: "string" },
        },
        required: ["title", "evidence", "impact"],
      },
    },
    weaknesses: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          severity: { type: "string", enum: ["low", "medium", "high"] },
          injuryRisk: { type: "string" },
          rootCause: { type: "string" },
          evidence: { type: "string" },
        },
        required: ["title", "severity", "injuryRisk", "rootCause", "evidence"],
      },
    },
    timelineCallouts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          eventIndex: { type: "integer" },
          tSec: { type: "number" },
          footworkClass: { type: "string" },
          verdict: { type: "string", enum: ["good", "warn", "risk"] },
          comment: { type: "string" },
        },
        required: ["eventIndex", "tSec", "footworkClass", "verdict", "comment"],
      },
    },
    drillPlans: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          target: { type: "string" },
          setsReps: { type: "string" },
          cue: { type: "string" },
        },
        required: ["name", "target", "setsReps", "cue"],
      },
    },
    trendComparison: { type: "string" },
  },
  required: [
    "overallScore",
    "levelAssessment",
    "executiveSummary",
    "radarScores",
    "strengths",
    "weaknesses",
    "timelineCallouts",
    "drillPlans",
  ],
};

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

export function parseGeminiCoachResponse(
  outputText: string,
  model: string,
  summary?: CoachAnalysisRequest["summary"]
): CoachReport {
  const cleaned = stripJsonFence(outputText);
  const parsed = JSON.parse(cleaned) as Record<string, unknown>;
  // Online output may omit this score. Keep the local measurement available.
  if (summary && parsed.radarScores && typeof parsed.radarScores === "object" &&
      !Array.isArray(parsed.radarScores) && !("splitSync" in parsed.radarScores)) {
    parsed.radarScores = { ...parsed.radarScores, splitSync: summary.radar.splitSync };
  }
  const validated = CoachReportSchema.parse({
    ...parsed,
    // Never let generated scores reinstate an unassessed synchronization axis.
    ...(summary?.avgSplitStepDeltaMs === null
      ? { overallScore: summary.overallScore, radarScores: { ...summary.radar, splitSync: null } }
      : {}),
    source: "gemini",
    model,
    generatedAt: new Date().toISOString(),
  });
  return validated;
}
