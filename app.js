import { renderDemo } from './demo.js';

/* global OrganicsCore, erbNum, erbInv */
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
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ------------------------------------------------------------------ state */
const DEFAULTS = {
  sigmaDb: -40, depth: 0.75, Ty: 30, taua: 60,
  poolWidth: 2, poolSelf: 1, poolSkew: 0, poolGain: 1,
  attOn: false, attHz: 2600, attWidth: 3, attDb: 12,
  readout: 0, holdDecay: 8, makeupDb: 6, mix: 1,
  // our extension (not ORGaNICs): slow adaptation of sigma and W
  adaptOn: false, homeoK: 1, homeoB: 1, tauH: 6, leak: 1, sensDb: 9, adaptW: 2, tauW: 10, covAlpha: 1,
};
const STORE = 'organics.v1';
let state = { ...DEFAULTS };
try { Object.assign(state, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch (e) { /* storage unavailable */ }
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* ignore */ } }, 300);
}

const model = new OrganicsCore(48000, 1, { params: { ...state } });
const NB = model.nBands;
const dE = model.dE;
const bandHz = Array.from(model.bandHz);
let selBand = bandHz.findIndex((f) => f > 1000);

const fmtHz = (f) => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)} kHz` : `${Math.round(f)} Hz`);
const fmtMs = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} s` : v >= 10 ? `${v.toFixed(0)} ms` : `${v.toFixed(1)} ms`);
const ratio = (d) => (d >= 0.995 ? '∞' : (1 / (1 - d)).toFixed(1));

const SCHEMA = {
  sigmaDb: { label: 'Semisaturation σ', min: -70, max: -3, step: 0.5, fmt: (v) => `${v.toFixed(1)} dBFS`, cls: 'mod',
    hint: 'Where division starts to bite: a⁺ ≈ σ below it, a⁺ ≈ pooled energy above it.' },
  depth: { label: 'Normalization depth d', min: 0, max: 1, step: 0.01, fmt: (v) => `${v.toFixed(2)} · ${ratio(v)}:1`, cls: 'mod',
    hint: 'Gain = (σ / a⁺)^d. d = 1 is pure normalization.' },
  makeupDb: { label: 'Makeup gain', min: -12, max: 30, step: 0.5, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB` },
  mix: { label: 'Wet / dry', min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}% wet` },
  poolWidth: { label: 'Pool width', min: 0, max: 24, step: 0.1, fmt: (v) => (v >= 23.95 ? 'broadband' : v < 0.05 ? 'own band' : `${v.toFixed(1)} ERB`),
    toPos: (v) => Math.min(v, 24), fromPos: (p) => (p >= 23.95 ? 200 : p), cls: 'mod',
    hint: 'Gaussian spread of the weights W from other bands into each band’s modulator.' },
  poolSelf: { label: 'Self weight', min: 0, max: 1, step: 0.01, fmt: (v) => v.toFixed(2), cls: 'mod',
    hint: '0 = a band is never turned down by its own energy — pure sidechain.' },
  poolSkew: { label: 'Spread asymmetry', min: -0.9, max: 0.9, step: 0.01, cls: 'mod',
    fmt: (v) => (Math.abs(v) < 0.02 ? 'symmetric' : v > 0 ? `low → high ${Math.round(v * 100)}%` : `high → low ${Math.round(-v * 100)}%`),
    hint: 'Positive = lows suppress highs more than the reverse (like upward spread of masking).' },
  poolGain: { label: 'Cross-band weight', min: 0, max: 2, step: 0.01, fmt: (v) => v.toFixed(2), cls: 'mod' },
  Ty: { label: 'Integration time at rest', min: 1, max: 300, log: true, fmt: fmtMs,
    hint: 'τ_y/σ. The circuit’s actual time constant is τ_y/a⁺ — it shrinks as a⁺ grows.' },
  taua: { label: 'Modulator time τₐ', min: 1, max: 1000, log: true, fmt: fmtMs, cls: 'mod' },
  attOn: { label: 'Attention field on', toggle: true },
  attHz: { label: 'Attended frequency', min: 60, max: 14000, log: true, fmt: fmtHz, cls: 'att' },
  attWidth: { label: 'Field width', min: 0.5, max: 10, step: 0.1, fmt: (v) => `${v.toFixed(1)} ERB`, cls: 'att' },
  attDb: { label: 'Input-gate gain b', min: 0, max: 24, step: 0.5, fmt: (v) => `+${v.toFixed(1)} dB`, cls: 'att' },
  holdDecay: { label: 'Memory decay', min: 0.5, max: 60, log: true, fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)} s`, cls: 'mem',
    hint: 'Time constant of the held activity once the input gate is closed.' },
  adaptOn: { label: 'Adaptation loop on (our extension)', toggle: true, cls: 'ext' },
  homeoB: { label: 'Input-gain scaling k_b', min: 0, max: 3, step: 0.01, cls: 'ext', fmt: (v) => v.toFixed(2),
    hint: 'Synaptic scaling: over-driven bands turn their input gain down, under-driven ones up. Does most of the equalizing.' },
  homeoK: { label: 'σ (contrast-gain) shift k_s', min: 0, max: 3, step: 0.01, cls: 'ext', fmt: (v) => v.toFixed(2),
    hint: 'Over-driven bands raise σ (CRF slides right); under-driven bands lower it (sensitize).' },
  tauH: { label: 'Homeostatic time τ_h', min: 0.5, max: 120, log: true, cls: 'ext', fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)} s`,
    hint: 'How fast σ and gain chase the setpoint. The setpoint itself drifts 4× slower.' },
  leak: { label: 'Leak back to baseline λ', min: 0.05, max: 3, log: true, cls: 'ext', fmt: (v) => v.toFixed(2),
    hint: 'Pulls σ and gain back toward their resting values. Small λ = fuller equalization and longer aftereffects; large λ = quick recovery.' },
  sensDb: { label: 'Sensitization limit', min: 0, max: 24, step: 0.5, cls: 'ext', fmt: (v) => `−${v.toFixed(1)} dB`,
    hint: 'How far an under-driven band may lower its σ.' },
  adaptW: { label: 'Pool reweighting k_w', min: 0, max: 4, step: 0.01, cls: 'ext', fmt: (v) => v.toFixed(2) },
  covAlpha: { label: 'Reweighting target', min: 0, max: 1, step: 0.01, cls: 'ext', fmt: (v) => (v > 0.98 ? 'covariance' : v < 0.02 ? 'co-activation' : `${Math.round(v * 100)}% covariance`),
    hint: 'Covariance: only bands that fluctuate together learn (decorrelation; anti-correlated ones end up below baseline). Co-activation: anything active at the same time learns.' },
  tauW: { label: 'Reweighting time τ_w', min: 0.5, max: 180, log: true, cls: 'ext', fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)} s` },
  readout: { label: 'Read out y directly', min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%`, cls: 'mem',
    hint: '0 = output follows the steady-state relation bz/a⁺; 1 = hear the principal cells themselves (smeared by τ_y/a⁺).' },
};

const POOL_PRESETS = [
  { name: 'Own band', p: { poolWidth: 0, poolSelf: 1, poolSkew: 0, poolGain: 1 } },
  { name: 'Critical band', p: { poolWidth: 1.5, poolSelf: 1, poolSkew: 0, poolGain: 1 } },
  { name: 'Masking spread', p: { poolWidth: 5, poolSelf: 1, poolSkew: 0.55, poolGain: 1 } },
  { name: 'Broadband', p: { poolWidth: 200, poolSelf: 1, poolSkew: 0, poolGain: 1 } },
  { name: 'Others only', p: { poolWidth: 4, poolSelf: 0, poolSkew: 0, poolGain: 1.5 } },
];

/* ------------------------------------------------------------------ audio */
let ctx = null, node = null, srcNode = null, buffer = null, bufferName = '', srcKind = null;
let playing = false, micStream = null, latency = 1024, workletReady = null;
let lastMeters = null;
const meterListeners = new Set();
let demoBuffer = null;

const status = (t) => { $('#status').textContent = t; };

async function ensureCtx() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    workletReady = ctx.audioWorklet.addModule('worklet.js').then(() => {
      node = new AudioWorkletNode(ctx, 'organics', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
        processorOptions: { params: { ...state, bypass, hold: holdOn } },
      });
      node.port.onmessage = (e) => {
        const msg = e.data;
        if (msg.type === 'meters') { lastMeters = msg.m; meterListeners.forEach((f) => f(msg.m)); updateTransportMeters(msg.m); }
        else if (msg.type === 'info') latency = msg.latency;
      };
      node.connect(ctx.destination);
    });
  }
  if (ctx.state === 'suspended') await ctx.resume();
  await workletReady;
}

