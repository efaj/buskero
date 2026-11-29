import { CONCERTINA_COLUMNS, getConcertinaPreset, midiToConcertinaNoteName } from '../instruments/concertinaLayout.mjs';
import { midiToSaxNoteName, SAX_TRANSPOSITIONS } from '../instruments/saxophone.mjs';
import { STRINGS_PRESETS } from '../instruments/strings.mjs';
import { midiToNoteName } from '../midi/midiParser.mjs';
import { sanitizeCalibrationProfile } from './pitchCalibration.mjs';
import { detectPitchYIN } from './pitchDetector.mjs';

const BASELINE_REED_WEIGHTS = [1.0, 0.9, 0.95, 0.82, 0.72, 0.6, 0.48, 0.38];

const SAX_SWEEP_DEFS = [
  {
    suffix: 'b4',
    writtenMidi: 71,
    writtenLabel: 'B4',
    fingering: 'L1 only',
    hint: 'Finger Left Index L1 only (no octave key) to calibrate pitch and auto-detect horn transposition.',
  },
  {
    suffix: 'g4',
    writtenMidi: 67,
    writtenLabel: 'G4',
    fingering: 'L1-2-3',
    hint: 'Finger Left Hand L1-2-3 (written G4).',
  },
  {
    suffix: 'd4',
    writtenMidi: 62,
    writtenLabel: 'D4',
    fingering: 'L1-3 + R1-3',
    hint: 'Finger Low D4 (L1-3 + R1-3) to measure lower-bore tuning.',
  },
  {
    suffix: 'cs5',
    writtenMidi: 73,
    writtenLabel: 'C#5',
    fingering: 'Open (no keys)',
    hint: 'Play Open C#5 (no fingers) to capture open-tube intonation.',
  },
  {
    suffix: 'g5',
    writtenMidi: 79,
    writtenLabel: 'G5',
    fingering: 'OCT + L1-2-3',
    hint: 'Hold Octave Key + L1-2-3 (written G5) to calibrate the upper register.',
  },
];

let fftTables8192 = null;

function getFftTables() {
  if (fftTables8192) return fftTables8192;
  const size = 8192;
  const bitRev = new Uint16Array(size);
  const bits = Math.log2(size);
  for (let i = 0; i < size; i += 1) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b += 1) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }
  const cosTable = new Float64Array(size / 2);
  const sinTable = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i += 1) {
    const ang = (-2 * Math.PI * i) / size;
    cosTable[i] = Math.cos(ang);
    sinTable[i] = Math.sin(ang);
  }
  fftTables8192 = {
    size,
    halfBins: size / 2,
    bitRev,
    cosTable,
    sinTable,
    real: new Float64Array(size),
    imag: new Float64Array(size),
    mag: new Float64Array(size / 2 + 1),
  };
  return fftTables8192;
}

function computeWindowMagnitudeSpectrum(win, sampleRate) {
  const tables = getFftTables();
  const { size, halfBins, bitRev, cosTable, sinTable, real, imag, mag } = tables;
  real.fill(0);
  imag.fill(0);

  const len = Math.min(win.length, size);
  const denom = Math.max(1, len - 1);
  let wSum = 0;
  for (let i = 0; i < len; i += 1) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
    real[i] = win[i] * w;
    wSum += w;
  }

  for (let i = 0; i < size; i += 1) {
    const j = bitRev[i];
    if (j > i) {
      const t = real[i];
      real[i] = real[j];
      real[j] = t;
    }
  }

  for (let s = 2; s <= size; s <<= 1) {
    const half = s >> 1;
    const step = size / s;
    for (let start = 0; start < size; start += s) {
      let tidx = 0;
      for (let k = start; k < start + half; k += 1) {
        const c = cosTable[tidx];
        const sn = sinTable[tidx];
        const p = k + half;
        const tr = real[p] * c - imag[p] * sn;
        const ti = real[p] * sn + imag[p] * c;
        real[p] = real[k] - tr;
        imag[p] = imag[k] - ti;
        real[k] += tr;
        imag[k] += ti;
        tidx += step;
      }
    }
  }

  const norm = 2 / Math.max(1, wSum);
  for (let k = 0; k <= halfBins; k += 1) {
    mag[k] = Math.hypot(real[k], imag[k]) * norm;
  }
  return { mag, df: sampleRate / size, halfBins };
}

