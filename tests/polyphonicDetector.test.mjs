import assert from 'node:assert/strict';
import test from 'node:test';
import { detectPolyphonicReeds } from '../src/audio/polyphonicDetector.mjs';

const SAMPLE_RATE = 48000;
const FRAME_LEN = 4096;

function synthReedWaveform(midis, { centsShift = 0, durationSamples = FRAME_LEN, amplitude = 0.25 } = {}) {
  const buf = new Float32Array(durationSamples);
  const perVoiceAmp = amplitude / Math.max(1, midis.length);
  for (let mIdx = 0; mIdx < midis.length; mIdx += 1) {
    const f0 = 440 * 2 ** ((midis[mIdx] - 69 + centsShift / 100) / 12);
    const phaseOffset = mIdx * 0.73; // Independent acoustic reed phases
    for (let i = 0; i < durationSamples; i += 1) {
      const t = i / SAMPLE_RATE;
      buf[i] +=
        perVoiceAmp *
        (1.0 * Math.sin(2 * Math.PI * f0 * t + phaseOffset) +
          0.6 * Math.sin(2 * Math.PI * 2 * f0 * t + phaseOffset * 1.3) +
          0.4 * Math.sin(2 * Math.PI * 3 * f0 * t + phaseOffset * 1.7) +
          0.25 * Math.sin(2 * Math.PI * 4 * f0 * t + phaseOffset * 2.1));
    }
  }
  return buf;
}

test('detectPolyphonicReeds rejects overtones/subharmonics on single free-reed notes and detects dyads, triads, octaves & 4-note chords', () => {
  // 1. Single harmonic-rich A4 (69) must detect ONLY [69] — zero A3 subharmonic or A5/E6 overtone ghosts
  const singleA4 = synthReedWaveform([69]);
  const resSingle = detectPolyphonicReeds(singleA4, SAMPLE_RATE);
  assert.deepEqual(
    resSingle.map((r) => r.midi),
    [69],
  );
  assert.ok(Math.abs(resSingle[0].centsOff) <= 6);

  // 2. Dyad D4 + F4 (62, 65)
  const dyad = synthReedWaveform([62, 65]);
  const resDyad = detectPolyphonicReeds(dyad, SAMPLE_RATE);
  assert.deepEqual(
    resDyad.map((r) => r.midi),
    [62, 65],
  );

  // 3. Minor triad D4 + F4 + A4 (62, 65, 69)
  const triad = synthReedWaveform([62, 65, 69]);
  const resTriad = detectPolyphonicReeds(triad, SAMPLE_RATE);
  assert.deepEqual(
    resTriad.map((r) => r.midi),
    [62, 65, 69],
  );

  // 4. 4-note Wellerman-style voicing: Em + E5 (59, 64, 67, 76)
  const fourNote = synthReedWaveform([59, 64, 67, 76]);
  const resFour = detectPolyphonicReeds(fourNote, SAMPLE_RATE);
  assert.deepEqual(
    resFour.map((r) => r.midi),
    [59, 64, 67, 76],
  );

  // 5. Octave dyad C4 + C5 (60, 72) survives spectral subtraction guard
  const octave = synthReedWaveform([60, 72]);
  const resOctave = detectPolyphonicReeds(octave, SAMPLE_RATE);
  assert.deepEqual(
    resOctave.map((r) => r.midi),
    [60, 72],
  );

  // 6. Heritage A=443.5 Hz (+14 cents) calibration offset
  const sharpTriad = synthReedWaveform([60, 64, 67], { centsShift: 14 });
  const resSharp = detectPolyphonicReeds(sharpTriad, SAMPLE_RATE, { tuningOffsetCents: 14 });
  assert.deepEqual(
    resSharp.map((r) => r.midi),
    [60, 64, 67],
  );
  for (const r of resSharp) {
    assert.ok(Math.abs(r.centsOff) <= 8, `expected calibrated centsOff <= 8, got ${r.centsOff}`);
  }

  // 7. Silence and deterministic white/bellows noise return []
  assert.deepEqual(detectPolyphonicReeds(new Float32Array(FRAME_LEN), SAMPLE_RATE), []);
  const noise = new Float32Array(FRAME_LEN);
  let seed = 1337;
  for (let i = 0; i < noise.length; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    noise[i] = (seed / 0xffffffff - 0.5) * 0.16;
  }
  assert.deepEqual(detectPolyphonicReeds(noise, SAMPLE_RATE), []);
});