function sendParams() {
  model.setParams({ ...state });
  if (node) node.port.postMessage({ type: 'params', params: { ...state, bypass, hold: holdOn } });
  save();
  dirty = true;
}

function stopSource() {
  if (srcNode) {
    try { if (srcNode.stop) srcNode.stop(); } catch (e) { /* already stopped */ }
    srcNode.disconnect();
    srcNode = null;
  }
  playing = false;
  updatePlayBtn();
}
function stopMic(reason) {
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  if (srcKind === 'mic') { stopSource(); if (reason) status(reason); }
}

async function play() {
  await ensureCtx();
  if (srcKind === 'mic') return startMic();
  if (!buffer) return;
  stopSource();
  srcNode = ctx.createBufferSource();
  srcNode.buffer = buffer; srcNode.loop = true;
  srcNode.connect(node);
  srcNode.start();
  playing = true;
  updatePlayBtn();
  status(`Playing ${bufferName} · ${(latency / ctx.sampleRate * 1000).toFixed(0)} ms latency`);
}

async function startMic() {
  await ensureCtx();
  stopSource();
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) { status('Microphone not available or permission denied.'); return; }
  srcNode = ctx.createMediaStreamSource(micStream);
  srcNode.connect(node);
  playing = true; updatePlayBtn();
  status('Live input — use headphones to avoid feedback. The mic switches off if you leave the page.');
}

async function chooseSource(kind) {
  await ensureCtx();
  document.querySelectorAll('.src').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.src === kind)));
  if (kind !== 'mic') stopMic();
  if (kind === 'demo') {
    stopSource();
    srcKind = 'demo';
    if (!demoBuffer) { status('Synthesising the demo mix…'); demoBuffer = await renderDemo(ctx.sampleRate); }
    buffer = demoBuffer; bufferName = 'the demo mix';
    $('#playBtn').disabled = false;
    await play();
  } else if (kind === 'file') {
    $('#fileInput').click();
  } else if (kind === 'mic') {
    srcKind = 'mic'; buffer = null;
    $('#playBtn').disabled = false;
    await startMic();
  }
  refreshRenderBtn();
}

async function loadFile(file) {
  await ensureCtx();
  stopMic();
  status(`Decoding ${file.name}…`);
  try {
    const ab = await file.arrayBuffer();
    buffer = await ctx.decodeAudioData(ab);
  } catch (e) { status(`Couldn’t decode ${file.name}.`); return; }
  srcKind = 'file'; bufferName = file.name;
  document.querySelectorAll('.src').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.src === 'file')));
  $('#playBtn').disabled = false;
  refreshRenderBtn();
  await play();
}

function updatePlayBtn() {
  const b = $('#playBtn');
  b.classList.toggle('on', playing);
  $('.lbl', b).textContent = playing ? (srcKind === 'mic' ? 'Stop input' : 'Stop') : (srcKind === 'mic' ? 'Start input' : 'Play');
}

/* bypass + hold */
let bypass = false, holdOn = false, holdLatched = false;
function setBypass(v) {
  bypass = v; $('#abBtn').setAttribute('aria-pressed', String(v)); sendParams();
}
function setHold(v) {
  holdOn = v;
  document.querySelectorAll('.hold, .hold-big').forEach((b) => { b.classList.toggle('on', v); b.classList.toggle('latched', v && holdLatched); });
  sendParams();
}

function updateTransportMeters(m) {
  const pct = (db) => `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`;
  $('#mIn').style.setProperty('--v', pct(m.inTot));
  $('#mOut').style.setProperty('--v', pct(m.outTot));
}

/* offline render */
async function renderOffline() {
  if (!buffer) return;
  const btn = $('#renderBtn');
  if (btn) { btn.disabled = true; $('b', btn).textContent = 'Rendering…'; }
  status(`Rendering ${bufferName} through the circuit…`);
  const sr = buffer.sampleRate, lat = 1024, len = buffer.length + lat;
  const off = new OfflineAudioContext(2, len, sr);
  await off.audioWorklet.addModule('worklet.js');
  const n = new AudioWorkletNode(off, 'organics', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2,
    channelCountMode: 'explicit', channelInterpretation: 'speakers',
    processorOptions: { params: { ...state, bypass: false, hold: false } },
  });
  const s = off.createBufferSource(); s.buffer = buffer;
  s.connect(n).connect(off.destination); s.start();
  const out = await off.startRendering();
  const L = out.getChannelData(0).subarray(lat), R = out.getChannelData(1).subarray(lat);
  const wav = encodeWav([L, R], sr);
  const base = (bufferName === 'the demo mix' ? 'organics-demo' : bufferName.replace(/\.[^.]+$/, '')) + '-organics.wav';
  const a = h('a', { href: URL.createObjectURL(wav), download: base });
  document.body.append(a); a.click(); a.remove();
  status(`Rendered ${base}.`);
  if (btn) { btn.disabled = false; $('b', btn).textContent = 'Render to WAV'; }
}
function encodeWav(chs, sr) {
  const n = chs[0].length, nc = chs.length, bytes = 44 + n * nc * 2;
  const v = new DataView(new ArrayBuffer(bytes));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, bytes - 8, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * nc * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
    const x = Math.max(-1, Math.min(1, chs[c][i]));
    v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2;
  }
  return new Blob([v.buffer], { type: 'audio/wav' });
}

/* ------------------------------------------------------------------ controls */
const ctlRegistry = new Map(); // key -> [elements]
const chipRegistry = new Set();

function toPos(key, v) {
  const s = SCHEMA[key];
  if (s.toPos) return s.toPos(v);
  if (s.log) return Math.round(1000 * Math.log(v / s.min) / Math.log(s.max / s.min));
  return v;
}
function fromPos(key, p) {
  const s = SCHEMA[key];
  if (s.fromPos) return s.fromPos(+p);
  if (s.log) return s.min * Math.pow(s.max / s.min, +p / 1000);
  return +p;
}
function makeCtl(key) {
  const s = SCHEMA[key];
  let el;
  if (s.toggle) {
    const input = h('input', { type: 'checkbox' });
    input.checked = !!state[key];
    input.addEventListener('change', () => { state[key] = input.checked; syncCtl(key); sendParams(); });
    el = h('label', { class: `toggle ${s.cls || ''}` }, input, s.label);
    el._input = input;
  } else {
    const id = `c-${key}-${Math.random().toString(36).slice(2, 7)}`;
    const input = h('input', {
      type: 'range', id,
      min: s.log ? 0 : s.min, max: s.log ? 1000 : s.max, step: s.log ? 1 : (s.step || 0.01),
    });
    const out = h('output', { for: id });
    input.addEventListener('input', () => { state[key] = fromPos(key, input.value); syncCtl(key); sendParams(); });
    input.addEventListener('dblclick', () => { state[key] = DEFAULTS[key]; syncCtl(key); sendParams(); });
    el = h('div', { class: `ctl ${s.cls || ''}` }, h('label', { for: id }, s.label), out, input, s.hint ? h('div', { class: 'hint' }, s.hint) : null);
    el._input = input; el._out = out;
  }
  if (!ctlRegistry.has(key)) ctlRegistry.set(key, new Set());
  ctlRegistry.get(key).add(el);
  paintCtl(key, el);
  return el;
}
function paintCtl(key, el) {
  const s = SCHEMA[key];
  if (s.toggle) { el._input.checked = !!state[key]; return; }
  const p = toPos(key, state[key]);
  el._input.value = p;
  const lo = +el._input.min, hi = +el._input.max;
  el._input.style.setProperty('--p', `${((p - lo) / (hi - lo)) * 100}%`);
  el._out.textContent = s.fmt ? s.fmt(state[key]) : state[key];
}
function syncCtl(key) {
  const set = ctlRegistry.get(key);
  if (set) set.forEach((el) => { if (el.isConnected) paintCtl(key, el); else set.delete(el); });
  chipRegistry.forEach((f) => f());
}
function syncAll() { Object.keys(SCHEMA).forEach(syncCtl); }

