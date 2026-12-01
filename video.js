import { OrganicsGL } from './video-gl.js';
import { DemoScene } from './video-demo.js';

const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
};
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

/* ------------------------------------------------------------------ state */
const DEFAULTS = {
  sigmaDb: -30, depth: 0.8, makeupDb: 6, mix: 1,
  cx: 1.2, wSelf: 1, wX: 0.5, surSize: 4, wSur: 0.6, kIso: 0.6, wScale: 0.3, sharp: 1,
  Ty: 60, taua: 40,
  attOn: false, attC: [0.5, 0.5], attW: 0.15, attDb: 12, featOn: false, featOri: 0, featDb: 12,
  holdDecay: 6, readout: 0, mirror: true,
  // our extension (not ORGaNICs): slow adaptation of sigma and the cross-orientation pool
  adaptOn: false, homeoK: 1, homeoB: 1, tauH: 4, leak: 1, sensDb: 6, adaptW: 2, tauW: 6, covAlpha: 1,
};
const STORE = 'organics.video.v1';
let state = { ...DEFAULTS };
try { Object.assign(state, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch (e) { /* ignore */ }
let saveTimer = 0;
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* ignore */ } }, 300); };

const rt = { bypass: false, holdTarget: 0, h: 0, wipe: 0.5, mode: 'output' };
const pct = (db) => { const v = Math.pow(10, db / 20) * 100; return v < 1 ? v.toFixed(2) : v < 10 ? v.toFixed(1) : v.toFixed(0); };
const fmtMs = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : v >= 10 ? `${v.toFixed(0)} ms` : `${v.toFixed(1)} ms`);
const ratio = (d) => (d >= 0.995 ? '∞' : (1 / (1 - d)).toFixed(1));
const ORI = ['|', '\\', '—', '/'];       // channel order R,G,B,A
const ORI_DEG = [90, 135, 0, 45];

