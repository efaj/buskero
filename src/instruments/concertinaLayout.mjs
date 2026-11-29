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
