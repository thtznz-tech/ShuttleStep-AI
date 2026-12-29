#include "../../ShuttleStep-AI/firmware/usb_receiver/packet_stats.h"
#include <cassert>
#include <cstring>
#include <climits>

static void expectAge(PacketAgeWindow& window, const char* expected) {
  char field[12];
  window.finish(field);
  assert(strcmp(field, expected) == 0);
}

int main() {
  PacketAgeWindow w;
  expectAge(w, "NA");
  for (int i=0; i<4; ++i) w.observe(100, 58, 10, 5);
  expectAge(w, "NA");
  for (int i=0; i<5; ++i) w.observe(100, 58, 10, 5);
  expectAge(w, "2");
  expectAge(w, "NA");

  // P10 for 20 values uses second-smallest; robust to one early outlier.
  for (int i=0; i<20; ++i) w.observe(i==0 ? 95 : i<5 ? 102 : 222, 60, 10, 5);
  expectAge(w, "2");
  for (int i=0; i<20; ++i) w.observe(102, 100, 10, 5);
  expectAge(w, "-38");
  for (int i=0; i<20; ++i) w.observe(8, UINT32_MAX-34, 10, 5);
  expectAge(w, "3");
  for (int i=0; i<20; ++i) w.observe(UINT32_MAX-12, UINT32_MAX-34, 10, 5);
  expectAge(w, "-18");
  for (int i=0; i<20; ++i) w.observe(0x80000000u, 0, 10, 1);
  expectAge(w, "-2147483648");
  for (int i=0; i<20; ++i) w.observe(0x7fffffffu, 0, 10, 1);
  expectAge(w, "2147483647");
  for (int i=0; i<200; ++i) w.observe(i<168 ? 0 : 55, 12, 10, 5);
  expectAge(w, "3");

  FootStats stats;
  for(int i=0; i<20; ++i) {
    if (stats.observe(1, 5, 150+i)) w.observe(155+i, 110, 10, 5);
  }
  expectAge(w, "NA");
  assert(stats.sampleCountWindow == 5);
  assert(stats.observe(3,5,220));
  assert(stats.observe(2,5,240));
  assert(!stats.observe(2,5,250));
  assert(stats.packetLossTotal == 0 && stats.sampleCountWindow == 15);
  puts("PASS: age P10, sparse/reset, duplicates, reordering, signed range, ring and millis rollover");
}
