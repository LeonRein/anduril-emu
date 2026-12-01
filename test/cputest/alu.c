// CPU self-test: lots of integer arithmetic, compared against a native build
#include <stdint.h>
#ifdef __AVR__
#include <avr/io.h>
#endif
static uint32_t seed = 12345;
static uint32_t rnd(void) { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; return seed; }
volatile uint32_t result_sum;
volatile uint16_t result_crc;
volatile uint8_t done;
static uint16_t crc16(uint16_t crc, uint8_t b) {
  crc ^= b; for (uint8_t i = 0; i < 8; i++) crc = (crc & 1) ? (crc >> 1) ^ 0xA001 : (crc >> 1);
  return crc;
}
static uint16_t crc;
static void feed(uint32_t v, uint8_t n) { for (uint8_t i = 0; i < n; i++) { crc = crc16(crc, v & 0xff); v >>= 8; } }
__attribute__((noinline)) static int8_t sdiv8(int8_t a, int8_t b) { return b ? a / b : 0; }
__attribute__((noinline)) static uint16_t udiv16(uint16_t a, uint16_t b) { return b ? a / b : 0; }
__attribute__((noinline)) static int16_t smod16(int16_t a, int16_t b) { return b ? a % b : 0; }
__attribute__((noinline)) static uint32_t udiv32(uint32_t a, uint32_t b) { return b ? a / b : 0; }
__attribute__((noinline)) static int32_t smul32(int32_t a, int32_t b) { return a * b; }
__attribute__((noinline)) static int16_t smul16(int8_t a, uint8_t b) { return (int16_t)a * b; }
__attribute__((noinline)) static uint8_t cmp_chain(uint32_t a, uint32_t b) {
  return (a < b) | ((a == b) << 1) | (((int32_t)a < (int32_t)b) << 2) | (((int16_t)a > (int16_t)b) << 3)
       | (((int8_t)a >= (int8_t)b) << 4) | (((uint16_t)a <= (uint16_t)b) << 5);
}
__attribute__((noinline)) static uint8_t rot(uint8_t x, uint8_t n) { return (uint8_t)((x << (n & 7)) | (x >> ((8 - (n & 7)) & 7))); }
const uint8_t table[] = { 3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8, 9, 7, 9, 3 };
int main(void) {
  uint32_t sum = 0;
  for (uint16_t i = 0; i < 400; i++) {
    uint32_t a = rnd(), b = rnd();
    uint8_t s = rnd() & 31;
    feed(a + b, 4); feed(a - b, 4); feed(a ^ (b >> s), 4); feed(a << (s & 15), 4);
    feed((uint32_t)(int32_t)((int32_t)a >> s), 4);
    feed((uint32_t)(uint16_t)a * (uint16_t)b, 4); feed((uint16_t)((uint32_t)(uint16_t)a * (uint8_t)b), 2);
    feed((uint32_t)((uint64_t)a * b >> 32), 4);
    feed(sdiv8((int8_t)a, (int8_t)b), 1);
    feed(udiv16(a, b & 0x3ff), 2);
    feed(smod16(a, (int16_t)b), 2);
    feed(udiv32(a, (b >> (s & 15)) | 1), 4);
    feed(smul32(a, b), 4);
    feed(smul16(a, b), 2);
    feed(cmp_chain(a, b), 1);
    feed(cmp_chain(a, a), 1);
    feed(rot(a, b), 1);
    feed(table[a & 15] * table[b & 15], 1);
    sum += a % 1000 + (b & 0xff);
  }
  result_sum = sum; result_crc = crc; done = 1;
#ifdef __AVR__
  while (1) {}
#else
  return 0;
#endif
}
#ifndef __AVR__
#include <stdio.h>
int __attribute__((constructor)) x(void){return 0;}
#endif
