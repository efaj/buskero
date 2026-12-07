import assert from 'node:assert/strict';
import test from 'node:test';
import { GameEngine } from '../src/game/gameEngine.mjs';

function makeChart(items) {
  return items.map(([targetMidi, startTime, duration = 0.4]) => ({
    targetMidi,
    midi: targetMidi,
    startTime,
    endTime: startTime + duration,
    duration,
    laneIndices: [0],
    primaryLane: 0,
    color: '#38bdf8',
    shape: 'circle',
    badgeText: 'A',
    noteName: `M${targetMidi}`,
  }));
}

test('Real-Time mode handles tempo scaling and Perfect/Good/Miss judgments', () => {
  const engine = new GameEngine({ instrumentId: 'strings', mode: 'realtime' });
  engine.loadChart(
    makeChart([
      [69, 1.0],
      [71, 2.0],
      [73, 3.0],
    ]),
    4.0,
  );
  engine.setTempoScale(0.5); // Half speed
  engine.songTime = 0.96;
  engine.isPlaying = true;

  // Advance 0.08s wall time -> 0.04s song time -> songTime = 1.00 (right on note 0!)
  engine.update(0.08, {
    pitch: { nearestMidi: 69, centsOff: 5, confidence: 0.95 },
  });
  assert.equal(engine.notes[0].status, 'perfect');
  assert.equal(engine.counts.perfect, 1);
  assert.equal(engine.combo, 1);

  // Skip ahead near note 1 (at 2.10s, +100ms late with 40c intonation -> Good)
  engine.songTime = 2.08;
  engine.update(0.04, {
    pitch: { nearestMidi: 71, centsOff: 40, confidence: 0.9 },
  });
  assert.equal(engine.notes[1].status, 'good');
  assert.equal(engine.counts.good, 1);

  // Let note 2 pass beyond goodWindowSec -> Miss
  engine.songTime = 3.2;
  engine.update(0.05, {});
  assert.equal(engine.notes[2].status, 'miss');
  assert.equal(engine.counts.miss, 1);
  assert.equal(engine.combo, 0);
});

test('Wait mode pauses at note, ignores wrong pitch & <75ms transient blip, advances on sustained pitch', () => {
  const engine = new GameEngine({ instrumentId: 'saxophone', mode: 'wait' });
  engine.loadChart(
    makeChart([
      [60, 0.5],
      [62, 1.5],
    ]),
    2.5,
  );
  engine.songTime = 0.45;
  engine.isPlaying = true;

  // Step past 0.5 -> clamps at 0.5 and enters waiting state
  engine.update(0.1, {});
  assert.equal(engine.isWaiting, true);
  assert.equal(engine.songTime, 0.5);

  // Wrong pitch does not advance
  engine.update(0.1, { pitch: { nearestMidi: 61, centsOff: 0, confidence: 0.9 } });
  assert.equal(engine.isWaiting, true);
  assert.equal(engine.notes[0].status, 'pending');

  // Short 40ms transient blip does not advance yet
  engine.update(0.04, { pitch: { nearestMidi: 60, centsOff: 5, confidence: 0.9 } });
  assert.equal(engine.isWaiting, true);
  assert.equal(engine.notes[0].status, 'pending');

  // Hold another 40ms (total 80ms >= 75ms) -> hits note 0 and resumes!
  engine.update(0.04, { pitch: { nearestMidi: 60, centsOff: 5, confidence: 0.9 } });
  assert.equal(engine.notes[0].status, 'perfect');
  assert.equal(engine.isWaiting, false);
});

test('Wait mode supports polyphonic MIDI chords on Piano', () => {
  const engine = new GameEngine({ instrumentId: 'piano', mode: 'wait' });
  engine.loadChart(
    makeChart([
      [60, 1.0],
      [64, 1.0],
      [67, 1.0],
    ]),
    2.0,
  );
  engine.songTime = 0.98;
  engine.isPlaying = true;

  // Clamp at chord timestamp 1.0
  engine.update(0.05, { activeMidiKeys: new Set([60, 64]) });
  assert.equal(engine.isWaiting, true);
  assert.equal(engine.notes[0].status, 'pending');

  // Completing the third chord note (67) clears all 3 notes together
  engine.update(0.02, { activeMidiKeys: new Set([60, 64, 67]) });
  assert.equal(engine.isWaiting, false);
  assert.equal(engine.notes[0].status, 'perfect');
  assert.equal(engine.notes[1].status, 'perfect');
  assert.equal(engine.notes[2].status, 'perfect');
});

