#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_timer.h>
#include <esp_wifi.h>
#include <limits.h>
#include <string.h>

#include "board_config.h"
#include "protocol.h"

// MPU6050 register addresses
static constexpr uint8_t MPU_REG_SMPLRT_DIV   = 0x19;
static constexpr uint8_t MPU_REG_CONFIG       = 0x1A;
static constexpr uint8_t MPU_REG_GYRO_CONFIG  = 0x1B;
static constexpr uint8_t MPU_REG_ACCEL_CONFIG = 0x1C;
static constexpr uint8_t MPU_REG_ACCEL_XOUT_H = 0x3B;
static constexpr uint8_t MPU_REG_PWR_MGMT_1   = 0x6B;
static constexpr uint8_t MPU_REG_WHO_AM_I     = 0x75;

static constexpr double SYNC_SMOOTH_ALPHA = 0.2;
static constexpr uint16_t CAL_SAMPLE_COUNT = 100;       // 1s at 100Hz
static constexpr uint32_t ZUPT_HOLD_SAMPLES = 50;       // 0.5s continuous stationary for online bias update
static constexpr uint32_t MPU_WATCHDOG_MS = 1000;       // 1Hz register brownout watchdog
static constexpr uint32_t LED_BLINK_MS = 25;

static const uint8_t kReceiverMac[6] = RECEIVER_MAC;

// Synchronization state shared between ESP-NOW recv callback and loop()
static portMUX_TYPE gSyncMux = portMUX_INITIALIZER_UNLOCKED;
static volatile bool gSyncPending = false;
static volatile bool gCalRequested = false;
static SyncBeaconPacket gPendingBeacon;
static uint64_t gPendingBeaconLocalUs = 0;

static bool gHasClockSync = false;
static uint32_t gLastEpoch = 0;
static int64_t gClockOffsetUs = 0;

// Gyro bias in post-scaled (+/-2000 dps) LSB counts
static float gGyroBiasX = 0.0f;
static float gGyroBiasY = 0.0f;
static float gGyroBiasZ = 0.0f;

// Automatic bit-shift fallback if a clone chip refuses +/-16g (0=16g, 1=8g, 2=4g, 3=2g)
static uint8_t gRawScaleShift = 0;

// Continuous 0.5s ZUPT & 1Hz register brownout watchdog state
static uint32_t gStationaryCount = 0;
static uint32_t gLastWatchdogMs = 0;

// Batching state
static FootBatchPacket gBatch;
static uint8_t gBatchIndex = 0;
static uint16_t gPacketSeq = 0;
static uint32_t gNextSampleUs = 0;

// LED feedback state
static bool gLedOn = false;
static uint32_t gLedOffAtMs = 0;

// TX diagnostics
static volatile uint32_t gTxOkCount = 0;
static volatile uint32_t gTxFailCount = 0;

static bool gMpuReady = false;

static inline void setLed(bool on) {
#if LED_PIN >= 0
  #if LED_ACTIVE_LOW
    digitalWrite(LED_PIN, on ? LOW : HIGH);
  #else
    digitalWrite(LED_PIN, on ? HIGH : LOW);
  #endif
#else
  (void)on;
#endif
}

static inline void triggerLedBlink(uint32_t durationMs = LED_BLINK_MS) {
#if LED_PIN >= 0
  setLed(true);
  gLedOn = true;
  gLedOffAtMs = millis() + durationMs;
#else
  (void)durationMs;
#endif
}

static inline void serviceLed() {
#if LED_PIN >= 0
  if (gLedOn && (int32_t)(millis() - gLedOffAtMs) >= 0) {
    setLed(false);
    gLedOn = false;
  }
#endif
}

static inline int16_t clampInt16(int32_t v) {
  if (v > INT16_MAX) return INT16_MAX;
  if (v < INT16_MIN) return INT16_MIN;
  return (int16_t)v;
}

