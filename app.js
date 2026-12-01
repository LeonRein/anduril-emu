// Browser front end for the Anduril emulator
// SPDX-License-Identifier: GPL-3.0-or-later

import { LumeX1C } from './src/boards/lume-x1-c.js';
import { defaultFirmware } from './firmware/default.js';
import { AndurilInspector } from './src/anduril.js';

const $ = (id) => document.getElementById(id);

const STATE_NAMES = {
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
  number_entry_state: 'Number entry',
  ramp_config_state: 'Ramp config',
  simple_ui_config_state: 'Simple UI config',
  channel_mode_config_state: 'Channel modes',
  globals_config_state: 'Misc config',
  voltage_config_state: 'Voltage config',
  thermal_config_state: 'Thermal config',
  autolock_config_state: 'Auto-lock config',
  tactical_config_state: 'Tactical config',
  ramp_extras_config_state: 'Ramp extras',
  factory_reset_state: 'Factory reset',
};
const CHANNEL_NAMES = ['Main LEDs', 'Aux HSV', 'Aux red', 'Aux yellow', 'Aux green', 'Aux cyan', 'Aux blue', 'Aux purple', 'Aux white'];
const PATH_NAMES = ['off', 'moon', 'low', 'high'];

// ---------- persistence (per-viewer convenience only) ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const toB64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// ---------- emulator setup ----------
let fw = { name: defaultFirmware.name, bytes: fromB64(defaultFirmware.base64) };
let board = null;
let inspector = null;
let prevMenu = null;
let savedMsg = null;
let speed = 1;
let lastTs = performance.now();
let buttonHeld = false;
let saveTimer = 0;
let lastState = '';
let lastChannel = -1;

const eepromKey = () => `anduril-emu:eeprom:${fw.name}:${fw.bytes.length}`;

function makeBoard(eeprom) {
  const b = new LumeX1C(fw.bytes, {
    eeprom,
    battery: parseFloat($('batt').value),
    temperature: parseFloat($('temp').value),
  });
  b.aw.pwmCurve = $('curve').value;
  b.mcu.on('eeprom', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => store.set(eepromKey(), toB64(b.eepromBytes())), 300);
  });
  if (buttonHeld) b.setButton(true);  // e.g. holding the button while "inserting the battery"
  return b;
}

function boot(eeprom) {
  try {
    board = makeBoard(eeprom);
    inspector = new AndurilInspector(board);
    prevMenu = null; savedMsg = null;
    $('err').hidden = true;
  } catch (e) {
    showError(`Could not load the firmware: ${e.message}`);
    return false;
  }
  const ver = board.versionString();
  $('fw-line').textContent = `${fw.name} · ${board.flashUsed} Bytes${ver ? ' · Version ' + ver : ''}`;
  lastState = ''; lastChannel = -1;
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

// ---------- button ----------
function setButton(down) {
  if (down === buttonHeld) return;
  advance(performance.now());
  buttonHeld = down;
  if (board) board.setButton(down);
  $('switch').classList.toggle('down', down);
  $('switch').setAttribute('aria-pressed', down ? 'true' : 'false');
  log(down ? 'Switch pressed' : 'Switch released', true);
}

const sw = $('switch');
sw.addEventListener('pointerdown', (e) => { e.preventDefault(); sw.setPointerCapture(e.pointerId); setButton(true); });
sw.addEventListener('pointerup', () => setButton(false));
sw.addEventListener('pointercancel', () => setButton(false));
sw.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target;
  if (t && (t.tagName === 'SELECT' || t.tagName === 'INPUT' && t.type === 'file')) return;
  if (t && t.tagName === 'BUTTON') return;  // let buttons work normally
  e.preventDefault();
  if (!e.repeat) setButton(true);
});
document.addEventListener('keyup', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { if (buttonHeld) { e.preventDefault(); setButton(false); } }
});
window.addEventListener('blur', () => setButton(false));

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
  fw = { name: f.name, bytes };
  const saved = store.get(eepromKey());
  if (!boot(saved ? fromB64(saved) : null)) { fw = prev; boot(null); }
  $('file').value = '';
});

