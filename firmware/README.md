# 雙腳步態 IMU 韌體與硬體安裝指南（ESP-NOW → USB Serial）

本目錄包含兩個**完全獨立、可直接用 Arduino IDE 開啟編譯**的專案資料夾：

- `foot_node/`：左腳 / 右腳感測器節點（ESP32 + MPU6050 → ESP-NOW 無線傳送）
- `usb_receiver/`：USB 接收器（ESP32 → 電腦 USB 序列埠 `921600 baud`）

> 兩個資料夾各自包含一份**位元組完全相同**的 `protocol.h`，無任何 `../` 相對引用，也無需安裝第三方 MPU6050 函式庫（僅使用內建 `Wire.h`、`WiFi.h`、`esp_now.h`、`esp_wifi.h`）。同時支援 ESP32 Arduino Core **2.x** 與 **3.x**。

---

## 1. 物料清單（BOM）

| 數量 | 零件 | 規格 / 備註 |
|---:|---|---|
| 3 | ESP32 開發板 | 推薦 Seeed XIAO ESP32C3（亦支援 XIAO ESP32S3、ESP32-C3 SuperMini、ESP32 WROOM-32） |
| 2 | MPU6050 (GY-521) 模組 | 6 軸 IMU（I²C 位址 `0x68`，`AD0` 接 GND 或浮空） |
| 2 | 小型 1S LiPo 電池 | 3.7V、150–400mAh（含保護板，建議 PH2.0 / JST 接頭或焊於 BAT+/BAT-） |
| 若干 | 矽膠細線 / 杜邦線、熱縮套管、魔鬼氈 | 固定於鞋帶處，避免線材拉扯斷裂 |

**充電說明：**
- **XIAO ESP32C3 / XIAO ESP32S3**：板載充電晶片，將 LiPo 電池接到背面 `BAT+` / `BAT-` 焊盤後，插上 USB-C 即可直接充電。
- **ESP32-C3 SuperMini / ESP32 WROOM-32**：大多**沒有**內建 LiPo 充電電路，請務必使用外部 TP4056（附保護板）充電模組，切勿直接將電池接上 5V 腳位。

---

## 2. 接線表（4 種開發板）

在 `board_config.h` 中修改 `#define BOARD_PROFILE ...` 即可切換對應腳位。

### A. `BOARD_XIAO_ESP32C3`（預設，LED_PIN = `-1` 無板載狀態燈）
| MPU6050 | XIAO ESP32C3 |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | D4 (`GPIO 6`) |
| SCL | D5 (`GPIO 7`) |
| AD0 | GND（位址 `0x68`） |

### B. `BOARD_XIAO_ESP32S3`（LED_PIN = `21`，低電位點亮）
| MPU6050 | XIAO ESP32S3 |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | D4 (`GPIO 5`) |
| SCL | D5 (`GPIO 6`) |
| AD0 | GND（位址 `0x68`） |

### C. `BOARD_ESP32C3_SUPERMINI`（LED_PIN = `8`，低電位點亮）
> 刻意避開 `GPIO 8` 作為 I²C 腳位，因為 SuperMini 板載藍燈接在 `GPIO 8`。

| MPU6050 | ESP32-C3 SuperMini |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | `GPIO 4` |
| SCL | `GPIO 5` |
| AD0 | GND（位址 `0x68`） |

### D. `BOARD_ESP32_WROOM32`（LED_PIN = `2`，高電位點亮）
| MPU6050 | ESP32 WROOM-32 |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | `GPIO 21` |
| SCL | `GPIO 22` |
| AD0 | GND（位址 `0x68`） |

---

## 3. LiPo 電池安全注意事項

1. **極性絕對不可接反**：接上電池前請用三用電表確認 `BAT+`（紅）與 `BAT-`（黑）。
2. **務必選用含保護板（PCM）的 1S LiPo 電池**：防止過充、過放與短路。
3. **避免擠壓與穿刺**：固定於鞋子時請加裝硬質外殼或保護海綿，遠離腳跟直接踩踏與彎折區。
4. **充電時有人看管**：勿將電池置於高溫、潮濕或易燃物旁充電。
5. **膨脹、發熱或異味立即停用**：並依規定回收處理。

---

## 4. 鞋帶安裝座標系約定

將感測器固定在兩隻鞋的**鞋帶正上方（腳背平坦處）**，兩腳皆採用相同的局部座標定義（右手座標系）：

- **`+X`**：朝**腳尖前方**（前進方向）
- **`+Y`**：朝**身體內側 / 左側**（垂直於腳長方向、水平）
- **`+Z`**：朝**上方**（垂直於鞋背向上，靜止站立時加速度計 `az ≈ +1g`）

> 固定完成後，請在開機（或下達 `CAL` 指令）時保持雙腳靜止 1 秒，以完成陀螺儀零偏校正。

---

## 5. Arduino IDE 燒錄檢查清單

1. **安裝開發板套件**：在 Arduino IDE → `Boards Manager` 安裝 `esp32 by Espressif Systems`（Core 2.x 或 3.x 皆相容）。
2. **重要 USB 設定（ESP32-C3 / ESP32-S3 必選）**：
   - `Tools` → `USB CDC On Boot`: **`Enabled`**（否則序列埠沒有輸出或無法自動收發 `B,...` / `S,...` 封包）
   - `Tools` → `Upload Speed`: `921600`（若不穩定可降為 `460800`）
3. **燒錄接收端（usb_receiver）**：
   - 開啟 `firmware/usb_receiver/usb_receiver.ino`
   - 確認 `board_config.h` 中的 `BOARD_PROFILE` 與硬體一致
   - 按 `Upload` 燒錄至第 1 塊 ESP32
   - 開啟序列埠監控視窗（Baud rate: **`921600`**），確認每秒出現 `S,<uptime>,<l_hz>,<r_hz>,<l_loss>,<r_loss>,<rx_mac>*XX`
4. **燒錄左腳節點（LEFT, `FOOT_SIDE 0`）**：
   - 開啟 `firmware/foot_node/foot_node.ino`
   - 確認 `board_config.h` 中的 `BOARD_PROFILE` 與 **`#define FOOT_SIDE 0`**
   - （選配）若要鎖定單播避免干擾，將 `RECEIVER_MAC` 改為步驟 3 印出的 `rx_mac`
   - 按 `Upload` 燒錄至第 2 塊 ESP32
5. **燒錄右腳節點（RIGHT, `FOOT_SIDE 1`）**：
   - 將 `firmware/foot_node/board_config.h` 改為 **`#define FOOT_SIDE 1`**
   - 按 `Upload` 燒錄至第 3 塊 ESP32
6. **連線驗證**：
   - 三塊板子同時上電（兩腳平放靜止 1 秒讓陀螺儀校正）
   - 接收端序列埠應開始連續輸出 `B,0,...*XX`（左腳）與 `B,1,...*XX`（右腳），且 `S,...` 狀態行的 `left_hz` 與 `right_hz` 約為 **`100`**。
   - 可在序列埠輸入測試指令（以換行結尾，不區分大小寫）：
     - `PING` → 回傳 `PONG*XX`
     - `SYNC` → 立即廣播時間同步封包（`SYNC RESET` 可遞增 `resetEpoch` 強制重置時鐘偏移）
     - `CAL` → 遠端觸發雙腳重新進行 1 秒陀螺儀零偏校正
