"use client";

import { useEffect, useRef } from "react";
import type { TelemetryBufferRef } from "./LiveWaveformCanvas";

interface DualShoe3DCanvasProps {
  bufferRef: React.MutableRefObject<TelemetryBufferRef>;
}

type Vec3 = [number, number, number];

// Minimal low-poly badminton shoe vertices centered at instep (X forward/toe, Y left, Z up)
const SHOE_VERTS: Vec3[] = [
  [-0.95, -0.34, -0.18], // 0 heel back-right bottom
  [-0.95, 0.34, -0.18],  // 1 heel back-left bottom
  [1.05, 0.28, -0.14],   // 2 toe front-left bottom
  [1.05, -0.28, -0.14],  // 3 toe front-right bottom
  [-0.85, -0.3, 0.34],   // 4 heel back-right top
  [-0.85, 0.3, 0.34],    // 5 heel back-left top
  [0.25, 0.32, 0.26],    // 6 instep left top
  [0.25, -0.32, 0.26],   // 7 instep right top
  [1.1, 0.22, 0.04],     // 8 toe front-left top
  [1.1, -0.22, 0.04],    // 9 toe front-right top
];

const SHOE_FACES: Array<[number[], string]> = [
  [[0, 1, 2, 3], "sole"],
  [[4, 5, 6, 7], "top"],
  [[7, 6, 8, 9], "vamp"],
  [[0, 4, 7, 3], "side"],
  [[1, 5, 6, 2], "side"],
  [[3, 7, 9], "side"],
  [[2, 6, 8], "side"],
  [[0, 1, 5, 4], "back"],
  [[3, 2, 8, 9], "front"],
];

function rotatePoint(
  [x, y, z]: Vec3,
  pitchDeg: number,
  rollDeg: number,
  yawDeg: number
): Vec3 {
  const p = (pitchDeg * Math.PI) / 180;
  const r = (rollDeg * Math.PI) / 180;
  const yaw = (yawDeg * Math.PI) / 180;

  // Roll around X
  const y1 = y * Math.cos(r) - z * Math.sin(r);
  const z1 = y * Math.sin(r) + z * Math.cos(r);
  const x1 = x;

  // Pitch around Y (+pitch = toe up)
  const x2 = x1 * Math.cos(-p) + z1 * Math.sin(-p);
  const z2 = -x1 * Math.sin(-p) + z1 * Math.cos(-p);
  const y2 = y1;

  // Yaw around Z
  const x3 = x2 * Math.cos(yaw) - y2 * Math.sin(yaw);
  const y3 = x2 * Math.sin(yaw) + y2 * Math.cos(yaw);
  return [x3, y3, z2];
}

function projectIso(
  v: Vec3,
  cx: number,
  cy: number,
  scale: number
): [number, number, number] {
  // Camera looking slightly from front-left-above
  const camPitch = 0.42;
  const camYaw = 0.52;
  const x1 = v[0] * Math.cos(camYaw) - v[1] * Math.sin(camYaw);
  const y1 = v[0] * Math.sin(camYaw) + v[1] * Math.cos(camYaw);
  const z1 = v[2];

  const y2 = y1 * Math.cos(camPitch) - z1 * Math.sin(camPitch);
  const z2 = y1 * Math.sin(camPitch) + z1 * Math.cos(camPitch);

  const depth = 5.5 + y2;
  const persp = 4.6 / Math.max(2.0, depth);
  return [cx + x1 * scale * persp, cy - z2 * scale * persp, depth];
}

export function DualShoe3DCanvas({ bufferRef }: DualShoe3DCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;

    const drawShoe = (
      cx: number,
      cy: number,
      scale: number,
      ori: { pitchDeg: number; rollDeg: number; yawDeg: number },
      accentHex: string,
      label: string
    ) => {
      const clampedYaw = ((ori.yawDeg % 90) + 90) % 90 - 45;
      const risk = Math.abs(ori.rollDeg) >= 16;
      const stroke = risk ? "#F43F5E" : accentHex;

      // Ground shadow ellipse
      ctx.save();
      ctx.fillStyle = risk ? "rgba(244, 63, 94, 0.16)" : "rgba(15, 23, 42, 0.55)";
      ctx.beginPath();
      ctx.ellipse(cx, cy + scale * 0.48, scale * 0.92, scale * 0.22, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const transformed = SHOE_VERTS.map((v) =>
        projectIso(rotatePoint(v, ori.pitchDeg, ori.rollDeg, clampedYaw * 0.35), cx, cy, scale)
      );

      // Painter's algorithm sort
      const sorted = SHOE_FACES.map(([idxs, role]) => {
        const avgDepth = idxs.reduce((acc, idx) => acc + transformed[idx][2], 0) / idxs.length;
        return { idxs, role, avgDepth };
      }).sort((a, b) => b.avgDepth - a.avgDepth);

      for (const face of sorted) {
        ctx.beginPath();
        face.idxs.forEach((idx, i) => {
          const [px, py] = transformed[idx];
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.closePath();

        if (face.role === "sole") {
          ctx.fillStyle = risk ? "rgba(244, 63, 94, 0.28)" : "rgba(30, 41, 59, 0.9)";
        } else if (face.role === "top" || face.role === "vamp") {
          ctx.fillStyle = risk ? "rgba(244, 63, 94, 0.22)" : `${accentHex}33`;
        } else {
          ctx.fillStyle = risk ? "rgba(190, 18, 60, 0.18)" : `${accentHex}20`;
        }
        ctx.fill();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = risk ? 1.8 : 1.3;
        ctx.stroke();
      }

      // Label & live angle readout
      ctx.textAlign = "center";
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.fillStyle = risk ? "#FDA4AF" : "#E2E8F0";
      ctx.fillText(label, cx, cy - scale * 0.95);
      ctx.font = "11px ui-monospace, monospace";
      ctx.fillStyle = risk ? "#FB7185" : "#94A3B8";
      ctx.fillText(
        `P:${ori.pitchDeg.toFixed(1)}°  R:${ori.rollDeg.toFixed(1)}°`,
        cx,
        cy + scale * 0.88
      );
      if (risk) {
        ctx.fillStyle = "#F43F5E";
        ctx.font = "700 11px system-ui, sans-serif";
        ctx.fillText("⚠ 翻轉風險", cx, cy + scale * 1.12);
      }
    };

    const render = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(280, Math.floor(rect.width));
      const height = Math.max(190, Math.floor(rect.height));

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      ctx.fillStyle = "#0D151F";
      ctx.fillRect(0, 0, width, height);

      const scale = Math.min(width * 0.145, height * 0.34);
      const buf = bufferRef.current;

      drawShoe(width * 0.28, height * 0.52, scale, buf.leftOrientation, "#38BDF8", "左腳 (LEFT)");
      drawShoe(width * 0.72, height * 0.52, scale, buf.rightOrientation, "#10B981", "右腳 (RIGHT)");

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [bufferRef]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="dual-shoe-3d-canvas"
      className="h-[220px] w-full rounded-xl border border-slate-800/80"
      aria-label="雙腳即時 3D 俯仰與翻轉姿態視覺化"
    />
  );
}
