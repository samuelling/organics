const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
  const errs = [];
  // equalization on the probes demo: spread of channel responses around the setpoint, effectors off vs on
  for (const [kk, kb, name] of [[0, 0, 'no homeostasis'], [1, 1, 'homeostasis on']]) {
    const p = await b.newPage({ viewport: { width: 1000, height: 800 } }); p.on('pageerror', (e) => errs.push(e.message));
    await p.goto('http://localhost:8766/video.html'); await p.waitForTimeout(400);
    await p.evaluate(([kk, kb]) => { const s = window.__organicsVideo.state(); Object.assign(s, { adaptOn: true, homeoK: kk, homeoB: kb, tauH: 1, adaptW: 0 }); window.__organicsVideo.chooseSource('demo'); }, [kk, kb]);
    await p.waitForTimeout(16000);
    const r = await p.evaluate(() => {
      const g = window.__organicsVideo.glp(), st = g.adaptStats(2); const e = [];
      for (let i = 0; i < st.rb.length; i++) e.push(10 * Math.log10((st.rb[i] + 1e-3) / (st.rstar + 1e-3)));
      const m = e.reduce((a, v) => a + v, 0) / e.length, sd = Math.sqrt(e.reduce((a, v) => a + (v - m) ** 2, 0) / e.length);
      const u = Array.from(st.u).map((x) => 10 * x / Math.LN10);
      const out = g.readTex(g.lv[0].Go); let finite = true; for (let i = 0; i < out.length; i += 4) if (!isFinite(out[i])) { finite = false; break; }
      return { sd: sd.toFixed(1), uMin: Math.min(...u).toFixed(1), uMax: Math.max(...u).toFixed(1), finite };
    });
    console.log(`equalization ${name.padEnd(15)}: response spread around setpoint ${r.sd} dB | σ shift range [${r.uMin}, ${r.uMax}] dB | output finite ${r.finite}`);
    await p.close();
  }
  // covariance vs co-activation: alternating | / — (left) vs static plaid (right)
  for (const alpha of [1, 0]) {
    const p = await b.newPage({ viewport: { width: 1000, height: 800 } }); p.on('pageerror', (e) => errs.push(e.message));
    await p.goto('http://localhost:8766/video.html'); await p.waitForTimeout(400);
    await p.evaluate((alpha) => {
      const V = window.__organicsVideo, s = V.state(); Object.assign(s, { adaptOn: true, homeoK: 0, homeoB: 0, tauW: 1.5, covAlpha: alpha, adaptW: 2 });
      V.chooseSource('demo'); const d = V.demo(); let fr = 0;
      d.render = function () { const g = this.g; fr++; g.globalAlpha = 1; g.fillStyle = 'rgb(128,128,128)'; g.fillRect(0, 0, 960, 540);
        const vert = Math.floor(fr / 3) % 2 === 0;
        this.patch(240, 270, 0, 200, vert ? 0 : Math.PI / 2, 0.6, 0);
        this.patch(720, 270, 0, 200, 0, 0.6, 0); this.patch(720, 270, 0, 200, Math.PI / 2, 0.5, 0); return this.canvas; };
    }, alpha);
    await p.waitForTimeout(15000);
    const r = await p.evaluate((alpha) => {
      const g = window.__organicsVideo.glp(), lv = g.lv[2], w = lv.w, h = lv.h, C1 = g.readTex(lv.C1[g.sping]), Mh = g.readTex(lv.Mh[g.sping]);
      const reg = (cx) => { let s = 0, n = 0; for (let y = Math.floor(h * .35); y < h * .65; y++) for (let x = Math.floor(w * (cx - .08)); x < w * (cx + .08); x++) { const i = (y * w + x) * 4; s += C1[i + 1] - alpha * Mh[i] * Mh[i + 2]; n++; } return (s / n).toFixed(3); };
      return { alternating: reg(0.25), plaid: reg(0.75) };
    }, alpha);
    console.log(`${alpha ? 'covariance   ' : 'co-activation'} target, | ↔ — learning signal: alternating ${r.alternating} | static plaid ${r.plaid}`);
    await p.close();
  }
  console.log('errors:', errs.join(';') || 'none'); await b.close();
})();