// ---------- log ----------
function log(msg, quiet) {
  const t = board ? board.time : 0;
  const li = document.createElement('li');
  li.innerHTML = `<span>${t.toFixed(2)} s</span><span></span>`;
  li.lastChild.textContent = msg;
  const ul = $('log');
  ul.prepend(li);
  while (ul.children.length > 60) ul.lastChild.remove();
}

// ---------- drawing ----------
const cv = $('view');
const ctx = cv.getContext('2d');
const W = cv.width, CX = W / 2, CY = W / 2;
const MAX_LM = LumeX1C.info.maxLumens;

// perceived brightness 0..1 on a log scale (covers moonlight to turbo)
const lmToB = (lm) => lm <= 0 ? 0 : Math.min(1, Math.log10(1 + lm * 1000) / Math.log10(1 + MAX_LM * 1000));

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
  const b = lmToB(o.mainLumens);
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

function fmtLm(lm) {
  if (lm <= 0) return '0 lm';
  if (lm < 0.01) return `${lm.toFixed(4)} lm`;
  if (lm < 1) return `${lm.toFixed(3)} lm`;
  if (lm < 100) return `${lm.toFixed(1)} lm`;
  return `${Math.round(lm)} lm`;
}

function render(o) {
  drawLight(o);
  const [r, g, bl] = o.auxMilliamps;
  $('ro-lm').textContent = fmtLm(o.mainLumens);
  const mi = o.mainInfo;
  $('ro-path').textContent = o.mainLumens > 0
    ? `${PATH_NAMES[mi.path]} · DAC ${mi.dac} · ${(mi.vref / 1000).toFixed(mi.vref === 2500 ? 1 : 3)} V`
    : 'off';
  $('ro-aux').textContent = `${(r + g + bl).toFixed(2)} mA`;
  $('ro-auxdet').textContent = `R ${r.toFixed(2)} · G ${g.toFixed(2)} · B ${bl.toFixed(2)}`;
  // bars: linear, as a share of each color's full scale
  for (const [i, id, v] of [[0, 'r', r], [1, 'g', g], [2, 'b', bl]]) {
    const pct = v > 0 ? Math.max(1.5, Math.min(100, 100 * v / AUX_FULL_MA[i])) : 0;
    $('bar-' + id).style.width = `${pct}%`;
    $('num-' + id).textContent = `${v.toFixed(3)} mA`;
  }
  const bt = o.buttonLed;
  $('bar-btn').style.width = `${bt * 100}%`;
  $('num-btn').textContent = bt > 0.5 ? 'high' : bt > 0.01 ? 'low' : 'off';
  sw.style.setProperty('--btnled', bt > 0.01 ? `rgba(160,200,255,${0.35 + 0.65 * bt})` : 'transparent');
  sw.style.setProperty('--btnglow', `${Math.round(bt * 18)}px`);

  const raw = board.stateName() || '?';
  const nice = STATE_NAMES[raw] || raw;
  $('st-state').textContent = nice;
  $('st-raw').textContent = raw;
  $('ro-state').textContent = nice;
  const act = board.readVar('actual_level'), mem = board.readVar('memorized_level');
  const ch = board.readVar('channel_mode');
  $('st-level').textContent = `actual ${act} · memorized ${mem}`;
  $('ro-level').textContent = `Level ${act} / 150`;
  $('st-channel').textContent = `${ch} · ${CHANNEL_NAMES[ch] || '?'}`;
  $('st-time').textContent = `${o.time.toFixed(1)} s`;
  $('st-cpu').textContent = `${(board.mcu.freq / 1e6).toFixed(1)} MHz · ${o.sleeping ? 'sleeping' : 'running'}`;
  const mask = inspector.channelsEnabled();
  if (mask !== undefined) {
    const names = CHANNEL_NAMES.filter((_, i) => (mask >> i) & 1);
    $('st-enabled').textContent = names.length ? names.join(', ') : 'none';
  } else $('st-enabled').textContent = 'unknown';
  renderMenu(inspector.menu(o.time, buttonHeld), o.time);
  if (raw !== lastState) { if (lastState) log(`Mode: ${nice}`); lastState = raw; }
  if (ch !== lastChannel) { if (lastChannel >= 0 && !prevMenu) log(`Channel: ${CHANNEL_NAMES[ch] || ch}`); lastChannel = ch; }
}

