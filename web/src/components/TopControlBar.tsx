"use client";

import { Activity, Cpu, Leaf, Radio, Sparkles, Usb } from "lucide-react";
import { FEATURE_VERSION, type ClassifierMode, type ReceiverStatus, type StoredMLModelRecord } from "@/types/badminton";

export type ConnectionSource = "none" | "usb" | "simulator";

interface TopControlBarProps {
  connectionSource: ConnectionSource;
  receiverStatus: ReceiverStatus | null;
  classifierMode: ClassifierMode;
  isRecording: boolean;
  activeModel: StoredMLModelRecord | null;
  ecoMode: boolean;
  onToggleClassifier: () => void;
  onToggleEcoMode: () => void;
}

export function TopControlBar({
  connectionSource,
  receiverStatus,
  classifierMode,
  isRecording,
  activeModel,
  ecoMode,
  onToggleClassifier,
  onToggleEcoMode,
}: TopControlBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#0B1117]/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-400">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold tracking-tight text-white sm:text-lg">
                ShuttleStep AI
              </h1>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                ESP-NOW 100Hz
              </span>
            </div>
            <p className="text-xs text-slate-400">
              雙腳羽球腳步辨識 × Gemini 生物力學教練
            </p>
          </div>
        </div>

        {/* Status & Quick Toggles */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Connection Status Pill */}
          <div
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium tabular-nums ${
              connectionSource === "usb"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : connectionSource === "simulator"
                  ? "border-sky-500/40 bg-sky-500/10 text-sky-300"
                  : "border-slate-700 bg-slate-900/70 text-slate-400"
            }`}
          >
            {connectionSource === "usb" ? (
              <>
                <Usb className="h-3.5 w-3.5" />
                <span>
                  USB 已連線
                  {receiverStatus
                    ? ` (L:${Math.round(receiverStatus.leftHz)} / R:${Math.round(receiverStatus.rightHz)}Hz)`
                    : ""}
                </span>
              </>
            ) : connectionSource === "simulator" ? (
              <>
                <Radio className="h-3.5 w-3.5 animate-pulse" />
                <span>雙腳模擬器運行中</span>
              </>
            ) : (
              <>
                <span className="h-2 w-2 rounded-full bg-slate-500" />
                <span>尚未連線感測器</span>
              </>
            )}
          </div>

          {/* Classifier Engine Switch (Physics <-> Custom ML) */}
          <button
            type="button"
            onClick={onToggleClassifier}
            disabled={isRecording}
            data-testid="classifier-mode-toggle"
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              classifierMode === "custom_ml"
                ? "border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                : "border-slate-600/80 bg-slate-800/80 text-slate-200 hover:border-emerald-500/50 hover:text-emerald-200"
            }`}
            title={isRecording ? "停止錄製後可切換辨識模式與模型" : "切換步伐辨識模式"}
          >
            {classifierMode === "custom_ml" ? (
              <>
                <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                <span>
                  自訓 ML 模型
                  {activeModel && activeModel.model.featureVersion !== FEATURE_VERSION && (
                    <span className="ml-1 text-amber-200">（特徵版本待確認）</span>
                  )}
                  {activeModel && <span className="ml-1 inline-block max-w-36 truncate align-bottom">{activeModel.name}</span>}
                </span>
              </>
            ) : (
              <>
                <Cpu className="h-3.5 w-3.5 text-emerald-400" />
                <span>物理演算法（預設）</span>
              </>
            )}
            {isRecording && <span className="text-xs">錄製中已鎖定</span>}
          </button>

          {/* 3D Eco Mode Toggle */}
          <button
            type="button"
            onClick={onToggleEcoMode}
            data-testid="eco-mode-toggle"
            aria-pressed={ecoMode}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              ecoMode
                ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-500"
            }`}
            title="切換 3D 雙鞋即時姿態視覺化以節省筆電電量"
          >
            <Leaf className="h-3.5 w-3.5" />
            <span>{ecoMode ? "Eco 省電模式" : "3D 姿態 ON"}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
