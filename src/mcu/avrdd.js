// AVR DD (AVR32DD20) microcontroller model: memory map, peripherals, timing
// Only the peripherals Anduril uses are modeled in detail; the rest of the
// I/O space behaves like plain registers.
// SPDX-License-Identifier: GPL-3.0-or-later

import { AVRCore } from '../avr/core.js';

// ---- register addresses (from Microchip's ioavr32dd20.h) ----
const CCP = 0x34;
const RSTCTRL = 0x40, SLPCTRL = 0x50, CLKCTRL = 0x60, BOD = 0xa0, VREF = 0xb0;
const WDT = 0x100, CPUINT = 0x110, RTC = 0x140;
const ADC0 = 0x600, DAC0 = 0x6a0, TWI0 = 0x900;
const NVMCTRL = 0x1000, FUSE = 0x1050, USERROW = 0x1080, SIGROW = 0x1100;
const EEPROM_START = 0x1400;

// interrupt vectors
export const VEC = {
  RTC_PIT: 6, PORTA: 8, TWI0_TWIM: 19, PORTD: 24, ADC0_RESRDY: 26, PORTC: 29,
};

const FRQSEL_HZ = { 0: 1e6, 1: 2e6, 2: 3e6, 3: 4e6, 5: 8e6, 6: 12e6, 7: 16e6, 8: 20e6, 9: 24e6 };
const PDIV = { 0: 2, 1: 4, 2: 8, 3: 16, 4: 32, 5: 64, 8: 6, 9: 10, 10: 12, 11: 24, 12: 48 };
const ADC_PRESC = [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32, 40, 48, 56, 64];
const VREF_VOLTS = { 0: 1.024, 1: 2.048, 2: 4.096, 3: 2.5 };

// a simple deterministic PRNG for ADC noise
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Port {
  constructor(mcu, name, base, vbase, vec) {
    this.mcu = mcu; this.name = name; this.base = base; this.vbase = vbase; this.vec = vec;
    this.ext = new Array(8).fill(undefined);  // external drive per pin: 0, 1, or undefined
    this.reset();
  }
  reset() {
    this.dir = 0; this.out = 0; this.intflags = 0;
    this.pinctrl = new Uint8Array(8);
    this.portctrl = 0; this.pinconfig = 0;
    this.lastIn = this.computeIn();
  }
  pinLevel(i) {
    // actual voltage level on the pin
    if ((this.dir >> i) & 1) return (this.out >> i) & 1;
    if (this.ext[i] !== undefined) return this.ext[i];
    if (this.pinctrl[i] & 0x08) return 1;  // pull-up
    return 0;
  }
  computeIn() {
    let v = 0;
    for (let i = 0; i < 8; i++) {
      let b = this.pinLevel(i);
      if (this.pinctrl[i] & 0x80) b ^= 1;  // INVEN
      v |= b << i;
    }
    return v;
  }
  update() {
    // re-evaluate inputs, detect edges, notify the board
    const nv = this.computeIn();
    const changed = nv ^ this.lastIn;
    for (let i = 0; i < 8; i++) {
      const isc = this.pinctrl[i] & 0x07;
      const bit = 1 << i;
      const level = (nv >> i) & 1;
      if (isc === 1 && (changed & bit)) this.intflags |= bit;           // both edges
      else if (isc === 2 && (changed & bit) && level) this.intflags |= bit;   // rising
      else if (isc === 3 && (changed & bit) && !level) this.intflags |= bit;  // falling
      else if (isc === 5 && !level) this.intflags |= bit;                // low level
    }
    this.lastIn = nv;
    this.mcu.irqChanged();
  }
  read(off) {
    switch (off) {
      case 0x0: case 0x1: case 0x2: case 0x3: return this.dir;
      case 0x4: case 0x5: case 0x6: case 0x7: return this.out;
      case 0x8: return this.computeIn();
      case 0x9: return this.intflags;
      case 0xa: return this.portctrl;
      case 0xb: return this.pinconfig;
    }
    if (off >= 0x10 && off < 0x18) return this.pinctrl[off - 0x10];
    return 0;
  }
  write(off, v) {
    switch (off) {
      case 0x0: this.dir = v; break;
      case 0x1: this.dir |= v; break;
      case 0x2: this.dir &= ~v; break;
      case 0x3: this.dir ^= v; break;
      case 0x4: this.out = v; break;
      case 0x5: this.out |= v; break;
      case 0x6: this.out &= ~v; break;
      case 0x7: case 0x8: this.out ^= v; break;
      case 0x9: this.intflags &= ~v; break;
      case 0xa: this.portctrl = v; break;
      case 0xb: this.pinconfig = v; break;
      case 0xc: for (let i = 0; i < 8; i++) if (v & (1 << i)) this.pinctrl[i] = this.pinconfig; break;
      case 0xd: for (let i = 0; i < 8; i++) if (v & (1 << i)) this.pinctrl[i] |= this.pinconfig; break;
      case 0xe: for (let i = 0; i < 8; i++) if (v & (1 << i)) this.pinctrl[i] &= ~this.pinconfig; break;
      default:
        if (off >= 0x10 && off < 0x18) this.pinctrl[off - 0x10] = v;
    }
    this.dir &= 0xff; this.out &= 0xff;
    this.update();
    this.mcu.pinsChanged(this);
  }
  vread(off) {
    switch (off) {
      case 0: return this.dir;
      case 1: return this.out;
      case 2: return this.computeIn();
      case 3: return this.intflags;
    }
    return 0;
  }
  vwrite(off, v) {
    switch (off) {
      case 0: return this.write(0x0, v);
      case 1: return this.write(0x4, v);
      case 2: return this.write(0x8, v);  // writing IN toggles OUT
      case 3: return this.write(0x9, v);
    }
  }
}

