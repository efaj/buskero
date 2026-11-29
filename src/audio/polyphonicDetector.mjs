import { midiToNoteName } from '../midi/midiParser.mjs';

const FFT_SIZE = 8192;
const HALF_BINS = FFT_SIZE / 2;
const REED_WEIGHTS = [1.0, 0.9, 0.95, 0.82, 0.72, 0.6, 0.48, 0.38];
const SUBHARMONIC_RATIOS = [
  [12, 2],
  [19, 3],
  [24, 4],
  [28, 5],
];

const hannWindowCache = new Map();
let fftTables = null;

function getHannWindow(length) {
  let win = hannWindowCache.get(length);
  if (!win) {
    win = new Float64Array(length);
    const denom = Math.max(1, length - 1);
    let sum = 0;
    for (let i = 0; i < length; i += 1) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
      win[i] = w;
      sum += w;
    }
    win._sum = sum || length;
    hannWindowCache.set(length, win);
  }
  return win;
}

function getFftTables() {
  if (fftTables) return fftTables;
  const bitRev = new Uint16Array(FFT_SIZE);
  const bits = Math.log2(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i += 1) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b += 1) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const cosTable = new Float64Array(FFT_SIZE / 2);
  const sinTable = new Float64Array(FFT_SIZE / 2);
  for (let i = 0; i < FFT_SIZE / 2; i += 1) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  fftTables = {
    bitRev,
    cosTable,
    sinTable,
    real: new Float64Array(FFT_SIZE),
    imag: new Float64Array(FFT_SIZE),
    mag: new Float64Array(HALF_BINS + 1),
    origClean: new Float64Array(HALF_BINS + 1),
    residual: new Float64Array(HALF_BINS + 1),
    noiseFloor: new Float64Array(HALF_BINS + 1),
    sortScratch: new Float64Array(65),
  };
  return fftTables;
}

function computeFastTrimmedFloor(mag, nyqBin, noiseFloor, sortScratch) {
  noiseFloor.fill(0);
  const step = 8;
  const limit = Math.min(HALF_BINS, nyqBin + 32);
  let prevAnchorK = 0;
  let prevVal = 0;

  for (let k = 0; k <= limit; k += step) {
    const lo = Math.max(2, k - 30);
    const hi = Math.min(HALF_BINS, k + 30);
    let len = 0;
    for (let b = lo; b <= hi; b += 1) {
      sortScratch[len] = mag[b];
      len += 1;
    }
    sortScratch.subarray(0, len).sort();
    const half = Math.max(1, len >> 1);
    let sum = 0;
    for (let i = 0; i < half; i += 1) {
      sum += sortScratch[i];
    }
    const val = sum / half;
    if (k === 0) {
      noiseFloor[0] = val;
    } else {
      const span = k - prevAnchorK;
      for (let j = prevAnchorK + 1; j <= k; j += 1) {
        noiseFloor[j] = prevVal + (val - prevVal) * ((j - prevAnchorK) / span);
      }
    }
    prevAnchorK = k;
    prevVal = val;
  }
  for (let j = prevAnchorK + 1; j <= HALF_BINS; j += 1) {
    noiseFloor[j] = prevVal;
  }
}

function computeSpectrum(buffer, sampleRate) {
  const tables = getFftTables();
  const { bitRev, cosTable, sinTable, real, imag, mag, origClean, residual, noiseFloor, sortScratch } = tables;

  real.fill(0);
  imag.fill(0);

  const copyLen = Math.min(buffer.length, FFT_SIZE);
  const win = getHannWindow(copyLen);
  for (let i = 0; i < copyLen; i += 1) {
    real[i] = buffer[i] * win[i];
  }

  for (let i = 0; i < FFT_SIZE; i += 1) {
    const j = bitRev[i];
    if (j > i) {
      const tmpR = real[i];
      real[i] = real[j];
      real[j] = tmpR;
    }
  }

  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      let tableIdx = 0;
      for (let k = start; k < start + half; k += 1) {
        const cos = cosTable[tableIdx];
        const sin = sinTable[tableIdx];
        const partner = k + half;
        const tRe = real[partner] * cos - imag[partner] * sin;
        const tIm = real[partner] * sin + imag[partner] * cos;
        real[partner] = real[k] - tRe;
        imag[partner] = imag[k] - tIm;
        real[k] += tRe;
        imag[k] += tIm;
        tableIdx += step;
      }
    }
  }

  const df = sampleRate / FFT_SIZE;
  const norm = 2.0 / Math.max(1, win._sum);
  const nyqBin = Math.min(HALF_BINS - 2, Math.floor(4800 / df));
  for (let k = 0; k <= HALF_BINS; k += 1) {
    mag[k] = Math.hypot(real[k], imag[k]) * norm;
  }

  computeFastTrimmedFloor(mag, nyqBin, noiseFloor, sortScratch);

  let globalPeak = 0;
  const fillLimit = Math.min(HALF_BINS, nyqBin + 16);
  for (let k = 0; k <= fillLimit; k += 1) {
    const c = Math.max(0, mag[k] - noiseFloor[k] * 2.2);
    origClean[k] = c;
    residual[k] = c;
    if (k >= 16 && k <= nyqBin && c > globalPeak) {
      globalPeak = c;
    }
  }
  if (fillLimit < HALF_BINS) {
    origClean.fill(0, fillLimit + 1);
    residual.fill(0, fillLimit + 1);
  }

  return { origClean, residual, noiseFloor, nyqBin, globalPeak, df };
}

