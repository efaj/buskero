import { CONCERTINA_COLUMNS, getConcertinaPreset } from './concertinaLayout.mjs';
import { SAX_TRANSPOSITIONS } from './saxophone.mjs';
import { STRINGS_PRESETS } from './strings.mjs';

export const FREE_REED_HARMONIC_WEIGHTS = Object.freeze([1.0, 0.9, 0.95, 0.82, 0.72, 0.6, 0.48, 0.38]);
export const BOWED_STRING_HARMONIC_WEIGHTS = Object.freeze([1.0, 0.76, 0.56, 0.4, 0.28, 0.2, 0.14, 0.1]);
export const GENERIC_HARMONIC_WEIGHTS = Object.freeze([1.0, 0.78, 0.68, 0.55, 0.44, 0.34, 0.25, 0.18]);

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

/**
 * Exact backtracking assignment check: verify whether every MIDI note in `midis`
 * can simultaneously be voiced on a distinct string whose playable range includes it.
 */
export function canAssignNotesToDistinctStrings(midis, stringRanges) {
  if (!Array.isArray(stringRanges) || stringRanges.length === 0) return true;
  if (!Array.isArray(midis) || midis.length === 0) return true;
  if (midis.length > stringRanges.length) return false;

  const uniqueMidis = [];
  const seen = new Set();
  for (const m of midis) {
    const rounded = Math.round(m);
    if (seen.has(rounded)) return false; // Same exact note cannot be distinct unisons unless open+finger, restrict duplicate MIDI
    seen.add(rounded);
    uniqueMidis.push(rounded);
  }
  if (uniqueMidis.length > stringRanges.length) return false;

  const usedStrings = new Array(stringRanges.length).fill(false);

  function backtrack(idx) {
    if (idx >= uniqueMidis.length) return true;
    const target = uniqueMidis[idx];
    for (let sIdx = 0; sIdx < stringRanges.length; sIdx += 1) {
      if (usedStrings[sIdx]) continue;
      const range = stringRanges[sIdx];
      if (target >= range.minMidi && target <= range.maxMidi) {
        usedStrings[sIdx] = true;
        if (backtrack(idx + 1)) return true;
        usedStrings[sIdx] = false;
      }
    }
    return false;
  }

  return backtrack(0);
}

/**
 * Build a serializable instrument-aware polyphonic detection spec (safe for Web Worker postMessage).
 * When `presetConstraintsEnabled` is false, falls back to an unconstrained 40..96 chromatic pool
 * so players can test external or unsupported acoustic instruments freely.
 */
