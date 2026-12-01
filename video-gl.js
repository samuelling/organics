/*
 * ORGaNICs on video (WebGL2).
 *
 * Principal neurons y: Laplacian-pyramid band value at each pixel, split into 4
 *   orientation channels (soft assignment by directional 2nd-derivative energy,
 *   so the 4 channels sum exactly to the band).
 * Modulator neurons a: one per pixel per orientation per level.
 *   tau_y dy/dt = -a+ y + b z            (W_r = I)
 *   tau_a da/dt = -a + sigma^2 + pool(|y|^2 a)
 *   pool = self (complex-cell pooled)  + cross-orientation + surround (orientation-tuned
 *          or untuned) + neighbouring scales
 * Output band = sum over orientations of z * b * (sigma/a+)^d   (or the circuit's own y)
 * then the pyramid is collapsed: exact reconstruction when the gain is 1.
 *
 * Channel order (stimulus orientation, y-up image coords): R = | (90°), G = \ (135°), B = — (0°), A = / (45°)
 *
 * ---------------------------------------------------------------------------
 * ADAPTATION — OUR EXTENSION, NOT PART OF ORGaNICs (off by default).
 * ORGaNICs has fixed sigma and W. We add a slow homeostatic loop per pixel/octave/orientation:
 *   Rbar  = running mean (tau_h/2) of the channel's response |y|^2 (pooled E_self / a)
 *   R*    = setpoint: geometric mean of Rbar over the whole octave (population), read back
 *           from the GPU and drifting 4x slower than tau_h; p pauses the error in silence
 *   e     = p ln((Rbar + eps)/(R* + eps))
 *   u = ln(sigma^2/sigma0^2):   tau_h du/dt =  k_s e - lambda u     (contrast gain; modulator only)
 *   v = ln(b^2):                tau_h dv/dt = -k_b e - lambda v     (input gain / synaptic scaling)
 *   cross-orientation pair weight += max(-w_x/3, k_w (<E^E^'> - alpha <E^><E^'>)),
 *   E^ = E_self / (M + sigma0^2), M = running peak channel energy; tau_w running means.
 *   alpha = 1: covariance (decorrelation), alpha = 0: co-activation.
 * Draws on normalization-reweighting (Westrick, Heeger & Landy 2016; Aschner et al. 2018) and
 * homeostatic accounts (Benucci, Saleem & Carandini 2013; synaptic scaling); rules and
 * parameters are ours.
 * ---------------------------------------------------------------------------
 */

const VS = `#version 300 es
void main(){ vec2 p = vec2(float((gl_VertexID<<1)&2), float(gl_VertexID&2)); gl_Position = vec4(p*2.0-1.0, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
out vec4 o;
vec4 tf(sampler2D t, ivec2 p){ ivec2 s = textureSize(t,0); return texelFetch(t, clamp(p, ivec2(0), s-ivec2(1)), 0); }
vec4 bil(sampler2D t, vec2 p){ vec2 q = p - 0.5; ivec2 i = ivec2(floor(q)); vec2 f = q - floor(q);
  return mix(mix(tf(t,i), tf(t,i+ivec2(1,0)), f.x), mix(tf(t,i+ivec2(0,1)), tf(t,i+ivec2(1,1)), f.x), f.y); }
uniform vec2 uAttC; uniform float uAttW, uAttG, uAspect; uniform vec4 uFeat;
vec4 gateB(vec2 uv){
  vec2 d = (uv - uAttC) * vec2(uAspect, 1.0);
  float s = 1.0 + uAttG * exp(-0.5 * dot(d,d) / (uAttW*uAttW));
  return s * uFeat;
}
`;

