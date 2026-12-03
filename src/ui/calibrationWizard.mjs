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

function renderCalibrationStepStrip(ctx, session) {
  const { els } = ctx;
  const nodes = session.steps.map((step, idx) => {
    const frag = els.calibrationStepPillTemplate.content.cloneNode(true);
    const pill = frag.querySelector('.calibration-step-pill');
    const icon = pill.querySelector('.step-pill-icon');
    const label = pill.querySelector('[data-slot="label"]');
    label.textContent = step.shortBadge || step.label;

    let status = 'pending';
    let symbol = '○';
    if (step.kind === 'ambient') {
      if (session.ambientResult) {
        status = 'done';
        symbol = '✓';
      }
    } else if (step.kind === 'note') {
      const savedOffset = getCalibrationStepSavedOffset(session, step);
      if (savedOffset !== null) {
        status = Math.abs(savedOffset) > 35 ? 'detuned' : 'done';
        symbol = Math.abs(savedOffset) > 35 ? '⚠' : '✓';
      }
    } else if (step.kind === 'midi_key') {
      const done =
        step.role === 'lowest' ? session.pianoResult.lowestMidi !== null : session.pianoResult.highestMidi !== null;
      if (done) {
        status = 'done';
        symbol = '✓';
      }
    } else if (step.kind === 'tap_latency') {
      if (session.pianoResult.tapDeltasMs.length >= 4) {
        status = 'done';
        symbol = '✓';
      }
    }

    if (idx === session.activeIndex) {
      pill.dataset.status = 'active';
      icon.textContent = '●';
      pill.setAttribute('aria-current', 'step');
    } else {
      pill.dataset.status = status;
      icon.textContent = symbol;
    }

    pill.addEventListener('click', () => {
      jumpCalibrationToStep(ctx, idx);
    });
    return pill;
  });

  els.calibrationStepStrip.replaceChildren(...nodes);
}

function renderCalibrationActiveStep(ctx, session) {
  const { els } = ctx;
  const step = session.steps[session.activeIndex];
  if (!step) return;

  const isMic = session.instrumentId !== 'piano';
  els.calibrationStepCounter.textContent = `Step ${session.activeIndex + 1} of ${session.steps.length}`;
  els.calibrationTargetTitle.textContent = step.label;
  els.calibrationTargetHint.textContent = step.prompt;
  els.calibrationHoldRow.hidden = step.kind === 'midi_key' || step.kind === 'tap_latency';
  els.calibrationLiveRow.hidden = !isMic;
  els.calibrationTapBeats.hidden = step.kind !== 'tap_latency';
  els.calibrationPauseBtn.hidden = !isMic;
  els.calibrationPauseBtn.textContent = session.paused ? '▶ Resume' : '⏸ Pause';

  if (session.paused) {
    els.calibrationStepModeBadge.textContent = 'Paused';
    els.calibrationStepModeBadge.dataset.state = 'idle';
  } else if (session.capturePhase === 'complete') {
    els.calibrationStepModeBadge.textContent = 'Ready to Save';
    els.calibrationStepModeBadge.dataset.state = 'active';
  } else if (session.capturePhase === 'awaiting_release') {
    els.calibrationStepModeBadge.textContent = 'Release briefly…';
    els.calibrationStepModeBadge.dataset.state = 'active';
  } else if (step.kind === 'tap_latency') {
    els.calibrationStepModeBadge.textContent = 'Tap Beat';
    els.calibrationStepModeBadge.dataset.state = 'active';
  } else if (step.kind === 'midi_key') {
    els.calibrationStepModeBadge.textContent = 'Press Key';
    els.calibrationStepModeBadge.dataset.state = 'active';
  } else {
    els.calibrationStepModeBadge.textContent = step.kind === 'ambient' ? 'Keep Quiet…' : 'Listening…';
    els.calibrationStepModeBadge.dataset.state = 'active';
  }

  els.calibrationHoldLabel.textContent = step.kind === 'ambient' ? 'Room Noise Sample' : 'Steady Note Hold';
  els.calibrationProcessBtn.disabled = !hasAnyPendingSessionData(session);

  renderCalibrationRowBar(ctx, session);
  renderCalibrationStepStrip(ctx, session);
}

