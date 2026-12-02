// Behavior tests: run the real Anduril firmware for &hank-lume-x1-c
// usage: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LumeX1C, Lume10 } from '../src/boards/lume.js';

const FW = readFileSync(new URL('../firmware/anduril.hank-lume-x1-c.elf', import.meta.url));

function boot(opts) {
  const b = new LumeX1C(FW, opts);
  b.run(6);  // boot blink + voltage display, then standby
  b.takeOutputs();
  return b;
}
function click(b, n = 1, holdLast = 0) {
  for (let i = 0; i < n; i++) {
    b.setButton(true);
    b.run(i === n - 1 && holdLast ? holdLast : 0.05);
    b.setButton(false);
    if (i < n - 1) b.run(0.08);
  }
}
const lm = (b) => b.takeOutputs().mainNow;

test('boots, blinks once, shows battery color, then sleeps', () => {
  const b = new LumeX1C(FW);
  b.run(0.1);
  const o = b.takeOutputs();
  assert.ok(o.mainPeak > 0.5, 'power-on blink');
  b.run(1.5);
  const aux = b.takeOutputs().auxMilliamps;
  assert.ok(aux[2] > 0.3 && aux[0] < 0.05, `4.0 V shows blue-ish, got ${aux}`);
  b.run(5);
  assert.equal(b.stateName(), 'off_state');
  assert.ok(b.mcu.cpu.sleeping);
});

test('1C turns on at the memorized level, 1C turns off', () => {
  const b = boot();
  click(b); b.run(0.8);
  assert.equal(b.stateName(), 'steady_state');
  assert.equal(b.readVar('actual_level'), 50);
  assert.ok(lm(b) > 10);
  click(b); b.run(1.5);
  assert.equal(b.readVar('actual_level'), 0);
  assert.equal(lm(b), 0);
});

test('hold ramps up, 2C goes to the (simple UI) ceiling and back', () => {
  const b = boot();
  click(b); b.run(0.8);
  b.setButton(true); b.run(0.8); b.setButton(false); b.run(0.5);
  const lvl = b.readVar('actual_level');
  assert.ok(lvl > 60 && lvl < 110, `ramped to ${lvl}`);
  click(b, 2); b.run(0.8);
  assert.equal(b.readVar('actual_level'), 110);
  click(b, 2); b.run(0.8);
  assert.equal(b.readVar('actual_level'), lvl);
});

test('3C from off: battery check blinks the voltage digits', () => {
  // (3.70 V would read as 3.6999 and blink "3.69", like on real hardware)
  const b = boot({ battery: 3.72 });
  click(b, 3);
  // record blink start times, then group them into digits
  const starts = [];
  let on = false;
  for (let i = 0; i < 1100; i++) {
    b.run(0.01);
    const o = b.takeOutputs();
    const now = o.mainNow > 0;
    if (now && !on) starts.push(o.time);
    on = now;
    if (i === 100) assert.equal(b.stateName(), 'battcheck_state');
  }
  assert.equal(b.readVar('voltage'), 186, '3.72 V = 186 (voltage * 50)');
  const digits = [];
  let n = 0;
  for (let i = 1; i < starts.length; i++) {  // the first blink is the "start" blink
    n++;
    if (i === starts.length - 1 || starts[i + 1] - starts[i] > 0.7) { digits.push(n); n = 0; }
  }
  assert.deepEqual(digits.slice(0, 2), [3, 7]);  // "3.7" (then "2")
});

test('4C locks, moon in lockout on hold, 4C unlocks', () => {
  const b = boot();
  click(b, 4); b.run(6);  // (lockout shows the voltage first)
  assert.equal(b.stateName(), 'lockout_state');
  b.setButton(true); b.run(0.3);
  const moon = b.takeOutputs().mainNow;
  b.setButton(false); b.run(0.5);
  assert.ok(moon > 0 && moon < 5, `lockout moon ${moon} lm`);
  click(b, 4); b.run(1);
  assert.equal(b.stateName(), 'steady_state');
});

test('10H toggles Advanced UI, which survives a battery change', () => {
  const b = boot();
  click(b, 10, 1.2); b.run(2);
  const b2 = boot({ eeprom: b.eepromBytes() });
  click(b2, 2); b2.run(0.8);
  assert.equal(b2.readVar('actual_level'), 130, 'advanced UI ceiling');
});

test('low battery: light steps down / refuses turbo', () => {
  const b = boot({ battery: 2.75 });
  click(b, 2); b.run(3);
  assert.ok(b.readVar('actual_level') < 110, `level ${b.readVar('actual_level')}`);
});

test('channel menu (9H): enable aux red, then 3C switches channels', async () => {
  const { AndurilInspector } = await import('../src/anduril.js');
  const b = boot();
  const ins = new AndurilInspector(b);
  click(b, 10, 1.2); b.run(2);   // advanced UI
  click(b); b.run(1);            // on
  assert.equal(ins.channelsEnabled(), 0b1);
  click(b, 9, 3.4);              // 9H, hold until item 3 (aux red)
  let m = ins.menu(b.time, false);
  assert.equal(m.title, 'Channel modes');
  assert.equal(m.step, 3);
  b.run(1);
  m = ins.menu(b.time, false);
  assert.equal(m.phase, 'entry');
  click(b); b.run(4);            // one click = enable
  assert.equal(ins.menu(b.time, false), null);
  assert.equal(ins.channelsEnabled(), 0b101);
  click(b, 3); b.run(1);
  assert.equal(b.readVar('channel_mode'), 2);
});

