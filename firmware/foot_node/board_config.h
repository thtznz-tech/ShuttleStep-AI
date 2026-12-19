#pragma once

// Supported ESP32 board profiles
#define BOARD_XIAO_ESP32C3      1
#define BOARD_XIAO_ESP32S3      2
#define BOARD_ESP32C3_SUPERMINI 3
#define BOARD_ESP32_WROOM32     4

// ---- User Configuration ----
// Default: 2x ESP32-C3 SuperMini worn on LEFT/RIGHT shoes
#ifndef BOARD_PROFILE
#define BOARD_PROFILE BOARD_ESP32C3_SUPERMINI
#endif

// 0 = LEFT foot, 1 = RIGHT foot
#ifndef FOOT_SIDE
#define FOOT_SIDE 0
#endif

// Broadcast by default so flashing works out of the box.
// To lock to a specific usb_receiver for lower air collision/interference,
// replace with the rx_mac printed in the receiver's S,... status line, e.g.:
// #define RECEIVER_MAC { 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF }
#define RECEIVER_MAC { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF }

#define ESPNOW_CHANNEL 1
#define MPU6050_ADDR   0x68

// ---- Board Pin Mappings ----
#if BOARD_PROFILE == BOARD_XIAO_ESP32C3
  #define PIN_I2C_SDA    6
  #define PIN_I2C_SCL    7
  #define LED_PIN        -1
  #define LED_ACTIVE_LOW 0
#elif BOARD_PROFILE == BOARD_XIAO_ESP32S3
  #define PIN_I2C_SDA    5
  #define PIN_I2C_SCL    6
  #define LED_PIN        21
  #define LED_ACTIVE_LOW 1
#elif BOARD_PROFILE == BOARD_ESP32C3_SUPERMINI
  // Avoid GPIO 8 for I2C because the onboard blue LED is wired to GPIO 8.
  #define PIN_I2C_SDA     4
  #define PIN_I2C_SCL     5
  #define LED_PIN         8
  #define LED_ACTIVE_LOW  1
  // SuperMini ceramic antenna & 1S LiPo stability: 8.5dBm avoids RF brownout/packet drop.
  // Change to WIFI_POWER_11dBm or WIFI_POWER_15dBm only if you need longer court range.
  #define ESPNOW_TX_POWER WIFI_POWER_8_5dBm
#elif BOARD_PROFILE == BOARD_ESP32_WROOM32
  #define PIN_I2C_SDA    21
  #define PIN_I2C_SCL    22
  #define LED_PIN        2
  #define LED_ACTIVE_LOW 0
#else
  #error "Unsupported BOARD_PROFILE selected in board_config.h"
#endif
