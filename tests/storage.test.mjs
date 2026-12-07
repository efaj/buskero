import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildScoreKey,
  createLocalStore,
  DEFAULT_MIC_SETTINGS,
  DEFAULT_PREFERENCES,
  normalizeFolderPath,
  sanitizePreferences,
} from '../src/storage/localStore.mjs';
import { computeSongHashId, createSongLibraryStore, MAX_MIDI_BYTES } from '../src/storage/songLibraryStore.mjs';

function makeFakeLocalStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('localStore clamps invalid preferences and persists per-song track settings', () => {
  const store = createLocalStore({ storage: makeFakeLocalStorage() });
  assert.deepEqual(store.loadPreferences(), DEFAULT_PREFERENCES);

  const saved = store.savePreferences({
    instrumentId: 'invalid-instrument',
    stringsPreset: 'violin_5',
    viewMode: '3d',
    tempoPct: 999,
    tuningOffsetCents: -250,
    rmsThreshold: 0.001,
  });

  assert.equal(saved.instrumentId, 'strings');
  assert.equal(saved.stringsPreset, 'violin_5');
  assert.equal(saved.viewMode, '3d');
  assert.equal(saved.tempoPct, 150);
  assert.equal(saved.tuningOffsetCents, -100);
  assert.equal(saved.rmsThreshold, 0.004);
  assert.equal(store.savePreferences({ stringsPreset: 'bad-preset' }).stringsPreset, 'violin_4');
  assert.equal(store.savePreferences({ stringsPreset: 'viola_4' }).stringsPreset, 'viola_4');

  store.saveSongSettings('custom:abc', { leadTrackIndex: 2, octaveShift: -1, semitoneTranspose: 3 });
  assert.deepEqual(store.getSongSettings('custom:abc'), {
    leadTrackIndex: 2,
    octaveShift: -1,
    semitoneTranspose: 3,
  });
});

test('localStore starts with zero fake hi-scores and isolates personal records by track/instrument/mode', () => {
  const store = createLocalStore({ storage: makeFakeLocalStorage() });
  assert.equal(
    store.getBestScore({ songId: 'ode-to-joy', leadTrackIndex: 0, instrumentId: 'strings', playMode: 'realtime' }),
    null,
  );
  assert.equal(store.getStorageSummary().scoreCount, 0);

  const run1 = store.recordCompletedRun({
    songId: 'ode-to-joy',
    leadTrackIndex: 0,
    instrumentId: 'strings',
    playMode: 'realtime',
    score: 2400,
    accuracy: 92,
    maxCombo: 18,
    tempoPct: 100,
  });
  assert.equal(run1.isNewBest, true);
  assert.equal(run1.record.bestScore, 2400);

  // Lower score does not overwrite personal best, but increments completions
  const run2 = store.recordCompletedRun({
    songId: 'ode-to-joy',
    leadTrackIndex: 0,
    instrumentId: 'strings',
    playMode: 'realtime',
    score: 1800,
    accuracy: 85,
    maxCombo: 10,
    tempoPct: 100,
  });
  assert.equal(run2.isNewBest, false);
  assert.equal(run2.record.bestScore, 2400);
  assert.equal(run2.record.completions, 2);

  // Wait mode is stored separately from Real-Time mode
  assert.equal(
    store.getBestScore({ songId: 'ode-to-joy', leadTrackIndex: 0, instrumentId: 'strings', playMode: 'wait' }),
    null,
  );
  assert.notEqual(
    buildScoreKey({ songId: 'ode-to-joy', leadTrackIndex: 0, instrumentId: 'strings', playMode: 'realtime' }),
    buildScoreKey({ songId: 'ode-to-joy', leadTrackIndex: 0, instrumentId: 'strings', playMode: 'wait' }),
  );

  store.clearAllLocalStore();
  assert.equal(store.getStorageSummary().scoreCount, 0);
  assert.equal(
    store.getBestScore({ songId: 'ode-to-joy', leadTrackIndex: 0, instrumentId: 'strings', playMode: 'realtime' }),
    null,
  );
});

test('sanitizePreferences falls back cleanly on corrupt input', () => {
  const clean = sanitizePreferences(null);
  assert.deepEqual(clean, DEFAULT_PREFERENCES);
});

