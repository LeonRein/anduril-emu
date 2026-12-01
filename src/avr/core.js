// AVRxt CPU core (tinyAVR 0/1/2, megaAVR 0, AVR Dx)
// - registers are not memory-mapped (unlike classic AVR)
// - I/O space (IN/OUT/SBI/CBI) maps to data addresses 0x00-0x3F
// - the I flag is not cleared on interrupt entry; CPUINT tracks levels
// SPDX-License-Identifier: GPL-3.0-or-later

// SREG bits
export const C = 0x01, Z = 0x02, N = 0x04, V = 0x08, S = 0x10, H = 0x20, T = 0x40, I = 0x80;

// instruction ids (decoded once per flash word)
const OP = {
  ILLEGAL: 0, NOP: 1, MOVW: 2, MULS: 3, MULSU: 4, FMUL: 5, FMULS: 6, FMULSU: 7,
  CPC: 8, SBC: 9, ADD: 10, CPSE: 11, CP: 12, SUB: 13, ADC: 14, AND: 15, EOR: 16,
  OR: 17, MOV: 18, CPI: 19, SBCI: 20, SUBI: 21, ORI: 22, ANDI: 23,
  LDD_Y: 24, LDD_Z: 25, STD_Y: 26, STD_Z: 27,
  LDS: 28, LD_ZP: 29, LD_MZ: 30, LPM_Z: 31, LPM_ZP: 32, ELPM_Z: 33, ELPM_ZP: 34,
  LD_YP: 35, LD_MY: 36, LD_X: 37, LD_XP: 38, LD_MX: 39, POP: 40,
  STS: 41, ST_ZP: 42, ST_MZ: 43, ST_YP: 44, ST_MY: 45, ST_X: 46, ST_XP: 47, ST_MX: 48, PUSH: 49,
  XCH: 50, LAS: 51, LAC: 52, LAT: 53,
  COM: 54, NEG: 55, SWAP: 56, INC: 57, ASR: 58, LSR: 59, ROR: 60, DEC: 61,
  BSET: 62, BCLR: 63, RET: 64, RETI: 65, SLEEP: 66, BREAK: 67, WDR: 68, LPM: 69, ELPM: 70,
  SPM: 71, IJMP: 72, EIJMP: 73, ICALL: 74, EICALL: 75, JMP: 76, CALL: 77,
  ADIW: 78, SBIW: 79, CBI: 80, SBIC: 81, SBI: 82, SBIS: 83, MUL: 84, IN: 85, OUT: 86,
  RJMP: 87, RCALL: 88, LDI: 89, BRBS: 90, BRBC: 91, BLD: 92, BST: 93, SBRC: 94, SBRS: 95,
};
export { OP };

// is this a 2-word instruction? (for skips)
function isTwoWord(w) {
  return ((w & 0xfe0f) === 0x9000)   // LDS
      || ((w & 0xfe0f) === 0x9200)   // STS
      || ((w & 0xfe0e) === 0x940c)   // JMP
      || ((w & 0xfe0e) === 0x940e);  // CALL
}

