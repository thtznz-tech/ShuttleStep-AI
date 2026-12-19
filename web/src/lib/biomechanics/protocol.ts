import type { FootSide, ImuSample } from "@/types/badminton";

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

  reset(): void {
    this.lastLeftSeq = null;
    this.lastRightSeq = null;
    this.leftDropped = 0;
    this.rightDropped = 0;
    this.leftLastTMs = null;
    this.rightLastTMs = null;
    this.leftBuffer = [];
    this.rightBuffer = [];
  }

  pushBatch(batch: ParsedBatchLine): ImuSample[] {
    if (batch.foot === "left") {
      if (this.lastLeftSeq !== null) {
        const diff = (batch.seq - this.lastLeftSeq) & 0xffff;
        if (diff > 1 && diff < 32768) {
          this.leftDropped += diff - 1;
        }
      }
      this.lastLeftSeq = batch.seq;
      if (batch.samples.length > 0) {
        this.leftLastTMs = batch.samples[batch.samples.length - 1].tMs;
      }
      this.leftBuffer.push(...batch.samples);
    } else {
      if (this.lastRightSeq !== null) {
        const diff = (batch.seq - this.lastRightSeq) & 0xffff;
        if (diff > 1 && diff < 32768) {
          this.rightDropped += diff - 1;
        }
      }
      this.lastRightSeq = batch.seq;
      if (batch.samples.length > 0) {
        this.rightLastTMs = batch.samples[batch.samples.length - 1].tMs;
      }
      this.rightBuffer.push(...batch.samples);
    }

    // Emit chronologically sorted samples bounded to avoid unbounded growth
    const merged = [...batch.samples];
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
