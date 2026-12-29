#pragma once

#include <algorithm>
#include <stdint.h>
#include <stdio.h>

// Keep gaps provisional for three 50 ms batches, including sequence rollover.
// Only counters are delayed. Forward raw B records for browser-side ordering.
struct FootStats {
  uint32_t sampleCountWindow = 0;
  uint32_t packetLossTotal = 0;
  static constexpr uint16_t window = 3;
  uint16_t newest = 0;
  uint32_t newestMs = 0;
  bool initialized = false;
  bool missing[window] = {};  // index 0 = one batch behind newest

  void expire(uint32_t nowMs) {
    if (nowMs - newestMs < 150) return;
    for (bool& gap : missing) {
      if (gap) ++packetLossTotal;
      gap = false;
    }
  }

  // Return true only for a newly accepted batch.
  bool observe(uint16_t seq, uint8_t count, uint32_t nowMs) {
    expire(nowMs);
    if (initialized) {
      const uint16_t ahead = uint16_t(seq - newest);
      if (ahead == 0) return false;
      if (ahead >= 0x8000) {
        const uint16_t age = uint16_t(newest - seq);
        if (age <= window && missing[age - 1]) {
          missing[age - 1] = false;
          sampleCountWindow += count;
          return true;
        }
        if (nowMs - newestMs < 1500) return false;
        // After a long outage the node may have restarted its sequence.
      } else {
        // Slide the window from oldest to newest without overwriting its input.
        for (int age = window; age >= 1; --age) {
          if (missing[age - 1] && age + ahead > window) ++packetLossTotal;
          missing[age - 1] = age < ahead ||
            (age > ahead && missing[age - ahead - 1]);
        }
        if (ahead > window + 1) packetLossTotal += ahead - window - 1;
      }
    }
    initialized = true;
    newest = seq;
    newestMs = nowMs;
    sampleCountWindow += count;
    return true;
  }
};

// Receiver arrival time minus the nominal time of the *last* sample, in ms.
// This includes radio latency. A low percentile limits positive delay spikes
// without treating the result as a correction to either shoe's clock.
struct PacketAgeWindow {
  static constexpr uint8_t capacity = 32;  // normally 20 batches per status period
  int32_t ages[capacity] = {};
  uint8_t count = 0;
  uint8_t next = 0;

  void observe(uint32_t receivedMs, uint32_t firstMs, uint8_t dtMs, uint8_t samples) {
    if (!samples || !dtMs) return;
    const uint32_t lastMs = firstMs + uint32_t(samples - 1) * dtMs;
    // Subtract modulo 2^32 before interpreting the sign, including millis rollover.
    const uint32_t delta = receivedMs - lastMs;
    ages[next] = delta <= INT32_MAX ? int32_t(delta) : int32_t(int64_t(delta) - (1LL << 32));
    next = (next + 1) % capacity;
    if (count < capacity) ++count;
  }

  void finish(char (&field)[12]) {
    if (count < 5) {
      snprintf(field, sizeof(field), "NA");
    } else {
      std::sort(ages, ages + count);
      // Nearest-rank P10, converted to a zero-based index.
      snprintf(field, sizeof(field), "%ld", (long)ages[(count - 1) / 10]);
    }
    count = next = 0;
  }
};
