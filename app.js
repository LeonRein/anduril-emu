// Browser front end for the Anduril emulator
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Layout rule: everything needed while holding the switch is on the stage,
// in fixed slots (light, outputs or menu items, status, guidance).  Things
// used between presses are at the top of the right column; developer
// internals are in a collapsed section.  No value appears twice.

import { BOARDS, LumeBoard, boardForModel } from './src/boards/lume.js';
import { defaultFirmwares } from './firmware/default.js';
import { AndurilInspector } from './src/anduril.js';

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const STATE_NAMES = {
  default_state: 'Starting',
  off_state: 'Off',
  steady_state: 'Ramp',
  lockout_state: 'Lockout',
  battcheck_state: 'Battery check',
  tempcheck_state: 'Temperature check',
  smooth_povd_state: 'Voltage display',
  strobe_state: 'Strobe / blinky',
  beacon_state: 'Beacon',
  sos_state: 'SOS',
  momentary_state: 'Momentary',
  tactical_state: 'Tactical',
  version_check_state: 'Version check',
  factory_reset_state: 'Factory reset',
};
// what the switch does, per UI mode (shown when no menu is open)
const ACTIONS = {
  simple: {
    off_state: '1C on · 1H moon · 2C top · 3C battery check · 4C lockout · 7C/7H aux · 10H Advanced UI',
    smooth_povd_state: '1C on · 1H moon · 2C top · 3C battery check · 4C lockout',
    steady_state: '1C off · 1H ramp · 2C top / back · 3C stepped or smooth ramp · 4C lockout',
    lockout_state: '1H moon · 2H low · 3C unlock · 4C on · 7C/7H aux',
    battcheck_state: '1C off',
  },
  advanced: {
    off_state: '1C on · 1H moon · 2C top · 3C battery check · 3H strobes · 4C lockout · 7C/7H aux · 9H misc config · 10C Simple UI · 10H Simple UI config',
    smooth_povd_state: '1C on · 1H moon · 2C top · 3C battery check · 3H strobes · 4C lockout',
    steady_state: '1C off · 1H ramp · 2C turbo / back · 3C channel or ramp style · 4C lockout · 7H ramp config · 9H channels · 10C manual memory · 10H ramp extras',
    lockout_state: '1H moon · 2H low · 3C unlock · 4C on · 7C/7H aux · 10H auto-lock',
    battcheck_state: '1C off · 2C next blinky mode · 7H voltage config',
    tempcheck_state: '1C off · 2C next blinky mode · 7H thermal config',
    strobe_state: '1C off · 2C next mode · 1H / 2H faster or brighter / slower or dimmer',
    tactical_state: '1H high · 2H low · 3H strobe · 6C exit · 7H tactical config',
  },
};
// strobe modes in Anduril's order (strobe_mode_te; all enabled on these lights)
const STROBE_NAMES = ['Party strobe', 'Tactical strobe', 'Police strobe', 'Lightning', 'Candle', 'Bike flasher'];
const BLINKY_STATES = { battcheck_state: 'Battery check', tempcheck_state: 'Temperature check', version_check_state: 'Version check' };
const CHANNEL_NAMES = ['Main LEDs', 'Aux HSV', 'Aux red', 'Aux yellow', 'Aux green', 'Aux cyan', 'Aux blue', 'Aux purple', 'Aux white'];
const PATH_NAMES = ['none', 'moon (path 1)', 'low (path 2)', 'high (path 3)'];
const coarse = window.matchMedia && matchMedia('(pointer: coarse)').matches;

// ---------- persistence (per-viewer convenience only) ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const toB64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// ---------- emulator setup ----------
let Board = BOARDS[0];  // the light being emulated
const defaultFw = (B) => {
  const d = defaultFirmwares.find((f) => f.board === B.info.id);
  return d ? { name: d.name, bytes: fromB64(d.base64) } : null;
};
let fw = defaultFw(Board);
let board = null;
let inspector = null;
let speed = 1;
let lastTs = performance.now();
let buttonHeld = false;
let pressedOnce = false;
let saveTimer = 0;
let lastState = '';
let lastChannel = -1;
let lastSimple;

