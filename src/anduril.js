// Anduril firmware introspection: state stack, config menus, settings.
// Works with an ELF that has its symbol table (avr-strip --strip-debug).
// Everything here is read-only; it never changes what the firmware does.
// SPDX-License-Identifier: GPL-3.0-or-later

const CHANNELS_X1C = ['Haupt-LEDs', 'Aux HSV', 'Aux Rot', 'Aux Gelb', 'Aux Grün', 'Aux Cyan', 'Aux Blau', 'Aux Lila', 'Aux Weiß'];

const ZERO_KEEPS = '0 Klicks = unverändert.';

// config menus of Anduril (as built for &hank-lume-x1-c, 2026)
// items: [name, what the number means]
export const MENUS = {
  ramp_config_state: {
    title: 'Rampen-Menü',
    open: 'Rampe: 7H',
    items: (ins) => [
      ['Untergrenze (Floor)', `Klicks = niedrigstes Level (1 bis 150). ${ZERO_KEEPS}`],
      ['Obergrenze (Ceiling)', `Gezählt von oben: 1 Klick = Level 150, 2 = 149, 21 = 130 usw. ${ZERO_KEEPS}`],
      ins.rampStyle() === 1
        ? ['Anzahl Stufen', `Klicks = Stufen der gestuften Rampe. ${ZERO_KEEPS}`]
        : ['Rampen-Tempo', `1 = schnellstes Tempo, 2 = halb so schnell, 3 = ein Drittel usw. ${ZERO_KEEPS}`],
    ],
  },
  simple_ui_config_state: {
    title: 'Simple-UI-Menü',
    open: 'Aus: 10H (im Advanced UI)',
    items: () => [
      ['Untergrenze (Floor)', `Klicks = niedrigstes Level. ${ZERO_KEEPS}`],
      ['Obergrenze (Ceiling)', `Gezählt von oben: 1 Klick = Level 150, 2 = 149 usw. ${ZERO_KEEPS}`],
      ['Anzahl Stufen', `Klicks = Stufen der Simple-UI-Rampe. ${ZERO_KEEPS}`],
      ['Turbo-Verhalten (2C)', '0 = kein Turbo, 1 = 2C geht direkt auf Turbo, 2 = 2C geht aufs Ceiling, von dort auf Turbo.'],
    ],
  },
  ramp_extras_config_state: {
    title: 'Rampen-Extras',
    open: 'Rampe: 10H',
    items: () => [
      ['Manual Memory ausschalten', 'Wählen genügt, Klicks sind egal: danach merkt sich die Lampe wieder automatisch die letzte Helligkeit.'],
      ['Manual-Memory-Timer', 'Klicks = Minuten, nach denen die Lampe wieder auf die gespeicherte Helligkeit geht. 0 = Timer aus.'],
      ['Nach dem Mond weiterrampen', '0 = beim Halten aus dem Aus nach dem Mond weiter hochrampen, 1 oder mehr = beim Mond bleiben.'],
      ['Turbo-Verhalten (2C)', '0 = kein Turbo, 1 = 2C geht direkt auf Turbo (Anduril 1), 2 = 2C aufs Ceiling, von dort auf Turbo (Anduril 2).'],
      ['Smooth Steps', '0 = aus (Helligkeit springt), 1 = an (sanfte Übergänge).'],
    ],
  },
  globals_config_state: {
    title: 'Globales Menü',
    open: 'Aus: 9H',
    items: () => [
      ['Tint-Rampe', '0 = stufenlos, 1 = nur Mitte, 2 oder mehr = Anzahl Stufen.'],
    ],
  },
  voltage_config_state: {
    title: 'Spannungs-Menü',
    open: 'Batteriecheck: 7H',
    items: () => [
      ['Spannungskorrektur', '20 = keine Korrektur, je Klick mehr oder weniger 0,01 V (19 = −0,01 V, 21 = +0,01 V). Halten zählt +10. 0 = unverändert.'],
      ['Spannungsanzeige nach dem Ausschalten', 'Klicks = Sekunden, die die Aux-LEDs nach dem Ausschalten die Akkufarbe zeigen. 0 = aus.'],
      ['Aux „niedrig“ beim Leuchten ab Level', '0 = nie, sonst Klicks = Level, ab dem die Aux-LEDs im Betrieb schwach leuchten.'],
      ['Aux „hoch“ beim Leuchten ab Level', '0 = nie, sonst Klicks = Level, ab dem die Aux-LEDs im Betrieb hell leuchten.'],
      ['Aux während des Leuchtens', '0 = aus, 1 = nur Taster-LED, 2 = nur RGB-Aux, 3 = beide.'],
    ],
  },
  thermal_config_state: {
    title: 'Temperatur-Menü',
    open: 'Temperaturcheck: 7H',
    items: () => [
      ['Aktuelle Temperatur', `Klicks = aktuelle Temperatur in °C (kalibriert den Sensor). Halten zählt +10. ${ZERO_KEEPS}`],
      ['Temperatur-Limit', `Limit = 30 °C + Klicks − 1 (z. B. 21 Klicks = 50 °C). Halten zählt +10. ${ZERO_KEEPS}`],
    ],
  },
  autolock_config_state: {
    title: 'Auto-Lock-Menü',
    open: 'Lockout: 10H',
    items: () => [
      ['Auto-Lock nach', 'Klicks = Minuten, nach denen die Lampe im Aus von selbst sperrt. 0 = aus.'],
    ],
  },
  tactical_config_state: {
    title: 'Tactical-Menü',
    open: 'Tactical: 7H',
    items: () => [1, 2, 3].map((n) => [`Slot ${n} (${n}H)`,
      'Klicks = Level 1 bis 150, Halten zählt +10. Werte über 150 wählen Strobe-Modi.']),
  },
  channel_mode_config_state: {
    title: 'Kanal-Menü',
    open: 'An: 9H (Advanced UI)',
    items: (ins) => {
      const mask = ins.channelsEnabled();
      return CHANNELS_X1C.map((name, i) => [name,
        `1 Klick = an, nicht klicken = aus.${mask === undefined ? '' : (mask >> i) & 1 ? ' Zurzeit: an.' : ' Zurzeit: aus.'}`]);
    },
  },
};

