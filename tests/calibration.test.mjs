import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeAmbientBuffer,
  analyzeRecordedNoteBuffer,
  buildAndMergeCalibrationProfile,
  buildCalibrationSteps,
  computePianoLatencyOffsetMs,
  retargetSaxStepsForTransposition,
} from '../src/audio/calibrationEngine.mjs';
import { applyCalibrationToPitch, buildEffectiveMidiOffsets } from '../src/audio/pitchCalibration.mjs';
import { detectPitchYIN } from '../src/audio/pitchDetector.mjs';
import { detectPolyphonicReeds } from '../src/audio/polyphonicDetector.mjs';
import { GameEngine } from '../src/game/gameEngine.mjs';
import { getHighwayConfig as getPianoHighwayConfig } from '../src/instruments/piano.mjs';
import { createCalibrationScratchStore } from '../src/storage/calibrationScratchStore.mjs';
import { createLocalStore } from '../src/storage/localStore.mjs';

const SAMPLE_RATE = 48000;

function synthReedSamples(
  midi,
  { centsShift = 0, durationSec = 0.85, amplitude = 0.4, harmonics = [0.2, 0.25, 0.8, 0.5, 0.3] } = {},
) {
  const n = Math.floor(SAMPLE_RATE * durationSec);
  const buf = new Float32Array(n);
  const f0 = 440 * 2 ** ((midi - 69 + centsShift / 100) / 12);
  for (let i = 0; i < n; i += 1) {
    const t = i / SAMPLE_RATE;
    let val = 0;
    for (let h = 0; h < harmonics.length; h += 1) {
      val += harmonics[h] * Math.sin(2 * Math.PI * (h + 1) * f0 * t + h * 0.4);
    }
    buf[i] = amplitude * val;
  }
  return buf;
}

test('calibrationScratchStore saves temporary PCM snippets and purges to 0 bytes cleanly', async () => {
  const store = createCalibrationScratchStore();
  const samples = new Float32Array(4096);
  samples.fill(0.25);

  await store.putRecording({
    stepId: 'reed:home:R8:push',
    presetKey: 'concertina:30_cg_wheatstone',
    expectedMidi: 79,
    sampleRate: SAMPLE_RATE,
    samples,
  });

  const before = await store.getScratchSummary();
  assert.equal(before.count, 1);
  assert.equal(before.totalBytes, 4096 * 4);

  const rec = await store.getRecording('reed:home:R8:push');
  assert.equal(rec.expectedMidi, 79);
  assert.equal(rec.samples.length, 4096);

  await store.purgeAllRecordings();
  const after = await store.getScratchSummary();
  assert.equal(after.count, 0);
  assert.equal(after.totalBytes, 0);
  assert.equal(await store.getRecording('reed:home:R8:push'), null);
});

test('buildCalibrationSteps alternates Push/Pull per Concertina button, Strings, Sax sweep, and non-mic Piano flow', () => {
  // Concertina Home Row: Ambient + alternating L1 Push/Pull .. R10 Push/Pull = 21 steps
  const concSteps = buildCalibrationSteps('concertina', { concertinaPreset: '30_cg_wheatstone', rowId: 'home' });
  assert.equal(concSteps.length, 21);
  assert.equal(concSteps[0].kind, 'ambient');
  assert.equal(concSteps[1].reedKey, 'home:L1:push');
  assert.equal(concSteps[2].reedKey, 'home:L1:pull');
  assert.equal(concSteps[3].reedKey, 'home:L2:push');
  assert.equal(concSteps[4].reedKey, 'home:L2:pull');
  assert.equal(concSteps[19].reedKey, 'home:R10:push');
  assert.equal(concSteps[20].reedKey, 'home:R10:pull');
  for (let i = 0; i < 10; i += 1) {
    const pushStep = concSteps[1 + i * 2];
    const pullStep = concSteps[2 + i * 2];
    assert.equal(pushStep.direction, 'push');
    assert.equal(pullStep.direction, 'pull');
    assert.equal(pushStep.colId, pullStep.colId);
  }

  // Strings open strings match preset
  const violinSteps = buildCalibrationSteps('strings', { stringsPreset: 'violin_4' });
  assert.deepEqual(
    violinSteps.filter((s) => s.kind === 'note').map((s) => s.stringId),
    ['G', 'D', 'A', 'E'],
  );

  // Saxophone 5-note sweep retargets concert MIDIs on transposition auto-detect
  const altoSteps = buildCalibrationSteps('saxophone', { saxTransposition: 'alto_eb' });
  assert.equal(altoSteps.length, 6);
  assert.equal(altoSteps[1].expectedMidi, 62); // Written B4 = Concert D4
  const tenorSteps = retargetSaxStepsForTransposition(altoSteps, 'tenor_bb');
  assert.equal(tenorSteps[1].expectedMidi, 57); // Written B4 = Concert A3
  assert.equal(tenorSteps[4].writtenLabel, 'C#5');

  // Piano has zero mic steps: Lowest -> Highest -> Tap Latency
  const pianoSteps = buildCalibrationSteps('piano');
  assert.deepEqual(
    pianoSteps.map((s) => s.kind),
    ['midi_key', 'midi_key', 'tap_latency'],
  );
});

