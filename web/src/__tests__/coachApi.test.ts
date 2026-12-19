import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  predictWithCustomModel,
  validateAndParseCustomModel,
} from "@/lib/biomechanics/mlClassifier";
import { computeSessionSummary } from "@/lib/biomechanics/sessionMetrics";
import { generateSimulatedSession } from "@/lib/biomechanics/simulator";
import { FEATURE_NAMES, FOOTWORK_CLASSES } from "@/types/badminton";

const mockInteractionsCreate = vi.fn();

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    interactions = {
      create: mockInteractionsCreate,
    };
  },
}));

vi.mock("@vercel/functions", () => ({
  metric: vi.fn(),
}));

import { POST } from "@/app/api/coach/route";

function buildValidRequestBody() {
  const sim = generateSimulatedSession("lunge_ankle_risk", "right");
  const summary = computeSessionSummary(
    sim.events,
    sim.durationSec,
    "front_net",
    "right",
    "physics"
  );
  return {
    sessionId: "sess_test_1",
    sessionTitle: "測試上網專項",
    summary,
  };
}

describe("POST /api/coach & Python->TS ML cross-language parity", () => {
  const origKey = process.env.GEMINI_API_KEY;

  afterEach(() => {
    vi.clearAllMocks();
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
  });

  it("returns 400 on invalid payload", async () => {
    const req = new Request("http://localhost:3000/api/coach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.code).toBe("INVALID_PAYLOAD");
  });

  it("returns 503 with MISSING_API_KEY when GEMINI_API_KEY is unset", async () => {
    delete process.env.GEMINI_API_KEY;
    const req = new Request("http://localhost:3000/api/coach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildValidRequestBody()),
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
    const data = await res.json();
    expect(data.code).toBe("MISSING_API_KEY");
  });

  it("returns validated Gemini CoachReport on valid mocked response", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    mockInteractionsCreate.mockResolvedValueOnce({
      output_text: JSON.stringify({
        overallScore: 68,
        levelAssessment: "基礎進階過渡期",
        executiveSummary: "啟動步 Δt 偏高且弓箭步腳踝翻轉角達警戒值。",
        radarScores: {
          splitSync: 60,
          impactAbsorption: 65,
          ankleStability: 55,
          cadenceRhythm: 78,
          bilateralSymmetry: 72,
        },
        strengths: [
          {
            title: "步頻節奏穩定",
            evidence: "步間週期維持一致",
            impact: "能銜接連續多拍回位",
          },
        ],
        weaknesses: [
          {
            title: "弓箭步翻轉風險",
            severity: "high",
            injuryRisk: "外側翻轉超過 16° 易扭傷",
            rootCause: "腳掌未對齊行進方向",
            evidence: "最大翻轉角超過 20°",
          },
        ],
        timelineCallouts: [
          {
            eventIndex: 2,
            tSec: 2.1,
            footworkClass: "弓箭步煞車",
            verdict: "risk",
            comment: "翻轉風險偏高，需放慢動作校正落點。",
          },
        ],
        drillPlans: [
          {
            name: "慢動作弓箭步對齊",
            target: "翻轉角 < 14°",
            setsReps: "3 組 × 10 次",
            cue: "腳尖朝向來球方向",
          },
        ],
      }),
    });

    const req = new Request("http://localhost:3000/api/coach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildValidRequestBody()),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.source).toBe("gemini");
    expect(data.model).toBe("gemini-4-hydrogen");
    expect(data.overallScore).toBe(68);
    expect(mockInteractionsCreate).toHaveBeenCalledTimes(1);
  });

  it("loads a real custom_model.json trained by ml/train_classifier.py and infers in TypeScript", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "badminton-ml-"));
    const datasetPath = path.join(tmpDir, "dataset.json");
    const modelPath = path.join(tmpDir, "custom_model.json");

    try {
      const samples: Array<{ label: string; features: number[] }> = [];
      for (let c = 0; c < FOOTWORK_CLASSES.length; c++) {
        for (let i = 0; i < 8; i++) {
          const features = new Array<number>(FEATURE_NAMES.length).fill(0);
          features[c] = 10 + (i % 3) * 0.2;
          features[13] = c === 0 ? 15 : 110;
          samples.push({ label: FOOTWORK_CLASSES[c], features });
        }
      }
      fs.writeFileSync(
        datasetPath,
        JSON.stringify({ schemaVersion: 1, featureNames: FEATURE_NAMES, samples })
      );

      const scriptPath = path.resolve(process.cwd(), "..", "ml", "train_classifier.py");
      execFileSync("python", [
        scriptPath,
        "--input",
        datasetPath,
        "--output",
        modelPath,
        "--trees",
        "15",
        "--max-depth",
        "4",
      ]);

      const rawModel = fs.readFileSync(modelPath, "utf8");
      const validated = validateAndParseCustomModel(rawModel);
      expect(validated.ok).toBe(true);
      if (!validated.ok) return;

      expect(validated.model.metrics.cvAccuracy).toBeGreaterThanOrEqual(0.8);

      const testLunge = new Array<number>(FEATURE_NAMES.length).fill(0);
      testLunge[1] = 10.1;
      testLunge[13] = 110;
      const pred = predictWithCustomModel(validated.model, testLunge);
      expect(pred.footworkClass).toBe("lunge");
      expect(pred.probabilities.reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
