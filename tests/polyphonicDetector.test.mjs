import assert from 'node:assert/strict';
import test from 'node:test';
import { detectPitchYIN } from '../src/audio/pitchDetector.mjs';
import {
  createPolyphonicTracker,
  detectPolyphonicMultiRes,
  detectPolyphonicPitches,
  detectPolyphonicReeds,
} from '../src/audio/polyphonicDetector.mjs';
import { solveConcertinaSequence } from '../src/instruments/concertina.mjs';
import { autoFitConcertinaOctave, recommendSplitTracks } from '../src/instruments/concertinaLayout.mjs';
import { buildPolyphonicConstraintSpec } from '../src/instruments/polyphonicSpec.mjs';
import { SAMPLE_SONGS } from '../src/midi/sampleSongs.mjs';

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

test('detectPolyphonicReeds avoids YIN virtual-subharmonic lockouts and detects 30/30 Wellerman chords', () => {
  // 1. Live YIN on C4+G4 (locks onto virtual C3), G3+D5, C4+G5, and Violin A4+F#5 (locks onto virtual D3)
  for (const [mids, useFreeReed] of [
    [[60, 67], true],
    [[55, 74], true],
    [[60, 79], true],
    [[69, 78], false],
  ]) {
    const buf = useFreeReed ? synthAcousticConcertina(mids.map((midi) => ({ midi }))) : synthReedWaveform(mids);
    const yinPitch = detectPitchYIN(buf, SAMPLE_RATE);
    const detected = detectPolyphonicReeds(buf, SAMPLE_RATE, { yinPitch }).map((r) => r.midi);
    assert.deepEqual(detected, mids, `Expected ${mids.join(',')} with yinPitch, got ${detected.join(',')}`);
  }

  // 2. Full Wellerman two-hand Concertina chord sweep with live YIN pitch passed
  const parsed = SAMPLE_SONGS.find((s) => s.id === 'wellerman-shanty').parsed;
  const split = recommendSplitTracks(parsed, 'concertina', { concertinaPreset: '30_cg_wheatstone' });
  const notes = [
    ...parsed.tracks[split.upperTrackIndex].notes.map((n) => ({ ...n, handRole: 'rh' })),
    ...parsed.tracks[split.lowerTrackIndex].notes.map((n) => ({ ...n, handRole: 'lh' })),
  ].sort((a, b) => a.startTime - b.startTime);
  const shift = autoFitConcertinaOctave(notes, '30_cg_wheatstone');
  const { mappedNotes } = solveConcertinaSequence(
    notes.map((n) => ({ ...n, midi: n.midi + shift * 12 })),
    { concertinaPreset: '30_cg_wheatstone', polyphonyMode: 'polyphonic_experimental' },
  );

  const groups = [];
  for (const n of mappedNotes) {
    if (n.unscored) continue;
    const last = groups[groups.length - 1];
    if (last && Math.abs(n.startTime - last[0].startTime) <= 0.035) last.push(n);
    else groups.push([n]);
  }

  let chordCount = 0;
  for (const g of groups) {
    if (g.length < 2) continue;
    chordCount += 1;
    const mids = Array.from(new Set(g.map((n) => n.targetMidi))).toSorted((a, b) => a - b);
    const buf = synthAcousticConcertina(mids.map((midi) => ({ midi })));
    const yinPitch = detectPitchYIN(buf, SAMPLE_RATE);
    const detected = detectPolyphonicReeds(buf, SAMPLE_RATE, { yinPitch }).map((r) => r.midi);
    assert.deepEqual(detected, mids, `Wellerman chord [${mids.join(',')}] mismatch: got [${detected.join(',')}]`);
  }
  assert.ok(chordCount >= 30);
});