const eepromKey = () => `anduril-emu:eeprom:${Board.info.id}:${fw.name}:${fw.bytes.length}`;

function makeBoard(eeprom) {
  const b = new Board(fw.bytes, {
    eeprom,
    battery: parseFloat($('batt').value),
    temperature: parseFloat($('temp').value),
  });
  b.aw.pwmCurve = $('curve').value;
  b.mcu.on('eeprom', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => store.set(eepromKey(), toB64(b.eepromBytes())), 300);
  });
  if (buttonHeld) b.setButton(true);  // e.g. holding the switch while "inserting the battery"
  return b;
}

function boot(eeprom) {
  try {
    board = makeBoard(eeprom);
    inspector = new AndurilInspector(board);
    $('err').hidden = true;
  } catch (e) {
    showError(`Could not load the firmware: ${e.message}`);
    return false;
  }
  menu.reset(); blinks.reset(); auto.reset(); presses.reset();
  const ver = board.versionString();
  $('board').value = Board.info.id;
  $('fw-line').textContent = ver ? `firmware ${ver}` : fw.name;
  $('fw-file').textContent = `${fw.name} · ${board.flashUsed} bytes · ${Board.info.mcu}`;
  $('drv-main-title').textContent = `Main LED (${Board.info.driver})`;
  $('drv-enable-name').textContent = Board.hw.enableName;
  $('drv-fet-row-dt').hidden = $('drv-fet').hidden = !Board.hw.fet;
  lastState = ''; lastChannel = -1; lastSimple = undefined;
  log('Battery inserted (boot)');
  return true;
}

function showError(msg) { $('err').textContent = msg; $('err').hidden = false; }

// ---------- time ----------
function advance(ts) {
  const dt = Math.min(Math.max((ts - lastTs) / 1000, 0), 0.1);
  lastTs = ts;
  if (board && speed > 0) {
    board.run(dt * speed);
    if (board.mcu.cpu.halted) {
      showError(`The CPU stopped: ${board.mcu.cpu.haltReason}`);
      speed = 0; markSpeed();
    }
  }
}

// ---------- switch presses, in Anduril notation (3C, 9H, ...) ----------
// (timing roughly like Anduril's: a release longer than ~0.3 s ends a
//  click sequence, a press longer than ~0.4 s is a hold)
const presses = {
  count: 0, downAt: 0, upAt: 0, open: false, lastActivity: -10, chip: null,
  reset() { this.count = 0; this.open = false; this.chip = null; this.lastActivity = -10; },
  down(t) {
    if (!(this.open && t - this.upAt < 0.3)) { this.flush(); this.count = 0; }
    this.count++; this.open = true; this.downAt = t; this.lastActivity = t;
  },
  up(t) {
    this.lastActivity = t;
    const held = t - this.downAt;
    if (held >= 0.4) { this.show(`${this.count}H`, ` (held ${held.toFixed(1)} s)`); this.open = false; }
    else this.upAt = t;
  },
  tick(t) { if (this.open && !buttonHeld && t - this.upAt >= 0.3) this.flush(); },
  flush() { if (this.open) this.show(`${this.count}C`, ''); this.open = false; },
  show(text, extra) {
    log(text + extra, 'btn');
    this.chip = { text, until: (board ? board.time : 0) + 2.5 };
  },
};

function setButton(down) {
  if (down === buttonHeld) return;
  advance(performance.now());
  buttonHeld = down;
  if (down) pressedOnce = true;
  if (board) {
    board.setButton(down);
    if (down) presses.down(board.time); else presses.up(board.time);
  }
  $('switch').classList.toggle('down', down);
  $('switch').setAttribute('aria-pressed', down ? 'true' : 'false');
}

