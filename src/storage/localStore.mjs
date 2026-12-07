import { isAuxiliaryMidiPort } from '../audio/midiInput.mjs';
import { sanitizeCalibrationProfile } from '../audio/pitchCalibration.mjs';

export const PREFS_STORAGE_KEY = 'buskero:prefs:v1';
export const SCORES_STORAGE_KEY = 'buskero:scores:v1';

const VALID_INSTRUMENTS = new Set(['strings', 'saxophone', 'concertina', 'piano']);
const VALID_VIEW_MODES = new Set(['auto', '2d', '3d']);
const VALID_PLAY_MODES = new Set(['realtime', 'wait']);
const VALID_STRINGS_PRESETS = new Set(['violin_4', 'violin_5', 'viola_4']);
const VALID_SAX_TRANSPOSITIONS = new Set(['alto_eb', 'tenor_bb', 'soprano_bb', 'concert_c']);
const VALID_CONCERTINA_PRESETS = new Set(['30_cg_wheatstone', '30_cg_jeffries', '30_gd_wheatstone', '20_cg']);
const VALID_CONCERTINA_SOLVER_MODES = new Set(['beginner', 'trad_flow']);
const VALID_CONCERTINA_POLYPHONY_MODES = new Set(['monophonic', 'accompaniment_guides', 'polyphonic_experimental']);
const VALID_PIANO_LAYOUT_MODES = new Set(['condensed', 'classic', 'classic_88']);
const VALID_PIANO_LH_OCTAVES = new Set(['auto', '1', '2', '3', '4']);
const VALID_PIANO_RH_OCTAVES = new Set(['auto', '3', '4', '5', '6']);
const VALID_MIDI_HAND_ROLES = new Set(['auto', 'lh', 'rh', 'ignore']);
const RESERVED_FOLDER_NAMES = new Set(['built-in songs', 'built-in', 'uploaded songs', 'uploaded']);

function normalizeInstrumentId(raw) {
  if (raw === 'violin') return 'strings';
  return VALID_INSTRUMENTS.has(raw) ? raw : DEFAULT_PREFERENCES.instrumentId;
}

function getMicProfileKey(instrumentId) {
  if (instrumentId === 'saxophone') return 'saxophone';
  if (instrumentId === 'concertina') return 'concertina';
  return 'strings';
}

export function normalizeFolderPath(raw) {
  if (typeof raw !== 'string') return '';
  const segments = raw
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..')
    .slice(0, 4)
    .map((s) => s.slice(0, 48));
  if (segments.length === 0) return '';
  if (RESERVED_FOLDER_NAMES.has(segments[0].toLowerCase())) {
    return '';
  }
  return segments.join('/');
}

export const DEFAULT_MIC_SETTINGS = Object.freeze({
  rmsThreshold: 0.012,
  tuningOffsetCents: 0,
  roomFilterEnabled: false,
});

export const DEFAULT_CONCERTINA_MIC_SETTINGS = Object.freeze({
  rmsThreshold: 0.014,
  tuningOffsetCents: 0,
  roomFilterEnabled: false,
  clarityThreshold: 0.78,
});

