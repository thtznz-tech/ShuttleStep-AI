import { describe, expect, it } from "vitest";
import {
  MadgwickAHRS,
  calibrateNeutralStance,
  createDefaultCalibration,
  eulerToGravityBody,
  processFootSample,
} from "@/lib/biomechanics/orientation";
import type { ImuSample } from "@/types/badminton";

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
});