export class AVRDD {
  // opts: { flash: Uint8Array, eeprom: Uint8Array|null, ports: ['A','C','D'] }
  constructor(opts) {
    this.flashSize = 0x8000;
    this.sramStart = 0x7000;
    this.sramSize = 0x1000;
    this.eepromSize = 0x100;
    this.flash = new Uint8Array(this.flashSize).fill(0xff);
    this.flash.set(opts.flash.subarray(0, this.flashSize));
    this.sram = new Uint8Array(this.sramSize);
    this.eeprom = new Uint8Array(this.eepromSize).fill(0xff);
    if (opts.eeprom) this.eeprom.set(opts.eeprom.subarray(0, this.eepromSize));
    this.io = new Uint8Array(0x1100);
    this.rand = mulberry32(12345);

    // external analog inputs (set by the board)
    this.vdd = 4.0;          // volts
    this.vddGain = 1;        // board-specific ADC error (calibrated out by the firmware)
    this.tempC = 25;         // degrees C
    this.tempSlope = 0x0280; // SIGROW.TEMPSENSE0 (made-up but plausible)
    this.tempOffset = 0x0c00;// SIGROW.TEMPSENSE1

    this.ports = {
      A: new Port(this, 'A', 0x400, 0x00, VEC.PORTA),
      C: new Port(this, 'C', 0x440, 0x08, VEC.PORTC),
      D: new Port(this, 'D', 0x460, 0x0c, VEC.PORTD),
    };
    this.portByBase = {};
    for (const p of Object.values(this.ports)) this.portByBase[p.base] = p;
    this.portByVBase = {};
    for (const p of Object.values(this.ports)) this.portByVBase[p.vbase] = p;

    this.i2cDevices = {};   // 7-bit address -> device
    this.listeners = { pins: [], io: [], eeprom: [], reset: [] };

    const mcu = this;
    this.cpu = new AVRCore(this.flash, {
      read: (a) => mcu.read(a),
      write: (a, v) => mcu.write(a, v),
    });
    this.cpu.onSleep = () => this.enterSleep();
    this.cpu.onWdr = () => this.wdtReset();
    this.cpu.pendingIrq = () => this.pendingIrq();

    this.time = 0;            // seconds since power-on
    this.events = [];         // { t, fn, tag }
    this.powerOnReset();
  }

  on(kind, fn) { this.listeners[kind].push(fn); }

  // ---------- reset ----------
  powerOnReset() { this.doReset(0x01); }

