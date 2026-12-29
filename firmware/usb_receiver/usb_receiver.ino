#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_timer.h>
#include <esp_wifi.h>
#include <stdio.h>
#include <string.h>

#include "board_config.h"
#include "protocol.h"
#include "packet_stats.h"

static constexpr uint8_t RX_QUEUE_SIZE = 32;  // Power of 2
static constexpr uint8_t RX_QUEUE_MASK = RX_QUEUE_SIZE - 1;
static constexpr size_t CMD_BUF_SIZE = 64;
static constexpr uint32_t LED_BLINK_MS = 20;

static const uint8_t kBroadcastMac[6] = { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF };

// Ring buffer between ESP-NOW recv callback and loop()
static portMUX_TYPE gRxMux = portMUX_INITIALIZER_UNLOCKED;
struct ReceivedBatch {
  FootBatchPacket packet;
  uint32_t receivedMs;
};
static ReceivedBatch gRxQueue[RX_QUEUE_SIZE];
static volatile uint8_t gRxHead = 0;
static volatile uint8_t gRxTail = 0;
static volatile uint32_t gQueueOverflows = 0;

// Timing & beacon state
static uint32_t gResetEpoch = 1;
static uint32_t gLastSyncMs = 0;
static uint32_t gLastStatusMs = 0;

static FootStats gStats[2];
static PacketAgeWindow gPacketAges[2];

// Receiver MAC cached string
static char gRxMacStr[18] = "00:00:00:00:00:00";

// Serial command buffer
static char gCmdBuf[CMD_BUF_SIZE];
static size_t gCmdLen = 0;

// LED feedback state
static bool gLedOn = false;
static uint32_t gLedOffAtMs = 0;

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

static void emitLineWithChecksum(const char* payload) {
  size_t payloadLen = strlen(payload);
  // Format: <payload>*XX\n  (4 extra bytes)
  int needed = (int)(payloadLen + 4);
  if (Serial.availableForWrite() < needed) {
    return;
  }

  uint8_t xorSum = computeXorChecksum(payload, payloadLen);
  char trailer[6];
  snprintf(trailer, sizeof(trailer), "*%02X\n", xorSum);

  Serial.write((const uint8_t*)payload, payloadLen);
  Serial.write((const uint8_t*)trailer, 4);
}

static void broadcastSyncBeacon(uint8_t cmdFlags, bool incrementEpoch) {
  if (incrementEpoch) {
    gResetEpoch++;
  }

  SyncBeaconPacket beacon;
  beacon.magic = PACKET_MAGIC;
  beacon.type = PACKET_TYPE_SYNC;
  beacon.cmdFlags = cmdFlags;
  beacon.resetEpoch = gResetEpoch;
  beacon.receiverUs = (uint64_t)esp_timer_get_time();

  esp_now_send(kBroadcastMac, (const uint8_t*)&beacon, sizeof(beacon));
}

static void handleFootPacket(const uint8_t* data, int len) {
  // Capture RF receipt before queueing. USB scheduling delays must not enter age.
  const uint32_t receivedMs = (uint32_t)(esp_timer_get_time() / 1000);
  if (len != (int)sizeof(FootBatchPacket) || data == nullptr) {
    return;
  }

  FootBatchPacket pkt;
  memcpy(&pkt, data, sizeof(pkt));
  if (pkt.magic != PACKET_MAGIC || pkt.type != PACKET_TYPE_BATCH) {
    return;
  }
  if (pkt.footSide > 1 || pkt.sampleCount == 0 || pkt.sampleCount > SAMPLES_PER_BATCH) {
    return;
  }

  portENTER_CRITICAL(&gRxMux);
  uint8_t nextHead = (uint8_t)((gRxHead + 1) & RX_QUEUE_MASK);
  if (nextHead == gRxTail) {
    gQueueOverflows++;
  } else {
    gRxQueue[gRxHead] = {pkt, receivedMs};
    gRxHead = nextHead;
  }
  portEXIT_CRITICAL(&gRxMux);
}

