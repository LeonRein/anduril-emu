// Browser front end for the Anduril emulator
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Layout rule: the stage (left) shows what the light does and what the
// firmware is doing right now; the right column shows how the LEDs are
// driven, firmware internals, and the controls.  No value appears twice.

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
// what the switch does in some common states (shown when no menu is open)
const STATE_ACTIONS = {
  off_state: '1C on · 1H moon · 2C ceiling · 3C battery check · 4C lockout · 10H Simple/Advanced UI',
  smooth_povd_state: '1C on · 2C ceiling · 3C battery check · 4C lockout',
  steady_state: '1C off · 1H ramp · 2C turbo · 3C channel / ramp style · 4C lockout · 7H ramp config · 9H channels',
  lockout_state: '1H / 2H moon · 3C unlock · 4C on · 3H next channel',
  battcheck_state: '1C off · 2C next blinky mode · 7H voltage config',
  tempcheck_state: '1C off · 2C next blinky mode · 7H thermal config',
  strobe_state: '1C off · 2C next mode · 1H / 2H faster or brighter / slower or dimmer',
  tactical_state: '1H high · 2H low · 3H strobe · 6C exit · 7H tactical config',
};
const CHANNEL_NAMES = ['Main LEDs', 'Aux HSV', 'Aux red', 'Aux yellow', 'Aux green', 'Aux cyan', 'Aux blue', 'Aux purple', 'Aux white'];
const PATH_NAMES = ['none', 'moon (path 1)', 'low (path 2)', 'high (path 3)'];

// ---------- persistence (per-viewer convenience only) ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const toB64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// ---------- emulator setup ----------
// the light being emulated, and the firmware running on it
let Board = BOARDS[0];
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
let saveTimer = 0;
let lastState = '';
let lastChannel = -1;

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
    menu.reset();
    $('err').hidden = true;
  } catch (e) {
    showError(`Could not load the firmware: ${e.message}`);
    return false;
  }
  const ver = board.versionString();
  $('board-name').textContent = `${Board.info.name} · ${Board.info.mcu}`;
  $('drv-main-title').textContent = `Main LED (${Board.info.driver})`;
  $('drv-enable-name').textContent = Board.hw.enableName;
  $('drv-fet-row-dt').hidden = $('drv-fet').hidden = !Board.hw.fet;
  $('main-sub').textContent = `${Board.info.outputLabel} · bar: position on the ramp`;
  $('board').value = Board.info.id;
  $('fw-line').textContent = `${fw.name} · ${board.flashUsed} bytes${ver ? ' · version ' + ver : ''}`;
  lastState = ''; lastChannel = -1;
  presses.reset();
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

// ---------- switch presses, logged in Anduril notation (3C, 9H, ...) ----------
// (timing roughly like Anduril's: a release longer than ~0.3 s ends a
//  click sequence, a press longer than ~0.4 s is a hold)
const presses = {
  count: 0, downAt: 0, upAt: 0, open: false,
  reset() { this.count = 0; this.open = false; },
  down(t) {
    if (!(this.open && t - this.upAt < 0.3)) { this.flush(); this.count = 0; }
    this.count++; this.open = true; this.downAt = t;
  },
  up(t) {
    const held = t - this.downAt;
    if (held >= 0.4) { log(`${this.count}H (held ${held.toFixed(1)} s)`, 'btn'); this.open = false; }
    else this.upAt = t;
  },
  tick(t) { if (this.open && !buttonHeld && t - this.upAt >= 0.3) this.flush(); },
  flush() { if (this.open) log(`${this.count}C`, 'btn'); this.open = false; },
};

