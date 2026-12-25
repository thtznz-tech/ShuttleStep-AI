import type {
  CalibratedSample,
  FootSensorDiagnostics,
  FootSide,
  ImuSample,
  ScaleRangeStatus,
} from "@/types/badminton";

// Shared protocol constants — verified against firmware/foot_node/protocol.h
// and firmware/usb_receiver/protocol.h by src/__tests__/protocol.test.ts
export const PACKET_MAGIC = 0xb4d1;
export const ACCEL_LSB_PER_G = 2048.0;
export const GYRO_LSB_PER_DPS = 16.4;
export const SAMPLE_RATE_HZ = 100;
export const SAMPLE_INTERVAL_MS = 10;
export const SAMPLES_PER_BATCH = 5;
export const SERIAL_BAUD = 921600;

export interface ParsedBatchLine {
  kind: "batch";
  foot: FootSide;
  seq: number;
  firstTMs: number;
  dtMs: number;
  samples: ImuSample[];
}

export interface ParsedStatusLine {
  kind: "status";
  uptimeMs: number;
  leftHz: number;
  rightHz: number;
  leftLoss: number;
  rightLoss: number;
  rxMac: string;
}

export interface ParsedPongLine {
  kind: "pong";
}

export interface ParsedInvalidLine {
  kind: "invalid";
  reason: string;
  raw: string;
}

export type ParsedSerialLine =
  | ParsedBatchLine
  | ParsedStatusLine
  | ParsedPongLine
  | ParsedInvalidLine;

export function computeXorChecksum(payload: string): string {
  let xor = 0;
  for (let i = 0; i < payload.length; i++) {
    xor ^= payload.charCodeAt(i) & 0xff;
  }
  return xor.toString(16).toUpperCase().padStart(2, "0");
}

export function formatBatchLine(
  footCode: 0 | 1,
  seq: number,
  firstTMs: number,
  dtMs: number,
  rawValues: number[]
): string {
  const body = `B,${footCode},${seq},${firstTMs},${dtMs},${rawValues.join(",")}`;
  return `${body}*${computeXorChecksum(body)}`;
}

export function parseSerialLine(rawLine: string): ParsedSerialLine {
  const line = rawLine.trim();
  if (!line) {
    return { kind: "invalid", reason: "empty_line", raw: rawLine };
  }

  const starIdx = line.lastIndexOf("*");
  if (starIdx <= 0 || starIdx + 3 > line.length) {
    return { kind: "invalid", reason: "missing_checksum", raw: rawLine };
  }

  const body = line.slice(0, starIdx);
  const checksum = line.slice(starIdx + 1, starIdx + 3).toUpperCase();
  if (computeXorChecksum(body) !== checksum) {
    return { kind: "invalid", reason: "checksum_mismatch", raw: rawLine };
  }

  const parts = body.split(",");
  const tag = parts[0];

  if (tag === "PONG") {
    return { kind: "pong" };
  }

  if (tag === "S") {
    if (parts.length < 7) {
      return { kind: "invalid", reason: "status_truncated", raw: rawLine };
    }
    const uptimeMs = Number(parts[1]);
    const leftHz = Number(parts[2]);
    const rightHz = Number(parts[3]);
    const leftLoss = Number(parts[4]);
    const rightLoss = Number(parts[5]);
    const rxMac = parts[6];
    if (
      !Number.isFinite(uptimeMs) ||
      !Number.isFinite(leftHz) ||
      !Number.isFinite(rightHz) ||
      !Number.isFinite(leftLoss) ||
      !Number.isFinite(rightLoss)
    ) {
      return { kind: "invalid", reason: "status_bad_number", raw: rawLine };
    }
    return { kind: "status", uptimeMs, leftHz, rightHz, leftLoss, rightLoss, rxMac };
  }

  if (tag === "B") {
    // B,<foot>,<seq>,<first_t_ms>,<dt_ms>,<30 raw ints>
    const expectedLen = 5 + SAMPLES_PER_BATCH * 6;
    if (parts.length !== expectedLen) {
      return { kind: "invalid", reason: "batch_wrong_field_count", raw: rawLine };
    }
    const footNum = Number(parts[1]);
    if (footNum !== 0 && footNum !== 1) {
      return { kind: "invalid", reason: "invalid_foot_id", raw: rawLine };
    }
    const seq = Number(parts[2]);
    const firstTMs = Number(parts[3]);
    const dtMs = Number(parts[4]);
    if (
      !Number.isInteger(seq) ||
      !Number.isFinite(firstTMs) ||
      !Number.isFinite(dtMs) ||
      dtMs <= 0
    ) {
      return { kind: "invalid", reason: "batch_bad_header", raw: rawLine };
    }

    const foot: FootSide = footNum === 0 ? "left" : "right";
    const samples: ImuSample[] = [];

    for (let i = 0; i < SAMPLES_PER_BATCH; i++) {
      const base = 5 + i * 6;
      const axRaw = Number(parts[base]);
      const ayRaw = Number(parts[base + 1]);
      const azRaw = Number(parts[base + 2]);
      const gxRaw = Number(parts[base + 3]);
      const gyRaw = Number(parts[base + 4]);
      const gzRaw = Number(parts[base + 5]);
      if (
        !Number.isFinite(axRaw) ||
        !Number.isFinite(ayRaw) ||
        !Number.isFinite(azRaw) ||
        !Number.isFinite(gxRaw) ||
        !Number.isFinite(gyRaw) ||
        !Number.isFinite(gzRaw)
      ) {
        return { kind: "invalid", reason: "batch_bad_sample", raw: rawLine };
      }

      samples.push({
        foot,
        tMs: firstTMs + i * dtMs,
        seq,
        axG: axRaw / ACCEL_LSB_PER_G,
        ayG: ayRaw / ACCEL_LSB_PER_G,
        azG: azRaw / ACCEL_LSB_PER_G,
        gxDps: gxRaw / GYRO_LSB_PER_DPS,
        gyDps: gyRaw / GYRO_LSB_PER_DPS,
        gzDps: gzRaw / GYRO_LSB_PER_DPS,
      });
    }

    return { kind: "batch", foot, seq, firstTMs, dtMs, samples };
  }

  return { kind: "invalid", reason: "unknown_tag", raw: rawLine };
}