  doReset(flags) {
    if (this.freq) this.rebase();
    const t = this.time || 0;
    this.cpu.reset();
    this.time = t; this.timeBase = t; this.cycleBase = 0; this.freq = 0;
    this.pendingReset = false;
    this.cpu.sp = this.sramStart + this.sramSize - 1;
    this.io.fill(0);
    this.events = [];
    for (const p of Object.values(this.ports)) p.reset();
    this.rstfr = flags;
    // clock: OSCHF at 4 MHz, no prescaler
    this.oschfctrla = 0x03 << 2;
    this.mclkctrlb = 0;
    this.updateFreq();
    this.slpctrl = 0;
    // RTC / PIT
    this.pitctrla = 0; this.pitintctrl = 0; this.pitintflags = 0;
    // ADC
    this.adc = { ctrla: 0, ctrlb: 0, ctrlc: 0, ctrld: 0, sampctrl: 0, muxpos: 0, intctrl: 0,
                 intflags: 0, res: 0, running: false, paused: false };
    this.vrefAdc = 0; this.vrefDac = 0;
    this.dac = { ctrla: 0, data: 0 };
    // TWI host
    this.twi = { mctrla: 0, mctrlb: 0, mstatus: 0, mbaud: 0, maddr: 0, mdata: 0,
                 device: null, reading: false, busy: false };
    // NVM
    this.nvmCmd = 0; this.eeBusyUntil = 0;
    // WDT
    this.wdtCtrla = 0;
    for (const fn of this.listeners.reset) fn(flags);
    for (const p of Object.values(this.ports)) p.update();
  }

  // ---------- timing ----------
  updateFreq() {
    const base = FRQSEL_HZ[(this.oschfctrla >> 2) & 0xf] || 4e6;
    const div = (this.mclkctrlb & 1) ? (PDIV[(this.mclkctrlb >> 1) & 0xf] || 2) : 1;
    const f = base / div;
    if (f !== this.freq) {
      this.rebase();
      this.freq = f;
    }
  }

  rebase() {
    // update this.time from CPU cycles, and reset the cycle base
    if (this.freq) this.time = this.timeBase + (this.cpu.cycles - this.cycleBase) / this.freq;
    this.timeBase = this.time;
    this.cycleBase = this.cpu.cycles;
  }

  now() {
    return this.timeBase + (this.cpu.cycles - this.cycleBase) / this.freq;
  }

  schedule(dt, fn, tag) {
    const t = this.now() + dt;
    this.events.push({ t, fn, tag });
    this.cpu.breakOut = true;  // re-evaluate the next event time
    return t;
  }

  cancel(tag) { this.events = this.events.filter((e) => e.tag !== tag); }

  // run the machine until absolute time 'until' (seconds)
  runUntil(until) {
    let guard = 0;
    while (true) {
      if (this.cpu.halted) { this.time = until; this.timeBase = until; this.cycleBase = this.cpu.cycles; return; }
      // fire due events
      let next = until;
      const t = this.now();
      for (let i = 0; i < this.events.length; i++) {
        const e = this.events[i];
        if (e.t <= t) {
          this.events.splice(i, 1); i--;
          e.fn(e.t);
        }
      }
      for (const e of this.events) if (e.t < next) next = e.t;
      if (t >= until) break;

      if (this.cpu.sleeping) {
        if (this.pendingIrq()) { this.wake(); continue; }
        // advance time without running the CPU
        this.time = next; this.timeBase = next; this.cycleBase = this.cpu.cycles;
        continue;
      }
      const limit = this.cycleBase + Math.ceil((next - this.timeBase) * this.freq);
      const res = this.cpu.run(Math.max(limit, this.cpu.cycles + 1));
      if (this.pendingReset) this.doReset(0x10);
      if (res === 'halt') console.warn('CPU halted:', this.cpu.haltReason);
      if (++guard > 1e8) throw new Error('runUntil: too many iterations');
    }
    this.rebase();
  }

  // ---------- interrupts ----------
  pendingIrq() {
    // lowest vector number = highest priority
    if (this.pitintflags & this.pitintctrl & 1) return VEC.RTC_PIT;
    if (this.ports.A.intflags) return VEC.PORTA;
    if (this.twiIrq()) return VEC.TWI0_TWIM;
    if (this.ports.D.intflags) return VEC.PORTD;
    if (this.adc.intflags & this.adc.intctrl & 1) return VEC.ADC0_RESRDY;
    if (this.ports.C.intflags) return VEC.PORTC;
    return 0;
  }

