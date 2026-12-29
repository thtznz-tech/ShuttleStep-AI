import { describe, expect, it } from "vitest";
import {
  predictWithCustomModel,
  validateAndParseCustomModel,
  validateCustomModel,
} from "@/lib/biomechanics/mlClassifier";
import { FEATURE_NAMES, FOOTWORK_CLASSES, type CustomMLModel, type TreeNode } from "@/types/badminton";

const features = FEATURE_NAMES.map(() => 0);
const leaf: TreeNode = { f: -1, t: 0, l: -1, r: -1, v: [0.3, 0.7, 0, 0, 0] };
const root = { f: 0, t: 0, l: 1, r: 2 };

function modelWith(...trees: TreeNode[][]): CustomMLModel {
  return {
    schemaVersion: 1,
    trainedAt: "2026-12-20T00:00:00Z",
    backend: "pure_python_rf",
    featureNames: [...FEATURE_NAMES],
    classes: [...FOOTWORK_CLASSES],
    scaler: { mean: features, std: FEATURE_NAMES.map(() => 1) },
    metrics: {
      sampleCount: 10,
      cvFolds: 2,
      cvAccuracy: 1,
      perClassCounts: { split_step: 5, lunge: 5 },
      confusionMatrix: FOOTWORK_CLASSES.map((_, r) =>
        FOOTWORK_CLASSES.map((_, c) => (r === c && r < 2 ? 5 : 0))
      ),
    },
    trees,
  };
}

function leftChain(branchCount: number): TreeNode[] {
  const tree: TreeNode[] = [];
  for (let i = 0; i < branchCount; i++) {
    tree.push({ ...root, l: 2 * i + 2, r: 2 * i + 1 }, leaf);
  }
  tree.push(leaf);
  return tree;
}

describe("custom decision tree integrity", () => {
  it("checks both branches on file import and when restoring stored models", () => {
    const model = modelWith([root, leaf, { ...root, l: 0, r: 3 }, leaf]);
    expect(validateAndParseCustomModel(JSON.stringify(model)).ok).toBe(false);
    expect(validateCustomModel(model).ok).toBe(false);
  });

  it("rejects unreachable nodes and invalid leaf links", () => {
    expect(validateCustomModel(modelWith([leaf, leaf])).ok).toBe(false);
    expect(validateCustomModel(modelWith([{ ...leaf, l: 0 }])).ok).toBe(false);
  });

  it("accepts a leaf at the last allowed step and rejects one step more", () => {
    const limit = modelWith(leftChain(63));
    expect(validateCustomModel(limit).ok).toBe(true);
    expect(predictWithCustomModel(limit, features).confidence).toBe(0.7);
    const tooDeep = modelWith(leftChain(64));
    expect(validateCustomModel(tooDeep).ok).toBe(false);
    expect(() => predictWithCustomModel(tooDeep, features)).toThrow();
  });

  const invalidTrees: [string, TreeNode[]][] = [
    ["cycle", [{ ...root, l: 0, r: 0 }]],
    ["out-of-range link", [{ ...root, l: 3 }, leaf, leaf]],
    ["missing probabilities", [{ ...leaf, v: undefined }]],
    ["zero probability mass", [{ ...leaf, v: [0, 0, 0, 0, 0] }]],
    ["excess probability mass", [{ ...leaf, v: [0.6, 0.6, 0, 0, 0] }]],
    ["negative probability", [{ ...leaf, v: [0.5, -0.1, 0.6, 0, 0] }]],
  ];
  it.each(invalidTrees)("rejects a %s even if another tree would vote", (_, tree) => {
    const model = modelWith([leaf], tree);
    expect(validateAndParseCustomModel(JSON.stringify(model)).ok).toBe(false);
    expect(() => predictWithCustomModel(model, features)).toThrow();
  });
});