export const DEFAULT_PREFERENCES = Object.freeze({
  instrumentId: 'strings',
  viewMode: 'auto',
  playMode: 'realtime',
  tempoPct: 100,
  lookaheadSec: 2.5,
  stringsPreset: 'violin_4',
  stringsPreferFourth: false,
  stringsPolyphonyEnabled: false,
  saxTransposition: 'alto_eb',
  concertinaPreset: '30_cg_wheatstone',
  concertinaSolverMode: 'beginner',
  concertinaPolyphonyMode: 'monophonic',
  polyphonicPresetConstraints: true,
  pianoLayoutMode: 'condensed',
  pianoHighwayOctaves: 3,
  pianoLhOctave: '2',
  pianoRhOctave: '4',
  pianoSplitMidi: 60,
  pianoOctaveFlexible: false,
  pianoSynthMonitor: false,
  midiDeviceConfigs: {},
  backingVolumePct: 70,
  leadVolumePct: 60,
  leadGuideUserOverride: false,
  latencyOffsetMs: 0,
  castReceiverAppId: '',
  castDimLocalStage: true,
  rmsThreshold: DEFAULT_MIC_SETTINGS.rmsThreshold,
  tuningOffsetCents: DEFAULT_MIC_SETTINGS.tuningOffsetCents,
  roomFilterEnabled: DEFAULT_MIC_SETTINGS.roomFilterEnabled,
  micSettings: Object.freeze({
    strings: DEFAULT_MIC_SETTINGS,
    saxophone: DEFAULT_MIC_SETTINGS,
    concertina: DEFAULT_CONCERTINA_MIC_SETTINGS,
  }),
  selectedSongId: 'ode-to-joy',
  songSettings: {},
  collapsedFolders: [],
  customFolders: [],
  lobbySetupCollapsed: false,
  privacyBannerDismissed: false,
  calibrationProfiles: {},
});

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function sanitizeSongSettings(rawMap) {
  if (!rawMap || typeof rawMap !== 'object') return {};
  const entries = Object.entries(rawMap).slice(0, 100);
  const clean = {};
  for (const [songId, cfg] of entries) {
    if (!songId || typeof cfg !== 'object' || cfg === null) continue;
    const entry = {
      leadTrackIndex: Math.max(0, Math.round(clampNumber(cfg.leadTrackIndex, 0, 128, 0))),
      octaveShift: Math.round(clampNumber(cfg.octaveShift, -2, 2, 0)),
      semitoneTranspose: Math.round(clampNumber(cfg.semitoneTranspose, -6, 6, 0)),
    };
    if (cfg.trackRoutingMode !== undefined) {
      entry.trackRoutingMode = cfg.trackRoutingMode === 'split_tracks' ? 'split_tracks' : 'single';
    }
    if (cfg.lowerTrackIndex !== undefined) {
      entry.lowerTrackIndex =
        cfg.lowerTrackIndex === null ? null : Math.max(0, Math.round(clampNumber(cfg.lowerTrackIndex, 0, 128, 0)));
    }
    if (cfg.upperTrackIndex !== undefined) {
      entry.upperTrackIndex =
        cfg.upperTrackIndex === null ? null : Math.max(0, Math.round(clampNumber(cfg.upperTrackIndex, 0, 128, 0)));
    }
    clean[songId] = entry;
  }
  return clean;
}

function sanitizeCastAppId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^[A-Za-z0-9_-]{4,16}$/.test(trimmed) ? trimmed : '';
}

function sanitizeMidiDeviceConfigs(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const clean = {};
  let count = 0;
  for (const [deviceKey, cfg] of Object.entries(rawMap)) {
    if (count >= 16) break;
    const key = String(deviceKey || '')
      .trim()
      .slice(0, 120);
    if (!key || !cfg || typeof cfg !== 'object') continue;
    const octaveShift = Math.round(clampNumber(cfg.octaveShift, -2, 2, 0));
    const handRole = VALID_MIDI_HAND_ROLES.has(cfg.handRole) ? cfg.handRole : 'auto';
    if (octaveShift === 0 && handRole === 'auto' && !isAuxiliaryMidiPort(key)) continue;
    clean[key] = { octaveShift, handRole };
    count += 1;
  }
  return clean;
}

function sanitizeCollapsedFolders(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed.length > 0 && trimmed.length <= 220) {
      seen.add(trimmed);
      if (seen.size >= 200) break;
    }
  }
  return Array.from(seen);
}

function sanitizeCustomFolders(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  for (const item of raw) {
    const norm = normalizeFolderPath(item);
    if (norm.length > 0) {
      seen.add(norm);
      if (seen.size >= 100) break;
    }
  }
  return Array.from(seen).toSorted((a, b) => a.localeCompare(b));
}

function sanitizeMicProfile(raw, fallback = DEFAULT_MIC_SETTINGS, { includeClarity = false } = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const profile = {
    rmsThreshold: Number(clampNumber(src.rmsThreshold, 0.004, 0.04, fallback.rmsThreshold).toFixed(3)),
    tuningOffsetCents: Math.round(clampNumber(src.tuningOffsetCents, -100, 100, fallback.tuningOffsetCents)),
    roomFilterEnabled:
      src.roomFilterEnabled !== undefined ? Boolean(src.roomFilterEnabled) : Boolean(fallback.roomFilterEnabled),
  };
  if (includeClarity) {
    profile.clarityThreshold = Number(
      clampNumber(src.clarityThreshold, 0.55, 0.92, fallback.clarityThreshold ?? 0.78).toFixed(2),
    );
  }
  return profile;
}

