/*
 * Organics — ORGaNICs (Oscillatory Recurrent GAted Neural Integrator Circuits)
 * as a multiband dynamics processor.
 *
 * Circuit (Heeger & Mignani; Rawat, Heeger & Martiniani 2024, Eq. 1):
 *   tau_y dy/dt = -y + b.z + (1 - a+) . W_r y          (principal neurons)
 *   tau_a da/dt = -a + b0^2 sigma^2 + W (|y|^2 . a+^2)  (modulator neurons)
 *   a+ = sqrt(max(a,0))
 * With W_r = I this collapses to   tau_y dy/dt = -a+ y + b z,
 * whose fixed point is the normalization equation
 *   y = b z / sqrt(sigma^2 + W(b^2 |z|^2)).
 *
 * Mapping onto audio:
 *   principal neurons y_i  = STFT bins (complex, per channel)
 *   modulator neurons a_j  = ERB-spaced bands (shared across channels)
 *   input drive z_i        = bin value, demodulated to baseband
 *   W_r                    = a per-bin rotation locked to the bin's
 *                            instantaneous frequency (complex recurrent
 *                            weights -> oscillation / phase-coherent memory)
 *   W                      = normalization pool across bands (the
 *                            "weighted sidechain")
 *   b_i                    = input gate (attention field)
 * Output gain per bin = (b_i/b_g) (sigma / a+_i)^d   (d = normalization depth)
 *
 * ---------------------------------------------------------------------------
 * ADAPTATION — OUR EXTENSION, NOT PART OF ORGaNICs.
 * ORGaNICs has fixed sigma and W; its only memory of input statistics is a's
 * time constant tau_a. We add a slow homeostatic outer loop (off by default):
 *
 *   Homeostatic error per band j:  e_j = p * ln((Rbar_j + eps)/(R* + eps))
 *     p = Rpop/(Rpop + eps) pauses the error when the whole population is silent
 *   Two effectors, both leaking back to baseline (lambda):
 *     contrast gain:  u_j = ln(sigma_j^2/sigma0^2),  tau_h du_j/dt =  k_s e_j - lambda u_j
 *     input gain:     v_j = ln(b_j^2) (synaptic scaling), tau_h dv_j/dt = -k_b e_j - lambda v_j
 *     sigma alone cannot move a response that is set by suppression from loud neighbours,
 *     so the input gain does most of the equalizing; sigma shapes the CRF (c50 shift).
 *     Rbar_j = running mean (tau_h/2) of the band's principal-cell response |y|^2
 *     R*     = setpoint: population geometric mean of Rbar, itself drifting slowly (4 tau_h)
 *              -> relative to the population (so it never chases itself) AND slowly re-learned
 *     lambda = leak back toward sigma0 (sets memory vs recovery)
 *     Over-driven bands raise sigma (desensitize); under-driven bands lower it (sensitize,
 *     down to a limit). sigma_j^2 = sigma0^2 e^{u_j} enters the a equation only; the readout
 *     keeps sigma0, so the shift shows up as an aftereffect.
 *
 *   Pool reweighting, j != k:
 *     DW_jk = max(-W_jk, k_w (<E^_j E^_k> - alpha <E^_j><E^_k>))
 *     E^_j(t) = E_j(t)/(M + 10 sigma0^2), E_j = band's own |y|^2 a, M = running peak energy.
 *     Averages are tau_w running means (they also provide the decay back to baseline).
 *     alpha = 1: covariance target (decorrelation; only co-FLUCTUATING bands learn, and
 *                anti-correlated ones end up suppressing each other less than baseline)
 *     alpha = 0: co-activation target (anything active at the same time learns)
 * Inspired by normalization-reweighting accounts of adaptation (Westrick, Heeger & Landy 2016;
 * Aschner et al. 2018), but the rules and parameters here are ours.
 * ---------------------------------------------------------------------------
 */

const TWO_PI = Math.PI * 2;

function erbNum(f) { return 21.4 * Math.log10(1 + 0.00437 * f); }
function erbInv(e) { return (Math.pow(10, e / 21.4) - 1) / 0.00437; }

class FFT {
  constructor(n) {
    this.n = n;
    const levels = Math.log2(n) | 0;
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0, x = i;
      for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos(TWO_PI * i / n);
      this.sin[i] = Math.sin(TWO_PI * i / n);
    }
  }
  // in place; inverse uses +i twiddles, no 1/n scaling
  run(re, im, inverse) {
    const n = this.n, rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step], wi = sgn * this.sin[k * step];
          const a = start + k, b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}

