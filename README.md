# Organics

A multiband compressor whose gain computer is an **ORGaNICs** circuit (Oscillatory Recurrent GAted Neural Integrator Circuits; Heeger & Mignani). It runs in the browser as an AudioWorklet.

**Live:** https://linglab.org/organics (audio) · https://linglab.org/organics/video.html (video)

## The circuit

Rawat, Heeger & Martiniani (2024), Eq. 1:

```
τ_y dy/dt = −y + b⊙z + (1 − a⁺) ⊙ W_r y
τ_a da/dt = −a + b0²σ² + W (|y|² ⊙ a⁺²),    a⁺ = √⌊a⌋
```

With `W_r = I`, the y equation becomes `τ_y dy/dt = −a⁺y + bz`. Its fixed point is the normalization equation `y = bz / √(σ² + W b²|z|²)`, and its effective time constant is `τ_y/a⁺`. Gain and speed are the same variable.

| Circuit | Audio |
|---|---|
| principal neurons `y` | STFT bins (1024-pt, 75% overlap, perfect reconstruction), complex, per channel |
| modulator neurons `a` | 32 ERB-spaced bands, shared across channels |
| input drive `z` | bin value, demodulated to baseband |
| `W` (normalization pool) | Gaussian weights across bands (the "weighted sidechain"), optional asymmetry |
| `b` (input gate) | attention field over frequency (Reynolds–Heeger) |
| `W_r` (recurrent weights) | per-bin rotation locked to the bin's instantaneous frequency (complex weights, so oscillation) |
| hold | input gate closed (`b→0`) and recurrent gate open (`1−a⁺→1`), giving working memory |

Output gain per bin is `(b/b_g)·(σ/a⁺)^d`. With `d = 1` this is pure normalization (∞:1 asymptote). With `d = 0.75` it is 4:1.

Checks (`dev/test.js`, Node): the steady-state output matches the normalization equation to within 0.4 dB at 100 Hz, 1 kHz and 5 kHz. With depth 0, reconstruction is bit-exact at 1024 samples of latency. Hold sustains a phase-coherent tone at the input frequency.

## Files

- `index.html`, `style.css`, `app.js`: UI with a guided 7-step flow and a Workshop view
- `worklet.js`: DSP core (`OrganicsCore`), shared by the AudioWorklet, the main thread (for plots) and Node tests
- `demo.js`: procedural demo mix, rendered offline in the browser

## Video

`video.html` runs the same circuit on images in WebGL2 (`video-gl.js`):

| Circuit | Video |
|---|---|
| principal neurons `y` | pixel × 5 Laplacian-pyramid octaves × 4 orientations. Each band is split by soft assignment on directional 2nd-derivative energy, so the channels sum exactly to the band |
| modulators `a` | one per pixel/octave/orientation |
| pool `W` | self (complex-cell pooled), cross-orientation, surround (iso-tuned ↔ untuned), neighbouring octaves |
| input gate `b` | spatial attention field (drag on the picture) × feature (orientation) attention |
| hold | input gate closed, recurrent gate open (`W_r = I`), giving iconic memory that decays with the memory time constant |

Output band = `Σ_θ b z_θ (σ/a⁺_θ)^d`, then the pyramid is collapsed. Bypassed, the reconstruction matches the input to 2e-7. Views: output, input, wipe, gain map, time map (`τ_y/a⁺`), orientation energy. The demo stimuli (`video-demo.js`) are a centre–surround grating, a plaid with a ramping mask, a log contrast ramp, and high- and low-contrast bars over noise.
