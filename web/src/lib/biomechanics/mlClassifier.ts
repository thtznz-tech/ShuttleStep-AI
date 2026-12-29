import {
  CustomMLModelSchema,
  FEATURE_NAMES,
  FOOTWORK_CLASSES,
  type CustomMLModel,
  type FootworkClass,
  type TreeNode,
} from "@/types/badminton";

export type ModelValidationResult =
  | { ok: true; model: CustomMLModel }
  | { ok: false; error: string };

// The original inference loop visits up to 64 nodes, including the leaf.
const MAX_PATH_NODES = 64;

function validLeaf(node: TreeNode): node is TreeNode & { v: number[] } {
  const { l, r, v } = node;
  if (l !== -1 || r !== -1 || !v || v.length !== FOOTWORK_CLASSES.length) return false;
  let sum = 0;
  for (const p of v) {
    if (!Number.isFinite(p) || p < 0 || p > 1) return false;
    sum += p;
  }
  return Math.abs(sum - 1) <= 1e-6;
}

function treeProblem(tree: TreeNode[]): string | null {
  const visited = new Uint8Array(tree.length);

  function visit(index: number, pathLength: number): string | null {
    if (pathLength > MAX_PATH_NODES) return `路徑超過 ${MAX_PATH_NODES} 個節點。`;
    const node = tree[index];
    if (!node) return `子節點索引 ${index} 越界。`;
    if (visited[index]) return `節點 ${index} 形成循環或被重複引用。`;
    visited[index] = 1;
    if (node.f === -1) {
      return validLeaf(node) ? null : `葉節點 ${index} 的子節點索引或類別機率無效。`;
    }
    return visit(node.l, pathLength + 1) ?? visit(node.r, pathLength + 1);
  }

  const problem = visit(0, 1);
  if (problem) return problem;
  const unreachable = visited.indexOf(0);
  return unreachable < 0 ? null : `無法從根節點抵達節點 ${unreachable}。`;
}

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

  return validateCustomModel(parsed);
}

export function validateCustomModel(candidate: unknown): ModelValidationResult {
  const result = CustomMLModelSchema.safeParse(candidate);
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

  for (const [index, tree] of model.trees.entries()) {
    const problem = treeProblem(tree);
    if (problem) return { ok: false, error: `第 ${index + 1} 棵決策樹驗證失敗，${problem}` };
  }

  return { ok: true, model };
}

function predictTree(tree: TreeNode[], scaled: number[], treeNumber: number): number[] {
  let index = 0;
  for (let step = 0; step < MAX_PATH_NODES; step++) {
    const node = tree[index];
    if (!node) break;
    if (node.f === -1) {
      if (validLeaf(node)) return node.v;
      break;
    }
    const value = scaled[node.f];
    if (!Number.isFinite(value) || !Number.isFinite(node.t)) break;
    index = value <= node.t ? node.l : node.r;
  }
  throw new Error(`第 ${treeNumber} 棵決策樹推論失敗，無法抵達有效的葉節點。`);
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

  if (!model.trees.length) throw new Error("模型缺少決策樹。");
  for (const [index, tree] of model.trees.entries()) {
    const vote = predictTree(tree, scaled, index + 1);
    for (let c = 0; c < FOOTWORK_CLASSES.length; c++) {
      agg[c] += vote[c];
    }
  }

  const total = agg.reduce((acc, v) => acc + v, 0);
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
