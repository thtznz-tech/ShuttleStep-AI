import {
  CustomMLModelSchema,
  FEATURE_NAMES,
  FOOTWORK_CLASSES,
  type CustomMLModel,
  type FootworkClass,
} from "@/types/badminton";

export type ModelValidationResult =
  | { ok: true; model: CustomMLModel }
  | { ok: false; error: string };

export function validateAndParseCustomModel(rawJson: string): ModelValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      error: "模型檔案不是有效的 JSON 格式，請確認您上傳的是 train_classifier.py 輸出的 custom_model.json。",
    };
  }

  const result = CustomMLModelSchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      error: `模型欄位驗證失敗：${result.error.issues[0]?.message ?? "格式不符合規範"}。請重新執行 Python 訓練腳本。`,
    };
  }

  const model = result.data;

  // Verify exact 24 feature ordering matches TypeScript runtime
  for (let i = 0; i < FEATURE_NAMES.length; i++) {
    if (model.featureNames[i] !== FEATURE_NAMES[i]) {
      return {
        ok: false,
        error: `特徵順序不一致（索引 ${i}：預期 ${FEATURE_NAMES[i]}，收到 ${model.featureNames[i]}）。`,
      };
    }
  }

  // Verify exact class ordering
  for (let i = 0; i < FOOTWORK_CLASSES.length; i++) {
    if (model.classes[i] !== FOOTWORK_CLASSES[i]) {
      return {
        ok: false,
        error: `步伐類別順序不一致（索引 ${i}：預期 ${FOOTWORK_CLASSES[i]}）。`,
      };
    }
  }

  // Basic tree bounds validation
  for (let t = 0; t < model.trees.length; t++) {
    const tree = model.trees[t];
    for (let n = 0; n < tree.length; n++) {
      const node = tree[n];
      if (node.f === -1) {
        if (!node.v || node.v.length !== FOOTWORK_CLASSES.length) {
          return {
            ok: false,
            error: `第 ${t + 1} 棵決策樹的葉節點 ${n} 缺少類別機率向量。`,
          };
        }
      } else if (
        node.l < 0 ||
        node.l >= tree.length ||
        node.r < 0 ||
        node.r >= tree.length
      ) {
        return {
          ok: false,
          error: `第 ${t + 1} 棵決策樹的節點 ${n} 子節點索引越界。`,
        };
      }
    }
  }

  return { ok: true, model };
}

export function predictWithCustomModel(
  model: CustomMLModel,
  features: number[]
): { footworkClass: FootworkClass; confidence: number; probabilities: number[] } {
  const scaled = new Array<number>(FEATURE_NAMES.length);
  for (let i = 0; i < FEATURE_NAMES.length; i++) {
    const raw = Number.isFinite(features[i]) ? features[i] : model.scaler.mean[i];
    scaled[i] = (raw - model.scaler.mean[i]) / model.scaler.std[i];
  }

  const agg = new Array<number>(FOOTWORK_CLASSES.length).fill(0);

  for (const tree of model.trees) {
    let idx = 0;
    let safety = 0;
    while (idx >= 0 && idx < tree.length && safety < 64) {
      safety++;
      const node = tree[idx];
      if (node.f === -1 && node.v) {
        for (let c = 0; c < FOOTWORK_CLASSES.length; c++) {
          agg[c] += node.v[c];
        }
        break;
      }
      idx = scaled[node.f] <= node.t ? node.l : node.r;
    }
  }

  const total = agg.reduce((acc, v) => acc + v, 0) || 1;
  const probabilities = agg.map((v) => v / total);

  let bestIdx = 0;
  for (let c = 1; c < probabilities.length; c++) {
    if (probabilities[c] > probabilities[bestIdx]) bestIdx = c;
  }

  return {
    footworkClass: model.classes[bestIdx],
    confidence: Math.round(probabilities[bestIdx] * 1000) / 1000,
    probabilities,
  };
}