  twiIrq() {
    const t = this.twi;
    return ((t.mstatus & 0x80) && (t.mctrla & 0x80)) || ((t.mstatus & 0x40) && (t.mctrla & 0x40));
  }

  irqChanged() {
    if (this.cpu.sleeping && this.pendingIrq()) this.wake();
    this.cpu.breakOut = true;
  }

  sleepMode() { return (this.slpctrl >> 1) & 3; }  // 0 idle, 1 standby, 2 power-down

  enterSleep() {
    if (!(this.slpctrl & 1)) return false;
    this.rebase();
    this.sleepingSince = this.time;
    // ADC keeps running in idle, or in standby with RUNSTBY
    if (this.adc.running && !this.adcRunsInSleep()) { this.adc.paused = true; this.cancel('adc'); }
    return true;
  }

  adcRunsInSleep() {
    const m = this.sleepMode();
    return m === 0 || (m === 1 && (this.adc.ctrla & 0x80));
  }

  wake() {
    if (!this.cpu.sleeping) return;
    this.rebase();
    this.cpu.sleeping = false;
    if (this.adc.paused) { this.adc.paused = false; this.adcScheduleNext(true); }
  }

  // ---------- memory bus ----------
  read(a) {
    if (a >= 0x8000) return this.flash[a - 0x8000];
    if (a >= this.sramStart) return a < this.sramStart + this.sramSize ? this.sram[a - this.sramStart] : 0;
    if (a >= EEPROM_START) return a < EEPROM_START + this.eepromSize ? this.eeprom[a - EEPROM_START] : 0xff;
    if (a < 0x20) {  // virtual ports
      const vb = a & 0x1c;
      const p = this.portByVBase[vb];
      if (p) return p.vread(a & 3);
      return this.io[a];
    }
    if (a >= 0x400 && a < 0x480) {
      const p = this.portByBase[a & 0x7e0];
      if (p) return p.read(a & 0x1f);
      return 0;
    }
    return this.ioRead(a);
  }

  write(a, v) {
    v &= 0xff;
    if (a >= 0x8000) return;  // flash is read-only here
    if (a >= this.sramStart) { if (a < this.sramStart + this.sramSize) this.sram[a - this.sramStart] = v; return; }
    if (a >= EEPROM_START) { this.eepromWrite(a - EEPROM_START, v); return; }
    if (a < 0x20) {
      const p = this.portByVBase[a & 0x1c];
      if (p) { p.vwrite(a & 3, v); return; }
      this.io[a] = v; return;
    }
    if (a >= 0x400 && a < 0x480) {
      const p = this.portByBase[a & 0x7e0];
      if (p) p.write(a & 0x1f, v);
      return;
    }
    this.ioWrite(a, v);
    for (const fn of this.listeners.io) fn(a, v);
  }