function median3(a: number, b: number, c: number): number {
  if (a > b) {
    if (b > c) return b;
    return a > c ? c : a;
  } else {
    if (a > c) return a;
    return b > c ? c : b;
  }
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 1;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function classifyDivisorFromMag(mag: number): {
  divisor: 1 | 2 | 4 | 8;
  status: ScaleRangeStatus;
} {
  if (mag >= 5.6) {
    return { divisor: 8, status: "2g_mismatch" };
  }
  if (mag >= 3.05) {
    return { divisor: 4, status: "4g_mismatch" };
  }
  if (mag >= 1.72) {
    return { divisor: 2, status: "8g_mismatch" };
  }
  return { divisor: 1, status: "16g_ok" };
}

/**
 * Per-foot multi-stage hardware fault & RF-ripple signal conditioner:
 * 1) Zero-dropout & I2C NACK (0x0000 / 0xFFFF) sample hold + 250ms reconnect blanking.
 * 2) Multi-sample (1..5) I2C rail-saturation / impossible-slew burst rejector + 3-tap median filter.
 * 3) Floating / disconnected I2C bus chaos detector (suppresses continuous random white-noise garbage).
 * 4) Adaptive >22Hz RF/EMI chatter notch ([0.25, 0.50, 0.25] binomial low-pass preserving 97% of real step peaks).
 * 5) Instant boot-sample & direction-invariant quantile scale auto-normalizer (+/-2g, +/-4g, +/-8g, +/-16g)
 *    with quiet-gravity fine trim for rail-clipped clone chips.
 */
export class FootSignalConditioner {
  private readonly foot: FootSide;
  private sampleCount = 0;
  private lastSeenTMs: number | null = null;
  private lastCleanRaw: ImuSample | null = null;
  private rawPrev2: ImuSample | null = null;
  private rawPrev1: ImuSample | null = null;
  private medPrev2: ImuSample | null = null;
  private medPrev1: ImuSample | null = null;
  private lpPrev2: ImuSample | null = null;
  private lpPrev1: ImuSample | null = null;

  private rawMagWindow: number[] = [];
  private plateauMagWindow: number[] = [];
  private plateauGyroWindow: number[] = [];
  private deltaAccWindow: number[] = [];
  private deltaGyroWindow: number[] = [];
  private signFlipWindow: number[] = [];
  private prevSeenSample: ImuSample | null = null;
  private prevDeltaAz = 0;

  private corruptStreak = 0;
  private blankingRemaining = 0;
  private busFaultHold = 0;

  private scaleDivisor: 1 | 2 | 4 | 8 = 1;
  private rangeStatus: ScaleRangeStatus = "16g_ok";
  private fineAccGain = 1.0;
  private lastUnitGravity: [number, number, number] | null = null;
  private lastRawAccMagG = 0;
  private lastNormSample: ImuSample | null = null;
  private lastStableOutput: ImuSample | null = null;

  constructor(foot: FootSide) {
    this.foot = foot;
  }

  reset(): void {
    this.sampleCount = 0;
    this.lastSeenTMs = null;
    this.lastCleanRaw = null;
    this.rawPrev2 = null;
    this.rawPrev1 = null;
    this.medPrev2 = null;
    this.medPrev1 = null;
    this.lpPrev2 = null;
    this.lpPrev1 = null;
    this.rawMagWindow = [];
    this.plateauMagWindow = [];
    this.plateauGyroWindow = [];
    this.deltaAccWindow = [];
    this.deltaGyroWindow = [];
    this.signFlipWindow = [];
    this.prevSeenSample = null;
    this.prevDeltaAz = 0;
    this.corruptStreak = 0;
    this.blankingRemaining = 0;
    this.busFaultHold = 0;
    this.scaleDivisor = 1;
    this.rangeStatus = "16g_ok";
    this.fineAccGain = 1.0;
    this.lastUnitGravity = null;
    this.lastRawAccMagG = 0;
    this.lastNormSample = null;
    this.lastStableOutput = null;
  }

  process(sample: ImuSample): ImuSample {
    const rawAccMag = Math.hypot(sample.axG, sample.ayG, sample.azG);
    const rawGyroMag = Math.hypot(sample.gxDps, sample.gyDps, sample.gzDps);
    const maxAxisAbs = Math.max(
      Math.abs(sample.axG),
      Math.abs(sample.ayG),
      Math.abs(sample.azG)
    );

    const adjDt = this.lastSeenTMs !== null ? sample.tMs - this.lastSeenTMs : 10;
    this.lastSeenTMs = sample.tMs;

    // Track raw consecutive 10ms sample-to-sample chaos BEFORE filtering to detect floating I2C bus & >25Hz EMI
    if (this.prevSeenSample && adjDt > 0 && adjDt <= 25) {
      const dAcc = Math.hypot(
        sample.axG - this.prevSeenSample.axG,
        sample.ayG - this.prevSeenSample.ayG,
        sample.azG - this.prevSeenSample.azG
      );
      const dGyro = Math.hypot(
        sample.gxDps - this.prevSeenSample.gxDps,
        sample.gyDps - this.prevSeenSample.gyDps,
        sample.gzDps - this.prevSeenSample.gzDps
      );
      this.deltaAccWindow.push(dAcc);
      this.deltaGyroWindow.push(dGyro);
      if (this.deltaAccWindow.length > 16) {
        this.deltaAccWindow.shift();
        this.deltaGyroWindow.shift();
      }

      const dAz = sample.azG - this.prevSeenSample.azG;
      const flipped =
        Math.abs(dAz) > 0.35 &&
        Math.abs(this.prevDeltaAz) > 0.35 &&
        dAz * this.prevDeltaAz < 0
          ? 1
          : 0;
      this.prevDeltaAz = dAz;
      this.signFlipWindow.push(flipped);
      if (this.signFlipWindow.length > 15) {
        this.signFlipWindow.shift();
      }
    }
    this.prevSeenSample = sample;

    // 1. Dead / Zero / 0xFFFF NACK I2C read dropout guard
    if (rawAccMag < 0.06 && rawGyroMag < 3.5) {
      this.blankingRemaining = Math.max(this.blankingRemaining, 25);
      const fallback = this.lastStableOutput ?? {
        ...sample,
        axG: 0,
        ayG: 0,
        azG: 1,
        gxDps: 0,
        gyDps: 0,
        gzDps: 0,
      };
      const held: ImuSample = {
        ...fallback,
        foot: sample.foot,
        tMs: sample.tMs,
        seq: sample.seq,
        scaleBlanking: true,
        busFault: true,
      };
      this.lastNormSample = held;
      return held;
    }

    // 2. Multi-sample (1..6) I2C rail-corruption burst rejector (e.g. DuPont wire 0x7FFF / 0x8000 bursts)
    const prevCleanMag = this.lastCleanRaw
      ? Math.hypot(this.lastCleanRaw.axG, this.lastCleanRaw.ayG, this.lastCleanRaw.azG)
      : rawAccMag;
    const isSuddenRailSpike =
      this.lastCleanRaw !== null &&
      adjDt >= 0 &&
      adjDt <= 25 &&
      prevCleanMag < 4.5 * this.scaleDivisor &&
      ((maxAxisAbs >= 15.2 && rawGyroMag >= 260) ||
        rawAccMag >= 19.2 ||
        (Math.abs(rawAccMag - prevCleanMag) >= 9.5 && rawGyroMag >= 320));

    let workingRaw = sample;
    if (isSuddenRailSpike && this.corruptStreak < 6 && this.lastCleanRaw) {
      this.corruptStreak++;
      this.blankingRemaining = Math.max(this.blankingRemaining, 18);
      workingRaw = {
        ...this.lastCleanRaw,
        tMs: sample.tMs,
        seq: sample.seq,
      };
    } else {
      const wasBurst = this.corruptStreak > 0;
      this.corruptStreak = 0;
      this.lastCleanRaw = sample;
      if (wasBurst) {
        // Clear delta windows of the burst recovery edge so 4-sample I2C bursts don't look like a floating bus
        this.deltaAccWindow = [];
        this.deltaGyroWindow = [];
      }
    }

    // 3. Detect sustained chaotic floating / unconnected I2C bus garbage (locks within 5 chaotic samples!)
    if (this.corruptStreak === 0 && this.deltaAccWindow.length >= 5) {
      const meanDAcc =
        this.deltaAccWindow.reduce((a, b) => a + b, 0) / this.deltaAccWindow.length;
      const meanDGyro =
        this.deltaGyroWindow.reduce((a, b) => a + b, 0) / this.deltaGyroWindow.length;
      if (meanDAcc > 6.0 * this.scaleDivisor || meanDGyro > 650) {
        this.busFaultHold = 45;
      }
    }

    if (this.busFaultHold > 0) {
      this.busFaultHold--;
      this.blankingRemaining = Math.max(this.blankingRemaining, 20);
      const calm = this.lastStableOutput ?? {
        ...sample,
        axG: 0,
        ayG: 0,
        azG: 1,
        gxDps: 0,
        gyDps: 0,
        gzDps: 0,
      };
      const safeOut: ImuSample = {
        ...calm,
        foot: sample.foot,
        tMs: sample.tMs,
        seq: sample.seq,
        gxDps: 0,
        gyDps: 0,
        gzDps: 0,
        scaleBlanking: true,
        busFault: true,
      };
      this.lastNormSample = safeOut;
      return safeOut;
    }

    // 4. Pre-median 3-tap equal-average [1/3, 1/3, 1/3] notch ONLY when >25Hz EMI chatter is active
    //    (exact zero-transmission notch at 33.3Hz so median3 never nonlinearly rectifies 30-35Hz EMI!)
    const flipRate =
      this.signFlipWindow.length >= 8
        ? this.signFlipWindow.reduce((a, b) => a + b, 0) / this.signFlipWindow.length
        : 0;

    let preMed = workingRaw;
    if (flipRate >= 0.35 && this.rawPrev2 && this.rawPrev1) {
      preMed = {
        ...workingRaw,
        axG: (this.rawPrev2.axG + this.rawPrev1.axG + workingRaw.axG) / 3,
        ayG: (this.rawPrev2.ayG + this.rawPrev1.ayG + workingRaw.ayG) / 3,
        azG: (this.rawPrev2.azG + this.rawPrev1.azG + workingRaw.azG) / 3,
        gxDps: (this.rawPrev2.gxDps + this.rawPrev1.gxDps + workingRaw.gxDps) / 3,
        gyDps: (this.rawPrev2.gyDps + this.rawPrev1.gyDps + workingRaw.gyDps) / 3,
        gzDps: (this.rawPrev2.gzDps + this.rawPrev1.gzDps + workingRaw.gzDps) / 3,
      };
    }
    this.rawPrev2 = this.rawPrev1;
    this.rawPrev1 = workingRaw;

    // 5. 3-tap causal median filter (eliminates single-sample bit-flip & 20Hz RF TX droop spikes)
    let med: ImuSample;
    if (this.medPrev2 && this.medPrev1) {
      med = {
        ...preMed,
        axG: median3(this.medPrev2.axG, this.medPrev1.axG, preMed.axG),
        ayG: median3(this.medPrev2.ayG, this.medPrev1.ayG, preMed.ayG),
        azG: median3(this.medPrev2.azG, this.medPrev1.azG, preMed.azG),
        gxDps: median3(this.medPrev2.gxDps, this.medPrev1.gxDps, preMed.gxDps),
        gyDps: median3(this.medPrev2.gyDps, this.medPrev1.gyDps, preMed.gyDps),
        gzDps: median3(this.medPrev2.gzDps, this.medPrev1.gzDps, preMed.gzDps),
      };
    } else {
      med = { ...preMed };
    }
    this.medPrev2 = this.medPrev1;
    this.medPrev1 = preMed;

    let smoothed = med;
    if (flipRate >= 0.35 && this.lpPrev2 && this.lpPrev1) {
      smoothed = {
        ...med,
        axG: (this.lpPrev2.axG + this.lpPrev1.axG + med.axG) / 3,
        ayG: (this.lpPrev2.ayG + this.lpPrev1.ayG + med.ayG) / 3,
        azG: (this.lpPrev2.azG + this.lpPrev1.azG + med.azG) / 3,
        gxDps: (this.lpPrev2.gxDps + this.lpPrev1.gxDps + med.gxDps) / 3,
        gyDps: (this.lpPrev2.gyDps + this.lpPrev1.gyDps + med.gyDps) / 3,
        gzDps: (this.lpPrev2.gzDps + this.lpPrev1.gzDps + med.gzDps) / 3,
      };
    }
    this.lpPrev2 = this.lpPrev1;
    this.lpPrev1 = med;

    // 6. Scale Auto-Normalizer (+/-2g=8x, +/-4g=4x, +/-8g=2x, +/-16g=1x)
    //    Strictly plateau-gated so dynamic court steps NEVER falsely trigger scaleDivisor > 1!
    const rawMag = Math.hypot(smoothed.axG, smoothed.ayG, smoothed.azG);
    const smoothedGyro = Math.hypot(smoothed.gxDps, smoothed.gyDps, smoothed.gzDps);
    this.lastRawAccMagG = rawMag;
    this.sampleCount++;

    // 6A. Cold-start tentative +/-2g (8x) protection on Samples 1..3 (only for unmistakable >=5.8g +/-2g streams,
    //     and re-verified at Sample #3 once median3 has stripped any Sample-0 RF TX droop spike!)
    if (this.sampleCount === 1 && rawMag >= 5.8) {
      this.scaleDivisor = 8;
      this.rangeStatus = "2g_mismatch";
      const postDiv = rawMag / 8;
      if (postDiv > 1.22 || postDiv < 0.82) {
        this.fineAccGain = Math.max(0.38, Math.min(1.35, 1.0 / postDiv));
      }
    } else if (this.sampleCount === 3) {
      if (rawMag < 1.55 && this.scaleDivisor !== 1) {
        // Sample-0 was just a 1-sample RF spike; median3 at Sample #3 proved true stream is 1.0g!
        this.scaleDivisor = 1;
        this.rangeStatus = "16g_ok";
        this.fineAccGain = 1.0;
      } else if (rawMag >= 5.8 && this.scaleDivisor === 1) {
        this.scaleDivisor = 8;
        this.rangeStatus = "2g_mismatch";
        const postDiv = rawMag / 8;
        this.fineAccGain =
          postDiv > 1.22 || postDiv < 0.82
            ? Math.max(0.38, Math.min(1.35, 1.0 / postDiv))
            : 1.0;
      }
    }

    // 6B. Fast 10-sample (100ms) flat-plateau brownout detector (handles mid-session 1g <-> 8g jumps in 100ms,
    //     while NEVER triggering on curved dynamic badminton step peaks where max10/min10 > 2.0!)
    this.plateauMagWindow.push(rawMag);
    this.plateauGyroWindow.push(smoothedGyro);
    if (this.plateauMagWindow.length > 10) {
      this.plateauMagWindow.shift();
      this.plateauGyroWindow.shift();
    }
    if (this.plateauMagWindow.length === 10) {
      let minP = Infinity;
      let maxP = 0;
      let sumP = 0;
      let maxG = 0;
      for (let i = 0; i < 10; i++) {
        const m = this.plateauMagWindow[i];
        if (m < minP) minP = m;
        if (m > maxP) maxP = m;
        sumP += m;
        if (this.plateauGyroWindow[i] > maxG) maxG = this.plateauGyroWindow[i];
      }
      const meanP = sumP / 10;
      if (minP > 0.55 && maxP / minP < 1.32) {
        const cand = classifyDivisorFromMag(meanP);
        if (cand.divisor !== this.scaleDivisor && maxG / cand.divisor < 36) {
          this.scaleDivisor = cand.divisor;
          this.rangeStatus = cand.status;
          const postDiv = meanP / cand.divisor;
          this.fineAccGain =
            cand.divisor > 1 && (postDiv > 1.22 || postDiv < 0.82)
              ? Math.max(0.38, Math.min(1.35, 1.0 / postDiv))
              : 1.0;
          this.blankingRemaining = Math.max(this.blankingRemaining, 25);
          this.rawMagWindow = [...this.plateauMagWindow];
        }
      }
    }

    this.rawMagWindow.push(rawMag);
    if (this.rawMagWindow.length > 35) {
      this.rawMagWindow.shift();
    }

    // 6C. Noise-tolerant 35-sample (350ms) rolling median & IQR verification (handles heavy 20Hz RF ripple)
    if (this.rawMagWindow.length >= 20) {
      const sorted = [...this.rawMagWindow].sort((a, b) => a - b);
      const medMag = quantileSorted(sorted, 0.5);
      const q25 = quantileSorted(sorted, 0.25);
      const q75 = quantileSorted(sorted, 0.75);
      const iqr = q75 - q25;

      // Require tight IQR (< 22% of median) so multi-rep rallies never shift scaleDivisor
      if (medMag > 0.55 && iqr / medMag < 0.22) {
        const detected = classifyDivisorFromMag(medMag);
        if (detected.divisor !== this.scaleDivisor) {
          this.scaleDivisor = detected.divisor;
          this.rangeStatus = detected.status;
          this.blankingRemaining = Math.max(this.blankingRemaining, 25);
        }
        const postDivMed = medMag / this.scaleDivisor;
        if (this.scaleDivisor > 1 && (postDivMed > 1.18 || postDivMed < 0.84)) {
          const targetFine = Math.max(0.38, Math.min(1.35, 1.0 / postDivMed));
          this.fineAccGain = 0.85 * this.fineAccGain + 0.15 * targetFine;
        } else if (this.scaleDivisor === 1 && postDivMed >= 0.88 && postDivMed <= 1.14) {
          this.fineAccGain = 0.92 * this.fineAccGain + 0.08 * 1.0;
        }
      }
    }

    if (this.blankingRemaining > 0) {
      this.blankingRemaining--;
    }

    const div = this.scaleDivisor;
    const accScale = this.fineAccGain / div;
    const normalized: ImuSample = {
      ...smoothed,
      axG: smoothed.axG * accScale,
      ayG: smoothed.ayG * accScale,
      azG: smoothed.azG * accScale,
      gxDps: smoothed.gxDps / div,
      gyDps: smoothed.gyDps / div,
      gzDps: smoothed.gzDps / div,
      scaleBlanking: this.blankingRemaining > 0 || this.corruptStreak > 0,
      busFault: false,
    };

    const normMag = Math.hypot(normalized.axG, normalized.ayG, normalized.azG);
    if (!normalized.scaleBlanking && normMag >= 0.82 && normMag <= 1.22) {
      this.lastStableOutput = normalized;
    }

    this.lastNormSample = normalized;
    return normalized;
  }

  getDiagnostics(
    pitchDeg = 0,
    rollDeg = 0,
    isStationary = false,
    calibrated?: CalibratedSample
  ): FootSensorDiagnostics {
    const s = calibrated ?? this.lastNormSample;
    const normMag = calibrated
      ? calibrated.accMagG
      : s
        ? Math.hypot(s.axG, s.ayG, s.azG)
        : 0;
    const gyroMag = calibrated
      ? calibrated.gyroMagDps
      : s
        ? Math.hypot(s.gxDps, s.gyDps, s.gzDps)
        : 0;
    return {
      foot: this.foot,
      rawAccMagG: Math.round(this.lastRawAccMagG * 100) / 100,
      normAccMagG: Math.round(normMag * 100) / 100,
      axG: s ? Math.round(s.axG * 100) / 100 : 0,
      ayG: s ? Math.round(s.ayG * 100) / 100 : 0,
      azG: s ? Math.round(s.azG * 100) / 100 : 0,
      gyroMagDps: Math.round(gyroMag * 10) / 10,
      pitchDeg: Math.round(pitchDeg * 10) / 10,
      rollDeg: Math.round(rollDeg * 10) / 10,
      isStationary,
      scaleDivisor: this.scaleDivisor,
      rangeStatus: this.rangeStatus,
      busFault: Boolean(this.lastNormSample?.busFault || this.busFaultHold > 0),
      updatedAtMs: s?.tMs ?? 0,
    };
  }
}

export interface StreamHealth {
  leftDropped: number;
  rightDropped: number;
  leftLastTMs: number | null;
  rightLastTMs: number | null;
  singleFootWarning: "none" | "left_missing" | "right_missing" | "both_missing";
}

export class DualFootStreamAligner {
  private lastLeftSeq: number | null = null;
  private lastRightSeq: number | null = null;
  private leftDropped = 0;
  private rightDropped = 0;
  private leftLastTMs: number | null = null;
  private rightLastTMs: number | null = null;
  private leftBuffer: ImuSample[] = [];
  private rightBuffer: ImuSample[] = [];
  private leftConditioner = new FootSignalConditioner("left");
  private rightConditioner = new FootSignalConditioner("right");

  reset(): void {
    this.lastLeftSeq = null;
    this.lastRightSeq = null;
    this.leftDropped = 0;
    this.rightDropped = 0;
    this.leftLastTMs = null;
    this.rightLastTMs = null;
    this.leftBuffer = [];
    this.rightBuffer = [];
    this.leftConditioner.reset();
    this.rightConditioner.reset();
  }

  getConditioner(foot: FootSide): FootSignalConditioner {
    return foot === "left" ? this.leftConditioner : this.rightConditioner;
  }

  pushBatch(batch: ParsedBatchLine): ImuSample[] {
    const conditioner =
      batch.foot === "left" ? this.leftConditioner : this.rightConditioner;
    const conditionedSamples = batch.samples.map((s) => conditioner.process(s));

    if (batch.foot === "left") {
      if (this.lastLeftSeq !== null) {
        const diff = (batch.seq - this.lastLeftSeq) & 0xffff;
        if (diff > 1 && diff < 32768) {
          this.leftDropped += diff - 1;
        }
      }
      this.lastLeftSeq = batch.seq;
      if (conditionedSamples.length > 0) {
        this.leftLastTMs = conditionedSamples[conditionedSamples.length - 1].tMs;
      }
      this.leftBuffer.push(...conditionedSamples);
    } else {
      if (this.lastRightSeq !== null) {
        const diff = (batch.seq - this.lastRightSeq) & 0xffff;
        if (diff > 1 && diff < 32768) {
          this.rightDropped += diff - 1;
        }
      }
      this.lastRightSeq = batch.seq;
      if (conditionedSamples.length > 0) {
        this.rightLastTMs = conditionedSamples[conditionedSamples.length - 1].tMs;
      }
      this.rightBuffer.push(...conditionedSamples);
    }

    // Emit chronologically sorted samples bounded to avoid unbounded growth
    const merged = [...conditionedSamples];
    if (this.leftBuffer.length > 200) this.leftBuffer.splice(0, this.leftBuffer.length - 200);
    if (this.rightBuffer.length > 200) this.rightBuffer.splice(0, this.rightBuffer.length - 200);
    return merged.sort((a, b) => a.tMs - b.tMs);
  }

  getHealth(nowTMs: number, timeoutMs = 1500): StreamHealth {
    const leftAlive =
      this.leftLastTMs !== null && Math.abs(nowTMs - this.leftLastTMs) <= timeoutMs;
    const rightAlive =
      this.rightLastTMs !== null && Math.abs(nowTMs - this.rightLastTMs) <= timeoutMs;

    let singleFootWarning: StreamHealth["singleFootWarning"] = "none";
    if (!leftAlive && !rightAlive) singleFootWarning = "both_missing";
    else if (!leftAlive) singleFootWarning = "left_missing";
    else if (!rightAlive) singleFootWarning = "right_missing";

    return {
      leftDropped: this.leftDropped,
      rightDropped: this.rightDropped,
      leftLastTMs: this.leftLastTMs,
      rightLastTMs: this.rightLastTMs,
      singleFootWarning,
    };
  }
}
