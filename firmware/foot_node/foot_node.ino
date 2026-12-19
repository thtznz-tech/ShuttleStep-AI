#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <esp_now.h>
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
static constexpr uint16_t CAL_SAMPLE_COUNT = 100;  // 1s at 100Hz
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

// Gyro bias in raw LSB counts
static float gGyroBiasX = 0.0f;
static float gGyroBiasY = 0.0f;
static float gGyroBiasZ = 0.0f;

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
    return false;
  }
  out.ax = (int16_t)((raw[0] << 8) | raw[1]);
  out.ay = (int16_t)((raw[2] << 8) | raw[3]);
  out.az = (int16_t)((raw[4] << 8) | raw[5]);
  // raw[6..7] = temperature (unused)
  out.gx = (int16_t)((raw[8] << 8) | raw[9]);
  out.gy = (int16_t)((raw[10] << 8) | raw[11]);
  out.gz = (int16_t)((raw[12] << 8) | raw[13]);
  return true;
}

static bool initMpu6050() {
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  Wire.setClock(400000);
  delay(20);

  uint8_t whoAmI = 0;
  bool whoOk = mpuReadBytes(MPU_REG_WHO_AM_I, &whoAmI, 1);
  if (!whoOk) {
    Serial.printf("[MPU] WARN: WHO_AM_I read failed at 0x%02X (SDA=%d, SCL=%d)\n",
                  MPU6050_ADDR, PIN_I2C_SDA, PIN_I2C_SCL);
  } else if (whoAmI == 0x68 || whoAmI == 0x70 || whoAmI == 0x72) {
    Serial.printf("[MPU] WHO_AM_I=0x%02X OK\n", whoAmI);
  } else {
    Serial.printf("[MPU] WARN: Unexpected WHO_AM_I=0x%02X (continuing)\n", whoAmI);
  }

  bool ok = true;
  ok &= mpuWriteReg(MPU_REG_PWR_MGMT_1, 0x01);  // PLL with X gyro clock
  delay(10);
  ok &= mpuWriteReg(MPU_REG_CONFIG, DLPF_CONFIG_VAL);         // ~44Hz DLPF
  ok &= mpuWriteReg(MPU_REG_SMPLRT_DIV, SMPLRT_DIV_VAL);      // 100Hz
  ok &= mpuWriteReg(MPU_REG_GYRO_CONFIG, GYRO_CONFIG_VAL);    // +/-2000 dps
  ok &= mpuWriteReg(MPU_REG_ACCEL_CONFIG, ACCEL_CONFIG_VAL);  // +/-16g
  delay(20);

  if (!ok) {
    Serial.println("[MPU] ERROR: Register initialization failed.");
  }
  return ok;
}

static void calibrateGyroBias() {
  Serial.println("[CAL] Keep foot still for 1s gyro bias calibration...");
  triggerLedBlink(1000);

  int64_t sumX = 0;
  int64_t sumY = 0;
  int64_t sumZ = 0;
  uint16_t valid = 0;
  ImuSampleRaw s;

  uint32_t nextUs = micros();
  for (uint16_t i = 0; i < CAL_SAMPLE_COUNT; ++i) {
    while ((int32_t)(micros() - nextUs) < 0) {
      delayMicroseconds(200);
    }
    nextUs += SAMPLE_INTERVAL_US;

    if (mpuReadRaw(s)) {
      sumX += s.gx;
      sumY += s.gy;
      sumZ += s.gz;
      ++valid;
    }
  }

  if (valid > 0) {
    gGyroBiasX = (float)sumX / (float)valid;
    gGyroBiasY = (float)sumY / (float)valid;
    gGyroBiasZ = (float)sumZ / (float)valid;
    Serial.printf("[CAL] Done (%u samples). Bias LSB: gx=%.2f gy=%.2f gz=%.2f\n",
                  valid, gGyroBiasX, gGyroBiasY, gGyroBiasZ);
  } else {
    Serial.println("[CAL] WARN: No valid samples during calibration; keeping previous bias.");
  }

  setLed(false);
  gLedOn = false;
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

#if ESP_ARDUINO_VERSION_MAJOR >= 3
static void onEspNowRecv(const esp_now_recv_info_t* info, const uint8_t* data, int len) {
  (void)info;
#else
static void onEspNowRecv(const uint8_t* macAddr, const uint8_t* data, int len) {
  (void)macAddr;
#endif
  if (len != (int)sizeof(SyncBeaconPacket) || data == nullptr) {
    return;
  }

  SyncBeaconPacket beacon;
  memcpy(&beacon, data, sizeof(beacon));
  if (beacon.magic != PACKET_MAGIC || beacon.type != PACKET_TYPE_SYNC) {
    return;
  }

  uint64_t rxLocalUs = (uint64_t)micros();
  portENTER_CRITICAL(&gSyncMux);
  gPendingBeacon = beacon;
  gPendingBeaconLocalUs = rxLocalUs;
  gSyncPending = true;
  if (beacon.cmdFlags & CMD_FLAG_CAL_GYRO) {
    gCalRequested = true;
  }
  portEXIT_CRITICAL(&gSyncMux);
}

#if defined(ESP_ARDUINO_VERSION) && ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 3, 0)
static void onEspNowSent(const wifi_tx_info_t* txInfo, esp_now_send_status_t status) {
  (void)txInfo;
#else
static void onEspNowSent(const uint8_t* macAddr, esp_now_send_status_t status) {
  (void)macAddr;
#endif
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

  esp_now_register_recv_cb(onEspNowRecv);
  esp_now_register_send_cb(onEspNowSent);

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

  gMpuReady = initMpu6050();
  if (gMpuReady) {
    calibrateGyroBias();
  }

  initEspNow();

  gNextSampleUs = micros() + SAMPLE_INTERVAL_US;
}

void loop() {
  handlePendingSync();
  serviceLed();

  uint32_t nowUs = micros();
  if ((int32_t)(nowUs - gNextSampleUs) < 0) {
    return;
  }

  // Advance target sample time; resync if severely delayed (>50ms)
  gNextSampleUs += SAMPLE_INTERVAL_US;
  if ((int32_t)(nowUs - gNextSampleUs) > (int32_t)(SAMPLE_INTERVAL_US * 5)) {
    gNextSampleUs = nowUs + SAMPLE_INTERVAL_US;
  }

  if (!gMpuReady) {
    return;
  }

  ImuSampleRaw sample;
  if (!mpuReadRaw(sample)) {
    return;
  }

  // Subtract gyro bias and clamp to int16_t
  sample.gx = clampInt16((int32_t)sample.gx - (int32_t)lroundf(gGyroBiasX));
  sample.gy = clampInt16((int32_t)sample.gy - (int32_t)lroundf(gGyroBiasY));
  sample.gz = clampInt16((int32_t)sample.gz - (int32_t)lroundf(gGyroBiasZ));

  if (gBatchIndex == 0) {
    int64_t syncUs = (int64_t)nowUs + gClockOffsetUs;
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
