"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Compass,
  Leaf,
  Play,
  Square,
  Usb,
  Zap,
} from "lucide-react";
import {
  ANKLE_INVERSION_WARN_DEG,
  ANOMALY_LABELS,
  DRILL_CONTEXTS,
  DRILL_LABELS,
  FOOTWORK_LABELS,
  type CalibrationState,
  type ClassifierMode,
  type DrillContext,
  type FootSensorDiagnostics,
  type FootworkEvent,
  type Handedness,
  type TimingQuality,
} from "@/types/badminton";
import {
  SIMULATION_SCENARIOS,
  type SimulationScenario,
} from "@/lib/biomechanics/simulator";
import { DualShoe3DCanvas } from "./DualShoe3DCanvas";
import { LiveWaveformCanvas, type TelemetryBufferRef } from "./LiveWaveformCanvas";
import type { ConnectionSource } from "./TopControlBar";

interface LiveMonitorViewProps {
  connectionSource: ConnectionSource;
  webSerialSupported: boolean;
  drillContext: DrillContext;
  handedness: Handedness;
  classifierMode: ClassifierMode;
  ecoMode: boolean;
  isRecording: boolean;
  recordElapsedSec: number;
  isCalibrating: boolean;
  calibrationProgressPct: number;
  calibration: CalibrationState;
  timingQuality: TimingQuality;
  singleFootWarning: "none" | "left_missing" | "right_missing" | "both_missing";
  liveEvents: FootworkEvent[];
  liveKpis: {
    steps: number;
    lastDeltaTMs: number | null;
    maxPeakG: number;
    maxRollDeg: number;
  };
  sensorDiagnostics: {
    left: FootSensorDiagnostics | null;
    right: FootSensorDiagnostics | null;
  };
  bufferRef: React.MutableRefObject<TelemetryBufferRef>;
  errorMessage: string | null;
  onChangeDrill: (drill: DrillContext) => void;
  onChangeHandedness: (h: Handedness) => void;
  onConnectUsb: () => void;
  onDisconnect: () => void;
  onStartSimulator: (scenario: SimulationScenario) => void;
  onQuickGenerateSession: (scenario: SimulationScenario) => void;
  onStartCalibration: () => void;
  onToggleRecord: () => void;
}

