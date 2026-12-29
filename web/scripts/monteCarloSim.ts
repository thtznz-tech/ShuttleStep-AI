/**
 * Massive Monte-Carlo Adversarial Hardware-Fault & Badminton Footwork Simulation Benchmark
 *
 * Tests 18 real-world stationary / seated / noisy / hardware-fault scenarios (2,700 trials)
 * + 5 badminton footwork classes under randomized athlete & RF conditions (900 trials)
 * = 3,600 trials (~4,320,000 dual-foot IMU samples) directly against the production pipeline.
 */
import {
  DualFootStreamAligner,
  FootSignalConditioner,
} from "../src/lib/biomechanics/protocol";
import {
  MadgwickAHRS,
  calibrateNeutralStance,
  createDefaultCalibration,
  eulerToGravityBody,
  processFootSample,
} from "../src/lib/biomechanics/orientation";
import { FootworkAnalyzer } from "../src/lib/biomechanics/stepDetector";
import {
  FOOTWORK_CLASSES,
  type FootSide,
  type FootworkClass,
  type ImuSample,
} from "../src/types/badminton";
import { generateScenarioRawSamples } from "../src/lib/biomechanics/simulator";

// Deterministic fast PRNG (Mulberry32) + Box-Muller Gaussian
class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }
  gauss(mean = 0, std = 1): number {
    const u1 = Math.max(1e-9, this.next());
    const u2 = this.next();
    return mean + std * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
}

interface SimTrialResult {
  falseSteps: number;
  maxAngleDriftDeg: number;
  rmsAccJitterG: number;
}

function runStationaryPipeline(
  leftStream: ImuSample[],
  rightStream: ImuSample[],
  angleSteadyStartSample = 25
): SimTrialResult {
  const leftCond = new FootSignalConditioner("left");
  const rightCond = new FootSignalConditioner("right");
  const leftAhrs = new MadgwickAHRS(0.12);
  const rightAhrs = new MadgwickAHRS(0.12);
  const analyzer = new FootworkAnalyzer("right");

  // Calibrate from first 40 conditioned samples ONLY if seq is even; odd seq tests raw uncalibrated USB connect!
  const useUncalibrated = leftStream.length > 0 && (leftStream[0].seq & 1) === 1;
  let cal = createDefaultCalibration();

  let falseSteps = 0;
  let maxAngleDriftDeg = 0;
  let accErrSqSum = 0;
  let accCount = 0;
  let baselinePitchL: number | null = null;
  let baselineRollL: number | null = null;
  let baselineYawL: number | null = null;

  const calBufL: ImuSample[] = [];
  const calBufR: ImuSample[] = [];

  const maxLen = Math.max(leftStream.length, rightStream.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < leftStream.length) {
      const cl = leftCond.process(leftStream[i]);
      if (!useUncalibrated && i < 40) calBufL.push(cl);
      if (!useUncalibrated && i === 40) {
        cal = calibrateNeutralStance(calBufL, calBufR, cal);
        leftAhrs.zeroYawReference();
        rightAhrs.zeroYawReference();
        baselinePitchL = null;
        baselineRollL = null;
        baselineYawL = null;
      }
      const sl = processFootSample(cl, cal, leftAhrs, 0.01);
      // ZERO warmup pardon for false steps: count every single false step from Sample #0!
      if (analyzer.pushSample(sl)) falseSteps++;

      if (i >= angleSteadyStartSample && (useUncalibrated || i >= 41)) {
        if (baselinePitchL === null) {
          baselinePitchL = sl.pitchDeg;
          baselineRollL = sl.rollDeg;
          baselineYawL = sl.yawDeg;
        }
        const drift = Math.max(
          Math.abs(sl.pitchDeg - baselinePitchL),
          Math.abs(sl.rollDeg - (baselineRollL ?? 0)),
          Math.abs(sl.yawDeg - (baselineYawL ?? 0))
        );
        if (drift > maxAngleDriftDeg) maxAngleDriftDeg = drift;
        const dAcc = sl.accMagG - 1.0;
        accErrSqSum += dAcc * dAcc;
        accCount++;
      }
    }

    if (i < rightStream.length) {
      const cr = rightCond.process(rightStream[i]);
      if (!useUncalibrated && i < 40) calBufR.push(cr);
      const sr = processFootSample(cr, cal, rightAhrs, 0.01);
      // ZERO warmup pardon for false steps on right foot too!
      if (analyzer.pushSample(sr)) falseSteps++;
    }
  }

  return {
    falseSteps,
    maxAngleDriftDeg,
    rmsAccJitterG: accCount > 0 ? Math.sqrt(accErrSqSum / accCount) : 0,
  };
}

