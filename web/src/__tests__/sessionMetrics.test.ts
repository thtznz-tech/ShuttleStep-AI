import { describe, expect, it } from "vitest";
import {
  computeSessionSummary,
  generateOfflineRuleCoachReport,
} from "@/lib/biomechanics/sessionMetrics";
import { generateSimulatedSession } from "@/lib/biomechanics/simulator";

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
      summary.fatigue.firstHalfSplitDeltaMs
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
