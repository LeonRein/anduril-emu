// Browser front end for the Anduril emulator
// SPDX-License-Identifier: GPL-3.0-or-later

import { LumeX1C } from './src/boards/lume-x1-c.js';
import { defaultFirmware } from './firmware/default.js';
import { AndurilInspector } from './src/anduril.js';

const $ = (id) => document.getElementById(id);

const STATE_NAMES = {
  off_state: 'Aus',
  steady_state: 'Rampe',
  lockout_state: 'Lockout',
  battcheck_state: 'Batteriecheck',
  tempcheck_state: 'Temperaturcheck',
  smooth_povd_state: 'Spannungsanzeige',
  strobe_state: 'Strobe / Blinkmodi',
  beacon_state: 'Beacon',
  sos_state: 'SOS',
  momentary_state: 'Momentary',
  tactical_state: 'Tactical',
  version_check_state: 'Versionsanzeige',
  config_state: 'Konfigurationsmenü',
  ramp_config_state: 'Rampen-Konfiguration',
  channel_mode_config_state: 'Kanal-Menü',
  globals_config_state: 'Globale Einstellungen',
  voltage_config_state: 'Spannungs-Menü',
  thermal_config_state: 'Temperatur-Menü',
  manual_memory_timer_config_state: 'Memory-Timer-Menü',
  ramp_extras_config_state: 'Rampen-Extras',
  sunset_timer_state: 'Sunset-Timer',
  factory_reset_state: 'Werksreset',
};
const CHANNEL_NAMES = ['Haupt-LEDs', 'Aux HSV', 'Aux Rot', 'Aux Gelb', 'Aux Grün', 'Aux Cyan', 'Aux Blau', 'Aux Lila', 'Aux Weiß'];
const PATH_NAMES = ['aus', 'Mond', 'niedrig', 'hoch'];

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
    showError(`Firmware konnte nicht geladen werden: ${e.message}`);
    return false;
  }
  const ver = board.versionString();
  $('fw-line').textContent = `${fw.name} · ${board.flashUsed} Bytes${ver ? ' · Version ' + ver : ''}`;
  lastState = ''; lastChannel = -1;
  log('Akku eingesetzt (Neustart)');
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
      showError(`Die CPU ist angehalten: ${board.mcu.cpu.haltReason}`);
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
  log(down ? 'Taste gedrückt' : 'Taste losgelassen', true);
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
  log('Akku entnommen');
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
  log('Einstellungen gelöscht');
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
const maToB = (ma) => ma <= 0 ? 0 : Math.min(1, Math.log10(1 + ma * 200) / Math.log10(1 + 30 * 200));

