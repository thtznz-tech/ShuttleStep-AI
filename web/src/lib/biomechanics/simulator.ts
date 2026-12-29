import type {
  CalibratedSample,
  ClassifierMode,
  CustomMLModel,
  DrillContext,
  FootSide,
  FootworkClass,
  FootworkEvent,
  Handedness,
  ImuSample,
} from "@/types/badminton";
import {
  MadgwickAHRS,
  calibrateNeutralStance,
  createDefaultCalibration,
  eulerToGravityBody,
  processFootSample,
} from "./orientation";
import { FootworkAnalyzer } from "./stepDetector";

export type SimulationScenario =
  | "balanced_six_point"
  | "lunge_ankle_risk"
  | "fatigue_decay"
  | "recognition_check"
  | "single_rep_collector";

export const SIMULATION_SCENARIOS: Record<
  SimulationScenario,
  { zh: string; desc: string; drill: DrillContext }
> = {
  balanced_six_point: {
    zh: "標準均衡六點米字步",
    desc: "啟動同步 Δt 約 15–24ms、弓箭步緩衝平穩，完整示範 5 大步伐。",
    drill: "six_point",
  },
  lunge_ankle_risk: {
    zh: "上網啟動遲滯＋腳踝內翻風險",
    desc: "模擬啟動步雙腳不同步（50–85ms）與弓箭步翻轉 >20° 高風險情境。",
    drill: "front_net",
  },
  fatigue_decay: {
    zh: "後半段體能衰退模擬",
    desc: "前半段動作穩定俐落，後半段啟動延遲拉長且腳踝穩定度明顯下降。",
    drill: "six_point",
  },
  recognition_check: {
    zh: "辨識測試｜輕啟動、快並步與拖地",
    desc: "每輪約 10 秒。依序為輕啟動 2 步、連續並步 3 步、後腳拖地弓箭步、交叉步、剪刀腳。最後兩次是交替卸重與單腳踏地，預設物理規則應標為未確定。",
    drill: "free_rally",
  },
  single_rep_collector: {
    zh: "單一步伐高一致訓練樣本",
    desc: "快速產生單一類別清晰步伐（適合測試 ML 標記工作坊）。",
    drill: "free_rally",
  },
};

function gaussian(t: number, mu: number, sigma: number): number {
  const z = (t - mu) / sigma;
  return Math.exp(-0.5 * z * z);
}

interface RepSpec {
  cls: FootworkClass;
  centerTMs: number;
  deltaTMs: number;
  domPeakG: number;
  nonDomPeakG: number;
  domPitchMaxDeg: number;
  ankleRollDeg: number;
  airMs: number;
  yawRateDps: number;
  trail?: "sliding" | "still";
}