function poolChips() {
  const wrap = h('div', { class: 'chips' });
  const btns = POOL_PRESETS.map((pr) => {
    const b = h('button', { type: 'button', onclick: () => { Object.assign(state, pr.p); syncAll(); sendParams(); } }, pr.name);
    return [b, pr];
  });
  btns.forEach(([b]) => wrap.append(b));
  const paint = () => {
    if (!wrap.isConnected && wrap._mounted) { chipRegistry.delete(paint); return; }
    wrap._mounted = true;
    btns.forEach(([b, pr]) => b.classList.toggle('on', Object.entries(pr.p).every(([k, v]) => Math.abs(state[k] - v) < 1e-6 || (k === 'poolWidth' && v >= 24 && state[k] >= 24))));
  };
  chipRegistry.add(paint); paint();
  return wrap;
}

/* ------------------------------------------------------------------ views */
const views = new Set();
let dirty = true;
const COL = {};
function readColors() {
  for (const k of ['bg', 'line', 'line2', 'ink', 'dim', 'faint', 'y', 'a', 'att', 'hold']) COL[k] = css(`--${k}`);
}
const bandX = (j, x0, w) => x0 + (j + 0.5) * (w / NB);
const freqToBand = (f) => erbNum(f) / dE - 0;
const FTICKS = [50, 100, 200, 500, 1000, 2000, 5000, 10000];

class View {
  constructor(title, height, sub = '') {
    this.el = h('div', { class: 'view' });
    this.head = h('header', {}, h('h3', {}, title), this.sub = h('small', {}, sub));
    this.canvas = h('canvas');
    this.canvas.style.height = `${height}px`;
    this.el.append(this.head, this.canvas);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.canvas);
    this.g = this.canvas.getContext('2d');
    views.add(this);
  }
  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(10, r.width); this.H = Math.max(10, r.height);
    this.canvas.width = Math.round(this.W * dpr); this.canvas.height = Math.round(this.H * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }
  alive() { if (!this.el.isConnected) { views.delete(this); this.ro.disconnect(); if (this.dispose) this.dispose(); return false; } return true; }
  freqAxis(x0, w, y) {
    const g = this.g; g.fillStyle = COL.faint; g.font = '10px JetBrains Mono, monospace'; g.textAlign = 'center';
    let lastX = -1e9;
    for (const f of FTICKS) {
      const b = freqToBand(f); if (b < 0 || b > NB - 1) continue;
      const x = x0 + (b + 0.5) * (w / NB);
      if (x - lastX < 26) continue;
      g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x, y); lastX = x;
    }
  }
  pickBand(ev, x0, w) {
    const r = this.canvas.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const j = Math.floor(((x - x0) / w) * NB);
    if (j >= 0 && j < NB) { selBand = j; dirty = true; }
  }
}

class BandsView extends View {
  constructor(opts = {}) {
    super(opts.title || 'Bands — level in / out, and gain reduction', opts.height || 230, 'click a band to inspect it');
    this.opts = opts;
    this.canvas.addEventListener('click', (e) => this.pickBand(e, 34, this.W - 44));
    const lg = h('div', { class: 'legend' },
      h('span', {}, h('i', { style: `background:${css('--line2')}` }), 'input'),
      h('span', {}, h('i', { style: `background:${css('--y')}` }), 'output'),
      h('span', {}, h('i', { style: `background:${css('--a')}` }), 'gain reduction (σ/a⁺)^d'),
      h('span', {}, h('i', { style: `background:${css('--att')}` }), 'attention gate b'));
    this.el.append(lg);
  }
  draw() {
    const g = this.g, W = this.W, H = this.H, m = lastMeters;
    const x0 = 34, w = W - 44, grH = H * 0.28, top = grH + 16, bot = H - 16, lh = bot - top;
    g.clearRect(0, 0, W, H);
    // grids
    g.strokeStyle = COL.line; g.lineWidth = 1; g.fillStyle = COL.faint; g.font = '10px JetBrains Mono, monospace'; g.textAlign = 'right';
    g.fillStyle = COL.faint;
    for (const db of [0, -20, -40, -60, -80]) {
      const y = top + (-db / 80) * lh; g.beginPath(); g.moveTo(x0, y + 0.5); g.lineTo(x0 + w, y + 0.5); g.stroke();
      g.fillText(`${db}`, x0 - 4, y + 3);
    }
    g.fillStyle = COL.a;
    for (const db of [-12, -24]) {
      const y = 2 + (-db / 30) * grH; g.fillText(`${db}`, x0 - 4, y + 3);
      g.beginPath(); g.moveTo(x0, y + 0.5); g.lineTo(x0 + w, y + 0.5); g.strokeStyle = COL.line; g.stroke();
    }
    const bw = w / NB;
    // selected
    g.fillStyle = 'rgba(255,255,255,0.04)';
    g.fillRect(x0 + selBand * bw, 0, bw, bot);
    if (m) {
      for (let j = 0; j < NB; j++) {
        const x = x0 + j * bw;
        const yi = top + Math.min(1, Math.max(0, -m.inDb[j] / 80)) * lh;
        const yo = top + Math.min(1, Math.max(0, -m.outDb[j] / 80)) * lh;
        g.fillStyle = COL.line2; g.fillRect(x + 1, yi, bw - 2, bot - yi);
        g.fillStyle = COL.y; g.globalAlpha = 0.85; g.fillRect(x + bw * 0.3, yo, bw * 0.4, bot - yo); g.globalAlpha = 1;
        const gr = Math.min(30, -m.grDb[j]);
        g.fillStyle = COL.a; g.fillRect(x + 1, 2, bw - 2, (gr / 30) * grH);
      }
    }
    // attention field
    if (state.attOn) {
      const eAtt = erbNum(state.attHz), gA = Math.pow(10, state.attDb / 20) - 1;
      g.strokeStyle = COL.att; g.lineWidth = 1.5; g.beginPath();
      for (let j = 0; j <= NB * 4; j++) {
        const bj = j / 4 - 0.5; const e = bj * dE; const d = (e - eAtt) / Math.max(0.1, state.attWidth);
        const b = 1 + gA * Math.exp(-0.5 * d * d); const db = 20 * Math.log10(b);
        const x = x0 + (bj + 0.5) * bw, y = bot - (db / 24) * lh * 0.9;
        j ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.stroke();
    }
    if (state.holdVisual || (m && m.hold > 0.01)) {
      g.fillStyle = COL.hold; g.globalAlpha = 0.12 * (m ? m.hold : 1); g.fillRect(x0, 0, w, bot); g.globalAlpha = 1;
    }
    this.freqAxis(x0, w, H - 3);
    g.fillStyle = COL.a; g.textAlign = 'left'; g.font = '10px JetBrains Mono, monospace';
    g.fillText('gain reduction, dB', x0 + 4, grH + 12);
    this.sub.textContent = m ? `band ${selBand + 1} · ${fmtHz(bandHz[selBand])} · in ${m.inDb[selBand].toFixed(1)} dB · GR ${m.grDb[selBand].toFixed(1)} dB` : 'start a source to see activity';
  }
}

class SpectroView extends View {
  constructor(opts = {}) {
    super(opts.title || 'History — gain reduction per band (amber) over input (teal)', opts.height || 170, '≈ last 10 s');
    this.cols = 300;
    this.buf = document.createElement('canvas'); this.buf.width = this.cols; this.buf.height = NB;
    this.bg = this.buf.getContext('2d');
    this.bg.fillStyle = '#111315'; this.bg.fillRect(0, 0, this.cols, NB);
    this.img = this.bg.createImageData(1, NB);
    this.fn = (m) => this.push(m); meterListeners.add(this.fn);
  }
  dispose() { meterListeners.delete(this.fn); }
  push(m) {
    this.bg.drawImage(this.buf, -1, 0);
    const d = this.img.data;
    const y = [95, 211, 196], a = [240, 166, 64], hc = [255, 107, 139];
    for (let j = 0; j < NB; j++) {
      const r = NB - 1 - j;
      const li = Math.max(0, Math.min(1, (m.inDb[j] + 70) / 60));
      const gr = Math.max(0, Math.min(1, -m.grDb[j] / 24));
      const base = [17 + (y[0] - 17) * li * 0.55, 19 + (y[1] - 19) * li * 0.55, 21 + (y[2] - 21) * li * 0.55];
      const tgt = m.hold > 0.5 ? hc : a;
      for (let c = 0; c < 3; c++) d[r * 4 + c] = base[c] + (tgt[c] - base[c]) * Math.pow(gr, 0.8);
      d[r * 4 + 3] = 255;
    }
    this.bg.putImageData(this.img, this.cols - 1, 0);
    dirty = true;
  }
  draw() {
    const g = this.g; g.clearRect(0, 0, this.W, this.H);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.buf, 34, 0, this.W - 44, this.H - 4);
    g.fillStyle = COL.faint; g.font = '10px JetBrains Mono, monospace'; g.textAlign = 'right';
    for (const f of [100, 1000, 10000]) {
      const b = freqToBand(f); const y = (1 - (b + 0.5) / NB) * (this.H - 4);
      g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, 30, y + 3);
    }
  }
}