class OrganicsCore {
  constructor(sampleRate, nCh = 2, opts = {}) {
    this.fs = sampleRate;
    this.nCh = nCh;
    this.N = opts.N || 1024;
    this.H = this.N / 4;
    this.fifoLat = this.N - this.H;
    this.latency = this.N; // measured end-to-end delay (samples)
    this.nBins = this.N / 2 + 1;
    this.nBands = opts.nBands || 32;
    this.substeps = 4;
    this.fft = new FFT(this.N);

    const N = this.N;
    this.win = new Float64Array(N);
    for (let n = 0; n < N; n++) this.win[n] = Math.sqrt(0.5 - 0.5 * Math.cos(TWO_PI * n / N));

    // energy calibration: a full-scale sine -> sum |X|^2 over bins = 1
    {
      const re = new Float64Array(N), im = new Float64Array(N);
      const f0 = 997;
      for (let n = 0; n < N; n++) re[n] = Math.sin(TWO_PI * f0 * n / this.fs) * this.win[n];
      this.fft.run(re, im, false);
      let s = 0;
      for (let i = 1; i < this.nBins - 1; i++) s += re[i] * re[i] + im[i] * im[i];
      this.xNorm = 1 / Math.sqrt(s);
    }

    // streaming buffers
    this.inFifo = []; this.outFifo = []; this.accum = [];
    for (let c = 0; c < nCh; c++) {
      this.inFifo.push(new Float64Array(N));
      this.outFifo.push(new Float64Array(N));
      this.accum.push(new Float64Array(2 * N));
    }
    this.rover = this.fifoLat;
    this.re = new Float64Array(N); this.im = new Float64Array(N);
    this.frame = 0;

    // bins & bands
    const nB = this.nBands, nb = this.nBins;
    const eMax = erbNum(Math.min(20000, this.fs / 2 * 0.98));
    this.dE = eMax / (nB - 1);
    this.bandHz = new Float64Array(nB);
    this.bandErb = new Float64Array(nB);
    for (let j = 0; j < nB; j++) { this.bandErb[j] = j * this.dE; this.bandHz[j] = erbInv(j * this.dE); }
    this.binHz = new Float64Array(nb);
    this.binErb = new Float64Array(nb);
    this.binLo = new Int32Array(nb);
    this.binT = new Float64Array(nb); // weight on binLo+1
    for (let i = 0; i < nb; i++) {
      const f = i * this.fs / N;
      this.binHz[i] = f;
      this.binErb[i] = erbNum(f);
      let p = this.binErb[i] / this.dE;
      if (p >= nB - 1) p = nB - 1 - 1e-9;
      const lo = Math.floor(p);
      this.binLo[i] = lo; this.binT[i] = p - lo;
    }

    // circuit state
    this.yRe = []; this.yIm = []; this.dRe = []; this.dIm = []; this.pRe = []; this.pIm = [];
    for (let c = 0; c < nCh; c++) {
      this.yRe.push(new Float64Array(nb)); this.yIm.push(new Float64Array(nb));
      this.dRe.push(new Float64Array(nb)); this.dIm.push(new Float64Array(nb)); // smoothed phase advance
      this.pRe.push(new Float64Array(nb)); this.pIm.push(new Float64Array(nb)); // previous baseband input
    }
    this.rotC = []; this.rotS = [];
    for (let c = 0; c < nCh; c++) { this.rotC.push(new Float64Array(nb).fill(1)); this.rotS.push(new Float64Array(nb)); }
    this.a = new Float64Array(nB);
    this.aPlusBand = new Float64Array(nB);
    this.eBand = new Float64Array(nB);
    this.W = new Float64Array(nB * nB);
    // [our extension] adaptation state
    this.U = new Float64Array(nB);          // ln(sigma_j^2/sigma0^2)
    this.V = new Float64Array(nB);          // ln(b_j^2), homeostatic input gain
    this.bAd = new Float64Array(this.nBins).fill(1); // per-bin input-gain multiplier
    this.Rbar = new Float64Array(nB);       // running mean principal-cell response
    this.Rstar = -1;                        // homeostatic setpoint (population, slow)
    this.Eh = new Float64Array(nB);         // per-frame scaled band activity
    this.mE = new Float64Array(nB);         // running mean of Eh
    this.Pjk = new Float64Array(nB * nB);   // running mean of Eh_j Eh_k
    this.M = 0;                             // running peak band energy
    this.dW = new Float64Array(nB * nB);    // adaptive reweighting of W
    this.poolE = new Float64Array(nB);      // last pooled energy (drive - sigma^2)
    this.sig2 = new Float64Array(nB);       // effective sigma^2 per band
    this.bBin = new Float64Array(nb);
    this.aPlusBin = new Float64Array(nb);
    this.gainBin = new Float64Array(nb);
    this.zRe = []; this.zIm = []; this.xRe = []; this.xIm = [];
    for (let c = 0; c < nCh; c++) {
      this.zRe.push(new Float64Array(nb)); this.zIm.push(new Float64Array(nb));
      this.xRe.push(new Float64Array(nb)); this.xIm.push(new Float64Array(nb));
    }

    // smoothed controls
    this.h = 0;          // hold amount 0..1
    this.bp = 0;         // bypass amount
    this.mixS = 1;

    // meters
    this.mInBand = new Float64Array(nB);
    this.mOutBand = new Float64Array(nB);
    this.mInTot = 0; this.mOutTot = 0;
    this.meterFrames = 0;

    this.params = Object.assign({
      sigmaDb: -30,       // semisaturation (dBFS sine-equivalent)
      depth: 0.75,        // d: 1 = full normalization (inf:1), 0.75 = 4:1
      Ty: 30,             // ms, principal-neuron integration time at rest (a+ = sigma)
      taua: 60,           // ms, modulator time constant
      poolWidth: 2,       // ERB (Cams) — gaussian sd of cross-band pool
      poolSelf: 1,        // self weight
      poolSkew: 0,        // -1..1, >0: low bands suppress high bands more (upward spread)
      poolGain: 1,        // overall weight of cross-band terms
      attOn: false,
      attHz: 2000, attWidth: 3, attDb: 12,
      readout: 0,         // 0 = instantaneous readout b z / a+, 1 = read y itself
      holdDecay: 8,       // s, memory time constant while holding
      // [our extension — not ORGaNICs] slow adaptation loop
      adaptOn: false,
      homeoK: 1,          // k_s  (sigma / contrast-gain effector)
      homeoB: 1,          // k_b  (input-gain / synaptic-scaling effector)
      tauH: 6,            // s
      leak: 1,            // lambda
      sensDb: 9,          // max sensitization (dB of sigma^2 below sigma0^2)
      adaptW: 2,          // k_w
      tauW: 10,           // s
      covAlpha: 1,        // 1 = covariance target, 0 = co-activation target
      makeupDb: 0,
      mix: 1,
      bypass: false,
      hold: false,
    }, opts.params || {});
    this.reset();
    this.setParams({});
  }

