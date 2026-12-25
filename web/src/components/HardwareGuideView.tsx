"use client";

import { useState } from "react";
import { CheckSquare, Cpu, ShieldAlert } from "lucide-react";

type BoardId =
  | "xiao_c3"
  | "xiao_s3"
  | "c3_supermini"
  | "wroom32";

interface BoardSpec {
  id: BoardId;
  name: string;
  macro: string;
  sda: string;
  scl: string;
  led: string;
  cdcFlag: string;
  note: string;
}

const BOARDS: BoardSpec[] = [
  {
    id: "c3_supermini",
    name: "ESP32-C3 SuperMini（雙腳節點預設）",
    macro: "BOARD_ESP32C3_SUPERMINI",
    sda: "GPIO 4",
    scl: "GPIO 5",
    led: "GPIO 8 (低電位亮)",
    cdcFlag: "Enabled",
    note: "已避開 GPIO 8 內建 LED 衝突改接 GPIO 4/5，預設 WIFI_POWER_13dBm 兼顧穿透距離與防壓降，並內建 MCU 3 點中位數除突波。",
  },
  {
    id: "wroom32",
    name: "ESP32-WROOM-32 DevKit（USB 接收端預設）",
    macro: "BOARD_ESP32_WROOM32",
    sda: "GPIO 21",
    scl: "GPIO 22",
    led: "GPIO 2 (高電位亮)",
    cdcFlag: "不適用 (CP2102/CH340 晶片)",
    note: "當作接收端免接 MPU6050，韌體已擴充 UART0 TX 緩衝至 2048 bytes 避免 B,... 批次封包丟失。",
  },
  {
    id: "xiao_c3",
    name: "Seeed XIAO ESP32-C3（選配）",
    macro: "BOARD_XIAO_ESP32C3",
    sda: "D4 (GPIO 6)",
    scl: "D5 (GPIO 7)",
    led: "無內建 LED (-1)",
    cdcFlag: "Enabled",
    note: "體積最小且含內建 LiPo 充電管理。",
  },
  {
    id: "xiao_s3",
    name: "Seeed XIAO ESP32-S3（選配）",
    macro: "BOARD_XIAO_ESP32S3",
    sda: "D4 (GPIO 5)",
    scl: "D5 (GPIO 6)",
    led: "GPIO 21 (低電位亮)",
    cdcFlag: "Enabled",
    note: "雙核效能與記憶體最充裕，同樣具備極小尺寸與 LiPo 充電電路。",
  },
];

