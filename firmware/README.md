# 雙腳步態 IMU 韌體與硬體安裝指南（ESP-NOW → USB Serial）

本目錄包含兩個**完全獨立、可直接用 Arduino IDE 開啟編譯**的專案資料夾：

- `foot_node/`：左腳 / 右腳感測器節點（ESP32 + MPU6050 → ESP-NOW 無線傳送）
- `usb_receiver/`：USB 接收器（ESP32 → 電腦 USB 序列埠 `921600 baud`）

> 兩個資料夾各自包含一份**位元組完全相同**的 `protocol.h`，無任何 `../` 相對引用，也無需安裝第三方 MPU6050 函式庫（僅使用內建 `Wire.h`、`WiFi.h`、`esp_now.h`、`esp_wifi.h`）。同時支援 ESP32 Arduino Core **2.x** 與 **3.x**。

---

## 1. 物料清單（BOM）

| 數量 | 零件 | 規格 / 備註 |
|---:|---|---|
| 2 | **ESP32-C3 SuperMini** | **雙腳節點預設**（體積最小適合鞋帶固定；亦支援 XIAO C3/S3、WROOM-32） |
| 1 | **ESP32-WROOM-32 DevKit** | **USB 接收端預設**（免接 MPU6050；板載 CP2102/CH340 USB 橋接晶片） |
| 2 | MPU6050 (GY-521) 模組 | 6 軸 IMU（I²C 位址 `0x68`，`AD0` 接 GND 或浮空） |
| 2 | 小型 1S LiPo 電池 | 3.7V、150–400mAh（含保護板 PCM） |
| 2 | TP4056 充電模組（含保護板） | **ESP32-C3 SuperMini 無內建充電管理**，請透過 TP4056 對電池充放電 |
| 若干 | 矽膠細線 / 杜邦線、熱縮套管、魔鬼氈 | 固定於鞋帶處，避免線材拉扯斷裂 |

**充電與供電說明：**
- **ESP32-C3 SuperMini（雙腳節點預設）**：大多**沒有**內建 LiPo 充電電路，請務必使用外部 TP4056（附保護板）充電模組，切勿直接將電池接上 5V 腳位；另已於 `board_config.h` 預設 `ESPNOW_TX_POWER = WIFI_POWER_13dBm`、關閉 Wi-Fi 省電（`WiFi.setSleep(false)`），並內建 I²C 150µs 重試與 3 點中位數濾波，兼顧人體遮蔽穿透力與防 RF 壓降重置。
- **ESP32-WROOM-32（USB 接收端預設）**：直接插電腦 USB 供電，**不需要接 MPU6050 或電池**；韌體已將 HardwareSerial TX 緩衝區從預設 `128 bytes` 擴充至 **`2048 bytes`**，避免 `B,...` 封包（約 220 bytes）遭 `availableForWrite()` 丟包。
- **XIAO ESP32C3 / XIAO ESP32S3（選配）**：板載充電晶片，將 LiPo 電池接到背面 `BAT+` / `BAT-` 焊盤後插上 USB-C 即可直接充電。

---

## 2. 接線表（目前預設：2× ESP32-C3 SuperMini ＋ 1× ESP32-WROOM-32）

已預設好兩個專案各自的 `board_config.h`，開檔即可直接燒錄：
- `foot_node/board_config.h` → **`BOARD_ESP32C3_SUPERMINI`**（含 `WIFI_POWER_13dBm`、I²C 重試與 MCU 中位數除突波）
- `usb_receiver/board_config.h` → **`BOARD_ESP32_WROOM32`**（含 `2048B` UART TX 緩衝）

### A. `BOARD_ESP32C3_SUPERMINI`（雙腳節點預設，LED_PIN = `8` 低電位點亮）
> 刻意避開 `GPIO 8` 作為 I²C 腳位，因為 SuperMini 板載藍燈接在 `GPIO 8`。

| MPU6050 | ESP32-C3 SuperMini |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | `GPIO 4` |
| SCL | `GPIO 5` |
| AD0 | GND（位址 `0x68`） |

### B. `BOARD_ESP32_WROOM32`（USB 接收端預設，LED_PIN = `2` 高電位點亮）
> 作為 USB 接收端使用時**無需接 MPU6050**，直接以 USB 線連接電腦即可；下表僅供將 WROOM-32 改當腳部節點測試時參考。

| MPU6050 | ESP32 WROOM-32 |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | `GPIO 21` |
| SCL | `GPIO 22` |
| AD0 | GND（位址 `0x68`） |

### C. `BOARD_XIAO_ESP32C3`（選配，LED_PIN = `-1` 無板載狀態燈）
| MPU6050 | XIAO ESP32C3 |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | D4 (`GPIO 6`) |
| SCL | D5 (`GPIO 7`) |
| AD0 | GND（位址 `0x68`） |

### D. `BOARD_XIAO_ESP32S3`（選配，LED_PIN = `21` 低電位點亮）
| MPU6050 | XIAO ESP32S3 |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | D4 (`GPIO 5`) |
| SCL | D5 (`GPIO 6`) |
| AD0 | GND（位址 `0x68`） |