test('buildPolyphonicConstraintSpec enforces flexible preset constraints, disable toggle, per-reed centers, and Strings double stops', () => {
  // 1. Concertina 20_cg rejects Outer-row accidentals C#4+Bb4 (61, 70) when constrained, accepts when unconstrained
  const accBuf = synthAcousticConcertina([{ midi: 61 }, { midi: 70 }]);
  const constrained20 = buildPolyphonicConstraintSpec({
    instrumentId: 'concertina',
    concertinaPreset: '20_cg',
    presetConstraintsEnabled: true,
  });
  assert.deepEqual(detectPolyphonicPitches(accBuf, SAMPLE_RATE, { constraintSpec: constrained20 }), []);

  const unconstrained = buildPolyphonicConstraintSpec({
    instrumentId: 'concertina',
    concertinaPreset: '20_cg',
    presetConstraintsEnabled: false,
  });
  assert.deepEqual(
    detectPolyphonicPitches(accBuf, SAMPLE_RATE, { constraintSpec: unconstrained }).map((r) => r.midi),
    [61, 70],
  );

  // 2. Per-reed duplicate calibration: Home R8 Push G5 (79) detuned -51c while Inner R6 Push G5 (79) is 0c
  const concDupSpec = buildPolyphonicConstraintSpec({
    instrumentId: 'concertina',
    concertinaPreset: '30_cg_wheatstone',
    presetConstraintsEnabled: true,
    calibrationProfile: {
      instrumentId: 'concertina',
      globalOffsetCents: 0,
      reedOffsetsCents: {
        'home:R8:push': -51,
        'inner:R6:push': 0,
      },
    },
  });
  const detunedPushChord = synthAcousticConcertina([{ midi: 60 }, { midi: 79, centsShift: -51 }]);
  const detunedDetected = detectPolyphonicPitches(detunedPushChord, SAMPLE_RATE, { constraintSpec: concDupSpec });
  assert.deepEqual(
    detunedDetected.map((r) => r.midi),
    [60, 79],
  );
  assert.ok(detunedDetected[1].reedKeys.includes('home:R8:push'));

  // 3. Strings double stops: G3+C4 (55, 60) impossible on violin_4 (both on G string), valid on violin_5 (C+G) or unconstrained
  const g3c4Buf = synthReedWaveform([55, 60]);
  const violin4Spec = buildPolyphonicConstraintSpec({
    instrumentId: 'strings',
    stringsPreset: 'violin_4',
    presetConstraintsEnabled: true,
  });
  const violin5Spec = buildPolyphonicConstraintSpec({
    instrumentId: 'strings',
    stringsPreset: 'violin_5',
    presetConstraintsEnabled: true,
  });
  const violinFreeSpec = buildPolyphonicConstraintSpec({
    instrumentId: 'strings',
    stringsPreset: 'violin_4',
    presetConstraintsEnabled: false,
  });

  const v4G3C4 = detectPolyphonicPitches(g3c4Buf, SAMPLE_RATE, { constraintSpec: violin4Spec }).map((r) => r.midi);
  assert.ok(
    !(v4G3C4.includes(55) && v4G3C4.includes(60)),
    'violin_4 must not report two simultaneous notes on G string',
  );
  assert.deepEqual(
    detectPolyphonicPitches(g3c4Buf, SAMPLE_RATE, { constraintSpec: violin5Spec }).map((r) => r.midi),
    [55, 60],
  );
  assert.deepEqual(
    detectPolyphonicPitches(g3c4Buf, SAMPLE_RATE, { constraintSpec: violinFreeSpec }).map((r) => r.midi),
    [55, 60],
  );

  // Valid violin_4 double stop D4 + B4 (62, 71) detects cleanly
  const d4b4Buf = synthReedWaveform([62, 71]);
  assert.deepEqual(
    detectPolyphonicPitches(d4b4Buf, SAMPLE_RATE, { constraintSpec: violin4Spec }).map((r) => r.midi),
    [62, 71],
  );
});