const sw = $('switch');
sw.addEventListener('pointerdown', (e) => { e.preventDefault(); sw.setPointerCapture(e.pointerId); setButton(true); });
sw.addEventListener('pointerup', () => setButton(false));
sw.addEventListener('pointercancel', () => setButton(false));
sw.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target;
  // keep keyboard use of the other controls working
  if (t && t !== sw && ['BUTTON', 'SELECT', 'SUMMARY', 'A'].includes(t.tagName)) return;
  if (t && t.tagName === 'INPUT' && t.type === 'file') return;
  e.preventDefault();
  if (!e.repeat) setButton(true);
});
document.addEventListener('keyup', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && buttonHeld) { e.preventDefault(); setButton(false); }
});
window.addEventListener('blur', () => setButton(false));
// after a mouse click on a control, give the keyboard back to the switch
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, summary');
  if (b && e.detail > 0) b.blur();
});

// ---------- controls ----------
function setBattery(v) {
  $('batt').value = v;
  $('batt-out').textContent = `${v.toFixed(2)} V`;
  if (board) board.setBattery(v);
}
$('batt').addEventListener('input', () => setBattery(parseFloat($('batt').value)));
for (const b of document.querySelectorAll('[data-v]')) {
  b.addEventListener('click', () => { setBattery(parseFloat(b.dataset.v)); log(`Battery set to ${b.dataset.v} V`); });
}
$('temp').addEventListener('input', () => {
  const v = parseFloat($('temp').value);
  $('temp-out').textContent = `${v} °C`;
  if (board) board.setTemperature(v);
});
$('curve').addEventListener('change', () => { if (board) board.aw.pwmCurve = $('curve').value; });

function markSpeed() {
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.setAttribute('aria-pressed', parseFloat(b.dataset.speed) === speed ? 'true' : 'false');
  }
}
for (const b of document.querySelectorAll('[data-speed]')) {
  b.addEventListener('click', () => { advance(performance.now()); speed = parseFloat(b.dataset.speed); markSpeed(); });
}

$('btn-power').addEventListener('click', () => {
  advance(performance.now());
  log('Battery removed');
  boot(board ? board.eepromBytes() : null);
});

let factoryArmed = false;
$('btn-factory').addEventListener('click', () => {
  if (!factoryArmed) {
    factoryArmed = true; $('factory-confirm').hidden = false;
    setTimeout(() => { factoryArmed = false; $('factory-confirm').hidden = true; }, 4000);
    return;
  }
  factoryArmed = false; $('factory-confirm').hidden = true;
  store.del(eepromKey());
  log('Saved settings cleared');
  boot(null);
});

$('file').addEventListener('change', async () => {
  const f = $('file').files[0];
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  const prev = fw, prevBoard = Board;
  // pick the light by the firmware's model number, if we know it
  try {
    const B = boardForModel(new Board(bytes).versionString());
    if (B) Board = B;
  } catch { /* boot() reports the error */ }
  fw = { name: f.name, bytes };
  const saved = store.get(eepromKey());
  if (!boot(saved ? fromB64(saved) : null)) { fw = prev; Board = prevBoard; boot(null); }
  $('file').value = '';
});

$('board').innerHTML = BOARDS.map((B) => `<option value="${B.info.id}">${B.info.name}</option>`).join('');
$('board').addEventListener('change', () => {
  const B = BOARDS.find((x) => x.info.id === $('board').value);
  if (!B || B === Board) return;
  advance(performance.now());
  Board = B;
  fw = defaultFw(B);
  const saved = store.get(eepromKey());
  log(`Light: ${B.info.name}`);
  boot(saved ? fromB64(saved) : null);
});

// collapsible sections remember their state
for (const [id, def] of [['dev', false], ['ref', false]]) {
  const el = $(id);
  const v = store.get(`anduril-emu:open:${id}`);
  el.open = v === null ? def : v === '1';
  el.addEventListener('toggle', () => store.set(`anduril-emu:open:${id}`, el.open ? '1' : '0'));
}

// ---------- event log ----------
function log(msg, cls) {
  const t = board ? board.time : 0;
  const li = document.createElement('li');
  if (cls) li.className = cls;
  li.innerHTML = `<span>${t.toFixed(2)} s</span><span></span>`;
  li.lastChild.textContent = msg;
  const ul = $('log');
  ul.prepend(li);
  while (ul.children.length > 80) ul.lastChild.remove();
}