---

## 3. ESP32-C3 SuperMini 穿戴式抗干擾與 LiPo 電池安全

### A. 穿戴式電源去耦與 I²C 抗干擾建議
1. **就近並聯去耦電容**：ESP32-C3 SuperMini 天線與電源引腳距離極近，ESP-NOW 發射瞬間電流脈衝易干擾 MPU6050。建議在 MPU6050 的 `VCC` 與 `GND` 腳位旁就近並聯 **`0.1µF` 陶瓷電容 ＋ `10µF` 陶瓷／鉭質電容** 吸收射頻壓降與升壓紋波。
2. **注意 GY-521 雙重 LDO 壓降**：常見 GY-521 模組板載有 3.3V LDO 穩壓晶片，若直接從 ESP32-C3 的 `3V3` 供電給 GY-521 `VCC`，經過二次壓降後晶片實際電壓可能僅剩 `3.0V～3.1V`，容易在無線發射時瞬間重置回預設 `±2g`。請確保供電穩定（或於確認全系統皆為純 3.3V 供電的前提下短接 GY-521 板載 LDO 兩端）；韌體端亦已加入「先啟 Wi-Fi 再設 MPU」、「暫存器讀回驗證」與「1Hz 掉電看門狗自動重設」。
3. **雙絞線與 `400kHz` Fast-Mode I²C**：若鞋帶感測線材超過 10～15 公分，建議將 **`SDA/GND` 絞合、`SCL/VCC` 絞合**，配合韌體預設的 `400kHz` Fast Mode 縮短匯流排佔用時間。

### B. LiPo 電池安全注意事項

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
2. **燒錄接收端 — ESP32-WROOM-32（`usb_receiver`）**：
   - 開啟 `firmware/usb_receiver/usb_receiver.ino`（`board_config.h` 已預設 `BOARD_ESP32_WROOM32`）
   - 開發板選擇 **`ESP32 Dev Module`**（使用板載 CP2102 / CH340 USB 驅動，無需設定 `USB CDC On Boot`）
   - 按 `Upload` 燒錄，開啟序列埠監控視窗（Baud rate: **`921600`**），確認每秒出現 `S,<uptime>,<l_hz>,<r_hz>,<l_loss>,<r_loss>,<rx_mac>,<l_age_ms>,<r_age_ms>*XX`
3. **燒錄左腳節點 — ESP32-C3 SuperMini（LEFT, `FOOT_SIDE 0`）**：
   - 開啟 `firmware/foot_node/foot_node.ino`（`board_config.h` 已預設 `BOARD_ESP32C3_SUPERMINI`。目前腳端預設是右腳，燒錄左腳前將 **`FOOT_SIDE` 改為 `0`**）
   - 開發板選擇 **`ESP32C3 Dev Module`**，並務必將 `Tools` → `USB CDC On Boot` 設為 **`Enabled`**（以便查看除錯序列埠訊息）
   - （選配）若要鎖定單播避免干擾，將 `RECEIVER_MAC` 改為步驟 2 印出的 `rx_mac`
   - 若無法進入下載模式，請按住板子上的 **`BOOT`** 鍵再點一下 **`RST`** 後放開再上傳
   - 按 `Upload` 燒錄至左腳 ESP32-C3 SuperMini
4. **燒錄右腳節點 — ESP32-C3 SuperMini（RIGHT, `FOOT_SIDE 1`）**：
   - 將 `firmware/foot_node/board_config.h` 改為 **`#define FOOT_SIDE 1`**
   - 按 `Upload` 燒錄至右腳 ESP32-C3 SuperMini（目前預設值為 `1`）
5. **連線驗證**：
   - 三塊板子同時上電（兩腳平放靜止 1 秒讓陀螺儀校正）
   - 接收端序列埠應開始連續輸出 `B,0,...*XX`（左腳）與 `B,1,...*XX`（右腳），且 `S,...` 狀態行的 `left_hz` 與 `right_hz` 約為 **`100`**。
   - 狀態行的最後兩欄依序為左、右腳批次的時間差估計（毫秒，可為負值）。每個週期各腳取最多最近 32 個有效且未重複的批次，以接收器收到的時間減去該批末筆樣本的標稱時間，取第 10 百分位數。少於 5 批時該欄回報 `NA`。舊接收器沒有這兩欄。
   - 時間差包含無線傳輸、取樣排程與同步誤差，只供檢查時間品質。無法單獨用來校正時鐘或估算實際腳步時差。建議接收器及左右鞋端使用相同版本，避免舊版的 32 位微秒計時回繞。
   - 可在序列埠輸入測試指令（以換行結尾，不區分大小寫）：
     - `PING` → 回傳 `PONG*XX`
     - `SYNC` → 立即廣播時間同步封包（`SYNC RESET` 可遞增 `resetEpoch` 強制重置時鐘偏移）
     - `CAL` → 遠端觸發雙腳重新進行 1 秒陀螺儀零偏校正