function peakAround(arr, fTarget, df, halfCents = 48) {
  const kLo = Math.max(2, Math.floor((fTarget * 2 ** (-halfCents / 1200)) / df));
  const kHi = Math.min(HALF_BINS - 2, Math.ceil((fTarget * 2 ** (halfCents / 1200)) / df));
  let bestK = kLo;
  let bestVal = arr[kLo];
  for (let k = kLo + 1; k <= kHi; k += 1) {
    if (arr[k] > bestVal) {
      bestVal = arr[k];
      bestK = k;
    }
  }
  return { k: bestK, val: bestVal };
}

function refineBin(arr, k, df) {
  if (k <= 1 || k >= HALF_BINS - 1) {
    return k * df;
  }
  let pk = k;
  if (arr[k + 1] > arr[pk]) pk = k + 1;
  if (arr[k - 1] > arr[pk]) pk = k - 1;
  const eps = 1e-12;
  const l0 = Math.log(arr[pk - 1] + eps);
  const l1 = Math.log(arr[pk] + eps);
  const l2 = Math.log(arr[pk + 1] + eps);
  const den = 2 * (2 * l1 - l0 - l2);
  const delta = Math.abs(den) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (l2 - l0) / den)) : 0;
  return (pk + delta) * df;
}

function checkMonophonicPeriodicity(buffer, sampleRate, topCandidates) {
  const halfLen = Math.min(1024, buffer.length >> 1);
  let bestMidi = null;
  let bestConf = 0;

  for (const cand of topCandidates) {
    const tauCenter = Math.round(sampleRate / cand.f0);
    if (tauCenter < 4 || tauCenter >= halfLen - 2) continue;
    let minNormDiff = 1;
    for (let tau = tauCenter - 2; tau <= tauCenter + 2; tau += 1) {
      let dSum = 0;
      let eSum = 0;
      for (let j = 0; j < halfLen; j += 1) {
        const a = buffer[j];
        const b = buffer[j + tau];
        const d = a - b;
        dSum += d * d;
        eSum += a * a + b * b;
      }
      const normDiff = eSum > 1e-12 ? dSum / eSum : 1;
      if (normDiff < minNormDiff) {
        minNormDiff = normDiff;
      }
    }
    const conf = 1 - minNormDiff * 2;
    if (conf > bestConf) {
      bestConf = conf;
      bestMidi = cand.midi;
    }
  }
  return bestConf >= 0.93 ? bestMidi : null;
}

/**
 * Experimental zero-dependency polyphonic pitch detector tailored for acoustic
 * Anglo Concertina free-reed chords (`h1..h12` formant comb, trimmed lower-half
 * noise whitening, subharmonic dominance suppression, and octave-safe subtraction).
 * @param {Float32Array} buffer
 * @param {number} sampleRate
 * @param {object} [options]
 */
