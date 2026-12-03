// Board models for loneoceans' "Lume" drivers with an AVR32DD20 and an aw2016
// RGB aux chip.  Both regulate the main LEDs with a DAC-set current through
// three current-sense paths ("UDR"), and have a single-color button LED and
// an e-switch:
//   - Lume-X1-C (Hank Emisar/Noctigon Lume-X1-C, &hank-lume-x1-c): boost driver
//   - Lume10 (FireFlies lights, &fireflies-lume10): buck driver plus a direct
//     drive FET which is used only for the top ramp level (turbo)
// SPDX-License-Identifier: GPL-3.0-or-later

import { AVRDD } from '../mcu/avrdd.js';
import { AW2016 } from '../devices/aw2016.js';
import { loadFirmware, functionsByAddress } from '../avr/loader.js';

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

const bit = (port, pin) => ((port.dir >> pin) & 1) && ((port.out >> pin) & 1);

export class LumeBoard {
  // subclasses set: static info = { id, name, model, mcu, unit, ... }
  //                 static hw = { enable: [port, pin], fet: [port, pin] | null,
  //                               buttonLed: [port, pin], highPathGain,
  //                               vddGain, unitsAtMax }

  constructor(firmwareBytes, opts = {}) {
    const fw = loadFirmware(firmwareBytes, 0x8000, 0x100);
    this.symbols = fw.symbols;
    this.funcByAddr = functionsByAddress(fw.symbols);
    this.dataSyms = new Map();
    this.flashSyms = new Map();
    for (const s of fw.symbols) {
      if (s.kind === 'func') continue;
      else if (s.kind === 'flash') this.flashSyms.set(s.name, s);
      else this.dataSyms.set(s.name, s);
    }
    this.flashUsed = fw.used;
    this.hw = this.constructor.hw;
    this.info = this.constructor.info;
    const eeprom = opts.eeprom || fw.eeprom;
    this.mcu = new AVRDD({ flash: fw.flash, eeprom });
    this.mcu.vddGain = this.hw.vddGain;
    this.aw = new AW2016();
    this.mcu.i2cDevices[0x64] = this.aw;

    this.main = new Integrator();
    this.aux = [new Integrator(), new Integrator(), new Integrator()];
    this.btnLed = new Integrator();
    this.mainInfo = { path: 0, dac: 0, vref: 0, enabled: false, fet: false };

    this.mcu.on('io', () => this.updateOutputs());
    this.mcu.on('pins', () => this.updateOutputs());

    // the e-switch has an external pull-up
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

  // ---- main LED ----
  // "units": DAC voltage in mV times the gain of the current-sense path,
  // relative to path 2 (gains implied by the ramp tables, see dac-scale.py:
  // path 3 = highPathGain x path 2; path 1: 2500 units = 0.1 / 0.2 of the
  // first path 2 level, which is 1/80 per unit)
  unitsFor(code, vrefMv, path) {
    const u = code / 1023 * vrefMv;
    if (path === 3) return u * this.hw.highPathGain;
    if (path === 2) return u;
    if (path === 1) return u * 80 / 25000;
    return 0;
  }

  // main LED output in the board's display unit (lm or % of max)
  outputFor(units) { return units * this.info.unitScale; }

  computeMain() {
    const m = this.mcu, P = m.ports;
    const [ep, epin] = this.hw.enable;
    const enabled = !!bit(P[ep], epin);
    const fet = this.hw.fet ? !!bit(P[this.hw.fet[0]], this.hw.fet[1]) : false;
    const dacOn = (m.dac.ctrla & 0x41) === 0x41;
    const code = (m.dac.data >> 6) & 0x3ff;
    const vref = VREF_MV[m.vrefDac & 7] ?? 1024;
    let path = 0;
    if (bit(P.A, 5)) path = 3; else if (bit(P.A, 6)) path = 2; else if (bit(P.A, 7)) path = 1;
    this.mainInfo = { path, dac: code, vref, enabled, fet };
    if (fet) return this.outputFor(this.hw.unitsAtMax) * this.hw.fetFactor;
    if (!enabled || !dacOn || !path || !code) return 0;
    return this.outputFor(this.unitsFor(code, vref, path));
  }

  computeButtonLed() {
    const [pn, pin] = this.hw.buttonLed;
    const p = this.mcu.ports[pn];
    const out = (p.dir >> pin) & 1, val = (p.out >> pin) & 1, pull = p.pinctrl[pin] & 0x08;
    if (out) return val ? 1 : 0;
    return pull ? 0.12 : 0;  // input with pull-up: "low"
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
      mainOutput: main.avg, mainPeak: main.peak, mainNow: main.now,
      mainInfo: this.mainInfo,
      auxMilliamps: rgb,        // [red, green, blue]
      buttonLed: btn.avg,
      sleeping: this.mcu.cpu.sleeping,
      awActive: this.aw.active,
    };
  }

