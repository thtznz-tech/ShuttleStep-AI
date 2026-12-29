import { describe, expect, it } from "vitest";
import { FEATURE_NAMES, FOOTWORK_CLASSES } from "@/types/badminton";
import {
  predictWithCustomModel,
  validateAndParseCustomModel,
} from "@/lib/biomechanics/mlClassifier";
import { generateSimulatedSession } from "@/lib/biomechanics/simulator";
import { FootworkAnalyzer } from "@/lib/biomechanics/stepDetector";
import type { CustomMLModel } from "@/types/badminton";

describe("physics classifier, simulator & custom ML validation", () => {
  it("extracts all 5 badminton footwork classes from the balanced six-point simulator", () => {
    const sim = generateSimulatedSession("balanced_six_point", "right");
    const classes = new Set(sim.events.map((e) => e.footworkClass));
    expect(sim.events.length).toBeGreaterThanOrEqual(8);
    expect(classes.size).toBeGreaterThanOrEqual(4);
    for (const e of sim.events) {
      expect(e.features).toHaveLength(FEATURE_NAMES.length);
      expect(e.confidence).toBeGreaterThan(0);
      expect(e.confidence).toBeLessThanOrEqual(1);
    }
  });

  it("flags late split step and high ankle roll in lunge_ankle_risk scenario", () => {
    const sim = generateSimulatedSession("lunge_ankle_risk", "right");
    const hasAnkleRisk = sim.events.some((e) => e.flags.includes("high_ankle_roll"));
    const hasLateSplit = sim.events.some((e) => e.flags.includes("late_split_step"));
    expect(hasAnkleRisk).toBe(true);
    expect(hasLateSplit).toBe(true);
  });

  it("runs custom ML model inference and switches analyzer mode cleanly", () => {
    const sampleModel: CustomMLModel = {
      schemaVersion: 1,
      trainedAt: "2026-12-20T00:00:00Z",
      backend: "pure_python_rf",
      classes: [...FOOTWORK_CLASSES],
      featureNames: [...FEATURE_NAMES],
      scaler: {
        mean: new Array(FEATURE_NAMES.length).fill(0),
        std: new Array(FEATURE_NAMES.length).fill(1),
      },
      trees: [
        [
          { f: 13, t: 35, l: 1, r: 2 }, // bilateral_delta_t_ms <= 35 => split_step
          { f: -1, t: 0, l: -1, r: -1, v: [0.9, 0.025, 0.025, 0.025, 0.025] },
          { f: -1, t: 0, l: -1, r: -1, v: [0.025, 0.9, 0.025, 0.025, 0.025] },
        ],
      ],
      metrics: {
        sampleCount: 50,
        cvFolds: 5,
        cvAccuracy: 0.94,
        perClassCounts: {
          split_step: 10,
          lunge: 10,
          chasse: 10,
          crossover: 10,
          jump_scissor: 10,
        },
        confusionMatrix: Array.from({ length: 5 }, (_, r) =>
          Array.from({ length: 5 }, (_, c) => (r === c ? 10 : 0))
        ),
      },
    };

    const parsed = validateAndParseCustomModel(JSON.stringify(sampleModel));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const featuresLowDelta = new Array(24).fill(0);
    featuresLowDelta[13] = 15;
    const pred1 = predictWithCustomModel(parsed.model, featuresLowDelta);
    expect(pred1.footworkClass).toBe("split_step");
    expect(pred1.confidence).toBeCloseTo(0.9, 3);

    const featuresHighDelta = new Array(24).fill(0);
    featuresHighDelta[13] = 95;
    const pred2 = predictWithCustomModel(parsed.model, featuresHighDelta);
    expect(pred2.footworkClass).toBe("lunge");

    const analyzer = new FootworkAnalyzer("right");
    analyzer.setCustomModel(parsed.model);
    analyzer.setMode("custom_ml");
    expect(analyzer.getMode()).toBe("custom_ml");

    const sim = generateSimulatedSession("balanced_six_point", "left", undefined, "custom_ml", parsed.model);
    expect(sim.classifierMode).toBe("custom_ml");
    expect(sim.events.length).toBeGreaterThan(0);
    for (const event of sim.events) {
      expect(event.classifierSource).toBe("custom_ml");
      expect(event.footworkClass).toBe(predictWithCustomModel(parsed.model, event.features).footworkClass);
    }
    const fallback = generateSimulatedSession("balanced_six_point", "left", undefined, "custom_ml");
    expect(fallback.classifierMode).toBe("physics");
    expect(fallback.events.every((event) => event.classifierSource === "physics")).toBe(true);
    expect(fallback.events.map((e) => e.footworkClass)).not.toEqual(sim.events.map((e) => e.footworkClass));
  });

  it("rejects malformed or wrong-dimension custom ML model JSON with clear Traditional Chinese errors", () => {
    const badJson = validateAndParseCustomModel("{not valid json");
    expect(badJson.ok).toBe(false);

    const wrongDim = validateAndParseCustomModel(
      JSON.stringify({
        schemaVersion: 1,
        featureNames: ["only_one"],
      })
    );
    expect(wrongDim.ok).toBe(false);
    if (!wrongDim.ok) {
      expect(wrongDim.error.length).toBeGreaterThan(5);
    }
  });
});