function advanceCalibrationToNextStep(ctx, session) {
  const { els } = ctx;
  const nextIdx = session.activeIndex + 1 < session.steps.length ? session.activeIndex + 1 : -1;
  if (nextIdx >= 0) {
    jumpCalibrationToStep(ctx, nextIdx);
  } else {
    session.capturePhase = 'complete';
    els.calibrationHoldProgress.value = 100;
    els.calibrationHoldPct.textContent = '100%';
    els.calibrationStepFeedback.textContent =
      '✓ All steps in this pass captured! Click "Process & Save Calibration" or switch rows to add more reeds.';
    renderCalibrationActiveStep(ctx, session);
  }
}

async function schedulePianoLatencyMetronome(ctx, session) {
  const { els, state, synth } = ctx;
  stopCalibrationTimers(session);
  const step = session.steps[session.activeIndex];
  if (step?.kind !== 'tap_latency') return;

  await synth.ensureContext();
  const audioCtx = synth.ctx;
  const total = step.totalClicks ?? 8;
  const countIn = step.countInClicks ?? 2;
  const intervalMs = step.intervalMs ?? 600;
  const intervalSec = intervalMs / 1000;
  const firstClickAudioSec = audioCtx.currentTime + 0.35;
  const nowPerf = performance.now();
  const clickPerfTimes = [];

  session.pianoResult.tapDeltasMs = [];
  renderPianoTapBeatDots(ctx, session, -1);
  els.calibrationStepFeedback.textContent = 'Listen to C1, C2 — then tap any key on beats 1–6!';

  for (let i = 0; i < total; i += 1) {
    const whenAudio = firstClickAudioSec + i * intervalSec;
    const delayFromNowMs = (whenAudio - audioCtx.currentTime) * 1000;
    const expectedPerfMs = nowPerf + delayFromNowMs;
    clickPerfTimes.push(expectedPerfMs);

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(i < countIn ? 1150 : 840, whenAudio);
    gain.gain.setValueAtTime(0.0001, whenAudio);
    gain.gain.exponentialRampToValueAtTime(0.28, whenAudio + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, whenAudio + 0.07);
    osc.connect(gain);
    gain.connect(synth.masterGain);
    osc.start(whenAudio);
    osc.stop(whenAudio + 0.08);

    const beatTimer = setTimeout(
      () => {
        if (state.calibrationSession !== session) return;
        renderPianoTapBeatDots(ctx, session, i);
      },
      Math.max(0, Math.round(delayFromNowMs)),
    );
    session.timers.push(beatTimer);
  }

  session.tapClickSchedule = { clickPerfTimes, countIn };

  const endTimer = setTimeout(
    () => {
      if (state.calibrationSession !== session) return;
      renderPianoTapBeatDots(ctx, session, total);
      const deltas = session.pianoResult.tapDeltasMs;
      if (deltas.length >= 3) {
        const ms = computePianoLatencyOffsetMs(deltas);
        els.calibrationStepFeedback.textContent = `✓ Measured latency compensation: ${ms} ms (${deltas.length} taps). Click Process & Save Calibration!`;
        session.capturePhase = 'complete';
      } else {
        els.calibrationStepFeedback.textContent = `Captured only ${deltas.length} tap(s) — click Redo Step to run the 6-beat tap check again.`;
      }
      renderCalibrationActiveStep(ctx, session);
    },
    Math.round((firstClickAudioSec - audioCtx.currentTime + total * intervalSec + 0.35) * 1000),
  );
  session.timers.push(endTimer);
}

function jumpCalibrationToStep(ctx, idx) {
  const { els, state } = ctx;
  const session = state.calibrationSession;
  if (!session || idx < 0 || idx >= session.steps.length) return;
  stopCalibrationTimers(session);
  session.activeIndex = idx;
  session.pcmChunks = [];
  session.pcmSampleCount = 0;
  session.quietReleaseMs = 0;
  session.failedRetry = false;
  session.capturePhase = 'holding';
  els.calibrationHoldProgress.value = 0;
  els.calibrationHoldPct.textContent = '0%';
  els.calibrationStepFeedback.textContent = '';

  const step = session.steps[idx];
  const prevNote = session.noteResults.get(step.stepId);
  if (prevNote?.accepted) {
    const sign = prevNote.centsOff >= 0 ? '+' : '';
    els.calibrationStepFeedback.textContent = `Previously captured in this session: ${sign}${prevNote.centsOff}¢ (play to overwrite, or Skip).`;
  }

  renderCalibrationActiveStep(ctx, session);

  if (step.kind === 'tap_latency') {
    schedulePianoLatencyMetronome(ctx, session).catch(() => {});
  }
}

