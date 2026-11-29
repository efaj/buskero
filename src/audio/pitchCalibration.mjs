import { midiToNoteName } from '../midi/midiParser.mjs';

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

export function getCalibrationPresetKey(instrumentId, options = {}) {
  if (instrumentId === 'strings') {
    return `strings:${options.stringsPreset || 'violin_4'}`;
  }
  if (instrumentId === 'saxophone') {
    return `saxophone:${options.saxTransposition || 'alto_eb'}`;
  }
  if (instrumentId === 'concertina') {
    return `concertina:${options.concertinaPreset || '30_cg_wheatstone'}`;
  }
  return 'piano:default';
}

function sanitizeOffsetMap(rawMap, { maxEntries = 96, keyPattern = null } = {}) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const clean = {};
  let count = 0;
  for (const [k, v] of Object.entries(rawMap)) {
    if (count >= maxEntries) break;
    if (keyPattern && !keyPattern.test(k)) continue;
    const num = Number(v);
    if (!Number.isFinite(num)) continue;
    clean[k] = Number(clampNumber(num, -95, 95, 0).toFixed(1));
    count += 1;
  }
  return clean;
}

export function sanitizeCalibrationProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const validInstruments = new Set(['strings', 'saxophone', 'concertina', 'piano']);
  const instrumentId = validInstruments.has(raw.instrumentId) ? raw.instrumentId : 'concertina';
  const presetKey =
    typeof raw.presetKey === 'string' && raw.presetKey.trim().length > 0
      ? raw.presetKey.trim().slice(0, 64)
      : getCalibrationPresetKey(instrumentId);

  const noteOffsetsCents = sanitizeOffsetMap(raw.noteOffsetsCents, {
    maxEntries: 88,
    keyPattern: /^(?:2[1-9]|[3-9]\d|10[0-8])$/,
  });
  const reedOffsetsCents = sanitizeOffsetMap(raw.reedOffsetsCents, {
    maxEntries: 64,
    keyPattern: /^(?:home|inner|outer):(?:L\d+|R\d+):(?:push|pull)$/,
  });
  const stringOffsetsCents = sanitizeOffsetMap(raw.stringOffsetsCents, {
    maxEntries: 8,
    keyPattern: /^[CGDAE]$/,
  });

  let harmonicWeights = null;
  if (Array.isArray(raw.harmonicWeights) && raw.harmonicWeights.length === 8) {
    const cleanedWeights = raw.harmonicWeights.map((w) => Number(clampNumber(w, 0.1, 1.5, 0.5).toFixed(3)));
    if (cleanedWeights.every((w) => Number.isFinite(w))) {
      harmonicWeights = cleanedWeights;
    }
  }

  const detunedNotes = [];
  if (Array.isArray(raw.detunedNotes)) {
    for (const item of raw.detunedNotes.slice(0, 64)) {
      if (!item || typeof item !== 'object') continue;
      const midi = Math.round(clampNumber(item.midi, 21, 108, 60));
      const centsOff = Math.round(clampNumber(item.centsOff, -95, 95, 0));
      detunedNotes.push({
        stepId: String(item.stepId || '').slice(0, 48),
        label: String(item.label || midiToNoteName(midi)).slice(0, 48),
        midi,
        centsOff,
      });
    }
  }

  let pianoRange = null;
  if (raw.pianoRange && typeof raw.pianoRange === 'object') {
    const minKey = Math.round(clampNumber(raw.pianoRange.minKey, 21, 96, 48));
    const maxKey = Math.round(clampNumber(raw.pianoRange.maxKey, 33, 108, 84));
    if (maxKey - minKey >= 12) {
      pianoRange = { minKey, maxKey };
    }
  }

  const latencyOffsetMs =
    raw.latencyOffsetMs !== undefined && raw.latencyOffsetMs !== null
      ? Math.round(clampNumber(raw.latencyOffsetMs, -150, 150, 0))
      : null;

  const ambientRms =
    raw.ambientRms !== undefined && raw.ambientRms !== null
      ? Number(clampNumber(raw.ambientRms, 0, 0.1, 0).toFixed(4))
      : null;

  const recommendedRmsThreshold =
    raw.recommendedRmsThreshold !== undefined && raw.recommendedRmsThreshold !== null
      ? Number(clampNumber(raw.recommendedRmsThreshold, 0.004, 0.04, 0.012).toFixed(3))
      : null;

  return {
    version: 1,
    instrumentId,
    presetKey,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now(),
    globalOffsetCents: Math.round(clampNumber(raw.globalOffsetCents, -100, 100, 0)),
    fineTrimCents: Math.round(clampNumber(raw.fineTrimCents, -100, 100, 0)),
    ambientRms,
    recommendedRmsThreshold,
    noteOffsetsCents,
    reedOffsetsCents,
    stringOffsetsCents,
    harmonicWeights,
    detunedNotes,
    pianoRange,
    latencyOffsetMs,
    clippedCount: Math.max(0, Math.round(clampNumber(raw.clippedCount, 0, 1000, 0))),
  };
}