const SCHEMA = {
  sigmaDb: { label: 'Semisaturation σ', min: -50, max: -6, step: 0.5, cls: 'mod', fmt: (v) => `${pct(v)}% contrast`,
    hint: 'Local band contrast at which division takes over. Below σ the picture passes untouched.' },
  depth: { label: 'Normalization depth d', min: 0, max: 1, step: 0.01, cls: 'mod', fmt: (v) => `${v.toFixed(2)} · ${ratio(v)}:1`,
    hint: 'Gain = (σ / a⁺)^d. d = 1 flattens every region to the same local contrast.' },
  makeupDb: { label: 'Contrast gain', min: -12, max: 24, step: 0.5, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`,
    hint: 'Applied to all bands after normalization — lifts the low-contrast regions that were left alone.' },
  mix: { label: 'Wet / dry', min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}% wet` },
  cx: { label: 'Complex-cell pooling', min: 0.5, max: 3, step: 0.05, cls: 'mod', fmt: (v) => `${v.toFixed(2)} px/level`,
    hint: 'Spatial blur of |y|²a before it enters the cell’s own modulator — phase-invariant energy.' },
  wSelf: { label: 'Self weight', min: 0, max: 1, step: 0.01, cls: 'mod', fmt: (v) => v.toFixed(2) },
  wX: { label: 'Cross-orientation weight', min: 0, max: 2, step: 0.01, cls: 'mod', fmt: (v) => v.toFixed(2),
    hint: 'Energy at the other three orientations, same place and scale.' },
  surSize: { label: 'Surround size', min: 1, max: 10, step: 0.1, cls: 'mod', fmt: (v) => `${v.toFixed(1)} px/level` },
  wSur: { label: 'Surround weight', min: 0, max: 2, step: 0.01, cls: 'mod', fmt: (v) => v.toFixed(2) },
  kIso: { label: 'Surround orientation tuning', min: 0, max: 1, step: 0.01, cls: 'mod', fmt: (v) => (v < 0.02 ? 'untuned' : `${Math.round(v * 100)}% iso`),
    hint: '1 = only iso-oriented surround suppresses (classic V1 surround); 0 = any orientation does.' },
  wScale: { label: 'Cross-scale weight', min: 0, max: 1.5, step: 0.01, cls: 'mod', fmt: (v) => v.toFixed(2),
    hint: 'Energy from the neighbouring spatial-frequency octaves.' },
  sharp: { label: 'Orientation tuning sharpness', min: 0.5, max: 4, step: 0.05, fmt: (v) => `p = ${v.toFixed(2)}`,
    hint: 'Exponent on the directional-derivative energies that split each band into 4 orientation channels.' },
  Ty: { label: 'Integration time at rest', min: 5, max: 1000, log: true, fmt: fmtMs,
    hint: 'τ_y/σ. Real time constant is τ_y/a⁺: short where contrast is high, long where it is low.' },
  taua: { label: 'Modulator time τₐ', min: 5, max: 2000, log: true, cls: 'mod', fmt: fmtMs },
  attOn: { label: 'Spatial attention field', toggle: true },
  attW: { label: 'Field radius', min: 0.03, max: 0.6, step: 0.005, cls: 'att', fmt: (v) => `${Math.round(v * 100)}% of height` },
  attDb: { label: 'Input-gate gain b', min: 0, max: 24, step: 0.5, cls: 'att', fmt: (v) => `+${v.toFixed(1)} dB` },
  featOn: { label: 'Feature (orientation) attention', toggle: true },
  featDb: { label: 'Feature gain', min: 0, max: 24, step: 0.5, cls: 'att', fmt: (v) => `+${v.toFixed(1)} dB` },
  holdDecay: { label: 'Memory decay', min: 0.3, max: 60, log: true, cls: 'mem', fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)} s` },
  readout: { label: 'Read out y directly', min: 0, max: 1, step: 0.01, cls: 'mem', fmt: (v) => `${Math.round(v * 100)}%`,
    hint: '0 = steady-state relation bz/a⁺ (crisp); 1 = the principal cells themselves, with their contrast-dependent lag.' },
  mirror: { label: 'Mirror (selfie view)', toggle: true },
  adaptOn: { label: 'Adaptation loop on (our extension)', toggle: true, cls: 'ext' },
  homeoB: { label: 'Input-gain scaling k_b', min: 0, max: 3, step: 0.01, cls: 'ext', fmt: (v) => v.toFixed(2),
    hint: 'Synaptic scaling: over-driven channels turn their input gain down, under-driven ones up.' },
  homeoK: { label: 'σ (contrast-gain) shift k_s', min: 0, max: 3, step: 0.01, cls: 'ext', fmt: (v) => v.toFixed(2),
    hint: 'Over-driven channels raise σ (CRF slides right); under-driven ones lower it (sensitize).' },
  tauH: { label: 'Homeostatic time τ_h', min: 0.3, max: 60, log: true, cls: 'ext', fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)} s`,
    hint: 'How fast σ and gain chase the setpoint; the setpoint (whole-octave mean response) drifts 4× slower.' },
  leak: { label: 'Leak back to baseline λ', min: 0.05, max: 3, log: true, cls: 'ext', fmt: (v) => v.toFixed(2),
    hint: 'Small λ = fuller equalization and longer aftereffects; large λ = quick recovery.' },
  sensDb: { label: 'Sensitization limit', min: 0, max: 24, step: 0.5, cls: 'ext', fmt: (v) => `−${v.toFixed(1)} dB`,
    hint: 'How far an under-driven channel (e.g. a blank region) may lower its σ. Raises noise in flat areas.' },
  covAlpha: { label: 'Reweighting target', min: 0, max: 1, step: 0.01, cls: 'ext', fmt: (v) => (v > 0.98 ? 'covariance' : v < 0.02 ? 'co-activation' : `${Math.round(v * 100)}% covariance`),
    hint: 'Covariance: only orientations that fluctuate together learn. Co-activation: anything present at the same time learns (a static plaid does).' },
  tauW: { label: 'Reweighting time τ_w', min: 0.3, max: 60, log: true, cls: 'ext', fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)} s` },
  adaptW: { label: 'Cross-orientation reweighting k_w', min: 0, max: 3, step: 0.01, cls: 'ext', fmt: (v) => v.toFixed(2),
    hint: 'Orientations that are active at the same time and place come to suppress each other more (averaged product, so merely alternating ones don’t).' },
};
const NORM_PRESETS = [
  { name: 'Gentle', p: { sigmaDb: -26, depth: 0.5, makeupDb: 3 } },
  { name: 'Equalize', p: { sigmaDb: -34, depth: 1, makeupDb: 14 } },
  { name: 'Pure normalization', p: { sigmaDb: -30, depth: 1, makeupDb: 0 } },
];
const POOL_PRESETS = [
  { name: 'Own channel', p: { wSelf: 1, wX: 0, wSur: 0, wScale: 0 } },
  { name: 'Cross-orientation', p: { wSelf: 1, wX: 1.2, wSur: 0, wScale: 0 } },
  { name: 'Iso surround', p: { wSelf: 1, wX: 0.2, wSur: 1.2, kIso: 1, surSize: 5, wScale: 0 } },
  { name: 'Broad pool', p: { wSelf: 1, wX: 1, wSur: 1, kIso: 0, surSize: 6, wScale: 0.6 } },
];
const MODES = [['output', 'Output'], ['input', 'Input'], ['wipe', 'Wipe'], ['gain', 'Gain map'], ['time', 'Time map'], ['orient', 'Orientation'], ['adapt', 'Adapt map', 'ext']];

/* ------------------------------------------------------------------ sources */
let glp = null, glErr = null;
const canvas = $('#glc');
try { glp = new OrganicsGL(canvas); } catch (e) { glErr = e.message; }
const demo = new DemoScene();
let srcKind = null, videoEl = null, camStream = null, playing = false, demoPausedAt = 0;
const status = (t) => { $('#status').textContent = t; };

function stopCam(reason) {
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  if (srcKind === 'cam') { playing = false; updatePlayBtn(); if (reason) status(reason); }
}
function setSrcButtons(kind) { document.querySelectorAll('.src').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.src === kind))); }

async function chooseSource(kind, scene) {
  if (kind === 'file') { $('#fileInput').click(); return; }
  if (kind !== 'cam') stopCam();
  if (videoEl && kind !== 'file') { videoEl.pause(); }
  setSrcButtons(kind);
  if (kind === 'demo') {
    srcKind = 'demo'; playing = true; demo.t0 = performance.now(); demo.mode = scene || 'probes'; state.mirror = false; syncCtl('mirror');
    status(demo.mode === 'adapt' ? 'Adapt → test protocol: 10 s adaptor on the left half, then a 20% test across both halves.' : 'Demo stimuli: centre–surround, plaid, contrast ramp, moving bars.');
  } else if (kind === 'cam') {
    srcKind = 'cam';
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch (e) { status('Camera not available or permission denied.'); playing = false; updatePlayBtn(); return; }
    videoEl = videoEl || makeVideoEl();
    videoEl.srcObject = camStream; videoEl.removeAttribute('src');
    await videoEl.play().catch(() => {});
    playing = true; state.mirror = true; syncCtl('mirror');
    status('Camera on. It switches off if you leave the page.');
  }
  glp && glp.reset();
  $('#playBtn').disabled = false; updatePlayBtn();
}
function makeVideoEl() { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.loop = true; v.setAttribute('playsinline', ''); return v; }
async function loadFile(file) {
  stopCam();
  videoEl = videoEl || makeVideoEl();
  videoEl.srcObject = null; videoEl.src = URL.createObjectURL(file);
  srcKind = 'file'; state.mirror = false; syncCtl('mirror');
  setSrcButtons('file');
  try { await videoEl.play(); playing = true; } catch (e) { status(`Couldn’t play ${file.name}.`); return; }
  glp && glp.reset();
  $('#playBtn').disabled = false; updatePlayBtn();
  status(`Playing ${file.name} (muted).`);
}
function togglePlay() {
  if (srcKind === 'cam') { if (playing) stopCam('Camera off.'); else chooseSource('cam'); return; }
  if (srcKind === 'file' && videoEl) { if (playing) videoEl.pause(); else videoEl.play(); playing = !playing; }
  else if (srcKind === 'demo') {
    if (playing) demoPausedAt = performance.now(); else demo.t0 += performance.now() - demoPausedAt;
    playing = !playing;
  }
  updatePlayBtn();
}
function updatePlayBtn() {
  const b = $('#playBtn'); b.classList.toggle('on', playing);
  $('.lbl', b).textContent = srcKind === 'cam' ? (playing ? 'Camera off' : 'Camera on') : (playing ? 'Pause' : 'Play');
}
function currentFrame() {
  if (srcKind === 'demo') { if (playing) return demo.render(); return demo.canvas; }
  if ((srcKind === 'cam' || srcKind === 'file') && videoEl && videoEl.readyState >= 2) return videoEl;
  return null;
}
function frameSize(src) {
  if (!src) return [960, 540];
  return [src.videoWidth || src.width, src.videoHeight || src.height];
}

/* ------------------------------------------------------------------ render loop */
let lastT = 0, frameN = 0, lastStats = null, aspect = 16 / 9;
function loop(t) {
  requestAnimationFrame(loop);
  if (!glp) return;
  const dt = Math.min(0.1, Math.max(0.001, (t - (lastT || t - 16)) / 1000)); lastT = t;
  const src = currentFrame();
  if (!src) return;
  const [sw, sh] = frameSize(src);
  if (!sw || !sh) return;
  const sc = Math.min(1, 960 / Math.max(sw, sh));
  const W0 = Math.max(64, Math.round(sw * sc)), H0 = Math.max(64, Math.round(sh * sc));
  glp.resize(W0, H0);
  if (Math.abs(aspect - sw / sh) > 1e-3) { aspect = sw / sh; canvas.style.aspectRatio = `${sw} / ${sh}`; }
  const r = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.min(1920, Math.round(r.width * dpr)), ch = Math.round(cw / aspect);
  if (cw > 0 && (canvas.width !== cw || canvas.height !== ch)) { canvas.width = cw; canvas.height = ch; }
  rt.h += (rt.holdTarget - rt.h) * Math.min(1, dt / 0.06);
  if (rt.h < 1e-3) rt.h = 0; if (rt.h > 0.999) rt.h = 1;
  glp.upload(src);
  const P = params();
  glp.step(dt, P);
  glp.draw(P, rt.mode);
  if (++frameN % 8 === 0) { lastStats = glp.stats(2); if (state.adaptOn) pushAdapt(glp.adaptStats(2)); else adaptHist.length = 0; plotsDirty = true; }
  if (frameN % 15 === 0) $('#stageInfo').textContent = `${W0}×${H0} · 5 octaves × 4 orientations · ${Math.round(1 / dt)} fps`;
  drawPlots();
}
function params() {
  return { ...state, bypass: rt.bypass, h: rt.h, wipe: rt.wipe };
}

/* ------------------------------------------------------------------ controls */
const ctlRegistry = new Map();
const chipPainters = new Set();
function toPos(key, v) { const s = SCHEMA[key]; return s.log ? Math.round(1000 * Math.log(v / s.min) / Math.log(s.max / s.min)) : v; }
function fromPos(key, p) { const s = SCHEMA[key]; return s.log ? s.min * Math.pow(s.max / s.min, +p / 1000) : +p; }
function changed() { save(); plotsDirty = true; chipPainters.forEach((f) => f()); }
function makeCtl(key) {
  const s = SCHEMA[key]; let el;
  if (s.toggle) {
    const input = h('input', { type: 'checkbox' }); input.checked = !!state[key];
    input.addEventListener('change', () => { state[key] = input.checked; syncCtl(key); changed(); });
    el = h('label', { class: `toggle ${s.cls || ''}` }, input, s.label); el._input = input;
  } else {
    const id = `v-${key}-${Math.random().toString(36).slice(2, 7)}`;
    const input = h('input', { type: 'range', id, min: s.log ? 0 : s.min, max: s.log ? 1000 : s.max, step: s.log ? 1 : (s.step || 0.01) });
    const out = h('output', { for: id });
    input.addEventListener('input', () => { state[key] = fromPos(key, input.value); syncCtl(key); changed(); });
    input.addEventListener('dblclick', () => { state[key] = DEFAULTS[key]; syncCtl(key); changed(); });
    el = h('div', { class: `ctl ${s.cls || ''}` }, h('label', { for: id }, s.label), out, input, s.hint ? h('div', { class: 'hint' }, s.hint) : null);
    el._input = input; el._out = out;
  }
  if (!ctlRegistry.has(key)) ctlRegistry.set(key, new Set());
  ctlRegistry.get(key).add(el); paintCtl(key, el);
  return el;
}
function paintCtl(key, el) {
  const s = SCHEMA[key];
  if (s.toggle) { el._input.checked = !!state[key]; return; }
  const p = toPos(key, state[key]); el._input.value = p;
  el._input.style.setProperty('--p', `${((p - +el._input.min) / (+el._input.max - +el._input.min)) * 100}%`);
  el._out.textContent = s.fmt ? s.fmt(state[key]) : state[key];
}
function syncCtl(key) { const set = ctlRegistry.get(key); if (set) set.forEach((el) => (el.isConnected ? paintCtl(key, el) : set.delete(el))); }
function syncAll() { Object.keys(SCHEMA).forEach(syncCtl); chipPainters.forEach((f) => f()); }
function presetChips(list) {
  const wrap = h('div', { class: 'chips' });
  const btns = list.map((pr) => { const b = h('button', { type: 'button', onclick: () => { Object.assign(state, pr.p); syncAll(); changed(); } }, pr.name); wrap.append(b); return [b, pr]; });
  const paint = () => {
    if (wrap._m && !wrap.isConnected) { chipPainters.delete(paint); return; } wrap._m = true;
    btns.forEach(([b, pr]) => b.classList.toggle('on', Object.entries(pr.p).every(([k, v]) => Math.abs(state[k] - v) < 1e-6)));
  };
  chipPainters.add(paint); paint();
  return wrap;
}
function oriChips() {
  const wrap = h('div', { class: 'chips orichips' });
  const btns = ORI.map((g, i) => { const b = h('button', { type: 'button', title: `${ORI_DEG[i]}°`, onclick: () => { state.featOri = i; state.featOn = true; syncAll(); changed(); } }, g); wrap.append(b); return b; });
  const paint = () => { if (wrap._m && !wrap.isConnected) { chipPainters.delete(paint); return; } wrap._m = true; btns.forEach((b, i) => b.classList.toggle('on', state.featOn && state.featOri === i)); };
  chipPainters.add(paint); paint();
  return wrap;
}
function modeChips() {
  const wrap = $('#modes'); wrap.innerHTML = '';
  MODES.forEach(([k, name, cls]) => wrap.append(h('button', { type: 'button', class: cls || '', 'data-mode': k, onclick: () => setMode(k) }, name)));
  paintModes();
}
function setMode(k) { rt.mode = k; paintModes(); }
const MODE_LEGEND = {
  output: '', input: '', wipe: 'left: input · right: output — drag to move',
  gain: 'amber = gain reduction, 0 → −24 dB',
  time: 'bright = fast (short τ_y/a⁺), dark = slow',
  adapt: '<span style="color:var(--ext)">lime = σ raised (desensitized)</span> · <span style="color:#739eff">blue = σ lowered (sensitized)</span> · ±12 dB · our extension, not ORGaNICs',
  orient: '<span style="color:#5fd3c4">|</span> <span style="color:#8000ff">\\</span> <span style="color:#ff3b3b">—</span> <span style="color:#a0ff00">/</span> · brightness = energy',
};
function paintModes() {
  document.querySelectorAll('#modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === rt.mode));
  const lg = $('#modeLegend'); if (lg) lg.innerHTML = MODE_LEGEND[rt.mode] || '';
}

/* ------------------------------------------------------------------ plots */
let plotsDirty = true;
const plots = new Set();
class Plot {
  constructor(title, kind, height = 220) {
    this.kind = kind;
    this.el = h('div', { class: 'view' }, h('header', {}, h('h3', {}, title), this.sub = h('small')), this.c = h('canvas'));
    this.c.style.height = `${height}px`;
    this.g = this.c.getContext('2d');
    plots.add(this);
  }
  alive() { if (!this.el.isConnected) { plots.delete(this); return false; } return true; }
  size() {
    const r = this.c.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(10, r.width), H = Math.max(10, r.height);
    if (this.c.width !== Math.round(W * dpr)) { this.c.width = Math.round(W * dpr); this.c.height = Math.round(H * dpr); }
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return [W, H];
  }
  draw() {
    const [W, H] = this.size(), g = this.g, x0 = 46, y0 = 8, w = W - 56, hh = H - 30;
    const col = { line: css('--line'), line2: css('--line2'), faint: css('--faint'), y: css('--y'), a: css('--a'), ink: css('--ink') };
    g.clearRect(0, 0, W, H);
    const X = (c) => x0 + ((Math.log10(Math.max(c, 1e-4)) + 3) / 3) * w;     // 0.1% .. 100%
    g.font = '10px JetBrains Mono, monospace'; g.lineWidth = 1;
    g.strokeStyle = col.line; g.fillStyle = col.faint;
    for (const c of [0.001, 0.01, 0.1, 1]) { g.beginPath(); g.moveTo(X(c) + 0.5, y0); g.lineTo(X(c) + 0.5, y0 + hh); g.stroke(); g.textAlign = 'center'; g.fillText(`${c * 100}%`, X(c), H - 8); }
    const s = Math.pow(10, state.sigmaDb / 20), d = state.depth, mk = Math.pow(10, state.makeupDb / 20);
    const poolSelf = state.wSelf + state.wSur * (state.kIso + (1 - state.kIso) / 4);
    let Y;
    if (this.kind === 'crf') {
      Y = (c) => y0 + (1 - (Math.log10(Math.max(c, 1e-4)) + 3) / 3.6) * hh;   // 0.1% .. ~400%
      for (const c of [0.001, 0.01, 0.1, 1]) { g.beginPath(); g.moveTo(x0, Y(c) + 0.5); g.lineTo(x0 + w, Y(c) + 0.5); g.stroke(); g.textAlign = 'right'; g.fillText(`${c * 100}%`, x0 - 4, Y(c) + 3); }
      g.setLineDash([3, 4]); g.strokeStyle = col.line2; g.beginPath(); g.moveTo(X(0.001), Y(0.001)); g.lineTo(X(1), Y(1)); g.stroke(); g.setLineDash([]);
      g.strokeStyle = col.a; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(X(s), y0); g.lineTo(X(s), y0 + hh); g.stroke(); g.globalAlpha = 1;
      g.fillStyle = col.a; g.textAlign = 'left'; g.fillText('σ', X(s) + 4, y0 + 10);
      g.strokeStyle = col.y; g.lineWidth = 2; g.beginPath();
      for (let i = 0; i <= 150; i++) { const c = Math.pow(10, -3 + i * 0.02); const o = mk * c * Math.pow(s / Math.sqrt(s * s + poolSelf * c * c), d); i ? g.lineTo(X(c), Y(o)) : g.moveTo(X(c), Y(o)); }
      g.stroke();
      this.sub.textContent = `${ratio(d)}:1 asymptote · σ = ${pct(state.sigmaDb)}%`;
    } else {
      const lo = -0.5, hi = 3.5; // 0.3 ms .. 3 s
      Y = (ms) => y0 + (1 - (Math.log10(Math.max(ms, 0.3)) - lo) / (hi - lo)) * hh;
      for (const ms of [1, 10, 100, 1000]) { g.beginPath(); g.moveTo(x0, Y(ms) + 0.5); g.lineTo(x0 + w, Y(ms) + 0.5); g.stroke(); g.textAlign = 'right'; g.fillText(ms >= 1000 ? '1 s' : `${ms} ms`, x0 - 4, Y(ms) + 3); }
      g.setLineDash([4, 4]); g.strokeStyle = col.a; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(x0, Y(state.taua)); g.lineTo(x0 + w, Y(state.taua)); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      g.fillStyle = col.a; g.textAlign = 'right'; g.fillText('τₐ', x0 + w - 4, Y(state.taua) - 4);
      g.fillStyle = 'rgba(255,255,255,0.03)'; g.fillRect(x0, Y(33), w, y0 + hh - Y(33));
      g.fillStyle = col.faint; g.textAlign = 'left'; g.fillText('< 1 video frame', x0 + 4, y0 + hh - 4);
      g.strokeStyle = col.y; g.lineWidth = 2; g.beginPath();
      for (let i = 0; i <= 150; i++) { const c = Math.pow(10, -3 + i * 0.02); const t = state.Ty * s / Math.sqrt(s * s + poolSelf * c * c); i ? g.lineTo(X(c), Y(t)) : g.moveTo(X(c), Y(t)); }
      g.stroke();
      this.sub.textContent = 'low contrast integrates slowly';
    }
    if (lastStats) {
      g.fillStyle = this.kind === 'crf' ? col.a : col.y; g.globalAlpha = 0.45;
      for (let i = 0; i < lastStats.length; i += 4) {
        const cin = Math.sqrt(lastStats[i]); if (cin < 1e-3) continue;
        const yv = this.kind === 'crf' ? Math.sqrt(lastStats[i + 1]) : lastStats[i + 2];
        g.fillRect(X(cin) - 1, Y(yv) - 1, 2.2, 2.2);
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = col.faint; g.textAlign = 'right'; g.fillText('local band contrast (RMS)', x0 + w, H - 20);
  }
}
// ---- [our extension] adaptation CRF over time
const adaptHist = []; // {t, ua, va, uo, vo (dB), ch, x, y}
let lastAdaptT = 0;
const toDb = (x) => (10 * x) / Math.LN10;
function pushAdapt(st) {
  const t = performance.now() / 1000;
  if (!st || t - lastAdaptT < 0.25) return;
  lastAdaptT = t;
  const { u, v } = st;
  let best = -1e9, bi = 0, bc = 0;
  for (let i = 0; i < u.length; i += 4) for (let c = 0; c < 4; c++) if (u[i + c] > best) { best = u[i + c]; bi = i; bc = c; }
  const oc = (bc + 2) % 4, n = bi / 4, W = 48;
  adaptHist.push({ t, ua: toDb(u[bi + bc]), va: toDb(v[bi + bc]), uo: toDb(u[bi + oc]), vo: toDb(v[bi + oc]), ch: bc, x: (n % W) / W, y: Math.floor(n / W) / 27 });
  while (adaptHist.length && t - adaptHist[0].t > 60) adaptHist.shift();
}
class AdaptCrfPlot extends Plot {
  constructor() {
    super('CRF over time — most-adapted spot in the frame (our extension)', 'adaptcrf', 360);
    this.el.classList.add('ext-view');
    this.el.append(h('div', { class: 'legend' },
      h('span', {}, h('i', { style: `background:${css('--line2')}` }), 'unadapted (plain ORGaNICs)'),
      h('span', {}, h('i', { style: `background:${css('--ext')}` }), 'adapted orientation, now'),
      h('span', {}, h('i', { style: `background:${css('--ext')};opacity:.35` }), '5–30 s ago'),
      h('span', {}, h('i', { style: `background:${css('--y')}` }), 'orthogonal orientation, now'),
      h('span', {}, h('i', { style: `background:${css('--ink')}` }), 'input gain (strip)')));
  }
  draw() {
    const [W, H] = this.size(), g = this.g, ext = css('--ext'), col = { line: css('--line'), line2: css('--line2'), faint: css('--faint'), y: css('--y'), dim: css('--dim'), ink: css('--ink') };
    const x0 = 46, w = W - 56, cTop = 8, cH = H * 0.58, sTop = cTop + cH + 30, sH = H - sTop - 18;
    const X = (c) => x0 + ((Math.log10(Math.max(c, 1e-4)) + 3) / 3) * w;
    const Y = (c) => cTop + (1 - (Math.log10(Math.max(c, 1e-4)) + 3) / 3.6) * cH;
    const s0 = Math.pow(10, state.sigmaDb / 20), d = state.depth, mk = Math.pow(10, state.makeupDb / 20);
    const poolSelf = state.wSelf + state.wSur * (state.kIso + (1 - state.kIso) / 4);
    // probe grating alone: input gain b = 10^(vDb/20) scales the drive, sigma^2 shifted by uDb
    const crf = (c, uDb, vDb) => { const b = Math.pow(10, vDb / 20); return mk * b * c * Math.pow(s0 / Math.sqrt(s0 * s0 * Math.pow(10, uDb / 10) + poolSelf * b * b * c * c), d); };
    g.clearRect(0, 0, W, H); g.font = '10px JetBrains Mono, monospace'; g.lineWidth = 1; g.strokeStyle = col.line; g.fillStyle = col.faint;
    for (const c of [0.001, 0.01, 0.1, 1]) {
      g.beginPath(); g.moveTo(X(c) + 0.5, cTop); g.lineTo(X(c) + 0.5, cTop + cH); g.stroke(); g.textAlign = 'center'; g.fillText(`${c * 100}%`, X(c), cTop + cH + 12);
      g.beginPath(); g.moveTo(x0, Y(c) + 0.5); g.lineTo(x0 + w, Y(c) + 0.5); g.stroke(); g.textAlign = 'right'; g.fillText(`${c * 100}%`, x0 - 4, Y(c) + 3);
    }
    const plot = (uDb, vDb, style, alpha, width, dash) => {
      g.strokeStyle = style; g.globalAlpha = alpha; g.lineWidth = width; g.setLineDash(dash || []); g.beginPath();
      for (let i = 0; i <= 150; i++) { const c = Math.pow(10, -3 + i * 0.02); const o = crf(c, uDb, vDb); i ? g.lineTo(X(c), Y(o)) : g.moveTo(X(c), Y(o)); }
      g.stroke(); g.globalAlpha = 1; g.setLineDash([]);
    };
    plot(0, 0, col.line2, 1, 1.5, [4, 4]);
    const now = performance.now() / 1000, last = adaptHist[adaptHist.length - 1];
    if (state.adaptOn && last) {
      for (const ago of [30, 25, 20, 15, 10, 5]) {
        const e = adaptHist.find((x) => x.t >= now - ago); if (!e || now - e.t < ago - 1) continue;
        plot(e.ua, e.va, ext, 0.12 + 0.35 * (1 - ago / 30), 1.2);
      }
      plot(last.uo, last.vo, col.y, 0.9, 1.8);
      plot(last.ua, last.va, ext, 1, 2.2);
      const kn = s0 * Math.pow(10, last.ua / 20 - last.va / 20);
      g.strokeStyle = ext; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(X(kn), cTop + 14); g.lineTo(X(kn), cTop + cH); g.stroke(); g.globalAlpha = 1;
      g.fillStyle = ext; g.textAlign = 'center'; g.fillText('knee now', X(kn), cTop + 10);
    }
    g.fillStyle = col.faint; g.textAlign = 'center'; g.fillText('σ₀', X(s0), cTop + 10);
    g.textAlign = 'right'; g.fillText('probe grating contrast', x0 + w, cTop + cH - 4);
    // signed time strip: σ shift (adapted lime, orthogonal teal) and input gain of the adapted orientation (white)
    g.textAlign = 'left'; g.fillText('σ shift (lime / teal) and input gain (white), dB, last 60 s', x0 + 4, sTop - 6);
    const lo = -12, hi = 24, TX = (t) => x0 + (1 - (now - t) / 60) * w, TY = (v) => sTop + (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * sH;
    g.strokeStyle = col.line; g.strokeRect(x0 + 0.5, sTop + 0.5, w - 1, sH - 1);
    for (const v of [-10, 0, 10, 20]) { g.strokeStyle = v === 0 ? col.line2 : col.line; g.beginPath(); g.moveTo(x0, TY(v) + 0.5); g.lineTo(x0 + w, TY(v) + 0.5); g.stroke(); g.textAlign = 'right'; g.fillText(`${v > 0 ? '+' : ''}${v}`, x0 - 4, TY(v) + 3); }
    for (const ago of [60, 45, 30, 15, 0]) { g.textAlign = 'center'; g.fillText(ago ? `−${ago}s` : 'now', TX(now - ago), sTop + sH + 12); }
    if (state.adaptOn && adaptHist.length > 1) {
      for (const [key, stroke] of [['va', col.ink], ['uo', col.y], ['ua', ext]]) {
        g.strokeStyle = stroke; g.lineWidth = 1.8; g.beginPath();
        adaptHist.forEach((e, i) => { i ? g.lineTo(TX(e.t), TY(e[key])) : g.moveTo(TX(e.t), TY(e[key])); }); g.stroke();
      }
    } else { g.fillStyle = col.dim; g.textAlign = 'center'; g.fillText(state.adaptOn ? 'collecting…' : 'adaptation loop off — CRF stays put (plain ORGaNICs)', x0 + w / 2, sTop + sH / 2 + 3); }
    const sg = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`;
    this.sub.textContent = last && state.adaptOn ? `spot (${Math.round(last.x * 100)}%, ${Math.round((1 - last.y) * 100)}%) · ${ORI[last.ch]} σ ${sg(last.ua)} gain ${sg(last.va)} · ${ORI[(last.ch + 2) % 4]} σ ${sg(last.uo)} dB` : '';
  }
}