  resetAdapt() { this.U.fill(0); this.V.fill(0); this.bAd.fill(1); this.Rbar.fill(0); this.Rstar = -1; this.mE.fill(0); this.Pjk.fill(0); this.dW.fill(0); this.M = 0; }

  reset() {
    const s = Math.pow(10, this.params.sigmaDb / 20);
    this.a.fill(s * s);
    this.resetAdapt();
    for (let c = 0; c < this.nCh; c++) {
      this.yRe[c].fill(0); this.yIm[c].fill(0);
      this.dRe[c].fill(1); this.dIm[c].fill(0);
      this.pRe[c].fill(0); this.pIm[c].fill(0);
    }
  }

  setParams(p) {
    Object.assign(this.params, p);
    const P = this.params, nB = this.nBands;
    this.sigma = Math.pow(10, P.sigmaDb / 20);
    // pool weights
    for (let j = 0; j < nB; j++) {
      for (let k = 0; k < nB; k++) {
        let w;
        // a band's "own" channel spans its immediate neighbours (bins are shared by
        // triangular interpolation), so the self term covers j-1..j+1
        if (Math.abs(j - k) <= 1) w = P.poolSelf;
        else if (P.poolWidth <= 0.001) w = 0;
        else {
          const d = this.bandErb[k] - this.bandErb[j]; // k above j => d>0
          // k below j (d<0) is "upward spread": lower band suppressing a higher one
          const s = P.poolWidth * (d < 0 ? (1 + P.poolSkew) : (1 - P.poolSkew));
          w = s <= 0.01 ? 0 : P.poolGain * Math.exp(-0.5 * (d * d) / (s * s));
          if (Math.abs(j - k) === 1) w = Math.max(w, P.poolSelf);
        }
        this.W[j * nB + k] = w;
      }
    }
    // attention field (input gate b)
    const eAtt = erbNum(P.attHz);
    const gAtt = Math.pow(10, P.attDb / 20) - 1;
    for (let i = 0; i < this.nBins; i++) {
      if (!P.attOn) { this.bBin[i] = 1; continue; }
      const d = (this.binErb[i] - eAtt) / Math.max(P.attWidth, 0.1);
      this.bBin[i] = 1 + gAtt * Math.exp(-0.5 * d * d);
    }
  }

