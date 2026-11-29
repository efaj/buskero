import { midiToNoteName } from '../midi/midiParser.mjs';

const CONCERTINA_NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];

export function midiToConcertinaNoteName(midi) {
  const rounded = Math.round(midi);
  const name = CONCERTINA_NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

export const CONCERTINA_DIRECTIONS = Object.freeze({
  push: Object.freeze({
    id: 'push',
    label: 'PUSH',
    color: '#ff6b2b',
    hudBadge: '►◄ PUSH',
    floorChevrons: '><',
    notePrefix: '»',
  }),
  pull: Object.freeze({
    id: 'pull',
    label: 'PULL',
    color: '#00b4ff',
    hudBadge: '◄► PULL',
    floorChevrons: '<>',
    notePrefix: '«',
  }),
});

export const CONCERTINA_COLUMNS = Object.freeze([
  Object.freeze({
    index: 0,
    id: 'L1',
    label: 'L1',
    sublabel: 'Reach',
    hand: 'lh',
    fingerId: 'lh_pinky',
    isReach: true,
    widthWeight: 0.8,
  }),
  Object.freeze({
    index: 1,
    id: 'L2',
    label: 'L2',
    sublabel: 'Pinky',
    hand: 'lh',
    fingerId: 'lh_pinky',
    isReach: false,
    widthWeight: 1.0,
  }),
  Object.freeze({
    index: 2,
    id: 'L3',
    label: 'L3',
    sublabel: 'Ring',
    hand: 'lh',
    fingerId: 'lh_ring',
    isReach: false,
    widthWeight: 1.0,
  }),
  Object.freeze({
    index: 3,
    id: 'L4',
    label: 'L4',
    sublabel: 'Mid',
    hand: 'lh',
    fingerId: 'lh_mid',
    isReach: false,
    widthWeight: 1.0,
  }),
  Object.freeze({
    index: 4,
    id: 'L5',
    label: 'L5',
    sublabel: 'Index',
    hand: 'lh',
    fingerId: 'lh_index',
    isReach: false,
    widthWeight: 1.0,
  }),
  Object.freeze({
    index: 5,
    id: 'R6',
    label: 'R6',
    sublabel: 'Index',
    hand: 'rh',
    fingerId: 'rh_index',
    isReach: false,
    widthWeight: 1.0,
  }),
  Object.freeze({
    index: 6,
    id: 'R7',
    label: 'R7',
    sublabel: 'Mid',
    hand: 'rh',
    fingerId: 'rh_mid',
    isReach: false,
    widthWeight: 1.0,
  }),
  Object.freeze({
    index: 7,
    id: 'R8',
    label: 'R8',
    sublabel: 'Ring',
    hand: 'rh',
    fingerId: 'rh_ring',
    isReach: false,
    widthWeight: 1.0,
  }),
  Object.freeze({
    index: 8,
    id: 'R9',
    label: 'R9',
    sublabel: 'Pinky',
    hand: 'rh',
    fingerId: 'rh_pinky',
    isReach: false,
    widthWeight: 1.0,
  }),
  Object.freeze({
    index: 9,
    id: 'R10',
    label: 'R10',
    sublabel: 'Reach',
    hand: 'rh',
    fingerId: 'rh_pinky',
    isReach: true,
    widthWeight: 0.8,
  }),
]);

const WHEATSTONE_CG_INNER = Object.freeze({
  id: 'inner',
  shortLabel: 'Inner',
  rowName: 'Inner (G)',
  push: Object.freeze([59, 62, 67, 71, 74, 79, 83, 86, 91, 95]),
  pull: Object.freeze([57, 66, 69, 72, 76, 78, 81, 84, 88, 90]),
});

const WHEATSTONE_CG_HOME = Object.freeze({
  id: 'home',
  shortLabel: 'Home',
  rowName: 'Home (C)',
  push: Object.freeze([48, 55, 60, 64, 67, 72, 76, 79, 84, 88]),
  pull: Object.freeze([55, 59, 62, 65, 69, 71, 74, 77, 81, 83]),
});

const WHEATSTONE_CG_OUTER = Object.freeze({
  id: 'outer',
  shortLabel: 'Outer',
  rowName: 'Outer (Acc)',
  push: Object.freeze([52, 57, 61, 69, 68, 73, 81, 80, 85, 93]),
  pull: Object.freeze([53, 58, 63, 67, 70, 75, 79, 82, 87, 89]),
});

const JEFFRIES_CG_INNER = Object.freeze({
  id: 'inner',
  shortLabel: 'Inner',
  rowName: 'Inner (G)',
  push: Object.freeze([59, 62, 67, 71, 74, 79, 83, 86, 91, 89]),
  pull: Object.freeze([57, 66, 69, 72, 76, 78, 81, 84, 88, 90]),
});

const JEFFRIES_CG_OUTER = Object.freeze({
  id: 'outer',
  shortLabel: 'Outer',
  rowName: 'Outer (Acc)',
  push: Object.freeze([52, 57, 61, 69, 68, 75, 73, 80, 85, 81]),
  pull: Object.freeze([53, 58, 63, 67, 70, 73, 75, 79, 82, 86]),
});

function transposeRow(row, semitones, rowName) {
  return Object.freeze({
    id: row.id,
    shortLabel: row.shortLabel,
    rowName,
    push: Object.freeze(row.push.map((m) => m + semitones)),
    pull: Object.freeze(row.pull.map((m) => m + semitones)),
  });
}

function finalizePreset(def) {
  let minMidi = 127;
  let maxMidi = 0;
  const rows = def.rows.map((row, rowIndex) => {
    for (const m of row.push) {
      if (m < minMidi) minMidi = m;
      if (m > maxMidi) maxMidi = m;
    }
    for (const m of row.pull) {
      if (m < minMidi) minMidi = m;
      if (m > maxMidi) maxMidi = m;
    }
    return Object.freeze({
      ...row,
      rowIndex,
    });
  });

  return Object.freeze({
    ...def,
    rows: Object.freeze(rows),
    rowCount: rows.length,
    minMidi,
    maxMidi,
  });
}

export const CONCERTINA_PRESETS = Object.freeze({
  '30_cg_wheatstone': finalizePreset({
    id: '30_cg_wheatstone',
    shortLabel: '30-Key C/G (Wheatstone)',
    label: '30-Button C/G (Wheatstone)',
    calibrationRef: Object.freeze({ buttonLabel: 'Home R6 Push', midi: 72, noteName: 'C5' }),
    comfortableRange: Object.freeze([60, 88]),
    rows: [WHEATSTONE_CG_INNER, WHEATSTONE_CG_HOME, WHEATSTONE_CG_OUTER],
  }),
  '30_cg_jeffries': finalizePreset({
    id: '30_cg_jeffries',
    shortLabel: '30-Key C/G (Jeffries)',
    label: '30-Button C/G (Jeffries)',
    calibrationRef: Object.freeze({ buttonLabel: 'Home R6 Push', midi: 72, noteName: 'C5' }),
    comfortableRange: Object.freeze([60, 88]),
    rows: [JEFFRIES_CG_INNER, WHEATSTONE_CG_HOME, JEFFRIES_CG_OUTER],
  }),
  '30_gd_wheatstone': finalizePreset({
    id: '30_gd_wheatstone',
    shortLabel: '30-Key G/D (Wheatstone)',
    label: '30-Button G/D (Wheatstone)',
    calibrationRef: Object.freeze({ buttonLabel: 'Home R6 Push', midi: 67, noteName: 'G4' }),
    comfortableRange: Object.freeze([55, 83]),
    rows: [
      transposeRow(WHEATSTONE_CG_INNER, -5, 'Inner (D)'),
      transposeRow(WHEATSTONE_CG_HOME, -5, 'Home (G)'),
      transposeRow(WHEATSTONE_CG_OUTER, -5, 'Outer (Acc)'),
    ],
  }),
  '20_cg': finalizePreset({
    id: '20_cg',
    shortLabel: '20-Key C/G',
    label: '20-Button C/G',
    calibrationRef: Object.freeze({ buttonLabel: 'Home R6 Push', midi: 72, noteName: 'C5' }),
    comfortableRange: Object.freeze([60, 88]),
    rows: [WHEATSTONE_CG_INNER, WHEATSTONE_CG_HOME],
  }),
});

export function getConcertinaPreset(presetId = '30_cg_wheatstone') {
  return CONCERTINA_PRESETS[presetId] ?? CONCERTINA_PRESETS['30_cg_wheatstone'];
}

export function normalizeHandConstraint(handRole = 'any') {
  if (handRole === 'lh' || handRole === 'lower') return 'lh';
  if (handRole === 'rh' || handRole === 'upper') return 'rh';
  return 'any';
}

function getColumnSpanForHand(hand) {
  const norm = normalizeHandConstraint(hand);
  if (norm === 'lh') return { startCol: 0, endCol: 5 };
  if (norm === 'rh') return { startCol: 5, endCol: CONCERTINA_COLUMNS.length };
  return { startCol: 0, endCol: CONCERTINA_COLUMNS.length };
}

function getHandMidiBounds(preset, hand) {
  const norm = normalizeHandConstraint(hand);
  if (norm === 'any') return [preset.minMidi, preset.maxMidi];
  const { startCol, endCol } = getColumnSpanForHand(norm);
  let lo = 127;
  let hi = 0;
  for (const row of preset.rows) {
    for (let colIdx = startCol; colIdx < endCol; colIdx += 1) {
      if (row.push[colIdx] < lo) lo = row.push[colIdx];
      if (row.push[colIdx] > hi) hi = row.push[colIdx];
      if (row.pull[colIdx] < lo) lo = row.pull[colIdx];
      if (row.pull[colIdx] > hi) hi = row.pull[colIdx];
    }
  }
  return [lo, hi];
}

function buildButtonCandidate(preset, row, col, direction, buttonMidi, roundedTarget, exact, handBounds = null) {
  const [minBound, maxBound] = handBounds ?? [preset.minMidi, preset.maxMidi];
  return {
    presetId: preset.id,
    rowId: row.id,
    rowIndex: row.rowIndex,
    rowShortLabel: row.shortLabel,
    rowName: row.rowName,
    colIndex: col.index,
    colId: col.id,
    colSublabel: col.sublabel,
    hand: col.hand,
    fingerId: col.fingerId,
    isReach: col.isReach,
    direction,
    buttonMidi,
    noteName: midiToConcertinaNoteName(buttonMidi),
    exact,
    semitoneDiff: roundedTarget - buttonMidi,
    outOfRange: roundedTarget < minBound || roundedTarget > maxBound,
  };
}

/**
 * Find all physical reed candidates matching a Concert MIDI note on the selected layout.
 * Honors optional hand constraint (`'any' | 'lh' | 'rh' | 'lower' | 'upper'`) across
 * exact matches, octave-folded fallback, and nearest diatonic button fallback.
 */
export function getCandidatesForMidi(presetId, midi, options = {}) {
  const preset = getConcertinaPreset(presetId);
  const rounded = Math.round(midi);
  const hand = normalizeHandConstraint(options.hand);
  const { startCol, endCol } = getColumnSpanForHand(hand);
  const handBounds = getHandMidiBounds(preset, hand);
  const [boundMin, boundMax] = handBounds;
  const exactMatches = [];

  for (const row of preset.rows) {
    for (let colIdx = startCol; colIdx < endCol; colIdx += 1) {
      const col = CONCERTINA_COLUMNS[colIdx];
      if (row.push[colIdx] === rounded) {
        exactMatches.push(buildButtonCandidate(preset, row, col, 'push', rounded, rounded, true, handBounds));
      }
      if (row.pull[colIdx] === rounded) {
        exactMatches.push(buildButtonCandidate(preset, row, col, 'pull', rounded, rounded, true, handBounds));
      }
    }
  }

  if (exactMatches.length > 0) {
    return exactMatches;
  }

  // Fallback 1: If out of hand/box range, check octave-folded exact pitch class inside playable range
  const outOfRange = rounded < boundMin || rounded > boundMax;
  if (outOfRange) {
    let folded = rounded;
    while (folded < boundMin) folded += 12;
    while (folded > boundMax) folded -= 12;

    const foldedMatches = [];
    for (const row of preset.rows) {
      for (let colIdx = startCol; colIdx < endCol; colIdx += 1) {
        const col = CONCERTINA_COLUMNS[colIdx];
        if (row.push[colIdx] === folded) {
          foldedMatches.push(buildButtonCandidate(preset, row, col, 'push', folded, rounded, false, handBounds));
        }
        if (row.pull[colIdx] === folded) {
          foldedMatches.push(buildButtonCandidate(preset, row, col, 'pull', folded, rounded, false, handBounds));
        }
      }
    }
    if (foldedMatches.length > 0) {
      return foldedMatches;
    }
  }

  // Fallback 2: Nearest diatonic/chromatic reed within the allowed hand columns
  let bestDist = Infinity;
  let nearest = [];
  for (const row of preset.rows) {
    for (let colIdx = startCol; colIdx < endCol; colIdx += 1) {
      const col = CONCERTINA_COLUMNS[colIdx];
      for (const dir of ['push', 'pull']) {
        const btnMidi = row[dir][colIdx];
        const dist = Math.abs(btnMidi - rounded);
        if (dist < bestDist) {
          bestDist = dist;
          nearest = [buildButtonCandidate(preset, row, col, dir, btnMidi, rounded, false, handBounds)];
        } else if (dist === bestDist) {
          nearest.push(buildButtonCandidate(preset, row, col, dir, btnMidi, rounded, false, handBounds));
        }
      }
    }
  }
  return nearest;
}

/**
 * Find the octave shift (-2..+2) that puts the maximum share of notes on exact buttons
 * within the preset's comfortable melodic range (and respects optional `note.handRole`).
 */
export function autoFitConcertinaOctave(notes, presetId = '30_cg_wheatstone') {
  if (!notes || notes.length === 0) return 0;
  const preset = getConcertinaPreset(presetId);
  const [comfortMin, comfortMax] = preset.comfortableRange;
  const boundsByHand = {
    any: [comfortMin, comfortMax],
    lh: getHandMidiBounds(preset, 'lh'),
    rh: getHandMidiBounds(preset, 'rh'),
  };
  const candidateShifts = [0, 1, -1, 2, -2];

  let bestShift = 0;
  let bestScore = -Infinity;

  for (const shift of candidateShifts) {
    let score = 0;
    for (const n of notes) {
      const hand = normalizeHandConstraint(n.handRole);
      const [hMin, hMax] = boundsByHand[hand];
      const shifted = Math.round(n.midi + shift * 12);
      const candidates = getCandidatesForMidi(preset.id, shifted, { hand });
      const isExact = candidates.some((c) => c.exact);
      const inRange = shifted >= hMin && shifted <= hMax;
      if (isExact) score += hand === 'any' ? 2 : 4;
      if (inRange) score += hand === 'any' ? 3 : 2;
      if (shifted < (hand === 'any' ? preset.minMidi : hMin) || shifted > (hand === 'any' ? preset.maxMidi : hMax)) {
        score -= 6;
      }
    }
    if (score > bestScore || (score === bestScore && Math.abs(shift) < Math.abs(bestShift))) {
      bestScore = score;
      bestShift = shift;
    }
  }

  return bestShift;
}

function getQuantile(sortedNums, frac) {
  if (sortedNums.length === 0) return 60;
  const idx = Math.max(0, Math.min(sortedNums.length - 1, Math.floor((sortedNums.length - 1) * frac)));
  return sortedNums[idx];
}

function computeSplitBellowsCompatibility(upperNotes, lowerNotes, shiftSemitones, presetId) {
  const combined = [];
  for (const n of upperNotes) {
    combined.push({ startTime: n.startTime, midi: Math.round(n.midi + shiftSemitones), hand: 'rh' });
  }
  for (const n of lowerNotes) {
    combined.push({ startTime: n.startTime, midi: Math.round(n.midi + shiftSemitones), hand: 'lh' });
  }
  if (combined.length === 0) return 0;
  combined.sort((a, b) => a.startTime - b.startTime);

  const clusters = [];
  for (const item of combined) {
    const prev = clusters[clusters.length - 1];
    if (prev && item.startTime - prev[0].startTime <= 0.035) {
      prev.push(item);
    } else {
      clusters.push([item]);
    }
  }

  let compatible = 0;
  const limit = Math.min(clusters.length, 450);
  for (let i = 0; i < limit; i += 1) {
    const cl = clusters[i];
    let canPush = true;
    let canPull = true;
    for (const item of cl) {
      const cands = getCandidatesForMidi(presetId, item.midi, { hand: item.hand });
      if (!cands.some((c) => c.exact && c.direction === 'push')) canPush = false;
      if (!cands.some((c) => c.exact && c.direction === 'pull')) canPull = false;
    }
    if (canPush || canPull) compatible += 1;
  }
  return compatible / Math.max(1, limit);
}

/**
 * Automatically detect whether a multi-track MIDI cleanly partitions into complementary
 * upper (`RH` / `Upper`) and lower (`LH` / `Lower`) pitch registers for Concertina or Piano.
 */
export function recommendSplitTracks(parsedMidi, instrumentId = 'concertina', options = {}) {
  const empty = {
    canAutoSplit: false,
    lowerTrackIndex: null,
    upperTrackIndex: null,
    suggestedOctaveShift: 0,
  };
  const tracks = parsedMidi?.tracks ?? [];
  if (tracks.length < 2 || (instrumentId !== 'concertina' && instrumentId !== 'piano')) {
    return empty;
  }

  const candidateTracks = tracks
    .map((track, index) => {
      const lowerName = String(track.name || '').toLowerCase();
      if (track.isPercussion || track.noteCount < 4 || lowerName.includes('drum') || lowerName.includes('drone')) {
        return null;
      }
      const midis = track.notes.map((n) => n.midi).sort((a, b) => a - b);
      const avgMidi = midis.reduce((s, m) => s + m, 0) / midis.length;
      return {
        index,
        track,
        lowerName,
        avgMidi,
        p25: getQuantile(midis, 0.25),
        p75: getQuantile(midis, 0.75),
      };
    })
    .filter(Boolean);

  if (candidateTracks.length < 2) {
    return empty;
  }

  const presetId = options.concertinaPreset ?? '30_cg_wheatstone';
  let best = null;

  for (const upper of candidateTracks) {
    for (const lower of candidateTracks) {
      if (upper.index === lower.index) continue;
      const avgGap = upper.avgMidi - lower.avgMidi;
      if (avgGap < 6.5 || upper.track.maxMidi <= lower.track.maxMidi) continue;
      if (upper.p25 < lower.p75 - 3) continue;

      let score =
        Math.min(upper.track.noteCount, 400) * 0.12 +
        Math.min(lower.track.noteCount, 400) * 0.1 +
        Math.min(avgGap, 24) * 2.0 +
        (upper.track.monophonyRatio - lower.track.monophonyRatio) * 25;

      if (upper.lowerName.includes('melody') || upper.lowerName.includes('rh') || upper.lowerName.includes('right')) {
        score += 20;
      }
      if (
        lower.lowerName.includes('chord') ||
        lower.lowerName.includes('lh') ||
        lower.lowerName.includes('left') ||
        lower.lowerName.includes('accomp')
      ) {
        score += 20;
      }

      let suggestedOctaveShift = 0;
      if (instrumentId === 'concertina') {
        const tagged = [
          ...upper.track.notes.slice(0, 400).map((n) => ({ midi: n.midi, handRole: 'rh' })),
          ...lower.track.notes.slice(0, 400).map((n) => ({ midi: n.midi, handRole: 'lh' })),
        ];
        suggestedOctaveShift = autoFitConcertinaOctave(tagged, presetId);
        const shiftSt = suggestedOctaveShift * 12;

        let rhExact = 0;
        for (const n of upper.track.notes) {
          if (getCandidatesForMidi(presetId, n.midi + shiftSt, { hand: 'rh' }).some((c) => c.exact)) {
            rhExact += 1;
          }
        }
        let lhExact = 0;
        for (const n of lower.track.notes) {
          if (getCandidatesForMidi(presetId, n.midi + shiftSt, { hand: 'lh' }).some((c) => c.exact)) {
            lhExact += 1;
          }
        }

        const rhRatio = rhExact / Math.max(1, upper.track.notes.length);
        const lhRatio = lhExact / Math.max(1, lower.track.notes.length);
        const compatRatio = computeSplitBellowsCompatibility(upper.track.notes, lower.track.notes, shiftSt, presetId);

        if (rhRatio < 0.85 || lhRatio < 0.85 || compatRatio < 0.85) {
          continue;
        }
        score += rhRatio * 60 + lhRatio * 60 + compatRatio * 50;
      }

      if (!best || score > best.score) {
        best = {
          canAutoSplit: true,
          lowerTrackIndex: lower.index,
          upperTrackIndex: upper.index,
          suggestedOctaveShift,
          score,
        };
      }
    }
  }

  return best
    ? {
        canAutoSplit: true,
        lowerTrackIndex: best.lowerTrackIndex,
        upperTrackIndex: best.upperTrackIndex,
        suggestedOctaveShift: best.suggestedOctaveShift,
      }
    : empty;
}

/**
 * Calibrate tuning offset (A=440..445+ Hz heritage reeds vs modern A=440 Hz)
 * against the preset's reference Home R6 Push reed (C5 on C/G, G4 on G/D).
 */
export function classifyConcertinaCalibrationNote(detectedMidiFloat, presetId = '30_cg_wheatstone') {
  const preset = getConcertinaPreset(presetId);
  const ref = preset.calibrationRef;
  const nearestMidi = Math.round(detectedMidiFloat);
  const diffSemitones = detectedMidiFloat - ref.midi;
  const matchedReference = Math.abs(diffSemitones) <= 1.0;
  const tuningOffsetCents = matchedReference ? Math.max(-100, Math.min(100, Math.round(diffSemitones * 100))) : 0;
  const estimatedA4Hz = Number((440 * 2 ** (tuningOffsetCents / 1200)).toFixed(1));

  return {
    presetId: preset.id,
    presetLabel: preset.label,
    matchedReference,
    buttonLabel: ref.buttonLabel,
    expectedMidi: ref.midi,
    expectedNoteName: ref.noteName,
    nearestMidi,
    nearestNoteName: midiToNoteName(nearestMidi),
    tuningOffsetCents,
    estimatedA4Hz,
  };
}
