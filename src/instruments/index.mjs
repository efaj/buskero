import * as concertina from './concertina.mjs';
import * as piano from './piano.mjs';
import * as saxophone from './saxophone.mjs';
import * as strings from './strings.mjs';

export const INSTRUMENTS = {
  strings,
  saxophone,
  concertina,
  piano,
};

export function getInstrumentModule(id) {
  return INSTRUMENTS[id] ?? strings;
}

export function mapTrackNotesToHighway(instrumentId, shiftedNotes, options = {}) {
  const mod = getInstrumentModule(instrumentId);
  if (instrumentId === 'concertina' && typeof mod.mapSequenceToHighway === 'function') {
    return mod.mapSequenceToHighway(shiftedNotes, options);
  }

  const config = mod.getHighwayConfig({
    notes: shiftedNotes,
    stringsPreset: options.stringsPreset,
    saxTransposition: options.saxTransposition,
    concertinaPreset: options.concertinaPreset,
  });

  let prevMidi = null;
  const mappedNotes = shiftedNotes.map((n) => {
    const mapped = mod.mapNoteToHighway(n.midi, {
      preferFourthFinger: options.preferFourthFinger,
      stringsPreset: options.stringsPreset,
      saxTransposition: options.saxTransposition,
      concertinaPreset: options.concertinaPreset,
      minKey: config.minKey,
      maxKey: config.maxKey,
      prevMidi,
    });
    prevMidi = n.midi;
    return {
      ...n,
      ...mapped,
    };
  });

  return { mappedNotes, config };
}
