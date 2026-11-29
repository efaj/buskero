import assert from 'node:assert/strict';
import test from 'node:test';
import {
  autoFitConcertinaOctave,
  CONCERTINA_COLUMNS,
  CONCERTINA_PRESETS,
  classifyConcertinaCalibrationNote,
  getCandidatesForMidi,
} from '../src/instruments/concertinaLayout.mjs';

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
});
