import { describe, expect, it } from "vitest";
import {
  DualFootStreamAligner,
  FootSignalConditioner,
  formatBatchLine,
  parseSerialLine,
} from "@/lib/biomechanics/protocol";
import {
  MadgwickAHRS,
  createDefaultCalibration,
  processFootSample,
} from "@/lib/biomechanics/orientation";
import { FootworkAnalyzer } from "@/lib/biomechanics/stepDetector";
import type { ImuSample } from "@/types/badminton";

describe("stationary drift, ±2g (8.0g) scale reset, I2C spikes & single-foot bench test", () => {
  it("auto-normalizes an un-flashed ±2g sensor (~8.0g resting), prevents gyro drift, and counts 0 steps over 10s", () => {
    const conditioner = new FootSignalConditioner("right");
    const ahrs = new MadgwickAHRS(0.12);
    const cal = createDefaultCalibration();
    const analyzer = new FootworkAnalyzer("right");

    let stepCount = 0;
    let lastCal = processFootSample(
      {
        foot: "right",
        tMs: 0,
        seq: 0,
        axG: 0,
        ayG: 0,
        azG: 1,
        gxDps: 0,
        gyDps: 0,
        gzDps: 0,
      },
      cal,
      ahrs,
      0.01
    );

    // 10 seconds at 100Hz sitting still in a chair with ±2g raw output (~8.0g) + residual gyro bias
    for (let i = 0; i < 1000; i++) {
      const jitter = Math.sin(i * 0.23) * 0.06;
      const rawSample: ImuSample = {
        foot: "right",
        tMs: i * 10,
        seq: Math.floor(i / 5),
        axG: 0.08 + jitter * 0.3,
        ayG: -0.05 + jitter * 0.2,
        azG: 8.0 + jitter, // 16384 / 2048 = 8.0g!
        gxDps: 32.0 + jitter * 4, // 4 dps * 8x scale mismatch = 32 dps!
        gyDps: -24.0,
        gzDps: -28.0,
      };

      const clean = conditioner.process(rawSample);
      lastCal = processFootSample(clean, cal, ahrs, 0.01);
      // Ignore the initial ~350ms before the 30-sample auto-scale detector locks onto 8x
      if (i >= 40) {
        const evt = analyzer.pushSample(lastCal);
        if (evt) stepCount++;
      } else {
        analyzer.pushSample(lastCal);
        analyzer.reset();
      }
    }

    const diag = conditioner.getDiagnostics();
    expect(diag.scaleDivisor).toBe(8);
    expect(diag.rangeStatus).toBe("2g_mismatch");
    expect(lastCal.accMagG).toBeGreaterThan(0.92);
    expect(lastCal.accMagG).toBeLessThan(1.08);

    // Verify NO infinite gyro error accumulation on Pitch, Roll, or Yaw!
    expect(Math.abs(lastCal.pitchDeg)).toBeLessThan(2.5);
    expect(Math.abs(lastCal.rollDeg)).toBeLessThan(2.5);
    expect(Math.abs(lastCal.yawDeg)).toBeLessThan(5.0);
    expect(lastCal.isStationary).toBe(true);
    expect(stepCount).toBe(0);
  });

  it("rejects single-sample 15g DuPont I2C glitches and low-gyro (<45 dps) chair fidgeting with 0 false steps", () => {
    const conditioner = new FootSignalConditioner("left");
    const ahrs = new MadgwickAHRS(0.12);
    const cal = createDefaultCalibration();
    const analyzer = new FootworkAnalyzer("right");

    let stepCount = 0;

    for (let i = 0; i < 1000; i++) {
      const isSingleSpike = i > 50 && i % 80 === 0;
      const isChairTap = i > 100 && i % 150 >= 0 && i % 150 <= 3;

      const raw: ImuSample = {
        foot: "left",
        tMs: i * 10,
        seq: Math.floor(i / 5),
        axG: 0.02,
        ayG: -0.01,
        azG: isSingleSpike ? 15.2 : isChairTap ? 2.95 : 1.0 + Math.sin(i * 0.3) * 0.02,
        gxDps: isSingleSpike ? 600 : isChairTap ? 22 : 1.2,
        gyDps: isChairTap ? -18 : -0.8,
        gzDps: isChairTap ? 15 : 0.9,
      };

      const clean = conditioner.process(raw);
      const calSample = processFootSample(clean, cal, ahrs, 0.01);
      if (analyzer.pushSample(calSample)) {
        stepCount++;
      }
    }

    expect(stepCount).toBe(0);
  });

  it("reports splitStepDeltaMs = 0 (not 45000ms) when bench-testing a single connected ESP32 foot node", () => {
    const aligner = new DualFootStreamAligner();
    const ahrs = new MadgwickAHRS(0.12);
    const cal = createDefaultCalibration();
    const analyzer = new FootworkAnalyzer("right");

    const events = [];

    // Stream 2 seconds starting at t = 45,000ms on RIGHT foot only (LEFT foot turned off)
    for (let b = 0; b < 40; b++) {
      const firstTMs = 45000 + b * 50;
      const vals: number[] = [];
      for (let s = 0; s < 5; s++) {
        const tMs = firstTMs + s * 10;
        // Inject a real high-G + high-gyro lunge around t = 45,900ms
        const dist = Math.abs(tMs - 45900);
        const isImpact = dist <= 30;
        const az = isImpact ? Math.round(6.8 * 2048) : 2048;
        const gy = isImpact ? Math.round(160 * 16.4) : 0;
        vals.push(0, 0, az, 0, gy, 0);
      }
      const parsed = parseSerialLine(formatBatchLine(1, b, firstTMs, 10, vals));
      if (parsed.kind === "batch") {
        for (const sm of aligner.pushBatch(parsed)) {
          const cs = processFootSample(sm, cal, ahrs, 0.01);
          const ev = analyzer.pushSample(cs);
          if (ev) events.push(ev);
        }
      }
    }

    expect(events.length).toBe(1);
    expect(events[0].splitStepDeltaMs).toBe(0);
  });
});
