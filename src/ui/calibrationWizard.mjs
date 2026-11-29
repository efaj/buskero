import {
  analyzeAmbientBuffer,
  analyzeRecordedNoteBuffer,
  buildAndMergeCalibrationProfile,
  buildCalibrationSteps,
  computePianoLatencyOffsetMs,
  retargetSaxStepsForTransposition,
} from '../audio/calibrationEngine.mjs';
import { getCalibrationPresetKey } from '../audio/pitchCalibration.mjs';
import { getConcertinaPreset } from '../instruments/concertinaLayout.mjs';
import { autoFitSaxOctave, classifySaxCalibrationNote } from '../instruments/saxophone.mjs';
import { STRINGS_PRESETS } from '../instruments/strings.mjs';
import { midiToNoteName } from '../midi/midiParser.mjs';

function getCalibrationStepSavedOffset(session, step) {
  if (!session || !step) return null;
  const local = session.noteResults.get(step.stepId);
  if (local?.accepted) return local.centsOff;
  const prev = session.existingProfile;
  if (!prev) return null;
  if (step.reedKey && prev.reedOffsetsCents && Object.hasOwn(prev.reedOffsetsCents, step.reedKey)) {
    return Number(prev.reedOffsetsCents[step.reedKey]);
  }
  if (step.stringId && prev.stringOffsetsCents && Object.hasOwn(prev.stringOffsetsCents, step.stringId)) {
    return Number(prev.stringOffsetsCents[step.stringId]);
  }
  if (
    session.instrumentId === 'saxophone' &&
    prev.noteOffsetsCents &&
    step.expectedMidi !== null &&
    Object.hasOwn(prev.noteOffsetsCents, String(step.expectedMidi))
  ) {
    return Number(prev.noteOffsetsCents[step.expectedMidi]);
  }
  return null;
}

function hasAnyPendingSessionData(session) {
  if (!session) return false;
  if (session.instrumentId === 'piano') {
    return (
      session.pianoResult.lowestMidi !== null ||
      session.pianoResult.highestMidi !== null ||
      session.pianoResult.tapDeltasMs.length >= 2
    );
  }
  return Boolean(session.ambientResult) || session.noteResults.size > 0;
}

function stopCalibrationTimers(session) {
  if (!session?.timers) return;
  for (const id of session.timers) clearTimeout(id);
  session.timers = [];
}

function renderCalibrationRowBar(ctx, session) {
  const { els } = ctx;
  const isConcertina = session.instrumentId === 'concertina';
  els.calibrationRowBar.hidden = !isConcertina;
  if (!isConcertina) return;

  const preset = getConcertinaPreset(session.concertinaPreset);
  const buttons = els.calibrationRowBar.querySelectorAll('.calibration-row-pill');
  for (const btn of buttons) {
    const rowId = btn.dataset.rowId;
    const rowDef = preset.rows.find((r) => r.id === rowId);
    btn.hidden = !rowDef;
    if (!rowDef) continue;
    btn.setAttribute('aria-pressed', rowId === session.rowId ? 'true' : 'false');

    const total = rowDef.push.length + rowDef.pull.length;
    let count = 0;
    for (const dir of ['push', 'pull']) {
      for (const col of ['L1', 'L2', 'L3', 'L4', 'L5', 'R6', 'R7', 'R8', 'R9', 'R10']) {
        const reedKey = `${rowId}:${col}:${dir}`;
        const stepId = `reed:${reedKey}`;
        if (session.noteResults.get(stepId)?.accepted) {
          count += 1;
        } else if (
          session.existingProfile?.reedOffsetsCents &&
          Object.hasOwn(session.existingProfile.reedOffsetsCents, reedKey)
        ) {
          count += 1;
        }
      }
    }
    const badge = btn.querySelector('[data-row-count]');
    if (badge) badge.textContent = `${count}/${total}`;
  }
}

function renderPianoTapBeatDots(ctx, session, activeBeat = -1) {
  const { els } = ctx;
  const step = session.steps[session.activeIndex];
  if (step?.kind !== 'tap_latency') return;
  const total = step.totalClicks ?? 8;
  const countIn = step.countInClicks ?? 2;
  const dots = [];
  for (let i = 0; i < total; i += 1) {
    const dot = document.createElement('span');
    dot.className = 'calibration-tap-dot';
    dot.textContent = i < countIn ? `C${i + 1}` : String(i - countIn + 1);
    if (i === activeBeat) dot.dataset.state = 'active';
    else if (i < activeBeat) dot.dataset.state = 'done';
    dots.push(dot);
  }
  els.calibrationTapBeats.replaceChildren(...dots);
}

function teardownGuidedCalibrationSession(ctx) {
  const { calibrationScratch, mic, midiInput, state } = ctx;
  const session = state.calibrationSession;
  if (!session) return;
  stopCalibrationTimers(session);
  session.unsubRaw?.();
  session.unsubMidi?.();
  mic.setCalibration({ captureRawAudio: false });
  if (state.instrumentId !== 'piano') {
    midiInput.disableKeyboardFallback();
  }
  state.calibrationSession = null;
  calibrationScratch.purgeAllRecordings().catch(() => {});
}