export class AndurilInspector {
  constructor(board) {
    this.board = board;
    const mcu = board.mcu;
    this.mcu = mcu;
    const syms = board.symbols;
    const data = (name) => syms.find((s) => s.kind === 'data' && s.name === name);
    const dataPrefix = (p) => syms.find((s) => s.kind === 'data' && s.name.startsWith(p));
    this.sym = {
      stack: data('state_stack'), stackLen: data('state_stack_len'),
      configStep: dataPrefix('config_step.'), entryStep: dataPrefix('entry_step.'),
      entryValue: data('number_entry_value'),
      cfg: data('cfg'),
    };
    this.funcAddr = new Map();
    for (const s of syms) if (s.kind === 'func') this.funcAddr.set(s.name, s.addr);

    // static analysis: number of items in each menu (ldi r20, N before
    // jumping to config_state_base), and where some settings live
    this.menuSteps = {};
    for (const name of Object.keys(MENUS)) {
      const n = this.findLdiR20(name);
      if (n !== undefined) this.menuSteps[name] = n;
    }
    this.chanMaskAddr = this.firstLds('channel_mode_config_save', 4);
    this.rampStyleAddr = this.firstLds('ramp_config_save', 12);

    this.last = { step: -1, entry: -1, value: -1, top: '' };
    this.stepAt = 0; this.entryAt = 0;
  }

  word(byteAddr) { const f = this.mcu.flash; return f[byteAddr] | (f[byteAddr + 1] << 8); }