  // The firmware's own ramp, read from its tables: main LED output and aw2016
  // units (aux channels) for each ramp level 1..150.  Used to show any output
  // as a position on the ramp, so bars fill evenly while ramping.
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
        if (this.hw.fetLevel && lvl >= this.hw.fetLevel) {
          main[lvl] = this.outputFor(this.hw.unitsAtMax) * this.hw.fetFactor;
          continue;
        }
        // current-sense paths by level, as in the hwdef
        // (LED_PATH2_PIN_LEVEL_MIN = 6, LED_PATH3_PIN_LEVEL_MIN = 51)
        const path = lvl >= 51 ? 3 : lvl >= 6 ? 2 : 1;
        main[lvl] = this.outputFor(this.unitsFor(u16(p1.addr, lvl - 1), VREF_MV[f[p2.addr + lvl - 1] & 7] ?? 1024, path));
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
  // values per level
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

  // Anduril's version string (model number, date or git hash), if symbols exist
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

export class LumeX1C extends LumeBoard {
  static info = {
    id: 'hank-lume-x1-c',
    name: 'Emisar / Noctigon Lume-X1-C',
    driver: 'Lume-X1-C (boost)',
    model: '0283',
    mcu: 'AVR32DD20',
    unit: 'lm',
    unitScale: 1 / 80,   // lumens per unit (ramp tables: 3000 lm at the top)
    outputLabel: 'light output',
  };
  static hw = {
    enable: ['C', 1],      // boost and amplifier enable
    enableName: 'Boost',
    fet: null,
    buttonLed: ['A', 4],
    highPathGain: 96,      // dac-scale.py: 240000 / 2500
    unitsAtMax: 2500 * 96,
    // the firmware is calibrated with VOLTAGE_SLOPE 1014 (of 1024) for this
    // hardware, i.e. the real ADC reads about 1% high; model that
    vddGain: 1024 / 1014,
  };
}

export class Lume10 extends LumeBoard {
  static info = {
    id: 'fireflies-lume10',
    name: 'FireFlies E12 Eclipse (Lume10)',
    driver: 'Lume10 (buck + FET)',
    model: '0453',
    mcu: 'AVR32DD20',
    unit: '%',
    // no lumen rating is known for each FireFlies light with this driver,
    // so show the output relative to the highest regulated level (149)
    unitScale: 100 / (2500 * 132),
    outputLabel: 'output, % of the highest regulated level',
  };
  static hw = {
    enable: ['A', 4],      // buck and amplifier enable
    enableName: 'Buck',
    fet: ['A', 0],         // direct drive FET, on/off only, level 150 only
    fetLevel: 150,
    // the FET output depends on the LEDs and the battery; it is shown as
    // "FET" and placed just above the top regulated level on the bars
    fetFactor: 1.0001,
    buttonLed: ['D', 5],
    highPathGain: 132,     // dac-scale.py: 330000 / 2500 (hw/fireflies/lume10/anduril.h)
    unitsAtMax: 2500 * 132,
    vddGain: 1,            // VOLTAGE_SLOPE 1024
  };
}

export const BOARDS = [Lume10, LumeX1C];

// pick the board for a firmware by its model number (the first 4 digits of
// Anduril's version string), if it is known
export function boardForModel(version) {
  if (!version) return null;
  const model = version.slice(0, 4);
  return BOARDS.find((b) => b.info.model === model) || null;
}