function computeMedian(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildSaxStepObject(def, transposition) {
  const expectedMidi = def.writtenMidi - transposition.writtenOffset;
  const writtenName = midiToSaxNoteName(def.writtenMidi);
  const concertName = midiToNoteName(expectedMidi);
  return {
    stepId: `sax:${def.suffix}`,
    kind: 'note',
    saxSuffix: def.suffix,
    writtenMidi: def.writtenMidi,
    writtenLabel: def.writtenLabel,
    expectedMidi,
    expectedNoteName: writtenName,
    concertNoteName: concertName,
    shortBadge: `${def.writtenLabel}`,
    label: `Written ${def.writtenLabel} (${def.fingering})`,
    prompt: `${def.hint} (Concert ${concertName} on ${transposition.shortLabel}).`,
    holdDurationSec: 0.8,
  };
}

export function retargetSaxStepsForTransposition(steps, nextTranspositionKey) {
  const transposition = SAX_TRANSPOSITIONS[nextTranspositionKey] ?? SAX_TRANSPOSITIONS.alto_eb;
  return steps.map((step) => {
    if (step.kind !== 'note' || !step.saxSuffix) return step;
    const def = SAX_SWEEP_DEFS.find((d) => d.suffix === step.saxSuffix);
    return def ? buildSaxStepObject(def, transposition) : step;
  });
}

export function buildCalibrationSteps(instrumentId, options = {}) {
  const includeAmbient = options.includeAmbient !== false;
  const ambientStep = {
    stepId: 'ambient',
    kind: 'ambient',
    expectedMidi: null,
    expectedNoteName: 'Quiet',
    shortBadge: 'Silence',
    label: 'Room Noise Check',
    prompt: 'Stay silent for ~0.8s so Buskero can measure ambient background noise for the mic gate.',
    holdDurationSec: 0.8,
  };

  if (instrumentId === 'strings') {
    const preset = STRINGS_PRESETS[options.stringsPreset] ?? STRINGS_PRESETS.violin_4;
    const steps = includeAmbient ? [ambientStep] : [];
    for (const str of preset.strings) {
      steps.push({
        stepId: `string:${str.id}`,
        kind: 'note',
        stringId: str.id,
        expectedMidi: str.openMidi,
        expectedNoteName: str.openNoteName,
        shortBadge: `${str.symbol} ${str.openNoteName}`,
        label: `${str.symbol} Open ${str.name} (${str.openNoteName})`,
        prompt: `Bow or pluck your open ${str.name} (${str.openNoteName}) steadily until the ring fills.`,
        holdDurationSec: 0.8,
      });
    }
    return steps;
  }

  if (instrumentId === 'saxophone') {
    const transposition = SAX_TRANSPOSITIONS[options.saxTransposition] ?? SAX_TRANSPOSITIONS.alto_eb;
    const steps = includeAmbient ? [ambientStep] : [];
    for (const def of SAX_SWEEP_DEFS) {
      steps.push(buildSaxStepObject(def, transposition));
    }
    return steps;
  }

  if (instrumentId === 'concertina') {
    const preset = getConcertinaPreset(options.concertinaPreset);
    const targetRowId = options.rowId || 'home';
    const row =
      preset.rows.find((r) => r.id === targetRowId) ?? preset.rows.find((r) => r.id === 'home') ?? preset.rows[0];
    const steps = includeAmbient ? [ambientStep] : [];

    // Grouped direction sweeps: all Push buttons L1..R10 first, then all Pull buttons L1..R10
    for (const dir of ['push', 'pull']) {
      const arr = row[dir];
      const dirWord = dir === 'push' ? 'PUSH (In)' : 'PULL (Out)';
      const dirArrow = dir === 'push' ? '►' : '◄';
      for (let colIdx = 0; colIdx < arr.length; colIdx += 1) {
        const col = CONCERTINA_COLUMNS[colIdx];
        const expectedMidi = arr[colIdx];
        const noteName = midiToConcertinaNoteName(expectedMidi);
        steps.push({
          stepId: `reed:${row.id}:${col.id}:${dir}`,
          reedKey: `${row.id}:${col.id}:${dir}`,
          rowId: row.id,
          rowName: row.rowName,
          colId: col.id,
          colIndex: colIdx,
          hand: col.hand,
          direction: dir,
          kind: 'note',
          expectedMidi,
          expectedNoteName: noteName,
          shortBadge: `${col.id} ${dirArrow}`,
          label: `${row.shortLabel} ${col.id} ${dir === 'push' ? 'Push' : 'Pull'} (${noteName})`,
          prompt: `Hold ${row.rowName} · ${col.id} (${col.sublabel}, ${col.hand.toUpperCase()}) while bellows ${dirWord} — ${noteName}.`,
          holdDurationSec: 0.75,
        });
      }
    }
    return steps;
  }

  // Piano (MIDI / keyboard only, zero microphone)
  return [
    {
      stepId: 'piano:lowest',
      kind: 'midi_key',
      role: 'lowest',
      shortBadge: 'Lowest Key',
      label: 'Lowest Keyboard Key',
      prompt: 'Press the LOWEST key on your MIDI controller (or keyboard octave C) to set the left edge.',
    },
    {
      stepId: 'piano:highest',
      kind: 'midi_key',
      role: 'highest',
      shortBadge: 'Highest Key',
      label: 'Highest Keyboard Key',
      prompt: 'Now press the HIGHEST key on your MIDI controller to set the right edge.',
    },
    {
      stepId: 'piano:latency',
      kind: 'tap_latency',
      totalClicks: 8,
      countInClicks: 2,
      intervalMs: 600,
      shortBadge: 'Timing Tap',
      label: 'Audio / MIDI Latency Tap',
      prompt: 'Listen to 2 count-in clicks, then tap any key cleanly in time with the next 6 clicks.',
    },
  ];
}

export function analyzeAmbientBuffer(samples) {
  if (!samples || samples.length === 0) {
    return { ambientRms: 0.005, recommendedRmsThreshold: 0.012 };
  }
  const winLen = Math.min(samples.length, 2048);
  const hop = Math.max(512, winLen >> 1);
  const rmsList = [];
  for (let start = 0; start + winLen <= samples.length; start += hop) {
    let sq = 0;
    for (let i = 0; i < winLen; i += 1) {
      const v = samples[start + i];
      sq += v * v;
    }
    rmsList.push(Math.sqrt(sq / winLen));
  }
  if (rmsList.length === 0) {
    let sq = 0;
    for (let i = 0; i < samples.length; i += 1) {
      sq += samples[i] * samples[i];
    }
    rmsList.push(Math.sqrt(sq / samples.length));
  }
  rmsList.sort((a, b) => a - b);
  const p90 = rmsList[Math.min(rmsList.length - 1, Math.floor(rmsList.length * 0.9))];
  const recommendedRmsThreshold = Number(Math.max(0.008, Math.min(0.035, p90 * 2.6)).toFixed(3));
  return {
    ambientRms: Number(p90.toFixed(4)),
    recommendedRmsThreshold,
  };
}

function measureSpectralF0NearExpected(win, sampleRate, expectedMidi) {
  const { mag, df, halfBins } = computeWindowMagnitudeSpectrum(win, sampleRate);
  const expectedF0 = 440 * 2 ** ((expectedMidi - 69) / 12);
  const halfCents = 95;
  const kLo = Math.max(2, Math.floor((expectedF0 * 2 ** (-halfCents / 1200)) / df));
  const kHi = Math.min(halfBins - 2, Math.ceil((expectedF0 * 2 ** (halfCents / 1200)) / df));
  let pk = kLo;
  let pv = mag[kLo];
  for (let k = kLo + 1; k <= kHi; k += 1) {
    if (mag[k] > pv) {
      pv = mag[k];
      pk = k;
    }
  }
  const noiseLo = Math.max(2, pk - 24);
  const noiseHi = Math.min(halfBins - 2, pk + 24);
  const vals = [];
  for (let k = noiseLo; k <= noiseHi; k += 1) vals.push(mag[k]);
  vals.sort((a, b) => a - b);
  const medianFloor = vals[Math.floor(vals.length * 0.4)] || 1e-6;
  if (pv < medianFloor * 4.0) return null;

  const l0 = Math.log(mag[pk - 1] + 1e-12);
  const l1 = Math.log(mag[pk] + 1e-12);
  const l2 = Math.log(mag[pk + 1] + 1e-12);
  const den = 2 * (2 * l1 - l0 - l2);
  const delta = Math.abs(den) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (l2 - l0) / den)) : 0;
  const refinedF0 = (pk + delta) * df;
  return 69 + 12 * Math.log2(refinedF0 / 440);
}

