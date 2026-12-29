import {
  ANKLE_INVERSION_DANGER_DEG,
  ANKLE_INVERSION_WARN_DEG,
  ANOMALY_LABELS,
  FOOTWORK_CLASSES,
  FOOTWORK_LABELS,
  type ClassDistribution,
  type ClassifierMode,
  type CoachReport,
  type DrillContext,
  type FatigueComparison,
  type FootworkClass,
  type FootworkEvent,
  type Handedness,
  type RadarScores,
  type SessionBiomechanicalSummary,
} from "@/types/badminton";

function clampScore(v: number): number {
  return Math.round(Math.max(15, Math.min(100, v)));
}

function avg(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

// Unknown timing is distinct from equal landing times (0 ms).
function meanDelta(events: FootworkEvent[]): number | null {
  const values = events.map((e) => e.splitStepDeltaMs)
    .filter((ms): ms is number => ms != null && Number.isFinite(ms));
  return values.length ? avg(values) : null;
}

function roundedDelta(ms: number | null): number | null {
  return ms == null ? null : round1(ms);
}

export function computeSessionSummary(
  recordedEvents: FootworkEvent[],
  durationSec: number,
  drillContext: DrillContext,
  handedness: Handedness,
  classifierMode: ClassifierMode
): SessionBiomechanicalSummary {
  // Keep partial detections in the timeline, never score imputed bilateral data.
  const events = recordedEvents.filter((event): event is FootworkEvent & {
    footworkClass: FootworkClass;
    leftPeakG: number;
    rightPeakG: number;
  } => event.bilateralAvailable !== false && event.footworkClass != null &&
    event.leftPeakG != null && event.rightPeakG != null)
    .map((e) => e.splitStepDeltaMs == null && e.flags.includes("late_split_step")
      ? { ...e, flags: e.flags.filter((flag) => flag !== "late_split_step") }
      : e);
  const safeDuration = Math.max(1, round1(durationSec));

  const distribution = Object.fromEntries(
    FOOTWORK_CLASSES.map((cls) => [
      cls,
      { count: 0, ratioPct: 0, avgPeakG: 0, avgAnkleRollDeg: 0, avgDeltaTMs: null },
    ])
  ) as Record<FootworkClass, ClassDistribution>;

  if (events.length === 0) {
    return {
      durationSec: safeDuration,
      totalSteps: 0,
      drillContext,
      handedness,
      classifierMode,
      overallScore: 0,
      radar: {
        splitSync: null,
        impactAbsorption: 0,
        ankleStability: 0,
        cadenceRhythm: 0,
        bilateralSymmetry: 0,
      },
      avgSplitStepDeltaMs: null,
      avgBrakingPeakG: 0,
      maxBrakingPeakG: 0,
      maxAnkleRollDeg: 0,
      avgAnkleRollDeg: 0,
      avgHeelStrikePitchDeg: 0,
      avgStepIntervalMs: 0,
      asymmetryPct: 0,
      anomalyCount: 0,
      distribution,
      fatigue: {
        firstHalfCount: 0,
        secondHalfCount: 0,
        firstHalfSplitDeltaMs: null,
        secondHalfSplitDeltaMs: null,
        splitDeltaDecayPct: null,
        firstHalfPeakG: 0,
        secondHalfPeakG: 0,
        firstHalfAnkleRollDeg: 0,
        secondHalfAnkleRollDeg: 0,
        ankleRollIncreaseDeg: 0,
        fatigueAlert: false,
      },
      topAnomalies: [],
      highlights: [],
    };
  }

  for (const cls of FOOTWORK_CLASSES) {
    const group = events.filter((e) => e.footworkClass === cls);
    distribution[cls] = {
      count: group.length,
      ratioPct: round1((group.length / events.length) * 100),
      avgPeakG: round1(avg(group.map((g) => g.brakingPeakG))),
      avgAnkleRollDeg: round1(avg(group.map((g) => g.ankleRollPeakDeg))),
      avgDeltaTMs: roundedDelta(meanDelta(group)),
    };
  }

  const splitEvents = events.filter((e) => e.footworkClass === "split_step");
  const avgSplitStepDeltaMs = roundedDelta(meanDelta(splitEvents));

  const lungeEvents = events.filter((e) => e.footworkClass === "lunge");
  const impactSource = lungeEvents.length > 0 ? lungeEvents : events;
  const avgBrakingPeakG = round1(avg(impactSource.map((e) => e.brakingPeakG)));
  const maxBrakingPeakG = round1(Math.max(...events.map((e) => e.brakingPeakG)));

  const avgAnkleRollDeg = round1(avg(events.map((e) => e.ankleRollPeakDeg)));
  const maxAnkleRollDeg = round1(Math.max(...events.map((e) => e.ankleRollPeakDeg)));
  const avgHeelStrikePitchDeg = round1(avg(impactSource.map((e) => e.heelStrikePitchDeg)));
  const avgStepIntervalMs = Math.round(avg(events.map((e) => e.stepIntervalMs)));

  const bilateralEvents = splitEvents.length > 0 ? splitEvents : events;
  const avgAsym = avg(
    bilateralEvents.map(
      (e) =>
        (Math.abs(e.leftPeakG - e.rightPeakG) /
          Math.max(1.0, (e.leftPeakG + e.rightPeakG) / 2)) *
        100
    )
  );
  const asymmetryPct = round1(avgAsym);

  // Interval coefficient of variation for rhythm score
  const intervals = events.map((e) => e.stepIntervalMs);
  const meanInt = avg(intervals) || 1;
  const stdInt = Math.sqrt(
    avg(intervals.map((x) => (x - meanInt) * (x - meanInt)))
  );
  const cv = stdInt / meanInt;

  const radar: RadarScores = {
    splitSync: avgSplitStepDeltaMs == null ? null : clampScore(100 - Math.max(0, avgSplitStepDeltaMs - 14) * 1.45),
    impactAbsorption: clampScore(100 - Math.max(0, avgBrakingPeakG - 5.0) * 11.5),
    ankleStability: clampScore(
      100 -
        Math.max(0, avgAnkleRollDeg - 9.5) * 3.8 -
        Math.max(0, maxAnkleRollDeg - ANKLE_INVERSION_WARN_DEG) * 2.2
    ),
    cadenceRhythm: clampScore(100 - Math.max(0, cv - 0.14) * 115),
    bilateralSymmetry: clampScore(100 - Math.max(0, asymmetryPct - 6) * 2.2),
  };

  const otherAxes = radar.impactAbsorption * 0.2 +
    radar.ankleStability * 0.25 +
    radar.cadenceRhythm * 0.15 +
    radar.bilateralSymmetry * 0.15;
  const overallScore = Math.round(
    radar.splitSync == null ? otherAxes / 0.75 : radar.splitSync * 0.25 + otherAxes
  );

  // First-half vs second-half fatigue decay
  const mid = Math.max(1, Math.floor(events.length / 2));
  const firstHalf = events.slice(0, mid);
  const secondHalf = events.slice(mid);

  const firstSplits = firstHalf.filter((e) => e.footworkClass === "split_step");
  const secondSplits = secondHalf.filter((e) => e.footworkClass === "split_step");
  const firstSplit = meanDelta(firstSplits);
  const secondSplit = meanDelta(secondSplits);
  const splitDeltaDecayPct = firstSplit != null && firstSplit > 1 && secondSplit != null
    ? round1(((secondSplit - firstSplit) / firstSplit) * 100)
    : null;

  const firstPeakG = avg(firstHalf.map((e) => e.brakingPeakG));
  const secondPeakG = secondHalf.length > 0 ? avg(secondHalf.map((e) => e.brakingPeakG)) : firstPeakG;

  const firstRoll = avg(firstHalf.map((e) => e.ankleRollPeakDeg));
  const secondRoll = secondHalf.length > 0 ? avg(secondHalf.map((e) => e.ankleRollPeakDeg)) : firstRoll;
  const ankleRollIncreaseDeg = round1(secondRoll - firstRoll);

  const fatigue: FatigueComparison = {
    firstHalfCount: firstHalf.length,
    secondHalfCount: secondHalf.length,
    firstHalfSplitDeltaMs: roundedDelta(firstSplit),
    secondHalfSplitDeltaMs: roundedDelta(secondSplit),
    splitDeltaDecayPct,
    firstHalfPeakG: round1(firstPeakG),
    secondHalfPeakG: round1(secondPeakG),
    firstHalfAnkleRollDeg: round1(firstRoll),
    secondHalfAnkleRollDeg: round1(secondRoll),
    ankleRollIncreaseDeg,
    fatigueAlert: (splitDeltaDecayPct != null && splitDeltaDecayPct >= 18) || ankleRollIncreaseDeg >= 3.0,
  };

  const t0 = recordedEvents[0].tMs;
  const anomalyEvents = events.filter((e) => e.flags.length > 0);
  const topAnomalies = anomalyEvents
    .sort((a, b) => b.flags.length * 10 + b.ankleRollPeakDeg - (a.flags.length * 10 + a.ankleRollPeakDeg))
    .slice(0, 6)
    .map((e) => ({
      eventId: e.id,
      index: e.index,
      tSec: round1((e.tMs - t0) / 1000),
      footworkClass: e.footworkClass,
      flags: e.flags,
      splitStepDeltaMs: e.splitStepDeltaMs,
      brakingPeakG: e.brakingPeakG,
      ankleRollPeakDeg: e.ankleRollPeakDeg,
      heelStrikePitchDeg: e.heelStrikePitchDeg,
      note: e.flags.map((f) => ANOMALY_LABELS[f].zh).join("、"),
    }));

  const cleanEvents = events.filter((e): e is typeof e & { splitStepDeltaMs: number } =>
    e.flags.length === 0 && e.splitStepDeltaMs != null);
  const highlights = cleanEvents
    .sort((a, b) => a.ankleRollPeakDeg + a.splitStepDeltaMs * 0.2 - (b.ankleRollPeakDeg + b.splitStepDeltaMs * 0.2))
    .slice(0, 3)
    .map((e) => ({
      eventId: e.id,
      index: e.index,
      tSec: round1((e.tMs - t0) / 1000),
      footworkClass: e.footworkClass,
      note: `Δt ${e.splitStepDeltaMs}ms、翻轉 ${e.ankleRollPeakDeg}°、峰值 ${e.brakingPeakG}g，落地穩定俐落。`,
    }));

  return {
    durationSec: safeDuration,
    totalSteps: events.length,
    drillContext,
    handedness,
    classifierMode,
    overallScore,
    radar,
    avgSplitStepDeltaMs,
    avgBrakingPeakG,
    maxBrakingPeakG,
    maxAnkleRollDeg,
    avgAnkleRollDeg,
    avgHeelStrikePitchDeg,
    avgStepIntervalMs,
    asymmetryPct,
    anomalyCount: anomalyEvents.length,
    distribution,
    fatigue,
    topAnomalies,
    highlights,
  };
}

export function generateOfflineRuleCoachReport(
  summary: SessionBiomechanicalSummary,
  previousSummary?: {
    sessionTitle: string;
    overallScore: number;
    avgSplitStepDeltaMs: number | null;
    maxAnkleRollDeg: number;
    asymmetryPct: number;
  }
): CoachReport {
  const strengths: CoachReport["strengths"] = [];
  const weaknesses: CoachReport["weaknesses"] = [];
  const drillPlans: CoachReport["drillPlans"] = [];

  if (summary.radar.splitSync != null && summary.radar.splitSync >= 75) {
    strengths.push({
      title: "啟動步雙腳同步性佳",
      evidence: `平均雙腳啟動時差 Δt 為 ${summary.avgSplitStepDeltaMs} ms（啟動評分 ${summary.radar.splitSync}）。`,
      impact: "能更早壓縮身體彈性勢能，在對手擊球瞬間往六點方向啟動。",
    });
  }
  if (summary.radar.ankleStability >= 75) {
    strengths.push({
      title: "落地腳踝側向穩定度理想",
      evidence: `平均翻轉角 ${summary.avgAnkleRollDeg}°（最大 ${summary.maxAnkleRollDeg}°）。`,
      impact: "降低急停轉向時腳踝內翻扭傷風險，回中蹬地傳力更直接。",
    });
  }
  if (summary.radar.bilateralSymmetry >= 78) {
    strengths.push({
      title: "左右腳衝擊負荷均衡",
      evidence: `左右腳峰值衝擊不對稱率僅 ${summary.asymmetryPct}%。`,
      impact: "有助於避免單側膝踝長期代償累積疲勞。",
    });
  }
  if (strengths.length === 0) {
    strengths.push({
      title: "訓練資料完整捕捉成功",
      evidence: `共記錄 ${summary.totalSteps} 個有效步伐事件（總長 ${summary.durationSec} 秒）。`,
      impact: "已建立個人生物力學基線，後續可量化追蹤修正成效。",
    });
  }

  if (summary.avgSplitStepDeltaMs != null && summary.avgSplitStepDeltaMs > 32) {
    weaknesses.push({
      title: "啟動步雙腳落地不同步（偏慢）",
      severity: summary.avgSplitStepDeltaMs > 50 ? "high" : "medium",
      injuryRisk: "單腳先落地容易造成啟動延遲，迫使後續大跨步煞車拉傷股四頭與阿基里斯腱。",
      rootCause: "預判節奏偏晚或準備站姿重心偏單腳，導致雙腳未同步離地與觸地。",
      evidence: `平均啟動時差 Δt 達 ${summary.avgSplitStepDeltaMs} ms（建議目標 < 25 ms）。`,
    });
    drillPlans.push({
      name: "節拍器雙腳同步啟動步（Split-Step Sync）",
      target: "將雙腳 Δt 壓低至 25 ms 以內",
      setsReps: "3 組 × 45 秒（組間休 30 秒）",
      cue: "聽到拍點時想像「雙腳前腳掌同時輕彈」，重心落在兩腳掌內側。",
    });
  }

  if (summary.maxAnkleRollDeg >= ANKLE_INVERSION_WARN_DEG) {
    weaknesses.push({
      title: "急停與弓箭步落地腳踝內翻角偏大",
      severity: summary.maxAnkleRollDeg >= ANKLE_INVERSION_DANGER_DEG ? "high" : "medium",
      injuryRisk: `負重落地外側內翻超過 ${ANKLE_INVERSION_WARN_DEG}° 為羽球急性踝關節內翻扭傷的高風險警戒區。`,
      rootCause: "煞車腳掌外緣著地未對齊行進方向，或疲勞後腓骨長短肌穩定力下降。",
      evidence: `最大有效落地內翻角達 ${summary.maxAnkleRollDeg}°（平均 ${summary.avgAnkleRollDeg}°）。`,
    });
    drillPlans.push({
      name: "慢動作上網弓箭步對齊練習",
      target: "保持腳尖與膝蓋同向，將最大落地內翻角降至 < 18°",
      setsReps: "3 組 × 每側 10 次",
      cue: "先以腳跟輕滾過前腳掌，感受足弓吃力而非鞋外側頂地。",
    });
  }

  if (summary.fatigue.fatigueAlert) {
    const decay = summary.fatigue.splitDeltaDecayPct;
    const timing = decay == null ? "" : `後半段啟動 Δt 變化 ${decay > 0 ? "+" : ""}${decay}%，`;
    weaknesses.push({
      title: "前後半段動作指標出現變化",
      severity: "medium",
      injuryRisk: "請回看前後半段的落地姿勢，單靠這些變化無法判定受傷風險。",
      rootCause: "可核對兩段練習的步伐組成及強度是否相近。",
      evidence: `${timing}腳踝翻轉角變化 ${summary.fatigue.ankleRollIncreaseDeg > 0 ? "+" : ""}${summary.fatigue.ankleRollIncreaseDeg}°。`,
    });
    drillPlans.push({
      name: "間歇米字步抗疲勞組（20s 快 / 15s 慢）",
      target: decay == null ? "維持後半段腳踝穩定度" : "維持後半段啟動同步與腳踝穩定度",
      setsReps: "4 組 × 3 回合",
      cue: "越累越要縮短最後一步步伐，用小碎步控制煞車。",
    });
  }

  if (weaknesses.length === 0) {
    weaknesses.push({
      title: "仍有進階爆發力優化空間",
      severity: "low",
      injuryRisk: "目前整體風險低，注意在高強度連續多拍下維持動作一致。",
      rootCause: "各項指標已在良好範圍，下一步應挑戰更短步間週期與更高強度對抗。",
      evidence: `最高煞車峰值 ${summary.maxBrakingPeakG}g、不對稱率 ${summary.asymmetryPct}%。`,
    });
  }

  if (drillPlans.length === 0) {
    drillPlans.push({
      name: "六點隨機反應米字步",
      target: "維持雙腳對稱與高步頻節奏",
      setsReps: "3 組 × 60 秒",
      cue: "每次擊球揮拍後立刻完成回中啟動步。",
    });
  }

  const timelineCallouts: CoachReport["timelineCallouts"] = [
    ...summary.topAnomalies.slice(0, 4).map((a) => ({
      eventIndex: a.index,
      tSec: a.tSec,
      footworkClass: FOOTWORK_LABELS[a.footworkClass].zh,
      verdict: (a.flags.includes("high_ankle_roll") || a.flags.includes("low_jump_control")
        ? "risk"
        : "warn") as "risk" | "warn",
      comment: `${a.note}（峰值 ${a.brakingPeakG}g / 翻轉 ${a.ankleRollPeakDeg}°${a.splitStepDeltaMs == null ? "" : ` / Δt ${a.splitStepDeltaMs}ms`}）`,
    })),
    ...summary.highlights.slice(0, 2).map((h) => ({
      eventIndex: h.index,
      tSec: h.tSec,
      footworkClass: FOOTWORK_LABELS[h.footworkClass].zh,
      verdict: "good" as const,
      comment: h.note,
    })),
  ].sort((a, b) => a.eventIndex - b.eventIndex);

  let trendComparison: string | undefined;
  if (previousSummary) {
    const scoreDiff = summary.overallScore - previousSummary.overallScore;
    const dtDiff = summary.avgSplitStepDeltaMs == null || previousSummary.avgSplitStepDeltaMs == null
      ? null : round1(summary.avgSplitStepDeltaMs - previousSummary.avgSplitStepDeltaMs);
    const timing = dtDiff == null ? "" : `、啟動 Δt ${dtDiff >= 0 ? "+" : ""}${dtDiff} ms`;
    const rollDiff = round1(summary.maxAnkleRollDeg - previousSummary.maxAnkleRollDeg);
    trendComparison = `相較「${previousSummary.sessionTitle}」：綜合評分 ${scoreDiff >= 0 ? "+" : ""}${scoreDiff} 分${timing}、最大翻轉角 ${rollDiff >= 0 ? "+" : ""}${rollDiff}°。`;
  }

  const level =
    summary.overallScore >= 85
      ? "進階競技水準"
      : summary.overallScore >= 72
        ? "中階穩定水準"
        : summary.overallScore >= 58
          ? "基礎發展水準"
          : "需優先矯正基本動作";

  return {
    source: "offline_heuristic",
    model: "local-biomechanics-rules",
    generatedAt: new Date().toISOString(),
    overallScore: summary.overallScore,
    levelAssessment: level,
    executiveSummary: `【離線規則預覽・非 Gemini AI】本次共偵測 ${summary.totalSteps} 個有效步伐（${summary.anomalyCount} 個異常標記），綜合評分 ${summary.overallScore} 分。連網並設定 GEMINI_API_KEY 後，可呼叫 Gemini 4 Hydrogen 產出更個人化的生物力學深度解析與課表。`,
    radarScores: { ...summary.radar },
    strengths,
    weaknesses,
    timelineCallouts,
    drillPlans,
    trendComparison,
  };
}
