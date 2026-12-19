"use client";

import { SERIAL_BAUD } from "@/lib/biomechanics/protocol";

export type ReceiverCommand = "SYNC" | "CAL" | "PING";

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface NavigatorSerialLike {
  requestPort(): Promise<SerialPortLike>;
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

export interface WebSerialCallbacks {
  onLine: (line: string) => void;
  onError: (message: string) => void;
  onDisconnect: () => void;
}

export class WebSerialClient {
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private keepReading = false;
  private encoder = new TextEncoder();
  private decoder = new TextDecoder();
  private lineBuffer = "";

  isConnected(): boolean {
    return this.port !== null && this.keepReading;
  }

  async connect(callbacks: WebSerialCallbacks): Promise<void> {
    if (!isWebSerialSupported()) {
      throw new Error(
        "目前瀏覽器不支援 Web Serial API。請使用桌面版 Chrome 或 Edge，或先啟動內建雙腳模擬器。"
      );
    }

    const serialApi = (navigator as unknown as { serial: NavigatorSerialLike }).serial;
    const port = await serialApi.requestPort();
    await port.open({ baudRate: SERIAL_BAUD });

    this.port = port;
    this.keepReading = true;
    this.lineBuffer = "";

    // Kick off non-blocking read loop
    void this.readLoop(port, callbacks);
  }

  private async readLoop(
    port: SerialPortLike,
    callbacks: WebSerialCallbacks
  ): Promise<void> {
    if (!port.readable) {
      callbacks.onError("USB 序列埠無法讀取（readable stream 為空）。");
      await this.disconnect();
      callbacks.onDisconnect();
      return;
    }

    const reader = port.readable.getReader();
    this.reader = reader;

    try {
      while (this.keepReading) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;

        this.lineBuffer += this.decoder.decode(value, { stream: true });
        let newlineIdx = this.lineBuffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = this.lineBuffer.slice(0, newlineIdx).replace(/\r$/, "");
          this.lineBuffer = this.lineBuffer.slice(newlineIdx + 1);
          if (line.length > 0) {
            callbacks.onLine(line);
          }
          newlineIdx = this.lineBuffer.indexOf("\n");
        }

        // Prevent runaway buffer on noisy baud mismatch
        if (this.lineBuffer.length > 4096) {
          this.lineBuffer = "";
        }
      }
    } catch (err) {
      if (this.keepReading) {
        const msg = err instanceof Error ? err.message : "USB 序列埠讀取發生錯誤";
        callbacks.onError(msg);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore already released
      }
      this.reader = null;
      if (this.keepReading) {
        await this.disconnect();
        callbacks.onDisconnect();
      }
    }
  }

  async sendCommand(cmd: ReceiverCommand): Promise<void> {
    if (!this.port || !this.port.writable) {
      throw new Error("尚未連接 USB 接收器。");
    }
    const writer = this.port.writable.getWriter();
    try {
      await writer.write(this.encoder.encode(`${cmd}\n`));
    } finally {
      writer.releaseLock();
    }
  }

  async disconnect(): Promise<void> {
    this.keepReading = false;
    try {
      if (this.reader) {
        await this.reader.cancel();
      }
    } catch {
      // ignore cancel errors on abrupt unplug
    }
    const portToClose = this.port;
    this.port = null;
    if (portToClose) {
      try {
        await portToClose.close();
      } catch {
        // ignore close errors if already disconnected
      }
    }
  }
}
