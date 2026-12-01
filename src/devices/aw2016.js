// AW2016 3-channel LED driver (Awinic), I2C address 0x64
// Modeled after datasheet V1.4.  The output is the LED current per channel.
// SPDX-License-Identifier: GPL-3.0-or-later

// time tables (seconds) from the datasheet
const T13 = [0, 0.13, 0.26, 0.38, 0.51, 0.77, 1.04, 1.6, 2.1, 2.6, 3.1, 4.2, 5.2, 6.2, 7.3, 8.3];
const T024 = [0.04, 0.13, 0.26, 0.38, 0.51, 0.77, 1.04, 1.6, 2.1, 2.6, 3.1, 4.2, 5.2, 6.2, 7.3, 8.3];
const IMAX_MA = [15, 30, 5, 10];  // GCR2.IMAX 00, 01, 10, 11

export class AW2016 {
  constructor() {
    // PWM curve: the datasheet calls it "exponential 256-level PWM" but does
    // not say whether that is the static PWM -> duty mapping or only the fade
    // curve.  'linear' or 'exp' can be chosen.
    this.pwmCurve = 'linear';
    this.reset(0);
    this.log = [];
  }

  reset(now) {
    this.reg = new Uint8Array(0x40);
    this.reg[0x00] = 0x09;  // chip ID
    this.reg[0x02] = 0x10;  // ISR.PUIS
    this.ptr = 0;
    this.phase = 0;         // 0 idle, 1 expecting register address, 2 data
    this.patternStart = [now, now, now];
  }

  get active() { return (this.reg[0x01] & 0x01) !== 0; }  // GCR1.CHIPEN

  // ---- I2C interface ----
  start(read, now) {
    this.reading = !!read;
    if (!read) this.phase = 1;
    return true;  // always ACK our address
  }

  write(v, now) {
    if (this.phase === 1) { this.ptr = v & 0x3f; this.phase = 2; return true; }
    this.writeReg(this.ptr, v, now);
    this.ptr = (this.ptr + 1) & 0x3f;
    return true;
  }

  read(now) {
    const a = this.ptr;
    let v = this.reg[a];
    if (a === 0x02) this.reg[0x02] = 0;  // ISR is cleared after read
    if (a === 0x03) v = this.patternStatus(now);
    this.ptr = (this.ptr + 1) & 0x3f;
    return v;
  }

  stop() { this.phase = 0; }

  writeReg(a, v, now) {
    if (a === 0x00) {
      if (v === 0x55) this.reset(now);
      return;
    }
    // in standby, only RSTR and GCR1 can be written
    if (!this.active && a !== 0x01) return;
    const old = this.reg[a];
    if (a === 0x02 || a === 0x03) return;  // read-only
    this.reg[a] = v;
    if (a === 0x01 && !(old & 1) && (v & 1)) {
      // entering active mode: patterns start fresh
      this.patternStart = [now, now, now];
    }
    if (a >= 0x31 && a <= 0x33) {
      const ch = a - 0x31;
      if (!(old & 0x10) && (v & 0x10)) this.patternStart[ch] = now;
    }
    if (a >= 0x37 && a <= 0x3f && ((a - 0x37) % 3) === 2) {
      // writing LEDxT2 (re)starts the pattern
      this.patternStart[Math.floor((a - 0x37) / 3)] = now;
    }
    if (a === 0x30 && (v & 7) !== (old & 7)) {
      for (let ch = 0; ch < 3; ch++) if ((v & (1 << ch)) && !(old & (1 << ch))) this.patternStart[ch] = now;
    }
  }

  duty(pwm) {
    if (pwm <= 0) return 0;
    if (this.pwmCurve === 'exp') {
      // assumed exponential curve, 1/2048 .. 1 over 0 .. 255
      return Math.pow(2, (pwm - 255) / 23.2);
    }
    return pwm / 255;
  }

  // brightness ramp shape during fades (0..1 -> 0..1)
  fadeShape(x) {
    if (this.reg[0x30] & 0x08) return x;  // LCTR.EXP = 1: linear
    return x <= 0 ? 0 : Math.pow(x, 2.2); // exponential-looking
  }

  patternLevel(ch, now) {
    // returns 0..1 multiplier of the channel's PWM value
    const base = 0x37 + ch * 3;
    const r0 = this.reg[base], r1 = this.reg[base + 1], r2 = this.reg[base + 2];
    const pwm = this.reg[0x34 + ch];
    const t1 = T13[r0 >> 4] * pwm / 256, t2 = T024[r0 & 0xf];
    const t3 = T13[r1 >> 4] * pwm / 256, t4 = T024[r1 & 0xf];
    const t0 = T024[r2 >> 4], repeat = r2 & 0xf;
    let t = now - this.patternStart[ch];
    if (t < t0) return 0;
    t -= t0;
    const period = t1 + t2 + t3 + t4;
    if (period <= 0) return 1;
    const n = Math.floor(t / period);
    if (repeat && n >= repeat) return 0;
    t -= n * period;
    if (t < t1) return this.fadeShape(t / t1);
    t -= t1;
    if (t < t2) return 1;
    t -= t2;
    if (t < t3) return this.fadeShape(1 - t / t3);
    return 0;
  }

  patternStatus(now) {
    let st = 0;
    for (let ch = 0; ch < 3; ch++) {
      if (!(this.reg[0x31 + ch] & 0x10)) continue;
      const r2 = this.reg[0x37 + ch * 3 + 2], r0 = this.reg[0x37 + ch * 3], r1 = this.reg[0x37 + ch * 3 + 1];
      const repeat = r2 & 0xf;
      const pwm = this.reg[0x34 + ch];
      const period = T13[r0 >> 4] * pwm / 256 + T024[r0 & 0xf] + T13[r1 >> 4] * pwm / 256 + T024[r1 & 0xf];
      const t = now - this.patternStart[ch] - T024[r2 >> 4];
      if (!repeat || t < repeat * period) st |= 1 << ch;
    }
    return st;
  }

  // LED current (mA) for channels LED1..LED3
  currents(now) {
    const out = [0, 0, 0];
    if (!this.active) return out;
    const imax = IMAX_MA[this.reg[0x04] & 3];
    const sync = (this.reg[0x31] & 0x80) !== 0;
    for (let ch = 0; ch < 3; ch++) {
      if (!(this.reg[0x30] & (1 << ch))) continue;  // LCTR.LEx
      const cfg = this.reg[0x31 + ch];
      const cur = cfg & 0x0f;
      const src = sync ? 0 : ch;
      const pwm = this.reg[0x34 + src];
      const mode = sync ? (this.reg[0x31] & 0x10) : (cfg & 0x10);
      let level = this.duty(pwm);
      if (mode) level *= this.patternLevel(src, now);
      out[ch] = imax * cur / 15 * level;
    }
    return out;
  }
}