function decode(w) {
  // returns [op, a, b]
  const d5 = (w >> 4) & 0x1f;
  const r5 = (w & 0x0f) | ((w >> 5) & 0x10);
  const d4 = 16 + ((w >> 4) & 0x0f);
  const K8 = (w & 0x0f) | ((w >> 4) & 0xf0);
  switch (w >> 12) {
    case 0x0:
      if (w === 0) return [OP.NOP, 0, 0];
      switch ((w >> 10) & 3) {
        case 0:
          switch ((w >> 8) & 3) {
            case 1: return [OP.MOVW, ((w >> 4) & 0xf) * 2, (w & 0xf) * 2];
            case 2: return [OP.MULS, d4, 16 + (w & 0xf)];
            case 3: {
              const d = 16 + ((w >> 4) & 7), r = 16 + (w & 7);
              const k = ((w >> 6) & 2) | ((w >> 3) & 1);
              return [[OP.MULSU, OP.FMUL, OP.FMULS, OP.FMULSU][k], d, r];
            }
          }
          return [OP.ILLEGAL, 0, 0];
        case 1: return [OP.CPC, d5, r5];
        case 2: return [OP.SBC, d5, r5];
        case 3: return [OP.ADD, d5, r5];
      }
      break;
    case 0x1:
      return [[OP.CPSE, OP.CP, OP.SUB, OP.ADC][(w >> 10) & 3], d5, r5];
    case 0x2:
      return [[OP.AND, OP.EOR, OP.OR, OP.MOV][(w >> 10) & 3], d5, r5];
    case 0x3: return [OP.CPI, d4, K8];
    case 0x4: return [OP.SBCI, d4, K8];
    case 0x5: return [OP.SUBI, d4, K8];
    case 0x6: return [OP.ORI, d4, K8];
    case 0x7: return [OP.ANDI, d4, K8];
    case 0x8: case 0xa: {
      const q = (w & 7) | ((w >> 7) & 0x18) | ((w >> 8) & 0x20);
      const st = (w >> 9) & 1, y = (w >> 3) & 1;
      if (st) return [y ? OP.STD_Y : OP.STD_Z, d5, q];
      return [y ? OP.LDD_Y : OP.LDD_Z, d5, q];
    }
    case 0x9: {
      const sub = (w >> 8) & 0xf;
      if (sub <= 1) {  // loads
        const op = [OP.LDS, OP.LD_ZP, OP.LD_MZ, OP.ILLEGAL, OP.LPM_Z, OP.LPM_ZP, OP.ELPM_Z, OP.ELPM_ZP,
                    OP.ILLEGAL, OP.LD_YP, OP.LD_MY, OP.ILLEGAL, OP.LD_X, OP.LD_XP, OP.LD_MX, OP.POP][w & 0xf];
        return [op, d5, 0];
      }
      if (sub <= 3) {  // stores
        const op = [OP.STS, OP.ST_ZP, OP.ST_MZ, OP.ILLEGAL, OP.XCH, OP.LAS, OP.LAC, OP.LAT,
                    OP.ILLEGAL, OP.ST_YP, OP.ST_MY, OP.ILLEGAL, OP.ST_X, OP.ST_XP, OP.ST_MX, OP.PUSH][w & 0xf];
        return [op, d5, 0];
      }
      if (sub <= 5) {
        const lo = w & 0xf;
        switch (lo) {
          case 0x0: return [OP.COM, d5, 0];
          case 0x1: return [OP.NEG, d5, 0];
          case 0x2: return [OP.SWAP, d5, 0];
          case 0x3: return [OP.INC, d5, 0];
          case 0x5: return [OP.ASR, d5, 0];
          case 0x6: return [OP.LSR, d5, 0];
          case 0x7: return [OP.ROR, d5, 0];
          case 0xa: return [OP.DEC, d5, 0];
          case 0x8:
            if (sub === 4) return [(w & 0x80) ? OP.BCLR : OP.BSET, (w >> 4) & 7, 0];
            switch ((w >> 4) & 0xf) {
              case 0x0: return [OP.RET, 0, 0];
              case 0x1: return [OP.RETI, 0, 0];
              case 0x8: return [OP.SLEEP, 0, 0];
              case 0x9: return [OP.BREAK, 0, 0];
              case 0xa: return [OP.WDR, 0, 0];
              case 0xc: return [OP.LPM, 0, 0];
              case 0xd: return [OP.ELPM, 0, 0];
              case 0xe: case 0xf: return [OP.SPM, 0, 0];
            }
            return [OP.ILLEGAL, 0, 0];
          case 0x9:
            if (w === 0x9409) return [OP.IJMP, 0, 0];
            if (w === 0x9419) return [OP.EIJMP, 0, 0];
            if (w === 0x9509) return [OP.ICALL, 0, 0];
            if (w === 0x9519) return [OP.EICALL, 0, 0];
            return [OP.ILLEGAL, 0, 0];
          case 0xc: case 0xd: return [OP.JMP, ((w >> 3) & 0x3e) | (w & 1), 0];
          case 0xe: case 0xf: return [OP.CALL, ((w >> 3) & 0x3e) | (w & 1), 0];
        }
        return [OP.ILLEGAL, 0, 0];
      }
      if (sub === 6 || sub === 7) {
        const d = 24 + ((w >> 4) & 3) * 2;
        const K = (w & 0xf) | ((w >> 2) & 0x30);
        return [sub === 6 ? OP.ADIW : OP.SBIW, d, K];
      }
      if (sub >= 8 && sub <= 0xb) {
        const A = (w >> 3) & 0x1f, b = w & 7;
        return [[OP.CBI, OP.SBIC, OP.SBI, OP.SBIS][sub - 8], A, b];
      }
      return [OP.MUL, d5, r5];
    }
    case 0xb: {
      const A = (w & 0xf) | ((w >> 5) & 0x30);
      return [(w & 0x0800) ? OP.OUT : OP.IN, d5, A];
    }
    case 0xc: case 0xd: {
      let k = w & 0xfff;
      if (k & 0x800) k -= 0x1000;
      return [(w >> 12) === 0xc ? OP.RJMP : OP.RCALL, k, 0];
    }
    case 0xe: return [OP.LDI, d4, K8];
    case 0xf: {
      const sub = (w >> 9) & 7;
      if (sub <= 3) {
        let k = (w >> 3) & 0x7f;
        if (k & 0x40) k -= 0x80;
        return [(w & 0x0400) ? OP.BRBC : OP.BRBS, w & 7, k];
      }
      if (w & 8) return [OP.ILLEGAL, 0, 0];
      return [[OP.BLD, OP.BST, OP.SBRC, OP.SBRS][sub - 4], d5, w & 7];
    }
  }
  return [OP.ILLEGAL, 0, 0];
}