// ---------- drawing ----------
const cv = $('view');
const ctx = cv.getContext('2d');
const W = cv.width, CX = W / 2, CY = W / 2;

// perceived brightness 0..1 on a log scale (covers moonlight to turbo)
// fallback brightness scale (firmware without symbols): log of the output
const lmToB = (v) => {
  const max = board.outputFor(Board.hw.unitsAtMax);
  return v <= 0 ? 0 : Math.min(1, Math.log10(1 + v / max * 3e6) / Math.log10(1 + 3e6));
};

// Aux LEDs: light from the three colors adds up linearly, so mix the color in
// linear light and only then apply the eye's (log-like) brightness response.
// Full scale per color is 30 mA times the aw2016 color balance (15:4:5 of 15),
// so equal fractions of full scale make white.
const AUX_FULL_MA = [30, 8, 10];  // red, green, blue
function auxLook(mA) {
  const u = mA.map((v, i) => Math.max(0, v) / AUX_FULL_MA[i]);
  const top = Math.max(u[0], u[1], u[2]);
  if (top <= 0) return null;
  // chroma: linear ratios, encoded for the screen (sRGB-like gamma)
  const chroma = u.map((x) => Math.pow(x / top, 1 / 2.2));
  // perceived brightness 0..1 of the brightest color
  const bright = Math.min(1, Math.log10(1 + top * 2000) / Math.log10(2001));
  return { chroma, bright };
}

function drawLight(o) {
  const b = mainBar(o.mainOutput);
  const aux = auxLook(o.auxMilliamps);
  ctx.clearRect(0, 0, W, W);
  // background: the light also brightens the surroundings a bit
  ctx.fillStyle = '#07090c';
  ctx.fillRect(0, 0, W, W);

  // bezel
  let gr = ctx.createRadialGradient(CX - 80, CY - 120, 40, CX, CY, 335);
  gr.addColorStop(0, '#5b636c'); gr.addColorStop(0.55, '#2c3238'); gr.addColorStop(1, '#15191d');
  ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(CX, CY, 330, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#0a0c0f'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(CX, CY, 286, 0, Math.PI * 2); ctx.stroke();

  // optic (TIR), slightly lit by the LEDs
  gr = ctx.createRadialGradient(CX, CY, 10, CX, CY, 282);
  const optic = 18 + 60 * b;
  gr.addColorStop(0, `rgb(${optic + 20},${optic + 22},${optic + 26})`);
  gr.addColorStop(1, '#0d1013');
  ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(CX, CY, 282, 0, Math.PI * 2); ctx.fill();
  // optic facets
  ctx.strokeStyle = 'rgba(255,255,255,0.05)'; ctx.lineWidth = 1.5;
  for (let rr = 60; rr < 280; rr += 24) { ctx.beginPath(); ctx.arc(CX, CY, rr, 0, Math.PI * 2); ctx.stroke(); }

  // aux LEDs around the emitter
  const auxPos = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [dx, dy] of auxPos) {
    const x = CX + dx * 92, y = CY + dy * 92;
    ctx.fillStyle = '#20252b'; ctx.fillRect(x - 13, y - 13, 26, 26);
    if (aux) {
      const k = aux.bright;
      const [cr, cg, cb] = aux.chroma.map((c) => Math.round(255 * c));
      const c = `rgba(${cr},${cg},${cb},`;
      const rad = 30 + 120 * k;
      gr = ctx.createRadialGradient(x, y, 2, x, y, rad);
      gr.addColorStop(0, c + (0.25 + 0.75 * k) + ')'); gr.addColorStop(1, c + '0)');
      ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
      // the LED itself: its color, dimmed toward the unlit gray at low brightness
      const mix = (v) => Math.round(58 + (v - 58) * (0.3 + 0.7 * k));
      ctx.fillStyle = `rgb(${mix(cr)},${mix(cg)},${mix(cb)})`;
    } else ctx.fillStyle = '#3a4048';
    ctx.fillRect(x - 8, y - 8, 16, 16);
  }

  // main emitter
  ctx.fillStyle = '#d8c79a'; ctx.fillRect(CX - 34, CY - 34, 68, 68);
  ctx.fillStyle = b > 0 ? `rgb(255,${Math.round(236 + 14 * b)},${Math.round(200 + 40 * b)})` : '#e9d9a8';
  ctx.fillRect(CX - 26, CY - 26, 52, 52);
  if (b > 0) {
    const rad = 60 + 420 * b;
    gr = ctx.createRadialGradient(CX, CY, 10, CX, CY, rad);
    gr.addColorStop(0, `rgba(255,250,240,${0.55 + 0.45 * b})`);
    gr.addColorStop(0.35, `rgba(255,244,225,${0.25 * b + 0.1})`);
    gr.addColorStop(1, 'rgba(255,240,220,0)');
    ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(CX, CY, rad, 0, Math.PI * 2); ctx.fill();
    if (b > 0.7) {  // very bright: bloom over everything
      ctx.fillStyle = `rgba(255,250,242,${(b - 0.7) * 1.6})`;
      ctx.fillRect(0, 0, W, W);
    }
  }
}

