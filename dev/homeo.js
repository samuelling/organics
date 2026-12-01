// Tests for the homeostatic adaptation loop (OUR EXTENSION, not part of ORGaNICs).
const { OrganicsCore } = require('../worklet.js'); const fs = 48000;
function run(c, x, onBlock) {
  const n = x.length, o = [new Float32Array(n), new Float32Array(n)];
  for (let t = 0; t < n; t += 128) { c.process([x.subarray(t, t + 128), x.subarray(t, t + 128)], [o[0].subarray(t, t + 128), o[1].subarray(t, t + 128)], 128); if (onBlock) onBlock(t); }
  return o[0];
}
const rms = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return 20 * Math.log10(Math.sqrt(s / (b - a)) * Math.SQRT2 + 1e-12); };
const band = (c, f) => { let b = 0; for (let j = 0; j < c.nBands; j++) if (Math.abs(c.bandHz[j] - f) < Math.abs(c.bandHz[b] - f)) b = j; return b; };
const sd = (a) => { const m = a.reduce((p, v) => p + v, 0) / a.length; return Math.sqrt(a.reduce((p, v) => p + (v - m) ** 2, 0) / a.length); };
let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
function pink(n, amp) { // Voss-ish pink noise
  const x = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) { const w = rnd(); b0 = 0.997 * b0 + 0.029591 * w; b1 = 0.985 * b1 + 0.032534 * w; b2 = 0.95 * b2 + 0.048056 * w; x[i] = amp * (b0 + b1 + b2 + 0.05 * w) * 3; }
  return x;
}

// 1. aftereffect
for (const on of [false, true]) {
  const c = new OrganicsCore(fs, 2, { params: { adaptOn: on, sigmaDb: -30, depth: 0.75, poolWidth: 2, tauH: 3, makeupDb: 0 } });
  const seg = [[1, 0.0178], [10, 0.5], [1, 0.0178], [20, 0], [1, 0.0178]]; let n = 0; seg.forEach((s) => (n += s[0] * fs));
  const x = new Float32Array(n); let t = 0; const mk = [];
  for (const [d, A] of seg) { mk.push(t); for (let i = 0; i < d * fs; i++, t++) x[t] = A * Math.sin(2 * Math.PI * 1000 * t / fs); }
  const y = run(c, x);
  console.log(`1. aftereffect ${on ? 'ON ' : 'OFF'}: probe before ${rms(y, mk[0] + fs * .5, mk[0] + fs * .9).toFixed(1)} | after ${rms(y, mk[2] + fs * .3, mk[2] + fs * .7).toFixed(1)} | 20 s later ${rms(y, mk[4] + fs * .5, mk[4] + fs * .9).toFixed(1)} dB`);
}

// 2. equalization (vs. same run with k_h = 0: responses tracked, sigma never moves)
//  + 3. recovery (signed) + 5. stability
for (const [kh, kb, name] of [[0, 0, 'no homeostasis'], [1, 0, 'σ only'], [0, 1, 'input gain only'], [1, 1, 'both (default)']]) {
  const c = new OrganicsCore(fs, 2, { params: { adaptOn: true, homeoK: kh, homeoB: kb, adaptW: 0, sigmaDb: -40, depth: 0.75, poolWidth: 2, tauH: 4 } });
  seed = 1; const T = 60, n = fs * T, x = pink(n, 0.05);
  for (let i = 0; i < n; i++) x[i] += 0.4 * Math.sin(2 * Math.PI * 1000 * i / fs);
  let bad = false, last = null;
  run(c, x, (t) => { if (t + 128 >= n - 128 && !last) last = c.meters(); if (!isFinite(c.U[0])) bad = true; });
  const live = Array.from(last.homeoErrDb).slice(1, 31);
  const lo = live.indexOf(Math.min(...live)) + 1, hi = live.indexOf(Math.max(...live)) + 1;
  console.log(`2. ${name.padEnd(16)}: spread of band responses around setpoint after 60 s = ${sd(live).toFixed(1)} dB` +
    (kh && kb ? ` | most over-driven band (${Math.round(c.bandHz[hi])} Hz) σ ${last.adaptDb[hi].toFixed(1)} / gain ${last.gainDb[hi].toFixed(1)} dB, most under-driven (${Math.round(c.bandHz[lo])} Hz) σ ${last.adaptDb[lo].toFixed(1)} / gain ${last.gainDb[lo].toFixed(1)} dB` : ''));
  if (!(kh && kb)) continue;
  const rng = () => { const u = Array.from(c.U).map((v) => 10 * v / Math.LN10); return `[${Math.min(...u).toFixed(1)}, ${Math.max(...u).toFixed(1)}] dB`; };
  let msg = `3. recovery, σ-shift range across bands: end of input ${rng()}`;
  for (const secs of [5, 15, 40]) { run(c, new Float32Array(fs * (secs === 5 ? 5 : secs === 15 ? 10 : 25))); msg += ` | +${secs} s silence ${rng()}`; }
  console.log(msg);
  console.log(`5. stability: finite ${!bad}, within clamp ${Array.from(c.U).every((u) => u >= -9 * Math.LN10 / 10 - 1e-9 && u <= 3 * Math.LN10 + 1e-9)}`);
}

// 4. decorrelation
for (const alpha of [1, 0]) {
  const res = [];
  for (const cond of ['comodulated', 'alternating', 'steady together']) {
    const c = new OrganicsCore(fs, 2, { params: { adaptOn: true, homeoK: 0, homeoB: 0, poolWidth: 2, tauW: 3, tauH: 3, covAlpha: alpha } });
    const n = fs * 12, x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const ph = Math.floor(i / (fs * 0.25)) % 2;
      const a1 = cond === 'steady together' ? 1 : ph === 0 ? 1 : 0;
      const a2 = cond === 'steady together' ? 1 : cond === 'comodulated' ? a1 : 1 - a1;
      x[i] = 0.3 * a1 * Math.sin(2 * Math.PI * 500 * i / fs) + 0.3 * a2 * Math.sin(2 * Math.PI * 4000 * i / fs);
    }
    run(c, x); const j = band(c, 500), k = band(c, 4000);
    res.push(`${cond} ${c.dW[j * c.nBands + k].toFixed(3)}`);
  }
  console.log(`4. (homeostasis off, W rule only) ΔW 500↔4k, ${alpha ? 'covariance (α=1)' : 'co-activation (α=0)'}: ${res.join(' | ')}`);
}