function sanitizeCalibrationProfilesMap(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const clean = {};
  let count = 0;
  for (const [presetKey, profile] of Object.entries(rawMap)) {
    if (count >= 24) break;
    if (!presetKey || typeof presetKey !== 'string') continue;
    const sanitized = sanitizeCalibrationProfile({ ...profile, presetKey });
    if (sanitized) {
      clean[presetKey] = sanitized;
      count += 1;
    }
  }
  return clean;
}

export function sanitizePreferences(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const instrumentId = normalizeInstrumentId(src.instrumentId);
  const activeMicKey = getMicProfileKey(instrumentId);
  const legacyProfile = sanitizeMicProfile(src, DEFAULT_MIC_SETTINGS);

  const micSettings =
    src.micSettings && typeof src.micSettings === 'object'
      ? {
          strings: sanitizeMicProfile(src.micSettings.strings ?? src.micSettings.violin, DEFAULT_MIC_SETTINGS),
          saxophone: sanitizeMicProfile(src.micSettings.saxophone, DEFAULT_MIC_SETTINGS),
          concertina: sanitizeMicProfile(src.micSettings.concertina, DEFAULT_CONCERTINA_MIC_SETTINGS, {
            includeClarity: true,
          }),
        }
      : {
          strings: activeMicKey === 'strings' ? legacyProfile : { ...DEFAULT_MIC_SETTINGS },
          saxophone: activeMicKey === 'saxophone' ? legacyProfile : { ...DEFAULT_MIC_SETTINGS },
          concertina:
            activeMicKey === 'concertina'
              ? sanitizeMicProfile(src, DEFAULT_CONCERTINA_MIC_SETTINGS, { includeClarity: true })
              : { ...DEFAULT_CONCERTINA_MIC_SETTINGS },
        };

  const activeProfile = micSettings[activeMicKey];

  return {
    instrumentId,
    viewMode: VALID_VIEW_MODES.has(src.viewMode) ? src.viewMode : DEFAULT_PREFERENCES.viewMode,
    playMode: VALID_PLAY_MODES.has(src.playMode) ? src.playMode : DEFAULT_PREFERENCES.playMode,
    tempoPct: Math.round(clampNumber(src.tempoPct, 25, 150, DEFAULT_PREFERENCES.tempoPct)),
    lookaheadSec: Number(clampNumber(src.lookaheadSec, 1.5, 4.0, DEFAULT_PREFERENCES.lookaheadSec).toFixed(1)),
    stringsPreset: VALID_STRINGS_PRESETS.has(src.stringsPreset) ? src.stringsPreset : DEFAULT_PREFERENCES.stringsPreset,
    stringsPreferFourth: Boolean(src.stringsPreferFourth ?? src.violinPreferFourth),
    stringsPolyphonyEnabled: Boolean(src.stringsPolyphonyEnabled),
    saxTransposition: VALID_SAX_TRANSPOSITIONS.has(src.saxTransposition)
      ? src.saxTransposition
      : DEFAULT_PREFERENCES.saxTransposition,
    concertinaPreset: VALID_CONCERTINA_PRESETS.has(src.concertinaPreset)
      ? src.concertinaPreset
      : DEFAULT_PREFERENCES.concertinaPreset,
    concertinaSolverMode: VALID_CONCERTINA_SOLVER_MODES.has(src.concertinaSolverMode)
      ? src.concertinaSolverMode
      : DEFAULT_PREFERENCES.concertinaSolverMode,
    concertinaPolyphonyMode: VALID_CONCERTINA_POLYPHONY_MODES.has(src.concertinaPolyphonyMode)
      ? src.concertinaPolyphonyMode
      : DEFAULT_PREFERENCES.concertinaPolyphonyMode,
    polyphonicPresetConstraints:
      src.polyphonicPresetConstraints !== undefined ? Boolean(src.polyphonicPresetConstraints) : true,
    pianoLayoutMode: VALID_PIANO_LAYOUT_MODES.has(src.pianoLayoutMode)
      ? src.pianoLayoutMode
      : DEFAULT_PREFERENCES.pianoLayoutMode,
    pianoHighwayOctaves: Math.round(
      clampNumber(src.pianoHighwayOctaves, 2, 5, DEFAULT_PREFERENCES.pianoHighwayOctaves),
    ),
    pianoLhOctave: VALID_PIANO_LH_OCTAVES.has(String(src.pianoLhOctave ?? ''))
      ? String(src.pianoLhOctave)
      : DEFAULT_PREFERENCES.pianoLhOctave,
    pianoRhOctave: VALID_PIANO_RH_OCTAVES.has(String(src.pianoRhOctave ?? ''))
      ? String(src.pianoRhOctave)
      : DEFAULT_PREFERENCES.pianoRhOctave,
    pianoSplitMidi: Math.round(clampNumber(src.pianoSplitMidi, 36, 84, DEFAULT_PREFERENCES.pianoSplitMidi)),
    pianoOctaveFlexible: Boolean(src.pianoOctaveFlexible),
    pianoSynthMonitor: Boolean(src.pianoSynthMonitor),
    midiDeviceConfigs: sanitizeMidiDeviceConfigs(src.midiDeviceConfigs),
    backingVolumePct: Math.round(clampNumber(src.backingVolumePct, 0, 100, DEFAULT_PREFERENCES.backingVolumePct)),
    leadVolumePct: Math.round(clampNumber(src.leadVolumePct, 0, 100, DEFAULT_PREFERENCES.leadVolumePct)),
    leadGuideUserOverride: Boolean(src.leadGuideUserOverride),
    latencyOffsetMs: Math.round(clampNumber(src.latencyOffsetMs, -200, 400, DEFAULT_PREFERENCES.latencyOffsetMs)),
    castReceiverAppId: sanitizeCastAppId(src.castReceiverAppId),
    castDimLocalStage:
      src.castDimLocalStage !== undefined ? Boolean(src.castDimLocalStage) : DEFAULT_PREFERENCES.castDimLocalStage,
    rmsThreshold: activeProfile.rmsThreshold,
    tuningOffsetCents: activeProfile.tuningOffsetCents,
    roomFilterEnabled: activeProfile.roomFilterEnabled,
    micSettings,
    selectedSongId:
      typeof src.selectedSongId === 'string' && src.selectedSongId.length > 0
        ? src.selectedSongId
        : DEFAULT_PREFERENCES.selectedSongId,
    songSettings: sanitizeSongSettings(src.songSettings),
    collapsedFolders: sanitizeCollapsedFolders(src.collapsedFolders),
    customFolders: sanitizeCustomFolders(src.customFolders),
    lobbySetupCollapsed: Boolean(src.lobbySetupCollapsed),
    privacyBannerDismissed: Boolean(src.privacyBannerDismissed),
    calibrationProfiles: sanitizeCalibrationProfilesMap(src.calibrationProfiles),
  };
}

