// ELF loader tests: symbol names for code addresses
// usage: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElf, functionsByAddress } from '../src/avr/loader.js';

// A minimal 32-bit little-endian ELF with a .text section and a symbol table.
// syms: [{ name, addr, type: 0 (NOTYPE) | 2 (FUNC), bind: 0 (LOCAL) | 1 (GLOBAL) }]
function makeElf(syms) {
  const strs = [0];
  const strtab = (s) => { const o = strs.length; for (const c of s) strs.push(c.charCodeAt(0)); strs.push(0); return o; };
  const shnames = [0];
  const shname = (s) => { const o = shnames.length; for (const c of s) shnames.push(c.charCodeAt(0)); shnames.push(0); return o; };
  const symtab = new Uint8Array(16 * (syms.length + 1));
  const sv = new DataView(symtab.buffer);
  syms.forEach((s, i) => {
    const o = 16 * (i + 1);
    sv.setUint32(o, strtab(s.name), true);
    sv.setUint32(o + 4, s.addr, true);
    sv.setUint8(o + 12, (s.bind << 4) | s.type);
    sv.setUint16(o + 14, 1, true);  // section 1: .text
  });
  const text = new Uint8Array(0x40);
  const names = [shname('.text'), shname('.symtab'), shname('.strtab'), shname('.shstrtab')];
  const blobs = [text, symtab, Uint8Array.from(strs), Uint8Array.from(shnames)];
  let off = 52;
  const offsets = blobs.map((b) => { const o = off; off += b.length; return o; });
  const shoff = (off + 3) & ~3;
  const bytes = new Uint8Array(shoff + 40 * 5);
  const dv = new DataView(bytes.buffer);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]);
  dv.setUint32(32, shoff, true);
  dv.setUint16(46, 40, true);  // shentsize
  dv.setUint16(48, 5, true);   // shnum
  dv.setUint16(50, 4, true);   // shstrndx
  blobs.forEach((b, i) => bytes.set(b, offsets[i]));
  const types = [1, 2, 3, 3];
  for (let i = 0; i < 4; i++) {
    const o = shoff + 40 * (i + 1);
    dv.setUint32(o, names[i], true);
    dv.setUint32(o + 4, types[i], true);
    dv.setUint32(o + 16, offsets[i], true);
    dv.setUint32(o + 20, blobs[i].length, true);
    if (i === 1) { dv.setUint32(o + 24, 3, true); dv.setUint32(o + 36, 16, true); }  // .symtab -> .strtab
  }
  return bytes;
}

// What a build with debug info looks like: compiler labels at the same
// address as a function, before and after it in the symbol table.
// (A state name like ".LVL958" instead of "off_state" broke half the tests.)
const SYMS = [
  { name: '__vectors', addr: 0x00, type: 0, bind: 1 },
  { name: '.LFB154', addr: 0x20, type: 0, bind: 0 },
  { name: 'L0', addr: 0x20, type: 0, bind: 0 },
  { name: 'off_state', addr: 0x20, type: 2, bind: 0 },
  { name: '.LVL958', addr: 0x20, type: 0, bind: 0 },
  { name: '.Loc.3064', addr: 0x20, type: 0, bind: 0 },
  { name: '.L12', addr: 0x24, type: 0, bind: 0 },
  { name: '__divmodhi4', addr: 0x30, type: 0, bind: 1 },
  { name: 'steady_state', addr: 0x30, type: 2, bind: 1 },
  { name: '_div', addr: 0x30, type: 0, bind: 1 },
];

test('ELF: compiler labels are not loaded as symbols', () => {
  const { symbols } = loadElf(makeElf(SYMS), 0x100, 0x10);
  const names = symbols.map((s) => s.name).sort();
  assert.deepEqual(names, ['__divmodhi4', '__vectors', '_div', 'off_state', 'steady_state']);
});

test('ELF: a function name wins over labels at the same address, in any order', () => {
  for (const syms of [SYMS, [...SYMS].reverse()]) {
    const byAddr = functionsByAddress(loadElf(makeElf(syms), 0x100, 0x10).symbols);
    assert.equal(byAddr.get(0x20), 'off_state');
    assert.equal(byAddr.get(0x30), 'steady_state');
    assert.equal(byAddr.get(0x00), '__vectors');
  }
});

test('ELF: even without the label filter, typed functions win', () => {
  const symbols = SYMS.map((s) => ({ name: s.name, kind: 'func', addr: s.addr, typed: s.type === 2 }));
  for (const list of [symbols, [...symbols].reverse()]) {
    assert.equal(functionsByAddress(list).get(0x20), 'off_state');
  }
});