class EqView {
  constructor() {
    this.el = h('div', { class: 'view eq', html: `
      <div class="l">τ<sub>y</sub> <span class="y">ẏ</span> = −<span class="a">a⁺</span><span class="y">y</span> + <span class="b">b</span>·z &nbsp;<span style="color:var(--faint)">(W<sub>r</sub> = I)</span></div>
      <div class="l">τ<sub>a</sub> <span class="a">ȧ</span> = −<span class="a">a</span> + σ² + w<sub>s</sub>E<sub>self</sub> + w<sub>x</sub>E<sub>other ori</sub> + w<sub>sur</sub>E<sub>surround</sub> + w<sub>sc</sub>E<sub>±octave</sub></div>
      <div>E = pooled |<span class="y">y</span>|²<span class="a">a</span> · out band = Σ<sub>θ</sub> <span class="b">b</span>z<sub>θ</sub>(σ/<span class="a">a⁺</span><sub>θ</sub>)<sup>d</sup></div>
      <div class="live"></div>` });
    this.live = $('.live', this.el); plots.add(this);
  }
  alive() { if (!this.el.isConnected) { plots.delete(this); return false; } return true; }
  draw() {
    if (!lastStats) { this.live.textContent = 'waiting for video'; return; }
    let n = 0, sa = 0, st = 0, sin = 0;
    for (let i = 0; i < lastStats.length; i += 4) { n++; sa += lastStats[i + 3]; st += lastStats[i + 2]; sin += Math.sqrt(lastStats[i]); }
    const s = Math.pow(10, state.sigmaDb / 20), am = sa / n;
    this.live.innerHTML = `mean over the frame (2nd octave): local contrast ${(100 * sin / n).toFixed(1)}% · <span class="a">a⁺ = ${am.toPrecision(3)}</span> (σ = ${s.toPrecision(3)})<br>
      gain (σ/a⁺)<sup>d</sup> ≈ <span class="a">${(20 * state.depth * Math.log10(s / am)).toFixed(1)} dB</span> · τ<sub>y</sub>/a⁺ ≈ <span class="y">${fmtMs(st / n)}</span>
      ${state.adaptOn ? '<br><span style="color:var(--ext)">+ adaptation loop on (our extension, not ORGaNICs)</span>' : ''}
      ${rt.h > 0.01 ? `<br><span class="h">hold ${Math.round(rt.h * 100)}% — input gate closed, recurrent gate open</span>` : ''}`;
  }
}
let lastPlotDraw = 0;
function drawPlots() {
  const now = performance.now();
  if (!plotsDirty || now - lastPlotDraw < 100) return;
  lastPlotDraw = now; plotsDirty = false;
  for (const p of [...plots]) if (p.alive()) p.draw();
}