export function buildPolyphonicConstraintSpec(options = {}) {
  const instrumentId = options.instrumentId ?? 'concertina';
  const presetConstraintsEnabled = options.presetConstraintsEnabled !== false;
  const calibrationProfile = options.calibrationProfile ?? null;
  const calibrationOffsets = options.calibrationOffsets ?? null;
  const tuningOffsetCents = clampNumber(options.tuningOffsetCents, -100, 100, 0);

  const resolveMidiOffset = (midi) => {
    if (calibrationOffsets && Number.isFinite(Number(calibrationOffsets[midi]))) {
      return clampNumber(Number(calibrationOffsets[midi]), -110, 110, tuningOffsetCents);
    }
    return tuningOffsetCents;
  };

  const baseGlobal = calibrationProfile ? clampNumber(calibrationProfile.globalOffsetCents, -100, 100, 0) : 0;
  const trimDelta = calibrationProfile ? tuningOffsetCents - baseGlobal : 0;

  if (!presetConstraintsEnabled) {
    const candidates = [];
    for (let midi = 40; midi <= 96; midi += 1) {
      candidates.push({
        midi,
        offsetCents: resolveMidiOffset(midi),
        minCents: -46,
        maxCents: 46,
        reedKeys: null,
      });
    }
    return {
      mode: 'unconstrained',
      instrumentId,
      presetId: 'chromatic_unconstrained',
      presetConstraintsEnabled: false,
      minMidi: 40,
      maxMidi: 96,
      maxVoices: 4,
      harmonicWeights: calibrationProfile?.harmonicWeights ?? Array.from(GENERIC_HARMONIC_WEIGHTS),
      stringRanges: null,
      candidateGroups: [{ id: 'chromatic', candidates }],
    };
  }

  if (instrumentId === 'concertina') {
    const preset = getConcertinaPreset(options.concertinaPreset);
    const reedOffsets = calibrationProfile?.reedOffsetsCents ?? null;
    const candidateGroups = [];

    for (const direction of ['push', 'pull']) {
      const byMidi = new Map();
      for (const row of preset.rows) {
        const midiRow = row[direction];
        for (let colIdx = 0; colIdx < CONCERTINA_COLUMNS.length; colIdx += 1) {
          const midi = midiRow[colIdx];
          const colId = CONCERTINA_COLUMNS[colIdx].id;
          const reedKey = `${row.id}:${colId}:${direction}`;
          let offsetCents = resolveMidiOffset(midi);
          if (reedOffsets && Number.isFinite(Number(reedOffsets[reedKey]))) {
            offsetCents = clampNumber(Number(reedOffsets[reedKey]) + trimDelta, -110, 110, offsetCents);
          }

          const existing = byMidi.get(midi) ?? [];
          const cluster = existing.find((item) => Math.abs(item.offsetCents - offsetCents) <= 10);
          if (cluster) {
            const count = cluster.reedKeys.length;
            cluster.offsetCents = Number(((cluster.offsetCents * count + offsetCents) / (count + 1)).toFixed(1));
            cluster.reedKeys.push(reedKey);
          } else {
            existing.push({
              midi,
              offsetCents: Number(offsetCents.toFixed(1)),
              minCents: -52,
              maxCents: 38,
              reedKeys: [reedKey],
            });
            byMidi.set(midi, existing);
          }
        }
      }

      const candidates = [];
      for (const midi of Array.from(byMidi.keys()).toSorted((a, b) => a - b)) {
        candidates.push(...byMidi.get(midi));
      }
      candidateGroups.push({ id: direction, candidates });
    }

    return {
      mode: 'concertina_bisonoric',
      instrumentId,
      presetId: preset.id,
      presetConstraintsEnabled: true,
      minMidi: preset.minMidi,
      maxMidi: preset.maxMidi,
      maxVoices: 4,
      harmonicWeights: calibrationProfile?.harmonicWeights ?? Array.from(FREE_REED_HARMONIC_WEIGHTS),
      stringRanges: null,
      candidateGroups,
    };
  }

  if (instrumentId === 'strings') {
    const preset = STRINGS_PRESETS[options.stringsPreset] ?? STRINGS_PRESETS.violin_4;
    const minMidi = preset.strings[0].openMidi;
    const maxMidi = preset.strings[preset.strings.length - 1].openMidi + 20;
    const stringRanges = preset.strings.map((s) => ({
      id: s.id,
      minMidi: s.openMidi,
      maxMidi: s.openMidi + 20,
    }));
    const candidates = [];
    for (let midi = minMidi; midi <= maxMidi; midi += 1) {
      candidates.push({
        midi,
        offsetCents: resolveMidiOffset(midi),
        minCents: -42,
        maxCents: 42,
        reedKeys: null,
      });
    }
    return {
      mode: 'strings_polystop',
      instrumentId,
      presetId: preset.id,
      presetConstraintsEnabled: true,
      minMidi,
      maxMidi,
      maxVoices: Math.min(4, preset.strings.length),
      harmonicWeights: calibrationProfile?.harmonicWeights ?? Array.from(BOWED_STRING_HARMONIC_WEIGHTS),
      stringRanges,
      candidateGroups: [{ id: 'strings', candidates }],
    };
  }

  const trans = SAX_TRANSPOSITIONS[options.saxTransposition] ?? SAX_TRANSPOSITIONS.alto_eb;
  const minMidi = Math.max(36, 58 - trans.writtenOffset);
  const maxMidi = Math.min(96, 90 - trans.writtenOffset);
  const candidates = [];
  for (let midi = minMidi; midi <= maxMidi; midi += 1) {
    candidates.push({
      midi,
      offsetCents: resolveMidiOffset(midi),
      minCents: -50,
      maxCents: 50,
      reedKeys: null,
    });
  }
  return {
    mode: 'monophonic_wind',
    instrumentId,
    presetId: trans.id,
    presetConstraintsEnabled: true,
    minMidi,
    maxMidi,
    maxVoices: 1,
    harmonicWeights: calibrationProfile?.harmonicWeights ?? Array.from(GENERIC_HARMONIC_WEIGHTS),
    stringRanges: null,
    candidateGroups: [{ id: 'wind', candidates }],
  };
}
