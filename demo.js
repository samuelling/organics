// Procedural demo mix — rendered offline so the app works with no files.
// 8 bars at 112 BPM, four sections chosen to exercise the circuit:
//  1-2  quiet pad + soft hats          (below sigma: passes untouched)
//  3-4  drums + bass                   (moderate normalization)
//  5-6  loud stabs over everything     (heavy normalization, cross-band pool)
//  7-8  loud sub drone + soft bells    (pool demo: broad pool lets the bass duck the bells;
//                                        attention on the bells lets them win)
export async function renderDemo(sampleRate = 48000) {
  const bpm = 112, beat = 60 / bpm, bar = beat * 4, bars = 8;
  const dur = bars * bar + 1.5;
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * sampleRate), sampleRate);
  const master = ctx.createGain(); master.gain.value = 0.5;
  const comp = ctx.createDynamicsCompressor(); // only a safety limiter on the demo bus
  comp.threshold.value = -3; comp.ratio.value = 20; comp.attack.value = 0.002; comp.release.value = 0.1;
  master.connect(comp).connect(ctx.destination);

  const noiseBuf = ctx.createBuffer(1, sampleRate, sampleRate);
  { const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const pan = (v) => { const p = ctx.createStereoPanner(); p.pan.value = v; p.connect(master); return p; };
  const mid = pan(0);

  const env = (g, t, a, peak, decay, sustain = 0) => {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setTargetAtTime(sustain, t + a, decay);
  };
  const hz = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

  function kick(t, v = 1) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(160, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    env(g, t, 0.002, 1.1 * v, 0.12);
    o.connect(g).connect(mid); o.start(t); o.stop(t + 0.6);
  }
  function snare(t, v = 1) {
    const n = ctx.createBufferSource(); n.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 0.7;
    const g = ctx.createGain(); env(g, t, 0.001, 0.7 * v, 0.06);
    n.connect(bp).connect(g).connect(mid); n.start(t, Math.random() * 0.5); n.stop(t + 0.35);
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 190;
    const g2 = ctx.createGain(); env(g2, t, 0.001, 0.5 * v, 0.04);
    o.connect(g2).connect(mid); o.start(t); o.stop(t + 0.25);
  }
  function hat(t, v = 1, p = 0.3) {
    const n = ctx.createBufferSource(); n.buffer = noiseBuf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7500;
    const g = ctx.createGain(); env(g, t, 0.001, 0.35 * v, 0.018);
    n.connect(hp).connect(g).connect(pan(p)); n.start(t, Math.random() * 0.5); n.stop(t + 0.15);
  }
  function bass(t, midi, len, v = 1) {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz(midi);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 4;
    lp.frequency.setValueAtTime(900, t); lp.frequency.setTargetAtTime(180, t, 0.08);
    const g = ctx.createGain(); env(g, t, 0.004, 0.55 * v, 0.25, 0.3 * v);
    g.gain.setTargetAtTime(0, t + len, 0.03);
    o.connect(lp).connect(g).connect(mid); o.start(t); o.stop(t + len + 0.3);
  }
  function pad(t, notes, len, v = 1) {
    notes.forEach((m, k) => {
      for (const det of [-7, 0, 6]) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz(m); o.detune.value = det;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.045 * v, t + 0.6);
        g.gain.setValueAtTime(0.045 * v, t + len - 0.3); g.gain.linearRampToValueAtTime(0, t + len + 0.4);
        o.connect(lp).connect(g).connect(pan((k % 2 ? 0.4 : -0.4) + det / 40));
        o.start(t); o.stop(t + len + 0.5);
      }
    });
  }
  function stab(t, notes, v = 1) {
    notes.forEach((m, k) => {
      for (const type of ['sawtooth', 'square']) {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = hz(m); o.detune.value = type === 'square' ? 8 : -8;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
        lp.frequency.setValueAtTime(6000, t); lp.frequency.setTargetAtTime(1500, t, 0.08);
        const g = ctx.createGain(); env(g, t, 0.003, 0.16 * v, 0.09);
        o.connect(lp).connect(g).connect(pan(k % 2 ? 0.25 : -0.25)); o.start(t); o.stop(t + 0.5);
      }
    });
  }
  function bell(t, midi, v = 1) {
    const f = hz(midi);
    [[1, 1], [2.76, 0.4], [5.4, 0.15]].forEach(([r, a]) => {
      const o = ctx.createOscillator(); o.frequency.value = f * r;
      const g = ctx.createGain(); env(g, t, 0.002, 0.11 * a * v, 0.5 / r);
      o.connect(g).connect(pan(0.5 - Math.random())); o.start(t); o.stop(t + 3);
    });
  }
  function drone(t, midi, len, v = 1) {
    const o = ctx.createOscillator(); o.frequency.value = hz(midi);
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = hz(midi + 12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.9 * v, t + 0.25);
    // swell so the duck is audible on the bells
    g.gain.setValueAtTime(0.9 * v, t + len * 0.25); g.gain.linearRampToValueAtTime(0.25 * v, t + len * 0.5);
    g.gain.linearRampToValueAtTime(1.0 * v, t + len * 0.75); g.gain.linearRampToValueAtTime(0, t + len + 0.3);
    const g2 = ctx.createGain(); g2.gain.value = 0.25;
    o.connect(g).connect(mid); o2.connect(g2).connect(g);
    o.start(t); o.stop(t + len + 0.4); o2.start(t); o2.stop(t + len + 0.4);
  }

  const chords = [[57, 60, 64, 67], [53, 57, 60, 64], [48, 52, 55, 60], [55, 59, 62, 67]]; // Am7 Fmaj7 C G
  const roots = [33, 29, 36, 31];
  for (let b = 0; b < bars; b++) {
    const t0 = b * bar, ch = chords[b % 4], rt = roots[b % 4];
    if (b < 6) pad(t0, ch, bar, b < 2 ? 0.8 : 1);
    for (let s = 0; s < 8; s++) {
      const t = t0 + s * beat / 2;
      if (b < 2) hat(t, 0.25 + (s % 2 ? 0 : 0.1), s % 2 ? 0.35 : -0.2);
      else if (b < 6) hat(t, 0.6 + (s % 2 ? 0 : 0.3), s % 2 ? 0.35 : -0.2);
    }
    if (b >= 2 && b < 6) {
      for (let k = 0; k < 4; k++) {
        kick(t0 + k * beat, 1);
        if (k % 2) snare(t0 + k * beat, b >= 4 ? 1.2 : 0.9);
      }
      kick(t0 + 3.5 * beat, 0.6);
      bass(t0, rt, beat * 1.5); bass(t0 + beat * 1.5, rt, beat * 0.5, 0.8);
      bass(t0 + beat * 2, rt + 12, beat * 0.5, 0.7); bass(t0 + beat * 2.5, rt, beat * 1.5);
    }
    if (b >= 4 && b < 6) {
      for (const k of [0.5, 1.5, 2.5, 3, 3.5]) stab(t0 + k * beat, ch.map((m) => m + 12), 1.6);
    }
  }
  // breakdown
  const tb = 6 * bar;
  drone(tb, 33, 2 * bar, 1);
  [81, 84, 88, 86, 84, 91, 88, 93].forEach((m, k) => bell(tb + k * beat, m, 0.9));

  const buf = await ctx.startRendering();
  // normalise to -1 dBFS peak
  let pk = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i])); }
  const g = Math.pow(10, -1 / 20) / (pk || 1);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= g; }
  return buf;
}
