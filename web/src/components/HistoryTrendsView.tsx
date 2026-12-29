"use client";

import { Download, Eye, History, Trash2, TrendingUp } from "lucide-react";
import { ANKLE_INVERSION_WARN_DEG, DRILL_LABELS, type TrainingSession } from "@/types/badminton";
import { exportSessionJson, triggerFileDownload } from "@/lib/storage/indexedDb";

interface HistoryTrendsViewProps {
  sessions: TrainingSession[];
  onOpenSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
}

export function HistoryTrendsView({
  sessions,
  onOpenSession,
  onDeleteSession,
}: HistoryTrendsViewProps) {
  const chronological = sessions.filter((s) => s.summary.totalSteps > 0).reverse(); // oldest -> newest for trend line

  const renderTrendSvg = (
    values: (number | null)[],
    color: string,
    maxVal: number,
    unit: string
  ) => {
    if (values.every((v) => v == null)) return <p className="text-xs text-slate-400">尚無可評分場次</p>;
    const w = 320;
    const h = 110;
    const pad = { l: 28, r: 14, t: 16, b: 20 };
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;

    const pts = values.map((v, i) => {
      if (v == null) return null;
      const x =
        values.length === 1 ? pad.l + plotW / 2 : pad.l + (i / (values.length - 1)) * plotW;
      const y = pad.t + plotH - (Math.min(maxVal, Math.max(0, v)) / maxVal) * plotH;
      return { x, y, v };
    });

    // Missing sessions keep their spot on the timeline and break the line.
    const linePath = pts.map((p, i) =>
      p ? `${pts[i - 1] ? "L" : "M"}${p.x},${p.y}` : ""
    ).join(" ");

    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full">
        <line
          x1={pad.l}
          y1={pad.t + plotH}
          x2={w - pad.r}
          y2={pad.t + plotH}
          stroke="rgba(148,163,184,0.25)"
        />
        <line
          x1={pad.l}
          y1={pad.t}
          x2={w - pad.r}
          y2={pad.t}
          stroke="rgba(148,163,184,0.12)"
          strokeDasharray="3 3"
        />
        <text x={pad.l - 4} y={pad.t + 4} textAnchor="end" fontSize="9" fill="#94A3B8">
          {maxVal}
        </text>
        <text
          x={pad.l - 4}
          y={pad.t + plotH}
          textAnchor="end"
          fontSize="9"
          fill="#94A3B8"
        >
          0
        </text>
        {pts.length > 1 && (
          <path d={linePath} fill="none" stroke={color} strokeWidth={2.2} />
        )}
        {pts.map((p, i) => p && (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r={4} fill={color} stroke="#0B1117" strokeWidth={1.5} />
            <text
              x={p.x}
              y={p.y - 8}
              textAnchor="middle"
              fontSize="9.5"
              fill="#E2E8F0"
              fontWeight="600"
            >
              {p.v}
              {unit}
            </text>
          </g>
        ))}
      </svg>
    );
  };

  if (sessions.length === 0) {
    return (
      <div className="panel-card rounded-2xl p-10 text-center">
        <History className="mx-auto mb-3 h-10 w-10 text-slate-500" />
        <h2 className="text-lg font-semibold text-white">IndexedDB 尚無歷史場次</h2>
        <p className="mt-2 text-sm text-slate-400">
          在球場離線錄製的每一場訓練都會自動儲存在此瀏覽器本機資料庫，隨時可匯出 JSON/CSV 或返家連網進行 Gemini 深度分析。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Progress Charts */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="panel-card rounded-2xl p-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
            <TrendingUp className="h-3.5 w-3.5" />
            綜合評分趨勢（越高越佳）
          </h3>
          {renderTrendSvg(
            chronological.map((s) => s.summary.overallScore),
            "#10B981",
            100,
            ""
          )}
        </div>
        <div className="panel-card rounded-2xl p-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-sky-300">
            <TrendingUp className="h-3.5 w-3.5" />
            啟動時差 Δt（越低越同步）
          </h3>
          {renderTrendSvg(
            chronological.map((s) => s.summary.avgSplitStepDeltaMs),
            "#38BDF8",
            Math.max(80, ...chronological.map((s) => (s.summary.avgSplitStepDeltaMs ?? 0) + 10)),
            "ms"
          )}
        </div>
        <div className="panel-card rounded-2xl p-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-rose-300">
            <TrendingUp className="h-3.5 w-3.5" />
            最大負重內翻角
          </h3>
          {renderTrendSvg(
            chronological.map((s) => Math.round(s.summary.maxAnkleRollDeg)),
            "#F43F5E",
            Math.max(30, ...chronological.map((s) => s.summary.maxAnkleRollDeg + 5)),
            "°"
          )}
        </div>
      </div>

      {/* Sessions Table */}
      <div className="panel-card overflow-hidden rounded-2xl">
        <div className="border-b border-slate-800 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-white">
            本機已保存訓練場次（共 {sessions.length} 場）
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left text-xs tabular-nums">
            <thead className="border-b border-slate-800 bg-slate-900/60 text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">場次名稱 / 情境</th>
                <th className="px-3 py-3 font-medium">來源</th>
                <th className="px-3 py-3 font-medium">步數 / 評分</th>
                <th className="px-3 py-3 font-medium">Δt / 翻轉角</th>
                <th className="px-3 py-3 font-medium">AI 報告狀態</th>
                <th className="px-5 py-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {sessions.map((s) => (
                <tr key={s.id} className="hover:bg-slate-800/30">
                  <td className="px-5 py-3">
                    <div className="font-semibold text-white">{s.title}</div>
                    <div className="text-[11px] text-slate-400">
                      {DRILL_LABELS[s.drillContext].zh} ·{" "}
                      {new Date(s.recordedAt).toLocaleString("zh-TW")}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-slate-300">
                    {s.source === "usb" ? "ESP32 USB" : "雙腳模擬器"}
                  </td>
                  <td className="px-3 py-3">
                    <span className="font-semibold text-emerald-300">
                      {s.summary.totalSteps ? `${s.summary.overallScore} 分` : "資料不足"}
                    </span>
                    <span className="ml-1.5 text-slate-400">({s.summary.totalSteps} 步)</span>
                  </td>
                  <td className="px-3 py-3">
                    <span>{s.summary.totalSteps && s.summary.avgSplitStepDeltaMs != null ? `${s.summary.avgSplitStepDeltaMs}ms` : "—"}</span>
                    <span className="mx-1 text-slate-600">/</span>
                    <span
                      className={
                        s.summary.maxAnkleRollDeg >= ANKLE_INVERSION_WARN_DEG ? "text-rose-400" : "text-slate-300"
                      }
                    >
                      {s.summary.totalSteps ? `${s.summary.maxAnkleRollDeg}°` : "—"}
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    {s.coachReport?.source === "gemini" ? (
                      <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                        已完成 Gemini 分析
                      </span>
                    ) : s.coachReport?.source === "offline_heuristic" ? (
                      <span className="rounded-full bg-sky-500/20 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
                        離線規則預覽
                      </span>
                    ) : (
                      <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-medium text-amber-200">
                        待連網分析
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenSession(s.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        報告
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          triggerFileDownload(
                            `${s.id}.json`,
                            exportSessionJson(s),
                            "application/json"
                          )
                        }
                        className="rounded-lg border border-slate-700 p-1 text-slate-400 hover:text-white"
                        title="匯出 JSON"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteSession(s.id)}
                        className="rounded-lg border border-slate-700 p-1 text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
                        title="刪除場次"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