  ioRead(a) {
    switch (a) {
      case RSTCTRL: return this.rstfr;
      case SLPCTRL: return this.slpctrl;
      case CLKCTRL + 0x01: return this.mclkctrlb;
      case CLKCTRL + 0x05: return 0x02;  // MCLKSTATUS: OSCHF stable, no switch pending
      case CLKCTRL + 0x08: return this.oschfctrla;
      case VREF + 0x0: return this.vrefAdc;
      case VREF + 0x2: return this.vrefDac;
      case WDT + 0x0: return this.wdtCtrla;
      case WDT + 0x1: return 0;  // STATUS: not busy
      case CPUINT + 0x1: return this.cpu.inIsr & 3;
      case RTC + 0x01: return 0;   // RTC.STATUS: not busy
      case RTC + 0x10: return this.pitctrla;
      case RTC + 0x11: return 0;   // PITSTATUS: not busy
      case RTC + 0x12: return this.pitintctrl;
      case RTC + 0x13: return this.pitintflags;
      case ADC0 + 0x0: return this.adc.ctrla;
      case ADC0 + 0x1: return this.adc.ctrlb;
      case ADC0 + 0x2: return this.adc.ctrlc;
      case ADC0 + 0x3: return this.adc.ctrld;
      case ADC0 + 0x5: return this.adc.sampctrl;
      case ADC0 + 0x8: return this.adc.muxpos;
      case ADC0 + 0xa: return this.adc.running ? 1 : 0;
      case ADC0 + 0xc: return this.adc.intctrl;
      case ADC0 + 0xd: return this.adc.intflags;
      case ADC0 + 0x10: return this.adc.res & 0xff;
      case ADC0 + 0x11: {
        // reading RESH doesn't clear the flag; RESL read happens first normally
        return (this.adc.res >> 8) & 0xff;
      }
      case DAC0 + 0x0: return this.dac.ctrla;
      case DAC0 + 0x2: return this.dac.data & 0xff;
      case DAC0 + 0x3: return (this.dac.data >> 8) & 0xff;
      case TWI0 + 0x3: return this.twi.mctrla;
      case TWI0 + 0x4: return this.twi.mctrlb;
      case TWI0 + 0x5: return this.twi.mstatus;
      case TWI0 + 0x6: return this.twi.mbaud;
      case TWI0 + 0x7: return this.twi.maddr;
      case TWI0 + 0x8: return this.twiReadData();
      case NVMCTRL + 0x0: return this.nvmCmd;
      case NVMCTRL + 0x2: return (this.now() < this.eeBusyUntil) ? 0x02 : 0;
      case SIGROW + 0x0: return 0x1e;
      case SIGROW + 0x1: return 0x95;
      case SIGROW + 0x2: return 0x3a;
      case SIGROW + 0x4: return this.tempSlope & 0xff;
      case SIGROW + 0x5: return this.tempSlope >> 8;
      case SIGROW + 0x6: return this.tempOffset & 0xff;
      case SIGROW + 0x7: return this.tempOffset >> 8;
    }
    if (a >= USERROW && a < USERROW + 0x20) return 0xff;
    return this.io[a];
  }

  ioWrite(a, v) {
    this.io[a] = v;
    switch (a) {
      case CCP: return;
      case RSTCTRL: this.rstfr &= ~v; return;
      case RSTCTRL + 0x1:
        if (v & 1) { this.cpu.breakOut = true; this.pendingReset = true; }
        return;
      case SLPCTRL: this.slpctrl = v; return;
      case CLKCTRL + 0x01: this.mclkctrlb = v; this.updateFreq(); return;
      case CLKCTRL + 0x08: this.oschfctrla = v; this.updateFreq(); return;
      case VREF + 0x0: this.vrefAdc = v; return;
      case VREF + 0x2: this.vrefDac = v; return;
      case WDT + 0x0: this.wdtCtrla = v; this.wdtReset(); return;
      case RTC + 0x10: this.pitctrla = v; this.pitConfigure(); return;
      case RTC + 0x12: this.pitintctrl = v; this.irqChanged(); return;
      case RTC + 0x13: this.pitintflags &= ~v; this.irqChanged(); return;
      case ADC0 + 0x0: {
        const was = this.adc.ctrla & 1;
        this.adc.ctrla = v;
        if (!(v & 1)) { this.adc.running = false; this.cancel('adc'); }
        else if (!was && this.adc.running) this.adcScheduleNext(true);
        return;
      }
      case ADC0 + 0x1: this.adc.ctrlb = v; return;
      case ADC0 + 0x2: this.adc.ctrlc = v; return;
      case ADC0 + 0x3: this.adc.ctrld = v; return;
      case ADC0 + 0x5: this.adc.sampctrl = v; return;
      case ADC0 + 0x8: this.adc.muxpos = v; return;
      case ADC0 + 0xa:
        if ((v & 1) && (this.adc.ctrla & 1)) { this.adc.running = true; this.adcScheduleNext(true); }
        return;
      case ADC0 + 0xc: this.adc.intctrl = v; this.irqChanged(); return;
      case ADC0 + 0xd: this.adc.intflags &= ~v; this.irqChanged(); return;
      case DAC0 + 0x0: this.dac.ctrla = v; return;
      case DAC0 + 0x2: this.dac.data = (this.dac.data & 0xff00) | v; return;
      case DAC0 + 0x3: this.dac.data = (this.dac.data & 0x00ff) | (v << 8); return;
      case TWI0 + 0x3: this.twi.mctrla = v; return;
      case TWI0 + 0x4: this.twiCommand(v); return;
      case TWI0 + 0x5: this.twiWriteStatus(v); return;
      case TWI0 + 0x6: this.twi.mbaud = v; return;
      case TWI0 + 0x7: this.twiWriteAddr(v); return;
      case TWI0 + 0x8: this.twiWriteData(v); return;
      case NVMCTRL + 0x0: this.nvmCmd = v & 0x7f; return;
    }
  }

