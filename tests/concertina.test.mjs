import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getHighwayConfig,
  mapNoteToHighway,
  mapSequenceToHighway,
  solveConcertinaSequence,
} from '../src/instruments/concertina.mjs';
import {
  autoFitConcertinaOctave,
  CONCERTINA_COLUMNS,
  CONCERTINA_PRESETS,
  classifyConcertinaCalibrationNote,
  getCandidatesForMidi,
  recommendSplitTracks,
} from '../src/instruments/concertinaLayout.mjs';
import { SAMPLE_SONGS } from '../src/midi/sampleSongs.mjs';

test('Concertina 60-reed tables match authoritative Wheatstone C/G, Jeffries C/G, G/D Wheatstone, and 20-Button C/G layouts', () => {
  assert.equal(CONCERTINA_COLUMNS.length, 10);
  assert.equal(CONCERTINA_COLUMNS[0].widthWeight, 0.8);
  assert.equal(CONCERTINA_COLUMNS[9].widthWeight, 0.8);

  const wCG = CONCERTINA_PRESETS['30_cg_wheatstone'];
  assert.equal(wCG.rowCount, 3);
  assert.deepEqual(
    wCG.rows.map((r) => r.id),
    ['inner', 'home', 'outer'],
  );
  // L1 inner Push=B3(59), Pull=A3(57)
  assert.equal(wCG.rows[0].push[0], 59);
  assert.equal(wCG.rows[0].pull[0], 57);
  // Home R6 Push=C5(72)
  assert.equal(wCG.rows[1].push[5], 72);
  // Exact 60 reeds verified on Wheatstone C/G
  assert.deepEqual([...wCG.rows[0].push], [59, 62, 67, 71, 74, 79, 83, 86, 91, 95]);
  assert.deepEqual([...wCG.rows[0].pull], [57, 66, 69, 72, 76, 78, 81, 84, 88, 90]);
  assert.deepEqual([...wCG.rows[1].push], [48, 55, 60, 64, 67, 72, 76, 79, 84, 88]);
  assert.deepEqual([...wCG.rows[1].pull], [55, 59, 62, 65, 69, 71, 74, 77, 81, 83]);
  assert.deepEqual([...wCG.rows[2].push], [52, 57, 61, 69, 68, 73, 81, 80, 85, 93]);
  assert.deepEqual([...wCG.rows[2].pull], [53, 58, 63, 67, 70, 75, 79, 82, 87, 89]);

  // Jeffries C/G: identical LH + 6 exact RH diffs (R6..R10 outer + R10 inner Push)
  const jCG = CONCERTINA_PRESETS['30_cg_jeffries'];
  assert.deepEqual([...jCG.rows[0].push], [59, 62, 67, 71, 74, 79, 83, 86, 91, 89]);
  assert.deepEqual([...jCG.rows[0].pull], [...wCG.rows[0].pull]);
  assert.deepEqual([...jCG.rows[2].push], [52, 57, 61, 69, 68, 75, 73, 80, 85, 81]);
  assert.deepEqual([...jCG.rows[2].pull], [53, 58, 63, 67, 70, 73, 75, 79, 82, 86]);

  // 30-Button G/D Wheatstone = exact -5 semitones on every reed
  const wGD = CONCERTINA_PRESETS['30_gd_wheatstone'];
  assert.equal(wGD.calibrationRef.midi, 67);
  assert.equal(wGD.calibrationRef.noteName, 'G4');
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 10; c += 1) {
      assert.equal(wGD.rows[r].push[c], wCG.rows[r].push[c] - 5);
      assert.equal(wGD.rows[r].pull[c], wCG.rows[r].pull[c] - 5);
    }
  }
  assert.equal(wGD.rows[0].push[0], 54); // F#3
  assert.equal(wGD.rows[0].pull[0], 52); // E3

  // 20-Button C/G omits outer row (rowCount === 2)
  const b20 = CONCERTINA_PRESETS['20_cg'];
  assert.equal(b20.rowCount, 2);
  assert.deepEqual(
    b20.rows.map((r) => r.id),
    ['inner', 'home'],
  );
  // Accidental C#4 (61) does not exist in 20_cg exact buttons -> fallback preserves targetMidi
  const acc20 = getCandidatesForMidi('20_cg', 61);
  assert.ok(acc20.length > 0);
  assert.equal(acc20[0].exact, false);
  const mappedAcc = mapNoteToHighway(61, { concertinaPreset: '20_cg' });
  assert.equal(mappedAcc.targetMidi, 61);
});