test('analyzeRecordedNoteBuffer accepts -51c detuned G5 reed, flags clipping without blocking, and rejects wrong reeds', () => {
  // 1. Simulate physical R8 Push G5 at 761.1 Hz (-51.3c flat)
  const flatG5 = synthReedSamples(79, { centsShift: -51 });
  const resFlat = analyzeRecordedNoteBuffer(flatG5, SAMPLE_RATE, 79);
  assert.equal(resFlat.accepted, true);
  assert.ok(Math.abs(resFlat.centsOff - -51) <= 2, `expected ~-51c, got ${resFlat.centsOff}`);
  assert.equal(resFlat.detunedWarning, true);
  assert.equal(resFlat.clipped, false);
  assert.ok(Array.isArray(resFlat.harmonicProfile));

  // 2. Hard-clipped C5 (8% clipped) still calibrates C5 cleanly while warning & excluding clipped windows from harmonicProfile
  const clippedC5 = synthReedSamples(72, { centsShift: -1, amplitude: 2.2 });
  for (let i = 0; i < clippedC5.length; i += 1) {
    clippedC5[i] = Math.max(-1, Math.min(1, clippedC5[i]));
  }
  const resClipped = analyzeRecordedNoteBuffer(clippedC5, SAMPLE_RATE, 72);
  assert.equal(resClipped.accepted, true);
  assert.ok(Math.abs(resClipped.centsOff) <= 3);
  assert.equal(resClipped.clipped, true);
  assert.equal(resClipped.harmonicProfile, null);

  // 3. Wrong bellows direction / wrong button (-200c -> F5 instead of G5) is rejected cleanly
  const wrongButton = synthReedSamples(77, { centsShift: 0 });
  const resWrong = analyzeRecordedNoteBuffer(wrongButton, SAMPLE_RATE, 79);
  assert.equal(resWrong.accepted, false);
  assert.equal(resWrong.reason, 'wrong_note');
  assert.equal(resWrong.heardMidi, 77);
});

test('Per-note Voronoi calibration + polyphonic clipping guard fix -51c G5 and clipped C5 cleanly', () => {
  const flatG5Buf = synthReedSamples(79, { centsShift: -51 });
  const r8Analysis = analyzeRecordedNoteBuffer(flatG5Buf, SAMPLE_RATE, 79);

  const profile = buildAndMergeCalibrationProfile({
    instrumentId: 'concertina',
    presetKey: 'concertina:30_cg_wheatstone',
    concertinaPreset: '30_cg_wheatstone',
    ambientResult: analyzeAmbientBuffer(new Float32Array(16384).fill(0.002)),
    noteResults: [
      {
        ...analyzeRecordedNoteBuffer(synthReedSamples(72, { centsShift: -1 }), SAMPLE_RATE, 72),
        expectedMidi: 72,
        reedKey: 'home:R6:push',
        label: 'Home R6 Push (C5)',
      },
      { ...r8Analysis, expectedMidi: 79, reedKey: 'home:R8:push', label: 'Home R8 Push (G5)' },
    ],
  });

  // Persist & reload via localStore to verify schema integrity
  const memStore = (() => {
    const m = new Map();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  })();
  const localStore = createLocalStore({ storage: memStore });
  localStore.saveCalibrationProfile('concertina:30_cg_wheatstone', profile);
  const reloaded = localStore.getCalibrationProfile('concertina:30_cg_wheatstone');
  assert.equal(reloaded.reedOffsetsCents['home:R8:push'], r8Analysis.centsOff);

  const offsets = buildEffectiveMidiOffsets(reloaded, reloaded.globalOffsetCents);
  const winFlatG5 = flatG5Buf.subarray(8192, 12288);
  const rawYin = detectPitchYIN(winFlatG5, SAMPLE_RATE, { rmsThreshold: 0.012, tuningOffsetCents: 0 });
  // Without Voronoi calibration, -51c rounds to F#5 (78)!
  assert.equal(rawYin.nearestMidi, 78);

  // With Voronoi per-reed calibration, 761.1 Hz maps cleanly to G5 (79) within +-2c
  const calYin = applyCalibrationToPitch(rawYin, offsets, reloaded.globalOffsetCents);
  assert.equal(calYin.nearestMidi, 79);
  assert.ok(Math.abs(calYin.centsOff) <= 2, `expected ~0c after calibration, got ${calYin.centsOff}`);

  // Neighbor F#5 (78 at ~740 Hz) still classifies accurately as F#5 (78)
  const fSharpBuf = synthReedSamples(78, { centsShift: 0 });
  const rawFSharp = detectPitchYIN(fSharpBuf.subarray(8192, 12288), SAMPLE_RATE, {
    rmsThreshold: 0.012,
    tuningOffsetCents: 0,
  });
  const calFSharp = applyCalibrationToPitch(rawFSharp, offsets, reloaded.globalOffsetCents);
  assert.equal(calFSharp.nearestMidi, 78);

  // Polyphonic detector also receives calibrated offsets and keeps -51c G5 as 79 + rejects C6+G6 on clipped C5
  const polyG5 = detectPolyphonicReeds(winFlatG5, SAMPLE_RATE, { midiOffsets: offsets, yinPitch: calYin });
  assert.deepEqual(
    polyG5.map((p) => p.midi),
    [79],
  );

  // Incremental merge adds Inner R6 Pull without wiping Home R6/R8 Push
  const merged = buildAndMergeCalibrationProfile({
    instrumentId: 'concertina',
    presetKey: 'concertina:30_cg_wheatstone',
    concertinaPreset: '30_cg_wheatstone',
    existingProfile: reloaded,
    noteResults: [{ accepted: true, expectedMidi: 78, centsOff: 4, reedKey: 'inner:R6:pull', clipped: false }],
  });
  assert.equal(merged.reedOffsetsCents['home:R6:push'], reloaded.reedOffsetsCents['home:R6:push']);
  assert.equal(merged.reedOffsetsCents['home:R8:push'], reloaded.reedOffsetsCents['home:R8:push']);
  assert.equal(merged.reedOffsetsCents['inner:R6:pull'], 4);
});