export function HardwareGuideView() {
  const [boardId, setBoardId] = useState<BoardId>("c3_supermini");
  const board = BOARDS.find((b) => b.id === boardId) ?? BOARDS[0];

  return (
    <div className="space-y-5">
      {/* Default Hardware Pairing Card */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="panel-card rounded-2xl border-emerald-500/35 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
            預設腳部節點 ×2（`firmware/foot_node/`）
          </div>
          <div className="mt-1 text-base font-bold text-white">ESP32-C3 SuperMini</div>
          <p className="mt-1 text-xs text-slate-300">
            `SDA = GPIO 4`、`SCL = GPIO 5`、`LED = GPIO 8`（低電位亮）。預設 `WIFI_POWER_13dBm` 兼顧抗遮蔽距離與防壓降重置，LiPo 電池請外接 TP4056 充放電保護模組。
          </p>
        </div>
        <div className="panel-card rounded-2xl border-sky-500/35 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-sky-300">
            預設電腦 USB 接收端 ×1（`firmware/usb_receiver/`）
          </div>
          <div className="mt-1 text-base font-bold text-white">ESP32-WROOM-32 DevKit</div>
          <p className="mt-1 text-xs text-slate-300">
            插電腦 USB 即用、**免接 MPU6050**、`LED = GPIO 2`。已擴充 HardwareSerial TX 緩衝至 `2048B`（`921600 baud`），使用 CP2102 / CH340 驅動。
          </p>
        </div>
      </div>
      {/* Board Selector */}
      <div className="panel-card rounded-2xl p-5">
        <div className="flex items-center gap-2">
          <Cpu className="h-5 w-5 text-emerald-400" />
          <h2 className="text-base font-semibold text-white">
            ESP32 + MPU6050 雙腳節點互動接線與燒錄指南
          </h2>
        </div>
        <p className="mt-1 text-xs text-slate-400">
          韌體位於 `firmware/foot_node/` 與 `firmware/usb_receiver/`，可直接用 Arduino IDE 開啟 `.ino` 燒錄，零第三方 MPU 庫相依。
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          {BOARDS.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setBoardId(b.id)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                boardId === b.id
                  ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500"
              }`}
            >
              {b.name}
            </button>
          ))}
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-12">
          {/* Wiring Table */}
          <div className="lg:col-span-7">
            <div className="overflow-hidden rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-900/80 text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">MPU6050 (GY-521)</th>
                    <th className="px-4 py-2.5">{board.name}</th>
                    <th className="px-4 py-2.5">備註</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 bg-slate-950/50">
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-rose-300">VCC</td>
                    <td className="px-4 py-2.5 font-mono text-white">3V3</td>
                    <td className="px-4 py-2.5 text-slate-400">請接 3.3V 確保訊號電位一致</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-slate-300">GND</td>
                    <td className="px-4 py-2.5 font-mono text-white">GND</td>
                    <td className="px-4 py-2.5 text-slate-400">共地</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-sky-300">SDA</td>
                    <td className="px-4 py-2.5 font-mono text-emerald-300">{board.sda}</td>
                    <td className="px-4 py-2.5 text-slate-400">400kHz I2C 資料線</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-amber-300">SCL</td>
                    <td className="px-4 py-2.5 font-mono text-emerald-300">{board.scl}</td>
                    <td className="px-4 py-2.5 text-slate-400">400kHz I2C 時脈線</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-mono text-slate-400">AD0</td>
                    <td className="px-4 py-2.5 font-mono text-slate-300">GND (可懸空)</td>
                    <td className="px-4 py-2.5 text-slate-400">鎖定 I2C 位址 0x68</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="mt-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 text-xs text-slate-300">
              <strong className="text-emerald-300">板型巨集：</strong>
              <code className="ml-1 font-mono text-white">
                #define BOARD_PROFILE {board.macro}
              </code>
              <span className="ml-2 text-slate-400">· {board.note}</span>
            </p>
          </div>

          {/* Shoe Mounting Axis SVG */}
          <div className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-slate-950/60 p-4 lg:col-span-5">
            <svg viewBox="0 0 260 155" className="w-full max-w-[260px]" aria-label="鞋背座標軸方向圖">
              {/* Shoe outline */}
              <path
                d="M25,112 L225,112 Q242,110 238,94 Q210,78 145,62 L95,40 L40,48 Q20,82 25,112 Z"
                fill="rgba(16,185,129,0.12)"
                stroke="#10B981"
                strokeWidth="2"
              />
              {/* MPU6050 Chip on Instep */}
              <rect
                x="118"
                y="56"
                width="36"
                height="16"
                rx="3"
                transform="rotate(22 136 64)"
                fill="#1E293B"
                stroke="#38BDF8"
                strokeWidth="1.8"
              />
              {/* +X arrow toward toe */}
              <line x1="136" y1="64" x2="205" y2="90" stroke="#38BDF8" strokeWidth="2.5" />
              <text x="210" y="96" fill="#38BDF8" fontSize="11" fontWeight="700">
                +X (鞋尖)
              </text>
              {/* +Z arrow upward perpendicular */}
              <line x1="136" y1="64" x2="156" y2="18" stroke="#10B981" strokeWidth="2.5" />
              <text x="160" y="20" fill="#10B981" fontSize="11" fontWeight="700">
                +Z (朝上)
              </text>
              {/* Note for +Y */}
              <text x="16" y="140" fill="#CBD5E1" fontSize="10.5">
                +Y 朝左／內側 · 鞋帶斜角由「2 秒校正」自動歸零
              </text>
            </svg>
          </div>
        </div>
      </div>

      {/* Flashing Checklist & Battery Safety */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="panel-card rounded-2xl p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
            <CheckSquare className="h-4 w-4 text-emerald-400" />
            Arduino IDE 燒錄檢查清單
          </h3>
          <ol className="mt-3 space-y-2.5 text-xs text-slate-300">
            <li>
              <strong className="text-white">1. 燒錄接收端（WROOM-32）：</strong>
              開 `firmware/usb_receiver/usb_receiver.ino`（已預設 `BOARD_ESP32_WROOM32`），板型選 **`ESP32 Dev Module`** 上傳（免接 MPU6050）。
            </li>
            <li>
              <strong className="text-white">2. 設定 SuperMini 選項：</strong>
              雙腳節點板型選 **`ESP32C3 Dev Module`**，`Tools → USB CDC On Boot` 設為{" "}
              <code className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">
                Enabled
              </code>
              （方便看除錯訊息）。
            </li>
            <li>
              <strong className="text-white">3. 燒錄左腳（C3 SuperMini）：</strong>
              開 `firmware/foot_node/foot_node.ino`（已預設 `BOARD_ESP32C3_SUPERMINI` 與 `FOOT_SIDE 0`）並上傳。
            </li>
            <li>
              <strong className="text-white">4. 燒錄右腳（C3 SuperMini）：</strong>
              將 `FOOT_SIDE` 改為 `1` 上傳至右腳 ESP32-C3 SuperMini（兩腳預設廣播配對 `0xB4D1` 免抄 MAC）。
            </li>
            <li>
              <strong className="text-white">5. 瀏覽器連線：</strong>
              插上 WROOM-32 接收端 → 用桌面 Chrome 點「連接 USB 接收器」（鮑率 `921600`）。
            </li>
          </ol>
        </div>

        <div className="panel-card rounded-2xl border-amber-500/25 p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-300">
            <ShieldAlert className="h-4 w-4" />
            電池與球場配戴安全提醒
          </h3>
          <ul className="mt-3 space-y-2 text-xs text-slate-300">
            <li>• 建議使用 1S 3.7V 150–300mAh 小型 LiPo 軟包電池（單腳總重 &lt; 15g），SuperMini 請外接 TP4056 充放電保護模組。</li>
            <li>• <strong className="text-amber-200">電源去耦與防壓降重置：</strong>在 MPU6050 的 `VCC` 與 `GND` 旁建議就近並聯 `0.1µF + 10µF` 電容；注意 GY-521 板載 LDO 若接 `3V3` 二次降壓僅剩約 3.0V，韌體已加入「先啟 Wi-Fi 再設 MPU」與「1Hz ±16g 看門狗」自動防重置。</li>
            <li>• <strong className="text-amber-200">抗干擾走線：</strong>線長超過 10cm 時建議將 `SDA/GND` 與 `SCL/VCC` 雙絞，搭配 `400kHz` Fast-Mode I2C 與硬體 `42Hz` DLPF。</li>
            <li>• 每次綁好鞋帶開訓前，請點擊「2 秒鞋背靜止校正」同步歸零鞋背斜角與 Yaw 相對朝向。</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
