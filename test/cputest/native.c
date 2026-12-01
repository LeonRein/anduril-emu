#include <stdio.h>
#define main avr_main
#include "alu.c"
#undef main
int main(void){ avr_main(); printf("%u %u\n", (unsigned)result_sum, (unsigned)result_crc); return 0; }