test('Viterbi DP solver distinguishes Beginner Home Rows First vs Trad Flow smooth bellows and emits [AIR] cues', () => {
  // Rapid eighth-note phrase using A4(69), G4(67), F#4(66), G4(67), E5(76), D5(74)
  // Notice G4 exists on Home Push (R8) / Inner Push (L3) / Outer Pull (L4);
  // A4 exists on Outer Push (L4) and Home Pull (L5); E5 is Home Push (R7) / Inner Pull (L5); D5 is Home Pull (R7) / Inner Push (L5)
  const phrase = [
    { midi: 76, startTime: 0.0, endTime: 0.2, duration: 0.2 }, // E5
    { midi: 74, startTime: 0.2, endTime: 0.4, duration: 0.2 }, // D5 (Inner Push L5 avoids Pull flip if staying Push)
    { midi: 71, startTime: 0.4, endTime: 0.6, duration: 0.2 }, // B4
    { midi: 67, startTime: 0.6, endTime: 0.8, duration: 0.2 }, // G4
    { midi: 79, startTime: 0.8, endTime: 1.0, duration: 0.2 }, // G5 (Home Push R8 OR Outer Pull R7)
    { midi: 74, startTime: 1.0, endTime: 1.2, duration: 0.2 }, // D5
  ];

  const beginner = solveConcertinaSequence(phrase, {
    concertinaPreset: '30_cg_wheatstone',
    solverMode: 'beginner',
  });
  const tradFlow = solveConcertinaSequence(phrase, {
    concertinaPreset: '30_cg_wheatstone',
    solverMode: 'trad_flow',
  });

  assert.equal(beginner.mappedNotes.length, phrase.length);
  assert.equal(tradFlow.mappedNotes.length, phrase.length);

  // Beginner prefers inner/home rows cleanly whenever available (zero outer row overrides when avoidable)
  const beginnerOuterCount = beginner.mappedNotes.filter((n) => n.rowId === 'outer').length;
  assert.equal(beginnerOuterCount, 0);

  // Count rapid flips in Trad Flow on a classic fast pull/push trap: F5(77)->G5(79)->A5(81)->G5(79)->F5(77)
  // Home G5=Push, Outer G5=Pull -> Beginner flips Pull->Push->Pull->Push->Pull, whereas Trad Flow holds Pull using R7 Outer G5!
  const pullTrap = [
    { midi: 77, startTime: 0.0, endTime: 0.18, duration: 0.18 }, // F5 (Home Pull R8)
    { midi: 79, startTime: 0.18, endTime: 0.36, duration: 0.18 }, // G5 (Outer Pull R7 or Home Push R8)
    { midi: 81, startTime: 0.36, endTime: 0.54, duration: 0.18 }, // A5 (Home Pull R9)
    { midi: 79, startTime: 0.54, endTime: 0.72, duration: 0.18 }, // G5
    { midi: 77, startTime: 0.72, endTime: 0.9, duration: 0.18 }, // F5
  ];
  const trapBeginner = solveConcertinaSequence(pullTrap, {
    concertinaPreset: '30_cg_wheatstone',
    solverMode: 'beginner',
  });
  const trapTrad = solveConcertinaSequence(pullTrap, { concertinaPreset: '30_cg_wheatstone', solverMode: 'trad_flow' });

  const countFlips = (notes) =>
    notes.reduce((acc, n, i) => (i > 0 && n.direction !== notes[i - 1].direction ? acc + 1 : acc), 0);
  assert.ok(countFlips(trapBeginner.mappedNotes) >= 4, 'beginner accepts flips to stay on home row');
  assert.equal(countFlips(trapTrad.mappedNotes), 0, 'trad_flow holds PULL continuously via outer R7 G5');
  assert.equal(trapTrad.mappedNotes[1].rowId, 'outer');
  assert.equal(trapTrad.mappedNotes[1].direction, 'pull');

  // Long unidirectional Pull run triggers [AIR] Close valve cue before exhaustion
  const longPullRun = [];
  for (let i = 0; i < 12; i += 1) {
    const start = i * 0.45 + (i >= 6 ? 0.15 : 0); // Phrase rest gap right before note 6
    longPullRun.push({
      midi: i % 2 === 0 ? 77 : 74, // F5 / D5 (only Pull on RH Home row)
      startTime: start,
      endTime: start + 0.36,
      duration: 0.36,
    });
  }
  const { mappedNotes, config } = mapSequenceToHighway(longPullRun, {
    concertinaPreset: '30_cg_wheatstone',
    solverMode: 'beginner',
  });
  assert.equal(mappedNotes.length, 12);
  assert.ok(config.airCues.length >= 1, 'must emit [AIR] valve cue on long pull run');
  assert.equal(config.airCues[0].action, 'vent');
  assert.equal(config.airCues[0].label, '[AIR] Close');
  assert.ok(config.bellowsZones.length >= 1);
});

