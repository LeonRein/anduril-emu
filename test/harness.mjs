import { readFileSync } from 'node:fs';
import { LumeX1C } from '../src/boards/lume-x1-c.js';
export function boot(opts) {
  const fw = readFileSync(new URL('../firmware/anduril.hank-lume-x1-c.elf', import.meta.url));
  const b = new LumeX1C(fw, opts);
  b.run(3);  // boot + POVD
  b.takeOutputs();
  return b;
}
export function click(b, n = 1, holdLast = 0) {
  for (let i = 0; i < n; i++) {
    b.setButton(true);
    b.run(i === n - 1 && holdLast ? holdLast : 0.05);
    b.setButton(false);
    if (i < n - 1) b.run(0.08);
  }
}
export function settle(b, s = 1) { b.run(s); return b.takeOutputs(); }
export function show(b, label) {
  const o = b.takeOutputs();
  console.log(label.padEnd(28), 'state', String(b.stateName()).padEnd(22), 'act', b.readVar('actual_level'), 'mem', b.readVar('memorized_level'),
    'ch', b.readVar('channel_mode'), 'lm', o.mainNow.toFixed(1).padStart(7), 'path', o.mainInfo.path, 'aux', o.auxMilliamps.map(x=>x.toFixed(2)).join('/'), 'sleep', o.sleeping);
  return o;
}