async function handleCalibrationRawAudioChunk(ctx, chunk, sampleRate) {
  const { calibrationScratch, els, state } = ctx;
  const session = state.calibrationSession;
  if (!session || session.instrumentId === 'piano' || session.paused) return;
  if (session.capturePhase === 'processing' || session.capturePhase === 'complete') return;

  const step = session.steps[session.activeIndex];
  if (!step || (step.kind !== 'ambient' && step.kind !== 'note')) return;

  let sq = 0;
  let maxAbs = 0;
  for (let i = 0; i < chunk.length; i += 1) {
    const v = chunk[i];
    const a = Math.abs(v);
    if (a > maxAbs) maxAbs = a;
    sq += v * v;
  }
  const chunkRms = Math.sqrt(sq / Math.max(1, chunk.length));
  const chunkMs = (chunk.length / Math.max(8000, sampleRate)) * 1000;

  if (session.capturePhase === 'awaiting_release') {
    const activeGate = Math.max(0.01, (session.ambientResult?.recommendedRmsThreshold ?? state.rmsThreshold) * 0.85);
    const nextStep = !session.failedRetry ? session.steps[session.activeIndex + 1] : null;
    const rawMidi = state.latestPitch?.rawMidiFloat;
    let pitchMoved = false;
    if (Number.isFinite(rawMidi) && session.lastCapturedMidi !== null) {
      const distFromCaptured = Math.abs(rawMidi - session.lastCapturedMidi);
      if (distFromCaptured > 2.5) {
        pitchMoved = true;
      } else if (
        nextStep?.kind === 'note' &&
        Number.isFinite(nextStep.expectedMidi) &&
        Math.abs(nextStep.expectedMidi - session.lastCapturedMidi) >= 0.75
      ) {
        const distToNext = Math.abs(rawMidi - nextStep.expectedMidi);
        if (distFromCaptured >= 0.65 && distToNext <= 0.85 && distToNext < distFromCaptured) {
          pitchMoved = true;
        }
      }
    }
    if (chunkRms < activeGate * 0.85 || pitchMoved) {
      session.quietReleaseMs += chunkMs;
    } else {
      session.quietReleaseMs = 0;
    }
    const elapsed = performance.now() - session.releaseStartedAt;
    if (session.quietReleaseMs >= 160 || elapsed >= 750) {
      if (session.failedRetry) {
        session.failedRetry = false;
        session.capturePhase = 'holding';
        session.pcmChunks = [];
        session.pcmSampleCount = 0;
        els.calibrationHoldProgress.value = 0;
        els.calibrationHoldPct.textContent = '0%';
        renderCalibrationActiveStep(ctx, session);
      } else {
        advanceCalibrationToNextStep(ctx, session);
      }
    }
    return;
  }

  const targetSamples = Math.round((step.holdDurationSec ?? 0.8) * sampleRate);

  if (step.kind === 'ambient') {
    if (chunkRms > 0.08) {
      els.calibrationStepFeedback.textContent = 'Too loud for room noise check — stay silent for ~0.8s.';
      session.pcmChunks = [];
      session.pcmSampleCount = 0;
      els.calibrationHoldProgress.value = 0;
      els.calibrationHoldPct.textContent = '0%';
      return;
    }
    session.pcmChunks.push(new Float32Array(chunk));
    session.pcmSampleCount += chunk.length;
    const pct = Math.min(100, Math.round((session.pcmSampleCount / targetSamples) * 100));
    els.calibrationHoldProgress.value = pct;
    els.calibrationHoldPct.textContent = `${pct}%`;

    if (session.pcmSampleCount >= targetSamples) {
      session.capturePhase = 'processing';
      const combined = new Float32Array(session.pcmSampleCount);
      let off = 0;
      for (const c of session.pcmChunks) {
        combined.set(c, off);
        off += c.length;
      }
      session.pcmChunks = [];
      session.pcmSampleCount = 0;

      const ambientRes = analyzeAmbientBuffer(combined);
      session.ambientResult = ambientRes;
      await calibrationScratch.putRecording({
        stepId: step.stepId,
        presetKey: session.presetKey,
        expectedMidi: null,
        sampleRate,
        samples: combined,
      });
      els.calibrationProcessBtn.disabled = false;
      els.calibrationStepFeedback.textContent = `✓ Room noise floor: ${ambientRes.ambientRms.toFixed(4)} RMS (gate -> ${ambientRes.recommendedRmsThreshold.toFixed(3)}).`;
      advanceCalibrationToNextStep(ctx, session);
    }
    return;
  }

  const activeGate = Math.max(0.01, (session.ambientResult?.recommendedRmsThreshold ?? state.rmsThreshold) * 0.85);
  if (chunkRms < activeGate) {
    return;
  }

  if (maxAbs >= 0.99) {
    els.calibrationClippingBanner.hidden = false;
  }

  session.pcmChunks.push(new Float32Array(chunk));
  session.pcmSampleCount += chunk.length;
  const pct = Math.min(100, Math.round((session.pcmSampleCount / targetSamples) * 100));
  els.calibrationHoldProgress.value = pct;
  els.calibrationHoldPct.textContent = `${pct}%`;

  if (session.pcmSampleCount < targetSamples) return;

  session.capturePhase = 'processing';
  const combined = new Float32Array(session.pcmSampleCount);
  let off = 0;
  for (const c of session.pcmChunks) {
    combined.set(c, off);
    off += c.length;
  }
  session.pcmChunks = [];
  session.pcmSampleCount = 0;

  let activeStep = step;
  const result = analyzeRecordedNoteBuffer(combined, sampleRate, activeStep.expectedMidi, {
    maxAbsCents: 90,
    rmsFloor: Math.max(0.006, (session.ambientResult?.ambientRms ?? 0.004) * 1.4),
  });

  if (result.clipped) {
    els.calibrationClippingBanner.hidden = false;
  }

  if (!result.accepted) {
    if (result.reason === 'wrong_note') {
      const sign = result.centsOff >= 0 ? '+' : '';
      const dirHint = session.instrumentId === 'concertina' ? ' — check button & Push vs Pull' : '';
      els.calibrationStepFeedback.textContent = `Heard ${result.heardNoteName} (${sign}${result.centsOff}¢ from ${activeStep.expectedNoteName})${dirHint}. Try again.`;
    } else {
      els.calibrationStepFeedback.textContent = `Too quiet or unsteady — hold ${activeStep.label} steadily for ~0.8s.`;
    }
    session.failedRetry = true;
    session.lastCapturedMidi = null;
    session.quietReleaseMs = 0;
    session.releaseStartedAt = performance.now();
    session.capturePhase = 'awaiting_release';
    renderCalibrationActiveStep(ctx, session);
    return;
  }

  if (session.instrumentId === 'saxophone' && activeStep.saxSuffix === 'b4') {
    const saxClass = classifySaxCalibrationNote(result.measuredMidiFloat, {
      preferredTransposition: session.detectedSaxTransposition ?? state.saxTransposition,
    });
    if (saxClass.saxTransposition) {
      session.detectedSaxTransposition = saxClass.saxTransposition;
      session.steps = retargetSaxStepsForTransposition(session.steps, saxClass.saxTransposition);
      activeStep = session.steps[session.activeIndex];
      result.expectedMidi = activeStep.expectedMidi;
      result.centsOff = Math.round((result.measuredMidiFloat - activeStep.expectedMidi) * 100);
      result.detunedWarning = Math.abs(result.centsOff) > 35;
    }
  }

  await calibrationScratch.putRecording({
    stepId: activeStep.stepId,
    presetKey: session.presetKey,
    expectedMidi: result.expectedMidi,
    sampleRate,
    samples: combined,
  });

  session.noteResults.set(activeStep.stepId, {
    ...result,
    stepId: activeStep.stepId,
    reedKey: activeStep.reedKey,
    stringId: activeStep.stringId,
    label: activeStep.label,
  });

  const sign = result.centsOff >= 0 ? '+' : '';
  const detunedSuffix = result.detunedWarning ? ' (detuned — will compensate individually)' : '';
  els.calibrationStepFeedback.textContent = `✓ Captured ${activeStep.label}: ${sign}${result.centsOff}¢${detunedSuffix}`;
  els.calibrationProcessBtn.disabled = false;

  session.failedRetry = false;
  session.lastCapturedMidi = result.measuredMidiFloat;
  session.quietReleaseMs = 0;
  session.releaseStartedAt = performance.now();
  session.capturePhase = 'awaiting_release';
  renderCalibrationActiveStep(ctx, session);
}