static inline int16_t median3Int16(int16_t a, int16_t b, int16_t c) {
  if (a > b) {
    if (b > c) return b;
    return (a > c) ? c : a;
  } else {
    if (a > c) return a;
    return (b > c) ? c : b;
  }
}

static bool gHasMedHistory = false;
static ImuSampleRaw gMedPrev2;
static ImuSampleRaw gMedPrev1;

static bool mpuWriteReg(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU6050_ADDR);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission() == 0;
}

static bool mpuReadBytes(uint8_t reg, uint8_t* buf, uint8_t len) {
  Wire.beginTransmission(MPU6050_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) {
    return false;
  }
  uint8_t got = Wire.requestFrom((uint8_t)MPU6050_ADDR, len, (uint8_t)true);
  if (got != len) {
    return false;
  }
  for (uint8_t i = 0; i < len; ++i) {
    buf[i] = Wire.read();
  }
  return true;
}

static bool mpuReadRaw(ImuSampleRaw& out) {
  uint8_t raw[14];
  if (!mpuReadBytes(MPU_REG_ACCEL_XOUT_H, raw, sizeof(raw))) {
    // 150us backoff retry in case I2C read collided with an ESP-NOW RF current pulse
    delayMicroseconds(150);
    if (!mpuReadBytes(MPU_REG_ACCEL_XOUT_H, raw, sizeof(raw))) {
      return false;
    }
  }
  int16_t ax = (int16_t)((raw[0] << 8) | raw[1]);
  int16_t ay = (int16_t)((raw[2] << 8) | raw[3]);
  int16_t az = (int16_t)((raw[4] << 8) | raw[5]);
  // raw[6..7] = temperature (unused)
  int16_t gx = (int16_t)((raw[8] << 8) | raw[9]);
  int16_t gy = (int16_t)((raw[10] << 8) | raw[11]);
  int16_t gz = (int16_t)((raw[12] << 8) | raw[13]);

  // Reject dead sleep reads (all 0x0000) and floating pullup NACK reads (all 0xFFFF = -1)
  if ((ax == 0 && ay == 0 && az == 0 && gx == 0 && gy == 0 && gz == 0) ||
      (ax == -1 && ay == -1 && az == -1 && gx == -1 && gy == -1 && gz == -1)) {
    return false;
  }

  out.ax = ax;
  out.ay = ay;
  out.az = az;
  out.gx = gx;
  out.gy = gy;
  out.gz = gz;
  return true;
}

static bool configureMpuRegisters() {
  // Soft reset then clean wakeup so power-on glitches never leave the chip in +/-2g default
  mpuWriteReg(MPU_REG_PWR_MGMT_1, 0x80);
  delay(80);
  mpuWriteReg(MPU_REG_PWR_MGMT_1, 0x00);
  delay(30);

  for (uint8_t attempt = 0; attempt < 5; ++attempt) {
    bool ok = true;
    ok &= mpuWriteReg(MPU_REG_PWR_MGMT_1, 0x01);          // PLL with X gyro clock
    delay(15);
    ok &= mpuWriteReg(MPU_REG_CONFIG, DLPF_CONFIG_VAL);   // ~42/44Hz DLPF (0x03)
    ok &= mpuWriteReg(MPU_REG_SMPLRT_DIV, SMPLRT_DIV_VAL);// 100Hz
    ok &= mpuWriteReg(MPU_REG_GYRO_CONFIG, GYRO_CONFIG_VAL);   // +/-2000 dps (0x18)
    ok &= mpuWriteReg(MPU_REG_ACCEL_CONFIG, ACCEL_CONFIG_VAL); // +/-16g (0x18)
    delay(10);

    uint8_t pwrCfg = 0xFF;
    uint8_t gyrCfg = 0x00;
    uint8_t accCfg = 0x00;
    bool rbOk = mpuReadBytes(MPU_REG_PWR_MGMT_1, &pwrCfg, 1) &&
                mpuReadBytes(MPU_REG_GYRO_CONFIG, &gyrCfg, 1) &&
                mpuReadBytes(MPU_REG_ACCEL_CONFIG, &accCfg, 1);

    if (ok && rbOk && (pwrCfg & 0x40) == 0 &&
        (accCfg & 0x18) == 0x18 && (gyrCfg & 0x18) == 0x18) {
      Serial.printf("[MPU] Verified +/-16g & +/-2000dps (ACC=0x%02X GYR=0x%02X)\n",
                    accCfg, gyrCfg);
      return true;
    }
    delay(20);
  }

  Serial.println("[MPU] WARN: Could not verify 0x18 full-scale readback (clone fallback active).");
  return true;
}