function drawLight(o) {
  const b = lmToB(o.mainLumens);
  const [r, g, bl] = o.auxMilliamps.map(maToB);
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
  const auxB = Math.max(r, g, bl);
  const col = (k) => Math.round(40 + 215 * k);
  for (const [dx, dy] of auxPos) {
    const x = CX + dx * 92, y = CY + dy * 92;
    ctx.fillStyle = '#20252b'; ctx.fillRect(x - 13, y - 13, 26, 26);
    if (auxB > 0) {
      const c = `rgba(${col(r)},${col(g)},${col(bl)},`;
      gr = ctx.createRadialGradient(x, y, 2, x, y, 30 + 120 * auxB);
      gr.addColorStop(0, c + (0.35 + 0.65 * auxB) + ')'); gr.addColorStop(1, c + '0)');
      ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(x, y, 30 + 120 * auxB, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgb(${col(r)},${col(g)},${col(bl)})`;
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
    : 'aus';
  $('ro-aux').textContent = `${(r + g + bl).toFixed(2)} mA`;
  $('ro-auxdet').textContent = `R ${r.toFixed(2)} · G ${g.toFixed(2)} · B ${bl.toFixed(2)}`;
  for (const [id, v] of [['r', r], ['g', g], ['b', bl]]) {
    $('bar-' + id).style.width = `${maToB(v) * 100}%`;
    $('num-' + id).textContent = `${v.toFixed(3)} mA`;
  }
  const bt = o.buttonLed;
  $('bar-btn').style.width = `${bt * 100}%`;
  $('num-btn').textContent = bt > 0.5 ? 'hoch' : bt > 0.01 ? 'niedrig' : 'aus';
  sw.style.setProperty('--btnled', bt > 0.01 ? `rgba(160,200,255,${0.35 + 0.65 * bt})` : 'transparent');
  sw.style.setProperty('--btnglow', `${Math.round(bt * 18)}px`);

  const raw = board.stateName() || '?';
  const nice = STATE_NAMES[raw] || raw;
  $('st-state').textContent = nice;
  $('st-raw').textContent = raw;
  $('ro-state').textContent = nice;
  const act = board.readVar('actual_level'), mem = board.readVar('memorized_level');
  const ch = board.readVar('channel_mode');
  $('st-level').textContent = `aktuell ${act} · gemerkt ${mem}`;
  $('ro-level').textContent = `Level ${act} / 150`;
  $('st-channel').textContent = `${ch} · ${CHANNEL_NAMES[ch] || '?'}`;
  $('st-time').textContent = `${o.time.toFixed(1)} s`;
  $('st-cpu').textContent = `${(board.mcu.freq / 1e6).toFixed(1)} MHz · ${o.sleeping ? 'schläft' : 'aktiv'}`;
  const mask = inspector.channelsEnabled();
  if (mask !== undefined) {
    const names = CHANNEL_NAMES.filter((_, i) => (mask >> i) & 1);
    $('st-enabled').textContent = names.length ? names.join(', ') : 'keiner';
  } else $('st-enabled').textContent = 'unbekannt';
  renderMenu(inspector.menu(o.time, buttonHeld), o.time);
  if (raw !== lastState) { if (lastState) log(`Modus: ${nice}`); lastState = raw; }
  if (ch !== lastChannel) { if (lastChannel >= 0 && !prevMenu) log(`Kanal: ${CHANNEL_NAMES[ch] || ch}`); lastChannel = ch; }
}

function esc(t) { return String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

let menuKey = '';
function renderMenu(m, now) {
  // remember what was just saved, to show it for a moment afterwards
  if (prevMenu && !m && prevMenu.step >= 1 && prevMenu.step <= prevMenu.numSteps
      && (prevMenu.phase === 'entry' || prevMenu.phase === 'saving')) {
    const it = prevMenu.items[prevMenu.step - 1];
    savedMsg = { text: `${prevMenu.title}: „${it[0]}“ auf ${prevMenu.value} gesetzt.`, until: now + 4 };
    log(`Gespeichert: ${it[0]} = ${prevMenu.value}`);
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
  $('mh-open').textContent = `geöffnet mit ${m.open}`;
  const cur = m.step >= 1 && m.step <= m.numSteps ? m.items[m.step - 1] : null;
  let html = '';
  switch (m.phase) {
    case 'select':
      if (!m.step) html = 'Taste <strong>weiter halten</strong> …';
      else html = `Punkt ${m.step}: <strong>${esc(cur[0])}</strong>. Jetzt <strong>loslassen</strong>, um ihn einzustellen.`
        + (m.step < m.numSteps ? ` Weiter halten für Punkt ${m.step + 1}.` : ' Weiter halten beendet das Menü ohne Änderung.');
      break;
    case 'end': html = 'Ende des Menüs. <strong>Loslassen</strong> beendet das Menü ohne Änderung.'; break;
    case 'pause': html = `Gleich geht es los: Eingabe für <strong>${esc(cur ? cur[0] : 'Punkt ' + m.step)}</strong> …`; break;
    case 'entry':
      html = `Jetzt <strong>klicken</strong>: Wert = Anzahl Klicks (Halten zählt +10). Bisher: <strong>${m.value}</strong>. `
        + `Wird in ${m.remaining.toFixed(1)} s gespeichert.`
        + (cur && cur[1] ? `<br><span style="color:#aeb8c3">${esc(cur[1])}</span>` : '');
      break;
    case 'saving': html = `Gespeichert: <strong>${m.value}</strong>.`; break;
    default: html = 'Menü offen …';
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