// ---------- DOM helpers: only write when something changed ----------
const domCache = new Map();
function setText(id, t) { if (domCache.get(id) !== t) { domCache.set(id, t); $(id).textContent = t; } }
function setHtml(id, h) { if (domCache.get(id) !== h) { domCache.set(id, h); $(id).innerHTML = h; } }

// ---------- outputs (stage side slot) ----------
function fmtOutput(v, fet) {
  if (fet) return 'FET turbo';
  const u = Board.info.unit === '%' ? ' %' : ' lm';
  if (v <= 0) return 'off';
  // 2 significant digits below 1, then 1 decimal, then none (never 1e-6)
  if (v < 1) return `${v.toFixed(Math.min(8, 1 - Math.floor(Math.log10(v))))}${u}`;
  if (v < 100) return `${v.toFixed(1)}${u}`;
  return `${Math.round(v)}${u}`;
}
const fmtMa = (v) => v <= 0 ? '0' : v < 0.1 ? v.toFixed(3) : v < 10 ? v.toFixed(2) : v.toFixed(1);

// Bars show the output as a position on the firmware's own ramp (read from
// its tables), so they fill at a constant speed while ramping.
const AUX_UNITS_MAX = 1530;  // aw2016 units at full scale (30 mA, PWM 255)
function mainBar(v) {
  const t = board.rampTables().main;
  if (!t) return lmToB(v);
  return Math.min(1, LumeBoard.rampPosition(t, v) / 150);
}
function auxBar(ma, i) {
  const t = board.rampTables().aux;
  const u = ma / AUX_FULL_MA[i];
  if (!t) return Math.min(1, u);
  return Math.min(1, LumeBoard.rampPosition(t, u * AUX_UNITS_MAX) / 150);
}

function renderOutputs(o) {
  const fetOn = o.mainInfo.fet && o.mainNow > 0;
  setText('val-main', fmtOutput(o.mainOutput, fetOn));
  $('bar-main').style.width = `${mainBar(o.mainOutput) * 100}%`;
  const [r, g, bl] = o.auxMilliamps;
  const sum = r + g + bl;
  setText('val-aux', sum > 0 ? `${fmtMa(sum)} mA` : 'off');
  [r, g, bl].forEach((v, i) => {
    $('bar-' + 'rgb'[i]).style.width = `${auxBar(v, i) * 100}%`;
    setText('ma-' + 'rgb'[i], fmtMa(v));
  });
  const look = auxLook(o.auxMilliamps);
  $('aux-swatch').style.background = look
    ? `rgb(${look.chroma.map((c) => Math.round(255 * c * (0.35 + 0.65 * look.bright))).join(',')})` : '';
  const bt = o.buttonLed;
  setText('val-btn', bt > 0.5 ? 'high' : bt > 0.01 ? 'low' : 'off');
  sw.style.setProperty('--btnled', bt > 0.01 ? `rgba(160,200,255,${0.35 + 0.65 * bt})` : 'transparent');
  sw.style.setProperty('--btnglow', `${Math.round(bt * 18)}px`);
}