test('A-B Loop wraps songTime at loopEndSec, resets looped notes, and preserves combo', () => {
  const engine = new GameEngine({ instrumentId: 'saxophone', mode: 'realtime' });
  engine.loadChart(
    makeChart([
      [60, 1.0],
      [62, 1.5],
      [64, 3.0],
    ]),
    4.0,
  );
  engine.setLoopRange(0.8, 2.0);
  engine.songTime = 0.96;
  engine.isPlaying = true;

  // Hit note 0 at t=1.0
  engine.update(0.05, { pitch: { nearestMidi: 60, centsOff: 0, confidence: 0.95 } });
  assert.equal(engine.notes[0].status, 'perfect');
  assert.equal(engine.combo, 1);

  // Hit note 1 at t=1.5
  engine.songTime = 1.48;
  engine.update(0.03, { pitch: { nearestMidi: 62, centsOff: 0, confidence: 0.95 } });
  assert.equal(engine.notes[1].status, 'perfect');
  assert.equal(engine.combo, 2);

  // Advance past loopEndSec (2.0) -> wraps back to 0.8 and resets note 0 & 1 while keeping combo
  engine.songTime = 1.96;
  const snap = engine.update(0.08, {});
  assert.equal(snap.didLoopWrap, true);
  assert.equal(snap.loopCount, 1);
  assert.ok(Math.abs(snap.songTime - 0.8) < 0.001);
  assert.equal(engine.notes[0].status, 'pending');
  assert.equal(engine.notes[1].status, 'pending');
  assert.equal(engine.combo, 2);
});

test('GameEngine qualifies clean full-song completions for personal hi-score and disqualifies loops/skips/seeks', () => {
  const clean = new GameEngine({ instrumentId: 'strings', mode: 'realtime' });
  clean.loadChart(makeChart([[69, 0.5]]), 1.0);
  clean.songTime = 0.48;
  clean.isPlaying = true;
  clean.update(0.04, { pitch: { nearestMidi: 69, centsOff: 0, confidence: 0.95 } });
  clean.songTime = 1.88;
  const endSnap = clean.update(0.05, {});
  assert.equal(endSnap.isFinished, true);
  assert.equal(endSnap.justFinished, true);
  assert.equal(endSnap.qualifiesForHighScore, true);

  // Looping disqualifies hi-score
  const looped = new GameEngine({ instrumentId: 'strings', mode: 'realtime' });
  looped.loadChart(makeChart([[69, 0.5]]), 2.0);
  looped.setLoopRange(0.2, 1.5);
  assert.equal(looped.getSnapshot().qualifiesForHighScore, false);

  // Skipping wait note disqualifies hi-score
  const skipped = new GameEngine({ instrumentId: 'strings', mode: 'wait' });
  skipped.loadChart(makeChart([[69, 0.5]]), 1.0);
  skipped.songTime = 0.48;
  skipped.isPlaying = true;
  skipped.update(0.05, {});
  assert.equal(skipped.skipCurrentWaitNote(), true);
  assert.equal(skipped.getSnapshot().qualifiesForHighScore, false);

  // Seeking forward past pending notes disqualifies hi-score
  const sought = new GameEngine({ instrumentId: 'strings', mode: 'realtime' });
  sought.loadChart(
    makeChart([
      [69, 0.5],
      [71, 1.5],
    ]),
    2.0,
  );
  sought.seek(1.2);
  assert.equal(sought.getSnapshot().qualifiesForHighScore, false);
});

test('Piano mode ignores microphone pitch and requires MIDI/key presses', () => {
  const piano = new GameEngine({ instrumentId: 'piano', mode: 'realtime' });
  piano.loadChart(makeChart([[60, 0.5]]), 1.5);
  piano.songTime = 0.48;
  piano.isPlaying = true;

  // Pitch input must NOT hit Piano notes
  piano.update(0.04, { pitch: { nearestMidi: 60, centsOff: 0, confidence: 0.99 } });
  assert.equal(piano.notes[0].status, 'pending');

  // MIDI key press DOES hit Piano notes
  piano.update(0.01, { activeMidiKeys: new Set([60]) });
  assert.equal(piano.notes[0].status, 'perfect');
});

