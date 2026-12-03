import { buildPolyphonicConstraintSpec, canAssignNotesToDistinctStrings } from '../instruments/polyphonicSpec.mjs';
import { midiToNoteName } from '../midi/midiParser.mjs';

const DEFAULT_WEIGHTS = [1.0, 0.9, 0.95, 0.82, 0.72, 0.6, 0.48, 0.38];
const SUBHARMONIC_RATIOS = [
  [12, 2],
  [19, 3],
  [24, 4],
  [28, 5],
  [31, 6],
];

const hannWindowCache = new Map();
const fftTableCache = new Map();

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

function getFftTables(fftSize = 8192) {
  const cached = fftTableCache.get(fftSize);
  if (cached) return cached;

  const halfBins = fftSize / 2;
  const bitRev = new Uint16Array(fftSize);
  const bits = Math.log2(fftSize);
  for (let i = 0; i < fftSize; i += 1) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b += 1) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const cosTable = new Float64Array(halfBins);
  const sinTable = new Float64Array(halfBins);
  for (let i = 0; i < halfBins; i += 1) {
    const angle = (-2 * Math.PI * i) / fftSize;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  const tables = {
    fftSize,
    halfBins,
    bitRev,
    cosTable,
    sinTable,
    real: new Float64Array(fftSize),
    imag: new Float64Array(fftSize),
    mag: new Float64Array(halfBins + 1),
    origClean: new Float64Array(halfBins + 1),
    residual: new Float64Array(halfBins + 1),
    noiseFloor: new Float64Array(halfBins + 1),
    sortScratch: new Float64Array(65),
  };
  fftTableCache.set(fftSize, tables);
  return tables;
}