// ---------- developer section (only drawn while open) ----------
function renderDeveloper(o, raw, act, mem) {
  const stack = inspector.stack().filter((n) => n !== 'default_state' && n !== 'channel_mode_state');
  $('fw-state').textContent = stack.length ? stack.join(' › ') : raw;
  $('fw-level').textContent = `actual ${act} · memorized ${mem} (of 150)`;
  const mask = inspector.channelsEnabled();
  if (mask !== undefined) {
    const names = CHANNEL_NAMES.filter((_, i) => (mask >> i) & 1);
    $('fw-enabled').textContent = names.length ? names.join(', ') : 'none';
  } else $('fw-enabled').textContent = 'unknown';
  $('fw-cpu').textContent = `${(board.mcu.freq / 1e6).toFixed(1)} MHz · ${o.sleeping ? 'sleeping' : 'running'} · ${o.time.toFixed(1)} s since boot`;

  const mi = o.mainInfo;
  $('drv-enable').textContent = mi.enabled ? 'on' : 'off';
  $('drv-fet').textContent = mi.fet ? 'on (direct drive, unregulated)' : 'off';
  $('drv-path').textContent = PATH_NAMES[mi.path];
  const vref = mi.vref / 1000;
  $('drv-dac').textContent = `${mi.dac} / 1023 of Vref ${vref.toFixed(vref === 2.5 ? 1 : 3)} V = ${(mi.dac / 1023 * mi.vref).toFixed(1)} mV`;
  const reg = board.aw.reg;
  const imax = [15, 30, 5, 10][reg[0x04] & 3];
  $('drv-aw').textContent = board.aw.active
    ? `active · IMAX ${imax} mA · LEDs ${reg[0x30] & 7 ? 'enabled' : 'disabled'}` : 'standby';
  // aw2016 LED1 = green, LED2 = red, LED3 = blue on these boards
  for (const [id, ch] of [['r', 1], ['g', 0], ['b', 2]]) {
    const cfg = reg[0x31 + ch];
    const on = board.aw.active && (reg[0x30] & (1 << ch));
    $('drv-aw-' + id).textContent = on
      ? `current ${cfg & 15}/15 · PWM ${reg[0x34 + ch]}/255${cfg & 0x10 ? ' · breathing pattern' : ''}`
      : 'off';
  }
}

// ---------- number blinks (battery check, temperature check, version) ----------
// Anduril blinks each digit as N blinks, with a longer pause between digits;
// a zero is one very short blink.
const blinks = {
  state: null, digits: [], count: 0, zero: false, on: false, onAt: 0, offAt: 0,
  reset() { this.state = null; this.digits = []; this.count = 0; this.on = false; },
  text() {
    const d = this.digits.slice();
    if (this.count) d.push(`${this.zero ? 0 : this.count}…`);
    return d.join(' · ');
  },
  update(raw, lit, t) {
    if (!BLINKY_STATES[raw]) {
      if (this.count) this.endDigit();
      if (this.state && this.digits.length) log(`${BLINKY_STATES[this.state]} blinked ${this.text()}`, 'auto');
      this.reset();
      return;
    }
    if (this.state !== raw) { this.reset(); this.state = raw; }
    if (lit && !this.on) {
      if (this.count && t - this.offAt > 0.7) this.endDigit();
      this.on = true; this.onAt = t; this.count++; this.zero = false;
    } else if (!lit && this.on) {
      this.on = false; this.offAt = t;
      this.zero = this.count === 1 && t - this.onAt < 0.06;
    } else if (!lit && this.count && t - this.offAt > 0.7) {
      this.endDigit();
    }
  },
  endDigit() { this.digits.push(this.zero ? 0 : this.count); this.count = 0; this.zero = false; },
};

