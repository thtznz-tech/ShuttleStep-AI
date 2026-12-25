# AGENTS.md — Coding Agent & OpenAI Codex Guide for ShuttleStep AI

Welcome! This file gives autonomous coding agents (OpenAI Codex, Claude Code, Antigravity, Cursor, Copilot Workspace) complete architectural context, cross-module invariants, and verification commands for **ShuttleStep AI — 雙腳羽球腳步辨識與 AI 動作分析系統**.

---

## 1. Repository Layout

- `firmware/` — Standalone Arduino IDE sketches (zero third-party MPU6050 library dependencies; compatible with ESP32 Arduino Core 2.x and 3.x):
  - `firmware/foot_node/` — Worn on left (`FOOT_SIDE = 0`) and right (`FOOT_SIDE = 1`) shoe laces. Default target: **ESP32-C3 SuperMini** (`SDA = GPIO 4`, `SCL = GPIO 5`, `LED = GPIO 8` active-low, `WIFI_POWER_13dBm`, `MPU6050 ±16g / ±2000°/s / 42Hz DLPF / 100Hz`).
  - `firmware/usb_receiver/` — Plugged into laptop USB (`921600 baud`, no MPU6050 needed). Default target: **ESP32-WROOM-32 DevKit** (`LED = GPIO 2`, `Serial.setTxBufferSize(2048)`), broadcasting `SYNC_BEACON` over ESP-NOW and streaming XOR-checksummed `B,...*XX` & `S,...*XX` lines over Web Serial.
- `ml/` — Offline dual-engine Random Forest trainer (`ml/train_classifier.py`):
  - Uses `scikit-learn` if installed, or automatically falls back to a **zero-dependency pure-Python CART Random Forest** (runs out-of-the-box on standard library Python 3.10–3.15+).
  - Consumes `badminton_labeled_dataset.json` exported from the web UI and outputs `custom_model.json` validated by `CustomMLModelSchema` in `web/src/types/badminton.ts`.
- `web/` — Next.js 16 (App Router) + React 19 + Tailwind CSS v4 + TypeScript 5 application:
  - `src/types/badminton.ts` — Single source of truth for types, biomechanical thresholds (`ANKLE_INVERSION_WARN_DEG = 22`, `ANKLE_INVERSION_DANGER_DEG = 27`, `ANKLE_IMPACT_LOAD_MIN_G = 2.35`), 24-feature names, and Zod schemas.
  - `src/lib/biomechanics/protocol.ts` — `parseSerialLine`, XOR checksums, `FootSignalConditioner` (zero-dropout hold, 1–6 sample I²C burst rejector, floating-bus guard, 33Hz EMI notch, 3-tap median, and plateau/quantile `±2g/±4g/±8g/±16g` auto-normalizer), and `DualFootStreamAligner`.
  - `src/lib/biomechanics/orientation.ts` — `MadgwickAHRS` (instant Sample-0 gravity quaternion initialization, half-window differential SHOE/ZUPT stationary lock, ZARU online gyro-bias tracking, high-G linear-braking accelerometer rejection) and `calibrateNeutralStance`.
  - `src/lib/biomechanics/features.ts` — 24-dimensional bilateral biomechanical window feature extractor (`extractEventFeaturesFromWindow`), evaluating impact-loaded effective lateral ankle inversion (`computeEffectiveInversionDeg`).
  - `src/lib/biomechanics/stepDetector.ts` — `FootworkAnalyzer` with per-foot monotonic clock jump protection, unconditional 45-sample rolling-median baseline, 5-gate Court-Match kinematic validator (including symmetric turnaround integral & elastic-rebound dot-product veto against seated leg bouncing `抖腳`), physics classifier, and custom ML inference switch.
  - `src/app/api/coach/route.ts` & `src/lib/ai/coachPrompt.ts` — Gemini Interactions API (`@google/genai` `interactions.create`, default model `gemini-4-hydrogen`) + `@vercel/functions` `metric()` observability + offline heuristic fallback (`generateOfflineRuleCoachReport`).
  - `scripts/monteCarloSim.ts` — 4,200-trial (~5.04M dual-foot IMU samples) adversarial hardware-fault, RF-ripple, seated-fidgeting, and 5-class footwork recall Monte-Carlo benchmark.

---