static bool initMpu6050() {
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  Wire.setClock(400000);  // 400kHz Fast Mode minimizes bus occupancy during wireless TX
  delay(30);

  uint8_t whoAmI = 0;
  bool whoOk = mpuReadBytes(MPU_REG_WHO_AM_I, &whoAmI, 1);
  if (!whoOk) {
    Serial.printf("[MPU] WARN: WHO_AM_I read failed at 0x%02X (SDA=%d, SCL=%d)\n",
                  MPU6050_ADDR, PIN_I2C_SDA, PIN_I2C_SCL);
    return false;
  } else if (whoAmI == 0x68 || whoAmI == 0x70 || whoAmI == 0x72) {
    Serial.printf("[MPU] WHO_AM_I=0x%02X OK\n", whoAmI);
  } else {
    Serial.printf("[MPU] WARN: Unexpected WHO_AM_I=0x%02X (continuing)\n", whoAmI);
  }

  return configureMpuRegisters();
}

static void checkMpuWatchdog() {
  uint8_t pwrCfg = 0;
  uint8_t accCfg = 0;
  if (!mpuReadBytes(MPU_REG_PWR_MGMT_1, &pwrCfg, 1) ||
      !mpuReadBytes(MPU_REG_ACCEL_CONFIG, &accCfg, 1)) {
    return;
  }
  // If brownout reset put chip to sleep or wiped +/-16g back to +/-2g (0x00), self-heal immediately
  if ((pwrCfg & 0x40) != 0 || (gRawScaleShift == 0 && (accCfg & 0x18) != 0x18)) {
    Serial.printf("[MPU] Watchdog detected register reset (PWR=0x%02X ACC=0x%02X), re-initializing!\n",
                  pwrCfg, accCfg);
    configureMpuRegisters();
  }
}

static void calibrateGyroBias() {
  Serial.println("[CAL] Keep foot still for 1s gyro bias & scale verification...");
  triggerLedBlink(1000);

  int64_t sumAx = 0, sumAy = 0, sumAz = 0;
  int64_t sumGx = 0, sumGy = 0, sumGz = 0;
  uint16_t valid = 0;
  ImuSampleRaw s;

  uint32_t nextUs = micros();
  for (uint16_t i = 0; i < CAL_SAMPLE_COUNT; ++i) {
    while ((int32_t)(micros() - nextUs) < 0) {
      delayMicroseconds(200);
    }
    nextUs += SAMPLE_INTERVAL_US;

    if (mpuReadRaw(s)) {
      sumAx += s.ax;
      sumAy += s.ay;
      sumAz += s.az;
      sumGx += s.gx;
      sumGy += s.gy;
      sumGz += s.gz;
      ++valid;
    }
  }

  if (valid > 0) {
    float meanAx = (float)sumAx / (float)valid;
    float meanAy = (float)sumAy / (float)valid;
    float meanAz = (float)sumAz / (float)valid;
    float restAccNorm = sqrtf(meanAx * meanAx + meanAy * meanAy + meanAz * meanAz);

    // Detect if a stubborn clone ignored +/-16g and is outputting +/-2g (16384), +/-4g (8192), or +/-8g (4096)
    if (restAccNorm > 12000.0f) {
      gRawScaleShift = 3;
    } else if (restAccNorm > 6000.0f) {
      gRawScaleShift = 2;
    } else if (restAccNorm > 3200.0f) {
      gRawScaleShift = 1;
    } else {
      gRawScaleShift = 0;
    }

    float scaleDiv = (float)(1U << gRawScaleShift);
    gGyroBiasX = ((float)sumGx / (float)valid) / scaleDiv;
    gGyroBiasY = ((float)sumGy / (float)valid) / scaleDiv;
    gGyroBiasZ = ((float)sumGz / (float)valid) / scaleDiv;
    Serial.printf("[CAL] Done (%u samples). restNorm=%.1f shift=%u Bias LSB: gx=%.2f gy=%.2f gz=%.2f\n",
                  valid, restAccNorm, (unsigned)gRawScaleShift, gGyroBiasX, gGyroBiasY, gGyroBiasZ);
  } else {
    Serial.println("[CAL] WARN: No valid samples during calibration; keeping previous bias.");
  }

  setLed(false);
  gLedOn = false;
  gStationaryCount = 0;
  gBatchIndex = 0;
  gNextSampleUs = micros() + SAMPLE_INTERVAL_US;
}

