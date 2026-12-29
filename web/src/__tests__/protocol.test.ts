import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ACCEL_LSB_PER_G,
  DualFootStreamAligner,
  GYRO_LSB_PER_DPS,
  PACKET_MAGIC,
  SAMPLES_PER_BATCH,
  SAMPLE_INTERVAL_MS,
  SERIAL_BAUD,
  computeXorChecksum,
  formatBatchLine,
  parseSerialLine,
} from "@/lib/biomechanics/protocol";

const REPO_ROOT = path.resolve(process.cwd(), "..");

describe("protocol firmware parity & parsing", () => {
  it("matches firmware/foot_node/protocol.h and usb_receiver/protocol.h byte-for-byte and constants", () => {
    const footHeaderPath = path.join(REPO_ROOT, "firmware", "foot_node", "protocol.h");
    const rxHeaderPath = path.join(REPO_ROOT, "firmware", "usb_receiver", "protocol.h");

    const footBuf = fs.readFileSync(footHeaderPath);
    const rxBuf = fs.readFileSync(rxHeaderPath);
    expect(footBuf.equals(rxBuf)).toBe(true);

    const text = footBuf.toString("utf8");
    expect(text).toContain(`0x${PACKET_MAGIC.toString(16).toUpperCase()}`);
    expect(text).toMatch(new RegExp(`ACCEL_LSB_PER_G\\s+${ACCEL_LSB_PER_G.toFixed(1)}f`));
    expect(text).toMatch(new RegExp(`GYRO_LSB_PER_DPS\\s+${GYRO_LSB_PER_DPS.toFixed(1)}f`));
    expect(text).toMatch(new RegExp(`SAMPLES_PER_BATCH\\s+${SAMPLES_PER_BATCH}\\b`));
    expect(text).toMatch(new RegExp(`SAMPLE_INTERVAL_MS\\s+${SAMPLE_INTERVAL_MS}\\b`));
    expect(text).toMatch(new RegExp(`SERIAL_BAUD\\s+${SERIAL_BAUD}\\b`));
  });

  it("defaults foot_node to ESP32-C3 SuperMini (with TX power) and usb_receiver to ESP32-WROOM-32 (with 2048B TX buffer)", () => {
    const footCfg = fs.readFileSync(
      path.join(REPO_ROOT, "firmware", "foot_node", "board_config.h"),
      "utf8"
    );
    const rxCfg = fs.readFileSync(
      path.join(REPO_ROOT, "firmware", "usb_receiver", "board_config.h"),
      "utf8"
    );
    const rxIno = fs.readFileSync(
      path.join(REPO_ROOT, "firmware", "usb_receiver", "usb_receiver.ino"),
      "utf8"
    );
    const footIno = fs.readFileSync(
      path.join(REPO_ROOT, "firmware", "foot_node", "foot_node.ino"),
      "utf8"
    );

    expect(footCfg).toMatch(/#define\s+BOARD_PROFILE\s+BOARD_ESP32C3_SUPERMINI/);
    expect(footCfg).toContain("ESPNOW_TX_POWER WIFI_POWER_13dBm");
    expect(footIno).toContain("WiFi.setTxPower(ESPNOW_TX_POWER)");
    expect(footIno).toContain("WiFi.setSleep(false)");
    expect(footIno).toContain("checkMpuWatchdog()");
    expect(footIno).toContain("ZUPT_HOLD_SAMPLES");
    expect(footIno).toContain("median3Int16");
    // Ensure initEspNow() runs BEFORE initMpu6050() in setup() to avoid RF current brownout reset
    const setupIdx = footIno.indexOf("void setup()");
    const nowCallIdx = footIno.indexOf("initEspNow();", setupIdx);
    const mpuCallIdx = footIno.indexOf("initMpu6050();", setupIdx);
    expect(nowCallIdx).toBeGreaterThan(setupIdx);
    expect(mpuCallIdx).toBeGreaterThan(nowCallIdx);
    expect(rxCfg).toMatch(/#define\s+BOARD_PROFILE\s+BOARD_ESP32_WROOM32/);
    expect(rxIno).toContain("Serial.setTxBufferSize(2048)");
    expect(rxIno).toContain("WiFi.setSleep(false)");
  });

  it("parses valid batch line and converts raw int16 to g and deg/s", () => {
    const rawValues = new Array(SAMPLES_PER_BATCH * 6).fill(0);
    // Sample 0: ax=0, ay=0, az=2048 (+1g), gx=164 (+10 dps), gy=-328 (-20 dps), gz=0
    rawValues[2] = 2048;
    rawValues[3] = 164;
    rawValues[4] = -328;

    const line = formatBatchLine(0, 42, 1000, 10, rawValues);
    const parsed = parseSerialLine(line);
    expect(parsed.kind).toBe("batch");
    if (parsed.kind !== "batch") return;

    expect(parsed.foot).toBe("left");
    expect(parsed.seq).toBe(42);
    expect(parsed.firstTMs).toBe(1000);
    expect(parsed.samples).toHaveLength(5);
    expect(parsed.samples[0].azG).toBeCloseTo(1.0, 4);
    expect(parsed.samples[0].gxDps).toBeCloseTo(10.0, 3);
    expect(parsed.samples[0].gyDps).toBeCloseTo(-20.0, 3);
    expect(parsed.samples[4].tMs).toBe(1040);
  });

  it("parses status and pong lines with valid XOR checksum", () => {
    const body = "S,5000,99.8,100.0,1,0,AA:BB:CC:DD:EE:FF";
    const statusLine = `${body}*${computeXorChecksum(body)}`;
    const parsed = parseSerialLine(statusLine);
    expect(parsed.kind).toBe("status");
    if (parsed.kind === "status") {
      expect(parsed.leftHz).toBeCloseTo(99.8, 1);
      expect(parsed.rightHz).toBeCloseTo(100.0, 1);
      expect(parsed.leftLoss).toBe(1);
      expect(parsed.rxMac).toBe("AA:BB:CC:DD:EE:FF");
    }

    const pongLine = `PONG*${computeXorChecksum("PONG")}`;
    expect(parseSerialLine(pongLine).kind).toBe("pong");
  });

  it("safely rejects truncated, garbage, and bad-checksum lines without throwing", () => {
    const badInputs = [
      "",
      "   ",
      "garbage line without checksum",
      "B,0,1,100,10,0,0*FF",
      "B,0,1,100,10," + new Array(30).fill(0).join(",") + "*00",
      "B,9,1,100,10," + new Array(30).fill(0).join(",") + "*FF",
      "UNKNOWN,1,2*12",
    ];
    for (const bad of badInputs) {
      const result = parseSerialLine(bad);
      expect(result.kind).toBe("invalid");
    }
  });

  it("tracks dropped packets and reports single-foot warning when only one foot streams", () => {
    const aligner = new DualFootStreamAligner();
    const zeros = new Array(30).fill(0);
    const b1 = parseSerialLine(formatBatchLine(0, 10, 1000, 10, zeros));
    const b2 = parseSerialLine(formatBatchLine(0, 13, 1150, 10, zeros)); // missed seq 11, 12

    if (b1.kind === "batch") aligner.pushBatch(b1);
    if (b2.kind === "batch") aligner.pushBatch(b2);

    aligner.flush();
    const health = aligner.getHealth(1500);
    expect(health.leftDropped).toBe(2);
    expect(health.rightDropped).toBe(0);
    expect(health.singleFootWarning).toBe("right_missing");
  });
});

describe("DualFootStreamAligner ordering and loss accounting", () => {
  function packet(foot: 0 | 1, seq: number, timeMs: number) {
    const values = Array.from({ length: 5 }, (_, i) => [
      0, 0, 2048 + (seq % 8) * 20 + i, 0, 0, 0,
    ]).flat();
    const parsed = parseSerialLine(formatBatchLine(foot, seq, timeMs, 10, values));
    if (parsed.kind !== "batch") throw new Error("invalid fixture");
    return parsed;
  }

  it("reorders startup and mid-stream packets before filtering and ignores duplicates", () => {
    const reference = new DualFootStreamAligner();
    const actual = new DualFootStreamAligner();
    const stream = Array.from({ length: 10 }, (_, i) => [
      packet(0, i, i * 50), packet(1, i, i * 50 + 3),
    ]);
    const expected = stream.flat().flatMap((p) => reference.pushBatch(p)).concat(reference.flush());
    const got = [2, 0, 1, 3, 4, 6, 7, 5, 8, 9].flatMap((i) => {
      const [left, right] = stream[i];
      return [right, left, right, left].flatMap((p) => actual.pushBatch(p));
    });
    got.push(...actual.flush());
    expect(got).toHaveLength(100);
    expect(got).toEqual(expected);
    expect(got.map((s) => s.tMs)).toEqual(got.map((s) => s.tMs).sort((a, b) => a - b));
    expect(actual.getHealth()).toMatchObject({ leftDropped: 0, rightDropped: 0 });
    expect(actual.pushBatch(stream[9][0])).toEqual([]);
    expect(actual.flush()).toEqual([]);
  });

  it("uses deterministic left/right ordering for equal timestamps", () => {
    const aligner = new DualFootStreamAligner();
    aligner.pushBatch(packet(1, 42, 1000));
    aligner.pushBatch(packet(0, 27, 1000));
    expect(aligner.flush().map((s) => s.foot)).toEqual(Array(5).fill(["left", "right"]).flat());
  });

  it("holds a gap until the reorder deadline and never replays a stale batch", () => {
    const aligner = new DualFootStreamAligner();
    const emitted = [0, 1, 2, 3, 5, 6].flatMap((i) => aligner.pushBatch(packet(0, i, i * 50)));
    expect(emitted.at(-1)?.tMs).toBe(150);
    expect(aligner.getHealth().leftDropped).toBe(0);
    const later = [7, 8, 9].flatMap((i) => aligner.pushBatch(packet(0, i, i * 50)));
    expect(later.length).toBeGreaterThan(0);
    expect(aligner.getHealth().leftDropped).toBe(1);
    expect(aligner.pushBatch(packet(0, 4, 200))).toEqual([]);
    expect(aligner.getHealth().leftLastTMs).toBe(490);
    expect(aligner.getHealth().leftDropped).toBe(1);
  });

  it("unwraps sequence and timestamp rollover without mutating raw packets", () => {
    const aligner = new DualFootStreamAligner();
    const wrap = 2 ** 32;
    const raw = packet(1, 0, 20);
    aligner.pushBatch(packet(1, 65535, wrap - 30));
    aligner.pushBatch(packet(0, 0, 20));
    aligner.pushBatch(raw);
    aligner.pushBatch(packet(0, 65534, wrap - 80)); // left 65535 is missing
    const samples = aligner.flush();
    expect(samples).toHaveLength(20);
    expect(samples[0].tMs).toBe(wrap - 80);
    expect(samples.at(-1)?.tMs).toBe(wrap + 60);
    expect(raw.samples[0].tMs).toBe(20);
    expect(aligner.getHealth()).toMatchObject({ leftDropped: 1, rightDropped: 0 });
  });

  it("uses latest valid receive times and clears all queues and counters on reconnect", () => {
    const aligner = new DualFootStreamAligner();
    aligner.pushBatch(packet(0, 30, 2000));
    aligner.pushBatch(packet(1, 10, 2000));
    aligner.pushBatch(packet(0, 31, 3600));
    expect(aligner.getHealth().singleFootWarning).toBe("right_missing");
    expect(aligner.getHealth(5400).singleFootWarning).toBe("both_missing");
    aligner.reset();
    expect(aligner.getHealth().singleFootWarning).toBe("both_missing");
    aligner.pushBatch(packet(1, 0, 0));
    expect(aligner.flush()).toHaveLength(5);
    expect(aligner.getHealth()).toMatchObject({
      leftLastTMs: null, rightLastTMs: 40, leftDropped: 0, rightDropped: 0,
    });
  });
});