  // process one block; inputs/outputs arrays of Float32Array (per channel)
  process(inputs, outputs, n) {
    const nCh = this.nCh, lat = this.fifoLat, N = this.N;
    for (let t = 0; t < n; t++) {
      for (let c = 0; c < nCh; c++) {
        const inp = inputs[c] || inputs[0];
        this.inFifo[c][this.rover] = inp ? inp[t] : 0;
        outputs[c][t] = this.outFifo[c][this.rover - lat];
      }
      this.rover++;
      if (this.rover >= N) {
        this.rover = lat;
        this.doFrame();
      }
    }
  }

  doFrame() {
    const P = this.params, N = this.N, H = this.H, nb = this.nBins, nB = this.nBands, nCh = this.nCh;
    const re = this.re, im = this.im, win = this.win, xn = this.xNorm;
    const m = this.frame++;

    // smoothed controls (per frame)
    const kS = 0.25;
    this.h += ((P.hold ? 1 : 0) - this.h) * kS;
    this.bp += ((P.bypass ? 1 : 0) - this.bp) * kS;
    this.mixS += (P.mix - this.mixS) * kS;
    if (this.h < 1e-4) this.h = 0; if (this.h > 1 - 1e-4) this.h = 1;

    // ---- analysis
    let inE = 0;
    for (let c = 0; c < nCh; c++) {
      const fifo = this.inFifo[c];
      for (let k = 0; k < N; k++) { re[k] = fifo[k] * win[k]; im[k] = 0; }
      this.fft.run(re, im, false);
      const xR = this.xRe[c], xI = this.xIm[c], zR = this.zRe[c], zI = this.zIm[c];
      const pR = this.pRe[c], pI = this.pIm[c], dR = this.dRe[c], dI = this.dIm[c];
      for (let i = 0; i < nb; i++) {
        const xr = re[i] * xn, xi = im[i] * xn;
        xR[i] = xr; xI[i] = xi;
        // demodulate by bin centre: e^{-i pi i m / 2}
        const q = (i * m) & 3;
        let zr, zi;
        if (q === 0) { zr = xr; zi = xi; }
        else if (q === 1) { zr = xi; zi = -xr; }
        else if (q === 2) { zr = -xr; zi = -xi; }
        else { zr = -xi; zi = xr; }
        zR[i] = zr; zI[i] = zi;
        // instantaneous phase advance (for the oscillatory recurrent weight)
        if (this.h < 0.5) {
          const ar = zr * pR[i] + zi * pI[i];
          const ai = zi * pR[i] - zr * pI[i];
          const mag = Math.hypot(ar, ai);
          if (mag > 1e-12) {
            dR[i] += (ar / mag - dR[i]) * 0.5;
            dI[i] += (ai / mag - dI[i]) * 0.5;
          }
        }
        pR[i] = zr; pI[i] = zi;
        inE += xr * xr + xi * xi;
      }
    }

    // ---- circuit integration (substeps)
    const S = this.substeps;
    const dt = (H / this.fs) / S;
    const sigma = this.sigma;
    const tauY = Math.max(1e-6, (P.Ty / 1000) * sigma);   // so that tau_eff = Ty when a+ = sigma
    const tauA = Math.max(0.0005, P.taua / 1000);
    const h = this.h;
    const lamHold = tauY / Math.max(0.05, P.holdDecay); // leak giving tau = holdDecay
    const eA = 1 - Math.exp(-dt / tauA);
    const a = this.a, aPB = this.aPlusBand, eB = this.eBand, W = this.W;
    const lo = this.binLo, T = this.binT, aPi = this.aPlusBin;
    // input gate: attention field x [our extension] homeostatic input gain
    let b = this.bBin;
    if (P.adaptOn) { const bb = this.bEff || (this.bEff = new Float64Array(nb)); for (let i = 0; i < nb; i++) bb[i] = this.bBin[i] * this.bAd[i]; b = bb; }
    const s2 = sigma * sigma;

    // oscillatory recurrent weight W_r: per-bin rotation, 1/S of the per-frame phase advance
    for (let c = 0; c < nCh; c++) {
      const dR = this.dRe[c], dI = this.dIm[c], rC = this.rotC[c], rS = this.rotS[c];
      for (let i = 0; i < nb; i++) {
        const ang = Math.atan2(dI[i], dR[i]) / S;
        rC[i] = Math.cos(ang); rS[i] = Math.sin(ang);
      }
    }
    for (let s = 0; s < S; s++) {
      // band a+ and band energy of y
      for (let j = 0; j < nB; j++) { aPB[j] = Math.sqrt(a[j] > 0 ? a[j] : 0); eB[j] = 0; }
      for (let i = 0; i < nb; i++) {
        const l = lo[i], t = T[i];
        aPi[i] = aPB[l] * (1 - t) + aPB[l + 1] * t;
        let e = 0;
        for (let c = 0; c < nCh; c++) { const yr = this.yRe[c][i], yi = this.yIm[c][i]; e += yr * yr + yi * yi; }
        e /= nCh;
        eB[l] += e * (1 - t); eB[l + 1] += e * t;
      }
      // principal neurons: tau_y dy/dt = -leak y + b z (+ rotation by W_r)
      for (let i = 0; i < nb; i++) {
        const ap = aPi[i] > 1e-9 ? aPi[i] : 1e-9;
        const leak = (1 - h) * ap + h * lamHold;
        const E = Math.exp(-leak * dt / tauY);
        const gIn = (1 - h) * b[i] / leak * (1 - E);
        for (let c = 0; c < nCh; c++) {
          let yr = this.yRe[c][i], yi = this.yIm[c][i];
          const cr = this.rotC[c][i], ci = this.rotS[c][i];
          const t2 = yr * cr - yi * ci; yi = yr * ci + yi * cr; yr = t2;
          yr = yr * E + gIn * this.zRe[c][i];
          yi = yi * E + gIn * this.zIm[c][i];
          this.yRe[c][i] = yr; this.yIm[c][i] = yi;
        }
      }
      // modulator neurons: tau_a da/dt = -a + sigma^2 + W (|y|^2 a)
      if (h < 1) {
        const k = eA * (1 - h);
        const adapt = P.adaptOn, dW = this.dW, sig2 = this.sig2;
        for (let j = 0; j < nB; j++) {
          // sigma^2 is sigma0^2 unless our adaptation extension is on
          sig2[j] = adapt ? s2 * Math.exp(this.U[j]) : s2;
          let pool = 0;
          const row = j * nB;
          for (let q = 0; q < nB; q++) {
            const w = adapt ? W[row + q] + dW[row + q] : W[row + q];
            if (w) pool += w * eB[q] * (a[q] > 0 ? a[q] : 0);
          }
          this.poolE[j] = pool;
          a[j] += (sig2[j] + pool - a[j]) * k;
          if (!(a[j] < 1e6)) a[j] = 1e6;
        }
      }
    }
    // final a+ per bin
    for (let j = 0; j < nB; j++) aPB[j] = Math.sqrt(a[j] > 0 ? a[j] : 0);

    // ---- [our extension — not ORGaNICs] slow adaptation of sigma and W
    {
      const dtF = H / this.fs, dW = this.dW;
      if (!P.adaptOn) { if (this.Rstar >= 0 || dW[1]) this.resetAdapt(); }
      else if (h < 1) {
        const g = 1 - h, U = this.U, Rbar = this.Rbar, eps = 1e-3;
        // --- homeostatic sigma
        const tauH = Math.max(0.5, P.tauH);
        const kR = (1 - Math.exp(-dtF / Math.max(0.25, tauH / 2))) * g;
        let lg = 0, ar = 0;
        for (let j = 0; j < nB; j++) { Rbar[j] += (eB[j] - Rbar[j]) * kR; lg += Math.log(Rbar[j] + eps); ar += Rbar[j]; }
        const pop = (ar / nB) / (ar / nB + eps);   // ~0 when everything is silent
        const geo = Math.exp(lg / nB) - eps;
        if (this.Rstar < 0) this.Rstar = Math.max(geo, 0);
        else this.Rstar += (geo - this.Rstar) * (1 - Math.exp(-dtF / (4 * tauH))) * g;
        const uMin = -P.sensDb * Math.LN10 / 10, uMax = 30 * Math.LN10 / 10;
        const vLim = 12 * Math.LN10 / 10, V = this.V;
        const kU = dtF / tauH * g;
        for (let j = 0; j < nB; j++) {
          const e = pop * Math.log((Rbar[j] + eps) / (this.Rstar + eps));
          U[j] += kU * (P.homeoK * e - P.leak * U[j]);
          U[j] = Math.min(uMax, Math.max(uMin, U[j]));
          V[j] += kU * (-P.homeoB * e - P.leak * V[j]);
          V[j] = Math.min(vLim, Math.max(-vLim, V[j]));
        }
        for (let i = 0; i < nb; i++) { const l = lo[i], t = T[i]; this.bAd[i] = Math.exp(0.5 * (V[l] * (1 - t) + V[l + 1] * t)); }
        // --- pool reweighting: covariance (alpha=1) or co-activation (alpha=0) target
        const kW = (1 - Math.exp(-dtF / Math.max(0.5, P.tauW))) * g;
        const Eh = this.Eh, mE = this.mE, Pjk = this.Pjk; let eMax = 0;
        for (let j = 0; j < nB; j++) { Eh[j] = eB[j] * (a[j] > 0 ? a[j] : 0); if (Eh[j] > eMax) eMax = Eh[j]; }
        this.M += (eMax - this.M) * kW;
        const scale = 1 / (this.M + 10 * s2);   // floor keeps silence from looking "co-active"
        for (let j = 0; j < nB; j++) { Eh[j] = Math.min(4, Eh[j] * scale); mE[j] += (Eh[j] - mE[j]) * kW; }
        for (let j = 0; j < nB; j++) {
          const ej = Eh[j];
          for (let q = 0; q < nB; q++) {
            if (q === j) continue;
            const idx = j * nB + q;
            Pjk[idx] += (ej * Eh[q] - Pjk[idx]) * kW;             // average of the product
            const target = Pjk[idx] - P.covAlpha * mE[j] * mE[q];
            dW[idx] = Math.max(-W[idx], P.adaptW * target);
          }
        }
      }
    }

    // ---- readout & synthesis
    const d = P.depth;
    const makeup = Math.pow(10, P.makeupDb / 20);
    const rd = Math.max(P.readout, h);
    const bp = this.bp, mix = this.mixS;
    const synth = 1 / (N * 2); // ifft 1/N, hann-sum at 75% overlap = 2
    const sigD = Math.pow(sigma, d);
    let outE = 0;
    const mIn = this.mInBand, mOut = this.mOutBand;
    for (let c = 0; c < nCh; c++) {
      const xR = this.xRe[c], xI = this.xIm[c], yR = this.yRe[c], yI = this.yIm[c];
      re.fill(0); im.fill(0);
      for (let i = 0; i < nb; i++) {
        const l = lo[i], t = T[i];
        const ap = Math.max(aPB[l] * (1 - t) + aPB[l + 1] * t, 1e-9);
        // instantaneous readout: x * b (sigma/a+)^d
        const g = b[i] * sigD / Math.pow(ap, d);
        let or = xR[i] * g, oi = xI[i] * g;
        if (rd > 0) {
          // circuit readout: y * a+^(1-d) * sigma^d, re-modulated to bin centre
          const gy = Math.pow(ap, 1 - d) * sigD;
          let yr = yR[i] * gy, yi = yI[i] * gy;
          const q = (i * m) & 3;
          let rr, ri;
          if (q === 0) { rr = yr; ri = yi; }
          else if (q === 1) { rr = -yi; ri = yr; }
          else if (q === 2) { rr = -yr; ri = -yi; }
          else { rr = yi; ri = -yr; }
          or = or * (1 - rd) + rr * rd;
          oi = oi * (1 - rd) + ri * rd;
        }
        or *= makeup; oi *= makeup;
        // wet/dry, bypass
        const wet = mix * (1 - bp);
        or = or * wet + xR[i] * (1 - wet);
        oi = oi * wet + xI[i] * (1 - wet);
        if (i === 0 || i === nb - 1) oi = 0;
        // meters
        const ei = xR[i] * xR[i] + xI[i] * xI[i];
        const eo = or * or + oi * oi;
        mIn[l] += ei * (1 - t); mIn[l + 1] += ei * t;
        mOut[l] += eo * (1 - t); mOut[l + 1] += eo * t;
        outE += eo;
        re[i] = or / xn; im[i] = oi / xn;
      }
      for (let i = 1; i < nb - 1; i++) { re[N - i] = re[i]; im[N - i] = -im[i]; }
      this.fft.run(re, im, true);
      const acc = this.accum[c];
      for (let k = 0; k < N; k++) acc[k] += re[k] * win[k] * synth;
      const of = this.outFifo[c];
      for (let k = 0; k < H; k++) of[k] = acc[k];
      acc.copyWithin(0, H, H + N);
      acc.fill(0, N, 2 * N);
      this.inFifo[c].copyWithin(0, H, N);
    }
    this.mInTot += inE / nCh; this.mOutTot += outE / nCh;
    this.meterFrames++;
  }