static void handlePendingSync() {
  SyncBeaconPacket beacon;
  uint64_t localUs = 0;
  bool hasBeacon = false;
  bool doCal = false;

  portENTER_CRITICAL(&gSyncMux);
  if (gSyncPending) {
    beacon = gPendingBeacon;
    localUs = gPendingBeaconLocalUs;
    gSyncPending = false;
    hasBeacon = true;
  }
  if (gCalRequested) {
    gCalRequested = false;
    doCal = true;
  }
  portEXIT_CRITICAL(&gSyncMux);

  if (hasBeacon) {
    int64_t rawOffsetUs = (int64_t)beacon.receiverUs - (int64_t)localUs;
    if (!gHasClockSync || beacon.resetEpoch != gLastEpoch) {
      gBatchIndex = 0;  // never mix timestamps from different clock epochs
      gClockOffsetUs = rawOffsetUs;
      gLastEpoch = beacon.resetEpoch;
      gHasClockSync = true;
    } else {
      int64_t delta = rawOffsetUs - gClockOffsetUs;
      gClockOffsetUs += (int64_t)((double)delta * SYNC_SMOOTH_ALPHA);
    }
  }

  if (doCal) {
    calibrateGyroBias();
  }
}

static void receiveBeacon(const uint8_t* data, int len) {
  if (len != (int)sizeof(SyncBeaconPacket) || data == nullptr) {
    return;
  }

  SyncBeaconPacket beacon;
  memcpy(&beacon, data, sizeof(beacon));
  if (beacon.magic != PACKET_MAGIC || beacon.type != PACKET_TYPE_SYNC) {
    return;
  }

  uint64_t rxLocalUs = (uint64_t)esp_timer_get_time();
  portENTER_CRITICAL(&gSyncMux);
  gPendingBeacon = beacon;
  gPendingBeaconLocalUs = rxLocalUs;
  gSyncPending = true;
  if (beacon.cmdFlags & CMD_FLAG_CAL_GYRO) {
    gCalRequested = true;
  }
  portEXIT_CRITICAL(&gSyncMux);
}

static void recordSendResult(esp_now_send_status_t status) {
  if (status == ESP_NOW_SEND_SUCCESS) {
    gTxOkCount++;
  } else {
    gTxFailCount++;
  }
}