test('detectPolyphonicMultiRes drops released notes quickly and createPolyphonicTracker suppresses 1-hop ghosts', () => {
  // Long 8192 window with continuous phase: first 4096 samples hold C4+G4+E5 (60,67,76),
  // final 4096 samples release E5 and hold C4+G4 (60,67) cleanly.
  const longBuf = new Float32Array(8192);
  const scale = 0.65 / 3;
  for (const [vIdx, midi, endSample] of [
    [0, 60, 8192],
    [1, 67, 8192],
    [2, 76, 4096],
  ]) {
    const f0 = 440 * 2 ** ((midi - 69) / 12);
    const phaseBase = vIdx * 0.61;
    for (let i = 0; i < endSample; i += 1) {
      const t = i / SAMPLE_RATE;
      let sample = 0;
      for (let h = 0; h < CONCERTINA_FORMANT_PROFILE.length; h += 1) {
        sample += CONCERTINA_FORMANT_PROFILE[h] * Math.sin(2 * Math.PI * (h + 1) * f0 * t + phaseBase * (h + 1));
      }
      longBuf[i] += scale * sample;
    }
  }
  const shortBuf = longBuf.subarray(6144, 8192);

  const multiRes = detectPolyphonicMultiRes(longBuf, shortBuf, SAMPLE_RATE);
  assert.deepEqual(
    multiRes.map((r) => r.midi),
    [60, 67],
  );

  // Temporal 2-of-3 tracker tests
  const tracker = createPolyphonicTracker();
  const c4 = { midi: 60, confidence: 0.92 };
  const g5Ghost = { midi: 79, confidence: 0.7 };
  const e4 = { midi: 64, confidence: 0.74 };

  // Hop 1: strong C4 emits immediately (>=0.86), 1-hop weak ghost does not
  assert.deepEqual(
    tracker.update([c4, g5Ghost], 0.1).map((n) => n.midi),
    [60],
  );
  // Hop 2: C4 + E4 (seen 1st time) -> E4 waits 1 hop for 2-of-3 confirmation; ghost dropped cleanly
  assert.deepEqual(
    tracker.update([c4, e4], 0.1).map((n) => n.midi),
    [60],
  );
  // Hop 3: E4 confirmed on 2nd hop!
  assert.deepEqual(
    tracker.update([c4, e4], 0.1).map((n) => n.midi),
    [60, 64],
  );
  // Hop 4: 1-frame beating dropout on E4 bridges cleanly from history
  assert.deepEqual(
    tracker.update([c4], 0.095).map((n) => n.midi),
    [60, 64],
  );
  // Hop 5: 2nd missed hop drops E4
  assert.deepEqual(
    tracker.update([c4], 0.095).map((n) => n.midi),
    [60],
  );
});

