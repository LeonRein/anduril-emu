// Firmware loaders: Intel HEX and ELF (with symbols)
// SPDX-License-Identifier: GPL-3.0-or-later

// returns { flash: Uint8Array, eeprom: Uint8Array|null, symbols: [] }
export function loadFirmware(bytes, flashSize, eepromSize) {
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    return loadElf(bytes, flashSize, eepromSize);
  }
  const text = new TextDecoder().decode(bytes);
  return loadHex(text, flashSize, eepromSize);
}

export function loadHex(text, flashSize, eepromSize) {
  const flash = new Uint8Array(flashSize).fill(0xff);
  let eeprom = null;
  let base = 0;
  let used = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] !== ':') throw new Error('not an Intel HEX file');
    const b = [];
    for (let i = 1; i < line.length; i += 2) b.push(parseInt(line.substr(i, 2), 16));
    const len = b[0], addr = (b[1] << 8) | b[2], type = b[3];
    let sum = 0;
    for (const x of b) sum = (sum + x) & 0xff;
    if (sum !== 0) throw new Error('HEX checksum error');
    if (type === 0) {
      const a = base + addr;
      for (let i = 0; i < len; i++) {
        const t = a + i;
        if (t < flashSize) { flash[t] = b[4 + i]; used = Math.max(used, t + 1); }
        else if (t >= 0x810000 && t < 0x810000 + eepromSize) {
          if (!eeprom) eeprom = new Uint8Array(eepromSize).fill(0xff);
          eeprom[t - 0x810000] = b[4 + i];
        }
      }
    } else if (type === 1) break;
    else if (type === 2) base = ((b[4] << 8) | b[5]) << 4;
    else if (type === 4) base = ((b[4] << 8) | b[5]) << 16;
  }
  return { flash, eeprom, symbols: [], used };
}

// Labels which the compiler and assembler make for themselves (.L123, .LVL958,
// .Loc.3064, .LFB154, L0, ...).  A build with debug info has thousands of them,
// often at the same address as a function, so they must never be used as names.
export function isLocalLabel(name, type, bind) {
  return type === 0 && bind === 0 && (name[0] === '.' || /^L\d+$/.test(name));
}

// address -> name of the code there.  A real function (STT_FUNC) wins over
// assembly labels at the same address; otherwise the first name wins.
export function functionsByAddress(symbols) {
  const names = new Map();
  for (const s of symbols) {
    if (s.kind !== 'func') continue;
    const old = names.get(s.addr);
    if (!old || (s.typed && !old.typed)) names.set(s.addr, s);
  }
  return new Map([...names].map(([addr, s]) => [addr, s.name]));
}

export function loadElf(bytes, flashSize, eepromSize) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint8(4) !== 1 || dv.getUint8(5) !== 1) throw new Error('need a 32-bit little-endian ELF');
  const u16 = (o) => dv.getUint16(o, true), u32 = (o) => dv.getUint32(o, true);
  const flash = new Uint8Array(flashSize).fill(0xff);
  let eeprom = null;
  let used = 0;
  const phoff = u32(28), phentsize = u16(42), phnum = u16(44);
  const shoff = u32(32), shentsize = u16(46), shnum = u16(48), shstrndx = u16(50);

  // program headers: load by physical (load) address
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    const type = u32(o), offset = u32(o + 4), paddr = u32(o + 12), filesz = u32(o + 16);
    if (type !== 1 || !filesz) continue;
    for (let j = 0; j < filesz; j++) {
      const t = paddr + j;
      if (t < flashSize) { flash[t] = bytes[offset + j]; used = Math.max(used, t + 1); }
      else if (t >= 0x810000 && t < 0x810000 + eepromSize) {
        if (!eeprom) eeprom = new Uint8Array(eepromSize).fill(0xff);
        eeprom[t - 0x810000] = bytes[offset + j];
      }
    }
  }

  // sections, for the symbol table
  const sections = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * shentsize;
    sections.push({ name: u32(o), type: u32(o + 4), addr: u32(o + 12), offset: u32(o + 16),
                    size: u32(o + 20), link: u32(o + 24), entsize: u32(o + 36) });
  }
  const str = (sec, off) => {
    let s = '';
    for (let p = sec.offset + off; bytes[p]; p++) s += String.fromCharCode(bytes[p]);
    return s;
  };
  const shstr = sections[shstrndx];
  for (const sec of sections) sec.nameStr = shstr ? str(shstr, sec.name) : '';

  const symbols = [];
  const symtab = sections.find((s) => s.type === 2);
  if (symtab) {
    const strtab = sections[symtab.link];
    const n = symtab.size / 16;
    for (let i = 1; i < n; i++) {
      const o = symtab.offset + i * 16;
      const name = str(strtab, u32(o));
      const value = u32(o + 4), size = u32(o + 8), info = dv.getUint8(o + 12), shndx = u16(o + 14);
      const type = info & 0xf, bind = info >> 4;
      if (!name || shndx === 0 || shndx >= 0xff00) continue;
      if (isLocalLabel(name, type, bind)) continue;
      const secName = sections[shndx]?.nameStr || '';
      if (type === 2 || (type === 0 && secName === '.text')) {
        // typed: a real function (STT_FUNC), not just an assembly label
        symbols.push({ name, kind: 'func', addr: value, size, typed: type === 2 });
      } else if (type === 1 && value < 0x800000) {
        symbols.push({ name, kind: 'flash', addr: value, size });
      } else if (value >= 0x800000 && value < 0x810000) {
        symbols.push({ name, kind: 'data', addr: value - 0x800000, size });
      }
    }
  }
  return { flash, eeprom, symbols, used };
}