const FS = {
  luma: `uniform sampler2D uVid; uniform vec2 uSize; uniform float uMirror;
    void main(){ vec2 uv = gl_FragCoord.xy / uSize; if (uMirror > 0.5) uv.x = 1.0 - uv.x;
      vec3 c = texture(uVid, uv).rgb; o = vec4(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0, 0.0, 1.0); }`,
  down: `uniform sampler2D uSrc;
    void main(){ ivec2 c = ivec2(gl_FragCoord.xy) * 2; float w[5] = float[5](1.0,4.0,6.0,4.0,1.0); float s = 0.0;
      for (int j=-2;j<=2;j++) for (int i=-2;i<=2;i++) s += w[i+2]*w[j+2]*tf(uSrc, c+ivec2(i,j)).r;
      o = vec4(s/256.0, 0.0, 0.0, 1.0); }`,
  band: `uniform sampler2D uG, uGn;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(tf(uG,p).r - bil(uGn, vec2(p)*0.5+0.5).r, 0.0, 0.0, 1.0); }`,
  orient: `uniform sampler2D uG, uB; uniform float uSharp;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy);
      float c = tf(uG,p).r, l = tf(uG,p+ivec2(-1,0)).r, r = tf(uG,p+ivec2(1,0)).r, d = tf(uG,p+ivec2(0,-1)).r, u = tf(uG,p+ivec2(0,1)).r;
      float ur = tf(uG,p+ivec2(1,1)).r, ul = tf(uG,p+ivec2(-1,1)).r, dr = tf(uG,p+ivec2(1,-1)).r, dl = tf(uG,p+ivec2(-1,-1)).r;
      float dxx = l - 2.0*c + r, dyy = d - 2.0*c + u, dxy = 0.25*(ur - ul - dr + dl);
      vec4 D = vec4(dxx, 0.5*(dxx+dyy) + dxy, dyy, 0.5*(dxx+dyy) - dxy);
      vec4 e = pow(D*D + 1e-10, vec4(uSharp));
      vec4 w = e / dot(e, vec4(1.0));
      o = tf(uB,p).r * w; }`,
  yupd: `uniform sampler2D uY, uA, uZ, uVh; uniform float uDt, uTauY, uH, uLam; uniform vec2 uSizeL;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy);
      vec4 ap = max(sqrt(max(tf(uA,p), 0.0)), 1e-6);
      vec4 leak = (1.0-uH)*ap + uH*uLam;
      vec4 E = exp(-leak*uDt/uTauY);
      vec4 b = gateB(gl_FragCoord.xy / uSizeL) * exp(0.5*tf(uVh,p));   // [ext] homeostatic input gain
      vec4 gIn = (1.0-uH) * b / leak * (1.0 - E);
      o = tf(uY,p)*E + gIn*tf(uZ,p); }`,
  energy: `uniform sampler2D uY, uA;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); vec4 y = tf(uY,p); o = y*y*max(tf(uA,p), 0.0); }`,
  blur: `uniform sampler2D uSrc; uniform vec2 uDir; uniform float uSig;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); int rad = int(ceil(2.5*uSig)); vec4 s = vec4(0.0); float wt = 0.0;
      for (int i=-24;i<=24;i++){ if (i < -rad || i > rad) continue; float w = exp(-0.5*float(i*i)/(uSig*uSig));
        s += w*tf(uSrc, p + ivec2(uDir)*i); wt += w; }
      o = s/wt; }`,
  aupd: `uniform sampler2D uA, uEl, uEs, uEf, uEc, uUh, uMh, uC1, uC2; uniform float uHasF, uHasC;
    uniform float uS2, uWs, uWx, uWsur, uKiso, uWsc, uKa, uH, uAd, uKw, uAlpha;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy);
      vec4 a = tf(uA,p); vec4 el = tf(uEl,p); float sl = dot(el, vec4(1.0));
      vec4 cross = (sl - el) / 3.0;
      vec4 es = tf(uEs,p); vec4 sur = mix(vec4(dot(es, vec4(0.25))), es, uKiso);
      vec4 sc = vec4(0.0); float n = 0.0;
      if (uHasF > 0.5) { sc += bil(uEf, (vec2(p)+0.25)*2.0); n += 1.0; }
      if (uHasC > 0.5) { sc += bil(uEc, vec2(p)*0.5+0.5); n += 1.0; }
      if (n > 0.0) sc /= n;
      // [our extension — not ORGaNICs] homeostatic sigma (u = ln sigma^2/sigma0^2; 0 when off)
      vec4 drive = uS2*exp(tf(uUh,p)) + uWs*el + uWx*cross + uWsur*sur + uWsc*sc;
      // [our extension] cross-orientation reweighting, pairs: c1 = (01, 02, 03, 12), c2.rg = (13, 23)
      vec4 c1 = tf(uC1,p); vec2 c2 = tf(uC2,p).rg; vec4 m = tf(uMh,p); float lo = -uWx/3.0;
      float d01 = max(lo, uKw*(c1.r - uAlpha*m.r*m.g)), d02 = max(lo, uKw*(c1.g - uAlpha*m.r*m.b)), d03 = max(lo, uKw*(c1.b - uAlpha*m.r*m.a));
      float d12 = max(lo, uKw*(c1.a - uAlpha*m.g*m.b)), d13 = max(lo, uKw*(c2.r - uAlpha*m.g*m.a)), d23 = max(lo, uKw*(c2.g - uAlpha*m.b*m.a));
      vec4 xr = vec4(d01*el.g + d02*el.b + d03*el.a, d01*el.r + d12*el.b + d13*el.a, d02*el.r + d12*el.g + d23*el.a, d03*el.r + d13*el.g + d23*el.b);
      drive += uAd * xr;
      o = a + (drive - a) * uKa * (1.0 - uH); }`,
  cad1: `uniform sampler2D uC1, uC2, uEl; uniform float uK, uAd, uS2;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); vec4 C = tf(uC1,p);
      vec4 e = min(tf(uEl,p) / (tf(uC2,p).b + uS2), vec4(4.0));
      vec4 prod = vec4(e.r*e.g, e.r*e.b, e.r*e.a, e.g*e.b);
      o = uAd > 0.5 ? C + (prod - C) * uK : vec4(0.0); }`,
  cad2: `uniform sampler2D uC2, uEl; uniform float uK, uAd, uS2;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); vec4 C = tf(uC2,p); vec4 el = tf(uEl,p);
      vec4 e = min(el / (C.b + uS2), vec4(4.0));
      vec2 prod = vec2(e.g*e.a, e.b*e.a);
      float mx = max(max(el.r, el.g), max(el.b, el.a));
      o = uAd > 0.5 ? vec4(C.rg + (prod - C.rg) * uK, C.b + (mx - C.b) * uK, 0.0) : vec4(0.0); }`,
  rbar: `uniform sampler2D uRb, uEl, uA; uniform float uK, uAd;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); vec4 R = min(tf(uEl,p) / max(tf(uA,p), 1e-12), vec4(4.0)); vec4 Rb = tf(uRb,p);
      o = uAd > 0.5 ? Rb + (R - Rb) * uK : vec4(0.0); }`,
  homeo: `uniform sampler2D uX, uRb; uniform float uKu, uGain, uLeak, uRstar, uPop, uLo, uHi, uAd;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); vec4 X = tf(uX,p);
      vec4 e = uPop * log((tf(uRb,p) + 1e-3) / (uRstar + 1e-3));
      o = uAd > 0.5 ? clamp(X + uKu*(uGain*e - uLeak*X), vec4(uLo), vec4(uHi)) : vec4(0.0); }`,
  cmean: `uniform sampler2D uMh, uEl, uC2; uniform float uK, uAd, uS2;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); vec4 Mh = tf(uMh,p);
      vec4 e = min(tf(uEl,p) / (tf(uC2,p).b + uS2), vec4(4.0));
      o = uAd > 0.5 ? Mh + (e - Mh) * uK : vec4(0.0); }`,
  readout: `uniform sampler2D uZ, uY, uA, uB, uVh; uniform float uSig, uD, uRd, uMk, uWet; uniform vec2 uSizeL;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy);
      vec4 z = tf(uZ,p), y = tf(uY,p);
      vec4 ap = max(sqrt(max(tf(uA,p), 0.0)), 1e-6);
      vec4 b = gateB(gl_FragCoord.xy / uSizeL) * exp(0.5*tf(uVh,p));
      float inst = dot(z * b * pow(vec4(uSig)/ap, vec4(uD)), vec4(1.0));
      float circ = dot(y * pow(ap, vec4(1.0-uD)), vec4(1.0)) * pow(uSig, uD);
      float bo = uMk * mix(inst, circ, uRd);
      o = vec4(mix(tf(uB,p).r, bo, uWet), 0.0, 0.0, 1.0); }`,
  resid: `uniform sampler2D uR, uG; uniform float uK;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); float r = tf(uR,p).r; o = vec4(r + uK*(tf(uG,p).r - r), 0.0, 0.0, 1.0); }`,
  recon: `uniform sampler2D uB, uN;
    void main(){ ivec2 p = ivec2(gl_FragCoord.xy); o = vec4(tf(uB,p).r + bil(uN, vec2(p)*0.5+0.5).r, 0.0, 0.0, 1.0); }`,
  stats: `uniform sampler2D uEl, uA; uniform float uSig, uD, uMk, uTauY; uniform vec2 uSrcSize, uDst;
    void main(){ vec2 q = (gl_FragCoord.xy / uDst) * uSrcSize;
      vec4 el = bil(uEl, q); vec4 a = max(bil(uA, q), 1e-12); vec4 ap = sqrt(a);
      float inE = dot(el, vec4(1.0));
      float outE = dot(el * pow(vec4(uSig)/ap, vec4(2.0*uD)), vec4(1.0)) * uMk*uMk;
      float apm = dot(ap, vec4(0.25));
      o = vec4(inE, outE, uTauY/apm, apm); }`,
  astats: `uniform sampler2D uSrc; uniform vec2 uSrcSize, uDst;
    void main(){ vec2 q = (gl_FragCoord.xy / uDst) * uSrcSize; o = bil(uSrc, q); }`,
  composite: `uniform sampler2D uVid, uG0, uO0, uAm, uEm, uSm2; uniform vec2 uSize, uS0, uSm;
    uniform float uMirror, uMode, uWipe, uSig, uD, uTauY, uAttOn, uFeatOn, uHold;
    vec3 hue(float h){ return clamp(abs(mod(h*6.0+vec3(0.0,4.0,2.0),6.0)-3.0)-1.0, 0.0, 1.0); }
    void main(){ vec2 uv = gl_FragCoord.xy / uSize; vec2 vu = uv; if (uMirror > 0.5) vu.x = 1.0 - vu.x;
      vec3 rgb = texture(uVid, vu).rgb;
      float yin = bil(uG0, uv*uS0).r, yout = bil(uO0, uv*uS0).r;
      vec3 outc = clamp(rgb + (yout - yin), 0.0, 1.0);
      vec3 c = outc; float g = yin;
      vec4 a = max(bil(uAm, uv*uSm), 1e-12); vec4 ap = sqrt(a);
      if (uMode < 0.5) c = outc;
      else if (uMode < 1.5) c = rgb;
      else if (uMode < 2.5) { c = uv.x < uWipe ? rgb : outc; if (abs(uv.x - uWipe) * uSize.x < 1.5) c = vec3(0.92, 0.9, 0.86); }
      else if (uMode < 3.5) { float gr = dot(vec4(0.25), 20.0*uD*log(vec4(uSig)/ap)/log(10.0)); float t = clamp(-gr/24.0, 0.0, 1.0);
        c = mix(vec3(g*0.55), vec3(0.94,0.65,0.25), pow(t, 0.8)); }
      else if (uMode < 4.5) { float tau = uTauY / dot(ap, vec4(0.25)); float t = clamp((log(tau)/log(10.0) - log(2.0)/log(10.0)) / 3.0, 0.0, 1.0);
        c = mix(vec3(0.37,0.83,0.77), vec3(0.06,0.07,0.08), t) * (0.35 + 0.65*g); c = mix(c, vec3(0.37,0.83,0.77)*0.2, 0.0); }
      else if (uMode > 5.5) { float sh = dot(vec4(0.25), bil(uSm2, uv*uSm)) * 10.0/log(10.0);   // signed sigma shift, dB
        float t = clamp(abs(sh)/12.0, 0.0, 1.0); c = mix(vec3(g*0.5), sh > 0.0 ? vec3(0.78,0.86,0.43) : vec3(0.45,0.62,1.0), pow(t, 0.7)); }
      else { vec4 e = bil(uEm, uv*uSm); float s = dot(e, vec4(1.0));
        vec3 h = (e.r*hue(0.5) + e.g*hue(0.75) + e.b*hue(0.0) + e.a*hue(0.25)) / max(s, 1e-12);
        float v = clamp((log(s + 1e-9)/log(10.0) + 6.0) / 4.5, 0.0, 1.0); c = h * v; }
      if (uAttOn > 0.5 && uMode != 1.0) {
        vec2 d = (uv - uAttC) * vec2(uAspect, 1.0); float r = length(d);
        float ring = abs(r - uAttW) * uSize.y; if (ring < 1.2) c = mix(c, vec3(0.71,0.55,1.0), 0.85);
        if (r * uSize.y < 3.0) c = vec3(0.71,0.55,1.0); }
      if (uHold > 0.01) { float e = min(min(uv.x, 1.0-uv.x), min(uv.y, 1.0-uv.y)) * uSize.y; if (e < 4.0) c = mix(c, vec3(1.0,0.42,0.55), uHold); }
      o = vec4(c, 1.0); }`,
};