class TransferView extends View {
  constructor(opts = {}) { super('Static curve — one tone in its own pool', opts.height || 260, 'dots: live bands'); }
  draw() {
    const g = this.g, W = this.W, H = this.H, m = lastMeters;
    const x0 = 36, y0 = 8, w = W - 46, hh = H - 30;
    const X = (db) => x0 + ((db + 80) / 80) * w;
    const Y = (db) => y0 + (1 - (db + 80) / 100) * hh; // -80..+20
    g.clearRect(0, 0, W, H);
    g.strokeStyle = COL.line; g.fillStyle = COL.faint; g.font = '10px JetBrains Mono, monospace'; g.lineWidth = 1;
    for (let db = -80; db <= 0; db += 20) {
      g.beginPath(); g.moveTo(X(db) + 0.5, y0); g.lineTo(X(db) + 0.5, y0 + hh); g.stroke();
      g.textAlign = 'center'; g.fillText(`${db}`, X(db), H - 8);
    }
    for (let db = -80; db <= 20; db += 20) {
      g.beginPath(); g.moveTo(x0, Y(db) + 0.5); g.lineTo(x0 + w, Y(db) + 0.5); g.stroke();
      g.textAlign = 'right'; g.fillText(`${db}`, x0 - 4, Y(db) + 3);
    }
    // identity
    g.setLineDash([3, 4]); g.strokeStyle = COL.line2; g.beginPath(); g.moveTo(X(-80), Y(-80)); g.lineTo(X(0), Y(0)); g.stroke(); g.setLineDash([]);
    // sigma marker
    g.strokeStyle = COL.a; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(X(state.sigmaDb), y0); g.lineTo(X(state.sigmaDb), y0 + hh); g.stroke(); g.globalAlpha = 1;
    g.fillStyle = COL.a; g.textAlign = 'left'; g.fillText('σ', X(state.sigmaDb) + 4, y0 + 10);
    // curve
    const s = Math.pow(10, state.sigmaDb / 20), d = state.depth, self = state.poolSelf;
    const curve = (inDb) => {
      const E = Math.pow(10, inDb / 10);
      const ap = Math.sqrt(s * s + self * E);
      const wet = inDb + 20 * d * Math.log10(s / ap) + state.makeupDb;
      const lin = state.mix * Math.pow(10, wet / 20) + (1 - state.mix) * Math.pow(10, inDb / 20);
      return 20 * Math.log10(lin);
    };
    g.strokeStyle = COL.y; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i <= 160; i++) { const db = -80 + i * 0.5; const o = curve(db); i ? g.lineTo(X(db), Y(o)) : g.moveTo(X(db), Y(o)); }
    g.stroke();
    if (m) {
      for (let j = 0; j < NB; j++) {
        if (m.inDb[j] < -80) continue;
        g.fillStyle = j === selBand ? COL.ink : COL.a; g.globalAlpha = j === selBand ? 1 : 0.6;
        g.beginPath(); g.arc(X(m.inDb[j]), Y(m.outDb[j]), j === selBand ? 4 : 2.5, 0, Math.PI * 2); g.fill();
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = COL.faint; g.textAlign = 'left'; g.fillText('out dB', x0 + 4, y0 + 10);
    g.textAlign = 'right'; g.fillText('band energy in, dB', x0 + w, H - 20);
    this.sub.textContent = `${ratio(d)}:1 asymptote · knee at σ = ${state.sigmaDb.toFixed(0)} dB`;
  }
}

class TauView extends View {
  constructor(opts = {}) { super('Timing — effective time constant τ_y / a⁺ vs level', opts.height || 260, 'no attack/release knobs'); }
  draw() {
    const g = this.g, W = this.W, H = this.H, m = lastMeters;
    const x0 = 44, y0 = 8, w = W - 54, hh = H - 30;
    const lo = Math.log10(0.1), hi = Math.log10(2000);
    const X = (db) => x0 + ((db + 80) / 80) * w;
    const Y = (ms) => y0 + (1 - (Math.log10(Math.max(0.1, ms)) - lo) / (hi - lo)) * hh;
    g.clearRect(0, 0, W, H);
    g.strokeStyle = COL.line; g.fillStyle = COL.faint; g.font = '10px JetBrains Mono, monospace'; g.lineWidth = 1;
    for (let db = -80; db <= 0; db += 20) { g.beginPath(); g.moveTo(X(db) + 0.5, y0); g.lineTo(X(db) + 0.5, y0 + hh); g.stroke(); g.textAlign = 'center'; g.fillText(`${db}`, X(db), H - 8); }
    for (const ms of [0.1, 1, 10, 100, 1000]) { g.beginPath(); g.moveTo(x0, Y(ms) + 0.5); g.lineTo(x0 + w, Y(ms) + 0.5); g.stroke(); g.textAlign = 'right'; g.fillText(ms >= 1000 ? '1 s' : `${ms} ms`, x0 - 4, Y(ms) + 3); }
    // frame resolution shading
    const frameMs = 256 / 48 / 4;
    g.fillStyle = 'rgba(255,255,255,0.025)'; g.fillRect(x0, Y(frameMs), w, y0 + hh - Y(frameMs));
    // tau_a line
    g.setLineDash([4, 4]); g.strokeStyle = COL.a; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(x0, Y(state.taua)); g.lineTo(x0 + w, Y(state.taua)); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
    g.fillStyle = COL.a; g.textAlign = 'right'; g.fillText('τₐ', x0 + w - 4, Y(state.taua) - 4);
    // theory
    const s = Math.pow(10, state.sigmaDb / 20);
    g.strokeStyle = COL.y; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i <= 160; i++) {
      const db = -80 + i * 0.5, E = Math.pow(10, db / 10);
      const t = state.Ty * s / Math.sqrt(s * s + Math.max(state.poolSelf, 0.0) * E);
      i ? g.lineTo(X(db), Y(t)) : g.moveTo(X(db), Y(t));
    }
    g.stroke();
    if (m) {
      for (let j = 0; j < NB; j++) {
        if (m.inDb[j] < -80) continue;
        g.fillStyle = j === selBand ? COL.ink : COL.y; g.globalAlpha = j === selBand ? 1 : 0.55;
        g.beginPath(); g.arc(X(m.inDb[j]), Y(m.tauMs[j]), j === selBand ? 4 : 2.5, 0, Math.PI * 2); g.fill();
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = COL.faint; g.textAlign = 'right'; g.fillText('band energy in, dB', x0 + w, H - 20);
    this.sub.textContent = m ? `band ${selBand + 1}: τ = ${fmtMs(m.tauMs[selBand])}` : 'louder → faster';
  }
}

class PoolView extends View {
  constructor(opts = {}) {
    super('Pool — who turns the selected band down', opts.height || 200, '');
    this.canvas.addEventListener('click', (e) => this.pickBand(e, 34, this.W - 44));
    this.el.append(h('div', { class: 'legend' },
      h('span', {}, h('i', { style: `background:${css('--line2')}` }), 'weight W'),
      h('span', {}, h('i', { style: `background:${css('--a')}` }), 'live share of the selected band’s a'),
      h('span', {}, h('i', { style: `background:${css('--ink')}` }), 'selected band')));
  }
  draw() {
    const g = this.g, W = this.W, H = this.H, m = lastMeters;
    const x0 = 34, w = W - 44, top = 10, bot = H - 18, hh = bot - top, bw = w / NB;
    g.clearRect(0, 0, W, H);
    const row = selBand * NB;
    let maxW = 0; for (let k = 0; k < NB; k++) maxW = Math.max(maxW, model.W[row + k]);
    maxW = Math.max(maxW, 1e-6);
    // live contributions
    let contrib = null, tot = 0;
    if (m) {
      const s2 = Math.pow(10, state.sigmaDb / 10);
      contrib = new Float64Array(NB);
      for (let k = 0; k < NB; k++) { contrib[k] = model.W[row + k] * Math.pow(10, m.inDb[k] / 10); tot += contrib[k]; }
      tot += s2;
    }
    g.strokeStyle = COL.line; g.beginPath(); g.moveTo(x0, bot + 0.5); g.lineTo(x0 + w, bot + 0.5); g.stroke();
    for (let k = 0; k < NB; k++) {
      const x = x0 + k * bw;
      const wh = (model.W[row + k] / maxW) * hh;
      g.strokeStyle = k === selBand ? COL.ink : COL.line2; g.lineWidth = 1;
      g.strokeRect(x + 1.5, bot - wh + 0.5, bw - 3, wh);
      if (contrib && tot > 0) {
        const c = contrib[k] / tot;
        g.fillStyle = COL.a; g.globalAlpha = 0.85; g.fillRect(x + 2, bot - c * hh, bw - 4, c * hh); g.globalAlpha = 1;
      }
    }
    // selected marker
    g.fillStyle = COL.ink; g.beginPath();
    const cx = x0 + (selBand + 0.5) * bw; g.moveTo(cx, top - 6); g.lineTo(cx - 4, top - 1); g.lineTo(cx + 4, top - 1); g.fill();
    this.freqAxis(x0, w, H - 4);
    let sigShare = '';
    if (m && tot > 0) sigShare = ` · σ² share ${(100 * Math.pow(10, state.sigmaDb / 10) / tot).toFixed(0)}%`;
    this.sub.textContent = `band ${selBand + 1} · ${fmtHz(bandHz[selBand])}${sigShare}`;
  }
}

class EqView {
  constructor() {
    this.el = h('div', { class: 'view eq' });
    this.el.innerHTML = `
      <div class="l">τ<sub>y</sub> <span class="y">ẏ</span> = −<span class="y">y</span> + <span class="b">b</span>·z + (1 − <span class="a">a⁺</span>)·W<sub>r</sub> <span class="y">y</span></div>
      <div class="l">τ<sub>a</sub> <span class="a">ȧ</span> = −<span class="a">a</span> + σ² + Σ<sub>k</sub> W<sub>jk</sub> |<span class="y">y</span><sub>k</sub>|² <span class="a">a</span><sub>k</sub></div>
      <div>steady state: <span class="y">y</span> = <span class="b">b</span>z / √(σ² + Σ W b²|z|²)</div>
      <div class="live"></div>`;
    this.live = $('.live', this.el);
    views.add(this);
  }
  alive() { if (!this.el.isConnected) { views.delete(this); return false; } return true; }
  resize() {}
  draw() {
    const m = lastMeters, j = selBand, s = Math.pow(10, state.sigmaDb / 20);
    if (!m) { this.live.innerHTML = `band ${j + 1} (${fmtHz(bandHz[j])}) · σ = ${s.toFixed(4)} · waiting for audio`; return; }
    const gain = m.grDb[j];
    this.live.innerHTML = `band ${j + 1} · ${fmtHz(bandHz[j])}<br>
      |z|² = ${m.inDb[j].toFixed(1)} dB · <span class="a">a⁺ = ${m.aPlus[j].toPrecision(3)}</span> (σ = ${s.toPrecision(3)})<br>
      gain (σ/a⁺)<sup>d</sup> = <span class="a">${gain.toFixed(1)} dB</span> · τ<sub>y</sub>/a⁺ = <span class="y">${fmtMs(m.tauMs[j])}</span>
      ${m.hold > 0.01 ? `<br><span class="h">hold ${Math.round(m.hold * 100)}% — input gate closed, recurrent gate open</span>` : ''}`;
  }
}

// ---- [our extension] adaptation history + CRF-over-time view
const adaptHist = []; // {t, db: σ shift per band, gdb: input-gain shift per band}
let lastHistT = 0;
meterListeners.add((m) => {
  if (!state.adaptOn || !m.adaptDb) { if (adaptHist.length) adaptHist.length = 0; return; }
  const t = performance.now() / 1000;
  if (t - lastHistT < 0.25) return;
  lastHistT = t;
  adaptHist.push({ t, db: Float32Array.from(m.adaptDb), gdb: Float32Array.from(m.gainDb || m.adaptDb.map(() => 0)) });
  while (adaptHist.length && t - adaptHist[0].t > 60) adaptHist.shift();
});

class AdaptCrfView extends View {
  constructor(opts = {}) {
    super('CRF over time — selected band, probe alone (our extension)', opts.height || 360, 'click a band in the other views');
    this.el.classList.add('ext-view');
    this.el.append(h('div', { class: 'legend' },
      h('span', {}, h('i', { style: `background:${css('--line2')}` }), 'unadapted (plain ORGaNICs)'),
      h('span', {}, h('i', { style: `background:${css('--ext')}` }), 'now'),
      h('span', {}, h('i', { style: `background:${css('--ext')};opacity:.35` }), '5–30 s ago'),
      h('span', {}, h('i', { style: `background:${css('--a')}` }), 'live input'),
      h('span', {}, h('i', { style: `background:${css('--ink')}` }), 'input gain (strip)')));
  }
  // probe alone: input gain b (gDb, amplitude dB) scales the drive; σ shift (sDb, energy dB) moves the knee
  curve(inDb, sDb, gDb) {
    const s0 = Math.pow(10, state.sigmaDb / 20), d = state.depth;
    const s2 = s0 * s0 * Math.pow(10, sDb / 10);
    const E = Math.pow(10, (inDb + gDb) / 10);
    return inDb + gDb + state.makeupDb + 20 * d * Math.log10(s0 / Math.sqrt(s2 + state.poolSelf * E));
  }
  draw() {
    const g = this.g, W = this.W, H = this.H, m = lastMeters, j = selBand, ext = css('--ext');
    const x0 = 40, w = W - 50, cTop = 8, cH = H * 0.58, sTop = cTop + cH + 30, sH = H - sTop - 18;
    const X = (db) => x0 + ((db + 80) / 80) * w;
    const Y = (db) => cTop + (1 - (db + 80) / 100) * cH;
    g.clearRect(0, 0, W, H);
    g.font = '10px JetBrains Mono, monospace'; g.lineWidth = 1;
    g.strokeStyle = COL.line; g.fillStyle = COL.faint;
    for (let db = -80; db <= 0; db += 20) { g.beginPath(); g.moveTo(X(db) + 0.5, cTop); g.lineTo(X(db) + 0.5, cTop + cH); g.stroke(); g.textAlign = 'center'; g.fillText(`${db}`, X(db), cTop + cH + 12); }
    for (let db = -80; db <= 20; db += 20) { g.beginPath(); g.moveTo(x0, Y(db) + 0.5); g.lineTo(x0 + w, Y(db) + 0.5); g.stroke(); g.textAlign = 'right'; g.fillText(`${db}`, x0 - 4, Y(db) + 3); }
    const plot = (sDb, gDb, style, alpha, width, dash) => {
      g.strokeStyle = style; g.globalAlpha = alpha; g.lineWidth = width; g.setLineDash(dash || []); g.beginPath();
      for (let i = 0; i <= 160; i++) { const db = -80 + i * 0.5; const o = this.curve(db, sDb, gDb); i ? g.lineTo(X(db), Y(o)) : g.moveTo(X(db), Y(o)); }
      g.stroke(); g.globalAlpha = 1; g.setLineDash([]);
    };
    plot(0, 0, COL.line2, 1, 1.5, [4, 4]);
    const now = performance.now() / 1000, on = state.adaptOn && m && m.adaptDb;
    if (on && adaptHist.length) {
      for (const ago of [30, 25, 20, 15, 10, 5]) {
        const e = adaptHist.find((x) => x.t >= now - ago);
        if (!e || now - e.t < ago - 1) continue;
        plot(e.db[j], e.gdb[j], ext, 0.12 + 0.35 * (1 - ago / 30), 1.2);
      }
    }
    const cs = on ? m.adaptDb[j] : 0, cg = on && m.gainDb ? m.gainDb[j] : 0;
    plot(cs, cg, on ? ext : COL.y, 1, 2.2);
    g.fillStyle = COL.faint; g.textAlign = 'center'; g.fillText('σ₀', X(state.sigmaDb), cTop + 10);
    if (Math.abs(cs) > 0.3) { const kn = state.sigmaDb + cs / 2 - cg; g.strokeStyle = ext; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(X(kn), cTop + 14); g.lineTo(X(kn), cTop + cH); g.stroke(); g.globalAlpha = 1; g.fillStyle = ext; g.fillText('knee now', X(kn), cTop + 10); }
    if (m) { const li = m.inDb[j]; if (li > -80) { g.fillStyle = COL.a; g.beginPath(); g.arc(X(li), Y(this.curve(li, cs, cg)), 4, 0, Math.PI * 2); g.fill(); } }
    g.fillStyle = COL.faint; g.textAlign = 'left'; g.fillText('out dB', x0 + 4, cTop + 10);
    g.textAlign = 'right'; g.fillText('probe level in band, dB', x0 + w, cTop + cH - 4);
    // signed time strip: σ shift (lime) and input gain (ink), last 60 s
    g.fillStyle = COL.faint; g.textAlign = 'left'; g.fillText('σ shift (lime) and input gain (white), dB, last 60 s', x0 + 4, sTop - 6);
    const lo = -12, hi = 24, TX = (t) => x0 + (1 - (now - t) / 60) * w, TY = (v) => sTop + (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * sH;
    g.strokeStyle = COL.line; g.strokeRect(x0 + 0.5, sTop + 0.5, w - 1, sH - 1);
    for (const v of [-10, 0, 10, 20]) { g.strokeStyle = v === 0 ? COL.line2 : COL.line; g.beginPath(); g.moveTo(x0, TY(v) + 0.5); g.lineTo(x0 + w, TY(v) + 0.5); g.stroke(); g.textAlign = 'right'; g.fillText(`${v > 0 ? '+' : ''}${v}`, x0 - 4, TY(v) + 3); }
    for (const ago of [60, 45, 30, 15, 0]) { g.textAlign = 'center'; g.fillText(ago ? `−${ago}s` : 'now', TX(now - ago), sTop + sH + 12); }
    if (on && adaptHist.length > 1) {
      for (const [key, stroke] of [['gdb', COL.ink], ['db', ext]]) {
        g.strokeStyle = stroke; g.lineWidth = 1.8; g.beginPath();
        adaptHist.forEach((e, i) => { i ? g.lineTo(TX(e.t), TY(e[key][j])) : g.moveTo(TX(e.t), TY(e[key][j])); });
        g.stroke();
      }
    } else { g.fillStyle = COL.dim; g.textAlign = 'center'; g.fillText(state.adaptOn ? 'collecting…' : 'adaptation loop off — CRF stays put (plain ORGaNICs)', x0 + w / 2, sTop + sH / 2 + 3); }
    const sg = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`;
    this.sub.textContent = `band ${j + 1} · ${fmtHz(bandHz[j])} · σ ${sg(cs)} dB · gain ${sg(cg)} dB`;
  }
}

class AdaptView extends View {
  constructor(opts = {}) {
    super('Homeostatic state — our extension, not ORGaNICs', opts.height || 360, '');
    this.el.classList.add('ext-view');
    this.canvas.addEventListener('click', (e) => this.pickBand(e, 34, this.W - 44));
    this.el.append(h('div', { class: 'legend' },
      h('span', {}, h('i', { style: `background:${css('--ext')}` }), 'σ shift'),
      h('span', {}, h('i', { style: `background:${css('--ink')}` }), 'input-gain shift'),
      h('span', {}, h('i', { style: `background:${css('--a')}` }), 'response vs setpoint (error)')));
  }
  draw() {
    const g = this.g, W = this.W, H = this.H, m = lastMeters;
    const x0 = 34, w = W - 44, bw = w / NB, top = 6, barH = H * 0.42, hm0 = top + barH + 26, hmH = H - hm0 - 16;
    const ext = css('--ext'), lo = -15, hi = 25, Yb = (v) => top + (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * barH;
    g.clearRect(0, 0, W, H);
    g.font = '10px JetBrains Mono, monospace'; g.fillStyle = COL.faint; g.textAlign = 'right';
    for (const db of [-10, 0, 10, 20]) { const y = Yb(db); g.fillText(`${db > 0 ? '+' : ''}${db}`, x0 - 4, y + 3); g.strokeStyle = db === 0 ? COL.line2 : COL.line; g.beginPath(); g.moveTo(x0, y + 0.5); g.lineTo(x0 + w, y + 0.5); g.stroke(); }
    if (!state.adaptOn) {
      g.fillStyle = COL.dim; g.textAlign = 'center'; g.font = '12px Instrument Sans, sans-serif';
      g.fillText('Adaptation loop is off — this is plain ORGaNICs.', x0 + w / 2, H / 2);
      this.sub.textContent = 'off'; return;
    }
    if (m && m.adaptDb) {
      const y0 = Yb(0);
      for (let j = 0; j < NB; j++) {
        const x = x0 + j * bw;
        const ys = Yb(m.adaptDb[j]); g.fillStyle = ext; g.globalAlpha = j === selBand ? 1 : 0.8;
        g.fillRect(x + 1, Math.min(ys, y0), bw * 0.55 - 1, Math.abs(ys - y0));
        if (m.gainDb) { const yg = Yb(m.gainDb[j]); g.fillStyle = COL.ink; g.globalAlpha = 0.75; g.fillRect(x + bw * 0.55, Math.min(yg, y0), bw * 0.45 - 1, Math.abs(yg - y0)); }
        if (m.homeoErrDb) { g.globalAlpha = 1; g.fillStyle = COL.a; g.beginPath(); g.arc(x + bw / 2, Yb(m.homeoErrDb[j]), 2.2, 0, Math.PI * 2); g.fill(); }
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = COL.faint; g.textAlign = 'left'; g.fillText('per band, dB (0 = rest / on setpoint)', x0 + 4, top + 10);
    g.fillText('learned ΔW (row = band being suppressed; red = below baseline)', x0 + 4, hm0 - 6);
    const cw = w / NB, cs = hmH / NB, ox = x0;
    g.fillStyle = '#0c0d0f'; g.fillRect(ox, hm0, cw * NB, cs * NB);
    if (m && m.dW) {
      let mx = 1e-6; for (let i = 0; i < m.dW.length; i++) mx = Math.max(mx, Math.abs(m.dW[i]));
      for (let j = 0; j < NB; j++) for (let k = 0; k < NB; k++) {
        const v = m.dW[j * NB + k] / mx; if (Math.abs(v) <= 0.02) continue;
        g.fillStyle = v > 0 ? ext : COL.hold; g.globalAlpha = Math.min(1, Math.abs(v)); g.fillRect(ox + k * cw, hm0 + (NB - 1 - j) * cs, cw + 0.5, cs + 0.5);
      }
      g.globalAlpha = 1;
    }
    g.strokeStyle = COL.ink; g.lineWidth = 1; g.strokeRect(ox + 0.5, hm0 + (NB - 1 - selBand) * cs + 0.5, cw * NB - 1, cs - 1);
    this.freqAxis(x0, w, H - 3);
    if (m && m.adaptDb) {
      const sg = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}`;
      this.sub.textContent = `band ${selBand + 1} · ${fmtHz(bandHz[selBand])} · σ ${sg(m.adaptDb[selBand])} · gain ${sg(m.gainDb ? m.gainDb[selBand] : 0)} · error ${sg(m.homeoErrDb ? m.homeoErrDb[selBand] : 0)} dB`;
    }
  }
}

function makeView(kind, opts) {
  switch (kind) {
    case 'bands': return new BandsView(opts);
    case 'spectro': return new SpectroView(opts);
    case 'transfer': return new TransferView(opts);
    case 'tau': return new TauView(opts);
    case 'pool': return new PoolView(opts);
    case 'eq': return new EqView(opts);
    case 'adapt': return new AdaptView(opts);
    case 'adaptcrf': return new AdaptCrfView(opts);
  }
}

let lastDraw = 0;
function frame(t) {
  if (t - lastDraw > 30 || dirty) {
    lastDraw = t;
    for (const v of [...views]) if (v.alive()) v.draw();
    dirty = false;
  }
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ guided steps */
const renderBtnEl = () => h('button', { class: 'bigbtn', id: 'renderBtn', type: 'button', onclick: renderOffline },
  h('b', {}, 'Render to WAV'), h('span', {}, 'Runs the whole file through the circuit offline and downloads it.'));
function refreshRenderBtn() {
  const b = $('#renderBtn'); if (b) b.disabled = !buffer;
}

const STEPS = [
  {
    t: 'Listen', k: 'pick a source',
    lede: `<p>Organics is a multiband compressor whose gain computer is an ORGaNICs circuit. Each FFT bin is a principal neuron <code>y</code>; each of 32 ERB-spaced bands has a modulator neuron <code>a</code>; the bins’ output gain is set by the modulators, which listen to a weighted pool of band energies.</p>
      <p>The demo mix is synthesised in your browser and has four parts: a quiet pad, then drums and bass, then loud stabs, then a sub-bass drone under soft bells. Toggle <em>A/B</em> while it plays.</p>`,
    analogy: `<b>Think of it as</b> a multiband compressor where the sidechain matrix, the attack/release behaviour and a freeze function are all one recurrent circuit rather than three separate modules.`,
    controls: () => [h('div', { class: 'srcpick' },
      h('button', { class: 'bigbtn', type: 'button', onclick: () => chooseSource('demo') }, h('b', {}, 'Demo mix'), h('span', {}, '17 s, generated on the spot. Loops.')),
      h('button', { class: 'bigbtn', type: 'button', onclick: () => chooseSource('file') }, h('b', {}, 'Your audio file'), h('span', {}, 'WAV, MP3, AIFF… or drop it anywhere on the page.')),
      h('button', { class: 'bigbtn', type: 'button', onclick: () => chooseSource('mic') }, h('b', {}, 'Live input'), h('span', {}, 'Mic or interface. Headphones! Turns off when you leave the page.')),
    )],
    views: ['bands', 'spectro'],
  },
  {
    t: 'Normalization', k: 'σ and depth',
    lede: `<p>At steady state each modulator settles at <code>a = σ² + Σ W b²|z|²</code>, so <code>a⁺ = √a</code> is the root of the semisaturation constant plus the pooled energy. The gain applied to a bin is <code>(σ/a⁺)<sup>d</sup></code>.</p>
      <p>Below σ, <code>a⁺ ≈ σ</code> and the gain is 1. Above it the output grows ever more slowly, with no threshold, knee width or ratio switch. Those all come from one divisive curve. The depth <em>d</em> sets how much of the division reaches the output: d = 1 is the pure normalization equation (∞:1 in the limit), d = 0.75 is 4:1.</p>`,
    analogy: `<b>Compared with a compressor</b>, σ plays the role of threshold, and the knee is as soft as a contrast-response function’s, because it is one.`,
    controls: () => [makeCtl('sigmaDb'), makeCtl('depth'), makeCtl('makeupDb')],
    views: ['transfer', 'bands'],
  },
  {
    t: 'The pool', k: 'weighted sidechain',
    lede: `<p><code>W</code> sets how much each band’s energy feeds every other band’s modulator. This is your multi-channel sidechain with per-send weights, except that the detectors read the circuit’s own principal cells (<code>|y|²a</code>), so the suppression feeds back into what produces it.</p>
      <p>Try the presets during the breakdown. With <em>Own band</em> the drone and the bells are levelled independently. With <em>Broadband</em> every swell of the drone ducks the bells. <em>Others only</em> takes away self-suppression, so a band is pushed down by its neighbours but never by itself: pure spectral sidechaining.</p>`,
    analogy: `<b>Cortex does this</b> with orientation and spatial-frequency pools; here the pool is spread over cochlear (ERB) frequency, and the asymmetry knob mimics the upward spread of masking.`,
    controls: () => [poolChips(), makeCtl('poolWidth'), makeCtl('poolSelf'), makeCtl('poolSkew'), makeCtl('poolGain')],
    views: ['pool', 'bands', 'spectro'],
  },
  {
    t: 'Time', k: 'gain sets speed',
    lede: `<p>There are no attack or release knobs. With <code>W<sub>r</sub> = I</code> the principal cells obey <code>τ<sub>y</sub>ẏ = −a⁺y + bz</code>, so the same a⁺ that divides the gain also divides the time constant. 12 dB of normalization means 4× faster.</p>
      <p>Quiet material is integrated slowly (the “at rest” time). In loud passages the circuit tracks quickly. Releases are two-stage: fast while a⁺ is still high, then slower as it falls back toward σ. The dots on the plot are live bands riding that law.</p>`,
    analogy: `<b>It’s an LA-2A’s T4 cell</b> derived from first principles: program-dependent attack and a two-stage release that the opto cell gets from phosphor physics, and that ORGaNICs gets because gain and integration time are the same variable.`,
    controls: () => [makeCtl('Ty'), makeCtl('taua')],
    views: ['tau', 'spectro'],
  },
  {
    t: 'Attention', k: 'the input gate b',
    lede: `<p><code>b</code> is the input gate. Raising it over a band of frequencies does what attention does in the Reynolds–Heeger normalization model. Attended bins get more drive, which raises their gain while they are quiet. They also contribute <code>b²|z|²</code> to everyone’s pool, so they suppress the unattended bands.</p>
      <p>Set a broad pool, put the field on the bells (~2–4 kHz) and listen to the breakdown: the bells come forward and the drone backs off.</p>`,
    analogy: `<b>In sidechain terms</b>, attention is a pre-detector EQ that also feeds the program path, so the thing you attend to is both louder and the one doing the ducking.`,
    controls: () => [makeCtl('attOn'), makeCtl('attHz'), makeCtl('attWidth'), makeCtl('attDb')],
    views: ['bands', 'pool'],
  },
  {
    t: 'Memory', k: 'gates as working memory',
    lede: `<p><em>Hold</em> closes the input gate (<code>b → 0</code>) and opens the recurrent gate (<code>1 − a⁺ → 1</code>). The principal cells then keep what they had. The recurrent weights are complex: a rotation locked to each bin’s instantaneous frequency. So the memory is a sustained, phase-coherent oscillation, and the sound freezes in place, then fades with the memory time constant.</p>
      <p>This is the same mechanism Heeger uses for working memory. It isn’t a separate freeze effect: it’s just this circuit with both gates switched.</p>`,
    analogy: `<b>Like a spectral freeze pedal</b>, except the frozen thing is the circuit’s own state, normalization included. Hold during a loud stab and the held chord keeps the gain it had then.`,
    controls: () => {
      const big = h('button', { class: 'bigbtn hold-big', type: 'button' }, h('b', {}, 'Hold'), h('span', {}, 'Press and hold (or H). Double-click to latch.'));
      wireHold(big);
      big.classList.toggle('on', holdOn);
      return [big, makeCtl('holdDecay'), makeCtl('readout')];
    },
    views: ['spectro', 'bands', 'eq'],
  },
  {
    t: 'Adaptation', k: 'our extension', ext: true,
    lede: `<p class="extnote"><b>Not part of ORGaNICs.</b> Steps 1–6 are the published circuit, where σ and W are fixed and the only memory of past input is a’s time constant τₐ. So ORGaNICs recalibrates within tens of milliseconds and forgets just as fast. This step adds a slow outer loop that <em>we</em> designed on top of it. It draws on normalization-reweighting accounts of adaptation (Westrick, Heeger &amp; Landy 2016; Aschner et al. 2018) and on homeostatic ones (Benucci, Saleem &amp; Carandini 2013; synaptic scaling), but the rules and parameters are ours.</p>
      <p><em>Homeostasis with a moving setpoint.</em> Each band’s slow mean response (its principal cells’ |y|²) is compared with a setpoint: the population’s geometric-mean response, itself drifting four times more slowly. Because the setpoint is relative to the population it never chases itself, and because it drifts it keeps recalibrating to the incoming statistics. The error drives two effectors. <em>Input-gain scaling</em> (synaptic scaling): over-driven bands turn their input gain down and under-driven bands turn it up; this does most of the equalizing. <em>σ shift:</em> over-driven bands raise σ and under-driven bands lower it (sensitization, down to a limit), which slides the CRF. A leak λ pulls both back to rest, and when the whole input goes silent the error pauses, so the circuit relaxes to baseline instead of drifting.</p>
      <p><em>Pool reweighting:</em> a band pair’s extra mutual suppression follows the running covariance of their activities, so bands that fluctuate together learn to suppress each other (decorrelation), anti-correlated ones end up below baseline, and steady or unrelated ones stay put. Slide the target toward co-activation to make anything active at the same time learn instead.</p>
      <p>Turn it on and play the demo. The CRF panel follows the selected band: the dashed curve is plain ORGaNICs, the lime one is the current curve for a probe on its own (with faded copies from 5–30 s ago), and the strip tracks σ and input gain over time. The state panel shows, per band, both shifts and each band’s distance from the setpoint.</p>`,
    analogy: `<b>Plain ORGaNICs is an LA-2A:</b> it responds to what is coming in and forgets within a release time. With this loop it behaves more like a learning dynamic EQ: it slowly pulls the bands toward a common level, which itself follows the material, and lets go when the material changes or stops.`,
    controls: () => [makeCtl('adaptOn'), makeCtl('homeoB'), makeCtl('homeoK'), makeCtl('tauH'), makeCtl('leak'), makeCtl('sensDb'),
      h('div', { class: 'group-title ext' }, 'Pool reweighting'), makeCtl('adaptW'), makeCtl('covAlpha'), makeCtl('tauW'),
      h('button', { class: 'bigbtn', type: 'button', onclick: resetAdapt }, h('b', {}, 'Reset adaptation'), h('span', {}, 'Return σ, input gains and ΔW to rest, as if the circuit had just woken up.'))],
    views: ['adaptcrf', 'adapt', 'bands'],
  },
  {
    t: 'Render', k: 'mix and export',
    lede: `<p>Balance processed against dry (the dry path goes through the same perfect-reconstruction filterbank, so there is no comb filtering), then render the file through the circuit offline.</p>
      <p>Latency is 1024 samples (about 21 ms at 48 kHz), the length of the analysis window. The rendered file is time-aligned.</p>`,
    analogy: null,
    controls: () => [makeCtl('mix'), makeCtl('makeupDb'), renderBtnEl(), h('div', { class: 'note' }, 'Live input can’t be rendered. Load a file or use the demo.')],
    views: ['transfer', 'eq'],
  },
];

let stepIdx = 0;
const visited = new Set([0]);
function resetAdapt() { if (node) node.port.postMessage({ type: 'resetAdapt' }); status('Adaptation state cleared.'); }
function buildSteps() {
  const nav = $('#steps'); nav.innerHTML = '';
  STEPS.forEach((s, i) => {
    nav.append(h('button', { type: 'button', 'aria-current': i === stepIdx ? 'step' : false, class: `${visited.has(i) && i !== stepIdx ? 'done' : ''} ${s.ext ? 'ext' : ''}`, onclick: () => showStep(i) },
      h('span', { class: 'n' }, `${i + 1}`), h('span', { class: 't' }, s.t, s.ext ? h('span', { class: 'extbadge' }, 'extension') : null), h('span', { class: 'k' }, s.ext ? 'ours, not ORGaNICs' : s.k)));
  });
}
function showStep(i) {
  stepIdx = Math.max(0, Math.min(STEPS.length - 1, i));
  visited.add(stepIdx);
  try { localStorage.setItem(STORE + '.step', String(stepIdx)); } catch (e) { /* ignore */ }
  buildSteps();
  const s = STEPS[stepIdx];
  const card = $('#stepcard'); card.innerHTML = '';
  const ctls = h('div', { class: 'controls' }, ...s.controls());
  const vw = h('div', { class: 'views' }, ...s.views.map((k) => makeView(k).el));
  card.append(...[
    h('div', { class: `kicker ${s.ext ? 'ext' : ''}` }, s.ext ? `Step ${stepIdx + 1} of ${STEPS.length} · our extension — not part of ORGaNICs` : `Step ${stepIdx + 1} of ${STEPS.length} · ${s.k}`),
    h('h2', {}, s.t, s.ext ? h('span', { class: 'extbadge big' }, 'our extension') : null),
    h('div', { class: 'lede', html: s.lede }),
    s.analogy ? h('div', { class: 'analogy', html: s.analogy }) : null,
    h('div', { class: 'stepbody' }, ctls, vw),
    h('div', { class: 'stepnav' },
      h('button', { type: 'button', disabled: stepIdx === 0, onclick: () => showStep(stepIdx - 1) }, '← Back'),
      h('button', { type: 'button', class: 'next', disabled: stepIdx === STEPS.length - 1, onclick: () => showStep(stepIdx + 1) }, `Next: ${STEPS[stepIdx + 1] ? STEPS[stepIdx + 1].t : ''} →`)),
  ].filter(Boolean));
  refreshRenderBtn();
  dirty = true;
}

/* ------------------------------------------------------------------ workshop */
let workshopBuilt = false;
function buildWorkshop() {
  if (workshopBuilt) return; workshopBuilt = true;
  const ws = $('#workshop');
  const grp = (t) => h('div', { class: 'group-title' }, t);
  const controls = h('div', { class: 'ws-controls' },
    grp('Normalization'), makeCtl('sigmaDb'), makeCtl('depth'),
    grp('Pool'), poolChips(), makeCtl('poolWidth'), makeCtl('poolSelf'), makeCtl('poolSkew'), makeCtl('poolGain'),
    grp('Time'), makeCtl('Ty'), makeCtl('taua'),
    grp('Attention'), makeCtl('attOn'), makeCtl('attHz'), makeCtl('attWidth'), makeCtl('attDb'),
    grp('Memory'), makeCtl('holdDecay'), makeCtl('readout'),
    h('div', { class: 'group-title ext' }, 'Adaptation — our extension, not ORGaNICs'), makeCtl('adaptOn'), makeCtl('homeoB'), makeCtl('homeoK'), makeCtl('tauH'), makeCtl('leak'), makeCtl('sensDb'), makeCtl('adaptW'), makeCtl('covAlpha'), makeCtl('tauW'),
    h('button', { class: 'bigbtn', type: 'button', onclick: resetAdapt }, h('b', {}, 'Reset adaptation'), h('span', {}, 'Clears learned σ shifts and ΔW.')),
    grp('Output'), makeCtl('makeupDb'), makeCtl('mix'),
    h('button', { class: 'bigbtn', type: 'button', onclick: () => { state = { ...DEFAULTS }; syncAll(); sendParams(); } }, h('b', {}, 'Reset all'), h('span', {}, 'Double-click any slider to reset just that one.')),
  );
  const v = (k, cls) => { const e = makeView(k).el; if (cls) e.classList.add(cls); return e; };
  const grid = h('div', { class: 'ws-views' }, v('bands', 'wide'), v('spectro', 'wide'), v('transfer'), v('tau'), v('pool'), v('eq'), v('adaptcrf'), v('adapt'));
  ws.append(controls, grid);
}

function setView(which) {
  document.querySelectorAll('.viewtoggle button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === which)));
  $('#guided').hidden = which !== 'guided';
  $('#workshop').hidden = which !== 'workshop';
  if (which === 'workshop') buildWorkshop();
  try { localStorage.setItem(STORE + '.view', which); } catch (e) { /* ignore */ }
  views.forEach((v) => v.resize && v.resize());
  dirty = true;
}

/* ------------------------------------------------------------------ wiring */
function wireHold(btn) {
  let down = false;
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); down = true; if (!holdLatched) setHold(true); });
  const up = () => { if (down && !holdLatched) setHold(false); down = false; };
  btn.addEventListener('pointerup', up); btn.addEventListener('pointerleave', up); btn.addEventListener('pointercancel', up);
  btn.addEventListener('dblclick', () => { holdLatched = !holdLatched; setHold(holdLatched); });
}

function init() {
  readColors();
  document.querySelectorAll('.src').forEach((b) => b.addEventListener('click', () => chooseSource(b.dataset.src)));
  $('#fileInput').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) loadFile(f); e.target.value = ''; });
  $('#playBtn').addEventListener('click', async () => {
    if (playing) { if (srcKind === 'mic') stopMic('Input stopped.'); else { stopSource(); status('Stopped.'); } }
    else await play();
  });
  $('#abBtn').addEventListener('click', () => setBypass(!bypass));
  wireHold($('#holdBtn'));
  document.querySelectorAll('.viewtoggle button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input[type=range]') && (e.key.startsWith('Arrow'))) return;
    if (e.target.closest('input, textarea, select')) return;
    if (e.code === 'Space') { e.preventDefault(); $('#playBtn').disabled || $('#playBtn').click(); }
    else if (e.key === 'b' || e.key === 'B') setBypass(!bypass);
    else if ((e.key === 'h' || e.key === 'H') && !e.repeat && !holdLatched) setHold(true);
    else if (e.key === 'ArrowRight' && !$('#guided').hidden) showStep(stepIdx + 1);
    else if (e.key === 'ArrowLeft' && !$('#guided').hidden) showStep(stepIdx - 1);
  });
  document.addEventListener('keyup', (e) => { if ((e.key === 'h' || e.key === 'H') && !holdLatched) setHold(false); });

  // mic must not stay on in the background
  document.addEventListener('visibilitychange', () => { if (document.hidden && micStream) stopMic('Input switched off while the page was hidden.'); });
  window.addEventListener('pagehide', () => stopMic());

  // drag & drop
  document.body.append(h('div', { class: 'drop-hint' }, 'Drop audio to run it through the circuit'));
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('audio') || /\.(wav|mp3|aif+|flac|ogg|m4a)$/i.test(x.name));
    if (f) loadFile(f);
  });

  let startStep = 0, startView = 'guided';
  try { startStep = +(localStorage.getItem(STORE + '.step') || 0); startView = localStorage.getItem(STORE + '.view') || 'guided'; } catch (e) { /* ignore */ }
  showStep(startStep);
  setView(startView);
  requestAnimationFrame(frame);
}
init();

// exposed for testing
window.__organics = { state: () => state, meters: () => lastMeters, chooseSource, showStep, setView, setHold, renderOffline };