function handleCalibrationMidiEvent(ctx, ev) {
  const { els, state } = ctx;
  const session = state.calibrationSession;
  if (session?.instrumentId !== 'piano' || ev.type !== 'noteOn') return;
  const step = session.steps[session.activeIndex];
  if (!step) return;

  if (step.kind === 'midi_key') {
    const noteName = midiToNoteName(ev.midi);
    if (step.role === 'lowest') {
      session.pianoResult.lowestMidi = ev.midi;
      els.calibrationStepFeedback.textContent = `✓ Lowest key set to ${noteName} (MIDI ${ev.midi})`;
    } else {
      session.pianoResult.highestMidi = ev.midi;
      els.calibrationStepFeedback.textContent = `✓ Highest key set to ${noteName} (MIDI ${ev.midi})`;
    }
    els.calibrationProcessBtn.disabled = false;
    advanceCalibrationToNextStep(ctx, session);
    return;
  }

  if (step.kind === 'tap_latency' && session.tapClickSchedule) {
    const tapPerf = performance.now();
    const { clickPerfTimes, countIn } = session.tapClickSchedule;
    let bestDelta = Infinity;
    for (let i = countIn; i < clickPerfTimes.length; i += 1) {
      const delta = tapPerf - clickPerfTimes[i];
      if (Math.abs(delta) < Math.abs(bestDelta)) {
        bestDelta = delta;
      }
    }
    if (Math.abs(bestDelta) <= 280) {
      session.pianoResult.tapDeltasMs.push(bestDelta);
      els.calibrationStepFeedback.textContent = `Recorded tap ${session.pianoResult.tapDeltasMs.length}/6 (${Math.round(bestDelta)} ms)`;
      els.calibrationProcessBtn.disabled = false;
      renderCalibrationStepStrip(ctx, session);
    }
  }
}