static bool initEspNow() {
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  WiFi.setSleep(false);
  delay(10);

  String mac = WiFi.macAddress();
  strncpy(gRxMacStr, mac.c_str(), sizeof(gRxMacStr) - 1);
  gRxMacStr[sizeof(gRxMacStr) - 1] = '\0';

  esp_wifi_set_channel(ESPNOW_CHANNEL, WIFI_SECOND_CHAN_NONE);

  if (esp_now_init() != ESP_OK) {
    return false;
  }

  // Keep the version-dependent callback out of Arduino's generated prototypes.
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  using Sender = esp_now_recv_info_t;
#else
  using Sender = uint8_t;
#endif
  esp_now_register_recv_cb([](const Sender*, const uint8_t* data, int len) {
    handleFootPacket(data, len);
  });

  esp_now_peer_info_t peerInfo;
  memset(&peerInfo, 0, sizeof(peerInfo));
  memcpy(peerInfo.peer_addr, kBroadcastMac, 6);
  peerInfo.channel = ESPNOW_CHANNEL;
  peerInfo.encrypt = false;

  if (!esp_now_is_peer_exist(kBroadcastMac)) {
    if (esp_now_add_peer(&peerInfo) != ESP_OK) {
      return false;
    }
  }
  return true;
}

static void emitBatchLine(const FootBatchPacket& pkt) {
  // Max line length: "B,1,65535,4294967295,10" + 30 * ",-32768" = ~240 bytes
  char line[320];
  int pos = snprintf(line, sizeof(line), "B,%u,%u,%lu,%u",
                     (unsigned)pkt.footSide,
                     (unsigned)pkt.seq,
                     (unsigned long)pkt.firstTimestampMs,
                     (unsigned)pkt.dtMs);
  if (pos < 0 || pos >= (int)sizeof(line)) {
    return;
  }

  for (uint8_t i = 0; i < SAMPLES_PER_BATCH; ++i) {
    const ImuSampleRaw& s = pkt.samples[i];
    int n = snprintf(line + pos, sizeof(line) - (size_t)pos,
                     ",%d,%d,%d,%d,%d,%d",
                     (int)s.ax, (int)s.ay, (int)s.az,
                     (int)s.gx, (int)s.gy, (int)s.gz);
    if (n < 0 || pos + n >= (int)sizeof(line)) {
      return;
    }
    pos += n;
  }

  emitLineWithChecksum(line);
}

static void processRxQueue() {
  while (true) {
    ReceivedBatch received;
    bool hasPkt = false;

    portENTER_CRITICAL(&gRxMux);
    if (gRxTail != gRxHead) {
      received = gRxQueue[gRxTail];
      gRxTail = (uint8_t)((gRxTail + 1) & RX_QUEUE_MASK);
      hasPkt = true;
    }
    portEXIT_CRITICAL(&gRxMux);

    if (!hasPkt) {
      break;
    }

    const FootBatchPacket& pkt = received.packet;
    if (gStats[pkt.footSide].observe(pkt.seq, pkt.sampleCount, millis())) {
      gPacketAges[pkt.footSide].observe(received.receivedMs, pkt.firstTimestampMs,
                                       pkt.dtMs, pkt.sampleCount);
    }
    emitBatchLine(pkt);
    triggerLedBlink(10);
  }
}