export class AVRCore {
  // flash: Uint8Array (program memory)
  // bus: { read(addr), write(addr, value) } for data space addresses
  //      other than SPL/SPH/SREG (0x3D-0x3F)
  constructor(flash, bus) {
    this.flash = flash;
    this.bus = bus;
    this.r = new Uint8Array(32);
    this.words = flash.length >> 1;
    this.prog = new Uint16Array(this.words);
    for (let i = 0; i < this.words; i++) this.prog[i] = flash[2 * i] | (flash[2 * i + 1] << 8);
    this.opId = new Uint8Array(this.words);
    this.opA = new Int16Array(this.words);
    this.opB = new Int16Array(this.words);
    this.twoWord = new Uint8Array(this.words);
    for (let i = 0; i < this.words; i++) {
      const [op, a, b] = decode(this.prog[i]);
      this.opId[i] = op; this.opA[i] = a; this.opB[i] = b;
      this.twoWord[i] = isTwoWord(this.prog[i]) ? 1 : 0;
    }
    this.pcMask = this.words - 1;
    // hooks set by the MCU
    this.onSleep = null;    // called on SLEEP instruction; returns true to sleep
    this.onWdr = null;
    this.onBreak = null;
    this.pendingIrq = null; // () => vector number or 0
    this.reset();
  }

  reset() {
    this.r.fill(0);
    this.pc = 0;
    this.sreg = 0;
    this.sp = 0;  // set by the MCU (RAMEND)
    this.cycles = 0;
    this.sleeping = false;
    this.inIsr = 0;        // CPUINT.STATUS LVL0EX (1) / LVL1EX (2)
    this.irqHoldoff = 0;   // instructions to execute before taking an interrupt
    this.halted = false;
    this.haltReason = '';
  }

  readSREG() { return this.sreg; }

  dataRead(a) {
    switch (a) {
      case 0x3d: return this.sp & 0xff;
      case 0x3e: return this.sp >> 8;
      case 0x3f: return this.sreg;
    }
    return this.bus.read(a);
  }

  dataWrite(a, v) {
    switch (a) {
      case 0x3d: this.sp = (this.sp & 0xff00) | v; return;
      case 0x3e: this.sp = (this.sp & 0x00ff) | (v << 8); return;
      case 0x3f: {
        const wasI = this.sreg & I;
        this.sreg = v;
        if (!wasI && (v & I)) this.irqHoldoff = 1;
        return;
      }
    }
    this.bus.write(a, v);
  }