test('songLibraryStore deduplicates uploaded MIDI bytes by SHA-256 and supports delete/clear', async () => {
  const lib = createSongLibraryStore({ indexedDBRef: null });
  const midiA = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0, 1, 0, 1, 1, 0xe0]);
  const expectedId = await computeSongHashId(midiA);

  const saved1 = await lib.saveCustomSong({
    fileName: 'autumn-leaves.mid',
    title: 'Autumn Leaves',
    midiBytes: midiA,
    bpm: 112,
    durationSec: 42,
    trackCount: 2,
  });
  assert.equal(saved1.id, expectedId);

  // Re-uploading identical bytes deduplicates to the same ID
  const saved2 = await lib.saveCustomSong({
    fileName: 'autumn-leaves-copy.mid',
    title: 'Autumn Leaves Copy',
    midiBytes: midiA,
    bpm: 112,
    durationSec: 42,
    trackCount: 2,
  });
  assert.equal(saved2.id, expectedId);

  const list = await lib.listCustomSongs();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Autumn Leaves Copy');

  const loaded = await lib.getCustomSong(expectedId);
  assert.deepEqual(loaded.midiBytes, midiA);

  await lib.deleteCustomSong(expectedId);
  assert.equal((await lib.listCustomSongs()).length, 0);

  await assert.rejects(() => lib.saveCustomSong({ midiBytes: new Uint8Array(0) }), /empty/i);
  await assert.rejects(() => lib.saveCustomSong({ midiBytes: new Uint8Array(MAX_MIDI_BYTES + 1) }), /10 MB/);
});

test('normalizeFolderPath, collapsedFolders, privacyBannerDismissed, and song folder updates persist cleanly', async () => {
  assert.equal(normalizeFolderPath('  /Jazz//Standards/ '), 'Jazz/Standards');
  assert.equal(normalizeFolderPath('../Built-in Songs'), '');
  assert.equal(normalizeFolderPath('Uploaded Songs/Sub'), '');

  const store = createLocalStore({ storage: makeFakeLocalStorage() });
  const prefs = store.savePreferences({
    customFolders: ['Jazz/Standards', 'Classical', 'Jazz/Standards'],
    collapsedFolders: ['builtin', 'builtin', 'folder:Jazz'],
    lobbySetupCollapsed: true,
    privacyBannerDismissed: true,
  });

  assert.deepEqual(prefs.customFolders, ['Classical', 'Jazz/Standards']);
  assert.deepEqual(prefs.collapsedFolders, ['builtin', 'folder:Jazz']);
  assert.equal(prefs.lobbySetupCollapsed, true);
  assert.equal(prefs.privacyBannerDismissed, true);

  const lib = createSongLibraryStore({ indexedDBRef: null });
  const midi = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0]);
  const saved = await lib.saveCustomSong({ title: 'Modal Jam', midiBytes: midi, folderPath: 'Jazz/Standards' });
  assert.equal(saved.folderPath, 'Jazz/Standards');

  const moved = await lib.updateCustomSongFolder(saved.id, 'Classical');
  assert.equal(moved.folderPath, 'Classical');

  await lib.clearFolderPrefixFromSongs('Classical');
  const list = await lib.listCustomSongs();
  assert.equal(list[0].folderPath, '');
});