static bool initEspNow() {
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  WiFi.setSleep(false);
#ifdef ESPNOW_TX_POWER
  WiFi.setTxPower(ESPNOW_TX_POWER);
#endif
  delay(10);

  esp_err_t chErr = esp_wifi_set_channel(ESPNOW_CHANNEL, WIFI_SECOND_CHAN_NONE);
  if (chErr != ESP_OK) {
    Serial.printf("[NOW] WARN: esp_wifi_set_channel failed (%d)\n", (int)chErr);
  }

  if (esp_now_init() != ESP_OK) {
    Serial.println("[NOW] ERROR: esp_now_init failed");
    return false;
  }

  // Keep SDK-specific signatures out of Arduino's generated prototypes.
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  using Sender = esp_now_recv_info_t;
#else
  using Sender = uint8_t;
#endif
#if defined(ESP_ARDUINO_VERSION) && ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 3, 0)
  using TxInfo = wifi_tx_info_t;
#else
  using TxInfo = uint8_t;
#endif
  esp_now_register_recv_cb([](const Sender*, const uint8_t* data, int len) {
    receiveBeacon(data, len);
  });
  esp_now_register_send_cb([](const TxInfo*, esp_now_send_status_t status) {
    recordSendResult(status);
  });

  esp_now_peer_info_t peerInfo;
  memset(&peerInfo, 0, sizeof(peerInfo));
  memcpy(peerInfo.peer_addr, kReceiverMac, 6);
  peerInfo.channel = ESPNOW_CHANNEL;
  peerInfo.encrypt = false;

  if (!esp_now_is_peer_exist(kReceiverMac)) {
    esp_err_t addErr = esp_now_add_peer(&peerInfo);
    if (addErr != ESP_OK) {
      Serial.printf("[NOW] ERROR: esp_now_add_peer failed (%d)\n", (int)addErr);
      return false;
    }
  }

  Serial.printf("[NOW] Ready. Foot=%s MAC=%s CH=%d\n",
                FOOT_SIDE == 0 ? "LEFT" : "RIGHT",
                WiFi.macAddress().c_str(),
                ESPNOW_CHANNEL);
  return true;
}

void setup() {
#if LED_PIN >= 0
  pinMode(LED_PIN, OUTPUT);
  setLed(false);
#endif

  Serial.begin(115200);
  uint32_t t0 = millis();
  while (!Serial && (millis() - t0) < 300) {
    delay(5);
  }

  Serial.printf("\n[BOOT] Foot Node (%s) Profile=%d\n",
                FOOT_SIDE == 0 ? "LEFT" : "RIGHT",
                BOARD_PROFILE);

  // IMPORTANT: Bring up Wi-Fi / ESP-NOW radio FIRST and let power rails settle (100ms)
  // so the ~350mA RF calibration current burst cannot brown-out reset MPU6050 back to +/-2g!
  initEspNow();
  delay(100);

  gMpuReady = initMpu6050();
  if (gMpuReady) {
    calibrateGyroBias();
  }

  gLastWatchdogMs = millis();
  gNextSampleUs = micros() + SAMPLE_INTERVAL_US;
}