test('detectPolyphonicPitches resists out-of-group overtone hijacks and hard-clipped free-reed distortion', () => {
  function synthClippedConcertina(voices, gain = 2.6) {
    const buf = synthAcousticConcertina(voices, { durationSamples: 8192 });
    for (let i = 0; i < buf.length; i += 1) {
      buf[i] = Math.max(-1, Math.min(1, buf[i] * gain));
    }
    return buf;
  }

  const wheatstone = buildPolyphonicConstraintSpec({
    instrumentId: 'concertina',
    concertinaPreset: '30_cg_wheatstone',
    presetConstraintsEnabled: true,
  });

  // 1. Solo E4 (64, only on Push) sagged -54c: Pull group contains E5(76)+B5(83) and must NOT hijack Push E4
  const flatE4 = synthClippedConcertina([{ midi: 64, centsShift: -54 }]);
  const yinE4 = detectPitchYIN(flatE4.subarray(4096), SAMPLE_RATE);
  const resE4 = detectPolyphonicPitches(flatE4, SAMPLE_RATE, { constraintSpec: wheatstone, yinPitch: yinE4 });
  assert.deepEqual(
    resE4.map((r) => r.midi),
    [64],
  );
  assert.equal(resE4[0].groupId, 'push');
  assert.equal(resE4[0].clipped, true);

  // 2. Clipped solo F4 (65, Pull) must NOT promote 3*f0 (C6=84) to a phantom second note
  const clippedF4 = synthClippedConcertina([{ midi: 65, centsShift: -15 }]);
  const yinF4 = detectPitchYIN(clippedF4.subarray(4096), SAMPLE_RATE);
  const resF4 = detectPolyphonicPitches(clippedF4, SAMPLE_RATE, { constraintSpec: wheatstone, yinPitch: yinF4 });
  assert.deepEqual(
    resF4.map((r) => r.midi),
    [65],
  );

  // 3. Asymmetric Push octave B3 (-40c) + B4 (+18c) recovers both octave voices under hard clipping
  const asymOctave = synthClippedConcertina([
    { midi: 59, centsShift: -40 },
    { midi: 71, centsShift: 18 },
  ]);
  const yinOct = detectPitchYIN(asymOctave.subarray(4096), SAMPLE_RATE);
  const resOct = detectPolyphonicPitches(asymOctave, SAMPLE_RATE, { constraintSpec: wheatstone, yinPitch: yinOct });
  assert.deepEqual(
    resOct.map((r) => r.midi),
    [59, 71],
  );

  // 4. Clipped D minor Pull triad D4 (-22c) + F4 (-8c) + A4 (-2c) resists F3 difference tone & C6 overtone
  const dmTriad = synthClippedConcertina([
    { midi: 62, centsShift: -22 },
    { midi: 65, centsShift: -8 },
    { midi: 69, centsShift: -2 },
  ]);
  const yinDm = detectPitchYIN(dmTriad.subarray(4096), SAMPLE_RATE);
  const resDm = detectPolyphonicPitches(dmTriad, SAMPLE_RATE, { constraintSpec: wheatstone, yinPitch: yinDm });
  assert.deepEqual(
    resDm.map((r) => r.midi),
    [62, 65, 69],
  );

  // 5. Hard-clipped L2+R6 octave B3 (-35c) + B4 (+4c) with attenuated B4 h1 and high-confidence YIN = B3
  const l2r6Octave = synthClippedConcertina(
    [
      { midi: 59, centsShift: -35, profile: [0.22, 0.14, 0.65, 0.25, 0.22, 0.15, 0.12] },
      { midi: 71, centsShift: 4, profile: [0.05, 0.42, 0.34, 0.12, 0.44, 0.08, 0.09] },
    ],
    2.8,
  );
  const resL2R6 = detectPolyphonicPitches(l2r6Octave, SAMPLE_RATE, {
    constraintSpec: wheatstone,
    yinPitch: { nearestMidi: 59, confidence: 0.97 },
  });
  assert.deepEqual(
    resL2R6.map((r) => r.midi),
    [59, 71],
  );
  const multiL2R6 = detectPolyphonicMultiRes(l2r6Octave, l2r6Octave.subarray(6144), SAMPLE_RATE, {
    constraintSpec: wheatstone,
    yinPitch: { nearestMidi: 59, confidence: 0.97 },
  });
  assert.deepEqual(
    multiL2R6.map((r) => r.midi),
    [59, 71],
  );

  // 6. Clipped weak-h1 / dominant-(h2+h3) solo C5 (72) and D4+F4+A4 resist C6+G6 / F5+C6+E6 harmonic hijacks
  const weakH1Profile = [0.035, 0.18, 0.58, 0.12, 0.08, 0.05];
  const weakC5 = synthClippedConcertina([{ midi: 72, centsShift: -10, profile: weakH1Profile }], 2.4);
  const resWeakC5 = detectPolyphonicPitches(weakC5, SAMPLE_RATE, { constraintSpec: wheatstone });
  assert.deepEqual(
    resWeakC5.map((r) => r.midi),
    [72],
  );

  const weakDm = synthClippedConcertina(
    [
      { midi: 62, centsShift: -21, profile: [0.1, 0.07, 0.36, 0.18, 0.09, 0.05] },
      { midi: 65, centsShift: -4, profile: weakH1Profile },
      { midi: 69, centsShift: -2, profile: weakH1Profile },
    ],
    2.2,
  );
  const resWeakDm = detectPolyphonicPitches(weakDm, SAMPLE_RATE, { constraintSpec: wheatstone });
  assert.deepEqual(
    resWeakDm.map((r) => r.midi),
    [62, 65, 69],
  );
});
