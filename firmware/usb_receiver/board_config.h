#pragma once

// Supported ESP32 board profiles
#define BOARD_XIAO_ESP32C3      1
#define BOARD_XIAO_ESP32S3      2
#define BOARD_ESP32C3_SUPERMINI 3
#define BOARD_ESP32_WROOM32     4

// ---- User Configuration ----
// Default: ESP32-WROOM-32 DevKit as USB receiver plugged into laptop/PC
#ifndef BOARD_PROFILE
#define BOARD_PROFILE BOARD_ESP32_WROOM32
#endif

#define ESPNOW_CHANNEL     1
#define STATUS_INTERVAL_MS 1000
#define SYNC_INTERVAL_MS   1000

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
  #define PIN_I2C_SDA    4
  #define PIN_I2C_SCL    5
  #define LED_PIN        8
  #define LED_ACTIVE_LOW 1
#elif BOARD_PROFILE == BOARD_ESP32_WROOM32
  #define PIN_I2C_SDA    21
  #define PIN_I2C_SCL    22
  #define LED_PIN        2
  #define LED_ACTIVE_LOW 0
#else
  #error "Unsupported BOARD_PROFILE selected in board_config.h"
#endif
