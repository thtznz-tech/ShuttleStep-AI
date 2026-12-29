import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CoachReportView } from "@/components/CoachReportView";
import { HistoryTrendsView } from "@/components/HistoryTrendsView";
import {
  computeSessionSummary,
  generateOfflineRuleCoachReport,
} from "@/lib/biomechanics/sessionMetrics";
import { generateSimulatedSession } from "@/lib/biomechanics/simulator";
import { parseGeminiCoachResponse } from "@/lib/ai/coachPrompt";
import { CoachAnalysisRequestSchema, CoachReportSchema, type FootworkEvent } from "@/types/badminton";

describe("session metrics, fatigue decay & offline heuristic report", () => {
  it("computes bounded 5-axis radar scores and fatigue decay on fatigue_decay scenario", () => {
    const sim = generateSimulatedSession("fatigue_decay", "right");
    const summary = computeSessionSummary(
      sim.events,
      sim.durationSec,
      "six_point",
      "right",
      "physics"
    );

    expect(summary.totalSteps).toBe(sim.events.length);
    expect(summary.overallScore).toBeGreaterThanOrEqual(0);
    expect(summary.overallScore).toBeLessThanOrEqual(100);
    for (const val of Object.values(summary.radar)) {
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(100);
    }
    expect(summary.fatigue.secondHalfSplitDeltaMs).toBeGreaterThan(
      summary.fatigue.firstHalfSplitDeltaMs!
    );
    expect(summary.fatigue.fatigueAlert).toBe(true);
  });

  it("generates an explicitly labeled offline_heuristic coach report with trend comparison", () => {
    const balanced = generateSimulatedSession("balanced_six_point", "right");
    const risk = generateSimulatedSession("lunge_ankle_risk", "right");

    const prevSummary = computeSessionSummary(
      risk.events,
      risk.durationSec,
      "front_net",
      "right",
      "physics"
    );
    const currSummary = computeSessionSummary(
      balanced.events,
      balanced.durationSec,
      "front_net",
      "right",
      "physics"
    );

    const report = generateOfflineRuleCoachReport(currSummary, {
      sessionTitle: "上次上網專項",
      overallScore: prevSummary.overallScore,
      avgSplitStepDeltaMs: prevSummary.avgSplitStepDeltaMs,
      maxAnkleRollDeg: prevSummary.maxAnkleRollDeg,
      asymmetryPct: prevSummary.asymmetryPct,
    });

    expect(report.source).toBe("offline_heuristic");
    expect(report.strengths.length).toBeGreaterThanOrEqual(1);
    expect(report.weaknesses.length).toBeGreaterThanOrEqual(1);
    expect(report.drillPlans.length).toBeGreaterThanOrEqual(1);
    expect(report.trendComparison).toContain("上次上網專項");
  });
});

