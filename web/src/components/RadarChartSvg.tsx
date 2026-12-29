"use client";

import { RADAR_AXIS_LABELS, type RadarScores } from "@/types/badminton";

interface RadarChartSvgProps {
  scores: RadarScores;
  compareScores?: RadarScores;
  size?: number;
}

const AXES: Array<keyof RadarScores> = [
  "splitSync",
  "impactAbsorption",
  "ankleStability",
  "cadenceRhythm",
  "bilateralSymmetry",
];

function pointAt(
  cx: number,
  cy: number,
  radius: number,
  index: number,
  total: number
): [number, number] {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
  return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
}

export function RadarChartSvg({
  scores,
  compareScores,
  size = 280,
}: RadarChartSvgProps) {
  const cx = size / 2;
  const cy = size / 2 + 4;
  const maxR = size * 0.34;
  const rings = [20, 40, 60, 80, 100];

  // The optional split axis is first. Leave that side open for missing data.
  function series(values: RadarScores) {
    return AXES.flatMap((key, i) => {
      const score = values[key];
      if (score == null) return [];
      const radius = (Math.max(0, Math.min(100, score)) / 100) * maxR;
      const [x, y] = pointAt(cx, cy, radius, i, AXES.length);
      return [{ key, x, y }];
    });
  }
  const mainPoints = series(scores);
  const comparePoints = compareScores ? series(compareScores) : null;
  const MainShape = scores.splitSync == null ? "polyline" : "polygon";
  const CompareShape = compareScores?.splitSync == null ? "polyline" : "polygon";

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="mx-auto w-full max-w-[300px]"
      role="img"
      aria-label={scores.splitSync == null ? "步伐雷達圖，啟動同步無法評估" : "羽球步伐五維生物力學雷達圖"}
    >
      {/* Grid Rings */}
      {rings.map((ring) => {
        const pts = AXES.map((_, i) =>
          pointAt(cx, cy, (ring / 100) * maxR, i, AXES.length).join(",")
        ).join(" ");
        return (
          <polygon
            key={ring}
            points={pts}
            fill="none"
            stroke="rgba(148, 163, 184, 0.16)"
            strokeWidth={ring === 100 ? 1.2 : 0.8}
          />
        );
      })}

      {/* Axes lines */}
      {AXES.map((key, i) => {
        const [x, y] = pointAt(cx, cy, maxR, i, AXES.length);
        return (
          <line
            key={key}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            stroke="rgba(148, 163, 184, 0.2)"
            strokeWidth={0.9}
          />
        );
      })}

      {/* Compare polygon */}
      {comparePoints && (
        <CompareShape
          points={comparePoints.map(({ x, y }) => `${x},${y}`).join(" ")}
          fill={CompareShape === "polyline" ? "none" : "rgba(56, 189, 248, 0.12)"}
          stroke="#38BDF8"
          strokeWidth={1.6}
          strokeDasharray="4 3"
        />
      )}

      {/* Main polygon */}
      <MainShape
        points={mainPoints.map(({ x, y }) => `${x},${y}`).join(" ")}
        fill={MainShape === "polyline" ? "none" : "rgba(16, 185, 129, 0.24)"}
        stroke="#10B981"
        strokeWidth={2.2}
      />

      {/* Data nodes */}
      {mainPoints.map(({ key, x, y }) => (
        <circle
          key={key}
          cx={x}
          cy={y}
          r={4}
          fill="#10B981"
          stroke="#0B1117"
          strokeWidth={1.5}
        />
      ))}

      {/* Labels & Values */}
      {AXES.map((key, i) => {
        const [lx, ly] = pointAt(cx, cy, maxR + 26, i, AXES.length);
        const val = scores[key] == null ? null : Math.round(scores[key]);
        return (
          <g key={key} textAnchor="middle">
            <text
              x={lx}
              y={ly - 4}
              fill="#CBD5E1"
              fontSize="11.5"
              fontWeight="500"
            >
              {RADAR_AXIS_LABELS[key]}
            </text>
            <text
              x={lx}
              y={ly + 11}
              fill={val == null ? "#94A3B8" : val >= 75 ? "#34D399" : val >= 55 ? "#FBBF24" : "#FB7185"}
              fontSize="12"
              fontWeight="700"
            >
              {val ?? "—"}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