  findLdiR20(func) {
    const a = this.funcAddr.get(func);
    if (a === undefined) return undefined;
    for (let i = 0; i < 12; i++) {
      const w = this.word(a + 2 * i);
      if ((w & 0xf0f0) === 0xe040) return (w & 0x0f) | ((w >> 4) & 0xf0);  // ldi r20, K
    }
    return undefined;
  }

  firstLds(func, maxWords) {
    const a = this.funcAddr.get(func);
    if (a === undefined) return undefined;
    for (let i = 0; i < maxWords; i++) {
      const w = this.word(a + 2 * i);
      if ((w & 0xfe0f) === 0x9000) {
        const addr = this.word(a + 2 * i + 2);
        const cfg = this.sym.cfg;
        if (cfg && addr >= cfg.addr && addr < cfg.addr + cfg.size) return addr;
        return undefined;
      }
    }
    return undefined;
  }

  read(sym, n = 1) {
    if (!sym) return undefined;
    let v = 0;
    for (let i = 0; i < n; i++) v |= this.mcu.read(sym.addr + i) << (8 * i);
    return v;
  }

  channelsEnabled() {
    if (this.chanMaskAddr === undefined) return undefined;
    return this.mcu.read(this.chanMaskAddr) | (this.mcu.read(this.chanMaskAddr + 1) << 8);
  }

  rampStyle() {
    if (this.rampStyleAddr === undefined) return 0;
    return this.mcu.read(this.rampStyleAddr);
  }

  // names of the states on the stack, bottom first
  stack() {
    const len = this.read(this.sym.stackLen);
    if (len === undefined || !this.sym.stack) return [];
    const out = [];
    for (let i = 0; i < Math.min(len, 8); i++) {
      const p = this.mcu.read(this.sym.stack.addr + 2 * i) | (this.mcu.read(this.sym.stack.addr + 2 * i + 1) << 8);
      out.push(this.board.funcByAddr.get(p * 2) || `0x${(p * 2).toString(16)}`);
    }
    return out;
  }

  // call once per frame; returns null or a description of the active menu
  menu(now, buttonDown) {
    const stack = this.stack();
    let idx = -1;
    for (let i = stack.length - 1; i >= 0; i--) if (MENUS[stack[i]]) { idx = i; break; }
    if (idx < 0) { this.last = { step: -1, entry: -1, value: -1, top: '' }; return null; }
    const id = stack[idx];
    const def = MENUS[id];
    const items = def.items(this);
    const numSteps = this.menuSteps[id] ?? items.length;
    while (items.length < numSteps) items.push([`Punkt ${items.length + 1}`, '']);
    items.length = numSteps;

    const top = stack[stack.length - 1];
    const step = this.read(this.sym.configStep) ?? 0;
    const entry = this.read(this.sym.entryStep) ?? 0;
    const value = this.read(this.sym.entryValue) ?? 0;
    const inEntry = top === 'number_entry_state';
    if (step !== this.last.step || top !== this.last.top) this.stepAt = now;
    if (inEntry && (entry !== this.last.entry || value !== this.last.value || top !== this.last.top)) this.entryAt = now;
    this.last = { step, entry, value, top };

    const m = { id, title: def.title, open: def.open, items, numSteps, step, value };
    if (inEntry) {
      if (entry === 0) { m.phase = 'pause'; m.remaining = Math.max(0, 0.5 - (now - this.entryAt)); m.total = 0.5; }
      else if (entry === 1) { m.phase = 'entry'; m.remaining = Math.max(0, 3 - (now - this.entryAt)); m.total = 3; }
      else { m.phase = 'saving'; }
    } else if (buttonDown) {
      if (step > numSteps) { m.phase = 'end'; }
      else { m.phase = 'select'; m.remaining = Math.max(0, (step ? 1.5 : 0.1) - (now - this.stepAt)); m.total = step ? 1.5 : 0.1; }
    } else {
      m.phase = 'done';
    }
    return m;
  }
}