describe("split-step timing availability", () => {
  const first = generateSimulatedSession("balanced_six_point", "right").events[0];
  const step = (ms: number | null, overrides: Partial<FootworkEvent> = {}): FootworkEvent => ({
    ...first, footworkClass: "split_step", splitStepDeltaMs: ms, flags: [], ...overrides,
  });
  const summarize = (...events: FootworkEvent[]) =>
    computeSessionSummary(events, 12, "six_point", "right", "physics");

  it("keeps classified steps without reliable timing, never substituting a lunge delta", () => {
    const summary = summarize(
      step(null, { flags: ["late_split_step"] }),
      step(140, { footworkClass: "lunge" }),
      step(50, { footworkClass: null }),
      step(null, { bilateralAvailable: false })
    );
    expect(summary.totalSteps).toBe(2);
    expect(summary.distribution.split_step).toMatchObject({ count: 1, avgDeltaTMs: null });
    expect(summary.distribution.lunge.avgDeltaTMs).toBe(140);
    expect(summary.anomalyCount).toBe(0);
    expect(summary.avgSplitStepDeltaMs).toBeNull();
    expect(summary.radar.splitSync).toBeNull();
    const r = summary.radar;
    expect(summary.overallScore).toBe(Math.round(
      (0.2 * r.impactAbsorption + 0.25 * r.ankleStability +
        0.15 * r.cadenceRhythm + 0.15 * r.bilateralSymmetry) / 0.75
    ));
    expect(summarize(step(130, { footworkClass: "lunge" })).avgSplitStepDeltaMs).toBeNull();
    expect(summarize().radar.splitSync).toBeNull();
  });

  it("preserves valid timing in just one half without estimating fatigue from other steps", () => {
    for (const [firstMs, secondMs] of [[null, 20], [20, null]] as const) {
      const summary = summarize(step(firstMs), step(secondMs));
      expect(summary.avgSplitStepDeltaMs).toBe(20);
      expect(summary.fatigue).toMatchObject({
        firstHalfSplitDeltaMs: firstMs, secondHalfSplitDeltaMs: secondMs,
        splitDeltaDecayPct: null, fatigueAlert: false,
      });
    }
    const simultaneous = summarize(step(0), step(0));
    expect(simultaneous.avgSplitStepDeltaMs).toBe(0);
    expect(simultaneous.radar.splitSync).toBe(100);
    expect(simultaneous.fatigue.splitDeltaDecayPct).toBeNull();
  });

  it("shows gaps in the report and history instead of zero-valued timing points", () => {
    const events = [step(null)];
    const session = {
      id: "demo", title: "測試", recordedAt: "2026-12-26T00:00:00Z", source: "usb" as const,
      drillContext: "six_point" as const, handedness: "right" as const, classifierMode: "physics" as const,
      durationSec: 12, events, summary: summarize(...events),
    };
    const report = renderToStaticMarkup(createElement(CoachReportView, {
      activeSession: session, sessions: [session],
      onSelectSession: () => {}, onUpdateSessionReport: async () => true,
    }));
    expect(report).toContain("無法評估啟動同步");
    expect(report).toContain("<polyline");
    expect(report).toContain("無法比較");
    const history = renderToStaticMarkup(createElement(HistoryTrendsView, {
      sessions: [session], onOpenSession: () => {}, onDeleteSession: () => {},
    }));
    expect(history).toContain("尚無可評分場次");
    expect(history + report).not.toMatch(/nullms|NaN|>0ms</);
  });

  it("keeps ankle alerts when timing is unknown in offline and generated reports", () => {
    const summary = summarize(
      step(null, { ankleRollPeakDeg: 3 }),
      step(null, { ankleRollPeakDeg: 24, flags: ["high_ankle_roll"] })
    );
    expect(summary.fatigue.fatigueAlert).toBe(true);
    expect(summary.topAnomalies[0].splitStepDeltaMs).toBeNull();
    const previousSummary = {
      sessionTitle: "基線", avgSplitStepDeltaMs: null, overallScore: 75,
      maxAnkleRollDeg: 12, asymmetryPct: 3,
    };
    const report = generateOfflineRuleCoachReport(summary, previousSummary);
    expect(report.trendComparison).not.toContain("Δt");
    expect(JSON.stringify(report)).not.toMatch(/nullms|null%|NaN|啟動步雙腳同步性佳/);
    expect(CoachReportSchema.safeParse(report).success).toBe(true);
    const req = CoachAnalysisRequestSchema.parse({
      sessionId: "test", sessionTitle: "test", summary, previousSummary,
    });
    const generated = parseGeminiCoachResponse(JSON.stringify({
      ...report, overallScore: 16, radarScores: { ...summary.radar, splitSync: 100 },
    }), "mock", req.summary);
    expect(generated.overallScore).toBe(summary.overallScore);
    expect(generated.radarScores.splitSync).toBeNull();

    const timed = summarize(step(20));
    const omitted = parseGeminiCoachResponse(JSON.stringify({
      ...report, radarScores: { ...timed.radar, splitSync: undefined },
    }), "mock", timed);
    expect(omitted.radarScores.splitSync).toBe(timed.radar.splitSync);
  });
});
