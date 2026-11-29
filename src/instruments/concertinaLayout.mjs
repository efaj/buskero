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