test('Concertina mode enforces ±40¢ pitch tolerance, ignores MIDI/QWERTY keys, and excludes unscored chord guides from scoring/wait', () => {
  const engine = new GameEngine({ instrumentId: 'concertina', mode: 'realtime' });
  engine.loadChart(
    [
      { ...makeChart([[72, 1.0]])[0], unscored: false, chordGroupId: 'cg-0' },
      { ...makeChart([[60, 1.0]])[0], unscored: true, isGuide: true, chordGroupId: 'cg-0' },
      { ...makeChart([[74, 2.0]])[0], unscored: false, chordGroupId: null },
    ],
    3.5,
  );
  engine.songTime = 0.96;
  engine.isPlaying = true;

  // Piano/MIDI virtual keys must NOT hit Concertina notes
  engine.update(0.04, { activeMidiKeys: new Set([72, 60]) });
  assert.equal(engine.notes[0].status, 'pending');

  // 45¢ off is rejected under Concertina ±40¢ tolerance
  engine.update(0.01, { pitch: { nearestMidi: 72, centsOff: 45, confidence: 0.9 } });
  assert.equal(engine.notes[0].status, 'pending');

  // 35¢ off matches as Good and visually marks unscored guide sibling without double counting
  engine.update(0.01, { pitch: { nearestMidi: 72, centsOff: 35, confidence: 0.9 } });
  assert.equal(engine.notes[0].status, 'good');
  assert.equal(engine.notes[1].status, 'good');
  assert.equal(engine.counts.good, 1);
  assert.equal(engine.combo, 1);

  // Let note 2 miss -> accuracy reflects only the 2 scored notes (0+1 good, 1 miss = 33%)
  engine.songTime = 2.25;
  engine.update(0.04, {});
  assert.equal(engine.counts.miss, 1);
  assert.equal(engine.getAccuracyPercent(), 33);

  // Wait mode waits only on scored primary note, ignores MIDI keys, and completes on acoustic pitch
  const waitEngine = new GameEngine({ instrumentId: 'concertina', mode: 'wait' });
  waitEngine.loadChart(
    [
      { ...makeChart([[72, 0.5]])[0], unscored: false, chordGroupId: 'cg-w0' },
      { ...makeChart([[60, 0.5]])[0], unscored: true, isGuide: true, chordGroupId: 'cg-w0' },
    ],
    1.5,
  );
  waitEngine.songTime = 0.48;
  waitEngine.isPlaying = true;
  waitEngine.update(0.05, { activeMidiKeys: new Set([72, 60]) });
  assert.equal(waitEngine.isWaiting, true);
  assert.equal(waitEngine.waitTargetIndices.length, 1);

  waitEngine.update(0.08, { pitch: { nearestMidi: 72, centsOff: 12, confidence: 0.92 } });
  assert.equal(waitEngine.isWaiting, false);
  assert.equal(waitEngine.notes[0].status, 'perfect');
  assert.equal(waitEngine.notes[1].status, 'perfect');
  assert.equal(waitEngine.counts.perfect, 1);
});

test('GameEngine polyphonic microphone mode grades detectedPitches in Real-Time and latches multi-note chords in Wait mode', () => {
  const rt = new GameEngine({ instrumentId: 'concertina', mode: 'realtime' });
  rt.loadChart(
    makeChart([
      [62, 1.0],
      [65, 1.0],
      [69, 1.0],
    ]),
    2.0,
  );
  rt.songTime = 0.98;
  rt.isPlaying = true;
  rt.update(0.03, {
    pitch: {
      nearestMidi: 62,
      centsOff: 4,
      confidence: 0.92,
      detectedPitches: [
        { midi: 62, nearestMidi: 62, centsOff: 4, confidence: 0.92 },
        { midi: 65, nearestMidi: 65, centsOff: -8, confidence: 0.88 },
        { midi: 69, nearestMidi: 69, centsOff: 32, confidence: 0.85 },
      ],
    },
  });
  assert.equal(rt.notes[0].status, 'perfect');
  assert.equal(rt.notes[1].status, 'perfect');
  assert.equal(rt.notes[2].status, 'good'); // 32c > 25c perfectCents -> Good

  // Wait mode requires holding each chord reed for >= 75ms (even staggered or simultaneous)
  const wait = new GameEngine({ instrumentId: 'concertina', mode: 'wait' });
  wait.loadChart(
    makeChart([
      [62, 0.5],
      [65, 0.5],
    ]),
    1.5,
  );
  wait.songTime = 0.48;
  wait.isPlaying = true;
  wait.update(0.05, {});
  assert.equal(wait.isWaiting, true);

  // Only one reed detected -> does not complete the 2-note chord
  wait.update(0.09, {
    pitch: {
      nearestMidi: 62,
      centsOff: 2,
      confidence: 0.9,
      detectedPitches: [{ midi: 62, nearestMidi: 62, centsOff: 2, confidence: 0.9 }],
    },
  });
  assert.equal(wait.isWaiting, true);
  assert.equal(wait.waitSatisfiedIndices.has(0), true);
  assert.equal(wait.waitSatisfiedIndices.has(1), false);

  // Both reeds detected for >= 75ms completes the step cleanly
  wait.update(0.08, {
    pitch: {
      nearestMidi: 62,
      centsOff: 2,
      confidence: 0.92,
      detectedPitches: [
        { midi: 62, nearestMidi: 62, centsOff: 2, confidence: 0.92 },
        { midi: 65, nearestMidi: 65, centsOff: -5, confidence: 0.9 },
      ],
    },
  });
  assert.equal(wait.isWaiting, false);
  assert.equal(wait.notes[0].status, 'perfect');
  assert.equal(wait.notes[1].status, 'perfect');

  // Polyphonic Concertina tolerates -42c reed pull (<= 46c) as Good while rejecting >= 52c
  const pullEngine = new GameEngine({ instrumentId: 'concertina', mode: 'realtime' });
  pullEngine.loadChart(
    makeChart([
      [67, 1.0],
      [72, 1.0],
    ]),
    2.5,
  );
  pullEngine.songTime = 0.98;
  pullEngine.isPlaying = true;
  pullEngine.update(0.03, {
    pitch: {
      nearestMidi: 67,
      centsOff: -42,
      confidence: 0.9,
      detectedPitches: [
        { midi: 67, nearestMidi: 67, centsOff: -42, confidence: 0.9 },
        { midi: 72, nearestMidi: 72, centsOff: 52, confidence: 0.85 },
      ],
    },
  });
  assert.equal(pullEngine.notes[0].status, 'good');
  assert.equal(pullEngine.notes[1].status, 'pending');
});