function buildScenarioSpecs(
  scenario: SimulationScenario,
  targetClass?: FootworkClass
): RepSpec[] {
  if (scenario === "recognition_check") {
    // These parameters drive only the raw sensor generator. No label or
    // schedule is passed into the detector, online or in the quick report.
    return [
      { ...specForClass("split_step", 1400, false), domPeakG: 2.25, nonDomPeakG: 2.15 },
      { ...specForClass("split_step", 2250, false), domPeakG: 2.15, nonDomPeakG: 2.1 },
      ...[3200, 3520, 3810].map(t => specForClass("chasse", t, false)),
      { ...specForClass("lunge", 4850, false), trail: "sliding" },
      specForClass("crossover", 5900, false),
      specForClass("jump_scissor", 7000, false),
      { ...specForClass("chasse", 8100, false), deltaTMs: 170, airMs: 140, yawRateDps: 80 },
      { ...specForClass("chasse", 9200, false), trail: "still", airMs: 0, yawRateDps: 75 },
    ];
  }
  if (scenario === "single_rep_collector") {
    const cls = targetClass ?? "lunge";
    return Array.from({ length: 6 }, (_, i) => specForClass(cls, 1400 + i * 1050, false));
  }

  if (scenario === "lunge_ankle_risk") {
    return [
      { cls: "split_step", centerTMs: 1300, deltaTMs: 65, domPeakG: 3.4, nonDomPeakG: 2.3, domPitchMaxDeg: 4, ankleRollDeg: 9, airMs: 65, yawRateDps: 80 },
      { cls: "lunge", centerTMs: 2150, deltaTMs: 160, domPeakG: 8.8, nonDomPeakG: 3.4, domPitchMaxDeg: 27, ankleRollDeg: 26.5, airMs: 40, yawRateDps: 140 },
      { cls: "chasse", centerTMs: 3150, deltaTMs: 110, domPeakG: 3.8, nonDomPeakG: 3.1, domPitchMaxDeg: 6, ankleRollDeg: 11, airMs: 35, yawRateDps: 120 },
      { cls: "split_step", centerTMs: 4100, deltaTMs: 74, domPeakG: 3.6, nonDomPeakG: 2.2, domPitchMaxDeg: 5, ankleRollDeg: 10, airMs: 60, yawRateDps: 90 },
      { cls: "lunge", centerTMs: 5000, deltaTMs: 155, domPeakG: 9.2, nonDomPeakG: 3.2, domPitchMaxDeg: 26, ankleRollDeg: 25.2, airMs: 35, yawRateDps: 160 },
      { cls: "crossover", centerTMs: 6000, deltaTMs: 130, domPeakG: 4.5, nonDomPeakG: 3.8, domPitchMaxDeg: 8, ankleRollDeg: 23.4, airMs: 55, yawRateDps: 490 },
      { cls: "split_step", centerTMs: 7000, deltaTMs: 58, domPeakG: 3.3, nonDomPeakG: 2.5, domPitchMaxDeg: 4, ankleRollDeg: 8, airMs: 65, yawRateDps: 85 },
      { cls: "lunge", centerTMs: 7900, deltaTMs: 165, domPeakG: 8.5, nonDomPeakG: 3.3, domPitchMaxDeg: 24, ankleRollDeg: 24.2, airMs: 40, yawRateDps: 150 },
      { cls: "jump_scissor", centerTMs: 9000, deltaTMs: 95, domPeakG: 9.4, nonDomPeakG: 6.2, domPitchMaxDeg: -10, ankleRollDeg: 22.8, airMs: 195, yawRateDps: 520 },
    ];
  }

  if (scenario === "fatigue_decay") {
    return [
      // First half: sharp & clean
      { cls: "split_step", centerTMs: 1200, deltaTMs: 14, domPeakG: 3.2, nonDomPeakG: 3.1, domPitchMaxDeg: 3, ankleRollDeg: 6.5, airMs: 70, yawRateDps: 65 },
      { cls: "lunge", centerTMs: 2050, deltaTMs: 165, domPeakG: 6.2, nonDomPeakG: 3.0, domPitchMaxDeg: 16, ankleRollDeg: 8.5, airMs: 40, yawRateDps: 120 },
      { cls: "chasse", centerTMs: 2950, deltaTMs: 100, domPeakG: 3.6, nonDomPeakG: 3.3, domPitchMaxDeg: 5, ankleRollDeg: 7.0, airMs: 30, yawRateDps: 110 },
      { cls: "split_step", centerTMs: 3800, deltaTMs: 18, domPeakG: 3.3, nonDomPeakG: 3.0, domPitchMaxDeg: 4, ankleRollDeg: 7.2, airMs: 72, yawRateDps: 75 },
      { cls: "crossover", centerTMs: 4700, deltaTMs: 120, domPeakG: 4.3, nonDomPeakG: 3.6, domPitchMaxDeg: 7, ankleRollDeg: 9.0, airMs: 50, yawRateDps: 450 },
      // Second half: fatigued decay
      { cls: "split_step", centerTMs: 5900, deltaTMs: 56, domPeakG: 3.9, nonDomPeakG: 2.5, domPitchMaxDeg: 6, ankleRollDeg: 14.5, airMs: 55, yawRateDps: 90 },
      { cls: "lunge", centerTMs: 7050, deltaTMs: 170, domPeakG: 8.4, nonDomPeakG: 3.3, domPitchMaxDeg: 25, ankleRollDeg: 24.5, airMs: 35, yawRateDps: 160 },
      { cls: "chasse", centerTMs: 8250, deltaTMs: 115, domPeakG: 4.1, nonDomPeakG: 3.0, domPitchMaxDeg: 7, ankleRollDeg: 15.5, airMs: 30, yawRateDps: 130 },
      { cls: "split_step", centerTMs: 9500, deltaTMs: 68, domPeakG: 4.0, nonDomPeakG: 2.4, domPitchMaxDeg: 6, ankleRollDeg: 16.0, airMs: 50, yawRateDps: 95 },
      { cls: "jump_scissor", centerTMs: 10850, deltaTMs: 105, domPeakG: 8.9, nonDomPeakG: 5.5, domPitchMaxDeg: -8, ankleRollDeg: 23.2, airMs: 180, yawRateDps: 470 },
    ];
  }

  // balanced_six_point
  return [
    specForClass("split_step", 1200, false),
    specForClass("lunge", 2050, false),
    specForClass("chasse", 2950, false),
    specForClass("split_step", 3800, false),
    specForClass("crossover", 4700, false),
    specForClass("jump_scissor", 5800, false),
    specForClass("split_step", 6950, false),
    specForClass("lunge", 7850, false),
    specForClass("chasse", 8750, false),
    specForClass("crossover", 9650, false),
  ];
}

