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

## Our extensions (not part of ORGaNICs)

Everything above implements the published circuit. In ORGaNICs, σ and W are fixed, and the only memory of past input is the modulators' time constant τₐ. So it recalibrates to current input statistics within tens of milliseconds (variance normalization, plus faster integration at high contrast), but it keeps no aftereffect and learns no structure.

The **Adaptation** step (audio and video, off by default) adds a slow homeostatic loop that **we** designed. It draws on normalization-reweighting accounts (Westrick, Heeger & Landy 2016; Aschner et al. 2018) and homeostatic ones (Benucci, Saleem & Carandini 2013; synaptic scaling), but the rules and parameters are ours.

**Setpoint.** Each channel (audio: band; video: pixel × octave × orientation) keeps a running mean of its principal-cell response |y|² (τ_h/2). The setpoint R* is the population's geometric-mean response (audio: all bands; video: the whole octave, read back from the GPU), and it drifts 4× slower than τ_h. Because R* is relative to the population, it never chases the channel it regulates. Because it drifts, it keeps recalibrating to the incoming statistics. The error is `e = p·ln((R̄ + ε)/(R* + ε))`, where `p` pauses the error when the whole population is silent.

**Two effectors, both leaking back to rest (λ):**
- **Input gain (synaptic scaling):** `τ_h dv/dt = −k_b·e − λ·v`, with `v = ln b²`. Over-driven channels turn their gain down and under-driven ones turn it up. This does most of the equalizing. σ alone can't move a response that is set by suppression from loud neighbours.
- **σ shift (contrast gain):** `τ_h du/dt = k_s·e − λ·u`, with `u = ln σ²/σ₀²`. This is bidirectional: over-driven channels desensitize and under-driven ones sensitize, down to a limit. It enters the modulator only; the readout keeps σ₀, so the shifts show up as aftereffects and CRF shifts.

**Pool reweighting:** `ΔW_jk = max(−W_jk, k_w·(⟨Ê_jÊ_k⟩ − α⟨Ê_j⟩⟨Ê_k⟩))`, using τ_w running means of activities scaled by a running peak. With α = 1 (covariance), co-fluctuating channels learn mutual suppression (decorrelation), anti-correlated ones fall below baseline, and steady ones learn ~0. With α = 0 (co-activation), anything active at the same time learns, including a static plaid.

### Checks (`dev/homeo.js`, `dev/vadapt.js`, `dev/vhomeo.js`)

Audio:
- **Aftereffect:** a probe right after a 10 s adaptor drops by 22 dB (0 dB with the loop off) and is fully back 20 s later.
- **Equalization** (pink noise + a strong tone), response spread around the setpoint: 6.6 dB with no homeostasis, 6.4 with σ only, 3.5 with input gain only, 3.4 with both.
- **Recovery:** in silence every band returns to rest (σ-shift range [−7.0, +9.2] → [0, 0] dB within 40 s), after a brief sensitization undershoot.
- **Stability:** a 60 s skewed input stays finite and within the clamps.
- **Reweighting, homeostasis off,** ΔW between 500 Hz and 4 kHz:

| Target | Co-modulated | Alternating | Steady |
|---|---|---|---|
| Covariance | 1.70 | 0 | 0.16 |
| Co-activation | 3.06 | 0.001 | 1.95 |

Video:
- **Adapt → test:** −17.5 dB for a same-orientation test vs −2.9 dB orthogonal (−0.1 / 0.0 dB with the loop off).
- **Equalization** on the demo stimuli: response spread 9.1 → 6.1 dB.
- **Covariance learning signal:** −0.39 for alternating | and — (anti-correlated) vs 0.09 for a static plaid. The co-activation target gives 0 vs 0.26.
