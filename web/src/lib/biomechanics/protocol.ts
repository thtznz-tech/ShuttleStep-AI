import type {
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

/**
 * Per-foot signal conditioner:
 * 1) 3-tap causal median filter eliminates single-sample I2C bit-flip glitches (+/-16g spikes).
 * 2) Quiet-period gravity norm detector automatically normalizes un-flashed +/-2g (8x), +/-4g (4x), or +/-8g (2x)
 *    firmware streams back to 1.0g so resting streams never saturate Madgwick or trigger false steps.
 */
export class FootSignalConditioner {
  private readonly foot: FootSide;
  private prev2: ImuSample | null = null;
  private prev1: ImuSample | null = null;
  private quietMagWindow: number[] = [];
  private scaleDivisor: 1 | 2 | 4 | 8 = 1;
  private rangeStatus: ScaleRangeStatus = "16g_ok";
  private lastRawAccMagG = 0;
  private lastNormSample: ImuSample | null = null;

  constructor(foot: FootSide) {
    this.foot = foot;
  }

  reset(): void {
    this.prev2 = null;
    this.prev1 = null;
    this.quietMagWindow = [];
    this.scaleDivisor = 1;
    this.rangeStatus = "16g_ok";
    this.lastRawAccMagG = 0;
    this.lastNormSample = null;
  }

  process(sample: ImuSample): ImuSample {
    let med: ImuSample;
    if (this.prev2 && this.prev1) {
      med = {
        ...sample,
        axG: median3(this.prev2.axG, this.prev1.axG, sample.axG),
        ayG: median3(this.prev2.ayG, this.prev1.ayG, sample.ayG),
        azG: median3(this.prev2.azG, this.prev1.azG, sample.azG),
        gxDps: median3(this.prev2.gxDps, this.prev1.gxDps, sample.gxDps),
        gyDps: median3(this.prev2.gyDps, this.prev1.gyDps, sample.gyDps),
        gzDps: median3(this.prev2.gzDps, this.prev1.gzDps, sample.gzDps),
      };
    } else {
      med = { ...sample };
    }
    this.prev2 = this.prev1;
    this.prev1 = sample;

    const rawMag = Math.hypot(med.axG, med.ayG, med.azG);
    this.lastRawAccMagG = rawMag;

    this.quietMagWindow.push(rawMag);
    if (this.quietMagWindow.length > 30) {
      this.quietMagWindow.shift();
    }

    if (this.quietMagWindow.length >= 20) {
      const n = this.quietMagWindow.length;
      const mean = this.quietMagWindow.reduce((a, b) => a + b, 0) / n;
      let varSum = 0;
      for (let i = 0; i < n; i++) {
        const d = this.quietMagWindow[i] - mean;
        varSum += d * d;
      }
      const std = Math.sqrt(varSum / n);
      // Stationary gravity signature: very low relative variance (< 4.5%)
      if (mean > 0.5 && std / mean < 0.045) {
        if (mean >= 6.4 && mean <= 10.2) {
          this.scaleDivisor = 8;
          this.rangeStatus = "2g_mismatch";
        } else if (mean >= 3.3 && mean < 5.2) {
          this.scaleDivisor = 4;
          this.rangeStatus = "4g_mismatch";
        } else if (mean >= 1.75 && mean < 2.6) {
          this.scaleDivisor = 2;
          this.rangeStatus = "8g_mismatch";
        } else if (mean >= 0.72 && mean <= 1.32) {
          this.scaleDivisor = 1;
          this.rangeStatus = "16g_ok";
        }
      }
    }

    const div = this.scaleDivisor;
    const normalized: ImuSample =
      div === 1
        ? med
        : {
            ...med,
            axG: med.axG / div,
            ayG: med.ayG / div,
            azG: med.azG / div,
            gxDps: med.gxDps / div,
            gyDps: med.gyDps / div,
            gzDps: med.gzDps / div,
          };

    this.lastNormSample = normalized;
    return normalized;
  }

  getDiagnostics(
    pitchDeg = 0,
    rollDeg = 0,
    isStationary = false
  ): FootSensorDiagnostics {
    const s = this.lastNormSample;
    const normMag = s ? Math.hypot(s.axG, s.ayG, s.azG) : 0;
    const gyroMag = s ? Math.hypot(s.gxDps, s.gyDps, s.gzDps) : 0;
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
