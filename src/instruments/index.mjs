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
  if (
    (instrumentId === 'concertina' || instrumentId === 'strings' || instrumentId === 'piano') &&
    typeof mod.mapSequenceToHighway === 'function'
  ) {
    return mod.mapSequenceToHighway(shiftedNotes, options);
  }

  const config = mod.getHighwayConfig({
    notes: shiftedNotes,
    stringsPreset: options.stringsPreset,
    saxTransposition: options.saxTransposition,
    concertinaPreset: options.concertinaPreset,
    pianoMinKey: options.pianoMinKey,
    pianoMaxKey: options.pianoMaxKey,
  });

  const prevMidiByRole = { any: null, lower: null, upper: null };
  const mappedNotes = shiftedNotes.map((n) => {
    const role = n.handRole === 'lower' || n.handRole === 'upper' ? n.handRole : 'any';
    const mapped = mod.mapNoteToHighway(n.midi, {
      preferFourthFinger: options.preferFourthFinger,
      stringsPreset: options.stringsPreset,
      saxTransposition: options.saxTransposition,
      concertinaPreset: options.concertinaPreset,
      minKey: config.minKey,
      maxKey: config.maxKey,
      handRole: role,
      prevMidi: prevMidiByRole[role],
    });
    prevMidiByRole[role] = n.midi;
    return {
      ...n,
      ...mapped,
    };
  });

  return { mappedNotes, config };
}