// ---------- brightness changes not caused by the switch ----------
const auto = {
  from: null, to: null, at: 0, prev: undefined, busyAt: -10,
  reset() { this.from = null; this.prev = undefined; this.busyAt = -10; },
  update(raw, act, inMenu, t) {
    // ignore changes right after the switch was used or a menu closed
    // (fading to the new level is part of what the switch did)
    if (raw !== 'steady_state' || inMenu || !act) { this.prev = undefined; this.from = null; this.busyAt = t; return; }
    const quiet = !buttonHeld && t - presses.lastActivity > 1.5 && t - this.busyAt > 1.5;
    if (quiet && this.prev !== undefined && act !== this.prev) {
      if (this.from === null) this.from = this.prev;
      this.to = act; this.at = t;
    }
    if (this.from !== null && (!quiet || t - this.at > 1)) {
      if (this.from !== this.to) {
        log(`Level ${this.from} → ${this.to} by itself (low battery, heat or sunset timer)`, 'auto');
      }
      this.from = null;
    }
    this.prev = act;
  },
};

// ---------- status line, guidance, menu (next to the switch) ----------
const menu = {
  lastEntry: null, saved: null, key: '',
  reset() { this.lastEntry = null; this.saved = null; this.key = ''; },
};

function actionsHtml(raw, simple) {
  const acts = ACTIONS[simple === false ? 'advanced' : 'simple'][raw];
  if (!acts) return '';
  return `<span class="acts">${acts.split(' · ').map((a) => a.replace(/^(\S+)/, '<code>$1</code>')).join(' · ')}</span>`;
}

function renderNow(o, raw, act, ch, simple) {
  const m = inspector.menu(o.time, buttonHeld);
  const cur = m && m.step >= 1 && m.step <= m.numSteps ? m.items[m.step - 1] : null;

  // remember the value being entered, to confirm it once the menu closes
  if (m && (m.phase === 'entry' || m.phase === 'saving') && cur) {
    menu.lastEntry = { title: m.title, item: cur[0], desc: cur[1], value: m.value };
  }
  if (m && m.phase === 'select') menu.lastEntry = null;
  if (!m && menu.lastEntry) {
    const e = menu.lastEntry;
    const noChange = e.value === 0 && /0 clicks = no change/.test(e.desc);
    menu.saved = {
      text: noChange ? `${e.title}: "${e.item}" not changed (0 clicks).` : `${e.title}: "${e.item}" set to ${e.value}.`,
      until: o.time + 4,
    };
    log(noChange ? `No change: ${e.item}` : `Saved: ${e.item} = ${e.value}`);
    menu.lastEntry = null;
  }

  // status line
  // (only values which stay put during animations: no per-flash levels,
  //  and the chip keeps its space when it's not shown)
  const badge = simple === undefined ? '' : `<span class="badge">${simple ? 'Simple UI' : 'Advanced UI'}</span>`;
  const chipOn = presses.chip && o.time < presses.chip.until;
  const chip = `<span class="chip${chipOn ? '' : ' off'}">${chipOn ? esc(presses.chip.text) : '00'}</span>`;
  let state;
  if (m) {
    state = `<b>${esc(m.title)}</b>${cur ? `<span class="sep">›</span>${m.step} ${esc(cur[0])}` : ''}`;
  } else if (raw === 'strobe_state') {
    const st = board.readVar('current_strobe_type');
    state = `<b>${esc(STROBE_NAMES[st] || `Strobe mode ${st}`)}</b>`;
  } else {
    const name = STATE_NAMES[raw] || raw;
    state = `<b>${esc(name)}</b><span class="sep">·</span><span title="channel ${ch}">${esc(CHANNEL_NAMES[ch] || '?')}</span>`
      + (raw === 'steady_state' || raw === 'momentary_state'
        ? `<span class="sep">·</span>level&nbsp;<span class="lvl">${act}</span>&nbsp;/ 150` : '');
  }
  setHtml('now-state', state + badge + chip);

  // guidance
  let msg = '', bar = null;
  if (m) {
    switch (m.phase) {
      case 'select':
        bar = m;
        msg = !m.step ? '<strong>Keep holding</strong> …'
          : '<strong>Let go now</strong> to set this item.'
            + (m.step < m.numSteps ? ` Keep holding for item ${m.step + 1}.` : ' Holding longer exits without changes.');
        break;
      case 'end': msg = 'End of the menu. <strong>Let go</strong> to exit without changes.'; break;
      case 'pause': bar = m; msg = 'Get ready to click …'; break;
      case 'entry':
        bar = m;
        msg = `<strong>Click now:</strong> value = clicks (hold = +10). So far <strong>${m.value}</strong>, saved in ${m.remaining.toFixed(1)} s.`;
        break;
      default:
        msg = menu.lastEntry ? `Saving <strong>${menu.lastEntry.value}</strong> …` : '';
    }
  } else if (menu.saved && o.time < menu.saved.until) {
    msg = `<strong>${/not changed/.test(menu.saved.text) ? 'No change.' : 'Saved.'}</strong> ${esc(menu.saved.text)}`;
  } else {
    menu.saved = null;
    if (blinks.state) {
      msg = `Blinking: <strong class="digits">${blinks.text() || '…'}</strong>`
        + (blinks.state === 'battcheck_state' ? ' (volts, then hundredths)' : '');
    } else if (!pressedOnce) {
      msg = coarse ? 'Press and hold the round button to use the switch.'
        : 'Switch: hold <kbd>Enter</kbd> / <kbd>Space</kbd>, or press the round button.';
    }
    msg += actionsHtml(raw, simple);
  }
  setHtml('now-msg', msg);
  const showBar = !!(bar && bar.total);
  $('now-barwrap').classList.toggle('off', !showBar);
  if (showBar) $('now-bar').style.width = `${100 * (1 - bar.remaining / bar.total)}%`;

  // side slot: outputs normally, the menu items while a menu is open
  $('outputs').hidden = !!m;
  $('menu-side').hidden = !m;
  if (!m) { menu.key = ''; return m; }
  setText('mh-title', `${m.title} · opened with ${m.open}`);
  const key = m.id + '|' + m.step + '|' + m.items.map((i) => i[1]).join('|');
  if (key === menu.key) return m;
  menu.key = key;
  $('mh-items').innerHTML = m.items.map((it, i) => {
    const status = it[1].split(/ Currently: /)[1];
    const isCur = i + 1 === m.step;
    return `<li class="${isCur ? 'cur' : ''}"><span class="n">${i + 1}</span><span>${esc(it[0])}</span>`
      + `<span class="st">${status ? esc(status.replace(/\.$/, '')) : ''}</span></li>`;
  }).join('');
  $('mh-desc').textContent = cur ? cur[1].split(/ Currently: /)[0] : '';
  return m;
}