type ScenarioGenerator = (rng: Rng, N: number) => { left: ImuSample[]; right: ImuSample[] };

function makeBaseTilt(rng: Rng) {
  const pitch = rng.range(-15, 55); // Sitting in chair: flat to dangling 55 deg!
  const roll = rng.range(-25, 25);
  return eulerToGravityBody(pitch, roll);
}

const ADVERSARIAL_SCENARIOS: Array<{ name: string; gen: ScenarioGenerator }> = [
  {
    name: "01_thermal_noise_16g",
    gen: (rng, N) => {
      const gL = makeBaseTilt(rng);
      const gR = makeBaseTilt(rng);
      const bx = rng.range(-8, 8);
      const bz = rng.range(-8, 8);
      const left: ImuSample[] = [];
      const right: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const drift = (i / N) * 1.8;
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: i >> 2,
          axG: gL.axG + rng.gauss(0, 0.025),
          ayG: gL.ayG + rng.gauss(0, 0.025),
          azG: gL.azG + rng.gauss(0, 0.025),
          gxDps: bx + drift + rng.gauss(0, 1.5),
          gyDps: rng.gauss(0, 1.5),
          gzDps: bz - drift + rng.gauss(0, 1.5),
        });
        right.push({
          foot: "right",
          tMs: i * 10,
          seq: i >> 2,
          axG: gR.axG + rng.gauss(0, 0.025),
          ayG: gR.ayG + rng.gauss(0, 0.025),
          azG: gR.azG + rng.gauss(0, 0.025),
          gxDps: -bx + rng.gauss(0, 1.5),
          gyDps: rng.gauss(0, 1.5),
          gzDps: bz + rng.gauss(0, 1.5),
        });
      }
      return { left, right };
    },
  },
  {
    name: "02_unflashed_2g_clean_8g",
    gen: (rng, N) => {
      const gL = makeBaseTilt(rng);
      const gR = makeBaseTilt(rng);
      const bx = rng.range(-45, 45);
      const left: ImuSample[] = [];
      const right: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG * 8 + rng.gauss(0, 0.08),
          ayG: gL.ayG * 8 + rng.gauss(0, 0.08),
          azG: gL.azG * 8 + rng.gauss(0, 0.08),
          gxDps: bx + rng.gauss(0, 6),
          gyDps: rng.gauss(0, 6),
          gzDps: -bx + rng.gauss(0, 6),
        });
        right.push({
          foot: "right",
          tMs: i * 10,
          seq: 1,
          axG: gR.axG * 8 + rng.gauss(0, 0.08),
          ayG: gR.ayG * 8 + rng.gauss(0, 0.08),
          azG: gR.azG * 8 + rng.gauss(0, 0.08),
          gxDps: bx * 0.7 + rng.gauss(0, 6),
          gyDps: rng.gauss(0, 6),
          gzDps: rng.gauss(0, 6),
        });
      }
      return { left, right };
    },
  },
  {
    name: "03_unflashed_2g_heavy_20Hz_RF_ripple",
    gen: (rng, N) => {
      // Every 5 samples (50ms = 20Hz ESP-NOW TX), power rail dips causing +/-1.1g ripple on 8g (std/mean ~ 12%!)
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      const right: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const rfBurst = i % 5 <= 1 ? rng.range(-1.3, 1.4) : rng.gauss(0, 0.22);
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG * 8 + rfBurst * 0.5,
          ayG: gL.ayG * 8 - rfBurst * 0.4,
          azG: gL.azG * 8 + rfBurst,
          gxDps: 28 + rfBurst * 55 + rng.gauss(0, 14),
          gyDps: -19 + rfBurst * 40 + rng.gauss(0, 14),
          gzDps: 33 - rfBurst * 45 + rng.gauss(0, 14),
        });
        right.push({ ...left[i], foot: "right" });
      }
      return { left, right };
    },
  },
  {
    name: "04_unflashed_2g_rail_saturated_12g_to_18g",
    gen: (rng, N) => {
      // Sensor in +/-2g with huge factory offset or clipping at +/-32767 -> 11g..18g steady norm!
      const scale = rng.range(10.5, 16.0);
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const n = rng.gauss(0, 0.4);
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: Math.max(-16, Math.min(16, gL.axG * scale + n)),
          ayG: Math.max(-16, Math.min(16, gL.ayG * scale - n)),
          azG: Math.max(-16, Math.min(16, gL.azG * scale + n)),
          gxDps: rng.gauss(25, 18),
          gyDps: rng.gauss(-20, 18),
          gzDps: rng.gauss(15, 18),
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "05_mid_session_brownout_1g_to_8g_jump",
    gen: (rng, N) => {
      // Starts normal 1g, then at t=3.5s GY-521 brown-outs back to +/-2g (8.0g)!
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const mult = i < 350 ? 1 : 8;
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG * mult + rng.gauss(0, 0.03 * mult),
          ayG: gL.ayG * mult + rng.gauss(0, 0.03 * mult),
          azG: gL.azG * mult + rng.gauss(0, 0.03 * mult),
          gxDps: (2.5 + rng.gauss(0, 1.5)) * mult,
          gyDps: rng.gauss(0, 1.5) * mult,
          gzDps: (-3.0 + rng.gauss(0, 1.5)) * mult,
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "06_repeated_brownout_oscillation_1g_8g",
    gen: (rng, N) => {
      // Watchdog resets every 2s while loose power repeatedly drops it to 8g
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const mult = Math.floor(i / 200) % 2 === 0 ? 1 : 8;
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG * mult + rng.gauss(0, 0.03 * mult),
          ayG: gL.ayG * mult + rng.gauss(0, 0.03 * mult),
          azG: gL.azG * mult + rng.gauss(0, 0.03 * mult),
          gxDps: rng.gauss(2, 2) * mult,
          gyDps: rng.gauss(-1, 2) * mult,
          gzDps: rng.gauss(1, 2) * mult,
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "07_multi_sample_I2C_burst_spikes_2_to_4_samples",
    gen: (rng, N) => {
      // Loose DuPont wire causing 2-to-4 consecutive corrupted samples (+/-16g + 1500 dps) every ~600ms!
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      let burstLeft = 0;
      for (let i = 0; i < N; i++) {
        if (i > 60 && i % 65 === 0) burstLeft = Math.floor(rng.range(2, 4.9));
        if (burstLeft > 0) {
          burstLeft--;
          left.push({
            foot: "left",
            tMs: i * 10,
            seq: 1,
            axG: rng.next() > 0.5 ? 15.9 : -15.9,
            ayG: rng.next() > 0.5 ? 15.9 : -0.5,
            azG: -15.9,
            gxDps: rng.range(400, 1990),
            gyDps: rng.range(-1990, -400),
            gzDps: rng.range(300, 1800),
          });
        } else {
          left.push({
            foot: "left",
            tMs: i * 10,
            seq: 1,
            axG: gL.axG + rng.gauss(0, 0.02),
            ayG: gL.ayG + rng.gauss(0, 0.02),
            azG: gL.azG + rng.gauss(0, 0.02),
            gxDps: rng.gauss(0, 1.5),
            gyDps: rng.gauss(0, 1.5),
            gzDps: rng.gauss(0, 1.5),
          });
        }
      }
      return { left, right: [] };
    },
  },
  {
    name: "08_I2C_zero_dropouts_and_reconnect",
    gen: (rng, N) => {
      // Intermittent sleep/0x0000 zero reads for 8-15 samples (looks like fake free-fall!) then back to 1g/8g
      const gL = makeBaseTilt(rng);
      const mult = rng.next() > 0.5 ? 8 : 1;
      const left: ImuSample[] = [];
      let zeroLeft = 0;
      for (let i = 0; i < N; i++) {
        if (i > 60 && i % 90 === 0) zeroLeft = Math.floor(rng.range(6, 16));
        if (zeroLeft > 0) {
          zeroLeft--;
          left.push({
            foot: "left",
            tMs: i * 10,
            seq: 1,
            axG: 0,
            ayG: 0,
            azG: 0,
            gxDps: 0,
            gyDps: 0,
            gzDps: 0,
          });
        } else {
          left.push({
            foot: "left",
            tMs: i * 10,
            seq: 1,
            axG: gL.axG * mult + rng.gauss(0, 0.03 * mult),
            ayG: gL.ayG * mult + rng.gauss(0, 0.03 * mult),
            azG: gL.azG * mult + rng.gauss(0, 0.03 * mult),
            gxDps: rng.gauss(0, 3 * mult),
            gyDps: rng.gauss(0, 3 * mult),
            gzDps: rng.gauss(0, 3 * mult),
          });
        }
      }
      return { left, right: [] };
    },
  },
  {
    name: "09_high_freq_EMI_chatter_30Hz",
    gen: (rng, N) => {
      // Unshielded long wires picking up +/-1.9g & +/-110 dps 33Hz EMI chatter (zero net integral!)
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const s = Math.sin(i * 2.1) * 1.85;
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG + s * 0.4,
          ayG: gL.ayG - s * 0.3,
          azG: gL.azG + s,
          gxDps: Math.cos(i * 2.1) * 115,
          gyDps: -Math.sin(i * 2.1) * 95,
          gzDps: Math.sin(i * 2.1) * 80,
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "10_seated_leg_bouncing_抖腳_3Hz",
    gen: (rng, N) => {
      // Classic seated unconscious heel bouncing: 3Hz rhythmic oscillation, peak ~2.4g, pitch gyro ~95 dps, small angle ~7 deg
      const gL = makeBaseTilt(rng);
      const freq = rng.range(2.6, 3.8);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const t = i * 0.01;
        const phase = 2 * Math.PI * freq * t;
        const dynA = 1.25 * Math.sin(phase); // 1.0 +/- 1.25g -> [0.15g..2.25g], slight harmonic to 2.45g
        const pitchVel = 2 * Math.PI * freq * 4.5 * Math.cos(phase); // +/-4.5 deg amplitude => ~95 dps peak, <9 deg total excursion
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG * (1 + dynA),
          ayG: gL.ayG * (1 + dynA),
          azG: gL.azG * (1 + dynA),
          gxDps: rng.gauss(0, 5),
          gyDps: pitchVel + rng.gauss(0, 5),
          gzDps: rng.gauss(0, 6),
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "11_seated_slow_foot_shift_cross_legs",
    gen: (rng, N) => {
      // Slowly shifting feet / crossing legs under chair: large smooth rotation (110 dps) but soft impact (<2.2g)
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const t = i * 0.01;
        const moveEnv = Math.exp(-0.5 * Math.pow((t - 4.0) / 0.35, 2));
        const pitch = 20 + 25 * moveEnv;
        const g = eulerToGravityBody(pitch, -5);
        const softBump = 1 + 0.95 * Math.exp(-0.5 * Math.pow((t - 4.45) / 0.04, 2)); // max 1.95g
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: g.axG * softBump + rng.gauss(0, 0.02),
          ayG: g.ayG * softBump + rng.gauss(0, 0.02),
          azG: g.azG * softBump + rng.gauss(0, 0.02),
          gxDps: 25 * moveEnv,
          gyDps: 115 * moveEnv,
          gzDps: 85 * moveEnv,
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "12_desk_or_floor_knock_vibration",
    gen: (rng, N) => {
      // Sharp knock on desk/floor while sensor sits on desk: brief 3.4g damped 18Hz ring, tiny angular excursion (<4 deg)
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        let ring = 0;
        let gRing = 0;
        for (const hit of [200, 500, 800]) {
          if (i >= hit && i < hit + 18) {
            const dt = (i - hit) * 0.01;
            const env = Math.exp(-dt * 35);
            ring += 2.4 * env * Math.cos(2 * Math.PI * 22 * dt);
            gRing += 95 * env * Math.sin(2 * Math.PI * 22 * dt);
          }
        }
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG * (1 + ring) + rng.gauss(0, 0.02),
          ayG: gL.ayG * (1 + ring) + rng.gauss(0, 0.02),
          azG: gL.azG * (1 + ring) + rng.gauss(0, 0.02),
          gxDps: gRing * 0.5,
          gyDps: gRing,
          gzDps: -gRing * 0.3,
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "13_unsynced_clocks_and_sync_beacon_jump",
    gen: (rng, N) => {
      // Left starts at t=3,000ms, Right at t=650,000ms, at i=400 Left jumps to 654,000ms on SYNC_BEACON!
      const gL = makeBaseTilt(rng);
      const gR = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      const right: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const tL = i < 400 ? 3000 + i * 10 : 650000 + i * 10;
        const tR = 650000 + i * 10;
        left.push({
          foot: "left",
          tMs: tL,
          seq: 1,
          axG: gL.axG + rng.gauss(0, 0.03),
          ayG: gL.ayG + rng.gauss(0, 0.03),
          azG: gL.azG + rng.gauss(0, 0.03),
          gxDps: rng.gauss(2, 2),
          gyDps: rng.gauss(-1, 2),
          gzDps: rng.gauss(1, 2),
        });
        right.push({
          foot: "right",
          tMs: tR,
          seq: 1,
          axG: gR.axG + rng.gauss(0, 0.03),
          ayG: gR.ayG + rng.gauss(0, 0.03),
          azG: gR.azG + rng.gauss(0, 0.03),
          gxDps: rng.gauss(-2, 2),
          gyDps: rng.gauss(1, 2),
          gzDps: rng.gauss(-1, 2),
        });
      }
      return { left, right };
    },
  },
  {
    name: "14_heavy_packet_loss_30pct_with_2g_ripple",
    gen: (rng, N) => {
      // Matches COM6 observation: 30% dropped 5-sample batches + 8g +/-2g mode + ripple!
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let b = 0; b < N / 5; b++) {
        if (b > 10 && rng.next() < 0.3) continue; // dropped ESP-NOW packet!
        for (let s = 0; s < 5; s++) {
          const i = b * 5 + s;
          left.push({
            foot: "left",
            tMs: i * 10,
            seq: b,
            axG: gL.axG * 8 + rng.gauss(0, 0.35),
            ayG: gL.ayG * 8 + rng.gauss(0, 0.35),
            azG: gL.azG * 8 + rng.gauss(0, 0.35),
            gxDps: rng.gauss(24, 15),
            gyDps: rng.gauss(-16, 15),
            gzDps: rng.gauss(18, 15),
          });
        }
      }
      return { left, right: [] };
    },
  },
  {
    name: "15_foot_node_watchdog_reboot_timestamp_reset",
    gen: (rng, N) => {
      // Foot node brown-out reboots mid-stream: tMs drops from 85,000ms back to 0ms!
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const tMs = i < 500 ? 80000 + i * 10 : (i - 500) * 10;
        left.push({
          foot: "left",
          tMs,
          seq: 1,
          axG: gL.axG + rng.gauss(0, 0.03),
          ayG: gL.ayG + rng.gauss(0, 0.03),
          azG: gL.azG + rng.gauss(0, 0.03),
          gxDps: rng.gauss(3, 2),
          gyDps: rng.gauss(-2, 2),
          gzDps: rng.gauss(2, 2),
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "16_extreme_65deg_dangling_shoe_uncalibrated",
    gen: (rng, N) => {
      const gL = eulerToGravityBody(65, -22);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1, // forces uncalibrated path
          axG: gL.axG + rng.gauss(0, 0.035),
          ayG: gL.ayG + rng.gauss(0, 0.035),
          azG: gL.azG + rng.gauss(0, 0.035),
          gxDps: rng.gauss(4, 2),
          gyDps: rng.gauss(-3, 2),
          gzDps: rng.gauss(5, 2),
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "17_huge_80dps_uncalibrated_gyro_bias",
    gen: (rng, N) => {
      // User moved foot during boot 1s gyro cal -> huge 80 dps residual bias locked in!
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG + rng.gauss(0, 0.025),
          ayG: gL.ayG + rng.gauss(0, 0.025),
          azG: gL.azG + rng.gauss(0, 0.025),
          gxDps: 78 + rng.gauss(0, 2),
          gyDps: -64 + rng.gauss(0, 2),
          gzDps: 82 + rng.gauss(0, 2),
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "18_floating_unconnected_MPU_bus_garbage",
    gen: (rng, N) => {
      // Broken wire -> pure random rail/bus noise every single sample (0..27g chaotic white noise)
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: rng.range(-16, 16),
          ayG: rng.range(-16, 16),
          azG: rng.range(-16, 16),
          gxDps: rng.range(-2000, 2000),
          gyDps: rng.range(-2000, 2000),
          gzDps: rng.range(-2000, 2000),
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "19_vigorous_seated_leg_bouncing_抖腳_3_3g",
    gen: (rng, N) => {
      // Vigorous seated heel bouncing hitting 3.2-3.4g peak & 135 dps pitch gyro, small turnaround angle
      const gL = makeBaseTilt(rng);
      const freq = rng.range(2.8, 4.1);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const t = i * 0.01;
        const phase = 2 * Math.PI * freq * t;
        const dynA = 2.25 * Math.max(-0.4, Math.sin(phase)); // peaks at ~3.25g!
        const pitchVel = 2 * Math.PI * freq * 5.8 * Math.cos(phase); // ~135 dps peak, harmonic turnaround!
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG * (1 + dynA) + rng.gauss(0, 0.03),
          ayG: gL.ayG * (1 + dynA) + rng.gauss(0, 0.03),
          azG: gL.azG * (1 + dynA) + rng.gauss(0, 0.03),
          gxDps: rng.gauss(0, 6),
          gyDps: pitchVel + rng.gauss(0, 6),
          gzDps: rng.gauss(0, 6),
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "20_espnow_20Hz_batch_boundary_RF_droop_spikes",
    gen: (rng, N) => {
      // Every 5th sample (i % 5 === 0, right on 20Hz esp_now_send), 3.3V LDO droops causing +2.3g & 145 dps glitch
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const isTxTick = i % 5 === 0;
        const droopG = isTxTick ? rng.range(1.6, 2.5) : rng.gauss(0, 0.03);
        const droopW = isTxTick ? rng.range(95, 165) : rng.gauss(0, 2.0);
        left.push({
          foot: "left",
          tMs: i * 10,
          seq: 1,
          axG: gL.axG + droopG * 0.35,
          ayG: gL.ayG - droopG * 0.25,
          azG: gL.azG + droopG,
          gxDps: droopW * 0.6,
          gyDps: -droopW,
          gzDps: droopW * 0.5,
        });
      }
      return { left, right: [] };
    },
  },
  {
    name: "21_I2C_400kHz_DuPont_pullup_0x7FFF_0xFFFF_glitches",
    gen: (rng, N) => {
      // Long DuPont wires alternating between normal 1g, 0xFFFF (-1 LSB ~ 0g) NACKs, and 0x7FFF (+16g/+1998dps) bursts
      const gL = makeBaseTilt(rng);
      const left: ImuSample[] = [];
      let mode = 0;
      let count = 0;
      for (let i = 0; i < N; i++) {
        if (i > 15 && i % 55 === 0) {
          mode = rng.next() > 0.5 ? 1 : 2;
          count = Math.floor(rng.range(1, 4.9));
        }
        if (count > 0) {
          count--;
          if (mode === 1) {
            // 0xFFFF (-1 LSB) across all registers
            left.push({
              foot: "left",
              tMs: i * 10,
              seq: 1,
              axG: -1 / 2048,
              ayG: -1 / 2048,
              azG: -1 / 2048,
              gxDps: -1 / 16.4,
              gyDps: -1 / 16.4,
              gzDps: -1 / 16.4,
            });
          } else {
            // 0x7FFF (+32767 LSB) rail saturation burst
            left.push({
              foot: "left",
              tMs: i * 10,
              seq: 1,
              axG: 15.999,
              ayG: 15.999,
              azG: 15.999,
              gxDps: 1998,
              gyDps: 1998,
              gzDps: 1998,
            });
          }
        } else {
          left.push({
            foot: "left",
            tMs: i * 10,
            seq: 1,
            axG: gL.axG + rng.gauss(0, 0.025),
            ayG: gL.ayG + rng.gauss(0, 0.025),
            azG: gL.azG + rng.gauss(0, 0.025),
            gxDps: rng.gauss(3, 1.8),
            gyDps: rng.gauss(-2, 1.8),
            gzDps: rng.gauss(2, 1.8),
          });
        }
      }
      return { left, right: [] };
    },
  },
  {
    name: "22_cold_usb_connect_8g_tilt_ripple_and_75dps_bias",
    gen: (rng, N) => {
      // Worst-case real user experience: plug in USB while sitting in chair (45 deg shoe tilt),
      // un-flashed +/-2g (8g) + 20Hz RF ripple + 75 dps gyro bias + occasional I2C spike, counted from Sample #0!
      const gL = eulerToGravityBody(rng.range(25, 55), rng.range(-20, 20));
      const gR = eulerToGravityBody(rng.range(25, 55), rng.range(-20, 20));
      const left: ImuSample[] = [];
      const right: ImuSample[] = [];
      for (let i = 0; i < N; i++) {
        const rf = i % 5 === 0 ? rng.range(-1.1, 1.2) : rng.gauss(0, 0.15);
        const spike = i === 180 || i === 181 || i === 620;
        left.push({
          foot: "left",
          tMs: 12000 + i * 10,
          seq: 1,
          axG: spike ? 15.9 : gL.axG * 8 + rf * 0.4,
          ayG: spike ? -15.9 : gL.ayG * 8 - rf * 0.3,
          azG: spike ? 15.9 : gL.azG * 8 + rf,
          gxDps: spike ? 1600 : 72 + rf * 35 + rng.gauss(0, 8),
          gyDps: spike ? -1500 : -58 + rf * 25 + rng.gauss(0, 8),
          gzDps: spike ? 1400 : 66 - rf * 30 + rng.gauss(0, 8),
        });
        right.push({
          foot: "right",
          tMs: 540000 + i * 10, // unsynced right foot clock too!
          seq: 1,
          axG: gR.axG * 8 + rf * 0.35,
          ayG: gR.ayG * 8 + rf * 0.25,
          azG: gR.azG * 8 - rf * 0.8,
          gxDps: -64 + rf * 30 + rng.gauss(0, 8),
          gyDps: 51 - rf * 20 + rng.gauss(0, 8),
          gzDps: -70 + rf * 25 + rng.gauss(0, 8),
        });
      }
      return { left, right };
    },
  },
];

function runTrueFootworkRecallSuite(trialsPerClass = 180) {
  let totalExpectedReps = 0;
  let totalDetectedReps = 0;
  let correctClassReps = 0;

  for (let clsIdx = 0; clsIdx < FOOTWORK_CLASSES.length; clsIdx++) {
    const cls: FootworkClass = FOOTWORK_CLASSES[clsIdx];
    for (let t = 0; t < trialsPerClass; t++) {
      const rng = new Rng(90000 + clsIdx * 1000 + t);
      const tiltPitch = rng.range(15, 40);
      const tiltRoll = rng.range(-10, 10);
      const intensityScale = rng.range(0.82, 1.32); // softer beginner to explosive pro
      const packetLossRate = rng.range(0, 0.12);

      const { leftRaw, rightRaw } = generateScenarioRawSamples(
        "single_rep_collector",
        t % 2 === 0 ? "right" : "left",
        cls,
        tiltPitch,
        tiltRoll
      );

      // Apply athlete intensity variation, sensor noise, and random ESP-NOW packet drops
      const aligner = new DualFootStreamAligner();
      const leftAhrs = new MadgwickAHRS(0.12);
      const rightAhrs = new MadgwickAHRS(0.12);
      const analyzer = new FootworkAnalyzer(t % 2 === 0 ? "right" : "left");

      const calL = leftRaw.slice(0, 50);
      const calR = rightRaw.slice(0, 50);
      const cal = calibrateNeutralStance(calL, calR, createDefaultCalibration());

      const detected: (FootworkClass | null)[] = [];
      for (let b = 0; b < Math.floor(leftRaw.length / 5); b++) {
        const dropL = b > 12 && rng.next() < packetLossRate;
        const dropR = b > 12 && rng.next() < packetLossRate;

        for (let s = 0; s < 5; s++) {
          const idx = b * 5 + s;
          if (!dropL) {
            const raw = leftRaw[idx];
            const mod: ImuSample = {
              ...raw,
              axG: raw.axG * intensityScale + rng.gauss(0, 0.03),
              ayG: raw.ayG * intensityScale + rng.gauss(0, 0.03),
              azG: raw.azG * intensityScale + rng.gauss(0, 0.03),
              gxDps: raw.gxDps * intensityScale + rng.gauss(0, 2.5),
              gyDps: raw.gyDps * intensityScale + rng.gauss(0, 2.5),
              gzDps: raw.gzDps * intensityScale + rng.gauss(0, 2.5),
            };
            const c = aligner.getConditioner("left").process(mod);
            const cs = processFootSample(c, cal, leftAhrs, 0.01);
            const ev = analyzer.pushSample(cs);
            if (ev) detected.push(ev.footworkClass);
          }
          if (!dropR) {
            const raw = rightRaw[idx];
            const mod: ImuSample = {
              ...raw,
              axG: raw.axG * intensityScale + rng.gauss(0, 0.03),
              ayG: raw.ayG * intensityScale + rng.gauss(0, 0.03),
              azG: raw.azG * intensityScale + rng.gauss(0, 0.03),
              gxDps: raw.gxDps * intensityScale + rng.gauss(0, 2.5),
              gyDps: raw.gyDps * intensityScale + rng.gauss(0, 2.5),
              gzDps: raw.gzDps * intensityScale + rng.gauss(0, 2.5),
            };
            const c = aligner.getConditioner("right").process(mod);
            const cs = processFootSample(c, cal, rightAhrs, 0.01);
            const ev = analyzer.pushSample(cs);
            if (ev) detected.push(ev.footworkClass);
          }
        }
      }
      const fl = analyzer.flush();
      if (fl) detected.push(fl.footworkClass);

      // single_rep_collector generates 6 reps
      totalExpectedReps += 6;
      totalDetectedReps += Math.min(6, detected.length);
      correctClassReps += detected.filter((d) => d === cls).length;
    }
  }

  return {
    totalExpectedReps,
    totalDetectedReps,
    recallPct: (totalDetectedReps / totalExpectedReps) * 100,
    classAccuracyPct: (correctClassReps / Math.max(1, totalDetectedReps)) * 100,
  };
}

function main() {
  const TRIALS_PER_SCENARIO = 150;
  const SAMPLES_PER_TRIAL = 1000; // 10s @ 100Hz

  console.log("=== ShuttleStep AI Massive Monte-Carlo Adversarial Benchmark ===");
  console.log(
    `Running ${ADVERSARIAL_SCENARIOS.length} stationary/fault scenarios x ${TRIALS_PER_SCENARIO} trials = ${
      ADVERSARIAL_SCENARIOS.length * TRIALS_PER_SCENARIO
    } stationary trials...`
  );

  let grandTotalFalseSteps = 0;
  let failingTrials = 0;

  for (const sc of ADVERSARIAL_SCENARIOS) {
    let scFalseSteps = 0;
    let scFailTrials = 0;
    let maxDrift = 0;
    let maxJitter = 0;

    for (let t = 0; t < TRIALS_PER_SCENARIO; t++) {
      const rng = new Rng(1000 + t * 37 + sc.name.charCodeAt(0) * 101 + sc.name.charCodeAt(1) * 17);
      const { left, right } = sc.gen(rng, SAMPLES_PER_TRIAL);
      const res = runStationaryPipeline(left, right);
      scFalseSteps += res.falseSteps;
      if (res.falseSteps > 0) scFailTrials++;
      if (res.maxAngleDriftDeg > maxDrift) maxDrift = res.maxAngleDriftDeg;
      if (res.rmsAccJitterG > maxJitter) maxJitter = res.rmsAccJitterG;
    }

    grandTotalFalseSteps += scFalseSteps;
    failingTrials += scFailTrials;

    const status = scFalseSteps === 0 ? "PASS" : "FAIL";
    console.log(
      `[${status}] ${sc.name.padEnd(45)} | falseSteps=${String(scFalseSteps).padStart(5)} | failTrials=${String(
        scFailTrials
      ).padStart(3)}/${TRIALS_PER_SCENARIO} | maxDrift=${maxDrift.toFixed(1).padStart(6)}° | rmsJitter=${maxJitter.toFixed(3)}g`
    );
  }

  const recall = runTrueFootworkRecallSuite(180); // 5 * 180 = 900 trials (5,400 reps!)
  console.log("\n=== True Badminton Footwork Recall & Classification (900 Trials / 5,400 Reps) ===");
  console.log(
    `Detected: ${recall.totalDetectedReps}/${recall.totalExpectedReps} reps | Recall: ${recall.recallPct.toFixed(
      2
    )}% | Class Accuracy: ${recall.classAccuracyPct.toFixed(2)}%`
  );
  console.log(
    `\nSUMMARY: Stationary False Steps = ${grandTotalFalseSteps} across ${
      ADVERSARIAL_SCENARIOS.length * TRIALS_PER_SCENARIO
    } trials (${failingTrials} failing trials)`
  );

  if (grandTotalFalseSteps > 0 || recall.recallPct < 93) {
    process.exitCode = 1;
  }
}

main();
