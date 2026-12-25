"use client";

import { useEffect, useRef } from "react";
import {
  ANKLE_IMPACT_LOAD_MIN_G,
  ANKLE_INVERSION_DANGER_DEG,
  ANKLE_INVERSION_WARN_DEG,
  computeEffectiveInversionDeg,
  type CalibratedSample,
} from "@/types/badminton";

export type ShoeInversionAlert = "none" | "warn" | "danger";

export interface ShoeVisualState {
  pitchDeg: number;
  rollDeg: number;
  yawDeg: number;
  effInversionDeg: number;
  recentImpactG: number;
  alert: ShoeInversionAlert;
}

export interface TelemetryBufferRef {
  leftAcc: number[];
  rightAcc: number[];
  leftRoll: number[];
  rightRoll: number[];
  leftOrientation: ShoeVisualState;
  rightOrientation: ShoeVisualState;
}

function createInitialShoeState(): ShoeVisualState {
  return {
    pitchDeg: 0,
    rollDeg: 0,
    yawDeg: 0,
    effInversionDeg: 0,
    recentImpactG: 1,
    alert: "none",
  };
}

export function createTelemetryBuffer(size = 240): TelemetryBufferRef {
  return {
    leftAcc: new Array<number>(size).fill(1),
    rightAcc: new Array<number>(size).fill(1),
    leftRoll: new Array<number>(size).fill(0),
    rightRoll: new Array<number>(size).fill(0),
    leftOrientation: createInitialShoeState(),
    rightOrientation: createInitialShoeState(),
  };
}

function updateShoeVisualState(
  ori: ShoeVisualState,
  sample: CalibratedSample
): void {
  const effInversionDeg = computeEffectiveInversionDeg(
    sample.foot,
    sample.rollDeg
  );
  const recentImpactG = sample.isStationary
    ? Math.max(1.0, ori.recentImpactG * 0.86)
    : Math.max(sample.accMagG, ori.recentImpactG * 0.94);

  // Ankle sprain alert triggers ONLY under genuine ground-impact loading (>= 2.35g) with lateral inversion >= 22 deg.
  // Sitting in a chair, lifting/tilting an unloaded shoe in mid-air, or trailing-foot medial drag stays calm ("none").
  let alert: ShoeInversionAlert = "none";
  if (!sample.isStationary && recentImpactG >= ANKLE_IMPACT_LOAD_MIN_G) {
    if (effInversionDeg >= ANKLE_INVERSION_DANGER_DEG) {
      alert = "danger";
    } else if (effInversionDeg >= ANKLE_INVERSION_WARN_DEG) {
      alert = "warn";
    }
  }

  ori.pitchDeg = sample.pitchDeg;
  ori.rollDeg = sample.rollDeg;
  ori.yawDeg = sample.yawDeg;
  ori.effInversionDeg = effInversionDeg;
  ori.recentImpactG = recentImpactG;
  ori.alert = alert;
}

export function pushTelemetrySample(
  buf: TelemetryBufferRef,
  sample: CalibratedSample
): void {
  if (sample.foot === "left") {
    buf.leftAcc.shift();
    buf.leftAcc.push(sample.accMagG);
    buf.leftRoll.shift();
    buf.leftRoll.push(sample.rollDeg);
    updateShoeVisualState(buf.leftOrientation, sample);
  } else {
    buf.rightAcc.shift();
    buf.rightAcc.push(sample.accMagG);
    buf.rightRoll.shift();
    buf.rightRoll.push(sample.rollDeg);
    updateShoeVisualState(buf.rightOrientation, sample);
  }
}

interface LiveWaveformCanvasProps {
  bufferRef: React.MutableRefObject<TelemetryBufferRef>;
  mode: "acc" | "roll";
}

export function LiveWaveformCanvas({ bufferRef, mode }: LiveWaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;

    const render = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(300, Math.floor(rect.width));
      const height = Math.max(160, Math.floor(rect.height));

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Background
      ctx.fillStyle = "#0D151F";
      ctx.fillRect(0, 0, width, height);

      const pad = { top: 20, bottom: 20, left: 42, right: 12 };
      const plotW = width - pad.left - pad.right;
      const plotH = height - pad.top - pad.bottom;

      const minY = mode === "acc" ? 0 : -36;
      const maxY = mode === "acc" ? 12 : 36;
      const yToPx = (val: number) => {
        const clamped = Math.max(minY, Math.min(maxY, val));
        return pad.top + ((maxY - clamped) / (maxY - minY)) * plotH;
      };

      // Horizontal grid lines
      const ticks =
        mode === "acc"
          ? [0, 3, 6, 9, 12]
          : [-32, -ANKLE_INVERSION_WARN_DEG, 0, ANKLE_INVERSION_WARN_DEG, 32];
      ctx.font = "11px ui-monospace, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";

      for (const tick of ticks) {
        const y = yToPx(tick);
        const isDanger =
          mode === "roll" && Math.abs(tick) === ANKLE_INVERSION_WARN_DEG;
        const isBrakeRef = mode === "acc" && tick === 9;
        ctx.strokeStyle = isDanger
          ? "rgba(244, 63, 94, 0.55)"
          : isBrakeRef
            ? "rgba(245, 158, 11, 0.4)"
            : "rgba(148, 163, 184, 0.14)";
        ctx.lineWidth = isDanger || isBrakeRef ? 1.2 : 1;
        ctx.setLineDash(isDanger || isBrakeRef ? [5, 4] : []);
        ctx.beginPath();
        ctx.moveTo(pad.left, y);
        ctx.lineTo(width - pad.right, y);
        ctx.stroke();

        ctx.fillStyle = isDanger ? "#FB7185" : "#94A3B8";
        ctx.fillText(mode === "acc" ? `${tick}g` : `${tick}°`, pad.left - 6, y);
      }
      ctx.setLineDash([]);

      const drawSeries = (data: number[], color: string) => {
        if (data.length < 2) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.lineJoin = "round";
        ctx.beginPath();
        for (let i = 0; i < data.length; i++) {
          const x = pad.left + (i / (data.length - 1)) * plotW;
          const y = yToPx(data[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      };

      const buf = bufferRef.current;
      if (mode === "acc") {
        drawSeries(buf.leftAcc, "#38BDF8");
        drawSeries(buf.rightAcc, "#10B981");
      } else {
        drawSeries(buf.leftRoll, "#38BDF8");
        drawSeries(buf.rightRoll, "#10B981");
      }

      // Legend
      ctx.textAlign = "left";
      ctx.fillStyle = "#38BDF8";
      ctx.fillText("● 左腳", pad.left + 8, 11);
      ctx.fillStyle = "#10B981";
      ctx.fillText("● 右腳", pad.left + 64, 11);
      if (mode === "roll") {
        ctx.fillStyle = "#FB7185";
        ctx.fillText(
          `--- ±${ANKLE_INVERSION_WARN_DEG}° 落地內翻警戒`,
          pad.left + 120,
          11
        );
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [bufferRef, mode]);

  return (
    <canvas
      ref={canvasRef}
      className="h-[220px] w-full rounded-xl border border-slate-800/80"
      aria-label={mode === "acc" ? "雙腳合加速度即時波形" : "雙腳腳踝翻轉角即時波形"}
    />
  );
}
