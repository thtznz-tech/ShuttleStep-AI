# ShuttleStep AI — 雙腳羽球腳步辨識與 AI 動作分析系統

結合 **雙腳 ESP32 + MPU6050（ESP-NOW 100Hz 同步）**、**物理生物力學演算法（可一鍵切換自訓機器學習模型）** 與 **Gemini AI（`gemini-4-hydrogen`）深度教練診斷** 的端對端羽球步伐分析平台。

> **線上正式網址（Vercel Production）**：https://badminton-footwork-ai.vercel.app
> **GitHub Repository**：https://github.com/thtznz-tech/ShuttleStep-AI
>
> 💡 **免硬體即刻體驗**：打開網頁點擊「**啟動模擬器**」或「**一鍵生成完整模擬報告**」，即可完整測試 60fps 波形、輕量 3D 雙鞋姿態、Eco 省電開關、五維雷達圖與自訓 ML 匯入切換！若需啟用真實 Gemini 深度教練分析，請在 `web/.env.local` 或 Vercel Project Settings → Environment Variables 加入 `GEMINI_API_KEY`。
>
> 🔒 **存取提醒**：目前 Vercel 專案預設開啟 **Vercel Authentication**（`all_except_custom_domains`）；若要公開給免登入訪客檢視，可在 Vercel Dashboard → Settings → Deployment Protection 調整。

---

## 本機測試與模擬資料

[合併後的驗證結果與模擬資料](simulations/)包含三輪原始紀錄、合成波形、逐場結果、模型，以及整合鞋端傾角修正後的重跑結果。[第三輪操作說明](simulations/round3-report.md)介紹輕啟動、快速並步及拖地的測試方式。合成測試無法代表真人辨識準確率。