  // snapshot for UI (averages since last call)
  meters() {
    const nB = this.nBands, f = Math.max(1, this.meterFrames) * this.nCh;
    const P = this.params, sigma = this.sigma, d = P.depth;
    const tauY = Math.max(1e-6, (P.Ty / 1000) * sigma);
    const out = {
      inDb: new Float32Array(nB), outDb: new Float32Array(nB), grDb: new Float32Array(nB),
      tauMs: new Float32Array(nB), aPlus: new Float32Array(nB),
      adaptDb: new Float32Array(nB), dW: this.params.adaptOn ? Float32Array.from(this.dW) : null,
      homeoErrDb: new Float32Array(nB), gainDb: new Float32Array(nB),
      inTot: 10 * Math.log10(this.mInTot / Math.max(1, this.meterFrames) + 1e-12),
      outTot: 10 * Math.log10(this.mOutTot / Math.max(1, this.meterFrames) + 1e-12),
      hold: this.h,
    };
    for (let j = 0; j < nB; j++) {
      const ap = Math.sqrt(Math.max(this.a[j], 1e-18));
      out.inDb[j] = 10 * Math.log10(this.mInBand[j] / f + 1e-12);
      out.outDb[j] = 10 * Math.log10(this.mOutBand[j] / f + 1e-12);
      out.grDb[j] = 20 * d * Math.log10(sigma / ap);
      out.tauMs[j] = 1000 * tauY / ap;
      out.aPlus[j] = ap;
      out.adaptDb[j] = this.params.adaptOn ? 10 * this.U[j] / Math.LN10 : 0;
      out.gainDb[j] = this.params.adaptOn ? 10 * this.V[j] / Math.LN10 : 0;
      out.homeoErrDb[j] = this.params.adaptOn && this.Rstar >= 0 ? 10 * Math.log10((this.Rbar[j] + 1e-3) / (this.Rstar + 1e-3)) : 0;
      this.mInBand[j] = 0; this.mOutBand[j] = 0;
    }
    this.mInTot = 0; this.mOutTot = 0; this.meterFrames = 0;
    return out;
  }
}