/* ------------------------------------------------------------------ steps */
const stage = $('#stage');
const STEPS = [
  { t: 'Look', k: 'pick a source', mode: 'output',
    lede: `<p>The same circuit, now on images. Each frame is split into five spatial-frequency octaves (a Laplacian pyramid), and each octave into four orientation channels. Every pixel × octave × orientation is a principal neuron <code>y</code> with its own modulator <code>a</code>. Collapsing the pyramid again gives the picture back exactly when every gain is 1.</p>
      <p>The demo stimuli are textbook normalization probes: a centre grating whose surround rotates, a plaid whose orthogonal mask ramps up, a log contrast ramp, and a high- and a low-contrast bar sweeping over faint noise. Or use your camera, or a video file.</p>`,
    analogy: `<b>The video counterpart of a compressor</b> is a local tone-mapper: it turns down busy, high-contrast regions and leaves quiet ones alone. Here the "detector" is a V1-style pool rather than a level meter.`,
    controls: () => [h('div', { class: 'srcpick' },
      h('button', { class: 'bigbtn', type: 'button', onclick: () => chooseSource('demo') }, h('b', {}, 'Demo stimuli'), h('span', {}, 'Centre–surround, plaid, contrast ramp, moving bars.')),
      h('button', { class: 'bigbtn', type: 'button', onclick: () => chooseSource('file') }, h('b', {}, 'Video file'), h('span', {}, 'MP4, MOV, WebM… or drop it on the page. Plays muted.')),
      h('button', { class: 'bigbtn', type: 'button', onclick: () => chooseSource('cam') }, h('b', {}, 'Camera'), h('span', {}, 'Live. Switches off when you leave the page.'))),
      makeCtl('mirror')],
    views: [] },
  { t: 'Normalization', k: 'σ and depth', mode: 'wipe',
    lede: `<p>Each modulator settles at <code>a = σ² + pooled energy</code>, and the gain on its channel is <code>(σ/a⁺)<sup>d</sup></code>. That is the contrast-response function applied locally: below σ nothing changes, and above it local contrast saturates.</p>
      <p>Drag the wipe across the picture. Watch the contrast ramp in the demo: on the processed side it stops getting stronger past σ. With d = 1 and some contrast gain, every region ends up at about the same local contrast.</p>`,
    analogy: `<b>Read the plot as a CRF.</b> σ is c<sub>50</sub>-like, d sets the saturation, and the dots are the current frame’s local contrasts riding the curve.`,
    controls: () => [presetChips(NORM_PRESETS), makeCtl('sigmaDb'), makeCtl('depth'), makeCtl('makeupDb')],
    views: ['crf'] },
  { t: 'The pool', k: 'who divides whom', mode: 'gain',
    lede: `<p>The modulator’s drive is a weighted sum of energies. Its own, pooled over a small neighbourhood for phase invariance. The other three orientations at the same place: <em>cross-orientation suppression</em>. A larger surround, optionally restricted to the same orientation: <em>surround suppression</em>. And the neighbouring octaves.</p>
      <p>In the demo, choose <em>Iso surround</em> and watch the centre grating on the gain map. It is suppressed most when the rotating surround lines up with it. <em>Cross-orientation</em> makes the plaid’s mask pull down the vertical test grating as it ramps up.</p>`,
    analogy: `<b>Same as the audio pool</b>, with space and orientation in place of frequency. It is the weighted sidechain again, and it is the normalization pool you fit in V1.`,
    controls: () => [presetChips(POOL_PRESETS), makeCtl('wSelf'), makeCtl('cx'), makeCtl('wX'), makeCtl('wSur'), makeCtl('surSize'), makeCtl('kIso'), makeCtl('wScale'), makeCtl('sharp')],
    views: ['crf'] },
  { t: 'Time', k: 'contrast sets speed', mode: 'time',
    lede: `<p>The principal cells integrate with <code>τ<sub>y</sub>/a⁺</code>, so high-contrast regions respond fast and low-contrast regions slowly. The time map shows this frame by frame: bright = fast.</p>
      <p>To see it, turn <em>Read out y directly</em> up. The 90% bar in the demo stays sharp while the 5% bar smears into a comet. Lower contrast means longer integration and a longer latency, which is what contrast-dependent temporal integration looks like when it falls out of the circuit.</p>`,
    analogy: `<b>The audio version</b> made a program-dependent compressor (attack and release follow the level). Here the same law gives contrast-dependent motion blur.`,
    controls: () => [makeCtl('Ty'), makeCtl('taua'), makeCtl('readout')],
    views: ['tau'] },
  { t: 'Attention', k: 'input gates', mode: 'output',
    lede: `<p><code>b</code> is the input gate. A <em>spatial</em> field (drag on the picture to move it) raises b in one region. A <em>feature</em> gain raises it for one orientation everywhere. As in the Reynolds–Heeger normalization model of attention, attended channels get more drive (higher effective contrast). They also put more energy into everyone’s pool, so their unattended neighbours are suppressed.</p>
      <p>Try a small field with a broad pool: the attended patch pops out and its surroundings recede. Feature attention on “—” brings out the plaid’s mask and pushes down the vertical test.</p>`,
    analogy: `<b>In compressor terms</b>, attention is a pre-detector boost that also feeds the program path. The attended thing is both brighter and the thing doing the suppressing.`,
    controls: () => [makeCtl('attOn'), makeCtl('attW'), makeCtl('attDb'), h('div', { class: 'group-title' }, 'Feature attention'), oriChips(), makeCtl('featOn'), makeCtl('featDb'),
      h('div', { class: 'note' }, 'Drag on the picture to move the spatial field (unless the view is Wipe).')],
    views: ['crf'] },
  { t: 'Memory', k: 'iconic hold', mode: 'output',
    lede: `<p><em>Hold</em> closes the input gate (<code>b → 0</code>) and opens the recurrent gate (<code>1 − a⁺ → 1</code>). The principal cells keep the image they had, normalization included, and the live input stops getting in. The held image fades with the memory time constant, like an afterimage.</p>
      <p>Hold while the bars are moving, then let go. The memory is the circuit’s own state, not a stored frame. With a short decay the detail fades first, because each band’s held activity decays toward zero while the coarse luminance stays.</p>`,
    analogy: `<b>The audio Hold</b> froze sound as a sustained oscillation. With W<sub>r</sub> = I the video version freezes a still picture: working memory as a persistent pattern of activity.`,
    controls: () => {
      const big = h('button', { class: 'bigbtn hold-big', type: 'button' }, h('b', {}, 'Hold'), h('span', {}, 'Press and hold (or H). Double-click to latch.'));
      wireHold(big); big.classList.toggle('on', rt.holdTarget > 0);
      return [big, makeCtl('holdDecay'), makeCtl('readout')];
    },
    views: ['eq'] },
  { t: 'Adaptation', k: 'our extension', ext: true, mode: 'wipe',
    lede: `<p class="extnote"><b>Not part of ORGaNICs.</b> Steps 1–6 are the published circuit, where σ and W are fixed and the only memory of past input is a’s time constant τₐ. So ORGaNICs recalibrates to the current contrast within tens of milliseconds and keeps no aftereffect. This step adds a slow outer loop that <em>we</em> designed on top of it. It draws on normalization-reweighting accounts of adaptation (Westrick, Heeger &amp; Landy 2016; Aschner et al. 2018) and on homeostatic ones (Benucci, Saleem &amp; Carandini 2013; synaptic scaling), but the rules and parameters are ours.</p>
      <p><em>Homeostasis with a moving setpoint.</em> Every pixel × octave × orientation channel compares its slow mean response (|y|²) with a setpoint: the geometric-mean response of the whole octave, which itself drifts four times more slowly. Relative to the population it never chases itself; drifting, it keeps recalibrating to the incoming statistics. The error drives two effectors: <em>input-gain scaling</em> (synaptic scaling: over-driven channels turn their gain down, under-driven ones up) and a <em>σ shift</em> (over-driven channels raise σ and their CRF slides right; under-driven ones lower it and sensitize, down to a limit). A leak λ pulls both back to rest, and the error pauses when the whole octave is silent. Because the readout keeps the original σ, the adjustments show up as aftereffects that are local, scale-specific and orientation-specific.</p>
      <p><em>Cross-orientation reweighting:</em> a pair of orientations at the same place gets extra mutual suppression in proportion to the running covariance of their activities (τ_w), so orientations that fluctuate together decorrelate and anti-correlated ones end up below baseline. Slide the target to co-activation and anything present at the same time learns, including a static plaid.</p>
      <p>Run the adapt → test protocol with the loop on. A 45° adaptor fills the left half for 10 s, then a 20% test fills both halves. On the same-orientation test the left half comes out visibly weaker, and the right half, which sat blank and under-driven during the adaptor, comes out a little stronger: it sensitized. On the orthogonal test the difference is much smaller. With the loop off, the two halves match: that is plain ORGaNICs. The Adapt map shows desensitized channels in lime and sensitized ones in blue.</p>
      <p>The CRF panel tracks the most-adapted spot in the frame. The dashed curve is plain ORGaNICs. Lime is the adapted orientation’s CRF now, with faded copies from 5–30 s ago. Teal is the orthogonal orientation at the same spot. During the adaptor the lime curve slides rightward (σ up, gain down) while teal barely moves; the strip shows both σ shifts and the adapted orientation’s input gain rising and decaying over time.</p>`,
    analogy: `<b>The circuit alone</b> is like an auto-exposure that only ever looks at the current frame. With this loop it carries a slowly fading, orientation-tuned memory of what it has been looking at, much like a contrast-adaptation aftereffect.`,
    controls: () => [makeCtl('adaptOn'), makeCtl('homeoB'), makeCtl('homeoK'), makeCtl('tauH'), makeCtl('leak'), makeCtl('sensDb'),
      h('div', { class: 'group-title ext' }, 'Cross-orientation reweighting'), makeCtl('adaptW'), makeCtl('covAlpha'), makeCtl('tauW'),
      h('button', { class: 'bigbtn', type: 'button', onclick: () => chooseSource('demo', 'adapt') }, h('b', {}, 'Run adapt → test protocol'), h('span', {}, '16 s cycle; alternates same- and orthogonal-orientation tests.')),
      h('button', { class: 'bigbtn', type: 'button', onclick: () => { glp && glp.resetAdapt(); status('Adaptation state cleared.'); } }, h('b', {}, 'Reset adaptation'), h('span', {}, 'Return σ, input gains and reweighting to rest.'))],
    views: ['adaptcrf', 'eq'] },
  { t: 'Record', k: 'mix and capture', mode: 'output',
    lede: `<p>Choose what to capture with the view chips under the picture (output, a wipe, or any of the maps), then record. The recording is the canvas exactly as shown.</p>
      <p>Everything runs on the GPU at up to 960 px. The pyramid reconstructs the input exactly when the circuit is bypassed.</p>`,
    analogy: null,
    controls: () => [makeCtl('mix'), makeCtl('makeupDb'),
      h('button', { class: 'bigbtn', type: 'button', id: 'recBig', onclick: toggleRec }, h('b', {}, 'Start recording'), h('span', {}, 'WebM (or MP4 in Safari). Press again to stop and download.'))],
    views: ['eq'] },
];