test('Piano GameEngine supports out-of-range 88-key folded match on 61-key bounds and optional Flexible Octave mode', () => {
  const engine = new GameEngine({ instrumentId: 'piano', mode: 'wait' });
  engine.setPianoOptions({ octaveFlexible: false, physicalRange: { minKey: 36, maxKey: 96 } });
  engine.loadChart(
    [
      { ...makeChart([[21, 0.5]])[0], foldedMidi: 45, octaveFoldOffset: -2 }, // A0 outside C2..C7
      { ...makeChart([[60, 1.0]])[0], foldedMidi: 60, octaveFoldOffset: 0 },
    ],
    2.0,
  );
  engine.songTime = 0.48;
  engine.isPlaying = true;
  engine.update(0.05, {});
  assert.equal(engine.isWaiting, true);

  // Pressing A2 (foldedMidi=45) clears A0 when A0 is outside 61-key physical range
  engine.update(0.02, { activeMidiKeys: new Set([45]) });
  assert.equal(engine.notes[0].status, 'perfect');

  // In-range C4 (60) requires exact C4 while octaveFlexible=false
  engine.songTime = 0.98;
  engine.update(0.05, {});
  engine.update(0.02, { activeMidiKeys: new Set([72]) });
  assert.equal(engine.notes[1].status, 'pending');

  // Enabling octaveFlexible accepts C5 (72) for C4 (60)
  engine.setPianoOptions({ octaveFlexible: true, physicalRange: { minKey: 36, maxKey: 96 } });
  engine.update(0.02, { activeMidiKeys: new Set([72]) });
  assert.equal(engine.notes[1].status, 'perfect');

  // Hand-aware flexible octave Wait chord: LH C3 satisfies only LH C3 until RH plays a C
  const chordEngine = new GameEngine({ instrumentId: 'piano', mode: 'wait' });
  chordEngine.setPianoOptions({ octaveFlexible: true, physicalRange: { minKey: 36, maxKey: 96 } });
  chordEngine.loadChart(
    [
      { ...makeChart([[48, 0.5]])[0], manualHand: 'lh' },
      { ...makeChart([[72, 0.5]])[0], manualHand: 'rh' },
    ],
    1.5,
  );
  chordEngine.songTime = 0.48;
  chordEngine.isPlaying = true;
  chordEngine.update(0.05, {});
  assert.equal(chordEngine.isWaiting, true);

  chordEngine.update(0.02, {
    activeMidiKeys: new Set([48]),
    activeMidiByHand: { lh: new Set([48]), rh: new Set(), auto: new Set() },
  });
  assert.equal(chordEngine.isWaiting, true);
  assert.equal(chordEngine.waitSatisfiedIndices.has(0), true);
  assert.equal(chordEngine.waitSatisfiedIndices.has(1), false);

  chordEngine.update(0.02, {
    activeMidiKeys: new Set([48, 60]),
    activeMidiByHand: { lh: new Set([48]), rh: new Set([60]), auto: new Set() },
  });
  assert.equal(chordEngine.isWaiting, false);
  assert.equal(chordEngine.notes[0].status, 'perfect');
  assert.equal(chordEngine.notes[1].status, 'perfect');
});