if (typeof registerProcessor !== 'undefined') {
  class OrganicsProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      const po = (options && options.processorOptions) || {};
      this.core = new OrganicsCore(sampleRate, 2, { params: po.params });
      this.meterEvery = Math.round(sampleRate / 30);
      this.sinceMeter = 0;
      this.port.onmessage = (e) => {
        const msg = e.data;
        if (msg.type === 'params') this.core.setParams(msg.params);
        else if (msg.type === 'reset') this.core.reset();
        else if (msg.type === 'resetAdapt') this.core.resetAdapt();
      };
      this.port.postMessage({
        type: 'info', latency: this.core.latency, bandHz: Array.from(this.core.bandHz),
        bandErb: Array.from(this.core.bandErb), fs: sampleRate,
      });
    }
    process(inputs, outputs) {
      const out = outputs[0];
      const inp = inputs[0] && inputs[0].length ? inputs[0] : [];
      const n = out[0].length;
      const outs = [out[0], out[1] || new Float32Array(n)];
      const ins = [inp[0] || null, inp[1] || inp[0] || null];
      this.core.process(ins, outs, n);
      this.sinceMeter += n;
      if (this.sinceMeter >= this.meterEvery) {
        this.sinceMeter = 0;
        this.port.postMessage({ type: 'meters', m: this.core.meters() });
      }
      return true;
    }
  }
  registerProcessor('organics', OrganicsProcessor);
}

if (typeof module !== 'undefined') module.exports = { OrganicsCore, erbNum, erbInv };
