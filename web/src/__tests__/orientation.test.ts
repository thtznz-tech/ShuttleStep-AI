import { describe, expect, it } from "vitest";
import {
  MadgwickAHRS,
  calibrateNeutralStance,
  createDefaultCalibration,
  eulerToGravityBody,
  processFootSample,
  quatToEulerDeg,
} from "@/lib/biomechanics/orientation";
import {
  createTelemetryBuffer,
  pushTelemetrySample,
} from "@/lib/biomechanics/../../components/LiveWaveformCanvas";
import { generateScenarioRawSamples } from "@/lib/biomechanics/simulator";
import { computeEffectiveInversionDeg, type ImuSample } from "@/types/badminton";

describe("orientation & 2s instep tilt calibration", () => {
  it("zeros out a 32-degree shoe-lace mounting tilt within 1.5 degrees", () => {
    const mountPitch = 32;
    const mountRoll = -7;
    const grav = eulerToGravityBody(mountPitch, mountRoll);

    const restingSamples: ImuSample[] = [];
    for (let i = 0; i < 100; i++) {
      restingSamples.push({
        foot: "right",
        tMs: i * 10,
        seq: i,
        axG: grav.axG,
        ayG: grav.ayG,
        azG: grav.azG,
        gxDps: 0,
        gyDps: 0,
        gzDps: 0,
      });
    }

    const cal = calibrateNeutralStance([], restingSamples, createDefaultCalibration());
    expect(Math.abs(cal.rightOffsetPitchDeg - mountPitch)).toBeLessThan(1.5);
    expect(Math.abs(cal.rightOffsetRollDeg - mountRoll)).toBeLessThan(1.5);

    const filter = new MadgwickAHRS(0.15);
    let last = processFootSample(restingSamples[0], cal, filter, 0.01);
    for (let i = 1; i < 100; i++) {
      last = processFootSample(restingSamples[i], cal, filter, 0.01);
    }
    expect(Math.abs(last.pitchDeg)).toBeLessThan(1.5);
    expect(Math.abs(last.rollDeg)).toBeLessThan(1.5);
  });

  it("reports positive calibrated pitch on +18 degree heel-strike after calibration", () => {
    const mountPitch = 32;
    const mountRoll = 0;
    const restGrav = eulerToGravityBody(mountPitch, mountRoll);

    const restSamples: ImuSample[] = Array.from({ length: 80 }, (_, i) => ({
      foot: "right",
      tMs: i * 10,
      seq: i,
      axG: restGrav.axG,
      ayG: restGrav.ayG,
      azG: restGrav.azG,
      gxDps: 0,
      gyDps: 0,
      gzDps: 0,
    }));

    const cal = calibrateNeutralStance([], restSamples, createDefaultCalibration());
    const strikeGrav = eulerToGravityBody(mountPitch + 18, mountRoll);
    const filter = new MadgwickAHRS(0.25);

    let last = processFootSample(restSamples[0], cal, filter, 0.01);
    for (let i = 0; i < 120; i++) {
      last = processFootSample(
        {
          foot: "right",
          tMs: 800 + i * 10,
          seq: 80 + i,
          axG: strikeGrav.axG,
          ayG: strikeGrav.ayG,
          azG: strikeGrav.azG,
          gxDps: 0,
          gyDps: 0,
          gzDps: 0,
        },
        cal,
        filter,
        0.01
      );
    }

    expect(last.pitchDeg).toBeGreaterThan(14);
    expect(last.pitchDeg).toBeLessThan(22);
  });

  it("does not mistake flat-shoe high-G lateral braking acceleration (ayG) for ankle roll or trigger unloaded chair sprain alerts", () => {
    const cal = createDefaultCalibration();
    const filter = new MadgwickAHRS(0.12);

    // 0.5s flat resting stance
    for (let i = 0; i < 50; i++) {
      processFootSample(
        {
          foot: "right",
          tMs: i * 10,
          seq: i,
          axG: 0,
          ayG: 0,
          azG: 1,
          gxDps: 0,
          gyDps: 0,
          gzDps: 0,
        },
        cal,
        filter,
        0.01
      );
    }

    // Flat shoe (gxDps = 0) executing a sharp 2.8g horizontal lateral stop (ayG = -2.8g, azG = 1.6g)
    // Raw atan2(-ayG, azG) would be +60.3 deg if raw accel leaked into rollDeg!
    let maxRollDuringFlatBrake = 0;
    const buf = createTelemetryBuffer(32);
    for (let i = 50; i < 58; i++) {
      const s = processFootSample(
        {
          foot: "right",
          tMs: i * 10,
          seq: i,
          axG: 0.2,
          ayG: -2.8,
          azG: 1.6,
          gxDps: 0,
          gyDps: 0,
          gzDps: 0,
        },
        cal,
        filter,
        0.01
      );
      pushTelemetrySample(buf, s);
      if (Math.abs(s.rollDeg) > maxRollDuringFlatBrake) {
        maxRollDuringFlatBrake = Math.abs(s.rollDeg);
      }
    }
    expect(maxRollDuringFlatBrake).toBeLessThan(3.0);
    expect(buf.rightOrientation.alert).toBe("none");

    // Sitting in a chair tilting unloaded shoe to 32 deg lateral roll at 1.0g must NOT trigger sprain alert
    const chairTilt = eulerToGravityBody(0, 32);
    const chairFilter = new MadgwickAHRS(0.2);
    for (let i = 0; i < 60; i++) {
      const s = processFootSample(
        {
          foot: "right",
          tMs: 1000 + i * 10,
          seq: i,
          axG: chairTilt.axG,
          ayG: chairTilt.ayG,
          azG: chairTilt.azG,
          gxDps: 0,
          gyDps: 0,
          gzDps: 0,
        },
        cal,
        chairFilter,
        0.01
      );
      pushTelemetrySample(buf, s);
    }
    expect(buf.rightOrientation.alert).toBe("none");

    // Medial trailing-foot lunge toe-drag (-28 deg on right foot) is discounted below warning threshold
    expect(computeEffectiveInversionDeg("right", -28)).toBeLessThan(22);
    // True lateral inversion (+28 deg on right foot, -28 deg on left foot) preserves full clinical angle
    expect(computeEffectiveInversionDeg("right", 28)).toBe(28);
    expect(computeEffectiveInversionDeg("left", -28)).toBe(28);
  });

  it("matches right-handed physical MPU6050 roll sign (+ayG / +gxDps => +rollDeg right edge down)", () => {
    // Physical MPU6050 flat on shoe (+X toe, +Y left, +Z up):
    // Tilting RIGHT edge down by +30 deg lifts +Y uphill (ayG = +0.5g, azG = +0.866g)
    // and rotates positively around +X (+gxDps > 0).
    const cal = createDefaultCalibration();
    const staticFilter = new MadgwickAHRS(0.12);
    const staticRoll = processFootSample(
      {
        foot: "right",
        tMs: 0,
        seq: 0,
        axG: 0,
        ayG: Math.sin((30 * Math.PI) / 180),
        azG: Math.cos((30 * Math.PI) / 180),
        gxDps: 0,
        gyDps: 0,
        gzDps: 0,
      },
      cal,
      staticFilter,
      0.01
    );
    expect(staticRoll.rollDeg).toBeGreaterThan(28.5);
    expect(staticRoll.rollDeg).toBeLessThan(31.5);
    expect(quatToEulerDeg(staticFilter.getQuaternion()).rollDeg).toBeGreaterThan(28.5);

    // Dynamic roll integration: start flat, apply +150 dps around +X for 0.2s (+30 deg right edge down)
    const dynFilter = new MadgwickAHRS(0.08);
    for (let i = 0; i < 30; i++) {
      processFootSample(
        {
          foot: "right",
          tMs: i * 10,
          seq: i,
          axG: 0,
          ayG: 0,
          azG: 1,
          gxDps: 0,
          gyDps: 0,
          gzDps: 0,
        },
        cal,
        dynFilter,
        0.01
      );
    }
    let lastDyn = staticRoll;
    for (let i = 0; i < 20; i++) {
      const angRad = (((i + 1) * 1.5) * Math.PI) / 180;
      lastDyn = processFootSample(
        {
          foot: "right",
          tMs: 300 + i * 10,
          seq: 30 + i,
          axG: 0,
          ayG: Math.sin(angRad),
          azG: Math.cos(angRad),
          gxDps: 150,
          gyDps: 0,
          gzDps: 0,
        },
        cal,
        dynFilter,
        0.01
      );
    }
    expect(lastDyn.rollDeg).toBeGreaterThan(27);
    expect(lastDyn.rollDeg).toBeLessThan(33);
  });

  it("keeps integrated gyro and gravity aligned during mirrored simulated lunges", () => {
    for (const hand of ["left", "right"] as const) {
      const { leftRaw, rightRaw } = generateScenarioRawSamples("lunge_ankle_risk", hand);
      // Disable accelerometer correction so it cannot hide a reversed gyro axis.
      const gyro = new MadgwickAHRS(0);
      let impacts = 0;
      for (const s of hand === "right" ? rightRaw : leftRaw) {
        const q = gyro.update(s.axG, s.ayG, s.azG, s.gxDps, s.gyDps, s.gzDps, 0.01);
        const norm = Math.hypot(s.axG, s.ayG, s.azG);
        if (norm < 8) continue;
        const { pitchDeg, rollDeg } = quatToEulerDeg(q);
        const g = eulerToGravityBody(pitchDeg, rollDeg);
        const dot = (g.axG * s.axG + g.ayG * s.ayG + g.azG * s.azG) / norm;
        expect(dot).toBeGreaterThan(Math.cos(3 * Math.PI / 180));
        impacts++;
      }
      expect(impacts).toBeGreaterThan(0);
    }
  });
});