  push(v) { this.bus.write(this.sp, v); this.sp = (this.sp - 1) & 0xffff; }
  pop() { this.sp = (this.sp + 1) & 0xffff; return this.bus.read(this.sp); }
  pushPC(pc) { this.push(pc & 0xff); this.push((pc >> 8) & 0xff); }
  popPC() { const hi = this.pop(); const lo = this.pop(); return (hi << 8) | lo; }

  // take an interrupt (vector number), AVRxt style
  interrupt(vec) {
    this.sleeping = false;
    this.pushPC(this.pc);
    this.pc = vec * 2;  // 4-byte vectors (JMP) on devices with > 8 KB flash
    this.inIsr |= 1;
    this.cycles += 5;
  }

  // run until this.cycles >= limit, or something interesting happens
  // returns: 'limit', 'sleep', 'halt', 'break'
  run(limit) {
    const r = this.r, opId = this.opId, opA = this.opA, opB = this.opB, prog = this.prog;
    const pcMask = this.pcMask;
    while (this.cycles < limit) {
      if (this.sleeping) return 'sleep';
      if (this.halted) return 'halt';
      // interrupts
      if (this.irqHoldoff) {
        this.irqHoldoff--;
      } else if ((this.sreg & I) && !(this.inIsr & 1) && this.pendingIrq) {
        const vec = this.pendingIrq();
        if (vec) { this.interrupt(vec); continue; }
      }
      if (this.breakOut) { this.breakOut = false; return 'break'; }

      const pc = this.pc;
      const op = opId[pc];
      const a = opA[pc], b = opB[pc];
      let npc = (pc + 1) & pcMask;
      let cyc = 1;
      let s = this.sreg;

      switch (op) {
        case OP.NOP: break;
        case OP.MOVW: r[a] = r[b]; r[a + 1] = r[b + 1]; break;
        case OP.MULS: case OP.MULSU: case OP.MUL: case OP.FMUL: case OP.FMULS: case OP.FMULSU: {
          let x = r[a], y = r[b];
          if (op === OP.MULS || op === OP.FMULS || op === OP.MULSU || op === OP.FMULSU) x = (x << 24) >> 24;
          if (op === OP.MULS || op === OP.FMULS) y = (y << 24) >> 24;
          let res = (x * y) & 0xffff;
          let c = (res >> 15) & 1;
          if (op === OP.FMUL || op === OP.FMULS || op === OP.FMULSU) res = (res << 1) & 0xffff;
          r[0] = res & 0xff; r[1] = res >> 8;
          s = (s & ~(C | Z)) | (c ? C : 0) | (res === 0 ? Z : 0);
          cyc = 2;
          break;
        }
        case OP.CPC: case OP.SBC: case OP.SBCI: {
          const rd = r[a], rr = (op === OP.SBCI) ? b : r[b];
          const dst = (op === OP.SBCI) ? a : a;
          const res = (rd - rr - (s & C)) & 0xff;
          s = this.flagsSub(s, rd, rr, res, false);
          if (op !== OP.CPC) r[dst] = res;
          break;
        }
        case OP.CP: case OP.SUB: case OP.CPI: case OP.SUBI: {
          const rd = r[a], rr = (op === OP.CPI || op === OP.SUBI) ? b : r[b];
          const res = (rd - rr) & 0xff;
          s = this.flagsSub(s, rd, rr, res, true);
          if (op === OP.SUB || op === OP.SUBI) r[a] = res;
          break;
        }
        case OP.ADD: case OP.ADC: {
          const rd = r[a], rr = r[b];
          const res = rd + rr + (op === OP.ADC ? (s & C) : 0);
          const r8 = res & 0xff;
          const h = ((rd & 0xf) + (rr & 0xf) + (op === OP.ADC ? (s & C) : 0)) > 0xf;
          const v = ((~(rd ^ rr) & (rd ^ r8)) & 0x80) !== 0;
          const n = (r8 & 0x80) !== 0;
          s = (s & ~(C | Z | N | V | S | H)) | (res > 0xff ? C : 0) | (r8 === 0 ? Z : 0)
            | (n ? N : 0) | (v ? V : 0) | ((n !== v) ? S : 0) | (h ? H : 0);
          r[a] = r8;
          break;
        }
        case OP.CPSE:
          if (r[a] === r[b]) { const w2 = this.twoWord[npc]; npc = (npc + 1 + w2) & pcMask; cyc = 2 + w2; }
          break;
        case OP.AND: case OP.ANDI: case OP.EOR: case OP.OR: case OP.ORI: {
          const rr = (op === OP.ANDI || op === OP.ORI) ? b : r[b];
          let res;
          if (op === OP.AND || op === OP.ANDI) res = r[a] & rr;
          else if (op === OP.EOR) res = r[a] ^ rr;
          else res = r[a] | rr;
          r[a] = res;
          const n = (res & 0x80) !== 0;
          s = (s & ~(Z | N | V | S)) | (res === 0 ? Z : 0) | (n ? (N | S) : 0);
          break;
        }
        case OP.MOV: r[a] = r[b]; break;
        case OP.LDI: r[a] = b; break;

        case OP.LDD_Y: r[a] = this.dataRead((r[28] | (r[29] << 8)) + b & 0xffff); cyc = 2; break;
        case OP.LDD_Z: r[a] = this.dataRead((r[30] | (r[31] << 8)) + b & 0xffff); cyc = 2; break;
        case OP.STD_Y: this.sreg = s; this.dataWrite((r[28] | (r[29] << 8)) + b & 0xffff, r[a]); s = this.sreg; cyc = 1; break;
        case OP.STD_Z: this.sreg = s; this.dataWrite((r[30] | (r[31] << 8)) + b & 0xffff, r[a]); s = this.sreg; cyc = 1; break;

        case OP.LDS: r[a] = this.dataRead(prog[npc]); npc = (npc + 1) & pcMask; cyc = 3; break;
        case OP.STS: this.sreg = s; this.dataWrite(prog[npc], r[a]); s = this.sreg; npc = (npc + 1) & pcMask; cyc = 2; break;

        case OP.LD_X: case OP.LD_XP: case OP.LD_MX:
        case OP.LD_YP: case OP.LD_MY: case OP.LD_ZP: case OP.LD_MZ:
        case OP.ST_X: case OP.ST_XP: case OP.ST_MX:
        case OP.ST_YP: case OP.ST_MY: case OP.ST_ZP: case OP.ST_MZ: {
          let ri, mode, store;
          switch (op) {
            case OP.LD_X: ri = 26; mode = 0; store = false; break;
            case OP.LD_XP: ri = 26; mode = 1; store = false; break;
            case OP.LD_MX: ri = 26; mode = 2; store = false; break;
            case OP.LD_YP: ri = 28; mode = 1; store = false; break;
            case OP.LD_MY: ri = 28; mode = 2; store = false; break;
            case OP.LD_ZP: ri = 30; mode = 1; store = false; break;
            case OP.LD_MZ: ri = 30; mode = 2; store = false; break;
            case OP.ST_X: ri = 26; mode = 0; store = true; break;
            case OP.ST_XP: ri = 26; mode = 1; store = true; break;
            case OP.ST_MX: ri = 26; mode = 2; store = true; break;
            case OP.ST_YP: ri = 28; mode = 1; store = true; break;
            case OP.ST_MY: ri = 28; mode = 2; store = true; break;
            case OP.ST_ZP: ri = 30; mode = 1; store = true; break;
            case OP.ST_MZ: ri = 30; mode = 2; store = true; break;
          }
          let addr = r[ri] | (r[ri + 1] << 8);
          if (mode === 2) addr = (addr - 1) & 0xffff;
          if (store) { this.sreg = s; this.dataWrite(addr, r[a]); s = this.sreg; cyc = 1; }
          else { r[a] = this.dataRead(addr); cyc = 2; }
          if (mode === 1) addr = (addr + 1) & 0xffff;
          if (mode) { r[ri] = addr & 0xff; r[ri + 1] = addr >> 8; }
          break;
        }
        case OP.LPM: case OP.LPM_Z: case OP.LPM_ZP: case OP.ELPM: case OP.ELPM_Z: case OP.ELPM_ZP: {
          let z = r[30] | (r[31] << 8);
          const v = this.flash[z] ?? 0;
          if (op === OP.LPM || op === OP.ELPM) r[0] = v; else r[a] = v;
          if (op === OP.LPM_ZP || op === OP.ELPM_ZP) { z = (z + 1) & 0xffff; r[30] = z & 0xff; r[31] = z >> 8; }
          cyc = 3;
          break;
        }
        case OP.PUSH: this.push(r[a]); cyc = 1; break;
        case OP.POP: r[a] = this.pop(); cyc = 2; break;
        case OP.XCH: case OP.LAS: case OP.LAC: case OP.LAT: {
          const z = r[30] | (r[31] << 8);
          const m = this.dataRead(z);
          let nv;
          if (op === OP.XCH) nv = r[a];
          else if (op === OP.LAS) nv = m | r[a];
          else if (op === OP.LAC) nv = m & ~r[a] & 0xff;
          else nv = m ^ r[a];
          this.sreg = s; this.dataWrite(z, nv); s = this.sreg;
          r[a] = m;
          cyc = 2;
          break;
        }

        case OP.COM: {
          const res = (~r[a]) & 0xff; r[a] = res;
          const n = (res & 0x80) !== 0;
          s = (s & ~(Z | N | V | S | C)) | C | (res === 0 ? Z : 0) | (n ? (N | S) : 0);
          break;
        }
        case OP.NEG: {
          const rd = r[a], res = (-rd) & 0xff; r[a] = res;
          s = this.flagsSub(s, 0, rd, res, true);
          break;
        }
        case OP.SWAP: r[a] = ((r[a] << 4) | (r[a] >> 4)) & 0xff; break;
        case OP.INC: case OP.DEC: {
          const rd = r[a];
          const res = (op === OP.INC ? rd + 1 : rd - 1) & 0xff; r[a] = res;
          const v = (op === OP.INC) ? (rd === 0x7f) : (rd === 0x80);
          const n = (res & 0x80) !== 0;
          s = (s & ~(Z | N | V | S)) | (res === 0 ? Z : 0) | (n ? N : 0) | (v ? V : 0) | ((n !== v) ? S : 0);
          break;
        }
        case OP.ASR: case OP.LSR: case OP.ROR: {
          const rd = r[a];
          let res;
          if (op === OP.ASR) res = (rd >> 1) | (rd & 0x80);
          else if (op === OP.LSR) res = rd >> 1;
          else res = (rd >> 1) | ((s & C) << 7);
          r[a] = res;
          const c = rd & 1;
          const n = (res & 0x80) !== 0;
          const v = n !== (c === 1);
          s = (s & ~(Z | N | V | S | C)) | (c ? C : 0) | (res === 0 ? Z : 0) | (n ? N : 0) | (v ? V : 0) | ((n !== v) ? S : 0);
          break;
        }
        case OP.BSET:
          if (a === 7 && !(s & I)) this.irqHoldoff = 1;
          s |= (1 << a);
          break;
        case OP.BCLR: s &= ~(1 << a); break;

        case OP.RET: npc = this.popPC() & pcMask; cyc = 4; break;
        case OP.RETI:
          npc = this.popPC() & pcMask; cyc = 4;
          if (this.inIsr & 2) this.inIsr &= ~2; else this.inIsr &= ~1;
          this.irqHoldoff = 1;
          break;
        case OP.SLEEP:
          this.pc = npc;
          this.sreg = s;
          this.cycles += 1;
          if (this.onSleep && this.onSleep()) { this.sleeping = true; return 'sleep'; }
          continue;
        case OP.BREAK:
          this.pc = npc; this.sreg = s; this.cycles += 1;
          if (this.onBreak) this.onBreak();
          return 'break';
        case OP.WDR: if (this.onWdr) this.onWdr(); break;
        case OP.SPM: cyc = 1; break;  // flash self-programming not supported

        case OP.IJMP: case OP.EIJMP: npc = (r[30] | (r[31] << 8)) & pcMask; cyc = 2; break;
        case OP.ICALL: case OP.EICALL: this.pushPC(npc); npc = (r[30] | (r[31] << 8)) & pcMask; cyc = 2; break;
        case OP.JMP: npc = ((a << 16) | prog[npc]) & pcMask; cyc = 3; break;
        case OP.CALL: this.pushPC((npc + 1) & pcMask); npc = ((a << 16) | prog[npc]) & pcMask; cyc = 3; break;
        case OP.RJMP: npc = (pc + 1 + a) & pcMask; cyc = 2; break;
        case OP.RCALL: this.pushPC(npc); npc = (pc + 1 + a) & pcMask; cyc = 2; break;

        case OP.ADIW: case OP.SBIW: {
          const v16 = r[a] | (r[a + 1] << 8);
          let res;
          if (op === OP.ADIW) res = v16 + b; else res = v16 - b;
          const r16 = res & 0xffff;
          r[a] = r16 & 0xff; r[a + 1] = r16 >> 8;
          const n = (r16 & 0x8000) !== 0;
          let v, c;
          if (op === OP.ADIW) { v = !(v16 & 0x8000) && n; c = !!(~r16 & v16 & 0x8000); }
          else { v = (v16 & 0x8000) && !n; c = !!(r16 & ~v16 & 0x8000); }
          v = !!v;
          s = (s & ~(Z | N | V | S | C)) | (c ? C : 0) | (r16 === 0 ? Z : 0) | (n ? N : 0) | (v ? V : 0) | ((n !== v) ? S : 0);
          cyc = 2;
          break;
        }
        case OP.CBI: this.sreg = s; this.dataWrite(a, this.dataRead(a) & ~(1 << b)); s = this.sreg; cyc = 1; break;
        case OP.SBI: this.sreg = s; this.dataWrite(a, this.dataRead(a) | (1 << b)); s = this.sreg; cyc = 1; break;
        case OP.SBIC: case OP.SBIS: {
          const bit = (this.dataRead(a) >> b) & 1;
          if ((op === OP.SBIS) === (bit === 1)) { const w2 = this.twoWord[npc]; npc = (npc + 1 + w2) & pcMask; cyc = 2 + w2; }
          break;
        }
        case OP.SBRC: case OP.SBRS: {
          const bit = (r[a] >> b) & 1;
          if ((op === OP.SBRS) === (bit === 1)) { const w2 = this.twoWord[npc]; npc = (npc + 1 + w2) & pcMask; cyc = 2 + w2; }
          break;
        }
        case OP.IN: r[a] = this.dataRead(b); break;
        case OP.OUT: this.sreg = s; this.dataWrite(b, r[a]); s = this.sreg; break;

        case OP.BRBS: if (s & (1 << a)) { npc = (pc + 1 + b) & pcMask; cyc = 2; } break;
        case OP.BRBC: if (!(s & (1 << a))) { npc = (pc + 1 + b) & pcMask; cyc = 2; } break;
        case OP.BLD: if (s & T) r[a] |= (1 << b); else r[a] &= ~(1 << b); break;
        case OP.BST: if (r[a] & (1 << b)) s |= T; else s &= ~T; break;

        default:
          this.halted = true;
          this.haltReason = `illegal instruction 0x${prog[pc].toString(16)} at 0x${(pc * 2).toString(16)}`;
          return 'halt';
      }
      this.sreg = s;
      this.pc = npc;
      this.cycles += cyc;
    }
    return 'limit';
  }

  flagsSub(s, rd, rr, res, clearZ) {
    const c = ((~rd & rr) | (rr & res) | (res & ~rd)) & 0x80;
    const h = ((~rd & rr) | (rr & res) | (res & ~rd)) & 0x08;
    const v = ((rd & ~rr & ~res) | (~rd & rr & res)) & 0x80;
    const n = res & 0x80;
    let z;
    if (clearZ) z = (res === 0);
    else z = (res === 0) && (s & Z);  // CPC/SBC/SBCI: Z only stays set
    return (s & ~(C | Z | N | V | S | H)) | (c ? C : 0) | (z ? Z : 0) | (n ? N : 0)
         | (v ? V : 0) | ((!!n !== !!v) ? S : 0) | (h ? H : 0);
  }
}
