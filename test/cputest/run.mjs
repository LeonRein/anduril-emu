import { readFileSync } from 'node:fs';
import { AVRDD } from '../../src/mcu/avrdd.js';
import { loadFirmware } from '../../src/avr/loader.js';
for (const f of process.argv.slice(2)) {
  const fw = loadFirmware(readFileSync(f), 0x8000, 0x100);
  const m = new AVRDD({ flash: fw.flash });
  const sym = (n) => fw.symbols.find((s) => s.name === n).addr;
  const rd = (a, n) => { let v = 0; for (let i = 0; i < n; i++) v |= m.read(a + i) << (8 * i); return v >>> 0; };
  m.runUntil(5);
  console.log(f, 'done', rd(sym('done'), 1), 'sum', rd(sym('result_sum'), 4), 'crc', rd(sym('result_crc'), 2), m.cpu.haltReason, 'cycles', m.cpu.cycles);
}
