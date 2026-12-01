// Anduril firmware introspection: state stack, config menus, settings.
// Works with an ELF that has its symbol table (avr-strip --strip-debug).
// Everything here is read-only; it never changes what the firmware does.
// SPDX-License-Identifier: GPL-3.0-or-later

const CHANNELS_X1C = ['Main LEDs', 'Aux HSV', 'Aux red', 'Aux yellow', 'Aux green', 'Aux cyan', 'Aux blue', 'Aux purple', 'Aux white'];

const ZERO_KEEPS = '0 clicks = no change.';

// config menus of Anduril (as built for &hank-lume-x1-c, 2026)
// items: [name, what the number means]
export const MENUS = {
  ramp_config_state: {
    title: 'Ramp config',
    open: 'Ramp: 7H',
    items: (ins) => [
      ['Floor', `Clicks = lowest level (1 to 150). ${ZERO_KEEPS}`],
      ['Ceiling', `Counted from the top: 1 click = level 150, 2 = 149, 21 = 130, and so on. ${ZERO_KEEPS}`],
      ins.rampStyle() === 1
        ? ['Number of steps', `Clicks = steps in the stepped ramp. ${ZERO_KEEPS}`]
        : ['Ramp speed', `1 = fastest, 2 = half as fast, 3 = a third, and so on. ${ZERO_KEEPS}`],
    ],
  },
  simple_ui_config_state: {
    title: 'Simple UI config',
    open: 'Off: 10H (in Advanced UI)',
    items: () => [
      ['Floor', `Clicks = lowest level. ${ZERO_KEEPS}`],
      ['Ceiling', `Counted from the top: 1 click = level 150, 2 = 149, and so on. ${ZERO_KEEPS}`],
      ['Number of steps', `Clicks = steps in the Simple UI ramp. ${ZERO_KEEPS}`],
      ['Turbo style (2C)', '0 = no turbo, 1 = 2C goes straight to turbo, 2 = 2C goes to the ceiling, then to turbo.'],
    ],
  },
  ramp_extras_config_state: {
    title: 'Ramp extras',
    open: 'Ramp: 10H',
    items: () => [
      ['Turn off manual memory', 'Selecting it is enough, clicks don\'t matter: the light goes back to remembering the last brightness automatically.'],
      ['Manual memory timer', 'Clicks = minutes after which the light goes back to the saved brightness. 0 = timer off.'],
      ['Ramp after moon', '0 = when holding from off, keep ramping up after moon; 1 or more = stay at moon.'],
      ['Turbo style (2C)', '0 = no turbo, 1 = 2C goes straight to turbo (Anduril 1), 2 = 2C goes to the ceiling, then to turbo (Anduril 2).'],
      ['Smooth steps', '0 = off (brightness jumps), 1 = on (smooth transitions).'],
    ],
  },
  globals_config_state: {
    title: 'Misc config',
    open: 'Off: 9H',
    items: () => [
      ['Tint ramp style', '0 = smooth, 1 = middle only, 2 or more = number of steps.'],
    ],
  },
  voltage_config_state: {
    title: 'Voltage config',
    open: 'Batt check: 7H',
    items: () => [
      ['Voltage correction', '20 = no correction, each click more or less is 0.01 V (19 = -0.01 V, 21 = +0.01 V). Holding counts +10. 0 = no change.'],
      ['Voltage display after turning off', 'Clicks = seconds the aux LEDs show the battery color after turning off. 0 = off.'],
      ['Aux "low" while on, from level', '0 = never, otherwise clicks = level at which the aux LEDs glow low while the light is on.'],
      ['Aux "high" while on, from level', '0 = never, otherwise clicks = level at which the aux LEDs glow high while the light is on.'],
      ['Aux while on', '0 = off, 1 = button LED only, 2 = RGB aux only, 3 = both.'],
    ],
  },
  thermal_config_state: {
    title: 'Thermal config',
    open: 'Temp check: 7H',
    items: () => [
      ['Current temperature', `Clicks = current temperature in °C (calibrates the sensor). Holding counts +10. ${ZERO_KEEPS}`],
      ['Temperature limit', `Limit = 30 °C + clicks - 1 (for example 21 clicks = 50 °C). Holding counts +10. ${ZERO_KEEPS}`],
    ],
  },
  autolock_config_state: {
    title: 'Auto-lock config',
    open: 'Lockout: 10H',
    items: () => [
      ['Auto-lock after', 'Clicks = minutes after which the light locks itself while off. 0 = off.'],
    ],
  },
  tactical_config_state: {
    title: 'Tactical config',
    open: 'Tactical: 7H',
    items: () => [1, 2, 3].map((n) => [`Slot ${n} (${n}H)`,
      'Clicks = level 1 to 150, holding counts +10. Values above 150 select strobe modes.']),
  },
  channel_mode_config_state: {
    title: 'Channel modes',
    open: 'On: 9H (Advanced UI)',
    items: (ins) => {
      const mask = ins.channelsEnabled();
      return CHANNELS_X1C.map((name, i) => [name,
        `1 click = on, no click = off.${mask === undefined ? '' : (mask >> i) & 1 ? ' Currently: on.' : ' Currently: off.'}`]);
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
    // cfg.simple_ui_active: the second config byte ramp_update_config() reads
    this.simpleUiAddr = this.nthLds('ramp_update_config', 2, 8);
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

  // address of the nth LDS (1-based) into cfg in a function's first words
  nthLds(func, n, maxWords) {
    const a = this.funcAddr.get(func);
    const cfg = this.sym.cfg;
    if (a === undefined || !cfg) return undefined;
    let seen = 0;
    for (let i = 0; i < maxWords; i++) {
      const w = this.word(a + 2 * i);
      if ((w & 0xfe0f) === 0x9000) {
        const addr = this.word(a + 2 * i + 2);
        if (addr >= cfg.addr && addr < cfg.addr + cfg.size && ++seen === n) return addr;
        i++;
      }
    }
    return undefined;
  }

  // true in Simple UI, false in Advanced UI, undefined if unknown
  simpleUi() {
    if (this.simpleUiAddr === undefined) return undefined;
    return this.mcu.read(this.simpleUiAddr) !== 0;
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
    while (items.length < numSteps) items.push([`Item ${items.length + 1}`, '']);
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