test('Concertina polyphony supports Monophonic Melody vs Melody + Visual LH Guides with same-direction tie-bars', () => {
  const chordTrack = [
    { midi: 72, startTime: 0.0, endTime: 0.5, duration: 0.5 }, // C5 (melody)
    { midi: 60, startTime: 0.01, endTime: 0.5, duration: 0.49 }, // C4 (LH chord)
    { midi: 48, startTime: 0.0, endTime: 0.5, duration: 0.5 }, // C3 (LH bass)
  ];

  const mono = solveConcertinaSequence(chordTrack, {
    concertinaPreset: '30_cg_wheatstone',
    polyphonyMode: 'monophonic',
  });
  assert.equal(mono.mappedNotes.length, 1);
  assert.equal(mono.mappedNotes[0].targetMidi, 72);
  assert.equal(mono.mappedNotes[0].unscored, false);

  const guided = solveConcertinaSequence(chordTrack, {
    concertinaPreset: '30_cg_wheatstone',
    polyphonyMode: 'accompaniment_guides',
  });
  assert.equal(guided.mappedNotes.length, 3);
  const primary = guided.mappedNotes[0];
  assert.equal(primary.targetMidi, 72);
  assert.equal(primary.unscored, false);
  assert.ok(primary.chordGroupId);

  for (const guide of guided.mappedNotes.slice(1)) {
    assert.equal(guide.unscored, true);
    assert.equal(guide.isGuide, true);
    assert.equal(guide.direction, primary.direction, 'chord guides must share bellows direction');
    assert.equal(guide.chordGroupId, primary.chordGroupId);
  }
});

test('autoFitConcertinaOctave, calibration classifier, and waitPrompt match preset specifications', () => {
  const lowMelody = [
    { midi: 48, startTime: 0, duration: 0.4 },
    { midi: 52, startTime: 0.4, duration: 0.4 },
    { midi: 55, startTime: 0.8, duration: 0.4 },
  ];
  assert.equal(autoFitConcertinaOctave(lowMelody, '30_cg_wheatstone'), 1);

  // Vintage heritage A=442 Hz (+8 cents sharp on Home R6 Push C5=72)
  const calCG = classifyConcertinaCalibrationNote(72.08, '30_cg_wheatstone');
  assert.equal(calCG.matchedReference, true);
  assert.equal(calCG.expectedMidi, 72);
  assert.equal(calCG.expectedNoteName, 'C5');
  assert.equal(calCG.tuningOffsetCents, 8);
  assert.ok(calCG.estimatedA4Hz >= 441.5 && calCG.estimatedA4Hz <= 442.5);

  // Wrong button played (D4 = 62 instead of C5 = 72)
  const badCal = classifyConcertinaCalibrationNote(62.0, '30_cg_wheatstone');
  assert.equal(badCal.matchedReference, false);

  // 30_gd_wheatstone expects Home R6 Push G4 = 67
  const calGD = classifyConcertinaCalibrationNote(66.92, '30_gd_wheatstone');
  assert.equal(calGD.matchedReference, true);
  assert.equal(calGD.expectedMidi, 67);
  assert.equal(calGD.expectedNoteName, 'G4');
  assert.equal(calGD.tuningOffsetCents, -8);

  const cfg20 = getHighwayConfig({ concertinaPreset: '20_cg' });
  assert.equal(cfg20.rowCount, 2);
  assert.equal(cfg20.centerGapBeforeLane, 5);
  const noteC5 = mapNoteToHighway(72, { concertinaPreset: '30_cg_wheatstone' });
  assert.match(noteC5.waitPrompt, /^PUSH • R6 Home \(C5\)$/);
});