  // ---------- RTC PIT ----------
  pitConfigure() {
    this.cancel('pit');
    if (!(this.pitctrla & 1)) return;
    const period = (this.pitctrla >> 3) & 0xf;
    if (period === 0 || period > 14) return;
    const cycles = 1 << (period + 1);   // CYC4 = 1 -> 4 cycles
    this.pitPeriod = cycles / 32768;
    const tick = () => {
      this.pitintflags |= 1;
      this.irqChanged();
      this.schedule(this.pitPeriod, tick, 'pit');
    };
    this.schedule(this.pitPeriod, tick, 'pit');
  }

  // ---------- ADC ----------
  adcSamples() { return 1 << (this.adc.ctrlb & 7); }

  adcConversionTime(first) {
    const presc = ADC_PRESC[this.adc.ctrlc & 0xf];
    const fadc = this.freq / presc;
    const perSample = 2 + this.adc.sampctrl + 13;
    let cyc = perSample * this.adcSamples();
    if (first) cyc += 16 << ((this.adc.ctrld >> 5) & 7);
    return cyc / fadc;
  }

  adcScheduleNext(first) {
    this.cancel('adc');
    this.schedule(this.adcConversionTime(first), () => this.adcComplete(), 'adc');
  }

  adcSample() {
    // one 12-bit sample, with a little noise
    const mux = this.adc.muxpos & 0x7f;
    const ref = VREF_VOLTS[this.vrefAdc & 7] || 1.024;
    let x;
    if (mux === 0x44) {        // VDD / 10
      x = (this.vdd * this.vddGain / 10) / ref * 4096;
    } else if (mux === 0x42) { // temperature sensor
      const k = this.tempC + 273.15;
      x = this.tempOffset - k * 4096 / this.tempSlope;
    } else {
      x = 0;
    }
    x += (this.rand() - 0.5) * 3;
    x = Math.round(x);
    return Math.max(0, Math.min(4095, x));
  }

  adcComplete() {
    if (!this.adc.running || !(this.adc.ctrla & 1)) return;
    if (this.cpu.sleeping && !this.adcRunsInSleep()) { this.adc.paused = true; return; }
    const n = this.adcSamples();
    let sum = 0;
    for (let i = 0; i < n; i++) sum += this.adcSample();
    if (n === 1 && (this.adc.ctrla & 0x10)) sum <<= 4;  // LEFTADJ
    this.adc.res = sum & 0xffff;
    this.adc.intflags |= 1;
    this.irqChanged();
    if (this.adc.ctrla & 0x02) this.adcScheduleNext(false);  // free-running
    else this.adc.running = false;
  }

  // ---------- TWI host ----------
  twiByteTime() {
    const baud = this.twi.mbaud;
    const fscl = this.freq / (10 + 2 * baud);
    return 9 / fscl;
  }

  twiWriteAddr(v) {
    const t = this.twi;
    t.maddr = v;
    t.mstatus &= ~0xc0;  // clear RIF/WIF
    const addr = v >> 1, read = v & 1;
    const dev = this.i2cDevices[addr];
    if (t.device && t.device !== dev && t.device.stop) t.device.stop();
    t.device = dev || null;
    t.reading = !!read;
    t.mstatus = (t.mstatus & ~0x03) | 0x02;  // bus owner
    this.cancel('twi');
    this.schedule(this.twiByteTime(), () => {
      const ack = dev ? dev.start(read, this.now()) : false;
      if (!ack) { t.mstatus |= 0x40 | 0x10; return; }  // WIF + RXACK (NACK)
      t.mstatus &= ~0x10;
      if (read) {
        // receive the first byte right away
        this.schedule(this.twiByteTime(), () => {
          t.mdata = dev.read(this.now());
          t.mstatus |= 0x80 | 0x20;  // RIF + CLKHOLD
          this.irqChanged();
        }, 'twi');
      } else {
        t.mstatus |= 0x40 | 0x20;  // WIF + CLKHOLD
        this.irqChanged();
      }
    }, 'twi');
  }

