"use client";

import { useState } from "react";
import {
  Check,
  Copy,
  Download,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import {
  FEATURE_VERSION,
  FOOTWORK_CLASSES,
  FOOTWORK_LABELS,
  type ClassifierMode,
  type FootworkClass,
  type LiveFootworkEvent,
  type LabeledSample,
  type StoredMLModelRecord,
} from "@/types/badminton";
import { validateAndParseCustomModel } from "@/lib/biomechanics/mlClassifier";
import { generateSimulatedSession } from "@/lib/biomechanics/simulator";
import {
  exportLabeledDatasetJson,
  triggerFileDownload,
} from "@/lib/storage/indexedDb";

interface MlStudioViewProps {
  labeledSamples: LabeledSample[];
  mlModels: StoredMLModelRecord[];
  activeModelId: string | null;
  classifierMode: ClassifierMode;
  isRecording: boolean;
  latestEvent: LiveFootworkEvent | null;
  participantId: string;
  onParticipantIdChange: (id: string) => void;
  onAddLabeledSamples: (samples: LabeledSample[]) => void;
  onDeleteLabeledSample: (id: string) => void;
  onClearLabeledSamples: () => void;
  onImportModel: (record: StoredMLModelRecord) => void;
  onActivateModel: (id: string) => void;
  onDeleteModel: (id: string) => void;
  onSetClassifierMode: (mode: ClassifierMode) => void;
}

function validationLabel({ metrics }: StoredMLModelRecord["model"]) {
  const simulated = metrics.simulationSamples ? ` · 含 ${metrics.simulationSamples} 筆模擬` : "";
  if (metrics.cvAccuracy === null) return `分組資料不足，無法估算準確率${simulated}`;
  const method = metrics.cvStrategy === "grouped" ? "分組" : "舊版逐筆";
  return `${method} ${metrics.cvFolds} 折準確率 ${(metrics.cvAccuracy * 100).toFixed(1)}%${simulated}`;
}

const TRAIN_CMD =
  "python ml/train_classifier.py --input badminton_labeled_dataset.json --output custom_model.json";

export function MlStudioView({
  labeledSamples,
  mlModels,
  activeModelId,
  classifierMode,
  isRecording,
  latestEvent,
  participantId,
  onParticipantIdChange,
  onAddLabeledSamples,
  onDeleteLabeledSample,
  onClearLabeledSamples,
  onImportModel,
  onActivateModel,
  onDeleteModel,
  onSetClassifierMode,
}: MlStudioViewProps) {
  const [selectedLabel, setSelectedLabel] = useState<FootworkClass>("split_step");
  const [copied, setCopied] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  const activeModel = mlModels.find((m) => m.id === activeModelId);

  const currentSamples = labeledSamples.filter((s) => s.featureVersion === FEATURE_VERSION);
  const otherCount = labeledSamples.length - currentSamples.length;
  const counts = FOOTWORK_CLASSES.map((cls) => ({
    cls,
    count: labeledSamples.filter((s) => s.label === cls).length,
  }));

  // Every run of the built-in generator shares the same synthetic participant.
  const labelParticipant = latestEvent?.source === "simulator" ? "simulator" : participantId.trim();
  const handleCaptureLatest = () => {
    if (!latestEvent || latestEvent.bilateralAvailable === false || !labelParticipant) return;
    onAddLabeledSamples([
      {
        id: `lbl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label: selectedLabel,
        features: [...latestEvent.features],
        featureVersion: FEATURE_VERSION,
        recordedAt: new Date().toISOString(),
        source: latestEvent.source,
        participantId: labelParticipant,
        sessionId: latestEvent.sessionId,
        tMs: latestEvent.tMs,
        summaryText: `${latestEvent.splitStepDeltaMs == null ? "時差無法評估" : "Δt " + latestEvent.splitStepDeltaMs + "ms"} / 峰值 ${latestEvent.brakingPeakG}g / 翻轉 ${latestEvent.ankleRollPeakDeg}°`,
      },
    ]);
  };

  const handleGenerateDemoDataset = () => {
    const generated: LabeledSample[] = [];
    const batchId = Date.now();
    for (const cls of FOOTWORK_CLASSES) {
      const sim = generateSimulatedSession("single_rep_collector", "right", cls);
      const origin = {
        source: "simulator" as const,
        participantId: "simulator",
        sessionId: `demo_${batchId}_${cls}`,
        featureVersion: FEATURE_VERSION,
      };
      const bilateralEvents = sim.events.filter((event) => event.bilateralAvailable !== false);
      for (const ev of bilateralEvents.slice(0, 6)) {
        generated.push({
          id: `demo_${cls}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          label: cls,
          features: [...ev.features],
          recordedAt: new Date().toISOString(),
          ...origin,
          tMs: ev.tMs,
          summaryText: `模擬示範：峰值 ${ev.brakingPeakG}g / ${ev.splitStepDeltaMs == null ? "時差無法評估" : "Δt " + ev.splitStepDeltaMs + "ms"}`,
        });
      }
      // Also synthesize slight natural variations for balanced 10/class demo
      const base = bilateralEvents[0];
      if (base) {
        for (let i = 0; i < 4; i++) {
          const jittered = base.features.map((v, idx) =>
            idx === 23 ? v : Math.round((v * (0.94 + i * 0.04)) * 100) / 100
          );
          generated.push({
            id: `demo_j_${cls}_${Date.now()}_${i}`,
            label: cls,
            features: jittered,
            recordedAt: new Date().toISOString(),
            ...origin,
            tMs: base.tMs,
            summaryText: `模擬變體樣本 #${i + 1}`,
          });
        }
      }
    }
    onAddLabeledSamples(generated);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    setUploadSuccess(null);
    try {
      const text = await file.text();
      const result = validateAndParseCustomModel(text);
      if (!result.ok) {
        setUploadError(result.error);
        return;
      }
      const record: StoredMLModelRecord = {
        id: `mdl_${Date.now()}`,
        name: file.name,
        importedAt: new Date().toISOString(),
        model: result.model,
      };
      onImportModel(record);
      setUploadSuccess(
        `成功匯入「${file.name}」（${validationLabel(result.model)}，引擎：${result.model.backend}）！`
      );
    } catch {
      setUploadError("讀取模型檔案失敗，請確認檔案未損毀。");
    } finally {
      e.target.value = "";
    }
  };

  const handleCopyCmd = async () => {
    try {
      await navigator.clipboard.writeText(TRAIN_CMD);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="space-y-5">
      {/* Workflow Overview Banner */}
      <div className="panel-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">
              標記錄製與自訓機器學習工作坊
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              預設系統採「物理生物力學演算法」開箱即用；當你想針對個人步伐習慣提升分類準確率時，可於此收集標記樣本 → 匯出給 Python 訓練 → 匯回瀏覽器並於頂部一鍵切換至「自訓 ML 模型」。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isRecording}
              onClick={() => onSetClassifierMode("physics")}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium ${
                classifierMode === "physics"
                  ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                  : "border-slate-700 bg-slate-900 text-slate-400"
              }`}
            >
              物理演算法
            </button>
            <button
              type="button"
              disabled={isRecording || !activeModel}
              onClick={() => onSetClassifierMode("custom_ml")}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-40 ${
                classifierMode === "custom_ml"
                  ? "border-amber-400/60 bg-amber-500/20 text-amber-200"
                  : "border-slate-700 bg-slate-900 text-slate-400"
              }`}
            >
              自訓 ML 模型
            </button>
          </div>
        </div>
        {isRecording && (
          <p className="mt-2 text-xs text-amber-200">
            錄製中已鎖定辨識模式與模型。可以匯入新模型，停止錄製後再切換。
          </p>
        )}
      </div>

      {/* Step 1: Collect & Label Samples */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="panel-card rounded-2xl p-5 lg:col-span-6">
          <h3 className="text-sm font-semibold text-white">1. 收集並標記步伐樣本</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {FOOTWORK_CLASSES.map((cls) => {
              const meta = FOOTWORK_LABELS[cls];
              return (
                <button
                  key={cls}
                  type="button"
                  onClick={() => setSelectedLabel(cls)}
                  className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                    selectedLabel === cls
                      ? "border-emerald-400 bg-emerald-500/20 text-white"
                      : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500"
                  }`}
                >
                  <span
                    className="mr-1.5 inline-block h-2 w-2 rounded-full"
                    style={{ backgroundColor: meta.color }}
                  />
                  {meta.zh}
                </button>
              );
            })}
          </div>

          <div className="mt-4 space-y-2 text-xs text-slate-300">
            {latestEvent?.source === "simulator" ? (
              <p>模擬器樣本會歸入同一組。</p>
            ) : (
              <label className="flex flex-wrap items-center gap-2">
                參與者代碼
                <input
                  value={participantId}
                  onChange={(event) => onParticipantIdChange(event.target.value)}
                  placeholder="例如 P01，同一人沿用同一代碼"
                  className="min-w-60 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
              </label>
            )}
            <p className="text-slate-400">同一人或同一場次會分在同一組。每類至少需要兩個獨立組別才能估算準確率。</p>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!latestEvent || latestEvent.bilateralAvailable === false || !labelParticipant}
              onClick={handleCaptureLatest}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Plus className="h-4 w-4" />
              標記最新偵測步伐為「{FOOTWORK_LABELS[selectedLabel].zh}」
            </button>
            <button
              type="button"
              onClick={handleGenerateDemoDataset}
              data-testid="generate-demo-samples-btn"
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25"
            >
              <Sparkles className="h-4 w-4" />
              快速產生示範標記集
            </button>
          </div>

          {latestEvent?.bilateralAvailable === false && (
            <p className="mt-2 text-xs text-amber-200">最新步伐缺少一腳的訊號，請等雙腳資料齊全後再標記。</p>
          )}

          {/* Class Balance Bars */}
          <div className="mt-4 space-y-2">
            {counts.map(({ cls, count }) => (
              <div key={cls} className="grid grid-cols-12 items-center gap-2 text-xs">
                <span className="col-span-4 text-slate-300">{FOOTWORK_LABELS[cls].zh}</span>
                <div className="col-span-6 h-2 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.min(100, count * 6)}%`,
                      backgroundColor: FOOTWORK_LABELS[cls].color,
                    }}
                  />
                </div>
                <span className="col-span-2 text-right text-slate-400 tabular-nums">
                  {count} 筆
                </span>
              </div>
            ))}
          </div>

          {otherCount > 0 && (
            <div className="mt-3 text-xs text-amber-200">
              有 {otherCount} 筆特徵版本不同或未標示。新版調整了落地時間窗與翻轉角算法，建議分開訓練。
              {currentSamples.length > 0 && (
                <button
                  type="button"
                  className="ml-2 underline underline-offset-2"
                  onClick={() => triggerFileDownload(
                    "badminton_labeled_dataset_v2.json", exportLabeledDatasetJson(currentSamples), "application/json"
                  )}
                >
                  只匯出新版 {currentSamples.length} 筆
                </button>
              )}
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
            <span className="text-xs text-slate-400 tabular-nums">
              總計 {labeledSamples.length} 筆（建議每類至少 10–20 筆）
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={labeledSamples.length === 0}
                onClick={() =>
                  triggerFileDownload(
                    "badminton_labeled_dataset.json",
                    exportLabeledDatasetJson(labeledSamples),
                    "application/json"
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
                匯出訓練集 JSON
              </button>
              <button
                type="button"
                disabled={labeledSamples.length === 0}
                onClick={onClearLabeledSamples}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-1.5 text-xs text-slate-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空
              </button>
            </div>
          </div>
        </div>

        {/* Step 2 & 3: Train & Import Model */}
        <div className="panel-card rounded-2xl p-5 lg:col-span-6">
          <h3 className="text-sm font-semibold text-white">2. Python 訓練指令（零相依自動降級）</h3>
          <p className="mt-1 text-xs text-slate-400">
            支援 `scikit-learn` Random Forest 優先；未安裝時自動切換純 Python CART Random Forest，兩者輸出格式完全一致：
          </p>
          <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-emerald-300">
            <code className="flex-1 overflow-x-auto">{TRAIN_CMD}</code>
            <button
              type="button"
              onClick={handleCopyCmd}
              className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:text-white"
              title="複製指令"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>

          <h3 className="mt-5 text-sm font-semibold text-white">
            3. 匯入 `custom_model.json` 並啟用
          </h3>
          <label className="mt-2 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-600 bg-slate-900/60 px-4 py-6 text-center transition hover:border-amber-400/60">
            <Upload className="mb-2 h-6 w-6 text-amber-300" />
            <span className="text-xs font-medium text-slate-200">
              點擊選擇 custom_model.json 上傳驗證
            </span>
            <span className="mt-1 text-[11px] text-slate-400">
              自動驗證 24 維特徵順序、5 類標籤與決策樹結構
            </span>
            <input
              type="file"
              accept="application/json,.json"
              onChange={handleFileUpload}
              data-testid="upload-ml-model-input"
              className="hidden"
            />
          </label>

          {uploadError && (
            <p className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {uploadError}
            </p>
          )}
          {uploadSuccess && (
            <p className="mt-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              {uploadSuccess}
            </p>
          )}

          {/* Imported Models List */}
          {mlModels.length > 0 && (
            <div className="mt-4 space-y-2">
              {mlModels.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                    activeModel?.id === m.id
                      ? "border-amber-400/50 bg-amber-500/10"
                      : "border-slate-800 bg-slate-900/60"
                  }`}
                >
                  <div>
                    <div className="font-semibold text-white">{m.name}</div>
                    <div className="text-[11px] text-slate-400 tabular-nums">
                      {validationLabel(m.model)} ·{" "}
                      {m.model.metrics.sampleCount} 樣本 · {m.model.backend}
                      {m.model.featureVersion === FEATURE_VERSION ? (
                        <span> · 特徵 v{FEATURE_VERSION}</span>
                      ) : (
                        <p className="mt-1 text-amber-200">特徵版本不同或未標示，辨識可能失準。建議以新版樣本重新訓練。</p>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={isRecording}
                      onClick={() => {
                        onActivateModel(m.id);
                        onSetClassifierMode("custom_ml");
                      }}
                      className="rounded-lg bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      啟用模型
                    </button>
                    <button
                      type="button"
                      disabled={isRecording && activeModel?.id === m.id}
                      onClick={() => onDeleteModel(m.id)}
                      className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-400 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      刪除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Confusion Matrix for Active Model */}
      {activeModel?.model.metrics.confusionMatrix && (
        <div className="panel-card rounded-2xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">
              目前模型交叉驗證混淆矩陣 — {activeModel.name}
            </h3>
            <span className="text-xs text-emerald-300 tabular-nums">
              {validationLabel(activeModel.model)}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[460px] border-collapse text-center text-xs tabular-nums">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="p-2 text-left">實際 \ 預測</th>
                  {FOOTWORK_CLASSES.map((c) => (
                    <th key={c} className="p-2">
                      {FOOTWORK_LABELS[c].short}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activeModel.model.metrics.confusionMatrix.map((row, r) => (
                  <tr key={r} className="border-b border-slate-800/50">
                    <td className="p-2 text-left font-medium text-slate-300">
                      {FOOTWORK_LABELS[FOOTWORK_CLASSES[r]].zh}
                    </td>
                    {row.map((val, c) => (
                      <td
                        key={c}
                        className={`p-2 font-semibold ${
                          r === c
                            ? val > 0
                              ? "bg-emerald-500/20 text-emerald-200"
                              : "text-slate-600"
                            : val > 0
                              ? "bg-rose-500/15 text-rose-300"
                              : "text-slate-600"
                        }`}
                      >
                        {val}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Recent Samples Quick List */}
      {labeledSamples.length > 0 && (
        <div className="panel-card rounded-2xl p-5">
          <h3 className="mb-3 text-sm font-semibold text-white">最新標記樣本（顯示前 10 筆）</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {labeledSamples.slice(0, 10).map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-white">
                    {FOOTWORK_LABELS[s.label].zh}
                  </span>
                  <span className="ml-2 text-slate-400">{s.summaryText}</span>
                  <div className="mt-1 text-slate-400">
                    {s.participantId ?? "舊樣本"} · {s.sessionId ?? "缺少場次"}
                    {s.tMs != null && ` · ${s.tMs} ms`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteLabeledSample(s.id)}
                  className="text-slate-500 hover:text-rose-400"
                  title="刪除樣本"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