test('localStore isolates micSettings per instrument and migrates legacy flat calibration cleanly', () => {
  const store = createLocalStore({ storage: makeFakeLocalStorage() });
  assert.deepEqual(store.getMicSettings('strings'), DEFAULT_MIC_SETTINGS);
  assert.deepEqual(store.getMicSettings('saxophone'), DEFAULT_MIC_SETTINGS);

  store.saveMicSettings('saxophone', {
    tuningOffsetCents: -34,
    rmsThreshold: 0.018,
    roomFilterEnabled: true,
  });

  assert.deepEqual(store.getMicSettings('saxophone'), {
    tuningOffsetCents: -34,
    rmsThreshold: 0.018,
    roomFilterEnabled: true,
  });
  assert.deepEqual(store.getMicSettings('strings'), DEFAULT_MIC_SETTINGS);

  // Legacy flat preferences migrate onto the previously active instrument profile
  const migrated = sanitizePreferences({
    instrumentId: 'saxophone',
    tuningOffsetCents: -28,
    rmsThreshold: 0.016,
  });
  assert.equal(migrated.micSettings.saxophone.tuningOffsetCents, -28);
  assert.equal(migrated.micSettings.saxophone.rmsThreshold, 0.016);
  assert.deepEqual(migrated.micSettings.strings, DEFAULT_MIC_SETTINGS);
  assert.equal(migrated.tuningOffsetCents, -28);

  // Legacy 'violin' identifiers migrate seamlessly to canonical 'strings'
  const migratedViolin = sanitizePreferences({
    instrumentId: 'violin',
    violinPreferFourth: true,
    micSettings: {
      violin: { tuningOffsetCents: 14, rmsThreshold: 0.016, roomFilterEnabled: false },
    },
  });
  assert.equal(migratedViolin.instrumentId, 'strings');
  assert.equal(migratedViolin.stringsPreferFourth, true);
  assert.equal('violinPreferFourth' in migratedViolin, false);
  assert.deepEqual(migratedViolin.micSettings.strings, {
    tuningOffsetCents: 14,
    rmsThreshold: 0.016,
    roomFilterEnabled: false,
  });

  // Concertina mic profile + sub-instrument preset/solver/polyphony stay isolated and clamped
  const cPrefs = store.savePreferences({
    instrumentId: 'concertina',
    concertinaPreset: '30_cg_jeffries',
    concertinaSolverMode: 'trad_flow',
    concertinaPolyphonyMode: 'accompaniment_guides',
    clarityThreshold: 0.86,
    tuningOffsetCents: 12,
  });
  assert.equal(cPrefs.instrumentId, 'concertina');
  assert.equal(cPrefs.concertinaPreset, '30_cg_jeffries');
  assert.equal(cPrefs.concertinaSolverMode, 'trad_flow');
  assert.equal(cPrefs.concertinaPolyphonyMode, 'accompaniment_guides');
  assert.equal(store.getMicSettings('concertina').clarityThreshold, 0.86);
  assert.equal(store.getMicSettings('concertina').tuningOffsetCents, 12);
  assert.deepEqual(store.getMicSettings('strings'), DEFAULT_MIC_SETTINGS);
  assert.equal(
    store.savePreferences({ concertinaPreset: 'bad', clarityThreshold: 2.0 }).concertinaPreset,
    '30_cg_wheatstone',
  );
  assert.equal(store.getMicSettings('concertina').clarityThreshold, 0.92);

  // Split-track per-song persistence & trackKey personal record isolation
  store.saveSongSettings('wellerman-shanty', {
    leadTrackIndex: 0,
    octaveShift: 0,
    semitoneTranspose: 0,
    trackRoutingMode: 'split_tracks',
    lowerTrackIndex: 1,
    upperTrackIndex: 0,
  });
  assert.deepEqual(store.getSongSettings('wellerman-shanty'), {
    leadTrackIndex: 0,
    octaveShift: 0,
    semitoneTranspose: 0,
    trackRoutingMode: 'split_tracks',
    lowerTrackIndex: 1,
    upperTrackIndex: 0,
  });

  const expPrefs = store.savePreferences({
    concertinaPolyphonyMode: 'polyphonic_experimental',
    stringsPolyphonyEnabled: true,
    polyphonicPresetConstraints: false,
    pianoLayoutMode: 'classic_88',
    pianoHighwayOctaves: 2,
    pianoLhOctave: 'auto',
    pianoRhOctave: '5',
    pianoOctaveFlexible: true,
    pianoSynthMonitor: true,
    midiDeviceConfigs: {
      'JUNO-Di': { handRole: 'rh', octaveShift: 1 },
      'Oxygen Pro 61 MIDI DIN': { handRole: 'auto', octaveShift: 0 },
      'Neutral Device': { handRole: 'auto', octaveShift: 0 },
    },
    latencyOffsetMs: 320,
    castReceiverAppId: '  ef1a139f ',
    castDimLocalStage: false,
  });
  assert.equal(expPrefs.concertinaPolyphonyMode, 'polyphonic_experimental');
  assert.equal(expPrefs.stringsPolyphonyEnabled, true);
  assert.equal(expPrefs.polyphonicPresetConstraints, false);
  assert.equal(expPrefs.pianoLayoutMode, 'classic_88');
  assert.equal(expPrefs.pianoHighwayOctaves, 2);
  assert.equal(expPrefs.pianoLhOctave, 'auto');
  assert.equal(expPrefs.pianoRhOctave, '5');
  assert.equal(expPrefs.pianoOctaveFlexible, true);
  assert.equal(expPrefs.pianoSynthMonitor, true);
  assert.deepEqual(expPrefs.midiDeviceConfigs, {
    'JUNO-Di': { handRole: 'rh', octaveShift: 1 },
    'Oxygen Pro 61 MIDI DIN': { handRole: 'auto', octaveShift: 0 },
  });
  assert.equal(expPrefs.latencyOffsetMs, 320);
  assert.equal(expPrefs.castReceiverAppId, 'ef1a139f');
  assert.equal(expPrefs.castDimLocalStage, false);
  assert.equal(store.savePreferences({ latencyOffsetMs: 999, castReceiverAppId: 'bad url!' }).latencyOffsetMs, 400);
  assert.equal(store.loadPreferences().castReceiverAppId, '');
  assert.equal(DEFAULT_PREFERENCES.stringsPolyphonyEnabled, false);
  assert.equal(DEFAULT_PREFERENCES.polyphonicPresetConstraints, true);
  assert.equal(DEFAULT_PREFERENCES.castDimLocalStage, true);

  assert.notEqual(
    buildScoreKey({ songId: 'wellerman-shanty', leadTrackIndex: 0, instrumentId: 'concertina', playMode: 'realtime' }),
    buildScoreKey({
      songId: 'wellerman-shanty',
      leadTrackIndex: 0,
      trackKey: 's1-0',
      instrumentId: 'concertina',
      playMode: 'realtime',
    }),
  );
});
