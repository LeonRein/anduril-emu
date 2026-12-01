// Board model: Loneoceans Lume-X1-C (Hank Emisar/Noctigon Lume-X1-C, &hank-lume-x1-c)
// AVR32DD20, boost driver with 3 current-sense paths ("UDR"), DAC-controlled,
// aw2016 RGB aux LEDs, single-color button LED, e-switch.
// SPDX-License-Identifier: GPL-3.0-or-later

import { AVRDD } from '../mcu/avrdd.js';
import { AW2016 } from '../devices/aw2016.js';
import { loadFirmware } from '../avr/loader.js';

const VREF_MV = { 0: 1024, 1: 2048, 2: 4096, 3: 2500 };

// time-weighted average of a piecewise-constant signal
class Integrator {
  constructor() { this.value = 0; this.last = 0; this.acc = 0; this.start = 0; this.peak = 0; }
  set(v, now) {
    this.acc += this.value * (now - this.last);
    this.last = now;
    this.value = v;
    if (v > this.peak) this.peak = v;
  }
  take(now) {
    this.acc += this.value * (now - this.last);
    this.last = now;
    const dt = now - this.start;
    const avg = dt > 0 ? this.acc / dt : this.value;
    const peak = Math.max(this.peak, this.value);
    this.acc = 0; this.start = now; this.peak = this.value;
    return { avg, peak, now: this.value };
  }
}

export class LumeX1C {
  static info = {
    id: 'hank-lume-x1-c',
    name: 'Emisar/Noctigon Lume-X1-C',
    mcu: 'AVR32DD20',
    maxLumens: 3000,
  };

  constructor(firmwareBytes, opts = {}) {
    const fw = loadFirmware(firmwareBytes, 0x8000, 0x100);
    this.symbols = fw.symbols;
    this.funcByAddr = new Map();
    this.dataSyms = new Map();
    this.flashSyms = new Map();
    for (const s of fw.symbols) {
      if (s.kind === 'func') this.funcByAddr.set(s.addr, s.name);
      else if (s.kind === 'flash') this.flashSyms.set(s.name, s);
      else this.dataSyms.set(s.name, s);
    }
    this.flashUsed = fw.used;
    const eeprom = opts.eeprom || fw.eeprom;
    this.mcu = new AVRDD({ flash: fw.flash, eeprom });
    // the firmware is calibrated with VOLTAGE_SLOPE 1014 (of 1024) for this
    // hardware, i.e. the real ADC reads about 1% high; model that
    this.mcu.vddGain = 1024 / 1014;
    this.aw = new AW2016();
    this.mcu.i2cDevices[0x64] = this.aw;

    this.main = new Integrator();
    this.aux = [new Integrator(), new Integrator(), new Integrator()];
    this.btnLed = new Integrator();
    this.mainInfo = { path: 0, dac: 0, vref: 0, boost: false };

    this.mcu.on('io', () => this.updateOutputs());
    this.mcu.on('pins', () => this.updateOutputs());
    this.mcu.on('reset', () => {});

    // the e-switch has an external 100k pull-up
    this.buttonDown = false;
    this.mcu.setInput('D', 4, 1);
    this.setBattery(opts.battery ?? 4.0);
    this.setTemperature(opts.temperature ?? 25);
  }

  get time() { return this.mcu.now(); }

  setBattery(v) { this.mcu.vdd = v; }
  setTemperature(c) { this.mcu.tempC = c; }

  setButton(down) {
    if (down === this.buttonDown) return;
    this.buttonDown = down;
    this.mcu.setInput('D', 4, down ? 0 : 1);
  }

  run(seconds) { this.mcu.runUntil(this.mcu.now() + seconds); this.updateOutputs(); }
  runUntil(t) { this.mcu.runUntil(t); this.updateOutputs(); }

  // ---- outputs ----
  computeMain() {
    const m = this.mcu;
    const A = m.ports.A, C = m.ports.C;
    const boost = ((C.dir >> 1) & 1) && ((C.out >> 1) & 1);
    const dacOn = (m.dac.ctrla & 0x41) === 0x41;
    const code = (m.dac.data >> 6) & 0x3ff;
    const vref = VREF_MV[m.vrefDac & 7] ?? 1024;
    const pin = (b) => ((A.dir >> b) & 1) && ((A.out >> b) & 1);
    let path = 0;
    if (pin(5)) path = 3; else if (pin(6)) path = 2; else if (pin(7)) path = 1;
    this.mainInfo = { path, dac: code, vref, boost: !!boost };
    if (!boost || !dacOn || !path || !code) return 0;
    return LumeX1C.lumens(code, vref, path);
  }

  // light output for a DAC code, Vref (mV) and current-sense path
  static lumens(code, vrefMv, path) {
    // units = DAC voltage in mV; gains derived from the ramp tables
    // (dac-scale.py: high path = 96x low path; moon path: 0.1 lm at 2500 units)
    const units = code / 1023 * vrefMv;
    if (path === 3) return units * 96 / 80;
    if (path === 2) return units / 80;
    if (path === 1) return units / 25000;
    return 0;
  }

