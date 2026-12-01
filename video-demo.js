// Procedural stimulus movie for the video page (960 x 540, mean grey 0.5).
//  left:          centre–surround: fixed vertical centre grating; surround grating rotates
//                 through 180° and pulses in contrast  -> (orientation-tuned) surround suppression
//  right top:     plaid: vertical test grating + horizontal mask ramping 0 -> 60%  -> cross-orientation suppression
//  right middle:  log contrast ramp 1% -> 100%  -> the contrast-response function, as an image
//  right bottom:  high- and low-contrast bars sweeping over 6% noise  -> contrast-dependent integration time
export class DemoScene {
  constructor(w = 960, h = 540) {
    this.w = w; this.h = h;
    this.canvas = document.createElement('canvas');
    this.canvas.width = w; this.canvas.height = h;
    this.g = this.canvas.getContext('2d');
    this.grating = this.makeGrating(640, 18);
    this.gratingFine = this.makeGrating(640, 12);
    this.ramp = this.makeRamp(440, 70, 14);
    this.noise = this.makeNoise(440, 150, 0.06);
    this.t0 = performance.now();
  }
  makeGrating(size, period) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d'), im = g.createImageData(size, size);
    for (let x = 0; x < size; x++) {
      const v = Math.round(255 * (0.5 + 0.5 * Math.sin(2 * Math.PI * x / period)));
      for (let y = 0; y < size; y++) { const i = (y * size + x) * 4; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
    }
    g.putImageData(im, 0, 0); return c;
  }
  makeRamp(w, h, period) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'), im = g.createImageData(w, h);
    for (let x = 0; x < w; x++) {
      const con = Math.pow(10, -2 + 2 * x / (w - 1));
      for (let y = 0; y < h; y++) {
        const v = Math.round(255 * (0.5 + 0.5 * con * Math.sin(2 * Math.PI * y / period)));
        const i = (y * w + x) * 4; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255;
      }
    }
    g.putImageData(im, 0, 0); return c;
  }
  makeNoise(w, h, con) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'), im = g.createImageData(w, h);
    // 2x2-pixel binary-ish noise, lightly smoothed
    const n = new Float32Array(w * h);
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
      const v = Math.random() < 0.5 ? -1 : 1;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) if (y + j < h && x + i < w) n[(y + j) * w + x + i] = v;
    }
    for (let k = 0; k < n.length; k++) {
      const v = Math.round(255 * (0.5 + 0.5 * con * n[k]));
      im.data[k * 4] = im.data[k * 4 + 1] = im.data[k * 4 + 2] = v; im.data[k * 4 + 3] = 255;
    }
    g.putImageData(im, 0, 0); return c;
  }
  patch(cx, cy, rIn, rOut, ang, con, phase, src = this.grating) {
    const g = this.g;
    g.save();
    g.beginPath(); g.arc(cx, cy, rOut, 0, Math.PI * 2);
    if (rIn > 0) g.arc(cx, cy, rIn, 0, Math.PI * 2, true);
    g.clip('evenodd');
    g.translate(cx, cy); g.rotate(ang);
    g.globalAlpha = Math.max(0, Math.min(1, con));
    g.drawImage(src, -src.width / 2 + phase, -src.height / 2);
    g.restore();
  }
  label(t, x, y) {
    const g = this.g; g.fillStyle = 'rgb(150,150,150)'; g.font = '500 15px Instrument Sans, system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(t, x, y);
  }
  render() {
    const t = (performance.now() - this.t0) / 1000;
    const g = this.g, w = this.w, h = this.h;
    g.globalAlpha = 1; g.fillStyle = 'rgb(128,128,128)'; g.fillRect(0, 0, w, h);
    const drift = (t * 18) % 18;
    // centre–surround
    const surAng = (t / 14) * Math.PI;              // 180° every 14 s
    const surCon = 0.55 * (0.5 + 0.5 * Math.sin(t * 2 * Math.PI / 5));
    this.patch(250, 255, 78, 190, surAng, surCon, drift);
    this.patch(250, 255, 0, 72, 0, 0.35, drift);
    this.label(`surround ${Math.round(((surAng * 180 / Math.PI) % 180))}° · ${Math.round(surCon * 100)}%`, 250, 485);
    this.label('centre 35%, vertical', 250, 510);
    // plaid
    const maskCon = 0.6 * ((t % 8) / 8);
    this.patch(720, 120, 0, 86, 0, 0.3, drift, this.gratingFine);
    g.save(); g.globalCompositeOperation = 'source-over';
    // add the mask: draw at half alpha onto a grey-centred copy so contrasts add
    this.addMask(720, 120, 86, maskCon, drift);
    g.restore();
    this.label(`plaid: test 30% | mask ${Math.round(maskCon * 100)}% —`, 720, 228);
    // ramp
    g.globalAlpha = 1; g.drawImage(this.ramp, 500, 250);
    this.label('contrast 1% → 100%', 720, 340);
    // noise + bars
    g.drawImage(this.noise, 500, 360);
    const x1 = 500 + ((t * 120) % 440), x2 = 500 + ((t * 120 + 220) % 440);
    g.fillStyle = 'rgb(242,242,242)'; g.fillRect(x1, 370, 10, 55);
    g.fillStyle = 'rgb(140,140,140)'; g.fillRect(x2, 445, 10, 55);
    this.label('90% bar  /  5% bar over 6% noise', 720, 528);
    return this.canvas;
  }
  addMask(cx, cy, r, con, phase) {
    // additive superposition: draw the horizontal grating with 'lighter'/'difference' is awkward on a grey base,
    // so composite by hand on a small region.
    const g = this.g, x0 = cx - r, y0 = cy - r, s = 2 * r;
    const im = g.getImageData(x0, y0, s, s), d = im.data;
    for (let y = 0; y < s; y++) {
      const m = 0.5 * con * Math.sin(2 * Math.PI * (y + phase) / 12);
      for (let x = 0; x < s; x++) {
        const dx = x - r, dy = y - r; if (dx * dx + dy * dy > r * r) continue;
        const i = (y * s + x) * 4, v = d[i] + 255 * m;
        d[i] = d[i + 1] = d[i + 2] = Math.max(0, Math.min(255, v));
      }
    }
    g.putImageData(im, x0, y0);
  }
}