export function LiveMonitorView({
  connectionSource,
  webSerialSupported,
  drillContext,
  handedness,
  classifierMode,
  ecoMode,
  isRecording,
  recordElapsedSec,
  isCalibrating,
  calibrationProgressPct,
  calibration,
  singleFootWarning,
  timingQuality,
  liveEvents,
  liveKpis,
  sensorDiagnostics,
  bufferRef,
  errorMessage,
  onChangeDrill,
  onChangeHandedness,
  onConnectUsb,
  onDisconnect,
  onStartSimulator,
  onQuickGenerateSession,
  onStartCalibration,
  onToggleRecord,
}: LiveMonitorViewProps) {
  const [scenario, setScenario] = useState<SimulationScenario>("lunge_ankle_risk");
  const [waveMode, setWaveMode] = useState<"acc" | "roll">("acc");

  return (
    <div className="space-y-5">
      {/* Control Strip */}
      <div className="panel-card rounded-2xl p-4 sm:p-5">
        <div className="grid gap-4 lg:grid-cols-12 lg:items-end">
          {/* Drill Context */}
          <div className="lg:col-span-3">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">
              訓練情境標籤
            </label>
            <select
              disabled={isRecording}
              value={drillContext}
              onChange={(e) => onChangeDrill(e.target.value as DrillContext)}
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {DRILL_CONTEXTS.map((d) => (
                <option key={d} value={d}>
                  {DRILL_LABELS[d].zh} — {DRILL_LABELS[d].desc}
                </option>
              ))}
            </select>
          </div>

          {/* Handedness */}
          <div className="lg:col-span-2">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">
              慣用腳（持拍手）
            </label>
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-700 bg-slate-900 p-1">
              {(["right", "left"] as Handedness[]).map((h) => (
                <button
                  key={h}
                  type="button"
                  disabled={isRecording}
                  onClick={() => onChangeHandedness(h)}
                  className={`rounded-lg py-1.5 text-xs font-medium transition ${
                    handedness === h
                      ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {h === "right" ? "右手 / 右腳" : "左手 / 左腳"}
                </button>
              ))}
            </div>
          </div>

          {/* Simulator Scenario */}
          <div className="lg:col-span-3">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">
              無硬體模擬器劇本
            </label>
            <select
              aria-label="無硬體模擬器劇本"
              value={scenario}
              onChange={(e) => setScenario(e.target.value as SimulationScenario)}
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {(Object.keys(SIMULATION_SCENARIOS) as SimulationScenario[]).map((k) => (
                <option key={k} value={k}>
                  {SIMULATION_SCENARIOS[k].zh}
                </option>
              ))}
            </select>
          </div>

          {/* Connection Buttons */}
          <div className="flex flex-wrap gap-2 lg:col-span-4 lg:justify-end">
            {connectionSource === "none" ? (
              <>
                <button
                  type="button"
                  onClick={onConnectUsb}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                >
                  <Usb className="h-4 w-4" />
                  連接 USB 接收器
                </button>
                <button
                  type="button"
                  onClick={() => onStartSimulator(scenario)}
                  data-testid="start-simulator-btn"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25"
                >
                  <Play className="h-4 w-4" />
                  啟動模擬器
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onDisconnect}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25"
              >
                <Square className="h-4 w-4" />
                中斷連線
              </button>
            )}
          </div>
        </div>

        {/* Action Row: Calibrate, Record, Quick Demo */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={connectionSource === "none" || isCalibrating || isRecording}
              onClick={onStartCalibration}
              data-testid="calibrate-btn"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-medium text-slate-100 transition hover:border-emerald-500/50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Compass className="h-4 w-4 text-emerald-400" />
              {isCalibrating ? `校正中 ${Math.round(calibrationProgressPct)}%` : "2 秒鞋背靜止校正"}
            </button>

            <button
              type="button"
              disabled={connectionSource === "none" || isCalibrating}
              onClick={onToggleRecord}
              data-testid="record-btn"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
                isRecording
                  ? "border-rose-400/60 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
                  : "border-emerald-400/60 bg-emerald-500 text-slate-950 hover:bg-emerald-400"
              }`}
            >
              <Circle
                className={`h-3.5 w-3.5 ${isRecording ? "animate-pulse fill-rose-400 text-rose-400" : "fill-slate-950"}`}
              />
              {isRecording
                ? `停止並分析 (${recordElapsedSec.toFixed(1)}s)`
                : "開始錄製訓練"}
            </button>

            <button
              type="button"
              onClick={() => onQuickGenerateSession(scenario)}
              data-testid="quick-demo-btn"
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
            >
              <Zap className="h-4 w-4" />
              一鍵生成完整模擬報告
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400 tabular-nums">
            <span>
              鞋背校正 L: ({calibration.leftOffsetPitchDeg.toFixed(1)}°,{" "}
              {calibration.leftOffsetRollDeg.toFixed(1)}°)
            </span>
            <span>
              R: ({calibration.rightOffsetPitchDeg.toFixed(1)}°,{" "}
              {calibration.rightOffsetRollDeg.toFixed(1)}°)
            </span>
            <span className="rounded-md bg-slate-800 px-2 py-0.5 text-slate-300">
              辨識核心：{classifierMode === "custom_ml" ? "自訓 ML" : "物理演算法"}
            </span>
          </div>
        </div>

        {/* Notices */}
        {!webSerialSupported && connectionSource === "none" && (
          <p className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            提示：此瀏覽器環境未啟用 Web Serial API。實際連接 ESP32 接收器時請使用桌面版 Chrome / Edge；目前可先點「啟動模擬器」完整體驗即時監測與 AI 報告。
          </p>
        )}

        {scenario === "recognition_check" && connectionSource !== "usb" && (
          <p className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs leading-5 text-sky-100">
            {SIMULATION_SCENARIOS[scenario].desc}
          </p>
        )}

        {errorMessage && (
          <p className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {errorMessage}
          </p>
        )}

        {connectionSource === "usb" &&
          (singleFootWarning === "left_missing" || singleFootWarning === "right_missing") && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                {singleFootWarning === "left_missing"
                  ? "偵測不到左腳 ESP32 封包，請檢查左腳電源或是否已燒錄 FOOT_SIDE = 0。"
                  : "偵測不到右腳 ESP32 封包，請檢查右腳電源或是否已燒錄 FOOT_SIDE = 1。"}
              </span>
            </div>
          )}

        {connectionSource === "usb" && (
          <p data-testid="timing-status" role="status" className={`mt-3 text-xs ${timingQuality === "ok" ? "text-emerald-300" : "text-amber-200"}`}>
            {timingQuality === "ok" ? "雙腳封包時間檢查通過，已啟用落地時差評分。"
              : timingQuality === "suspect" ? "兩腳時間可能偏移，暫停時差評分與不同步提示。請確認接收器同步與訊號品質。"
              : "等待雙腳時間資料，暫停時差評分。舊版接收器仍可計步，更新韌體後可檢查時間品質。"}
          </p>
        )}

        {isCalibrating && (
          <div className="mt-3">
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-emerald-400 transition-all duration-150"
                style={{ width: `${Math.min(100, calibrationProgressPct)}%` }}
              />
            </div>
            <p className="mt-1 text-xs text-emerald-300">
              請穿著羽球鞋自然站立不動，正在歸零鞋背安裝傾角與 Yaw 參考朝向…
            </p>
          </div>
        )}

        {/* Live Raw Sensor Diagnostic Strip */}
        {connectionSource !== "none" && (
          <div
            data-testid="raw-sensor-diagnostics"
            className="mt-4 grid gap-2.5 border-t border-slate-800/80 pt-3.5 sm:grid-cols-2"
          >
            {(["left", "right"] as const).map((side) => {
              const d = sensorDiagnostics[side];
              const label = side === "left" ? "左腳 (L)" : "右腳 (R)";
              const hasMismatch = d && d.scaleDivisor > 1;
              return (
                <div
                  key={side}
                  className={`rounded-xl border px-3 py-2 text-xs tabular-nums ${
                    hasMismatch
                      ? "border-amber-500/45 bg-amber-500/10"
                      : "border-slate-800 bg-slate-900/70"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-semibold text-slate-200">{label} 即時感測診斷</span>
                    {d ? (
                      <div className="flex items-center gap-1.5">
                        {d.busFault && (
                          <span className="rounded-md bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-medium text-rose-200">
                            I²C 雜訊保護中
                          </span>
                        )}
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                            d.isStationary
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-sky-500/20 text-sky-300"
                          }`}
                        >
                          {d.isStationary ? "靜止鎖定 (ZUPT)" : "動態移動"}
                        </span>
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                            hasMismatch
                              ? "bg-amber-500/25 text-amber-200"
                              : "bg-slate-800 text-slate-300"
                          }`}
                        >
                          {hasMismatch
                            ? `偵測 ±${16 / d.scaleDivisor}g → 已 1/${d.scaleDivisor} 補償`
                            : "±16g 正常"}
                        </span>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-500">等待封包…</span>
                    )}
                  </div>

                  {d && (
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-300">
                      <span>
                        |a| <strong className="text-white">{d.normAccMagG.toFixed(2)}g</strong>
                        {hasMismatch ? ` (原始 ${d.rawAccMagG.toFixed(2)}g)` : ""}
                      </span>
                      <span className="text-slate-400">
                        ({d.axG.toFixed(2)}, {d.ayG.toFixed(2)}, {d.azG.toFixed(2)})
                      </span>
                      <span>|ω| {d.gyroMagDps.toFixed(1)}°/s</span>
                    </div>
                  )}

                  {hasMismatch && (
                    <p className="mt-1 text-[11px] text-amber-200/90">
                      提示：MPU6050 處於 ±{16 / d.scaleDivisor}g 量程，網頁已先自動補償歸一化至 1g；請用 Arduino IDE 重新燒錄最新 `foot_node.ino` 解鎖完整 ±16g 防削頂。
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Live KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="panel-card rounded-2xl p-4">
          <div className="text-xs text-slate-400">已偵測步伐</div>
          <div className="mt-1 text-2xl font-bold text-white tabular-nums">
            {liveKpis.steps} <span className="text-xs font-normal text-slate-400">步</span>
          </div>
        </div>
        <div className="panel-card rounded-2xl p-4">
          <div className="text-xs text-slate-400">最新雙腳落地時差 Δt</div>
          <div
            className={`mt-1 text-2xl font-bold tabular-nums ${
              (liveKpis.lastDeltaTMs ?? 0) > 38 ? "text-amber-300" : "text-emerald-300"
            }`}
          >
            {liveKpis.steps ? liveKpis.lastDeltaTMs?.toFixed(0) ?? "—" : "—"}{" "}
            <span className="text-xs font-normal text-slate-400">ms</span>
          </div>
        </div>
        <div className="panel-card rounded-2xl p-4">
          <div className="text-xs text-slate-400">最高煞車衝擊</div>
          <div
            className={`mt-1 text-2xl font-bold tabular-nums ${
              liveKpis.maxPeakG >= 8.2 ? "text-amber-300" : "text-sky-300"
            }`}
          >
            {liveKpis.maxPeakG > 0 ? liveKpis.maxPeakG.toFixed(1) : "--"}{" "}
            <span className="text-xs font-normal text-slate-400">g</span>
          </div>
        </div>
        <div className="panel-card rounded-2xl p-4">
          <div className="text-xs text-slate-400">最大落地內翻角</div>
          <div
            className={`mt-1 text-2xl font-bold tabular-nums ${
              liveKpis.maxRollDeg >= ANKLE_INVERSION_WARN_DEG
                ? "text-rose-400"
                : "text-emerald-300"
            }`}
          >
            {liveKpis.maxRollDeg > 0 ? liveKpis.maxRollDeg.toFixed(1) : "--"}
            <span className="text-xs font-normal text-slate-400">°</span>
          </div>
        </div>
      </div>

      {/* Waveforms + 3D Dual Shoe */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="panel-card rounded-2xl p-4 lg:col-span-7">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">即時雙腳 100Hz 感測波形</h2>
            <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setWaveMode("acc")}
                className={`rounded-md px-2.5 py-1 transition ${
                  waveMode === "acc"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                合加速度 (g)
              </button>
              <button
                type="button"
                onClick={() => setWaveMode("roll")}
                className={`rounded-md px-2.5 py-1 transition ${
                  waveMode === "roll"
                    ? "bg-rose-500/20 text-rose-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                腳踝翻轉角 (°)
              </button>
            </div>
          </div>
          <LiveWaveformCanvas bufferRef={bufferRef} mode={waveMode} />
        </div>

        <div className="panel-card rounded-2xl p-4 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">雙鞋即時 3D 姿態</h2>
            <span className="text-xs text-slate-400">
              {ecoMode ? "Eco 已暫停渲染" : "60fps 透視投影"}
            </span>
          </div>
          {ecoMode ? (
            <div
              data-testid="eco-mode-placeholder"
              className="court-grid-bg flex h-[220px] flex-col items-center justify-center rounded-xl border border-dashed border-emerald-500/40 px-4 text-center"
            >
              <Leaf className="mb-2 h-8 w-8 text-emerald-400" />
              <p className="text-sm font-medium text-emerald-200">
                Eco 省電模式已開啟
              </p>
              <p className="mt-1 text-xs text-slate-400">
                已卸載 3D 雙鞋渲染迴圈以降低 CPU/GPU 耗電，即時波形與步伐辨識仍持續運作。
              </p>
            </div>
          ) : (
            <DualShoe3DCanvas bufferRef={bufferRef} />
          )}
        </div>
      </div>

      {/* Live Event Feed */}
      <div className="panel-card rounded-2xl p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">即時步伐辨識事件流</h2>
          <span className="text-xs text-slate-400">
            顯示最新 {Math.min(12, liveEvents.length)} 筆
          </span>
        </div>

        {liveEvents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700/80 py-8 text-center text-sm text-slate-400">
            啟動模擬器或連接 USB 接收器並開始移動，系統將即時辨識 5 大羽球步伐並標示異常風險。
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {liveEvents
              .slice(-12)
              .reverse()
              .map((ev) => {
                const meta = ev.footworkClass && FOOTWORK_LABELS[ev.footworkClass];
                const hasRisk = ev.flags.length > 0;
                return (
                  <div
                    key={ev.id}
                    className={`rounded-xl border p-3 ${
                      hasRisk
                        ? "border-rose-500/40 bg-rose-500/5"
                        : "border-slate-800 bg-slate-900/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: meta?.color ?? "#94A3B8" }}
                        />
                        <span className="text-sm font-semibold text-white">
                          #{ev.index} {meta?.zh ?? (ev.unclassifiedReason === "uncertain" ? "步伐未確定" : "雙腳資料不足")}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {meta && `${Math.round(ev.confidence * 100)}%`}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-300 tabular-nums">
                      {ev.splitStepDeltaMs != null ? <span>Δt {ev.splitStepDeltaMs}ms</span> :
                        ev.bilateralAvailable && <span>時差無法評估</span>}
                      <span>峰值 {ev.brakingPeakG}g</span>
                      <span>翻轉 {ev.ankleRollPeakDeg}°</span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {hasRisk ? (
                        ev.flags.map((f) => (
                          <span
                            key={f}
                            className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            {ANOMALY_LABELS[f].zh}
                          </span>
                        ))
                      ) : !meta ? (
                        <span>保留落地紀錄，略過分類與評分</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          未觸發異常提示
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </div>
    </div>
  );
}