async function processAndSaveGuidedCalibration(ctx) {
  const {
    applyTuningOffsetCents,
    calibrationScratch,
    els,
    game,
    getMicInstrumentKey,
    isMicInstrument,
    localStore,
    mic,
    persistCurrentSongSettings,
    rebuildChartFromCurrentSong,
    state,
    syncActiveCalibrationProfile,
    updateRangeProgressFallback,
  } = ctx;

  const session = state.calibrationSession;
  if (!session) return;

  els.calibrationProcessBtn.disabled = true;
  let profile = null;

  try {
    let targetPresetKey = session.presetKey;
    if (session.instrumentId === 'saxophone' && session.detectedSaxTransposition) {
      state.saxTransposition = session.detectedSaxTransposition;
      els.saxTranspositionSelect.value = session.detectedSaxTransposition;
      localStore.savePreferences({ saxTransposition: session.detectedSaxTransposition });
      targetPresetKey = getCalibrationPresetKey('saxophone', { saxTransposition: session.detectedSaxTransposition });
      session.presetKey = targetPresetKey;
      session.existingProfile = localStore.getCalibrationProfile(targetPresetKey);
    }

    profile = buildAndMergeCalibrationProfile({
      instrumentId: session.instrumentId,
      presetKey: targetPresetKey,
      concertinaPreset: session.concertinaPreset,
      existingProfile: session.existingProfile,
      ambientResult: session.ambientResult,
      noteResults: Array.from(session.noteResults.values()),
      pianoResult: session.pianoResult,
    });

    localStore.saveCalibrationProfile(targetPresetKey, profile);

    if (isMicInstrument(session.instrumentId)) {
      const micKey = getMicInstrumentKey(session.instrumentId);
      const nextPatch = { tuningOffsetCents: profile.globalOffsetCents };
      if (profile.recommendedRmsThreshold !== null) {
        nextPatch.rmsThreshold = profile.recommendedRmsThreshold;
      }
      localStore.saveMicSettings(micKey, nextPatch);
      state.micSettings[micKey] = { ...state.micSettings[micKey], ...nextPatch };
      state.tuningOffsetCents = nextPatch.tuningOffsetCents;
      if (nextPatch.rmsThreshold !== undefined) {
        state.rmsThreshold = nextPatch.rmsThreshold;
      }
      applyTuningOffsetCents(nextPatch.tuningOffsetCents, { persist: true, instrumentId: session.instrumentId });
      if (nextPatch.rmsThreshold !== undefined) {
        els.gateSlider.value = String(Math.round(state.rmsThreshold * 1000));
        els.gateOutput.textContent = state.rmsThreshold.toFixed(3);
        mic.setCalibration({ rmsThreshold: state.rmsThreshold });
        updateRangeProgressFallback(els.gateSlider);
      }
    } else if (session.instrumentId === 'piano') {
      if (profile.latencyOffsetMs !== null && profile.latencyOffsetMs !== undefined) {
        els.latencySlider.value = String(profile.latencyOffsetMs);
        els.latencyOutput.textContent = `${profile.latencyOffsetMs} ms`;
        game.setLatencyOffsetMs(profile.latencyOffsetMs);
        localStore.savePreferences({ latencyOffsetMs: profile.latencyOffsetMs });
        updateRangeProgressFallback(els.latencySlider);
      }
    }

    syncActiveCalibrationProfile();
    if (session.instrumentId === 'piano' || session.instrumentId === 'saxophone') {
      if (state.parsedMidi) {
        if (session.instrumentId === 'saxophone') {
          const track = state.parsedMidi.tracks[state.leadTrackIndex];
          state.octaveShift = autoFitSaxOctave(track?.notes ?? [], state.saxTransposition);
          persistCurrentSongSettings();
        }
        rebuildChartFromCurrentSong();
      }
    }
  } finally {
    await calibrationScratch.purgeAllRecordings();
    mic.setCalibration({ captureRawAudio: false });
  }

  const scratchSummary = await calibrationScratch.getScratchSummary();
  els.calibrationScratchBadge.textContent = `✓ Temp recordings deleted (${scratchSummary.totalBytes} B retained)`;

  const statsParts = [];
  if (session.instrumentId === 'piano') {
    if (profile.pianoRange) {
      statsParts.push(
        `Keyboard framed ${midiToNoteName(profile.pianoRange.minKey)}–${midiToNoteName(profile.pianoRange.maxKey)}`,
      );
    }
    if (profile.latencyOffsetMs !== null) {
      statsParts.push(`Audio latency ${profile.latencyOffsetMs} ms`);
    }
  } else {
    const sign = profile.globalOffsetCents >= 0 ? '+' : '';
    const count =
      session.instrumentId === 'concertina'
        ? Object.keys(profile.reedOffsetsCents ?? {}).length
        : session.instrumentId === 'strings'
          ? Object.keys(profile.stringOffsetsCents ?? {}).length
          : 5;
    statsParts.push(`${count} calibrated point(s) · median ${sign}${profile.globalOffsetCents}¢`);
    if (profile.recommendedRmsThreshold !== null) {
      statsParts.push(`Mic gate ${profile.recommendedRmsThreshold.toFixed(3)} RMS`);
    }
    if (profile.clippedCount > 0) {
      statsParts.push(`${profile.clippedCount} clipped take(s) kept out of tone template`);
    }
  }
  els.calibrationSummaryStats.textContent = statsParts.join(' · ') || 'Calibration saved.';

  const detuned = profile.detunedNotes ?? [];
  els.calibrationDetunedWrap.hidden = detuned.length === 0;
  if (detuned.length > 0) {
    const items = detuned.slice(0, 12).map((item) => {
      const frag = els.calibrationDetunedItemTemplate.content.cloneNode(true);
      const li = frag.querySelector('.calibration-detuned-item');
      li.querySelector('[data-slot="name"]').textContent = item.label;
      li.querySelector('[data-slot="cents"]').textContent = `${item.centsOff >= 0 ? '+' : ''}${item.centsOff}¢`;
      return li;
    });
    els.calibrationDetunedList.replaceChildren(...items);
  } else {
    els.calibrationDetunedList.replaceChildren();
  }

  els.calibrationSummaryCard.hidden = false;
  session.existingProfile = profile;
  renderCalibrationRowBar(ctx, session);
  renderCalibrationStepStrip(ctx, session);
}