function setButton(down) {
  if (down === buttonHeld) return;
  advance(performance.now());
  buttonHeld = down;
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
$('batt').addEventListener('input', () => {
  const v = parseFloat($('batt').value);
  $('batt-out').textContent = `${v.toFixed(2)} V`;
  if (board) board.setBattery(v);
});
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

let factoryArmed = false;
$('btn-factory').addEventListener('click', () => {
  if (!factoryArmed) {
    factoryArmed = true; $('factory-confirm').hidden = false;
    setTimeout(() => { factoryArmed = false; $('factory-confirm').hidden = true; }, 4000);
    return;
  }
  factoryArmed = false; $('factory-confirm').hidden = true;
  store.del(eepromKey());
  log('Settings cleared');
  boot(null);
});

$('file').addEventListener('change', async () => {
  const f = $('file').files[0];
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  const prev = fw;
  const prevBoard = Board;
  // pick the light by the firmware's model number, if we know it
  try {
    const probe = new Board(bytes);
    const B = boardForModel(probe.versionString());
    if (B) Board = B;
  } catch { /* boot() reports the error */ }
  fw = { name: f.name, bytes };
  const saved = store.get(eepromKey());
  if (!boot(saved ? fromB64(saved) : null)) { fw = prev; Board = prevBoard; boot(null); }
  $('file').value = '';
});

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

// ---------- readouts ----------
function fmtOutput(v, fet) {
  if (fet) return 'FET turbo';
  const u = Board.info.unit === '%' ? ' %' : ' lm';
  if (v <= 0) return '0' + u;
  if (v < 0.001) return `${v.toPrecision(2)}${u}`;
  if (v < 0.01) return `${v.toFixed(4)}${u}`;
  if (v < 1) return `${v.toFixed(3)}${u}`;
  if (v < 100) return `${v.toFixed(1)}${u}`;
  return `${Math.round(v)}${u}`;
}
const fmtMa = (v) => v <= 0 ? '0' : v < 0.1 ? v.toFixed(3) : v < 10 ? v.toFixed(2) : v.toFixed(1);
// the same perceived-brightness scale for every bar on the stage
// Bars show the output as a position on the firmware's own ramp (read from
// its tables), so they fill at a constant speed while ramping.
const AUX_UNITS_MAX = 1530;  // aw2016 units at full scale (30 mA, PWM 255)
function mainBar(lm) {
  const t = board.rampTables().main;
  if (!t) return lmToB(lm);
  return Math.min(1, LumeBoard.rampPosition(t, lm) / 150);
}
function auxBar(ma, i) {
  const t = board.rampTables().aux;
  const u = ma / AUX_FULL_MA[i];
  if (!t) return Math.min(1, u);
  return Math.min(1, LumeBoard.rampPosition(t, u * AUX_UNITS_MAX) / 150);
}

function renderOutputs(o) {
  const fetOn = o.mainInfo.fet && o.mainNow > 0;
  $('val-main').textContent = fmtOutput(o.mainOutput, fetOn);
  $('bar-main').style.width = `${mainBar(o.mainOutput) * 100}%`;
  const [r, g, bl] = o.auxMilliamps;
  $('val-aux').textContent = `${fmtMa(r)} / ${fmtMa(g)} / ${fmtMa(bl)} mA`;
  [r, g, bl].forEach((v, i) => { $('bar-' + 'rgb'[i]).style.width = `${auxBar(v, i) * 100}%`; });
  const look = auxLook(o.auxMilliamps);
  $('aux-swatch').style.background = look
    ? `rgb(${look.chroma.map((c) => Math.round(255 * c * (0.35 + 0.65 * look.bright))).join(',')})` : '';
  const bt = o.buttonLed;
  $('val-btn').textContent = bt > 0.5 ? 'high' : bt > 0.01 ? 'low' : 'off';
  $('bar-btn').style.width = bt > 0.5 ? '100%' : bt > 0.01 ? '40%' : '0';
  sw.style.setProperty('--btnled', bt > 0.01 ? `rgba(160,200,255,${0.35 + 0.65 * bt})` : 'transparent');
  sw.style.setProperty('--btnglow', `${Math.round(bt * 18)}px`);
}

function renderDriver(o) {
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
  // aw2016 LED1 = green, LED2 = red, LED3 = blue on this board
  for (const [id, ch] of [['r', 1], ['g', 0], ['b', 2]]) {
    const cfg = reg[0x31 + ch];
    const on = board.aw.active && (reg[0x30] & (1 << ch));
    $('drv-aw-' + id).textContent = on
      ? `current ${cfg & 15}/15 · PWM ${reg[0x34 + ch]}/255${cfg & 0x10 ? ' · breathing pattern' : ''}`
      : 'off';
  }
}

function renderFirmware(o, raw, act, mem, ch) {
  const stack = inspector.stack().filter((n) => n !== 'default_state' && n !== 'channel_mode_state');
  $('fw-state').textContent = stack.length ? stack.join(' › ') : raw;
  $('fw-level').textContent = `actual ${act} · memorized ${mem} (of 150)`;
  $('fw-channel').textContent = `${ch} · ${CHANNEL_NAMES[ch] || '?'}`;
  const mask = inspector.channelsEnabled();
  if (mask !== undefined) {
    const names = CHANNEL_NAMES.filter((_, i) => (mask >> i) & 1);
    $('fw-enabled').textContent = names.length ? names.join(', ') : 'none';
  } else $('fw-enabled').textContent = 'unknown';
  $('fw-cpu').textContent = `${(board.mcu.freq / 1e6).toFixed(1)} MHz · ${o.sleeping ? 'sleeping' : 'running'}`;
  $('fw-time').textContent = `${o.time.toFixed(1)} s`;
}

// ---------- status line and menu assistant (next to the switch) ----------
const menu = {
  prev: null, lastEntry: null, saved: null, key: '',
  reset() { this.prev = null; this.lastEntry = null; this.saved = null; this.key = ''; },
};

function renderNow(o, raw, act, ch) {
  const m = inspector.menu(o.time, buttonHeld);
  const cur = m && m.step >= 1 && m.step <= m.numSteps ? m.items[m.step - 1] : null;

  // remember the value being entered, to confirm it once the menu closes
  if (m && (m.phase === 'entry' || m.phase === 'saving') && cur) {
    menu.lastEntry = { title: m.title, item: cur[0], value: m.value };
  }
  if (m && m.phase === 'select') menu.lastEntry = null;
  if (!m && menu.lastEntry) {
    const e = menu.lastEntry;
    menu.saved = { text: `${e.title}: "${e.item}" set to ${e.value}.`, until: o.time + 4 };
    log(`Saved: ${e.item} = ${e.value}`);
    menu.lastEntry = null;
  }

  let state, msg = '', bar = null;
  if (m) {
    state = `<b>${esc(m.title)}</b>${cur ? `<span class="sep">›</span>${m.step} ${esc(cur[0])}` : ''}`;
    switch (m.phase) {
      case 'select':
        bar = m;
        msg = !m.step ? '<strong>Keep holding</strong> …'
          : `<strong>Let go now</strong> to set this item.`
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
  } else {
    const name = STATE_NAMES[raw] || raw;
    state = `<b>${esc(name)}</b><span class="sep">·</span>${esc(CHANNEL_NAMES[ch] || '?')}`
      + (act ? `<span class="sep">·</span>level ${act} / 150` : '');
    if (menu.saved && o.time < menu.saved.until) msg = `<strong>Saved.</strong> ${esc(menu.saved.text)}`;
    else {
      menu.saved = null;
      const acts = STATE_ACTIONS[raw];
      msg = 'Hold <kbd>Enter</kbd> / <kbd>Space</kbd> or press the button.'
        + (acts ? `<span class="acts">${acts.split(' · ').map((a) => a.replace(/^(\S+)/, '<code>$1</code>')).join(' · ')}</span>` : '');
    }
  }
  $('now-state').innerHTML = state;
  $('now-msg').innerHTML = msg;
  $('now-barwrap').hidden = !(bar && bar.total);
  if (bar && bar.total) $('now-bar').style.width = `${100 * (1 - bar.remaining / bar.total)}%`;

  // compact item list: one line per item, the explanation only on the current one
  const list = $('mh-items');
  if (!m) { list.hidden = true; menu.key = ''; return m; }
  list.hidden = false;
  const key = m.id + '|' + m.step + '|' + m.items.map((i) => i[1]).join('|');
  if (key === menu.key) return m;
  menu.key = key;
  list.innerHTML = m.items.map((it, i) => {
    const [desc, status] = it[1].split(/ Currently: /);
    const isCur = i + 1 === m.step;
    return `<li class="${isCur ? 'cur' : ''}"><span class="n">${i + 1}</span><span>${esc(it[0])}</span>`
      + `<span class="st">${status ? esc(status.replace(/\.$/, '')) : ''}</span>`
      + (isCur ? `<span class="ex">${esc(desc)}</span>` : '') + '</li>';
  }).join('');
  return m;
}

function render(o) {
  drawLight(o);
  renderOutputs(o);
  renderDriver(o);
  const raw = board.stateName() || '?';
  const act = board.readVar('actual_level'), mem = board.readVar('memorized_level');
  const ch = board.readVar('channel_mode');
  renderFirmware(o, raw, act, mem, ch);
  const inMenu = !!renderNow(o, raw, act, ch);
  presses.tick(o.time);
  if (raw !== lastState) {
    if (lastState && !inMenu && raw !== 'number_entry_state') log(`Mode: ${STATE_NAMES[raw] || raw}`);
    lastState = raw;
  }
  if (ch !== lastChannel) { if (lastChannel >= 0 && !inMenu) log(`Channel: ${CHANNEL_NAMES[ch] || ch}`); lastChannel = ch; }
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
