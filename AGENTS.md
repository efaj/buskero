# Buskero — Agent Guidelines

**Buskero: Arcade loop trainer for sax, strings & MIDI keys**

## Project Overview & Zero-Dependency Architecture

- **Zero external npm dependencies & no bundler:** Pure browser ES modules (`.mjs`), native `node:http` static server (`server.mjs` on `127.0.0.1:3000`), Web Audio API, Web MIDI API, and Node's built-in test runner (`node --test tests/*.test.mjs`).
- **Commands:**
  - `npm start` — Starts `node server.mjs` at `http://127.0.0.1:3000`.
  - `npm test` — Runs all unit/integration tests under `tests/*.test.mjs`.
- **Constraint:** Do not introduce external npm packages, build steps, or frameworks unless explicitly requested by the user.

## Hardware Verification Status (Hand-Off Context)

- **Strings (Mic):** Tested on a real acoustic violin — user confirmed *"mic was perfect, nothing to add."* Do **not** alter YIN sensitivity or default monophonic Strings pitch matching behavior unless requested; preset layouts cover 4-string Violin (`G·D·A·E`), 5-string Violin (`C·G·D·A·E`), and Viola (`C·G·D·A`). Optional experimental double-stop / polyphonic mic mode (`stringsPolyphonyEnabled`) uses instrument-aware distinct-string assignment when `polyphonicPresetConstraints` is enabled (or unconstrained chromatic detection when disabled). Guided Calibration records room silence + open strings to fit a piecewise-linear pitch curve and ambient RMS gate.
- **Concertina (Mic):** Acoustic microphone-only Anglo Concertina (`30-Button C/G Wheatstone`, `30-Button C/G Jeffries`, `30-Button G/D Wheatstone`, `20-Button C/G`) with Viterbi DP dual-hand (`Split 1 Track` or `Track per Hand LH/RH`) cluster-tuple solver, bellows `[AIR]` valve budget cues, Guided Multi-Note Reed Calibration (20-reed Home alternating Push/Pull button sweep + optional Inner/Outer rows + Voronoi per-reed pitch centers & non-blocking clipping checks), experimental polyphonic chord detection (`detectPolyphonicPitches` / `detectPolyphonicMultiRes` with protected-multiple proportional subtraction, energy-explainability YIN guard, optional bisonoric `push`/`pull` preset constraints with per-reed centers & asymmetric `[-58¢..+42¢]` bellows-sag tolerance & hard-clipping resilience, `8192+2048` multi-res windowing, score-guided target tie-breaking, and `2-of-3` hop temporal tracking), reed clarity gate (`0.78`), and `±40¢` monophonic pitch tolerance. Zero QWERTY, pointer, or MIDI-controller emulation.
- **Saxophone (Mic):** Initial horn test felt *"off"*; upgraded with `4096`-sample FFT, gated weak-fundamental `2*tau` harmonic guard, 5-note Guided Horn Calibration sweep (`Written B4 [L1]` transposition auto-detect → `G4` → `Low D4` → `Open C#5` → `High G5` piecewise register curve), `tuningOffsetCents` (`-100¢..+100¢`), sax-native flat enharmonics (`Eb`/`Bb`), Dual Written+Concert pitch readout, and the Saxophone Intonation Gauge. **Pending re-test on physical saxophone** — if still off, inspect the live calibration readout (`Concert` vs. `Written` pitch and `rawCentsOff`) first.
- **Piano (Web MIDI):** Verified with virtual/computer keys (`A–K`, `Z`/`X` octave shift); supports dual-track `Lower / Upper` routing + Guided Piano Setup (`Lowest Key` → `Highest Key` range framing + 8-click `Audio / MIDI Latency Tap` without microphone access). **Pending test with physical USB/Bluetooth MIDI keyboard**. Web MIDI requires Chrome, Edge, or Firefox on `localhost` or `https://` (Safari/iOS WebKit blocks `navigator.requestMIDIAccess`).
- **Ephemeral Calibration Scratch Store:** Guided Calibration buffers raw PCM audio snippets transiently in local IndexedDB (`buskero-calibration-scratch` via `src/storage/calibrationScratchStore.mjs`) during capture and purges `100%` of audio bytes immediately after profile computation, on dialog cancel/close, on `Erase All Local Data`, and on app boot.

## UI, CSS & Accessibility Standards

- **CSS Layers & Resets (`styles/main.css`):** Maintain `@layer base, theme, layout, components, utilities;` upfront. Never use universal `*` resets (scope resets to `:where(...)` element lists). Keep `:not(:disabled)` on `:hover` rules.
- **Light/Dark Mode & Forms:** Keep `<meta name="color-scheme" content="light dark">` in `index.html`, `color-scheme: light dark;` on `:root` with `prefers-color-scheme` and `light-dark()` tokens, and preserve the `@supports not (accent-color: ...)` fallbacks for range and progress controls.
- **Native Dialogs:** Open `<dialog closedby="any">` via `.showModal()`. Never add `role="dialog"`, `aria-modal`, or unconditional `display` on `dialog` (scope layout rules to `dialog[open]`), keep `overscroll-behavior: contain` on `dialog:modal` and `dialog::backdrop`, and clear `dialog.returnValue = ''` on `close`.
- **Accessible Color:** Never convey string identity or hit/miss state by color alone (always pair color + geometric shape `■/●/◆/▲/★` + letter `C/G/D/A/E`). When mixing tints in CSS, use `in oklab` (never `in oklch` with neutrals).

## Detailed DSP & Highway Invariants

- @[dsp-and-highways](.agents/rules/dsp-and-highways.md)

<!-- Crenet Governance Rules -->
## Studio Governance Standards
This project inherits global Crenet Games standards from the `governance` submodule:
- @[agent-execution-speed](.agents/rules/governance/agent-execution-speed.md)
- @[code-standards](.agents/rules/governance/code-standards.md)
<!-- /Crenet Governance Rules -->