static void handleCommandLine(char* raw) {
  // Trim leading whitespace
  while (*raw == ' ' || *raw == '\t' || *raw == '\r' || *raw == '\n') {
    ++raw;
  }
  // Trim trailing whitespace
  size_t len = strlen(raw);
  while (len > 0 && (raw[len - 1] == ' ' || raw[len - 1] == '\t' ||
                     raw[len - 1] == '\r' || raw[len - 1] == '\n')) {
    raw[--len] = '\0';
  }
  if (len == 0) {
    return;
  }

  // Convert to uppercase for case-insensitive matching
  for (size_t i = 0; i < len; ++i) {
    if (raw[i] >= 'a' && raw[i] <= 'z') {
      raw[i] = (char)(raw[i] - 'a' + 'A');
    }
  }

  if (strcmp(raw, "PING") == 0) {
    emitLineWithChecksum("PONG");
  } else if (strcmp(raw, "SYNC") == 0) {
    broadcastSyncBeacon(CMD_FLAG_NONE, false);
    gLastSyncMs = millis();
  } else if (strcmp(raw, "SYNC RESET") == 0 || strcmp(raw, "SYNC!") == 0) {
    broadcastSyncBeacon(CMD_FLAG_NONE, true);
    gLastSyncMs = millis();
  } else if (strcmp(raw, "CAL") == 0) {
    broadcastSyncBeacon(CMD_FLAG_CAL_GYRO, false);
    gLastSyncMs = millis();
  }
}

static void pollSerialCommands() {
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\n') {
      gCmdBuf[gCmdLen] = '\0';
      handleCommandLine(gCmdBuf);
      gCmdLen = 0;
    } else if (c != '\r') {
      if (gCmdLen < CMD_BUF_SIZE - 1) {
        gCmdBuf[gCmdLen++] = c;
      } else {
        // Overflow: discard current line cleanly
        gCmdLen = 0;
      }
    }
  }
}

static void emitStatusLine(uint32_t nowMs) {
  char line[128];
  for (FootStats& stats : gStats) stats.expire(nowMs);
  uint32_t leftHz = gStats[0].sampleCountWindow;
  uint32_t rightHz = gStats[1].sampleCountWindow;
  gStats[0].sampleCountWindow = 0;
  gStats[1].sampleCountWindow = 0;

  char leftAge[12], rightAge[12];
  gPacketAges[0].finish(leftAge);
  gPacketAges[1].finish(rightAge);
  snprintf(line, sizeof(line), "S,%lu,%lu,%lu,%lu,%lu,%s,%s,%s",
           (unsigned long)nowMs,
           (unsigned long)leftHz,
           (unsigned long)rightHz,
           (unsigned long)gStats[0].packetLossTotal,
           (unsigned long)gStats[1].packetLossTotal,
           gRxMacStr, leftAge, rightAge);
  emitLineWithChecksum(line);
}

void setup() {
#if LED_PIN >= 0
  pinMode(LED_PIN, OUTPUT);
  setLed(false);
#endif

#if !defined(ARDUINO_USB_CDC_ON_BOOT) || (ARDUINO_USB_CDC_ON_BOOT == 0)
  // ESP32-WROOM-32 HardwareSerial default TX buffer is 128 bytes, smaller than
  // a ~220-byte B,... batch line; expand to 2048 bytes so availableForWrite() never drops packets.
  Serial.setTxBufferSize(2048);
  Serial.setRxBufferSize(512);
#endif

  Serial.begin(SERIAL_BAUD);
  uint32_t t0 = millis();
  while (!Serial && (millis() - t0) < 500) {
    delay(5);
  }

  initEspNow();

  uint32_t nowMs = millis();
  gLastSyncMs = nowMs;
  gLastStatusMs = nowMs;
  broadcastSyncBeacon(CMD_FLAG_NONE, false);
}

void loop() {
  pollSerialCommands();
  processRxQueue();
  serviceLed();

  uint32_t nowMs = millis();
  if ((uint32_t)(nowMs - gLastSyncMs) >= SYNC_INTERVAL_MS) {
    gLastSyncMs = nowMs;
    broadcastSyncBeacon(CMD_FLAG_NONE, false);
  }

  if ((uint32_t)(nowMs - gLastStatusMs) >= STATUS_INTERVAL_MS) {
    gLastStatusMs = nowMs;
    emitStatusLine(nowMs);
  }
}