const CONCERTINA_FORMANT_PROFILE = [0.061, 0.016, 0.33, 0.254, 0.209, 0.088, 0.129];

function synthAcousticConcertina(voices, { durationSamples = FRAME_LEN } = {}) {
  const buf = new Float32Array(durationSamples);
  const scale = 0.65 / Math.max(1, voices.length);
  for (let vIdx = 0; vIdx < voices.length; vIdx += 1) {
    const { midi, centsShift = 0, profile = CONCERTINA_FORMANT_PROFILE } = voices[vIdx];
    const f0 = 440 * 2 ** ((midi - 69 + centsShift / 100) / 12);
    const phaseBase = vIdx * 0.61;
    for (let i = 0; i < durationSamples; i += 1) {
      const t = i / SAMPLE_RATE;
      let sample = 0;
      for (let h = 0; h < profile.length; h += 1) {
        const harm = h + 1;
        sample += profile[h] * Math.sin(2 * Math.PI * harm * f0 * t + phaseBase * harm);
      }
      buf[i] += scale * sample;
    }
  }
  return buf;
}

test('detectPolyphonicReeds handles h3-dominant free-reed formants and pulled chord reeds', () => {
  // 1. Solo C4 (60) with h3 = 5.4x h1 must NOT trigger G5/C6/E6/A#6 overtone ghosts
  const soloC4 = synthAcousticConcertina([{ midi: 60 }]);
  assert.deepEqual(
    detectPolyphonicReeds(soloC4, SAMPLE_RATE).map((r) => r.midi),
    [60],
  );

  // 2. Solo C5 (72) with strong h3 must return ONLY [72]
  const soloC5 = synthAcousticConcertina([{ midi: 72 }]);
  assert.deepEqual(
    detectPolyphonicReeds(soloC5, SAMPLE_RATE).map((r) => r.midi),
    [72],
  );

  // 3. Close dyad C4 + E4 with -20¢ intonation pull on E4
  const dyad = synthAcousticConcertina([{ midi: 60 }, { midi: 64, centsShift: -20 }]);
  assert.deepEqual(
    detectPolyphonicReeds(dyad, SAMPLE_RATE).map((r) => r.midi),
    [60, 64],
  );

  // 4. Octave dyad C4 + C5
  const octave = synthAcousticConcertina([{ midi: 60 }, { midi: 72 }]);
  assert.deepEqual(
    detectPolyphonicReeds(octave, SAMPLE_RATE).map((r) => r.midi),
    [60, 72],
  );

  // 5. Major triad C4 + E4 + G4 with -39¢ flat G4 reed pull under bellows load
  const triad = synthAcousticConcertina([{ midi: 60 }, { midi: 64, centsShift: -20 }, { midi: 67, centsShift: -39 }]);
  assert.deepEqual(
    detectPolyphonicReeds(triad, SAMPLE_RATE).map((r) => r.midi),
    [60, 64, 67],
  );

  // 6. 4-note voicing C4 + E4 + G4 + C5 with -39¢ flat G4
  const fourNote = synthAcousticConcertina([
    { midi: 60 },
    { midi: 64, centsShift: -20 },
    { midi: 67, centsShift: -39 },
    { midi: 72 },
  ]);
  assert.deepEqual(
    detectPolyphonicReeds(fourNote, SAMPLE_RATE).map((r) => r.midi),
    [60, 64, 67, 72],
  );
});
