#include "../../ShuttleStep-AI/firmware/usb_receiver/packet_stats.h"
#include <cassert>
#include <cstdio>
int main(){
  FootStats stats;
  stats.observe(65534,5,0);
  stats.observe(0,5,50);
  stats.observe(1,5,100);
  stats.observe(65535,5,120);
  stats.observe(0,5,130);
  stats.observe(1,5,140);
  assert(stats.packetLossTotal==0 && stats.sampleCountWindow==20);
  stats.observe(4,5,200);
  stats.observe(3,5,220);
  stats.observe(6,5,240);
  assert(stats.packetLossTotal==1);
  stats.expire(400);
  assert(stats.packetLossTotal==2);
  stats.observe(20,5,410);
  stats.expire(565);
  assert(stats.packetLossTotal==15);
  FootStats run;
  for(int n=0;n<100000;n+=4) {
    run.observe(n,5,n*50);
    run.observe(n+2,5,n*50+100);
    run.observe(n+3,5,n*50+150);
    run.observe(n+1,5,n*50+170);
    run.observe(n+1,5,n*50+180);
  }
  assert(run.packetLossTotal==0 && run.sampleCountWindow==500000);
  puts("PASS: uint16 wrap, duplicate, 120ms delay, true gaps, expiry and 100000 unique batches.");
}