function extractNormalizedHarmonics(win, sampleRate, f0) {
  const { mag, df, halfBins } = computeWindowMagnitudeSpectrum(win, sampleRate);
  const amps = [];
  let maxVal = 1e-9;
  for (let h = 1; h <= 8; h += 1) {
    const fh = h * f0;
    if (fh >= sampleRate * 0.46) {
      amps.push(0);
      continue;
    }
    const kLo = Math.max(2, Math.floor((fh * 0.97) / df));
    const kHi = Math.min(halfBins - 2, Math.ceil((fh * 1.03) / df));
    let pv = 0;
    for (let k = kLo; k <= kHi; k += 1) {
      if (mag[k] > pv) pv = mag[k];
    }
    amps.push(pv);
    if (pv > maxVal) maxVal = pv;
  }
  return amps.map((v) => v / maxVal);
}

export function buildPiecewiseMidiOffsets(anchors) {
  if (!anchors || anchors.length === 0) return {};
  const sorted = [...anchors].sort((a, b) => a.midi - b.midi);
  const noteOffsets = {};
  for (let m = 21; m <= 108; m += 1) {
    let val;
    if (m <= sorted[0].midi) {
      val = sorted[0].centsOff;
    } else if (m >= sorted[sorted.length - 1].midi) {
      val = sorted[sorted.length - 1].centsOff;
    } else {
      let lo = sorted[0];
      let hi = sorted[sorted.length - 1];
      for (let i = 0; i < sorted.length - 1; i += 1) {
        if (m >= sorted[i].midi && m <= sorted[i + 1].midi) {
          lo = sorted[i];
          hi = sorted[i + 1];
          break;
        }
      }
      const span = Math.max(1, hi.midi - lo.midi);
      const t = (m - lo.midi) / span;
      val = lo.centsOff + (hi.centsOff - lo.centsOff) * t;
    }
    noteOffsets[m] = Number(val.toFixed(1));
  }
  return noteOffsets;
}

export function computePianoLatencyOffsetMs(tapDeltasMs = []) {
  if (!tapDeltasMs || tapDeltasMs.length === 0) return 0;
  const sorted = [...tapDeltasMs].filter((v) => Number.isFinite(v) && Math.abs(v) <= 300).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const trim = sorted.length >= 5 ? 1 : 0;
  const trimmed = sorted.slice(trim, sorted.length - trim);
  // Positive audioLatencyOffsetMs compensates for delay: subtract measured tap delay relative to click
  const medianDelay = computeMedian(trimmed);
  const clamped = Math.max(-150, Math.min(150, Math.round(-medianDelay / 2) * 2));
  return clamped;
}
