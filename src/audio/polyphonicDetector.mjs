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