## 2. Verification & Test Commands (Run Before Committing)

```bash
# 1. Python ML trainer unit tests (zero external pip dependencies required)
python -m unittest discover -s ml/tests -v

# 2. TypeScript strict typecheck, Vitest unit/parity suite, and Next.js production build
cd web
npx tsc --noEmit
npm test
npm run build

# 3. Massive 4,200-trial (~5.04M samples) Monte-Carlo hardware-fault & recall benchmark
npx tsx scripts/monteCarloSim.ts
```

All 4 checks must exit with code `0`.

---

## 3. Critical Cross-Module Invariants (Do Not Break)

1. **Byte-Identical Firmware Protocol Headers**:
   - `firmware/foot_node/protocol.h` and `firmware/usb_receiver/protocol.h` **must remain byte-for-byte identical** (`PACKET_MAGIC = 0xB4D1`, `ACCEL_LSB_PER_G = 2048.0f`, `GYRO_LSB_PER_DPS = 16.4f`, `SAMPLES_PER_BATCH = 5`, `SAMPLE_INTERVAL_MS = 10`, `SERIAL_BAUD = 921600`).
   - Enforced automatically by `web/src/__tests__/protocol.test.ts`.
2. **Exact 24-Feature Vector Contract**:
   - `FEATURE_NAMES` in `web/src/types/badminton.ts`, the returned `features` array order in `web/src/lib/biomechanics/features.ts`, and `EXPECTED_FEATURES` in `ml/train_classifier.py` must match in length (`24`) and exact index order.
3. **Shoe Coordinate Frame & Ankle Inversion Biomechanics**:
   - Sensor mounted flat on shoe instep/laces: `+X` toward toe, `+Y` toward left (medial for right foot, lateral for left foot), `+Z` upward (`az ≈ +1g` standing flat).
   - `+pitchDeg` = toe UP (heel strike); `-pitchDeg` = toe DOWN (forefoot push-off).
   - `+rollDeg` = right edge tilted down:
     - **Lateral inversion (內翻扭傷高危方向, `1.0×` weight)**: `+rollDeg` on `right` foot, `-rollDeg` on `left` foot.
     - **Medial eversion / trailing-foot lunge toe-drag (`0.52×` discounted)**: `-rollDeg` on `right` foot, `+rollDeg` on `left` foot.
   - **Never** mix raw accelerometer `(axG, ayG, azG)` into `rollDeg` during high-G impacts (`|aNorm - 1.0| >= 0.2g`), because horizontal lateral braking deceleration (`ayG`) on a flat shoe will masquerade as `30°–45°` of fake ankle roll.
   - 3D shoe sprain risk (`ShoeVisualState.alert`) and `high_ankle_roll` only activate under weight-bearing ground impact (`accMagG >= 2.35g` and `!isStationary`), never during unloaded chair sitting or mid-air leg swing.
4. **High-Frequency 100Hz Telemetry Performance**:
   - Never trigger React `useState` updates per 100Hz IMU sample. Keep live waveform and 3D orientation buffers inside `useRef` (`TelemetryBufferRef`), rendered via `requestAnimationFrame` in Canvas components and throttled (~6Hz) for diagnostic text strips.
5. **Gemini API Conventions (`web/src/app/api/coach/route.ts`)**:
   - Keep `GEMINI_API_KEY` server-side only (never `NEXT_PUBLIC_`), use `@google/genai` `ai.interactions.create` with flat `response_format` JSON Schema, and preserve offline-first functionality when `GEMINI_API_KEY` is unset.

---

## 4. High-Value Next Ideas (If Asked to Extend the System)

- **v2 Smartphone Video × IMU Multimodal Coach**: Wire the reserved `VideoMediaContextSchema` (`mediaContext` in `badminton.ts` and `/api/coach`) to synchronize smartphone side-view video clips with 100Hz foot impact timestamps.
- **Web Bluetooth (BLE) Direct Mobile Mode**: Add an optional BLE GATT profile on `usb_receiver` (or direct dual-BLE from the ESP32-C3 SuperMini nodes) so iOS/Android tablets on court can stream without a USB OTG cable.
- **Per-Athlete Adaptive Baseline Profiles**: Persist per-player height, court-shoe stack height, and personal `split_step` / `lunge` percentiles in IndexedDB.