  twiWriteData(v) {
    const t = this.twi;
    t.mdata = v;
    if (t.reading || !t.device) { t.mstatus |= 0x40 | 0x10; return; }
    t.mstatus &= ~0xe0;
    this.cancel('twi');
    this.schedule(this.twiByteTime(), () => {
      const ack = t.device.write(v, this.now());
      t.mstatus = (t.mstatus & ~0x10) | (ack ? 0 : 0x10) | 0x40 | 0x20;
      this.irqChanged();
    }, 'twi');
  }

  twiReadData() {
    const t = this.twi;
    const v = t.mdata;
    // smart mode: reading MDATA performs the acknowledge action
    if ((t.mctrla & 0x02) && t.reading && (t.mstatus & 0x80)) {
      t.mstatus &= ~0xa0;
      if (!(t.mctrlb & 0x04)) {  // ACK: receive another byte
        this.cancel('twi');
        this.schedule(this.twiByteTime(), () => {
          if (!t.device) return;
          t.mdata = t.device.read(this.now());
          t.mstatus |= 0x80 | 0x20;
          this.irqChanged();
        }, 'twi');
      }
    }
    return v;
  }

  twiCommand(v) {
    const t = this.twi;
    t.mctrlb = v & 0x0c;  // keep ACKACT / FLUSH
    const cmd = v & 3;
    if (cmd === 1) { this.twiWriteAddr(t.maddr); return; }  // repeated start
    if (cmd === 2) {  // receive next byte (read mode)
      if (t.reading && t.device) {
        t.mstatus &= ~0xa0;
        this.cancel('twi');
        this.schedule(this.twiByteTime(), () => {
          t.mdata = t.device.read(this.now());
          t.mstatus |= 0x80 | 0x20;
          this.irqChanged();
        }, 'twi');
      }
      return;
    }
    if (cmd === 3) {  // stop
      this.cancel('twi');
      if (t.device && t.device.stop) t.device.stop(this.now());
      t.device = null;
      t.reading = false;
      t.mstatus = (t.mstatus & ~0xe3) | 0x01;  // bus idle
      this.irqChanged();
    }
  }

  twiWriteStatus(v) {
    const t = this.twi;
    t.mstatus &= ~(v & 0xcc);  // RIF, WIF, ARBLOST, BUSERR are write-1-to-clear
    if ((v & 3) === 1) t.mstatus = (t.mstatus & ~3) | 1;  // force bus idle
    this.irqChanged();
  }

  // ---------- NVM / EEPROM ----------
  eepromWrite(addr, v) {
    if (addr >= this.eepromSize) return;
    const cmd = this.nvmCmd;
    if (cmd === 0x13) this.eeprom[addr] = v;            // erase + write
    else if (cmd === 0x12) this.eeprom[addr] &= v;      // write only
    else return;
    this.eeBusyUntil = this.now() + 0.004;
    for (const fn of this.listeners.eeprom) fn(addr, this.eeprom[addr]);
  }

  // ---------- WDT ----------
  wdtReset() {
    this.cancel('wdt');
    const period = this.wdtCtrla & 0xf;
    if (!period) return;
    const cycles = 8 << (period - 1);  // 8 ms .. 8 s (1 kHz clock)
    this.schedule(cycles / 1024, () => this.doReset(0x08), 'wdt');
  }

  // ---------- pins ----------
  pinsChanged(port) {
    for (const fn of this.listeners.pins) fn(port);
  }

  setInput(portName, pin, level) {
    const p = this.ports[portName];
    p.ext[pin] = level;
    p.update();
  }

  // ---------- debugging ----------
  readData(addr) { return this.read(addr); }
}
