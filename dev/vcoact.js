const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
  const errs=[]; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:8766/video.html'); await p.waitForTimeout(400);
  await p.evaluate(() => {
    const V = window.__organicsVideo, s = V.state(); s.adaptOn = true; s.tauW = 1.5; s.tauSigma = 1.5;
    V.chooseSource('demo');
    const d = V.demo(); let fr = 0;
    d.render = function () {
      const g = this.g; fr++;
      g.globalAlpha = 1; g.fillStyle = 'rgb(128,128,128)'; g.fillRect(0, 0, 960, 540);
      const vert = Math.floor(fr / 3) % 2 === 0;   // alternate every 3 frames (frame-rate independent)
      this.patch(240, 270, 0, 200, vert ? 0 : Math.PI / 2, 0.6, 0);                       // left: alternating
      this.patch(720, 270, 0, 200, 0, 0.6, 0); this.patch(720, 270, 0, 200, Math.PI / 2, 0.5, 0);   // right: same-period plaid (alpha blend = sum of the two)
      return this.canvas;
    };
  });
  await p.waitForTimeout(15000);
  const r = await p.evaluate(() => {
    const g = window.__organicsVideo.glp(); const out = {}; for (const L of [1,2]) { const lv = g.lv[L]; const c1 = g.readTex(lv.C1[g.sping]); const w = lv.w, h = lv.h;
    const reg = (cx) => { let s = 0, n = 0; for (let y = Math.floor(h*0.35); y < h*0.65; y++) for (let x = Math.floor(w*(cx-0.08)); x < w*(cx+0.08); x++) { s += c1[(y*w+x)*4 + 1]; n++; } return s / n; };
    out[L] = { alternating: reg(0.25).toFixed(3), plaid: reg(0.75).toFixed(3) }; } return out;
  });
  console.log("learned | <-> — co-activation C by octave:", JSON.stringify(r), errs.join(";") || "no errors");
  await b.close();
})();