export class OrganicsGL {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This GPU/browser can’t render to float textures (EXT_color_buffer_float).');
    this.gl = gl; this.canvas = canvas;
    this.L = 5;
    this.progs = {};
    for (const [k, src] of Object.entries(FS)) this.progs[k] = this.program(src);
    this.vao = gl.createVertexArray();
    this.fb = gl.createFramebuffer();
    this.vid = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.vid);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
    this.W0 = 0; this.H0 = 0; this.first = true;
    this.statsW = 48; this.statsH = 27;
    this.statsBuf = new Float32Array(this.statsW * this.statsH * 4);
  }

  program(fs) {
    const gl = this.gl;
    const mk = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src);
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, HEAD + fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS), loc = {}, types = {};
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i); const name = info.name.replace(/\[0\]$/, '');
      loc[name] = gl.getUniformLocation(p, info.name); types[name] = info.type;
    }
    return { p, loc, types };
  }

  tex(w, h) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
    t.w = w; t.h = h;
    return t;
  }

  resize(W0, H0) {
    if (W0 === this.W0 && H0 === this.H0) return;
    const gl = this.gl;
    if (this.all) this.all.forEach((t) => gl.deleteTexture(t));
    this.all = [];
    const T = (w, h) => { const t = this.tex(w, h); this.all.push(t); return t; };
    this.W0 = W0; this.H0 = H0;
    this.lv = [];
    let w = W0, h = H0;
    for (let l = 0; l <= this.L; l++) {
      const o = { w, h, G: T(w, h) };
      if (l < this.L) Object.assign(o, {
        B: T(w, h), Z: T(w, h), Y: [T(w, h), T(w, h)], A: [T(w, h), T(w, h)], E: T(w, h),
        T1: T(w, h), El: T(w, h), Es: T(w, h), Bo: T(w, h), Go: T(w, h),
        // [our extension] homeostatic state: u (ln sigma^2 shift), v (ln b^2), Rbar, mean E^
        Uh: [T(w, h), T(w, h)], Vh: [T(w, h), T(w, h)], Rb: [T(w, h), T(w, h)], Mh: [T(w, h), T(w, h)],
        C1: [T(w, h), T(w, h)], C2: [T(w, h), T(w, h)],   // [our extension] orientation co-activation
      });
      this.lv.push(o);
      w = Math.max(1, Math.ceil(w / 2)); h = Math.max(1, Math.ceil(h / 2));
    }
    const top = this.lv[this.L];
    this.R = [T(top.w, top.h), T(top.w, top.h)];
    this.statsT = T(this.statsW, this.statsH);
    this.astatsT = T(this.statsW, this.statsH);
    this.ping = 0; this.rping = 0; this.sping = 0; this.first = true; this.clearAdapt = true;
    this.rstar = new Array(this.L).fill(-1); this.pop = new Array(this.L).fill(0); this.spT = 0; this.spN = 0;
  }

  pass(name, target, uni = {}, texs = {}) {
    const gl = this.gl, P = this.progs[name];
    gl.useProgram(P.p);
    if (target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      gl.viewport(0, 0, target.w, target.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
    let unit = 0;
    for (const [k, t] of Object.entries(texs)) {
      if (!P.loc[k]) continue;
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(P.loc[k], unit); unit++;
    }
    const all = Object.assign({}, this.common, uni);
    for (const [k, v] of Object.entries(all)) {
      const l = P.loc[k]; if (!l) continue;
      if (typeof v === 'number') gl.uniform1f(l, v);
      else if (v.length === 2) gl.uniform2f(l, v[0], v[1]);
      else if (v.length === 4) gl.uniform4f(l, v[0], v[1], v[2], v[3]);
    }
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  upload(source) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.vid);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); } catch (e) { /* not ready */ }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  // P: params object (see video.js), dt seconds
  step(dt, P) {
    const L = this.L, lv = this.lv;
    const sigma = Math.pow(10, P.sigmaDb / 20);
    const h = P.h;
    const featG = Math.pow(10, P.featDb / 20);
    const feat = [1, 1, 1, 1];
    if (P.featOn) feat[P.featOri] = featG;
    this.common = {
      uAttC: P.attC, uAttW: P.attW, uAttG: P.attOn ? Math.pow(10, P.attDb / 20) - 1 : 0,
      uAspect: this.W0 / this.H0, uFeat: feat,
    };
    const tauY = Math.max(1e-6, (P.Ty / 1000) * sigma);
    const lam = tauY / Math.max(0.05, P.holdDecay);
    const kA = 1 - Math.exp(-dt / Math.max(0.001, P.taua / 1000));
    const cur = this.ping, nxt = 1 - cur;

    this.pass('luma', lv[0].G, { uSize: [lv[0].w, lv[0].h], uMirror: P.mirror ? 1 : 0 }, { uVid: this.vid });
    for (let l = 0; l < L; l++) this.pass('down', lv[l + 1].G, {}, { uSrc: lv[l].G });
    for (let l = 0; l < L; l++) {
      const o = lv[l];
      this.pass('band', o.B, {}, { uG: o.G, uGn: lv[l + 1].G });
      this.pass('orient', o.Z, { uSharp: P.sharp }, { uG: o.G, uB: o.B });
      if (this.first) { this.initState(o, sigma); }
      this.pass('yupd', o.Y[nxt], { uDt: dt, uTauY: tauY, uH: h, uLam: lam, uSizeL: [o.w, o.h] }, { uY: o.Y[cur], uA: o.A[cur], uZ: o.Z, uVh: o.Vh[this.sping] });
      this.pass('energy', o.E, {}, { uY: o.Y[nxt], uA: o.A[cur] });
      this.pass('blur', o.T1, { uDir: [1, 0], uSig: P.cx }, { uSrc: o.E });
      this.pass('blur', o.El, { uDir: [0, 1], uSig: P.cx }, { uSrc: o.T1 });
      this.pass('blur', o.T1, { uDir: [1, 0], uSig: P.surSize }, { uSrc: o.E });
      this.pass('blur', o.Es, { uDir: [0, 1], uSig: P.surSize }, { uSrc: o.T1 });
    }
    for (let l = 0; l < L; l++) {
      const o = lv[l];
      this.pass('aupd', o.A[nxt], {
        uHasF: l > 0 ? 1 : 0, uHasC: l < L - 1 ? 1 : 0,
        uS2: sigma * sigma, uWs: P.wSelf, uWx: P.wX, uWsur: P.wSur, uKiso: P.kIso, uWsc: P.wScale, uKa: kA, uH: h,
        uAd: P.adaptOn && !this.clearAdapt ? 1 : 0, uKw: P.adaptW, uAlpha: P.covAlpha,
      }, { uA: o.A[cur], uEl: o.El, uEs: o.Es, uEf: l > 0 ? lv[l - 1].El : o.El, uEc: l < L - 1 ? lv[l + 1].El : o.El,
        uUh: o.Uh[this.sping], uMh: o.Mh[this.sping], uC1: o.C1[this.sping], uC2: o.C2[this.sping] });
    }
    // [our extension — not ORGaNICs] slow adaptation state
    {
      const on = P.adaptOn && !this.clearAdapt ? 1 : 0;
      const tauH = Math.max(0.2, P.tauH);
      const kR = (1 - Math.exp(-dt / Math.max(0.1, tauH / 2))) * (1 - h);
      const kU = (dt / tauH) * (1 - h);
      const uLo = -P.sensDb * Math.LN10 / 10, uHi = 3 * Math.LN10, vLim = 1.2 * Math.LN10;
      const kW = (1 - Math.exp(-dt / Math.max(0.2, P.tauW))) * (1 - h), s2 = sigma * sigma, cur2 = this.sping, nx2 = 1 - cur2;
      for (let l = 0; l < L; l++) {
        const o = lv[l];
        const rs = this.rstar[l] < 0 ? 1 : this.rstar[l], pop = this.rstar[l] < 0 ? 0 : this.pop[l];
        this.pass('rbar', o.Rb[nx2], { uK: kR, uAd: on }, { uRb: o.Rb[cur2], uEl: o.El, uA: o.A[nxt] });
        this.pass('homeo', o.Uh[nx2], { uKu: kU, uGain: P.homeoK, uLeak: P.leak, uRstar: rs, uPop: pop, uLo: uLo, uHi: uHi, uAd: on }, { uX: o.Uh[cur2], uRb: o.Rb[nx2] });
        this.pass('homeo', o.Vh[nx2], { uKu: kU, uGain: -P.homeoB, uLeak: P.leak, uRstar: rs, uPop: pop, uLo: -vLim, uHi: vLim, uAd: on }, { uX: o.Vh[cur2], uRb: o.Rb[nx2] });
        this.pass('cmean', o.Mh[nx2], { uK: kW, uAd: on, uS2: s2 }, { uMh: o.Mh[cur2], uEl: o.El, uC2: o.C2[cur2] });
        this.pass('cad1', o.C1[nx2], { uK: kW, uAd: on, uS2: s2 }, { uC1: o.C1[cur2], uC2: o.C2[cur2], uEl: o.El });
        this.pass('cad2', o.C2[nx2], { uK: kW, uAd: on, uS2: s2 }, { uC2: o.C2[cur2], uEl: o.El });
      }
      this.sping = 1 - this.sping;
      // setpoint: population (whole-octave) geometric mean of Rbar, drifting 4x slower than tau_h
      this.spT += dt;
      if (!on) { this.rstar.fill(-1); this.pop.fill(0); this.spT = 0; }
      else if (++this.spN % 6 === 0) {
        const k = 1 - Math.exp(-this.spT / (4 * tauH)); this.spT = 0;
        for (let l = 0; l < L; l++) {
          const buf = this.readSample(lv[l].Rb[this.sping], lv[l]);
          let lg = 0, ar = 0; const n = buf.length;
          for (let i = 0; i < n; i++) { const r = Math.max(0, buf[i]); lg += Math.log(r + 1e-3); ar += r; }
          const geo = Math.exp(lg / n) - 1e-3, mean = ar / n;
          this.pop[l] = mean / (mean + 1e-3);
          this.rstar[l] = this.rstar[l] < 0 ? Math.max(0, geo) : this.rstar[l] + (geo - this.rstar[l]) * k;
        }
      }
      this.clearAdapt = false;
    }
    const wet = P.bypass ? 0 : P.mix;
    const mk = Math.pow(10, P.makeupDb / 20);
    const rd = Math.max(P.readout, h);
    for (let l = 0; l < L; l++) {
      const o = lv[l];
      this.pass('readout', o.Bo, { uSig: sigma, uD: P.depth, uRd: rd, uMk: mk, uWet: wet, uSizeL: [o.w, o.h] },
        { uZ: o.Z, uY: o.Y[nxt], uA: o.A[nxt], uB: o.B, uVh: o.Vh[this.sping] });
    }
    // residual (lowpass) held by the same input gate
    const top = lv[L];
    this.pass('resid', this.R[1 - this.rping], { uK: this.first ? 1 : (1 - h) }, { uR: this.R[this.rping], uG: top.G });
    this.rping = 1 - this.rping;
    for (let l = L - 1; l >= 0; l--) {
      const next = l === L - 1 ? this.R[this.rping] : lv[l + 1].Go;
      this.pass('recon', lv[l].Go, {}, { uB: lv[l].Bo, uN: next });
    }
    this.ping = nxt;
    this.first = false;
    this.last = { sigma, tauY, P };
  }

  initState(o, sigma) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    for (const t of [...o.Y, ...o.A]) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      gl.viewport(0, 0, t.w, t.h);
      const isA = o.A.includes(t);
      gl.clearColor(isA ? sigma * sigma : 0, isA ? sigma * sigma : 0, isA ? sigma * sigma : 0, isA ? sigma * sigma : 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    for (const t of this.R) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      gl.viewport(0, 0, t.w, t.h); gl.clearColor(0.5, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  reset() { this.first = true; this.clearAdapt = true; }
  resetAdapt() { this.clearAdapt = true; }

  draw(P, mode) {
    if (!this.last) return;
    const ml = Math.min(2, this.L - 1), m = this.lv[ml];
    const modes = { output: 0, input: 1, wipe: 2, gain: 3, time: 4, orient: 5, adapt: 6 };
    this.pass('composite', null, {
      uSize: [this.canvas.width, this.canvas.height], uS0: [this.lv[0].w, this.lv[0].h], uSm: [m.w, m.h],
      uMirror: P.mirror ? 1 : 0, uMode: modes[mode] ?? 0, uWipe: P.wipe, uSig: this.last.sigma, uD: P.depth,
      uTauY: this.last.tauY * 1000, uAttOn: P.attOn ? 1 : 0, uHold: P.h,
    }, { uVid: this.vid, uG0: this.lv[0].G, uO0: this.lv[0].Go, uAm: m.A[this.ping], uEm: m.El, uSm2: m.Uh[this.sping] });
  }

  stats(level = 2) {
    if (!this.last) return null;
    const gl = this.gl, o = this.lv[Math.min(level, this.L - 1)], P = this.last.P;
    this.pass('stats', this.statsT, {
      uSig: this.last.sigma, uD: P.depth, uMk: Math.pow(10, P.makeupDb / 20), uTauY: this.last.tauY * 1000,
      uSrcSize: [o.w, o.h], uDst: [this.statsW, this.statsH],
    }, { uEl: o.El, uA: o.A[this.ping] });
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.statsT, 0);
    gl.readPixels(0, 0, this.statsW, this.statsH, gl.RGBA, gl.FLOAT, this.statsBuf);
    return this.statsBuf;
  }

  // [our extension] sample any per-channel texture on the 48x27 stats grid (RGBA = 4 orientations)
  readSample(tex, o) {
    const gl = this.gl;
    this.pass('astats', this.astatsT, { uSrcSize: [o.w, o.h], uDst: [this.statsW, this.statsH] }, { uSrc: tex });
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.astatsT, 0);
    const buf = new Float32Array(this.statsW * this.statsH * 4);
    gl.readPixels(0, 0, this.statsW, this.statsH, gl.RGBA, gl.FLOAT, buf);
    return buf;
  }
  // [our extension] homeostatic state at sample points: u (ln sigma^2 shift), v (ln b^2), Rbar, and the setpoint
  adaptStats(level = 2) {
    if (!this.last) return null;
    const l = Math.min(level, this.L - 1), o = this.lv[l];
    return { u: this.readSample(o.Uh[this.sping], o), v: this.readSample(o.Vh[this.sping], o), rb: this.readSample(o.Rb[this.sping], o), rstar: this.rstar[l] };
  }

  // read back one output-level texture (for tests)
  readTex(t) {
    const gl = this.gl, buf = new Float32Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, buf);
    return buf;
  }
}
