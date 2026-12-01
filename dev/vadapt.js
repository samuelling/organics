const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
  const meas = (p) => p.evaluate(() => {
    const g = window.__organicsVideo.glp(); const lv = g.lv[1]; const o = g.readTex(lv.Bo); const w = lv.w, h = lv.h;
    let L = 0, R = 0, nl = 0, nr = 0;
    for (let y = Math.floor(h*0.2); y < h*0.8; y++) for (let x = 0; x < w; x++) { const v = o[(y*w+x)*4]; if (x < w*0.45) { L += v*v; nl++; } else if (x > w*0.55) { R += v*v; nr++; } }
    return 10*Math.log10(L/nl) - 10*Math.log10(R/nr); });
  const phase = (p) => p.evaluate(() => { const v = window.__organicsVideo; return 0; });
  for (const on of [false, true]) {
    const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
    await p.goto('http://localhost:8766/video.html'); await p.waitForTimeout(400);
    await p.evaluate((on) => { const s = window.__organicsVideo.state(); s.adaptOn = on; s.tauSigma = 0.8; s.adaptSigma = 2; }, on);
    await p.evaluate(() => window.__organicsVideo.chooseSource('demo', 'adapt'));
    const t0 = Date.now(); const at = async (sec) => { const w = sec*1000 - (Date.now()-t0); if (w > 0) await p.waitForTimeout(w); };
    await at(10.6); const same = await meas(p);
    await at(26.6); const orth = await meas(p);
    console.log(on ? 'ADAPT ON ' : 'ADAPT OFF', 'left−right output energy: same-ori test', same.toFixed(1), 'dB | orthogonal test', orth.toFixed(1), 'dB');
    await p.close();
  }
  await b.close();
})();