function render(o) {
  drawLight(o);
  renderOutputs(o);
  const raw = board.stateName() || '?';
  const act = board.readVar('actual_level'), mem = board.readVar('memorized_level');
  const ch = board.readVar('channel_mode');
  const simple = inspector.simpleUi();
  if ($('dev').open) renderDeveloper(o, raw, act, mem);
  blinks.update(raw, o.mainPeak > 0, o.time);
  const inMenu = !!renderNow(o, raw, act, ch, simple);
  presses.tick(o.time);
  auto.update(raw, act, inMenu, o.time);
  if (raw !== lastState) {
    if (lastState && !inMenu && raw !== 'number_entry_state') log(`Mode: ${STATE_NAMES[raw] || raw}`);
    lastState = raw;
  }
  if (ch !== lastChannel) { if (lastChannel >= 0 && !inMenu) log(`Channel: ${CHANNEL_NAMES[ch] || ch}`); lastChannel = ch; }
  if (simple !== lastSimple) {
    if (lastSimple !== undefined && simple !== undefined) log(`Now in ${simple ? 'Simple' : 'Advanced'} UI`, 'auto');
    lastSimple = simple;
  }
}

function frame(ts) {
  advance(ts);
  if (board) render(board.takeOutputs());
  requestAnimationFrame(frame);
}

// ---------- start ----------
const saved = store.get(eepromKey());
boot(saved ? fromB64(saved) : null);
markSpeed();
requestAnimationFrame((ts) => { lastTs = ts; frame(ts); });
