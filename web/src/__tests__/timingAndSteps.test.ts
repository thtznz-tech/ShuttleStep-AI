import { describe, expect, it } from "vitest";
import { extractEventFeaturesFromWindow, sharedLowGMs } from "@/lib/biomechanics/features";
import { computeXorChecksum, parseSerialLine, receiverTimingQuality } from "@/lib/biomechanics/protocol";
import { generateSimulatedSession } from "@/lib/biomechanics/simulator";
import { FootworkAnalyzer, classifyPhysicsRule } from "@/lib/biomechanics/stepDetector";
import type { CalibratedSample, FootworkEvent } from "@/types/badminton";

const sim = generateSimulatedSession("lunge_ankle_risk");

function status(ages = "") {
  const body = "S,1000,100,100,0,0,AA:BB:CC:DD:EE:FF" + ages;
  const parsed = parseSerialLine(body + "*" + computeXorChecksum(body));
  if (parsed.kind !== "status") throw new Error(parsed.kind);
  return { ...parsed, lastUpdatedAt: 1000 };
}

describe("clock quality on the USB path", () => {
  it("handles legacy, partial, stale, invalid and signed status fields", () => {
    for (const extra of ["", ",NA,0", ",1,", ",2,2147483648", ",1,invalid"]) {
      expect(receiverTimingQuality(status(extra), 1200)).toBe("unknown");
    }
    expect(receiverTimingQuality(status(",2,3"), 3600)).toBe("unknown");
    expect(receiverTimingQuality(status(",0,0"), 1200)).toBe("ok");
    expect(receiverTimingQuality(status(",-38,2"), 1200)).toBe("suspect");
    expect(receiverTimingQuality(status(",1,41"), 1200)).toBe("suspect");
  });

  it("keeps an uncertain window unscored even if the next status recovers", () => {
    const detector = new FootworkAnalyzer();
    const events: FootworkEvent[] = [];
    for (const [i,left] of sim.leftCalibrated.entries()) {
      detector.setTimingQuality(left.tMs === 1350 ? "suspect" : "ok");
      for (const sample of [left,sim.rightCalibrated[i]]) {
        const event = detector.pushSample(sample);
        if (event) events.push(event);
      }
    }
    expect(events[0]).toMatchObject({
      timingQuality: "suspect", footworkClass: "split_step", splitStepDeltaMs: null, airTimeMs: null,
    });
    expect(events[0].flags).not.toContain("late_split_step");
    expect(events.some(e => e.timingQuality === "ok" && e.flags.includes("late_split_step"))).toBe(true);
  });
});

describe("motion evidence", () => {
  it("replays the interactive challenge through the same detector for either hand", () => {
    for (const hand of ["right", "left"] as const) {
      const { events } = generateSimulatedSession("recognition_check", hand);
      expect(events.map(e => e.footworkClass)).toEqual([
        "split_step", "split_step", "chasse", "chasse", "chasse", "lunge",
        "crossover", "jump_scissor", null, null,
      ]);
      expect(events[5].splitStepDeltaMs).toBeNull();
      expect(events[5].flags).not.toContain("high_ankle_roll");
      expect(events[8].airTimeMs).toBe(0);
      expect(events.slice(-2).every(e => e.unclassifiedReason === "uncertain")).toBe(true);
    }
  });

  const samples = (start: number, count: number, foot: "left" | "right" = "left") =>
    Array.from({ length: count }, (_, i): CalibratedSample => ({
      ...sim.leftCalibrated[0], foot, tMs: start + 10 * i, accMagG: 0.3, isStationary: false,
    }));

  it("measures only the continuous intersection and keeps v2 model inputs compatible", () => {
    const left = samples(0,14);
    const right = samples(170,14,"right");
    const { features, metrics } = extractEventFeaturesFromWindow(left,right,"right",700);
    expect(metrics.bilateralAirTimeMs).toBe(0);
    expect(features[14]).toBe(140);
    expect(classifyPhysicsRule({...metrics, domPeakG: 3.5, nonDomPeakG: 3.2, bilateralDeltaTMs: 170}).footworkClass).toBeNull();
    expect(sharedLowGMs(left,samples(35,14))).toBe(105);
    expect(sharedLowGMs(left,[...samples(0,4),...samples(90,5)])).toBe(50);
    expect(sharedLowGMs(left,[{ ...left[0], busFault: true }])).toBe(0);
  });

  it("keeps an isolated tap undecided and a braking foot with a sliding trail untimed", () => {
    const { metrics } = extractEventFeaturesFromWindow([], [], "right", 700);
    const drag = { ...metrics, domPeakG: 6, nonDomPeakG: 1.1, domIsLeading: 0, peakGRatio: 5.45,
      domPitchMaxDeg: 16, domAirTimeMs: 40, nonDomSwingGyroRmsDps: 65 };
    expect(classifyPhysicsRule(drag).footworkClass).toBe("lunge");
    expect(classifyPhysicsRule({...drag, nonDomSwingGyroRmsDps: 0}).footworkClass).toBeNull();
    expect(classifyPhysicsRule({...drag, domPitchMaxDeg: 4, domPeakG: 3}).footworkClass).toBeNull();
  });

  it("counts repeated low-impact paired split steps without double counting", () => {
    const source = generateSimulatedSession("single_rep_collector", "right", "split_step");
    const detector = new FootworkAnalyzer();
    const events: FootworkEvent[] = [];
    for (const [i,left] of source.leftCalibrated.entries()) {
      for (const s of [left,source.rightCalibrated[i]]) {
        const gain = events.length >= 3 ? 0.48 : 0.56;
        const event = detector.pushSample({ ...s, accMagG: s.accMagG > 1 ? 1 + (s.accMagG - 1) * gain : s.accMagG });
        if (event) events.push(event);
      }
    }
    expect(events.map(e => e.footworkClass)).toEqual(Array(6).fill("split_step"));
  });
});