function specForClass(
  cls: FootworkClass,
  centerTMs: number,
  risky: boolean
): RepSpec {
  switch (cls) {
    case "split_step":
      return {
        cls,
        centerTMs,
        deltaTMs: risky ? 62 : 16,
        domPeakG: 3.2,
        nonDomPeakG: risky ? 2.1 : 3.0,
        domPitchMaxDeg: 3,
        ankleRollDeg: risky ? 14 : 6.5,
        airMs: 70,
        yawRateDps: 70,
      };
    case "lunge":
      return {
        cls,
        centerTMs,
        deltaTMs: 165,
        domPeakG: risky ? 8.8 : 6.3,
        nonDomPeakG: 3.1,
        domPitchMaxDeg: risky ? 26 : 17,
        ankleRollDeg: risky ? 22 : 9.0,
        airMs: 35,
        yawRateDps: 135,
      };
    case "chasse":
      return {
        cls,
        centerTMs,
        deltaTMs: 105,
        domPeakG: 3.5,
        nonDomPeakG: 3.2,
        domPitchMaxDeg: 5,
        ankleRollDeg: 7.5,
        airMs: 30,
        yawRateDps: 120,
      };
    case "crossover":
      return {
        cls,
        centerTMs,
        deltaTMs: 125,
        domPeakG: 4.3,
        nonDomPeakG: 3.7,
        domPitchMaxDeg: 7,
        ankleRollDeg: 9.2,
        airMs: 45,
        yawRateDps: 480,
      };
    case "jump_scissor":
      return {
        cls,
        centerTMs,
        deltaTMs: 90,
        domPeakG: 7.2,
        nonDomPeakG: 5.5,
        domPitchMaxDeg: -9,
        ankleRollDeg: 10.5,
        airMs: 195,
        yawRateDps: 520,
      };
  }
}

// Build a planted pose before releasing it. The gyroscope and gravity use
// the same trajectory, so a landing does not leave a permanent roll offset.
function landingPose(ms: number) {
  if (ms <= -100 || ms >= 310) return 0;
  if (ms < 0) return (1 + Math.cos(Math.PI * ms / 100)) / 2;
  if (ms <= 130) return 1;
  return (1 + Math.cos(Math.PI * (ms - 130) / 180)) / 2;
}