/**
 * Build a 128-entry Float32Array mapping MIDI note [0..127] to its calibrated
 * cent offset (accounting for any manual fine-tuning slider shift relative to globalOffsetCents).
 * Returns null if the profile has no per-note offsets.
 */
export function buildEffectiveMidiOffsets(profile, fallbackTuningOffsetCents = 0) {
  const noteOffsets = profile?.noteOffsetsCents;
  if (!noteOffsets || typeof noteOffsets !== 'object' || Object.keys(noteOffsets).length === 0) {
    return null;
  }

  const baseGlobal = clampNumber(profile.globalOffsetCents, -100, 100, 0);
  const trimDelta = clampNumber(fallbackTuningOffsetCents, -100, 100, 0) - baseGlobal;
  const offsets = new Float32Array(128);

  for (let m = 0; m < 128; m += 1) {
    const rawNoteOffset = noteOffsets[m] ?? noteOffsets[String(m)];
    const noteBase = Number.isFinite(Number(rawNoteOffset)) ? Number(rawNoteOffset) : baseGlobal;
    offsets[m] = clampNumber(noteBase + trimDelta, -110, 110, 0);
  }
  return offsets;
}

/**
 * Apply either per-note Voronoi nearest-calibrated-center matching or a scalar
 * tuningOffsetCents shift to a raw (uncalibrated) YIN pitch result.
 */
export function applyCalibrationToPitch(rawPitch, effectiveMidiOffsets = null, fallbackTuningOffsetCents = 0) {
  if (!rawPitch || !Number.isFinite(rawPitch.rawMidiFloat)) return rawPitch;

  const hasPerNoteOffsets =
    effectiveMidiOffsets &&
    (effectiveMidiOffsets.length === 128 ||
      (typeof effectiveMidiOffsets === 'object' && !Array.isArray(effectiveMidiOffsets)));

  if (!hasPerNoteOffsets) {
    const offset = clampNumber(fallbackTuningOffsetCents, -100, 100, 0);
    const midiFloat = rawPitch.rawMidiFloat - offset / 100;
    const nearestMidi = Math.round(midiFloat);
    const centsOff = Math.round((midiFloat - nearestMidi) * 100);
    return {
      ...rawPitch,
      midiFloat,
      nearestMidi,
      noteName: midiToNoteName(nearestMidi),
      centsOff,
    };
  }

  const rawMidi = rawPitch.rawMidiFloat;
  const searchLo = Math.max(21, Math.floor(rawMidi) - 2);
  const searchHi = Math.min(108, Math.ceil(rawMidi) + 2);

  let bestMidi = Math.round(rawMidi);
  let bestDist = Infinity;
  let bestOffset = clampNumber(fallbackTuningOffsetCents, -100, 100, 0);

  for (let m = searchLo; m <= searchHi; m += 1) {
    const noteOffset = Number(effectiveMidiOffsets[m] ?? bestOffset) || 0;
    const centerMidi = m + noteOffset / 100;
    const dist = Math.abs(rawMidi - centerMidi);
    if (dist < bestDist) {
      bestDist = dist;
      bestMidi = m;
      bestOffset = noteOffset;
    }
  }

  const midiFloat = rawMidi - bestOffset / 100;
  const centsOff = Math.round((midiFloat - bestMidi) * 100);

  return {
    ...rawPitch,
    midiFloat,
    nearestMidi: bestMidi,
    noteName: midiToNoteName(bestMidi),
    centsOff,
  };
}
