// CPU core self-test: test/cputest/alu.c compiled for AVR32DD20 (-Os and -O2)
// must compute the same results as a native build of the same code.
// (expected values from: gcc -O1 -o native test/cputest/native.c && ./native)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AVRDD } from '../src/mcu/avrdd.js';
import { loadFirmware } from '../src/avr/loader.js';

const EXPECTED = { sum: 252532, crc: 54857 };

for (const name of ['alu.elf', 'alu-o2.elf']) {
  test(`integer arithmetic matches native build (${name})`, () => {
    const fw = loadFirmware(readFileSync(new URL(`./cputest/${name}`, import.meta.url)), 0x8000, 0x100);
    const m = new AVRDD({ flash: fw.flash });
    const sym = (n) => fw.symbols.find((s) => s.name === n).addr;
    const rd = (a, n) => { let v = 0; for (let i = 0; i < n; i++) v |= m.read(a + i) << (8 * i); return v >>> 0; };
    m.runUntil(3);
    assert.equal(m.cpu.haltReason, '');
    assert.equal(rd(sym('done'), 1), 1);
    assert.equal(rd(sym('result_sum'), 4), EXPECTED.sum);
    assert.equal(rd(sym('result_crc'), 2), EXPECTED.crc);
  });
}
