import { describe, expect, it } from "vitest";
import { createTelemetryBuffer, pushTelemetrySample } from "@/components/LiveWaveformCanvas";
import { extractEventFeaturesFromWindow } from "@/lib/biomechanics/features";
import { computeSessionSummary } from "@/lib/biomechanics/sessionMetrics";
import { generateSimulatedSession } from "@/lib/biomechanics/simulator";
import { classifyPhysicsRule, evaluateAnomalyFlags, FootworkAnalyzer } from "@/lib/biomechanics/stepDetector";
import type { FootworkEvent } from "@/types/badminton";

describe("bilateral event quality", () => {
  it("requires loaded inversion on the same shoe at the same instant for the report and live alert", () => {
    const sim = generateSimulatedSession("balanced_six_point");
    const left = { ...sim.leftCalibrated[0], rollDeg: -32, accMagG: 1, isStationary: false };
    const right = { ...sim.rightCalibrated[0], rollDeg: 12, accMagG: 6, isStationary: false };
    const impact = { ...left, accMagG: 4, rollDeg: -12 };
    const flags = (sample: typeof left) => {
      const { metrics } = extractEventFeaturesFromWindow([impact, sample], [right], "right", 700);
      return evaluateAnomalyFlags("lunge", metrics);
    };
    expect(flags(left)).not.toContain("high_ankle_roll");
    expect(flags({ ...left, accMagG: 4, isStationary: true })).not.toContain("high_ankle_roll");
    expect(flags({ ...left, accMagG: 4 })).toContain("high_ankle_roll");
    const buffer = createTelemetryBuffer();
    pushTelemetrySample(buffer, impact);
    pushTelemetrySample(buffer, left);
    expect(buffer.leftOrientation.alert).toBe("none");
    pushTelemetrySample(buffer, { ...left, accMagG: 4 });
    expect(buffer.leftOrientation.alert).toBe("danger");
  });

  it("keeps mirrored scripts equivalent including both normal and flagged landings", () => {
    for (const scenario of ["balanced_six_point", "lunge_ankle_risk", "fatigue_decay"] as const) {
      const summarize = (e: FootworkEvent) => [e.footworkClass, e.splitStepDeltaMs, e.flags, e.ankleRollPeakDeg];
      const left = generateSimulatedSession(scenario, "left").events;
      const right = generateSimulatedSession(scenario, "right").events;
      expect(left.length).toBe(scenario === "lunge_ankle_risk" ? 9 : 10);
      expect(left.map(summarize)).toEqual(right.map(summarize));
    }
  });

  it("expires a trigger on a silent shoe, withholds classification, then resumes bilateral scoring", () => {
    const sim = generateSimulatedSession("balanced_six_point");
    const analyzer = new FootworkAnalyzer();
    const events: FootworkEvent[] = [];
    for (let i = 0; i < sim.leftCalibrated.length; i++) {
      for (const sample of [sim.leftCalibrated[i], sim.rightCalibrated[i]]) {
        if (sample.foot === "right" && sample.tMs >= 2100 && sample.tMs < 5000) continue;
        const event = analyzer.pushSample(sample);
        if (event) events.push(event);
      }
    }
    const partial = events.filter((e) => e.bilateralAvailable === false);
    expect(partial.some((e) => e.tMs > 2500 && e.tMs < 5000)).toBe(true);
    expect(partial.every((e) => e.footworkClass === null && e.splitStepDeltaMs === null)).toBe(true);
    expect(events.some((e) => e.tMs > 6500 && e.bilateralAvailable)).toBe(true);
    const summary = computeSessionSummary(events, 11, "six_point", "right", "physics");
    expect(summary.totalSteps).toBe(events.length - partial.length);
    expect(computeSessionSummary(partial, 11, "six_point", "right", "physics").overallScore).toBe(0);
  });

  it("separates soft lunges, brief shuffles, low jumps and sustained turns", () => {
    const sim = generateSimulatedSession("balanced_six_point");
    const { metrics } = extractEventFeaturesFromWindow([], [], "right", 800);
    const base = { ...metrics, domPeakG: 3, nonDomPeakG: 2.8, domIsLeading: 1, peakGRatio: 1.1,
      bilateralDeltaTMs: 70, domAirTimeMs: 30, nonDomAirTimeMs: 30, bilateralAirTimeMs: 30 };
    expect(sim.events[0].footworkClass).toBe("split_step");
    expect(classifyPhysicsRule(base).footworkClass).toBe("chasse");
    expect(classifyPhysicsRule({ ...base, domAirTimeMs: 60, nonDomAirTimeMs: 60,
      bilateralAirTimeMs: 60 }).footworkClass).toBe("split_step");
    expect(classifyPhysicsRule({ ...base, domPeakG: 4.5, peakGRatio: 1.8,
      domPitchMaxDeg: 15, bilateralDeltaTMs: 140 }).footworkClass).toBe("lunge");
    expect(classifyPhysicsRule({ ...base, domYawRateAbsMaxDps: 265, midAirYawDeg: 30 }).footworkClass)
      .toBe("crossover");
  });
});