test('ramp tables from the firmware map output back to ramp levels', () => {
  const b = boot();
  const { main, aux } = b.rampTables();
  assert.ok(main && aux);
  for (let lvl = 2; lvl <= 150; lvl++) assert.ok(main[lvl] >= main[lvl - 1], `main ramp monotonic at ${lvl}`);
  click(b); b.run(0.8);  // on at level 50
  const pos = LumeX1C.rampPosition(main, b.takeOutputs().mainNow);
  assert.ok(Math.abs(pos - 50) < 0.5, `level 50 -> position ${pos}`);
  assert.equal(aux[150], 1530);
});

// ---- FireFlies Lume10 (E12 Eclipse etc.) ----
const FW10 = readFileSync(new URL('../firmware/anduril.fireflies-lume10.elf', import.meta.url));
function boot10(opts) {
  const b = new Lume10(FW10, opts);
  b.run(6);
  b.takeOutputs();
  return b;
}

test('lume10: battery check digits all come from one voltage reading', () => {
  // At exactly 4.00 V the reading flips between 3.99 and 4.00 V. The light
  // must blink "3.99" or "4.00", never a mix like "3.90" (it used to read the
  // voltage again for the last digit, a few seconds after the first ones).
  // 3+9+9 = 21 blinks, 4+0+0 = 4+1+1 = 6 blinks; "3.90" would be 13.
  for (const wait of [20, 40]) {  // waits that blinked "3.90" before the fix
    const b = new Lume10(FW10, { battery: 4.0 });
    b.run(wait);
    b.takeOutputs();
    // (60 ms presses: with very short ones the light can still be fading out
    //  from the clicks when battery check starts, which cancels the readout)
    for (let i = 0; i < 3; i++) { b.setButton(true); b.run(0.06); b.setButton(false); if (i < 2) b.run(0.09); }
    let on = false, blinks = 0;
    for (let i = 0; i < 1800; i++) {
      b.run(0.01);
      const lit = b.takeOutputs().mainPeak > 0;
      if (b.stateName() !== 'battcheck_state') { if (i > 100) break; continue; }
      if (lit && !on) blinks++;
      on = lit;
    }
    assert.ok(blinks === 21 || blinks === 6, `after ${wait} s: ${blinks} blinks`);
  }
});

test('lume10: battery check after very quick 3C still blinks the voltage', () => {
  // With Smooth Steps, the light is still fading out from the clicks when
  // 3C completes. Batt Check used to start with every delay already
  // aborted, skip its readout and (Simple UI) turn off right away.
  for (const press of [0.02, 0.03, 0.04]) {
    const b = boot10({ battery: 4.0 });
    for (let i = 0; i < 3; i++) { b.setButton(true); b.run(press); b.setButton(false); if (i < 2) b.run(0.09); }
    let on = false, blinks = 0, seen = false;
    for (let i = 0; i < 1500; i++) {
      b.run(0.01);
      const lit = b.takeOutputs().mainPeak > 0;
      if (b.stateName() === 'battcheck_state') { seen = true; if (lit && !on) blinks++; on = lit; }
      else if (seen) break;
    }
    assert.ok(seen && blinks >= 6, `${press * 1000} ms presses: ${blinks} blinks`);
  }
});

test('lume10: boots, 1C on at level 70 on the buck path 3, button LED lit', () => {
  const b = boot10();
  assert.match(b.versionString(), /^0453/);
  assert.equal(b.stateName(), 'off_state');
  click(b); b.run(1);
  assert.equal(b.readVar('actual_level'), 70);
  const o = b.takeOutputs();
  assert.ok(o.mainNow > 1 && o.mainNow < 10, `output ${o.mainNow} %`);
  assert.equal(o.mainInfo.path, 3);
  assert.equal(o.mainInfo.enabled, true);
  assert.equal(o.mainInfo.fet, false);
});

test('lume10: turbo (level 150) uses only the FET, buck off', () => {
  const b = boot10();
  click(b, 10, 1.2); b.run(2);     // advanced UI
  click(b, 2); b.run(1);           // ceiling
  assert.equal(b.readVar('actual_level'), 130);
  click(b, 2); b.run(1);           // turbo
  assert.equal(b.readVar('actual_level'), 150);
  const o = b.takeOutputs();
  assert.equal(o.mainInfo.fet, true);
  assert.equal(o.mainInfo.enabled, false);
});

test('lume10: ramp is smooth across the current-sense paths', () => {
  const b = boot10();
  const { main } = b.rampTables();
  for (let lvl = 7; lvl <= 149; lvl++) {
    const r = main[lvl] / main[lvl - 1];
    assert.ok(r > 1 && r < 1.3, `step ${lvl - 1} -> ${lvl}: x${r.toFixed(3)}`);
  }
});