export function generateScenarioRawSamples(
  scenario: SimulationScenario,
  handedness: Handedness = "right",
  targetClass?: FootworkClass,
  mountTiltPitchDeg = 28,
  mountTiltRollDeg = -4
): { leftRaw: ImuSample[]; rightRaw: ImuSample[]; durationSec: number } {
  const specs = buildScenarioSpecs(scenario, targetClass);
  const lastCenter = specs[specs.length - 1]?.centerTMs ?? 8000;
  const totalMs = lastCenter + 1200;
  const dtMs = 10;
  const domFoot: FootSide = handedness === "right" ? "right" : "left";

  const mirror = handedness === "right" ? 1 : -1;
  const leftRaw: ImuSample[] = [];
  const rightRaw: ImuSample[] = [];

  for (let tMs = 0; tMs <= totalMs; tMs += dtMs) {
    const seq = Math.floor(tMs / 50);

    for (const foot of ["left", "right"] as FootSide[]) {
      const isDom = foot === domFoot;
      let extraPitchDeg = 0;
      let extraRollDeg = 0;
      let extraMagG = 0;
      let pitchRate = 0;
      let rollRate = 0;
      let yawRate = 0;
      let inFlight = false;

      for (const spec of specs) {
        if (!isDom && spec.trail) {
          // The sliding shoe rotates under gravity without a separate impact.
          if (spec.trail === "sliding") {
            const rel = tMs - spec.centerTMs;
            const tilt = (ms: number) => Math.abs(ms) < 300
              ? -mirror * 14 * (1 + Math.cos(Math.PI * ms / 300)) : 0;
            extraRollDeg += tilt(rel);
            rollRate += (tilt(rel) - tilt(rel - dtMs)) * 1000 / dtMs;
          }
          continue;
        }
        const footPeakT = isDom ? spec.centerTMs : spec.centerTMs + spec.deltaTMs;
        const peakG = isDom ? spec.domPeakG : spec.nonDomPeakG;

        // Pre-landing flight dip
        if (spec.airMs > 20) {
          const flightStart = footPeakT - spec.airMs - 45;
          const flightEnd = footPeakT - 45;
          if (tMs >= flightStart && tMs <= flightEnd) {
            inFlight = true;
            extraMagG = -0.78;
            yawRate += (foot === "right" ? 1 : -1) * spec.yawRateDps * 0.7;
          }
        }

        // Landing impulse Gaussian
        const gEnv = gaussian(tMs, footPeakT, 28);
        if (gEnv > 0.02 && !inFlight) {
          extraMagG = Math.max(extraMagG, (peakG - 1.0) * gEnv);
          yawRate += (foot === "right" ? 1 : -1) * spec.yawRateDps * gEnv;
        }
        const relativeMs = tMs - footPeakT;
        const pose = landingPose(relativeMs);
        const rate = (pose - landingPose(relativeMs - dtMs)) * 1000 / dtMs;
        const rollTarget = (foot === "right" ? 1 : -1) * spec.ankleRollDeg * (isDom ? 1 : 0.6);
        const pitchTarget = spec.domPitchMaxDeg * (isDom ? 1 : 0.45);
        extraPitchDeg += pitchTarget * pose;
        extraRollDeg += rollTarget * pose;
        pitchRate += pitchTarget * rate;
        rollRate += rollTarget * rate;
      }

      const noise = Math.sin(tMs * 0.071 + (isDom ? 0 : 1.7)) * 0.025;
      const pitch = mountTiltPitchDeg + extraPitchDeg;
      const roll = mirror * mountTiltRollDeg + extraRollDeg;
      const gVec = eulerToGravityBody(pitch, roll);
      // Body rates for Rz(yaw) Ry(-pitch) Rx(roll), evaluated at the interval midpoint.
      const midRoll = roll - rollRate * dtMs / 2000;
      const axis = eulerToGravityBody(pitch - pitchRate * dtMs / 2000, midRoll);
      const rollRad = midRoll * Math.PI / 180;

      const scale = inFlight ? Math.max(0.18, 1 + extraMagG) : 1 + extraMagG;
      const sample: ImuSample = {
        foot,
        tMs,
        seq,
        axG: gVec.axG * scale + noise,
        ayG: gVec.ayG * scale + mirror * noise * 0.5,
        azG: gVec.azG * scale + noise,
        gxDps: rollRate + yawRate * axis.axG,
        gyDps: -pitchRate * Math.cos(rollRad) + yawRate * axis.ayG,
        gzDps: pitchRate * Math.sin(rollRad) + yawRate * axis.azG,
      };

      if (foot === "left") leftRaw.push(sample);
      else rightRaw.push(sample);
    }
  }

  return { leftRaw, rightRaw, durationSec: totalMs / 1000 };
}

export function generateSimulatedSession(
  scenario: SimulationScenario,
  handedness: Handedness = "right",
  targetClass?: FootworkClass,
  mode: ClassifierMode = "physics",
  model: CustomMLModel | null = null
): {
  classifierMode: ClassifierMode;
  leftCalibrated: CalibratedSample[];
  rightCalibrated: CalibratedSample[];
  events: FootworkEvent[];
  durationSec: number;
} {
  const { leftRaw, rightRaw, durationSec } = generateScenarioRawSamples(
    scenario,
    handedness,
    targetClass
  );

  // Use initial 600ms quiet stance to calibrate simulated 28-degree shoe-lace tilt
  const cal = calibrateNeutralStance(
    leftRaw.slice(0, 60),
    rightRaw.slice(0, 60),
    createDefaultCalibration()
  );

  const leftAhrs = new MadgwickAHRS(0.12);
  const rightAhrs = new MadgwickAHRS(0.12);
  const analyzer = new FootworkAnalyzer(handedness);
  analyzer.setCustomModel(model);
  analyzer.setMode(mode);

  const leftCalibrated: CalibratedSample[] = [];
  const rightCalibrated: CalibratedSample[] = [];
  const events: FootworkEvent[] = [];

  for (let i = 0; i < leftRaw.length; i++) {
    const lc = processFootSample(leftRaw[i], cal, leftAhrs, 0.01);
    const rc = processFootSample(rightRaw[i], cal, rightAhrs, 0.01);
    leftCalibrated.push(lc);
    rightCalibrated.push(rc);
    const e1 = analyzer.pushSample(lc);
    if (e1) events.push(e1);
    const e2 = analyzer.pushSample(rc);
    if (e2) events.push(e2);
  }
  const flushed = analyzer.flush();
  if (flushed) events.push(flushed);

  return { leftCalibrated, rightCalibrated, events, durationSec, classifierMode: analyzer.getMode() };
}