function esc(t) { return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

let menuKey = '';
function renderMenu(m, now) {
  // remember what was just saved, to show it for a moment afterwards
  if (prevMenu && !m && prevMenu.step >= 1 && prevMenu.step <= prevMenu.numSteps
      && (prevMenu.phase === 'entry' || prevMenu.phase === 'saving')) {
    const it = prevMenu.items[prevMenu.step - 1];
    savedMsg = { text: `${prevMenu.title}: "${it[0]}" set to ${prevMenu.value}.`, until: now + 4 };
    log(`Saved: ${it[0]} = ${prevMenu.value}`);
  }
  prevMenu = m;
  if (!m) {
    $('mh-active').hidden = true;
    $('mh-idle').hidden = false;
    if (savedMsg && now < savedMsg.until) $('mh-idle').textContent = savedMsg.text;
    else if (savedMsg) { savedMsg = null; $('mh-idle').innerHTML = MH_IDLE; }
    menuKey = '';
    return;
  }
  $('mh-idle').hidden = true;
  $('mh-active').hidden = false;
  $('mh-title').textContent = m.title;
  $('mh-open').textContent = `opened with ${m.open}`;
  const cur = m.step >= 1 && m.step <= m.numSteps ? m.items[m.step - 1] : null;
  let html = '';
  switch (m.phase) {
    case 'select':
      if (!m.step) html = '<strong>Keep holding</strong> the switch …';
      else html = `Item ${m.step}: <strong>${esc(cur[0])}</strong>. <strong>Let go now</strong> to set it.`
        + (m.step < m.numSteps ? ` Keep holding for item ${m.step + 1}.` : ' Holding longer exits the menu without changes.');
      break;
    case 'end': html = 'End of the menu. <strong>Letting go</strong> exits without changes.'; break;
    case 'pause': html = `Get ready to enter a value for <strong>${esc(cur ? cur[0] : 'item ' + m.step)}</strong> …`; break;
    case 'entry':
      html = `<strong>Click now</strong>: value = number of clicks (holding counts +10). So far: <strong>${m.value}</strong>. `
        + `Saved in ${m.remaining.toFixed(1)} s.`
        + (cur && cur[1] ? `<br><span style="color:#aeb8c3">${esc(cur[1])}</span>` : '');
      break;
    case 'saving': html = `Saved: <strong>${m.value}</strong>.`; break;
    default: html = 'Menu open …';
  }
  $('mh-now').innerHTML = html;
  const showBar = m.total && (m.phase === 'select' || m.phase === 'entry' || m.phase === 'pause');
  $('mh-barwrap').hidden = !showBar;
  if (showBar) $('mh-bar').style.width = `${100 * (1 - m.remaining / m.total)}%`;
  const key = m.id + '|' + m.step + '|' + m.items.map((i) => i[1]).join('|');
  if (key !== menuKey) {
    menuKey = key;
    $('mh-items').innerHTML = m.items.map((it, i) =>
      `<li class="${i + 1 === m.step ? 'cur' : ''}"><span class="n">${i + 1}</span><span class="t">${esc(it[0])}<span>${esc(it[1])}</span></span></li>`).join('');
  }
}

function frame(ts) {
  advance(ts);
  if (board) render(board.takeOutputs());
  requestAnimationFrame(frame);
}

// ---------- start ----------
const MH_IDLE = $('mh-idle').innerHTML;
const saved = store.get(eepromKey());
boot(saved ? fromB64(saved) : null);
markSpeed();
requestAnimationFrame((ts) => { lastTs = ts; frame(ts); });