test('Strings piecewise curve, Piano range/latency calibration, and GameEngine duplicate-reed matching', () => {
  // Strings piecewise-linear interpolation between slipped G3 (+25c) and normal A4 (-5c)
  const stringsProfile = buildAndMergeCalibrationProfile({
    instrumentId: 'strings',
    presetKey: 'strings:violin_4',
    noteResults: [
      { accepted: true, expectedMidi: 55, stringId: 'G', centsOff: 25, clipped: false },
      { accepted: true, expectedMidi: 69, stringId: 'A', centsOff: -5, clipped: false },
    ],
  });
  assert.equal(stringsProfile.noteOffsetsCents[62], 10); // Exact midpoint between G3 (+25) and A4 (-5)

  // Piano range framing & latency calculation
  const pianoProfile = buildAndMergeCalibrationProfile({
    instrumentId: 'piano',
    presetKey: 'piano:default',
    pianoResult: {
      lowestMidi: 36,
      highestMidi: 96,
      tapDeltasMs: [44, 48, 52, 46, 120, 49], // median ~48ms -> -48ms latency offset
    },
  });
  assert.deepEqual(pianoProfile.pianoRange, { minKey: 36, maxKey: 96 });
  assert.equal(pianoProfile.latencyOffsetMs, computePianoLatencyOffsetMs([44, 48, 52, 46, 120, 49]));
  assert.ok(pianoProfile.latencyOffsetMs <= -46 && pianoProfile.latencyOffsetMs >= -50);

  const pianoCfg = getPianoHighwayConfig({
    pianoMinKey: pianoProfile.pianoRange.minKey,
    pianoMaxKey: pianoProfile.pianoRange.maxKey,
  });
  assert.equal(pianoCfg.minKey, 36);
  assert.equal(pianoCfg.maxKey, 96);

  // GameEngine uses reedKey-specific offset when provided
  const engine = new GameEngine({ instrumentId: 'concertina', mode: 'realtime' });
  engine.setCalibrationProfile({ reedOffsetsCents: { 'home:R8:push': -51 } });
  engine.loadChart(
    [
      {
        startTime: 1.0,
        endTime: 1.5,
        targetMidi: 79,
        reedKey: 'home:R8:push',
        noteName: 'G5',
        laneIndices: [7],
        color: '#ff6b2b',
      },
    ],
    2.5,
  );
  engine.songTime = 0.99;
  engine.isPlaying = true;
  engine.update(0.02, {
    pitch: {
      nearestMidi: 78, // Even if YIN uncalibrated rounded to 78, rawMidiFloat 78.49 matches calibrated reed center 78.49!
      centsOff: 49,
      rawMidiFloat: 78.49,
      confidence: 0.99,
    },
  });
  assert.equal(engine.notes[0].status, 'perfect');
});