void loop() {
  handlePendingSync();
  serviceLed();

  // Keep the full monotonic clock for sync; only scheduling uses wrap-safe low bits.
  const int64_t sampleUs = esp_timer_get_time();
  const uint32_t nowUs = (uint32_t)sampleUs;
  if ((int32_t)(nowUs - gNextSampleUs) < 0) {
    return;
  }

  // Advance target sample time; resync if severely delayed (>50ms)
  gNextSampleUs += SAMPLE_INTERVAL_US;
  if ((int32_t)(nowUs - gNextSampleUs) > (int32_t)(SAMPLE_INTERVAL_US * 5)) {
    gBatchIndex = 0;
    gNextSampleUs = nowUs + SAMPLE_INTERVAL_US;
  }

  if (!gMpuReady) {
    return;
  }

  // 1Hz register brownout watchdog (checked between batches to keep intra-batch jitter zero)
  if (gBatchIndex == 0 && (uint32_t)(millis() - gLastWatchdogMs) >= MPU_WATCHDOG_MS) {
    gLastWatchdogMs = millis();
    checkMpuWatchdog();
  }

  ImuSampleRaw rawSample;
  if (!mpuReadRaw(rawSample)) {
    gBatchIndex = 0;  // the next sample is no longer contiguous
    return;
  }

  // On-MCU 3-tap causal median filter eliminates single-sample I2C DuPont wire bit-flip spikes
  ImuSampleRaw sample;
  if (gHasMedHistory) {
    sample.ax = median3Int16(gMedPrev2.ax, gMedPrev1.ax, rawSample.ax);
    sample.ay = median3Int16(gMedPrev2.ay, gMedPrev1.ay, rawSample.ay);
    sample.az = median3Int16(gMedPrev2.az, gMedPrev1.az, rawSample.az);
    sample.gx = median3Int16(gMedPrev2.gx, gMedPrev1.gx, rawSample.gx);
    sample.gy = median3Int16(gMedPrev2.gy, gMedPrev1.gy, rawSample.gy);
    sample.gz = median3Int16(gMedPrev2.gz, gMedPrev1.gz, rawSample.gz);
    gMedPrev2 = gMedPrev1;
    gMedPrev1 = rawSample;
  } else {
    sample = rawSample;
    gMedPrev2 = rawSample;
    gMedPrev1 = rawSample;
    gHasMedHistory = true;
  }

  if (gRawScaleShift > 0) {
    sample.ax = (int16_t)(sample.ax >> gRawScaleShift);
    sample.ay = (int16_t)(sample.ay >> gRawScaleShift);
    sample.az = (int16_t)(sample.az >> gRawScaleShift);
    sample.gx = (int16_t)(sample.gx >> gRawScaleShift);
    sample.gy = (int16_t)(sample.gy >> gRawScaleShift);
    sample.gz = (int16_t)(sample.gz >> gRawScaleShift);
  }

  // 0.5-second continuous ZUPT dynamic gyro bias update to cancel body-heat thermal drift
  float rawGx = (float)sample.gx;
  float rawGy = (float)sample.gy;
  float rawGz = (float)sample.gz;
  float accNorm = sqrtf((float)sample.ax * (float)sample.ax +
                        (float)sample.ay * (float)sample.ay +
                        (float)sample.az * (float)sample.az);
  if (fabsf(accNorm - ACCEL_LSB_PER_G) < 180.0f &&
      fabsf(rawGx - gGyroBiasX) < 164.0f &&
      fabsf(rawGy - gGyroBiasY) < 164.0f &&
      fabsf(rawGz - gGyroBiasZ) < 164.0f) {
    gStationaryCount++;
    if (gStationaryCount >= ZUPT_HOLD_SAMPLES) {
      gGyroBiasX = 0.995f * gGyroBiasX + 0.005f * rawGx;
      gGyroBiasY = 0.995f * gGyroBiasY + 0.005f * rawGy;
      gGyroBiasZ = 0.995f * gGyroBiasZ + 0.005f * rawGz;
    }
  } else {
    gStationaryCount = 0;
  }

  // Subtract gyro bias and clamp to int16_t
  sample.gx = clampInt16((int32_t)sample.gx - (int32_t)lroundf(gGyroBiasX));
  sample.gy = clampInt16((int32_t)sample.gy - (int32_t)lroundf(gGyroBiasY));
  sample.gz = clampInt16((int32_t)sample.gz - (int32_t)lroundf(gGyroBiasZ));

  if (gBatchIndex == 0) {
    int64_t syncUs = sampleUs + gClockOffsetUs;
    gBatch.firstTimestampMs = (syncUs > 0) ? (uint32_t)(syncUs / 1000LL) : 0U;
  }

  gBatch.samples[gBatchIndex++] = sample;

  if (gBatchIndex >= SAMPLES_PER_BATCH) {
    gBatch.magic = PACKET_MAGIC;
    gBatch.type = PACKET_TYPE_BATCH;
    gBatch.footSide = (uint8_t)FOOT_SIDE;
    gBatch.seq = gPacketSeq++;
    gBatch.dtMs = (uint8_t)SAMPLE_INTERVAL_MS;
    gBatch.sampleCount = SAMPLES_PER_BATCH;

    esp_err_t err = esp_now_send(kReceiverMac, (const uint8_t*)&gBatch, sizeof(gBatch));
    if (err == ESP_OK) {
      triggerLedBlink(10);
    }
    gBatchIndex = 0;
  }
}