export function buildScoreKey({
  songId,
  leadTrackIndex = 0,
  trackKey = null,
  instrumentId = 'strings',
  playMode = 'realtime',
}) {
  const safeSong = String(songId || 'unknown');
  const safeTrack = Math.max(0, Math.round(Number(leadTrackIndex) || 0));
  const cleanTrackKey =
    typeof trackKey === 'string' && trackKey.trim().length > 0 ? trackKey.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
  const trackSegment = cleanTrackKey || `t${safeTrack}`;
  const safeInst = normalizeInstrumentId(instrumentId);
  const safeMode = VALID_PLAY_MODES.has(playMode) ? playMode : 'realtime';
  return `${safeSong}::${trackSegment}::${safeInst}::${safeMode}`;
}

function createMemoryStorageAdapter() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function resolveStorageBackend(providedStorage) {
  if (providedStorage) return providedStorage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      const testKey = '__buskero_probe__';
      globalThis.localStorage.setItem(testKey, '1');
      globalThis.localStorage.removeItem(testKey);
      return globalThis.localStorage;
    }
  } catch {
    // Private browsing or blocked storage: fall back to volatile in-memory Map
  }
  return createMemoryStorageAdapter();
}

export function createLocalStore({ storage } = {}) {
  const backend = resolveStorageBackend(storage);

  function readJson(key, fallback) {
    try {
      const raw = backend.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      backend.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function loadPreferences() {
    const raw = readJson(PREFS_STORAGE_KEY, {});
    return sanitizePreferences(raw);
  }

  function savePreferences(patch = {}) {
    const current = loadPreferences();
    const nextInstrument =
      patch.instrumentId !== undefined ? normalizeInstrumentId(patch.instrumentId) : current.instrumentId;
    const targetMicKey = getMicProfileKey(nextInstrument);

    let nextMicSettings = current.micSettings;
    if (patch.micSettings && typeof patch.micSettings === 'object') {
      nextMicSettings = {
        strings: { ...current.micSettings.strings, ...(patch.micSettings.strings ?? patch.micSettings.violin) },
        saxophone: { ...current.micSettings.saxophone, ...patch.micSettings.saxophone },
        concertina: { ...current.micSettings.concertina, ...patch.micSettings.concertina },
      };
    } else if (
      patch.rmsThreshold !== undefined ||
      patch.tuningOffsetCents !== undefined ||
      patch.roomFilterEnabled !== undefined ||
      patch.clarityThreshold !== undefined
    ) {
      nextMicSettings = {
        ...current.micSettings,
        [targetMicKey]: {
          ...current.micSettings[targetMicKey],
          ...(patch.rmsThreshold !== undefined ? { rmsThreshold: patch.rmsThreshold } : {}),
          ...(patch.tuningOffsetCents !== undefined ? { tuningOffsetCents: patch.tuningOffsetCents } : {}),
          ...(patch.roomFilterEnabled !== undefined ? { roomFilterEnabled: patch.roomFilterEnabled } : {}),
          ...(patch.clarityThreshold !== undefined && targetMicKey === 'concertina'
            ? { clarityThreshold: patch.clarityThreshold }
            : {}),
        },
      };
    }

    const merged = sanitizePreferences({
      ...current,
      ...patch,
      micSettings: nextMicSettings,
      songSettings: patch.songSettings ? { ...current.songSettings, ...patch.songSettings } : current.songSettings,
      calibrationProfiles: patch.calibrationProfiles
        ? { ...current.calibrationProfiles, ...patch.calibrationProfiles }
        : current.calibrationProfiles,
    });
    writeJson(PREFS_STORAGE_KEY, merged);
    return merged;
  }

  function getCalibrationProfile(presetKey) {
    if (!presetKey) return null;
    const prefs = loadPreferences();
    return prefs.calibrationProfiles[presetKey] ?? null;
  }

  function saveCalibrationProfile(presetKey, profile) {
    if (!presetKey) return loadPreferences();
    const current = loadPreferences();
    const nextProfiles = { ...current.calibrationProfiles };
    if (profile === null) {
      delete nextProfiles[presetKey];
    } else {
      const sanitized = sanitizeCalibrationProfile({ ...profile, presetKey });
      if (sanitized) {
        nextProfiles[presetKey] = sanitized;
      }
    }
    const merged = sanitizePreferences({
      ...current,
      calibrationProfiles: nextProfiles,
    });
    writeJson(PREFS_STORAGE_KEY, merged);
    return merged;
  }

  function deleteCalibrationProfile(presetKey) {
    return saveCalibrationProfile(presetKey, null);
  }

  function getMicSettings(instrumentId = 'strings') {
    const prefs = loadPreferences();
    const key = getMicProfileKey(instrumentId);
    return { ...prefs.micSettings[key] };
  }

  function saveMicSettings(instrumentId, micPatch = {}) {
    const current = loadPreferences();
    const key = getMicProfileKey(instrumentId);
    return savePreferences({
      micSettings: {
        ...current.micSettings,
        [key]: {
          ...current.micSettings[key],
          ...micPatch,
        },
      },
    });
  }

  function saveSongSettings(songId, settings) {
    if (!songId) return loadPreferences();
    const current = loadPreferences();
    const nextEntry = {
      leadTrackIndex: settings.leadTrackIndex,
      octaveShift: settings.octaveShift,
      semitoneTranspose: settings.semitoneTranspose,
    };
    if (settings.trackRoutingMode !== undefined) {
      nextEntry.trackRoutingMode = settings.trackRoutingMode;
    }
    if (settings.lowerTrackIndex !== undefined) {
      nextEntry.lowerTrackIndex = settings.lowerTrackIndex;
    }
    if (settings.upperTrackIndex !== undefined) {
      nextEntry.upperTrackIndex = settings.upperTrackIndex;
    }
    const nextMap = {
      ...current.songSettings,
      [songId]: nextEntry,
    };
    return savePreferences({ songSettings: nextMap });
  }

  function getSongSettings(songId) {
    if (!songId) return null;
    const prefs = loadPreferences();
    return prefs.songSettings[songId] ?? null;
  }

  function loadScoresMap() {
    const raw = readJson(SCORES_STORAGE_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  function getBestScore(params) {
    const key = buildScoreKey(params);
    const scores = loadScoresMap();
    const entry = scores[key];
    return entry && typeof entry === 'object' ? { ...entry } : null;
  }

  function recordCompletedRun({
    songId,
    leadTrackIndex = 0,
    trackKey = null,
    instrumentId = 'strings',
    playMode = 'realtime',
    score = 0,
    accuracy = 0,
    maxCombo = 0,
    tempoPct = 100,
  }) {
    const key = buildScoreKey({ songId, leadTrackIndex, trackKey, instrumentId, playMode });
    const scores = loadScoresMap();
    const prev = scores[key] ?? null;
    const cleanScore = Math.max(0, Math.round(Number(score) || 0));
    const cleanAccuracy = Math.max(0, Math.min(100, Math.round(Number(accuracy) || 0)));
    const cleanCombo = Math.max(0, Math.round(Number(maxCombo) || 0));
    const cleanTempo = Math.round(clampNumber(tempoPct, 25, 150, 100));

    const isNewBest =
      !prev ||
      cleanScore > prev.bestScore ||
      (cleanScore === prev.bestScore && cleanAccuracy > prev.bestAccuracy) ||
      (cleanScore === prev.bestScore && cleanAccuracy === prev.bestAccuracy && cleanCombo > prev.bestMaxCombo);

    const nextRecord = {
      bestScore: isNewBest ? cleanScore : prev.bestScore,
      bestAccuracy: isNewBest ? cleanAccuracy : prev.bestAccuracy,
      bestMaxCombo: isNewBest ? cleanCombo : prev.bestMaxCombo,
      bestTempoPct: isNewBest ? cleanTempo : prev.bestTempoPct,
      completions: (prev?.completions ?? 0) + 1,
      updatedAt: Date.now(),
    };

    scores[key] = nextRecord;
    writeJson(SCORES_STORAGE_KEY, scores);
    return { isNewBest, record: nextRecord };
  }

  function clearAllLocalStore() {
    try {
      backend.removeItem(PREFS_STORAGE_KEY);
      backend.removeItem(SCORES_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  function getStorageSummary() {
    const prefsRaw = backend.getItem(PREFS_STORAGE_KEY) || '';
    const scoresRaw = backend.getItem(SCORES_STORAGE_KEY) || '';
    const prefs = loadPreferences();
    const scores = loadScoresMap();
    return {
      hasPreferences: prefsRaw.length > 0,
      scoreCount: Object.keys(scores).length,
      songSettingsCount: Object.keys(prefs.songSettings).length,
      approxBytes: prefsRaw.length + scoresRaw.length,
    };
  }

  return {
    loadPreferences,
    savePreferences,
    getMicSettings,
    saveMicSettings,
    getCalibrationProfile,
    saveCalibrationProfile,
    deleteCalibrationProfile,
    saveSongSettings,
    getSongSettings,
    getBestScore,
    recordCompletedRun,
    clearAllLocalStore,
    getStorageSummary,
  };
}