let stepIdx = 0;
const visited = new Set([0]);
function buildSteps() {
  const nav = $('#steps'); nav.innerHTML = '';
  STEPS.forEach((s, i) => nav.append(h('button', { type: 'button', 'aria-current': i === stepIdx ? 'step' : false, class: `${visited.has(i) && i !== stepIdx ? 'done' : ''} ${s.ext ? 'ext' : ''}`, onclick: () => showStep(i) },
    h('span', { class: 'n' }, `${i + 1}`), h('span', { class: 't' }, s.t, s.ext ? h('span', { class: 'extbadge' }, 'extension') : null), h('span', { class: 'k' }, s.ext ? 'ours, not ORGaNICs' : s.k))));
}
function makePlot(k) {
  if (k === 'crf') return new Plot('Local contrast response — one grating in its own pool', 'crf').el;
  if (k === 'tau') return new Plot('Integration time τ_y / a⁺ vs local contrast', 'tau').el;
  if (k === 'eq') return new EqView().el;
  if (k === 'adaptcrf') return new AdaptCrfPlot().el;
}
function showStep(i) {
  stepIdx = Math.max(0, Math.min(STEPS.length - 1, i)); visited.add(stepIdx);
  try { localStorage.setItem(STORE + '.step', String(stepIdx)); } catch (e) { /* ignore */ }
  buildSteps();
  const s = STEPS[stepIdx];
  if (s.mode) setMode(s.mode);
  const card = $('#stepcard'); card.innerHTML = '';
  const vw = h('div', { class: 'views' }, stage, ...s.views.map(makePlot));
  card.append(...[
    h('div', { class: `kicker ${s.ext ? 'ext' : ''}` }, s.ext ? `Step ${stepIdx + 1} of ${STEPS.length} · our extension — not part of ORGaNICs` : `Step ${stepIdx + 1} of ${STEPS.length} · ${s.k}`),
    h('h2', {}, s.t, s.ext ? h('span', { class: 'extbadge big' }, 'our extension') : null),
    h('div', { class: 'lede', html: s.lede }),
    s.analogy ? h('div', { class: 'analogy', html: s.analogy }) : null,
    h('div', { class: 'stepbody' }, h('div', { class: 'controls' }, ...s.controls()), vw),
    h('div', { class: 'stepnav' },
      h('button', { type: 'button', disabled: stepIdx === 0, onclick: () => showStep(stepIdx - 1) }, '← Back'),
      h('button', { type: 'button', class: 'next', disabled: stepIdx === STEPS.length - 1, onclick: () => showStep(stepIdx + 1) }, `Next: ${STEPS[stepIdx + 1] ? STEPS[stepIdx + 1].t : ''} →`)),
  ].filter(Boolean));
  plotsDirty = true;
}