function computeFastTrimmedFloor(mag, nyqBin, halfBins, noiseFloor, sortScratch) {
  noiseFloor.fill(0);
  const step = 8;
  const limit = Math.min(halfBins, nyqBin + 32);
  let prevAnchorK = 0;
  let prevVal = 0;

  for (let k = 0; k <= limit; k += step) {
    const lo = Math.max(2, k - 30);
    const hi = Math.min(halfBins, k + 30);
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
  for (let j = prevAnchorK + 1; j <= halfBins; j += 1) {
    noiseFloor[j] = prevVal;
  }
}

export function computeRms(buffer) {
  if (!buffer || buffer.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const s = buffer[i];
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / buffer.length);
}

export function computeSpectrum(buffer, sampleRate, fftSize = 8192) {
  const tables = getFftTables(fftSize);
  const { halfBins, bitRev, cosTable, sinTable, real, imag, mag, origClean, residual, noiseFloor, sortScratch } =
    tables;

  real.fill(0);
  imag.fill(0);

  const copyLen = Math.min(buffer.length, fftSize);
  const srcStart = Math.max(0, buffer.length - copyLen);
  const win = getHannWindow(copyLen);
  let clippedSamples = 0;
  for (let i = 0; i < copyLen; i += 1) {
    const s = buffer[srcStart + i];
    if (Math.abs(s) >= 0.98) clippedSamples += 1;
    real[i] = s * win[i];
  }
  const clipRatio = clippedSamples / Math.max(1, copyLen);

  for (let i = 0; i < fftSize; i += 1) {
    const j = bitRev[i];
    if (j > i) {
      const tmpR = real[i];
      real[i] = real[j];
      real[j] = tmpR;
    }
  }

  for (let size = 2; size <= fftSize; size <<= 1) {
    const half = size >> 1;
    const step = fftSize / size;
    for (let start = 0; start < fftSize; start += size) {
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

  const df = sampleRate / fftSize;
  const norm = 2.0 / Math.max(1, win._sum);
  const maxHz = Math.min(sampleRate * 0.46, 8400);
  const nyqBin = Math.min(halfBins - 2, Math.floor(maxHz / df));
  for (let k = 0; k <= halfBins; k += 1) {
    mag[k] = Math.hypot(real[k], imag[k]) * norm;
  }

  computeFastTrimmedFloor(mag, nyqBin, halfBins, noiseFloor, sortScratch);

  let globalPeak = 0;
  let totalCleanEnergy = 0;
  const fillLimit = Math.min(halfBins, nyqBin + 16);
  for (let k = 0; k <= fillLimit; k += 1) {
    const c = Math.max(0, mag[k] - noiseFloor[k] * 2.2);
    origClean[k] = c;
    residual[k] = c;
    if (k >= 16 && k <= nyqBin) {
      if (c > globalPeak) globalPeak = c;
      totalCleanEnergy += c * c;
    }
  }
  if (fillLimit < halfBins) {
    origClean.fill(0, fillLimit + 1);
    residual.fill(0, fillLimit + 1);
  }

  return { origClean, residual, noiseFloor, nyqBin, maxHz, globalPeak, totalCleanEnergy, df, halfBins, clipRatio };
}

function peakAroundWindow(arr, fTarget, df, minCents, maxCents, halfBins) {
  const kLo = Math.max(2, Math.floor((fTarget * 2 ** (minCents / 1200)) / df));
  const kHi = Math.max(kLo, Math.min(halfBins - 2, Math.ceil((fTarget * 2 ** (maxCents / 1200)) / df)));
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

function peakAround(arr, fTarget, df, halfCents = 46, halfBins = 4096) {
  return peakAroundWindow(arr, fTarget, df, -halfCents, halfCents, halfBins);
}

function refineBin(arr, k, df, halfBins = 4096) {
  if (k <= 1 || k >= halfBins - 1) {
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

function hasIndependentUpperVoice(
  specArr,
  noiseFloor,
  fLow,
  mult,
  df,
  halfBins,
  maxHz,
  globalPeak,
  clipRatio = 0,
  fUpOverride = 0,
) {
  const isClipped = clipRatio > 0.01;
  const searchCents = isClipped ? 65 : 42;
  let pUp1;
  let fUp;
  if (fUpOverride > 0) {
    pUp1 = peakAround(specArr, fUpOverride, df, 26, halfBins);
    fUp = fUpOverride;
  } else {
    pUp1 = peakAround(specArr, mult * fLow, df, searchCents, halfBins);
    fUp = pUp1.val > 0 ? refineBin(specArr, pUp1.k, df, halfBins) : mult * fLow;
    if (isClipped && mult === 2) {
      // Under heavy clipping, the upper octave fundamental (2*fLow) can be split/canceled by intermodulation
      // while 2*fUp (4*fLow) and 3*fUp (6*fLow) carry strong clean reed energy.
      const pUp2 = 4 * fLow < maxHz ? peakAround(specArr, 4 * fLow, df, searchCents, halfBins) : { val: 0, k: 2 };
      const pUp3 = 6 * fLow < maxHz ? peakAround(specArr, 6 * fLow, df, searchCents, halfBins) : { val: 0, k: 2 };
      if (pUp2.val > pUp1.val * 1.6 && pUp2.val >= pUp3.val) {
        fUp = refineBin(specArr, pUp2.k, df, halfBins) / 2;
      } else if (pUp3.val > pUp1.val * 1.6) {
        fUp = refineBin(specArr, pUp3.k, df, halfBins) / 3;
      }
    }
  }

  // Unclipped solo-reed high-formant guard: if both h1(fUp) and h2(2*fUp) of the putative octave
  // are weak compared to neighboring odd harmonics of fLow, high formants (u3/u5/u7) alone are not a 2nd reed.
  if (!isClipped && mult === 2) {
    const v1 = peakAround(specArr, fLow, df, 24, halfBins).val;
    const v3 = 3 * fLow < maxHz ? peakAround(specArr, 3 * fLow, df, 24, halfBins).val : 0;
    const v5 = 5 * fLow < maxHz ? peakAround(specArr, 5 * fLow, df, 24, halfBins).val : 0;
    const pUp2 = 2 * fUp < maxHz ? peakAround(specArr, 2 * fUp, df, 22, halfBins).val : 0;
    if (pUp1.val < (v1 + v3) * 0.14 && pUp2 < (v3 + v5) * 0.32) {
      return false;
    }
  }

  const isClippedHighMult = isClipped && mult >= 3;
  if (isClippedHighMult) {
    const pUp2 = 2 * fUp < maxHz ? peakAround(specArr, 2 * fUp, df, 24, halfBins).val : 0;
    const pUp3 = 3 * fUp < maxHz ? peakAround(specArr, 3 * fUp, df, 24, halfBins).val : 0;
    if (pUp2 < pUp1.val * 0.26 && pUp3 < pUp1.val * 0.24) {
      return false;
    }
  }

  const neighborScale = isClipped && mult === 2 ? 0.52 : 1.122;
  const minPeakRatio = isClipped ? 0.035 : 0.018;
  let oddExcess = 0;
  let totalExcess = 0;
  let strongOddSpike = false;

  for (let u = 2; u <= 7; u += 1) {
    const hLow = u * mult;
    const fu = u * fUp;
    if (fu >= maxHz) break;
    const pu = peakAround(specArr, fu, df, 20, halfBins);
    if (pu.val < noiseFloor[pu.k] * 3.6 || pu.val < globalPeak * minPeakRatio) continue;
    const fL = (hLow - 1) * fLow;
    const fR = (hLow + 1) * fLow;
    const vL = fL < maxHz ? peakAround(specArr, fL, df, 22, halfBins).val : 0;
    const vR = fR < maxHz ? peakAround(specArr, fR, df, 22, halfBins).val : 0;
    const neighborSum = vL + vR;
    const neighborPred = neighborScale * neighborSum;
    if (pu.val > Math.max(neighborPred, globalPeak * (isClipped ? 0.038 : 0.022))) {
      totalExcess += 1;
      if (u % 2 === 1) {
        oddExcess += 1;
        if (isClipped && mult === 2 && pu.val >= globalPeak * 0.12 && pu.val > neighborSum * 0.72) {
          strongOddSpike = true;
        }
      }
    }
  }
  if (isClippedHighMult) {
    return oddExcess >= 2 && totalExcess >= 3;
  }
  if (isClipped && mult === 2) {
    return strongOddSpike && totalExcess >= 2;
  }
  return oddExcess >= 1 && totalExcess >= 2;
}

function resolveEffectiveSpec(options) {
  if (options.constraintSpec && Array.isArray(options.constraintSpec.candidateGroups)) {
    return options.constraintSpec;
  }
  if (options.presetConstraintsEnabled !== undefined || options.instrumentId !== undefined) {
    return buildPolyphonicConstraintSpec(options);
  }
  const minMidi = options.minMidi ?? 48;
  const maxMidi = options.maxMidi ?? 96;
  const midiOffsets = options.midiOffsets ?? null;
  const tuningOffsetCents = Math.max(-100, Math.min(100, Number(options.tuningOffsetCents ?? 0) || 0));
  const candidates = [];
  for (let midi = minMidi; midi <= maxMidi; midi += 1) {
    const rawOff = midiOffsets ? midiOffsets[midi] : undefined;
    const offsetCents = Number.isFinite(Number(rawOff)) ? Number(rawOff) : tuningOffsetCents;
    candidates.push({
      midi,
      offsetCents,
      minCents: -48,
      maxCents: 48,
      reedKeys: null,
    });
  }
  return {
    mode: 'legacy_chromatic',
    maxVoices: Math.max(1, Math.min(6, Math.round(Number(options.maxNotes ?? 4) || 4))),
    harmonicWeights:
      Array.isArray(options.harmonicWeights) && options.harmonicWeights.length === DEFAULT_WEIGHTS.length
        ? options.harmonicWeights
        : DEFAULT_WEIGHTS,
    stringRanges: null,
    candidateGroups: [{ id: 'chromatic', candidates }],
  };
}

function solveCandidateGroup(spectrum, buffer, sampleRate, group, spec, options, cloneResidual) {
  const { origClean, noiseFloor, nyqBin, maxHz, globalPeak, totalCleanEnergy, df, halfBins } = spectrum;
  const clipRatio = spectrum.clipRatio ?? 0;
  const isClipped = clipRatio > 0.01;
  const residual = cloneResidual ? new Float64Array(origClean) : spectrum.residual;
  const weights =
    Array.isArray(options.harmonicWeights) && options.harmonicWeights.length === DEFAULT_WEIGHTS.length
      ? options.harmonicWeights
      : Array.isArray(spec.harmonicWeights) && spec.harmonicWeights.length === DEFAULT_WEIGHTS.length
        ? spec.harmonicWeights
        : DEFAULT_WEIGHTS;
  const maxNotes = Math.max(
    1,
    Math.min(6, Math.round(Number(options.maxNotes ?? spec.maxVoices ?? 4) || spec.maxVoices || 4)),
  );
  const stringRanges = spec.stringRanges ?? null;
  const expectedMidis =
    Array.isArray(options.expectedTargets?.midis) && options.expectedTargets.midis.length > 0
      ? new Set(options.expectedTargets.midis)
      : null;

  const selected = [];
  const used = new Set();
  let firstSalience = 0;
  let monoExplainMidi = null;
  let totalSalience = 0;

  for (let iter = 0; iter < maxNotes; iter += 1) {
    const bestByMidi = new Map();

    for (const cand of group.candidates) {
      if (used.has(cand.midi)) continue;
      if (stringRanges && !canAssignNotesToDistinctStrings([...used, cand.midi], stringRanges)) continue;

      const expectedF0 = 440 * 2 ** ((cand.midi - 69 + cand.offsetCents / 100) / 12);
      const p1Res = peakAroundWindow(residual, expectedF0, df, cand.minCents, cand.maxCents, halfBins);
      const hasHarmonicAncestor =
        used.has(cand.midi - 12) ||
        used.has(cand.midi - 19) ||
        used.has(cand.midi - 24) ||
        used.has(cand.midi - 28) ||
        used.has(cand.midi - 31);
      const snrMin = hasHarmonicAncestor ? 3.0 : cand.midi >= 84 ? 5.0 : cand.midi <= 55 ? 5.8 : 4.2;
      const minPeakFrac = hasHarmonicAncestor ? 0.007 : isClipped ? 0.045 : 0.022;
      let p1Strong = p1Res.val >= globalPeak * minPeakFrac && p1Res.val >= noiseFloor[p1Res.k] * snrMin;

      let f0 = 0;
      if (p1Strong) {
        if (used.has(cand.midi - 1) || used.has(cand.midi + 1)) {
          const origPk = peakAroundWindow(origClean, expectedF0, df, cand.minCents, cand.maxCents, halfBins);
          const ok = origPk.k;
          const isLocalOrigMax =
            ok > 1 && ok < halfBins - 1 && origClean[ok] >= origClean[ok - 1] && origClean[ok] >= origClean[ok + 1];
          if (!isLocalOrigMax) continue;
        }
        f0 = refineBin(residual, p1Res.k, df, halfBins);
        if (hasHarmonicAncestor) {
          // Re-anchor f0 on h3/h2 when h1 sits on a subtracted ancestor skirt and an upper partial dominates
          const p2 =
            2 * expectedF0 < maxHz
              ? peakAroundWindow(residual, 2 * expectedF0, df, cand.minCents, cand.maxCents, halfBins)
              : { val: 0, k: 2 };
          const p3 =
            3 * expectedF0 < maxHz
              ? peakAroundWindow(residual, 3 * expectedF0, df, cand.minCents, cand.maxCents, halfBins)
              : { val: 0, k: 2 };
          const anchor = p3.val >= p2.val * 0.75 ? { p: p3, h: 3 } : { p: p2, h: 2 };
          if (
            anchor.p.val > p1Res.val * 1.8 &&
            anchor.p.val >= globalPeak * 0.04 &&
            anchor.p.val >= noiseFloor[anchor.p.k] * 5.0
          ) {
            f0 = refineBin(residual, anchor.p.k, df, halfBins) / anchor.h;
          }
        }
      } else if (hasHarmonicAncestor) {
        const p3 =
          3 * expectedF0 < maxHz
            ? peakAroundWindow(residual, 3 * expectedF0, df, cand.minCents, cand.maxCents, halfBins)
            : { val: 0, k: 2 };
        const p4 =
          4 * expectedF0 < maxHz
            ? peakAroundWindow(residual, 4 * expectedF0, df, cand.minCents, cand.maxCents, halfBins)
            : { val: 0, k: 2 };
        const anchor = p3.val >= p4.val ? { p: p3, h: 3 } : { p: p4, h: 4 };
        if (anchor.p.val >= globalPeak * 0.035 && anchor.p.val >= noiseFloor[anchor.p.k] * 5.0) {
          f0 = refineBin(residual, anchor.p.k, df, halfBins) / anchor.h;
        }
      } else if (
        isClipped &&
        cand.midi <= 79 &&
        3 * expectedF0 < maxHz &&
        p1Res.val >= globalPeak * 0.018 &&
        p1Res.val >= noiseFloor[p1Res.k] * 2.2
      ) {
        // Recover weak-h1 / dominant-(h2+h3) free reeds suppressed by square-wave clipping intermodulation
        const p2 = peakAroundWindow(residual, 2 * expectedF0, df, cand.minCents, cand.maxCents, halfBins);
        const p3 = peakAroundWindow(residual, 3 * expectedF0, df, cand.minCents, cand.maxCents, halfBins);
        if (
          p2.val >= globalPeak * 0.1 &&
          p2.val >= noiseFloor[p2.k] * 6.0 &&
          p3.val >= globalPeak * 0.12 &&
          p3.val >= noiseFloor[p3.k] * 7.0
        ) {
          const f1 = refineBin(residual, p1Res.k, df, halfBins);
          const f2 = refineBin(residual, p2.k, df, halfBins) / 2;
          const f3 = refineBin(residual, p3.k, df, halfBins) / 3;
          if (Math.abs(1200 * Math.log2(f3 / f2)) <= 22 && Math.abs(1200 * Math.log2(f1 / f3)) <= 40) {
            f0 = p3.val >= p2.val ? f3 : f2;
            p1Strong = true;
          }
        }
      }
      if (f0 <= 0) continue;

      if (isClipped) {
        let blockedByAncestor = false;
        for (const sel of selected) {
          const ratioMatch = SUBHARMONIC_RATIOS.find(([semi]) => cand.midi - sel.midi === semi);
          if (
            ratioMatch &&
            !sel._protectedMultiples?.has(ratioMatch[1]) &&
            !hasIndependentUpperVoice(
              origClean,
              noiseFloor,
              sel.frequencyHz,
              ratioMatch[1],
              df,
              halfBins,
              maxHz,
              globalPeak,
              clipRatio,
              f0,
            )
          ) {
            blockedByAncestor = true;
            break;
          }
        }
        if (blockedByAncestor) continue;
        if (used.has(cand.midi + 12) && p1Res.val < globalPeak * 0.24) continue;
      }

      const rawMidiFloat = 69 + 12 * Math.log2(f0 / 440);
      const midiFloat = rawMidiFloat - cand.offsetCents / 100;
      const centsOff = Math.round((midiFloat - cand.midi) * 100);
      if (centsOff < cand.minCents || centsOff > cand.maxCents) continue;

      const resAmps = new Float64Array(10);
      const origAmps = new Float64Array(10);
      resAmps[0] = p1Res.val;
      origAmps[0] = peakAround(origClean, f0, df, 22, halfBins).val;
      let resHarms = p1Strong ? 1 : 0;
      let origHarms = origAmps[0] > noiseFloor[p1Res.k] * (isClipped ? 2.2 : 3.5) ? 1 : 0;
      let lowOrderResHarms = 0;
      let highUnmaskedHarms = 0;

      for (let h = 2; h <= 10; h += 1) {
        const fh = h * f0;
        if (fh >= maxHz) break;
        const pr = peakAround(residual, fh, df, 20, halfBins);
        const po = peakAround(origClean, fh, df, 20, halfBins);
        resAmps[h - 1] = pr.val;
        origAmps[h - 1] = po.val;
        if (pr.val > noiseFloor[pr.k] * 3.0 && pr.val > globalPeak * 0.008) {
          resHarms += 1;
          if (h <= 4) lowOrderResHarms += 1;
          if (h >= 3 && h <= 6 && pr.val > globalPeak * 0.025) highUnmaskedHarms += 1;
        }
        if (po.val > noiseFloor[po.k] * 3.5 && po.val > globalPeak * 0.012) {
          origHarms += 1;
        }
      }

      if (!p1Strong && (highUnmaskedHarms < 3 || resHarms < 3)) continue;
      if (origHarms < (cand.midi <= 78 ? 3 : 2)) continue;
      const strongStandaloneF0 =
        isClipped && !hasHarmonicAncestor && p1Res.val >= globalPeak * 0.16 && p1Res.val >= noiseFloor[p1Res.k] * 18;
      if (resHarms < 2 || (!strongStandaloneF0 && lowOrderResHarms < 1)) continue;
      if (isClipped && 3 * f0 < maxHz && origAmps[1] + origAmps[2] + origAmps[3] < origAmps[0] * 0.12) continue;

      const oddRes = resAmps[0] + resAmps[2] + resAmps[4] + resAmps[6];
      const evenRes = resAmps[1] + resAmps[3] + resAmps[5] + resAmps[7];
      if (oddRes < evenRes * 0.3) continue;

      const oddCore = Math.max(resAmps[0], resAmps[2]);
      const useParasiteCap = isClipped && !hasHarmonicAncestor;
      const upperCap = oddCore * 1.65;
      let salience = 0;
      for (let h = 0; h < weights.length; h += 1) {
        const amp = useParasiteCap && h >= 3 ? Math.min(resAmps[h], upperCap) : resAmps[h];
        salience += amp * weights[h];
      }
      salience *= 1 + Math.min(5, resHarms - 1) * 0.18;
      if (expectedMidis?.has(cand.midi)) {
        salience *= 1.18;
      }

      const prevBestForMidi = bestByMidi.get(cand.midi);
      if (
        !prevBestForMidi ||
        salience > prevBestForMidi.salience ||
        (Math.abs(salience - prevBestForMidi.salience) < 1e-6 &&
          Math.abs(centsOff) < Math.abs(prevBestForMidi.centsOff))
      ) {
        bestByMidi.set(cand.midi, {
          midi: cand.midi,
          k1: p1Res.k,
          f0,
          rawMidiFloat,
          midiFloat,
          centsOff,
          salience,
          resAmps,
          origAmps,
          oddCore,
          reedKeys: cand.reedKeys,
        });
      }
    }

    const cands = Array.from(bestByMidi.values());
    if (cands.length === 0) break;

    for (const c of cands) {
      for (const [semi, mult] of SUBHARMONIC_RATIOS) {
        const low = bestByMidi.get(c.midi - semi);
        if (low) {
          if (isClipped && low.oddCore < c.oddCore * 0.35) continue;
          let unshared = 0;
          for (let h = 1; h <= 8; h += 1) {
            if (h % mult !== 0) {
              unshared += isClipped ? Math.min(low.resAmps[h - 1], low.oddCore * 1.65) : low.resAmps[h - 1];
            }
          }
          if (unshared > c.resAmps[0] * 0.18) {
            c.salience *= 0.12;
          }
        } else if (c.midi - semi >= 40) {
          const fLow = c.f0 / mult;
          const pLow1 = peakAround(origClean, fLow, df, 58, halfBins);
          if (pLow1.val >= globalPeak * 0.08 && pLow1.val >= noiseFloor[pLow1.k] * 8.0) {
            const pLowUnshared =
              mult === 2
                ? peakAround(origClean, 3 * fLow, df, 35, halfBins).val
                : peakAround(origClean, 2 * fLow, df, 35, halfBins).val;
            if (
              pLow1.val + pLowUnshared > c.origAmps[0] * 0.25 &&
              !hasIndependentUpperVoice(
                origClean,
                noiseFloor,
                fLow,
                mult,
                df,
                halfBins,
                maxHz,
                globalPeak,
                clipRatio,
                c.f0,
              )
            ) {
              c.salience *= 0.08;
            }
          }
        }
      }
    }

    cands.sort((a, b) => b.salience - a.salience);
    const best = cands[0];

    if (iter === 0) {
      firstSalience = best.salience;
      let candidateMonoMidi = null;
      if (options.yinPitch !== undefined) {
        const yin = options.yinPitch;
        if (yin && yin.confidence >= 0.94 && yin.nearestMidi === best.midi) {
          candidateMonoMidi = best.midi;
        }
      } else {
        const acfMono = checkMonophonicPeriodicity(buffer, sampleRate, cands.slice(0, 3));
        if (acfMono === best.midi) {
          candidateMonoMidi = best.midi;
        }
      }
      if (candidateMonoMidi !== null && totalCleanEnergy > 0) {
        let explainedEnergy = 0;
        for (let h = 1; h <= 14; h += 1) {
          const fh = h * best.f0;
          if (fh >= maxHz) break;
          const kc = Math.round(fh / df);
          const r = Math.max(3, Math.ceil((fh * 0.025) / df));
          for (let b = Math.max(2, kc - r); b <= Math.min(nyqBin, kc + r); b += 1) {
            explainedEnergy += origClean[b] * origClean[b];
          }
        }
        if (explainedEnergy / totalCleanEnergy >= 0.92) {
          monoExplainMidi = candidateMonoMidi;
        }
      }
    } else {
      const minSalRatio = isClipped ? (iter >= 3 ? 0.24 : 0.14) : 0.075;
      if (best.salience < firstSalience * minSalRatio) break;
      if (monoExplainMidi !== null && best.midi !== monoExplainMidi) {
        const diff = best.midi - monoExplainMidi;
        const mult = diff === 12 ? 2 : diff === 19 ? 3 : diff === 24 ? 4 : diff === 28 ? 5 : diff === 31 ? 6 : 0;
        const monoF0 =
          selected[0]?.midi === monoExplainMidi ? selected[0].frequencyHz : 440 * 2 ** ((monoExplainMidi - 69) / 12);
        const alreadyProtected = selected[0]?.midi === monoExplainMidi && selected[0]?._protectedMultiples?.has(mult);
        if (
          !mult ||
          (!alreadyProtected &&
            !hasIndependentUpperVoice(
              origClean,
              noiseFloor,
              monoF0,
              mult,
              df,
              halfBins,
              maxHz,
              globalPeak,
              clipRatio,
              best.f0,
            ))
        ) {
          break;
        }
      }
    }

    const protectedMultiples = new Set();
    for (const m of [2, 3, 4, 5, 6]) {
      if (hasIndependentUpperVoice(residual, noiseFloor, best.f0, m, df, halfBins, maxHz, globalPeak, clipRatio)) {
        protectedMultiples.add(m);
      }
    }

    const maxHarmPeak = Math.max(best.resAmps[0], best.resAmps[1], best.resAmps[2]);
    const snr = maxHarmPeak / Math.max(1e-6, maxHarmPeak + noiseFloor[best.k1] * 2.0);
    const confidence = Math.max(0.45, Math.min(0.99, snr));

    used.add(best.midi);
    totalSalience += best.salience;
    selected.push({
      midi: best.midi,
      nearestMidi: best.midi,
      noteName: midiToNoteName(best.midi),
      frequencyHz: best.f0,
      rawMidiFloat: best.rawMidiFloat,
      midiFloat: best.midiFloat,
      centsOff: best.centsOff,
      confidence,
      salience: best.salience,
      reedKeys: best.reedKeys,
      groupId: group.id,
      clipped: isClipped,
      _protectedMultiples: protectedMultiples,
      _peakRatio: globalPeak > 0 ? maxHarmPeak / globalPeak : 0,
      _h1Ratio: globalPeak > 0 ? best.origAmps[0] / globalPeak : 0,
    });

    const subWidth = isClipped ? 0.014 : 0.022;
    for (let h = 1; h <= 16; h += 1) {
      const fh = h * best.f0;
      if (fh >= maxHz) break;
      const kc = Math.round(fh / df);
      const r = Math.max(2, Math.ceil((fh * subWidth) / df));
      const lo = Math.max(2, kc - r);
      const hi = Math.min(halfBins, kc + r);
      let pk = 0;
      for (let b = lo; b <= hi; b += 1) {
        if (residual[b] > pk) pk = residual[b];
      }
      if (pk <= 0) continue;

      let isProtected = false;
      for (const m of protectedMultiples) {
        if (h % m === 0) {
          isProtected = true;
          break;
        }
      }

      let cap = Infinity;
      if (isProtected) {
        const fL = (h - 1) * best.f0;
        const fR = (h + 1) * best.f0;
        const vL = h > 1 && fL < maxHz ? peakAround(residual, fL, df, 22, halfBins).val : best.resAmps[0];
        const vR = fR < maxHz ? peakAround(residual, fR, df, 22, halfBins).val : 0;
        cap = Math.min(pk * 0.58, (vL + vR) * 0.58);
      } else if (h >= 8) {
        const fL = (h - 1) * best.f0;
        const fR = (h + 1) * best.f0;
        const vL = fL < maxHz ? peakAround(residual, fL, df, 22, halfBins).val : 0;
        const vR = fR < maxHz ? peakAround(residual, fR, df, 22, halfBins).val : 0;
        if (pk > (vL + vR) * 2.2 + globalPeak * 0.02) {
          cap = (vL + vR) * 0.65;
        }
      }
      const scale = Math.min(1, cap / pk);
      for (let b = lo; b <= hi; b += 1) {
        residual[b] = Math.max(0, residual[b] * (1 - scale));
      }
    }
  }

  let remEnergy = 0;
  for (let k = 16; k <= nyqBin; k += 1) {
    remEnergy += residual[k] * residual[k];
  }
  const explainedFrac = totalCleanEnergy > 0 ? Math.max(0, 1 - remEnergy / totalCleanEnergy) : 0;
  let score = totalSalience * (0.55 + 0.45 * explainedFrac);
  if (options.expectedTargets?.direction && options.expectedTargets.direction === group.id && selected.length > 0) {
    score *= 1.08;
  }
  return { groupId: group.id, notes: selected, score };
}

/**
 * Polyphonic pitch detector supporting instrument-aware preset constraints
 * (Concertina push/pull reeds, Strings double stops, Wind) and unconstrained
 * 40..96 chromatic fallback for any external acoustic instrument.
 * @param {Float32Array} buffer
 * @param {number} sampleRate
 * @param {object} [options]
 */
export function detectPolyphonicPitches(buffer, sampleRate, options = {}) {
  if (!buffer || buffer.length < 1024 || !sampleRate) return [];
  const rmsThreshold = Math.max(0.012, Number(options.rmsThreshold ?? 0.012) || 0.012);
  if (computeRms(buffer) < rmsThreshold) return [];

  const spectrum = computeSpectrum(buffer, sampleRate, 8192);
  if (spectrum.globalPeak <= 1e-4) return [];

  const spec = resolveEffectiveSpec(options);
  const groups = spec.candidateGroups;
  const cloneResidual = groups.length > 1;

  let winningResult = null;
  for (let i = 0; i < groups.length; i += 1) {
    const result = solveCandidateGroup(spectrum, buffer, sampleRate, groups[i], spec, options, cloneResidual);
    if (!winningResult || result.score > winningResult.score) {
      winningResult = result;
    }
  }

  const notes = winningResult?.notes ?? [];
  notes.sort((a, b) => a.midi - b.midi);
  return notes;
}

export const detectPolyphonicReeds = detectPolyphonicPitches;

/**
 * Multi-resolution polyphonic detector: uses a long (`8192` / 170ms) window for crisp
 * bass separation alongside a short (`2048` / 42ms) tail window to drop released
 * melody notes immediately without window smearing and catch fast high-note attacks.
 */
export function detectPolyphonicMultiRes(longBuffer, shortBuffer, sampleRate, options = {}) {
  const longNotes = detectPolyphonicPitches(longBuffer, sampleRate, options);
  if (!shortBuffer || shortBuffer.length < 1536 || !sampleRate) {
    return longNotes;
  }

  const shortRms = computeRms(shortBuffer);
  const rmsThreshold = Math.max(0.012, Number(options.rmsThreshold ?? 0.012) || 0.012);
  if (shortRms < rmsThreshold) {
    return [];
  }

  let filtered = longNotes;
  const shortSpec = computeSpectrum(shortBuffer, sampleRate, 4096);
  if (shortSpec.globalPeak > 1e-4 && longNotes.length >= 2) {
    filtered = longNotes.filter((note) => {
      if (note.midi < 65) return true;
      const p1 = peakAround(shortSpec.origClean, note.frequencyHz, shortSpec.df, 50, shortSpec.halfBins);
      const h1Snr = p1.val / Math.max(1e-6, shortSpec.noiseFloor[p1.k]);
      const h1Ratio = p1.val / shortSpec.globalPeak;
      if ((note._h1Ratio || 0) >= 0.04 && h1Snr < 2.8 && h1Ratio < note._h1Ratio * 0.14) {
        return false;
      }
      let maxShortPeak = 0;
      let bestShortSnr = 0;
      for (let h = 1; h <= 3; h += 1) {
        const fh = h * note.frequencyHz;
        if (fh >= shortSpec.maxHz) break;
        const p = peakAround(shortSpec.origClean, fh, shortSpec.df, 30, shortSpec.halfBins);
        if (p.val > maxShortPeak) maxShortPeak = p.val;
        const snr = p.val / Math.max(1e-6, shortSpec.noiseFloor[p.k]);
        if (snr > bestShortSnr) bestShortSnr = snr;
      }
      const shortRatio = maxShortPeak / shortSpec.globalPeak;
      const longRatio = note._peakRatio || 0.1;
      return !(shortRatio < longRatio * 0.14 && bestShortSnr < 2.8);
    });
  }

  const spec = resolveEffectiveSpec(options);
  const maxVoices = Math.max(1, Math.min(6, Number(options.maxNotes ?? spec.maxVoices ?? 4) || 4));
  if (filtered.length < maxVoices && options.isSharpOnset) {
    const shortOpts =
      filtered[0]?.groupId && spec.candidateGroups.length > 1
        ? {
            ...options,
            constraintSpec: {
              ...spec,
              candidateGroups: spec.candidateGroups.filter((g) => g.id === filtered[0].groupId),
            },
          }
        : options;
    const shortNotes = detectPolyphonicPitches(shortBuffer, sampleRate, shortOpts);
    const seen = new Set(filtered.map((n) => n.midi));
    for (const sn of shortNotes) {
      if (filtered.length >= maxVoices) break;
      if (sn.midi < 67 || sn.confidence < 0.82 || seen.has(sn.midi)) continue;
      if (spec.stringRanges && !canAssignNotesToDistinctStrings([...seen, sn.midi], spec.stringRanges)) continue;
      seen.add(sn.midi);
      filtered.push(sn);
    }
    filtered.sort((a, b) => a.midi - b.midi);
  }

  return filtered;
}

/**
 * 2-of-3 hop temporal hysteresis tracker: blocks single-frame harmonic ghosts,
 * immediately confirms strong attacks (>=0.86 confidence or RMS onset jump),
 * and bridges 1-frame free-reed beating dropouts without lagging chord changes.
 */
export function createPolyphonicTracker() {
  let history = [];
  let prevRms = 0;

  function reset() {
    history = [];
    prevRms = 0;
  }

  function update(detectedNotes, rms, { rmsThreshold = 0.012 } = {}) {
    if (!Number.isFinite(rms) || rms < rmsThreshold) {
      reset();
      return [];
    }

    const currentMap = new Map();
    if (Array.isArray(detectedNotes)) {
      for (const note of detectedNotes) {
        if (note && Number.isFinite(note.midi)) {
          currentMap.set(note.midi, note);
        }
      }
    }

    const sharpOnset = prevRms > 0 && rms > prevRms * 1.85;
    if (sharpOnset) {
      history = [currentMap];
    } else {
      history.push(currentMap);
      if (history.length > 3) {
        history.shift();
      }
    }

    const len = history.length;
    const candidateMidis = new Set();
    for (const map of history) {
      for (const midi of map.keys()) candidateMidis.add(midi);
    }

    const emitted = [];
    for (const midi of candidateMidis) {
      const currNote = currentMap.get(midi);
      let count = 0;
      for (const map of history) {
        if (map.has(midi)) count += 1;
      }

      if (currNote) {
        if (currNote.confidence >= 0.86 || count >= 2) {
          emitted.push(currNote);
        }
      } else if (len >= 3 && rms >= prevRms * 0.72) {
        const h1 = history[len - 2].get(midi);
        const h2 = history[len - 3].get(midi);
        if (h1 && h2) {
          emitted.push(h1);
        }
      }
    }

    prevRms = rms;
    emitted.sort((a, b) => a.midi - b.midi);
    return emitted;
  }

  return { update, reset };
}