Windows 首次使用請在 `web` 資料夾依序執行 `npm ci` 和 `npm run build`，再雙擊專案根目錄的「啟動 ShuttleStep AI.cmd」，開啟 [本機網站](http://127.0.0.1:34461/)。進入「即時訓練監測」，從「無硬體模擬器劇本」選擇「辨識測試｜輕啟動、快並步與拖地」，按「一鍵生成完整模擬報告」。

## 系統架構

```mermaid
flowchart LR
  subgraph Hardware["球場硬體層 (ESP-NOW 2.4GHz)"]
    L["左腳背節點\nESP32 + MPU6050\n100Hz ±16g ±2000°/s"]
    R["右腳背節點\nESP32 + MPU6050\n100Hz ±16g ±2000°/s"]
    RX["第 3 顆 USB 接收端\nESP32\n廣播 SYNC_BEACON"]
    L -- "ESP-NOW 5-sample Batch (72B)" --> RX
    R -- "ESP-NOW 5-sample Batch (72B)" --> RX
    RX -. "SYNC_BEACON (<2ms sync)" .-> L
    RX -. "SYNC_BEACON (<2ms sync)" .-> R
  end

  subgraph Browser["Next.js 前端 (Web Serial + IndexedDB)"]
    WS["Web Serial Reader\n921600 baud + XOR 校驗"]
    SIM["內建 4 劇本雙腳模擬器"]
    CAL["2 秒鞋背傾角校正\n+ Madgwick 6-DOF AHRS"]
    SEG["雙腳步態分段\n+ 24 維生物力學特徵"]
    CLS{"頂部切換鍵\n物理演算法 ⇄ 自訓 ML"}
    UI["60fps 波形 Canvas\n+ 3D 雙鞋 (Eco 省電開關)"]
    IDB[("IndexedDB\n訓練場次 / 標記樣本 / ML 模型")]

    RX -- "USB Serial" --> WS
    WS --> CAL
    SIM --> CAL
    CAL --> SEG --> CLS --> UI
    CLS --> IDB
  end

  subgraph ML["Python 離線訓練管道 (ml/)"]
    PY["train_classifier.py\nsklearn / 純 Python RF"]
    IDB -- "匯出 labeled_dataset.json" --> PY
    PY -- "匯入 custom_model.json" --> CLS
  end

  subgraph Server["Next.js API Route (Node.js / Vercel)"]
    API["POST /api/coach\nZod 驗證 + Custom Metrics"]
    GEM["Gemini API\ngemini-4-hydrogen\nStructured JSON"]
    IDB -- "結構化生物力學摘要\n(+ 歷史基線 / v2 影片預留)" --> API
    API --> GEM --> API --> IDB
  end
```

---

## 核心特色

1. **雙腳鞋背超低延遲同步硬體 (`firmware/`)**
   - **預設硬體配置**：**2× ESP32-C3 SuperMini**（左右腳背，`SDA=GPIO 4`、`SCL=GPIO 5`、`LED=GPIO 8`、`WIFI_POWER_13dBm` 兼顧人體遮蔽穿透與防壓降、內建 I²C 重試與 3 點中位數除突波）＋ **1× ESP32-WROOM-32**（電腦 USB 接收端，免接 MPU6050、已擴充 `2048B` UART0 TX 緩衝防止 220B 批次封包丟失）；亦相容 XIAO ESP32-C3 / S3。
   - 直接操作 `Wire.h` 讀取 MPU6050（零第三方 MPU 庫相依），鎖定 **`±16g` / `±2000°/s` / `100Hz` / DLPF `42Hz`** 避免急停煞車與起跳落地削波，並具備 1Hz 掉電看門狗與 0.5s 動態零速零偏追蹤（ZUPT）。
   - 球場免 Wi-Fi 熱點：由第 3 顆 USB 接收端定時廣播 `SYNC_BEACON` 對齊左右腳時間軸，並以 `921600 baud` + XOR 校驗碼傳送給瀏覽器。
2. **雙軌可切換步伐辨識引擎與運動醫學級內翻風險判定**
   - **預設「物理生物力學演算法」**：開箱即用，透過 5 道球場運動學門檻（含相位正交反轉點抑制坐姿抖腳／敲桌震動與雙腳獨立單調時鐘）即時辨識 5 大核心羽球步伐（啟動步、弓箭步煞車、並步／墊步、交叉步、後場起跳／剪刀腳）與異常風險（啟動不同步、負重落地外側內翻 ≥22° 警告／≥27° 高危、過度腳跟敲地、左右不對稱、起跳緩衝不足；自動排除空中擺腿、坐姿側傾與弓箭步後腳內側拖地外翻）。
   - **一鍵切換「自訓機器學習分類器」**：內建標記樣本收集工作坊、一鍵匯出 `badminton_labeled_dataset.json`、Python 雙引擎訓練腳本（`scikit-learn` 優先＋零相依純 Python CART Random Forest 自動降級），匯回 `custom_model.json` 即可在瀏覽器即時推論並檢視 5×5 混淆矩陣。
3. **Gemini 4 Hydrogen 深度教練報告（離線優先）**
   - 所有訓練紀錄、標記樣本與模型皆保存於瀏覽器 **IndexedDB**，球場離線也能完整錄製 100Hz 雙腳資料。
   - 連網呼叫 `/api/coach`（`@google/genai` Interactions API + 嚴格 Zod JSON Schema）產出：**五維生物力學雷達圖**、**前後半段疲勞衰退比較**、**互動步伐時間軸**、**數據佐證優點**、**缺點與傷病風險**、**專屬修正課表** 與 **跨場次趨勢對比**。
   - API 與資料結構已預留 `mediaContext` 欄位，供 **v2 手機側拍短片多模態聯合分析** 無痛擴充。
4. **專業運動科學介面與 Eco 省電模式**
   - 高流暢 60fps HTML5 Canvas 雙腳波形（`useRef` + `requestAnimationFrame`，零過度重繪）。
   - 輕量純 Canvas 3D 雙鞋即時俯仰／翻轉視覺化，並提供一鍵 **Eco 省電模式** 卸載 3D 渲染。

---

## 專案結構

```text
├── firmware/
│   ├── README.md                  # 4 板型接線表、電池安全與 Arduino IDE 燒錄步驟
│   ├── foot_node/                 # 左右腳感測節點獨立 sketch (FOOT_SIDE = 0 / 1)
│   └── usb_receiver/              # USB 接收端獨立 sketch (ESP-NOW + SYNC_BEACON)
├── ml/
│   ├── train_classifier.py        # 雙引擎 Random Forest 訓練腳本 (輸出 custom_model.json)
│   ├── requirements.txt           # 選配 scikit-learn / numpy
│   └── tests/                     # Python unittest 驗證腳本
└── web/                           # Next.js 16 (App Router) + Tailwind v4 + Web Serial + Gemini
    ├── .env.example               # GEMINI_API_KEY / GEMINI_MODEL 範本
    └── src/
        ├── types/badminton.ts     # 全系統共用型別與 Zod Schema
        ├── lib/biomechanics/      # 協議解析、Madgwick 姿態校正、24 維特徵、分類器、模擬器
        ├── lib/serial/            # Chrome Web Serial API 封裝
        ├── lib/storage/           # IndexedDB 離線儲存與 CSV/JSON 匯出
        ├── lib/ai/                # Gemini 教練提示詞與結構化輸出驗證
        ├── app/api/coach/route.ts # POST /api/coach (Node.js runtime + Vercel Custom Metrics)
        └── components/            # 儀表板五大分頁元件
```

---

## 快速開始（本機開發與測試）

### 1. 啟動網頁系統
```powershell
cd web
cp .env.example .env.local   # 填入您的 GEMINI_API_KEY（選配）
npm install
npm run dev                  # 開啟 http://localhost:3000
```

### 2. 執行自動化測試與大規模蒙地卡羅模擬
```powershell
# Python ML 訓練管線測試（免裝額外套件，支援 Python 3.15+）
python -m unittest discover -s ml/tests -v

# TypeScript 單元、韌體協議一致性、Python→TS 跨語言 ML 與 API Route 測試
cd web
npm test
npx tsc --noEmit
npm run build

# 4,200 組（約 504 萬筆雙腳 IMU 樣本）硬體故障／射頻紋波／坐姿抖腳／五大步伐蒙地卡羅壓力測試
npx tsx scripts/monteCarloSim.ts
```

### 3. 自訓個人 ML 模型流程
```powershell
# 1. 在網頁「標記與自訓 ML」分頁匯出 badminton_labeled_dataset.json
# 2. 執行訓練腳本產出 custom_model.json
python ml/train_classifier.py --input badminton_labeled_dataset.json --output custom_model.json
# 3. 回到網頁上傳 custom_model.json，並點擊頂部切換鈕改用「自訓 ML 模型」
```

### 4. 硬體燒錄
詳細接線表、座標軸方向圖（`+X` 朝鞋尖、`+Y` 朝左／內側、`+Z` 朝上）與 Arduino IDE `USB CDC On Boot: Enabled` 檢查清單，請見 [`firmware/README.md`](./firmware/README.md)。

---

## 環境變數說明

| 變數名稱 | 預設值 | 說明 |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | （選配） | Google AI Studio Gemini API 金鑰；未設定時仍可使用模擬器、物理/ML 辨識與「離線規則預覽」 |
| `GEMINI_MODEL` | `gemini-4-hydrogen` | 呼叫 Gemini Interactions API 使用的模型名稱 |