let wsBuilt = false, wsGrid = null;
function buildWorkshop() {
  if (wsBuilt) return; wsBuilt = true;
  const grp = (t) => h('div', { class: 'group-title' }, t);
  const controls = h('div', { class: 'ws-controls' },
    grp('Normalization'), presetChips(NORM_PRESETS), makeCtl('sigmaDb'), makeCtl('depth'), makeCtl('makeupDb'),
    grp('Pool'), presetChips(POOL_PRESETS), makeCtl('wSelf'), makeCtl('cx'), makeCtl('wX'), makeCtl('wSur'), makeCtl('surSize'), makeCtl('kIso'), makeCtl('wScale'), makeCtl('sharp'),
    grp('Time'), makeCtl('Ty'), makeCtl('taua'),
    grp('Attention'), makeCtl('attOn'), makeCtl('attW'), makeCtl('attDb'), oriChips(), makeCtl('featOn'), makeCtl('featDb'),
    grp('Memory'), makeCtl('holdDecay'), makeCtl('readout'),
    h('div', { class: 'group-title ext' }, 'Adaptation — our extension, not ORGaNICs'), makeCtl('adaptOn'), makeCtl('homeoB'), makeCtl('homeoK'), makeCtl('tauH'), makeCtl('leak'), makeCtl('sensDb'), makeCtl('adaptW'), makeCtl('covAlpha'), makeCtl('tauW'),
    h('button', { class: 'bigbtn', type: 'button', onclick: () => chooseSource('demo', 'adapt') }, h('b', {}, 'Adapt → test protocol'), h('span', {}, 'Demo scene for the adaptation loop.')),
    grp('Output'), makeCtl('mix'), makeCtl('mirror'),
    h('button', { class: 'bigbtn', type: 'button', onclick: () => { state = { ...DEFAULTS }; syncAll(); changed(); } }, h('b', {}, 'Reset all'), h('span', {}, 'Double-click any slider to reset just that one.')));
  wsGrid = h('div', { class: 'ws-views' });
  wsGrid.append(makePlot('crf'), makePlot('tau'), makePlot('eq'), makePlot('adaptcrf'));
  $('#workshop').append(controls, wsGrid);
}
function setView(which) {
  document.querySelectorAll('.viewtoggle button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === which)));
  $('#guided').hidden = which !== 'guided'; $('#workshop').hidden = which !== 'workshop';
  if (which === 'workshop') { buildWorkshop(); wsGrid.prepend(stage); } else showStep(stepIdx);
  try { localStorage.setItem(STORE + '.view', which); } catch (e) { /* ignore */ }
  plotsDirty = true;
}

/* ------------------------------------------------------------------ hold / bypass / record */
let holdLatched = false;
function setHold(v) {
  rt.holdTarget = v ? 1 : 0;
  document.querySelectorAll('.hold:not(.rec), .hold-big').forEach((b) => { b.classList.toggle('on', v); b.classList.toggle('latched', v && holdLatched); });
  plotsDirty = true;
}
function wireHold(btn) {
  let down = false;
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); down = true; if (!holdLatched) setHold(true); });
  const up = () => { if (down && !holdLatched) setHold(false); down = false; };
  btn.addEventListener('pointerup', up); btn.addEventListener('pointerleave', up); btn.addEventListener('pointercancel', up);
  btn.addEventListener('dblclick', () => { holdLatched = !holdLatched; setHold(holdLatched); });
}
function setBypass(v) { rt.bypass = v; $('#abBtn').setAttribute('aria-pressed', String(v)); }