async function resetActiveInstrumentCalibration(ctx, { rebuildSession = false } = {}) {
  const {
    applyTuningOffsetCents,
    calibrationScratch,
    els,
    game,
    getCurrentCalibrationPresetKey,
    isMicInstrument,
    localStore,
    rebuildChartFromCurrentSong,
    state,
    syncActiveCalibrationProfile,
    updateRangeProgressFallback,
  } = ctx;

  const presetKey = getCurrentCalibrationPresetKey();
  localStore.deleteCalibrationProfile(presetKey);
  await calibrationScratch.purgeAllRecordings();

  if (isMicInstrument(state.instrumentId)) {
    applyTuningOffsetCents(0, { persist: true, instrumentId: state.instrumentId });
  } else {
    els.latencySlider.value = '0';
    els.latencyOutput.textContent = '0 ms';
    game.setLatencyOffsetMs(0);
    localStore.savePreferences({ latencyOffsetMs: 0 });
    updateRangeProgressFallback(els.latencySlider);
  }

  syncActiveCalibrationProfile();
  if (state.instrumentId === 'piano') {
    rebuildChartFromCurrentSong();
  }

  if (rebuildSession && state.calibrationSession) {
    state.calibrationSession.existingProfile = null;
    state.calibrationSession.noteResults.clear();
    state.calibrationSession.ambientResult = null;
    state.calibrationSession.pianoResult = { lowestMidi: null, highestMidi: null, tapDeltasMs: [] };
    els.calibrationSummaryCard.hidden = true;
    jumpCalibrationToStep(ctx, 0);
  }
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

async function openGuidedCalibrationModal(ctx) {
  const {
    els,
    enableMicrophone,
    game,
    getCurrentCalibrationPresetKey,
    isMicInstrument,
    localStore,
    mic,
    midiInput,
    state,
    synth,
  } = ctx;

  if (state.calibrationSession) {
    teardownGuidedCalibrationSession(ctx);
  }
  if (game.isPlaying) {
    game.isPlaying = false;
    synth.stopAllVoices();
  }

  const instrumentId = state.instrumentId;
  const isMic = isMicInstrument(instrumentId);
  if (isMic) {
    if (!state.micActive) {
      const ok = await enableMicrophone({ auto: false });
      if (!ok) return;
    }
    await mic.resumeIfSuspended();
  } else {
    await synth.ensureContext();
    midiInput.enableKeyboardFallback();
  }

  const presetKey = getCurrentCalibrationPresetKey(instrumentId);
  const existingProfile = localStore.getCalibrationProfile(presetKey);
  const steps = buildCalibrationSteps(instrumentId, {
    stringsPreset: state.stringsPreset,
    saxTransposition: state.saxTransposition,
    concertinaPreset: state.concertinaPreset,
    rowId: 'home',
  });

  const subtitle =
    instrumentId === 'concertina'
      ? `Concertina · ${getConcertinaPreset(state.concertinaPreset).label}`
      : instrumentId === 'strings'
        ? `Strings · ${(STRINGS_PRESETS[state.stringsPreset] ?? STRINGS_PRESETS.violin_4).shortLabel}`
        : instrumentId === 'saxophone'
          ? 'Saxophone · 5-Note Register Sweep'
          : 'Piano · Range & Latency Calibration';
  els.calibrationDialogSubtitle.textContent = subtitle;
  els.calibrationSummaryCard.hidden = true;
  els.calibrationClippingBanner.hidden = true;

  const session = {
    instrumentId,
    presetKey,
    concertinaPreset: state.concertinaPreset,
    rowId: 'home',
    steps,
    activeIndex: 0,
    paused: false,
    capturePhase: 'holding',
    pcmChunks: [],
    pcmSampleCount: 0,
    quietReleaseMs: 0,
    releaseStartedAt: 0,
    failedRetry: false,
    lastCapturedMidi: null,
    ambientResult: null,
    noteResults: new Map(),
    pianoResult: {
      lowestMidi: existingProfile?.pianoRange?.minKey ?? null,
      highestMidi: existingProfile?.pianoRange?.maxKey ?? null,
      tapDeltasMs: [],
    },
    existingProfile,
    detectedSaxTransposition: null,
    tapClickSchedule: null,
    timers: [],
    unsubRaw: null,
    unsubMidi: null,
  };

  state.calibrationSession = session;

  if (isMic) {
    mic.setCalibration({ captureRawAudio: true });
    session.unsubRaw = mic.onRawAudioChunk((chunk, sr) => {
      handleCalibrationRawAudioChunk(ctx, chunk, sr);
    });
  } else {
    session.unsubMidi = midiInput.onNoteEvent((ev) => {
      handleCalibrationMidiEvent(ctx, ev);
    });
  }

  jumpCalibrationToStep(ctx, 0);
  if (!els.calibrationDialog.open) {
    els.calibrationDialog.showModal();
  }
}

export function createCalibrationWizard(deps) {
  const ctx = deps;
  const { els, state } = ctx;

  function bindEvents() {
    els.saxCalibrateBtn.addEventListener('click', () => openGuidedCalibrationModal(ctx));
    els.stringsCalibrateBtn.addEventListener('click', () => openGuidedCalibrationModal(ctx));
    els.pianoCalibrateBtn.addEventListener('click', () => openGuidedCalibrationModal(ctx));
    els.concertinaCalibrateBtn.addEventListener('click', () => openGuidedCalibrationModal(ctx));
    els.openGuidedCalibrationBtn.addEventListener('click', () => openGuidedCalibrationModal(ctx));

    for (const resetBtn of [
      els.stringsResetCalBtn,
      els.saxResetCalBtn,
      els.concertinaResetCalBtn,
      els.pianoResetCalBtn,
    ]) {
      resetBtn.addEventListener('click', () => {
        resetActiveInstrumentCalibration(ctx, { rebuildSession: false });
      });
    }

    for (const rowBtn of els.calibrationRowBar.querySelectorAll('.calibration-row-pill')) {
      rowBtn.addEventListener('click', () => {
        const session = state.calibrationSession;
        if (session?.instrumentId !== 'concertina') return;
        const nextRowId = rowBtn.dataset.rowId;
        if (!nextRowId || nextRowId === session.rowId) return;
        session.rowId = nextRowId;
        session.steps = buildCalibrationSteps('concertina', {
          concertinaPreset: session.concertinaPreset,
          rowId: nextRowId,
          includeAmbient: nextRowId === 'home' && !session.ambientResult,
        });
        jumpCalibrationToStep(ctx, 0);
      });
    }

    els.calibrationRedoBtn.addEventListener('click', () => {
      const session = state.calibrationSession;
      if (session) jumpCalibrationToStep(ctx, session.activeIndex);
    });

    els.calibrationSkipBtn.addEventListener('click', () => {
      if (state.calibrationSession) {
        advanceCalibrationToNextStep(ctx, state.calibrationSession);
      }
    });

    els.calibrationPauseBtn.addEventListener('click', () => {
      const session = state.calibrationSession;
      if (!session) return;
      session.paused = !session.paused;
      renderCalibrationActiveStep(ctx, session);
    });

    els.calibrationProcessBtn.addEventListener('click', () => {
      processAndSaveGuidedCalibration(ctx);
    });

    els.calibrationResetPresetBtn.addEventListener('click', () => {
      resetActiveInstrumentCalibration(ctx, { rebuildSession: true });
    });
  }

  return {
    open: () => openGuidedCalibrationModal(ctx),
    reset: (opts) => resetActiveInstrumentCalibration(ctx, opts),
    teardown: () => teardownGuidedCalibrationSession(ctx),
    bindEvents,
  };
}