  // The firmware's own ramp, read from its tables: light output (main LED)
  // and aw2016 units (aux channels) for each ramp level 1..150.  Used to show
  // any output as a position on the ramp, so bars fill evenly while ramping.
  rampTables() {
    if (this._ramp !== undefined) return this._ramp;
    const t = (name) => this.flashSyms.get(name);
    const p1 = t('pwm1_levels'), p2 = t('pwm2_levels'), p3 = t('pwm3_levels');
    const f = this.mcu.flash;
    const u16 = (a, i) => f[a + 2 * i] | (f[a + 2 * i + 1] << 8);
    let main = null, aux = null;
    if (p1 && p2 && p1.size >= 300 && p2.size >= 150) {
      main = new Float64Array(151);
      for (let lvl = 1; lvl <= 150; lvl++) {
        // current-sense paths by level, as in this board's hwdef
        // (LED_PATH2_PIN_LEVEL_MIN = 6, LED_PATH3_PIN_LEVEL_MIN = 51)
        const path = lvl >= 51 ? 3 : lvl >= 6 ? 2 : 1;
        main[lvl] = LumeX1C.lumens(u16(p1.addr, lvl - 1), VREF_MV[f[p2.addr + lvl - 1] & 7] ?? 1024, path);
      }
    }
    if (p3 && p3.size >= 300) {
      aux = new Float64Array(151);
      for (let lvl = 1; lvl <= 150; lvl++) aux[lvl] = u16(p3.addr, lvl - 1);
    }
    this._ramp = { main, aux };
    return this._ramp;
  }

  // position on the ramp (0..150, fractional) for a value, given a table of
  // values per level; uses the highest level whose value doesn't exceed it
  static rampPosition(table, v) {
    if (!table || v <= 0) return 0;
    if (v <= table[1]) return v / table[1];
    for (let lvl = 2; lvl <= 150; lvl++) {
      if (v < table[lvl]) {
        const lo = table[lvl - 1], hi = table[lvl];
        return lvl - 1 + (hi > lo ? (v - lo) / (hi - lo) : 0);
      }
    }
    return 150;
  }

  computeButtonLed() {
    const A = this.mcu.ports.A;
    const out = (A.dir >> 4) & 1, val = (A.out >> 4) & 1, pull = A.pinctrl[4] & 0x08;
    if (out) return val ? 1 : 0;
    return pull ? 0.12 : 0;  // pull-up: low mode
  }

  updateOutputs() {
    const now = this.mcu.now();
    this.main.set(this.computeMain(), now);
    const cur = this.aw.currents(now);
    // aw2016 channels: LED1 = green, LED2 = red, LED3 = blue (hwdef AW_*_CH)
    this.aux[0].set(cur[1], now);
    this.aux[1].set(cur[0], now);
    this.aux[2].set(cur[2], now);
    this.btnLed.set(this.computeButtonLed(), now);
  }

  // averaged outputs since the last call
  takeOutputs() {
    this.updateOutputs();
    const now = this.mcu.now();
    const main = this.main.take(now);
    const aux = this.aux.map((x) => x.take(now));
    const btn = this.btnLed.take(now);
    // patterns change continuously, so use the current value when animating
    const pattern = [0, 1, 2].some((ch) => this.aw.active && (this.aw.reg[0x31 + ch] & 0x10));
    const cur = this.aw.currents(now);
    const rgb = pattern ? [cur[1], cur[0], cur[2]] : aux.map((a) => a.avg);
    return {
      time: now,
      mainLumens: main.avg, mainPeak: main.peak, mainNow: main.now,
      mainInfo: this.mainInfo,
      auxMilliamps: rgb,        // [red, green, blue]
      buttonLed: btn.avg,
      sleeping: this.mcu.cpu.sleeping,
      awActive: this.aw.active,
    };
  }

  // ---- debugging ----
  readVar(name, size = 1) {
    const s = this.dataSyms.get(name);
    if (!s) return undefined;
    let v = 0;
    for (let i = 0; i < size; i++) v |= this.mcu.readData(s.addr + i) << (8 * i);
    return v;
  }

  stateName() {
    const p = this.readVar('current_state', 2);
    if (p === undefined) return undefined;
    return this.funcByAddr.get(p * 2) || `0x${(p * 2).toString(16)}`;
  }

  eepromBytes() { return this.mcu.eeprom.slice(); }

  // Anduril's version string ("YYYY-MM-DD" + model number), if symbols exist
  versionString() {
    const s = this.flashSyms.get('version_number');
    if (!s) return undefined;
    let str = '';
    for (let i = 0; i < 40; i++) {
      const c = this.mcu.flash[s.addr + i];
      if (!c || c === 0xff) break;
      str += String.fromCharCode(c);
    }
    return str;
  }
}