let recorder = null, chunks = [];
function toggleRec() {
  if (recorder) { recorder.stop(); return; }
  if (!canvas.captureStream || typeof MediaRecorder === 'undefined') { status('Recording isn’t supported in this browser.'); return; }
  const types = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const stream = canvas.captureStream(30);
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : undefined);
  chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = () => {
    const type = recorder.mimeType || mime || 'video/webm';
    const blob = new Blob(chunks, { type });
    const a = h('a', { href: URL.createObjectURL(blob), download: `organics-video.${type.includes('mp4') ? 'mp4' : 'webm'}` });
    document.body.append(a); a.click(); a.remove();
    recorder = null; paintRec(); status('Recording saved.');
  };
  recorder.start(250); paintRec(); status(`Recording ${rt.mode} view…`);
}
function paintRec() {
  const on = !!recorder;
  $('#recBtn').classList.toggle('on', on); $('#recBtn').textContent = on ? '■ Stop' : '● Rec';
  const b = $('#recBig'); if (b) $('b', b).textContent = on ? 'Stop and download' : 'Start recording';
}

/* ------------------------------------------------------------------ pointer on stage */
function stageUV(e) { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height]; }
let dragging = false;
function onStagePointer(e) {
  const [u, v] = stageUV(e);
  if (rt.mode === 'wipe') rt.wipe = Math.max(0, Math.min(1, u));
  else if (state.attOn || STEPS[stepIdx].t === 'Attention') {
    if (!state.attOn) { state.attOn = true; syncCtl('attOn'); }
    state.attC = [Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v))]; changed();
  }
}
canvas.addEventListener('pointerdown', (e) => { dragging = true; canvas.setPointerCapture(e.pointerId); onStagePointer(e); });
canvas.addEventListener('pointermove', (e) => { if (dragging) onStagePointer(e); });
canvas.addEventListener('pointerup', () => { dragging = false; });

