#pragma once

#include <stddef.h>
#include <stdint.h>

// Shared ESP-NOW & USB Serial protocol constants for foot_node and usb_receiver.
// Keep this file byte-for-byte identical in both sketch folders so each opens
// cleanly in Arduino IDE with zero relative "../" includes.

#define PACKET_MAGIC       ((uint16_t)0xB4D1)
#define PACKET_TYPE_BATCH  ((uint8_t)0x01)
#define PACKET_TYPE_SYNC   ((uint8_t)0x02)

#define CMD_FLAG_NONE      ((uint8_t)0x00)
#define CMD_FLAG_CAL_GYRO  ((uint8_t)0x01)

// MPU6050 register configuration values
#define ACCEL_CONFIG_VAL   ((uint8_t)0x18)  // +/-16g full-scale
#define ACCEL_LSB_PER_G    2048.0f

#define GYRO_CONFIG_VAL    ((uint8_t)0x18)  // +/-2000 deg/s full-scale
#define GYRO_LSB_PER_DPS   16.4f

#define DLPF_CONFIG_VAL    ((uint8_t)0x03)  // ~44Hz low-pass filter (1kHz internal gyro rate)
#define SMPLRT_DIV_VAL     ((uint8_t)0x09)  // 1000Hz / (1 + 9) = 100Hz sample rate

#define SAMPLE_RATE_HZ     100
#define SAMPLE_INTERVAL_MS 10
#define SAMPLE_INTERVAL_US 10000
#define SAMPLES_PER_BATCH  5

#define SERIAL_BAUD        921600

#pragma pack(push, 1)

struct __attribute__((packed)) ImuSampleRaw {
  int16_t ax;
  int16_t ay;
  int16_t az;
  int16_t gx;
  int16_t gy;
  int16_t gz;
};

struct __attribute__((packed)) FootBatchPacket {
  uint16_t magic;
  uint8_t type;
  uint8_t footSide;           // 0 = LEFT, 1 = RIGHT
  uint16_t seq;
  uint32_t firstTimestampMs;  // Synchronized timestamp of samples[0] in ms
  uint8_t dtMs;               // Inter-sample interval in ms (10)
  uint8_t sampleCount;        // Number of valid samples (SAMPLES_PER_BATCH = 5)
  ImuSampleRaw samples[SAMPLES_PER_BATCH];
};

struct __attribute__((packed)) SyncBeaconPacket {
  uint16_t magic;
  uint8_t type;
  uint8_t cmdFlags;           // Bitmask of CMD_FLAG_*
  uint32_t resetEpoch;        // Incremented on hard clock reset
  uint64_t receiverUs;        // Receiver micros() timestamp at beacon transmit
};

#pragma pack(pop)

// Compile-time layout sanity checks
static_assert(sizeof(ImuSampleRaw) == 12, "ImuSampleRaw must be 12 bytes");
static_assert(sizeof(FootBatchPacket) == 72, "FootBatchPacket must be 72 bytes");
static_assert(sizeof(SyncBeaconPacket) == 16, "SyncBeaconPacket must be 16 bytes");

static inline uint8_t computeXorChecksum(const char* s, size_t len) {
  uint8_t x = 0;
  for (size_t i = 0; i < len; ++i) {
    x ^= (uint8_t)s[i];
  }
  return x;
}