export function detectPolyphonicReeds(buffer, sampleRate, options = {}) {
  if (!buffer || buffer.length < 1024 || !sampleRate) return [];

  const rmsThreshold = Math.max(0.012, Number(options.rmsThreshold ?? 0.012) || 0.012);
  const tuningOffsetCents = Math.max(-100, Math.min(100, Number(options.tuningOffsetCents ?? 0) || 0));
  const midiOffsets = options.midiOffsets ?? null;
  const weights =
    Array.isArray(options.harmonicWeights) && options.harmonicWeights.length === REED_WEIGHTS.length
      ? options.harmonicWeights
      : REED_WEIGHTS;
  const maxNotes = Math.max(1, Math.min(6, Math.round(Number(options.maxNotes ?? 4) || 4)));
  const minMidi = options.minMidi ?? 48;
  const maxMidi = options.maxMidi ?? 96;

  let sumSq = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const s = buffer[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / buffer.length);
  if (rms < rmsThreshold) return [];

  const { origClean, residual, noiseFloor, globalPeak, df } = computeSpectrum(buffer, sampleRate);
  if (globalPeak <= 1e-4) return [];

  let yinMonoMidi = null;
  let yinHighConf = false;
  if (options.yinPitch !== undefined) {
    const yin = options.yinPitch;
    if (yin && yin.confidence >= 0.93 && yin.nearestMidi >= minMidi && yin.nearestMidi <= maxMidi) {
      yinMonoMidi = yin.nearestMidi;
      yinHighConf = yin.confidence >= 0.96;
    }
  }

  const selected = [];
  const used = new Set();
  let firstSalience = 0;

  for (let iter = 0; iter < maxNotes; iter += 1) {
    const cands = [];
    for (let midi = minMidi; midi <= maxMidi; midi += 1) {
      if (used.has(midi)) continue;
      if (yinMonoMidi !== null) {
        if (iter === 0 && yinHighConf && midi !== yinMonoMidi && Math.abs(midi - yinMonoMidi) !== 12) continue;
        if (iter > 0 && Math.abs(midi - yinMonoMidi) !== 12) continue;
      }

      const rawNoteOffset = midiOffsets ? midiOffsets[midi] : undefined;
      const noteOffsetCents = Number.isFinite(Number(rawNoteOffset)) ? Number(rawNoteOffset) : tuningOffsetCents;
      const expectedF0 = 440 * 2 ** ((midi - 69 + noteOffsetCents / 100) / 12);
      const p1Res = peakAround(residual, expectedF0, df, 48);
      const hasLowerOctaveSelected = used.has(midi - 12);
      const isYinPrimary = iter === 0 && yinHighConf && midi === yinMonoMidi;
      const snrMin = isYinPrimary ? 2.0 : midi >= 84 ? 7.5 : midi <= 55 ? 6.0 : 4.2;
      const minPeakFrac = isYinPrimary ? 0.005 : hasLowerOctaveSelected ? 0.01 : 0.025;
      if (p1Res.val < globalPeak * minPeakFrac || p1Res.val < noiseFloor[p1Res.k] * snrMin) continue;

      const f0 = refineBin(residual, p1Res.k, df);
      const rawMidiFloat = 69 + 12 * Math.log2(f0 / 440);
      const midiFloat = rawMidiFloat - noteOffsetCents / 100;
      const centsOff = Math.round((midiFloat - midi) * 100);
      if (Math.abs(centsOff) > 48) continue;

      const resAmps = new Float64Array(12);
      const origAmps = new Float64Array(12);
      resAmps[0] = p1Res.val;
      origAmps[0] = peakAround(origClean, f0, df, 46).val;
      let resHarms = 1;
      let origHarms = 1;

      for (let h = 2; h <= 12; h += 1) {
        const fh = h * f0;
        if (fh >= sampleRate * 0.46) break;
        const pr = peakAround(residual, fh, df, 46);
        const po = peakAround(origClean, fh, df, 46);
        resAmps[h - 1] = pr.val;
        origAmps[h - 1] = po.val;
        if (pr.val > noiseFloor[pr.k] * 3.0 && pr.val > globalPeak * 0.01) resHarms += 1;
        if (po.val > noiseFloor[po.k] * 3.5 && po.val > globalPeak * 0.015) origHarms += 1;
      }

      if (origHarms < (midi <= 78 ? 3 : 2)) continue;
      if (midi >= 78 && resHarms < 2) continue;
      if (
        midi >= 72 &&
        midi < 78 &&
        resHarms < 2 &&
        !(hasLowerOctaveSelected && origHarms >= 3 && p1Res.val > noiseFloor[p1Res.k] * 4.5)
      ) {
        continue;
      }
      if (midi < 72 && resHarms < 2 && (origHarms < 4 || p1Res.val < noiseFloor[p1Res.k] * 6.0)) continue;

      const oddOrig = origAmps[0] + origAmps[2] + origAmps[4] + origAmps[6];
      const evenOrig = origAmps[1] + origAmps[3] + origAmps[5] + origAmps[7];
      if (oddOrig < evenOrig * 0.25) continue;

      let salience = 0;
      for (let h = 0; h < weights.length; h += 1) {
        salience += (resAmps[h] + (h >= 1 ? origAmps[h] * 0.18 : 0)) * weights[h];
      }
      salience *= 1 + Math.min(5, origHarms - 1) * 0.14;
      if (iter === 0 && yinHighConf && midi === yinMonoMidi && p1Res.val > noiseFloor[p1Res.k] * 4.2) {
        salience *= 1.35;
      }

      cands.push({
        midi,
        k1: p1Res.k,
        f0,
        rawMidiFloat,
        midiFloat,
        centsOff,
        salience,
        resAmps,
        origAmps,
      });
    }

    if (cands.length === 0) break;

    const byMidi = new Map(cands.map((c) => [c.midi, c]));
    for (const c of cands) {
      for (const [semi, mult] of SUBHARMONIC_RATIOS) {
        const low = byMidi.get(c.midi - semi);
        if (!low) continue;
        let unshared = 0;
        for (let h = 1; h <= 8; h += 1) {
          if (h % mult !== 0) unshared += low.resAmps[h - 1];
        }
        if (unshared > c.resAmps[0] * 0.18) {
          c.salience *= 0.12;
        }
      }
    }

    cands.sort((a, b) => b.salience - a.salience);
    const best = cands[0];
    if (iter === 0) {
      firstSalience = best.salience;
      if (options.yinPitch === undefined) {
        yinMonoMidi = checkMonophonicPeriodicity(buffer, sampleRate, cands.slice(0, 3));
      }
    } else if (best.salience < firstSalience * 0.1) {
      break;
    }

    const snr = best.resAmps[0] / Math.max(1e-6, best.resAmps[0] + noiseFloor[best.k1] * 2.0);
    const confidence = Math.max(0.45, Math.min(0.99, snr));

    used.add(best.midi);
    selected.push({
      midi: best.midi,
      nearestMidi: best.midi,
      noteName: midiToNoteName(best.midi),
      frequencyHz: best.f0,
      rawMidiFloat: best.rawMidiFloat,
      midiFloat: best.midiFloat,
      centsOff: best.centsOff,
      confidence,
    });

    const oddSum = best.origAmps[0] + best.origAmps[2] + best.origAmps[4] + 1e-9;
    const evenSum = best.origAmps[1] + best.origAmps[3] + best.origAmps[5];
    const minH2Ratio = best.midi <= 67 ? 0.72 : 1.38;
    const capH2 = best.origAmps[0] * (best.midi <= 67 ? 0.7 : 1.35);
    const hasOctaveEvidence =
      best.origAmps[1] > best.origAmps[0] * minH2Ratio &&
      (evenSum / oddSum > 0.72 || best.origAmps[5] > (best.origAmps[4] + best.origAmps[6]) * 0.85);

    for (let h = 1; h <= 14; h += 1) {
      const fh = h * best.f0;
      if (fh >= sampleRate * 0.46) break;
      const kc = Math.round(fh / df);
      const r = Math.max(3, Math.ceil((fh * 0.032) / df));
      const lo = Math.max(2, kc - r);
      const hi = Math.min(HALF_BINS, kc + r);
      let pk = 0;
      for (let b = lo; b <= hi; b += 1) {
        if (residual[b] > pk) pk = residual[b];
      }
      if (pk <= 0) continue;

      let cap = Infinity;
      if (hasOctaveEvidence && h % 2 === 0 && h <= 12) {
        if (h === 2) {
          cap = Math.min(capH2, pk * 0.6);
        } else {
          cap = ((best.origAmps[h - 2] ?? 0) + (best.origAmps[h] ?? 0)) * 0.62;
        }
      }
      const scale = Math.min(1, cap / pk);
      for (let b = lo; b <= hi; b += 1) {
        residual[b] = Math.max(0, residual[b] * (1 - scale));
      }
    }
  }

  selected.sort((a, b) => a.midi - b.midi);
  return selected;
}