/* ------------------------------------------------------------------ init */
function init() {
  modeChips();
  if (glErr) stage.prepend(h('div', { class: 'err' }, `Video processing needs WebGL2 with float render targets. ${glErr}`));
  document.querySelectorAll('.src').forEach((b) => b.addEventListener('click', () => chooseSource(b.dataset.src)));
  $('#fileInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) loadFile(f); e.target.value = ''; });
  $('#playBtn').addEventListener('click', togglePlay);
  $('#abBtn').addEventListener('click', () => setBypass(!rt.bypass));
  $('#recBtn').addEventListener('click', toggleRec);
  wireHold($('#holdBtn'));
  document.querySelectorAll('.viewtoggle button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if (e.code === 'Space') { e.preventDefault(); if (!$('#playBtn').disabled) togglePlay(); }
    else if (e.key === 'b' || e.key === 'B') setBypass(!rt.bypass);
    else if (e.key === 'r' || e.key === 'R') toggleRec();
    else if ((e.key === 'h' || e.key === 'H') && !e.repeat && !holdLatched) setHold(true);
    else if (e.key === 'ArrowRight' && !$('#guided').hidden) showStep(stepIdx + 1);
    else if (e.key === 'ArrowLeft' && !$('#guided').hidden) showStep(stepIdx - 1);
  });
  document.addEventListener('keyup', (e) => { if ((e.key === 'h' || e.key === 'H') && !holdLatched) setHold(false); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && camStream) stopCam('Camera switched off while the page was hidden.'); });
  window.addEventListener('pagehide', () => stopCam());
  document.body.append(h('div', { class: 'drop-hint' }, 'Drop a video to run it through the circuit'));
  let depth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { depth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); depth = 0; document.body.classList.remove('dragging');
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('video') || /\.(mp4|mov|webm|m4v|mkv)$/i.test(x.name)); if (f) loadFile(f);
  });
  document.body.classList.add('video-page');
  let s0 = 0, v0 = 'guided';
  try { s0 = +(localStorage.getItem(STORE + '.step') || 0); v0 = localStorage.getItem(STORE + '.view') || 'guided'; } catch (e) { /* ignore */ }
  stepIdx = s0;
  setView(v0);
  requestAnimationFrame(loop);
}
init();

window.__organicsVideo = { state: () => state, rt, glp: () => glp, demo: () => demo, chooseSource, showStep, setView, setHold, setMode, stats: () => lastStats };