test('Split LH/RH solver enforces hand isolation, shared Push/Pull tuples, same-column multi-rung merge, and Wellerman auto-partition', () => {
  // 1. Hand constraint forces LH (L1..L5, col 0..4) vs RH (R6..R10, col 5..9)
  const lhC5 = getCandidatesForMidi('20_cg', 72, { hand: 'lh' });
  assert.ok(lhC5.length > 0 && lhC5.every((c) => c.hand === 'lh' && c.colIndex <= 4));
  const rhC5 = getCandidatesForMidi('20_cg', 72, { hand: 'rh' });
  assert.ok(rhC5.length > 0 && rhC5.every((c) => c.hand === 'rh' && c.colIndex >= 5));

  // 2. Joint autoFitConcertinaOctave lifts 8va two-track arrangement (+1 oct) onto 20_cg exact buttons
  const eightVaSplit = [
    { midi: 71, handRole: 'rh' }, // B4 -> B5 (83)
    { midi: 64, handRole: 'rh' }, // E4 -> E5 (76)
    { midi: 47, handRole: 'lh' }, // B2 -> B3 (59)
    { midi: 52, handRole: 'lh' }, // E3 -> E4 (64)
  ];
  assert.equal(autoFitConcertinaOctave(eightVaSplit, '20_cg'), 1);

  // 3. Same-column cross-row chord (LH L4 Inner F4=65? Wait: Pull F4=65 is L4 Home, C5=72 is L4 Inner!)
  // Consolidates onto one shared hurdle card with activeRowIndices: [0, 1]
  const multiRungChord = [
    { midi: 72, startTime: 0.0, endTime: 0.4, duration: 0.4, handRole: 'lh' }, // C5 (L4 Inner Pull = 72)
    { midi: 65, startTime: 0.0, endTime: 0.4, duration: 0.4, handRole: 'lh' }, // F4 (L4 Home Pull = 65)
    { midi: 77, startTime: 0.0, endTime: 0.4, duration: 0.4, handRole: 'rh' }, // F5 (R8 Home Pull = 77)
  ];
  const polySolved = solveConcertinaSequence(multiRungChord, {
    concertinaPreset: '20_cg',
    polyphonyMode: 'polyphonic_experimental',
  });
  assert.equal(polySolved.mappedNotes.length, 3);
  assert.ok(polySolved.mappedNotes.every((n) => n.direction === 'pull' && n.unscored === false));
  const mergedCard = polySolved.mappedNotes.find((n) => n.colId === 'L4' && !n.mergedIntoColumnCard);
  const mergedDup = polySolved.mappedNotes.find((n) => n.colId === 'L4' && n.mergedIntoColumnCard);
  assert.ok(mergedCard && mergedDup);
  assert.deepEqual(mergedCard.activeRowIndices, [0, 1]);
  assert.match(mergedCard.waitPrompt, /Inner\+Home/);

  // 4. Built-in Wellerman auto-partitions cleanly for Concertina (shift 0, 100% 20_cg exact) & Piano
  const wellerman = SAMPLE_SONGS.find((s) => s.id === 'wellerman-shanty');
  const recConcertina = recommendSplitTracks(wellerman.parsed, 'concertina', { concertinaPreset: '20_cg' });
  assert.equal(recConcertina.canAutoSplit, true);
  assert.equal(recConcertina.upperTrackIndex, 0);
  assert.equal(recConcertina.lowerTrackIndex, 1);
  assert.equal(recConcertina.suggestedOctaveShift, 0);

  const recPiano = recommendSplitTracks(wellerman.parsed, 'piano');
  assert.equal(recPiano.canAutoSplit, true);
  assert.equal(recPiano.upperTrackIndex, 0);
  assert.equal(recPiano.lowerTrackIndex, 1);
});
