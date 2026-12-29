"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Dumbbell,
  Loader2,
  Sparkles,
  TrendingUp,
  Video,
} from "lucide-react";
import {
  ANKLE_INVERSION_WARN_DEG,
  ANOMALY_LABELS,
  DRILL_LABELS,
  FOOTWORK_CLASSES,
  FOOTWORK_LABELS,
  type CoachReport,
  type FootworkEvent,
  type TrainingSession,
} from "@/types/badminton";
import { generateOfflineRuleCoachReport } from "@/lib/biomechanics/sessionMetrics";
import {
  exportSessionCsv,
  exportSessionJson,
  triggerFileDownload,
} from "@/lib/storage/indexedDb";
import { RadarChartSvg } from "./RadarChartSvg";

interface CoachReportViewProps {
  sessions: TrainingSession[];
  activeSession: TrainingSession | null;
  onSelectSession: (id: string) => void;
  onUpdateSessionReport: (sessionId: string, report: CoachReport) => Promise<boolean>;
}

export function CoachReportView({
  sessions,
  activeSession,
  onSelectSession,
  onUpdateSessionReport,
}: CoachReportViewProps) {
  const [baselineId, setBaselineId] = useState<string>("");
  const [selectedEvent, setSelectedEvent] = useState<FootworkEvent | null>(null);
  const [loadingAi, setLoadingAi] = useState(false);
  const [apiFeedback, setApiFeedback] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);

  if (!activeSession) {
    return (
      <div className="panel-card rounded-2xl p-10 text-center">
        <Sparkles className="mx-auto mb-3 h-10 w-10 text-emerald-400/70" />
        <h2 className="text-lg font-semibold text-white">尚無可分析的訓練紀錄</h2>
        <p className="mt-2 text-sm text-slate-400">
          請先在「即時訓練監測」錄製一段步伐，或點擊「一鍵生成完整模擬報告」體驗五維雷達圖與 AI 教練診斷。
        </p>
      </div>
    );
  }

  const baselineSession = sessions.find(
    (s) => s.id === baselineId && s.id !== activeSession.id && s.summary.totalSteps > 0
  );
  const report = activeSession.coachReport;
  const summary = activeSession.summary;
  const incompleteSteps = activeSession.events.filter((event) => event.bilateralAvailable === false).length;
  const uncertainSteps = activeSession.events.filter((event) => event.unclassifiedReason === "uncertain").length;
  const timedSplits = activeSession.events.filter((event) =>
    event.footworkClass === "split_step" && event.bilateralAvailable !== false && event.splitStepDeltaMs != null
  ).length;
  const canScore = summary.totalSteps > 0;
  const decay = summary.fatigue.splitDeltaDecayPct;
  const formatMs = (ms: number | null) => ms == null ? "—" : `${ms}ms`;

  const handleCallGemini = async () => {
    setLoadingAi(true);
    setApiFeedback(null);
    try {
      const res = await fetch("/api/coach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: activeSession.id,
          sessionTitle: activeSession.title,
          summary: activeSession.summary,
          previousSummary: baselineSession
            ? {
                sessionTitle: baselineSession.title,
                overallScore: baselineSession.summary.overallScore,
                avgSplitStepDeltaMs: baselineSession.summary.avgSplitStepDeltaMs,
                maxAnkleRollDeg: baselineSession.summary.maxAnkleRollDeg,
                asymmetryPct: baselineSession.summary.asymmetryPct,
              }
            : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setApiFeedback({
          kind: "error",
          text:
            data.error ??
            "呼叫 Gemini AI 失敗，您可以先使用右側「離線規則預覽（非 Gemini）」。",
        });
        return;
      }
      if (!(await onUpdateSessionReport(activeSession.id, data as CoachReport))) {
        setApiFeedback({ kind: "error", text: "報告已產生，但未能儲存。請先匯出 JSON。" });
        return;
      }
      setApiFeedback({
        kind: "info",
        text: `已透過 ${data.model ?? "Gemini"} 完成深度生物力學教練報告！`,
      });
    } catch {
      setApiFeedback({
        kind: "error",
        text: "連線失敗，可先檢視離線規則預覽。",
      });
    } finally {
      setLoadingAi(false);
    }
  };

  const handleOfflinePreview = async () => {
    const offline = generateOfflineRuleCoachReport(
      activeSession.summary,
      baselineSession
        ? {
            sessionTitle: baselineSession.title,
            overallScore: baselineSession.summary.overallScore,
            avgSplitStepDeltaMs: baselineSession.summary.avgSplitStepDeltaMs,
            maxAnkleRollDeg: baselineSession.summary.maxAnkleRollDeg,
            asymmetryPct: baselineSession.summary.asymmetryPct,
          }
        : undefined
    );
    if (!(await onUpdateSessionReport(activeSession.id, offline))) {
      setApiFeedback({ kind: "error", text: "預覽未能儲存。請先匯出 JSON。" });
      return;
    }
    setApiFeedback({
      kind: "info",
      text: "已產生「離線規則預覽（非 Gemini AI）」供檢視；連網並設定 GEMINI_API_KEY 後可升級深度 AI 報告。",
    });
  };

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="panel-card rounded-2xl p-4 sm:p-5">
        <div className="grid gap-4 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-4">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">
              選擇訓練場次
            </label>
            <select
              value={activeSession.id}
              onChange={(e) => {
                setSelectedEvent(null);
                onSelectSession(e.target.value);
              }}
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
            >
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({s.summary.totalSteps ? `${s.summary.overallScore}分 / ${s.summary.totalSteps}步` : "資料不足"})
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3">
            <label className="mb-1.5 block text-xs font-medium text-slate-400">
              比較歷史基線（選配）
            </label>
            <select
              value={baselineId}
              onChange={(e) => setBaselineId(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
            >
              <option value="">不比較歷史場次</option>
              {sessions
                .filter((s) => s.id !== activeSession.id && s.summary.totalSteps > 0)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} ({s.summary.overallScore}分)
                  </option>
                ))}
            </select>
          </div>

          <div className="flex flex-wrap gap-2 lg:col-span-5 lg:justify-end">
            <button
              type="button"
              disabled={loadingAi || !canScore}
              onClick={handleCallGemini}
              data-testid="call-gemini-btn"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
            >
              {loadingAi ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              呼叫 Gemini AI 深度分析
            </button>

            <button
              type="button"
              disabled={!canScore || loadingAi}
              onClick={handleOfflinePreview}
              data-testid="offline-preview-btn"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-600 bg-slate-800/80 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-sky-400/50"
            >
              離線規則預覽（非 Gemini）
            </button>

            <button
              type="button"
              onClick={() =>
                triggerFileDownload(
                  `${activeSession.id}.csv`,
                  exportSessionCsv(activeSession),
                  "text/csv;charset=utf-8"
                )
              }
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300 hover:border-slate-500"
              title="匯出 CSV"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
            <button
              type="button"
              onClick={() =>
                triggerFileDownload(
                  `${activeSession.id}.json`,
                  exportSessionJson(activeSession),
                  "application/json"
                )
              }
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300 hover:border-slate-500"
              title="匯出 JSON"
            >
              <Download className="h-3.5 w-3.5" />
              JSON
            </button>
          </div>
        </div>

        {apiFeedback && (
          <div
            data-testid="api-feedback-banner"
            className={`mt-3 rounded-xl border px-3 py-2 text-xs ${
              apiFeedback.kind === "error"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
            }`}
          >
            {apiFeedback.text}
          </div>
        )}
      </div>

      {(!canScore || incompleteSteps > 0 || uncertainSteps > 0) && (
        <p role="status" className="rounded-xl bg-amber-500/10 p-3 text-sm text-amber-200">
          {incompleteSteps ? `${incompleteSteps} 筆落地紀錄缺少完整雙腳資料，僅保留於時間軸。` : ""}
          {uncertainSteps ? `${uncertainSteps} 筆動作類型無法確定，僅保留於時間軸。` : ""}
          {canScore ? `本場以 ${summary.totalSteps} 筆已分類步伐評分。` : "尚無已分類步伐可供評分。"}
        </p>
      )}

      {/* Overview & Radar Chart */}
      {canScore && <div className="grid gap-5 lg:grid-cols-12">
        <div className="panel-card rounded-2xl p-5 lg:col-span-5">
          <div className="flex items-start justify-between">
            <div>
              <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                {DRILL_LABELS[summary.drillContext].zh} ·{" "}
                {summary.handedness === "right" ? "右腳主導" : "左腳主導"}
              </span>
              <h2 className="mt-2 text-xl font-bold text-white">
                綜合評分{" "}
                <span className="text-emerald-400 tabular-nums">
                  {report?.overallScore ?? summary.overallScore}
                </span>
                <span className="text-sm font-normal text-slate-400"> / 100</span>
              </h2>
              {report && (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-sky-300">
                    {report.levelAssessment}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      report.source === "gemini"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-amber-500/20 text-amber-200"
                    }`}
                  >
                    {report.source === "gemini"
                      ? `Gemini (${report.model ?? "gemini-4-hydrogen"})`
                      : "離線規則預覽（非 Gemini）"}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="mt-4">
            <RadarChartSvg
              scores={report?.radarScores ?? summary.radar}
              compareScores={baselineSession?.summary.radar}
            />
          </div>

          {summary.radar.splitSync == null && (
            <p className="mt-2 text-center text-xs text-slate-400">
              缺少可用的啟動步時差，無法評估啟動同步。總分依其餘四項計算。
            </p>
          )}
          {timedSplits > 0 && timedSplits < summary.distribution.split_step.count && (
            <p className="mt-2 text-center text-xs text-slate-400">
              本場 {summary.distribution.split_step.count} 筆啟動步中，有 {timedSplits} 筆時差可供評分。
            </p>
          )}
          {baselineSession && (
            <div className="mt-2 flex items-center justify-center gap-4 text-[11px] text-slate-400">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-emerald-400" /> 本次場次
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-sky-400" /> 基線：{baselineSession.title}
              </span>
            </div>
          )}
        </div>

        {/* Summary Metrics & Fatigue Decay */}
        <div className="flex flex-col gap-5 lg:col-span-7">
          <div className="panel-card rounded-2xl p-5">
            <h3 className="text-sm font-semibold text-white">核心量化指標</h3>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-slate-900/70 p-3">
                <div className="text-[11px] text-slate-400">平均啟動 Δt</div>
                <div className="mt-1 text-lg font-bold text-white tabular-nums">
                  {formatMs(summary.avgSplitStepDeltaMs)}
                </div>
              </div>
              <div className="rounded-xl bg-slate-900/70 p-3">
                <div className="text-[11px] text-slate-400">弓箭步峰值</div>
                <div className="mt-1 text-lg font-bold text-sky-300 tabular-nums">
                  {summary.avgBrakingPeakG}g
                </div>
              </div>
              <div className="rounded-xl bg-slate-900/70 p-3">
                <div className="text-[11px] text-slate-400">最大落地內翻</div>
                <div
                  className={`mt-1 text-lg font-bold tabular-nums ${
                    summary.maxAnkleRollDeg >= ANKLE_INVERSION_WARN_DEG
                      ? "text-rose-400"
                      : "text-emerald-300"
                  }`}
                >
                  {summary.maxAnkleRollDeg}°
                </div>
              </div>
              <div className="rounded-xl bg-slate-900/70 p-3">
                <div className="text-[11px] text-slate-400">左右不對稱率</div>
                <div className="mt-1 text-lg font-bold text-amber-300 tabular-nums">
                  {summary.asymmetryPct}%
                </div>
              </div>
            </div>

            {/* Distribution bars */}
            <div className="mt-4 space-y-2">
              {FOOTWORK_CLASSES.map((cls) => {
                const dist = summary.distribution[cls];
                const meta = FOOTWORK_LABELS[cls];
                return (
                  <div key={cls} className="grid grid-cols-12 items-center gap-2 text-xs">
                    <span className="col-span-4 text-slate-300 sm:col-span-3">{meta.zh}</span>
                    <div className="col-span-6 h-2 overflow-hidden rounded-full bg-slate-800 sm:col-span-7">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(dist.count > 0 ? 6 : 0, dist.ratioPct)}%`,
                          backgroundColor: meta.color,
                        }}
                      />
                    </div>
                    <span className="col-span-2 text-right text-slate-400 tabular-nums">
                      {dist.count}步
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* First-Half vs Second-Half Fatigue Decay */}
          <div className="panel-card rounded-2xl p-5">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                <TrendingUp className="h-4 w-4 text-amber-400" />
                前後半段疲勞衰退追蹤
              </h3>
              {summary.fatigue.fatigueAlert && (
                <span className="rounded-full bg-rose-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-rose-300">
                  偵測到疲勞衰退警示
                </span>
              )}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl bg-slate-900/70 p-3 text-xs tabular-nums">
                <div className="text-slate-400">啟動步同步時差 Δt</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-slate-300">
                    前半 {formatMs(summary.fatigue.firstHalfSplitDeltaMs)}
                  </span>
                  <span className="text-slate-500">→</span>
                  <span className="font-semibold text-white">
                    後半 {formatMs(summary.fatigue.secondHalfSplitDeltaMs)}
                  </span>
                  {decay == null ? (
                    <span className="text-slate-400">無法比較</span>
                  ) : (
                    <span className={decay >= 18 ? "text-rose-400" : "text-emerald-400"}>
                      ({decay > 0 ? "+" : ""}{decay}%)
                    </span>
                  )}
                </div>
              </div>
              <div className="rounded-xl bg-slate-900/70 p-3 text-xs tabular-nums">
                <div className="text-slate-400">腳踝翻轉角變化</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-slate-300">
                    前半 {summary.fatigue.firstHalfAnkleRollDeg}°
                  </span>
                  <span className="text-slate-500">→</span>
                  <span className="font-semibold text-white">
                    後半 {summary.fatigue.secondHalfAnkleRollDeg}°
                  </span>
                  <span
                    className={
                      summary.fatigue.ankleRollIncreaseDeg >= 3
                        ? "text-rose-400"
                        : "text-emerald-400"
                    }
                  >
                    ({summary.fatigue.ankleRollIncreaseDeg > 0 ? "+" : ""}
                    {summary.fatigue.ankleRollIncreaseDeg}°)
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>}

      {/* Interactive Footwork Timeline */}
      <div className="panel-card rounded-2xl p-5">
        <h3 className="text-sm font-semibold text-white">互動式步伐時間軸（點擊查看單步力學）</h3>
        <div className="mt-3 flex flex-wrap gap-2">
          {activeSession.events.map((ev) => {
            const isSelected = selectedEvent?.id === ev.id;
            const hasRisk = ev.flags.length > 0;
            const meta = ev.footworkClass && FOOTWORK_LABELS[ev.footworkClass];
            return (
              <button
                key={ev.id}
                type="button"
                onClick={() => setSelectedEvent(ev)}
                className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition tabular-nums ${
                  isSelected
                    ? "border-white bg-slate-700 text-white"
                    : hasRisk
                      ? "border-rose-500/50 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                      : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-500"
                }`}
              >
                #{ev.index} {meta?.short ?? (ev.unclassifiedReason === "uncertain" ? "無法確定" : "資料不足")}
                {hasRisk ? " ⚠" : ""}
              </button>
            );
          })}
        </div>

        {selectedEvent && (
          <div className="mt-4 rounded-xl border border-slate-700/80 bg-slate-900/90 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-white">
                第 #{selectedEvent.index} 步 —{" "}
                {selectedEvent.footworkClass
                  ? `${FOOTWORK_LABELS[selectedEvent.footworkClass].zh}（信心 ${Math.round(selectedEvent.confidence * 100)}%）`
                  : selectedEvent.unclassifiedReason === "uncertain"
                    ? "動作類型無法確定"
                    : "雙腳資料不足，未分類"}
              </span>
              <span className="text-slate-400">
                {selectedEvent.footworkClass && (selectedEvent.classifierSource === "custom_ml"
                  ? "自訓 ML 模型"
                  : "物理演算法")}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5 tabular-nums">
              <div>左腳峰值：{selectedEvent.leftPeakG == null ? "—" : `${selectedEvent.leftPeakG}g`}</div>
              <div>右腳峰值：{selectedEvent.rightPeakG == null ? "—" : `${selectedEvent.rightPeakG}g`}</div>
              <div>雙腳 Δt：{selectedEvent.splitStepDeltaMs == null ? "—" : `${selectedEvent.splitStepDeltaMs}ms`}</div>
              {selectedEvent.footworkClass && <div>腳跟俯仰：{selectedEvent.heelStrikePitchDeg}°</div>}
              <div>翻轉峰值：{selectedEvent.ankleRollPeakDeg}°</div>
            </div>
            {selectedEvent.splitStepDeltaMs == null && selectedEvent.bilateralAvailable !== false && (
              <p className="mt-2 text-amber-200">
                {selectedEvent.timingQuality === "ok"
                  ? "缺少清楚的雙腳落地峰值，此步不評估同步。"
                  : selectedEvent.timingQuality === "suspect"
                    ? "雙腳時間基準可能有偏差，此步不評估同步。"
                    : "尚無足夠資料確認雙腳時間基準，此步不評估同步。"}
              </p>
            )}
            {selectedEvent.flags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {selectedEvent.flags.map((f) => (
                  <span
                    key={f}
                    className="rounded-md bg-rose-500/20 px-2 py-0.5 text-rose-300"
                  >
                    {ANOMALY_LABELS[f].zh}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Coach Report Details */}
      {report && (
        <div className="space-y-5">
          <div className="panel-card rounded-2xl border-emerald-500/30 p-5">
            <h3 className="text-sm font-semibold text-emerald-300">教練總評摘要</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-200">
              {report.executiveSummary}
            </p>
            {report.trendComparison && (
              <p className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
                {report.trendComparison}
              </p>
            )}
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            {/* Strengths */}
            <div className="panel-card rounded-2xl p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                步伐優勢與亮點
              </h3>
              <div className="mt-3 space-y-3">
                {report.strengths.map((s, i) => (
                  <div
                    key={i}
                    className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3.5"
                  >
                    <div className="text-sm font-semibold text-white">{s.title}</div>
                    <p className="mt-1 text-xs text-emerald-200/90">{s.evidence}</p>
                    <p className="mt-1 text-xs text-slate-400">{s.impact}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Weaknesses */}
            <div className="panel-card rounded-2xl p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-rose-300">
                <AlertTriangle className="h-4 w-4" />
                缺點診斷與傷病風險
              </h3>
              <div className="mt-3 space-y-3">
                {report.weaknesses.map((w, i) => (
                  <div
                    key={i}
                    className="rounded-xl border border-rose-500/25 bg-rose-500/5 p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-white">{w.title}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          w.severity === "high"
                            ? "bg-rose-500/25 text-rose-200"
                            : w.severity === "medium"
                              ? "bg-amber-500/25 text-amber-200"
                              : "bg-slate-700 text-slate-300"
                        }`}
                      >
                        {w.severity === "high"
                          ? "高風險"
                          : w.severity === "medium"
                            ? "中度關注"
                            : "進階優化"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-rose-200/90">數據佐證：{w.evidence}</p>
                    <p className="mt-1 text-xs text-slate-300">成因：{w.rootCause}</p>
                    <p className="mt-1 text-xs text-amber-200/80">風險：{w.injuryRisk}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Drill Plans */}
          <div className="panel-card rounded-2xl p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-sky-300">
              <Dumbbell className="h-4 w-4" />
              客製修正動作與訓練課表
            </h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {report.drillPlans.map((d, i) => (
                <div
                  key={i}
                  className="rounded-xl border border-slate-700/80 bg-slate-900/70 p-4"
                >
                  <div className="text-sm font-semibold text-white">{d.name}</div>
                  <div className="mt-1 text-xs text-emerald-300">{d.setsReps}</div>
                  <p className="mt-2 text-xs text-slate-300">目標：{d.target}</p>
                  <p className="mt-2 rounded-lg bg-slate-800/80 p-2 text-xs text-sky-200">
                    口訣：{d.cue}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* v2 Multimodal Extension Placeholder */}
      <div className="rounded-2xl border border-dashed border-slate-700/80 bg-slate-900/40 p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
          <Video className="h-4 w-4 text-slate-400" />
          <span>v2 進階擴充預留：手機側拍短片 × IMU 多模態聯合分析</span>
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-400">
            Coming Soon
          </span>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          後端 `/api/coach` 與資料結構已預留 `mediaContext` 欄位；未來版本可選配上傳手機訓練短片，由 Gemini 同時比對「足部高頻力學」與「全身重心／膝蓋對齊姿態」。
        </p>
      </div>
    </div>
  );
}
