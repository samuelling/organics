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

The **Adaptation** step (audio and video, off by default) adds a slow outer loop that **we** designed. It is inspired by normalization-reweighting accounts of adaptation (Westrick, Heeger & Landy 2016; Aschner et al. 2018), but the rules and parameters are ours:

- **σ plasticity:** σ² for each band (audio) or each pixel × octave × orientation channel (video) rises toward its long-run energy with time constant τ_s. The readout keeps the original σ, so a probe after an adaptor comes out weaker. This aftereffect outlasts the stimulus and is specific to frequency, or to place, scale and orientation.
- **Pool reweighting:** channels that are active at the same time come to suppress each other more, with time constant τ_w. The rule averages the product of the two channels' activities frame by frame (`⟨Ê_j Ê_k⟩`, each scaled by a running peak energy). It does not multiply their separate averages, so channels that merely alternate learn nothing. On audio this is ΔW between bands. On video it is the cross-orientation weights at each pixel × octave (6 pairs).

Checks: on audio, two tones played together learn ΔW = 1.15 between their bands, the same tones alternating learn 0.002, and a silent band learns 0 (`dev/coact.js`). On video, a plaid learns | ↔ — co-activation of 0.27 while the same two gratings alternating learn 0.000 (`dev/vcoact.js`). Also on audio, a −35 dB probe heard right after 10 s of a −6 dB adaptor drops by 17 dB with the loop on (0 dB with it off) and recovers over about 20 s (`dev/adapt.js`). On video, the adapt → test demo gives −3.8 dB for a same-orientation test against −0.6 dB for an orthogonal one, versus −1.0 / −0.3 dB with the loop off.
