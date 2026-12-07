import { MidiInputController, normalizeMidiDeviceKey } from './audio/midiInput.mjs';
import { buildEffectiveMidiOffsets, getCalibrationPresetKey } from './audio/pitchCalibration.mjs';
import { MicrophoneInputController } from './audio/pitchDetector.mjs';
import { SynthEngine } from './audio/synthEngine.mjs';
import { GameEngine } from './game/gameEngine.mjs';
import { autoFitConcertinaOctave, recommendSplitTracks } from './instruments/concertinaLayout.mjs';
import { mapTrackNotesToHighway } from './instruments/index.mjs';
import { buildPolyphonicConstraintSpec } from './instruments/polyphonicSpec.mjs';
import { autoFitSaxOctave, midiToSaxNoteName } from './instruments/saxophone.mjs';
import { STRINGS_PRESETS } from './instruments/strings.mjs';
import { midiToNoteName, parseMidiBuffer, recommendLeadTrack } from './midi/midiParser.mjs';
import { SAMPLE_SONGS } from './midi/sampleSongs.mjs';
import { createCalibrationScratchStore } from './storage/calibrationScratchStore.mjs';
import { createLocalStore, normalizeFolderPath } from './storage/localStore.mjs';
import { createSongLibraryStore } from './storage/songLibraryStore.mjs';
import { createHighwayViewSwitcher } from './ui/baseHighwayRenderer.mjs';
import { createCalibrationWizard } from './ui/calibrationWizard.mjs';
import { createHighwayCastController, createHighwayCastReceiver, isCastReceiverUrl } from './ui/castManager.mjs';
import { detect3DCapability, FrameBudgetMonitor } from './ui/gpuCapability.mjs';
import { Highway3DRenderer } from './ui/highway3dRenderer.mjs';
import { Highway2DRenderer } from './ui/highwayRenderer.mjs';
import { buildSongTree } from './ui/songTreeModel.mjs';

const localStore = createLocalStore();
const songLibrary = createSongLibraryStore();
const calibrationScratch = createCalibrationScratchStore();
const savedPrefs = localStore.loadPreferences();
const gpuCapability = detect3DCapability();
const frameBudgetMonitor = new FrameBudgetMonitor({ maxFrameMs: 45, windowSize: 90 });

function getMicInstrumentKey(instrumentId = state.instrumentId) {
  if (instrumentId === 'saxophone') return 'saxophone';
  if (instrumentId === 'concertina') return 'concertina';
  return 'strings';
}

const initialMicProfile = savedPrefs.micSettings[getMicInstrumentKey(savedPrefs.instrumentId)];

const state = {
  screen: 'lobby', // 'lobby' | 'stage'
  instrumentId: savedPrefs.instrumentId,
  viewMode: savedPrefs.viewMode,
  activeViewMode: '2d',
  stringsPreset: savedPrefs.stringsPreset,
  saxTransposition: savedPrefs.saxTransposition,
  stringsPreferFourth: savedPrefs.stringsPreferFourth,
  stringsPolyphonyEnabled: savedPrefs.stringsPolyphonyEnabled,
  concertinaPreset: savedPrefs.concertinaPreset,
  concertinaSolverMode: savedPrefs.concertinaSolverMode,
  concertinaPolyphonyMode: savedPrefs.concertinaPolyphonyMode,
  polyphonicPresetConstraints: savedPrefs.polyphonicPresetConstraints,
  pianoLayoutMode: savedPrefs.pianoLayoutMode,
  pianoHighwayOctaves: savedPrefs.pianoHighwayOctaves,
  pianoLhOctave: savedPrefs.pianoLhOctave,
  pianoRhOctave: savedPrefs.pianoRhOctave,
  pianoSplitMidi: savedPrefs.pianoSplitMidi,
  pianoOctaveFlexible: savedPrefs.pianoOctaveFlexible,
  pianoSynthMonitor: savedPrefs.pianoSynthMonitor,
  midiDeviceConfigs: { ...savedPrefs.midiDeviceConfigs },
  showAuxMidiPorts: false,
  playMode: savedPrefs.playMode,
  tempoPct: savedPrefs.tempoPct,
  lookaheadSec: savedPrefs.lookaheadSec,
  castReceiverAppId: savedPrefs.castReceiverAppId,
  castDimLocalStage: savedPrefs.castDimLocalStage,
  castState: null,
  currentSongId: savedPrefs.selectedSongId,
  currentSongIsCustom: false,
  currentSongFolder: '',
  currentSongTitle: '',
  parsedMidi: null,
  leadTrackIndex: 0,
  trackRoutingMode: 'single', // 'single' | 'split_tracks'
  lowerTrackIndex: null,
  upperTrackIndex: null,
  octaveShift: 0,
  semitoneTranspose: 0,
  backingNotes: [],
  leadNotes: [],
  highwayConfig: null,
  customSongs: [],
  customFolders: [...savedPrefs.customFolders],
  collapsedFolders: [...savedPrefs.collapsedFolders],
  lobbySetupCollapsed: savedPrefs.lobbySetupCollapsed,
  privacyBannerDismissed: savedPrefs.privacyBannerDismissed,
  libraryFilter: '',
  micActive: false,
  micAutoManaged: false,
  micSettings: {
    strings: { ...savedPrefs.micSettings.strings },
    saxophone: { ...savedPrefs.micSettings.saxophone },
    concertina: { ...savedPrefs.micSettings.concertina },
  },
  rmsThreshold: initialMicProfile.rmsThreshold,
  tuningOffsetCents: initialMicProfile.tuningOffsetCents,
  roomFilterEnabled: initialMicProfile.roomFilterEnabled,
  clarityThreshold: savedPrefs.micSettings.concertina.clarityThreshold ?? 0.78,
  leadGuideUserOverride: savedPrefs.leadGuideUserOverride,
  lastFrameTime: 0,
  lastSimTime: 0,
  latestPitch: null,
  latestRms: 0,
  lastMicClipAt: 0,
  activeCalibrationProfile: null,
  calibrationSession: null,
};

const els = {
  lobbyScreen: document.getElementById('lobby-screen'),
  stageScreen: document.getElementById('stage-screen'),
  instrumentRadios: document.querySelectorAll('input[name="instrument"]'),
  pauseInstrumentRadios: document.querySelectorAll('input[name="pause-instrument"]'),
  lobbyViewModeRadios: document.querySelectorAll('input[name="lobby-view-mode"]'),
  viewModeRadios: document.querySelectorAll('input[name="view-mode"]'),
  playModeRadios: document.querySelectorAll('input[name="play-mode"]'),
  toggleNewFolderBtn: document.getElementById('toggle-new-folder-btn'),
  newFolderForm: document.getElementById('new-folder-form'),
  newFolderInput: document.getElementById('new-folder-input'),
  cancelNewFolderBtn: document.getElementById('cancel-new-folder-btn'),
  libraryFilterInput: document.getElementById('library-filter-input'),
  songTree: document.getElementById('song-tree'),
  midiDropzone: document.getElementById('midi-dropzone'),
  midiFileInput: document.getElementById('midi-file-input'),
  selectedSongTitle: document.getElementById('selected-song-title'),
  songMeta: document.getElementById('song-meta'),
  lobbyBest: document.getElementById('lobby-best'),
  customSongActions: document.getElementById('custom-song-actions'),
  songFolderSelect: document.getElementById('song-folder-select'),
  deleteCustomSongBtn: document.getElementById('delete-custom-song-btn'),
  tracksDetails: document.getElementById('tracks-details'),
  tracksSummary: document.getElementById('tracks-summary'),
  trackRoutingFieldset: document.getElementById('track-routing-fieldset'),
  trackRoutingLegend: document.getElementById('track-routing-legend'),
  trackRoutingModeRadios: document.querySelectorAll('input[name="track-routing-mode"]'),
  routingSingleLabel: document.getElementById('routing-single-label'),
  routingSplitLabel: document.getElementById('routing-split-label'),
  trackRoutingList: document.getElementById('track-routing-list'),
  trackRoutingRowTemplate: document.getElementById('track-routing-row-template'),
  octaveShiftSelect: document.getElementById('octave-shift-select'),
  semitoneTransposeSelect: document.getElementById('semitone-transpose-select'),
  tempoSlider: document.getElementById('tempo-slider'),
  tempoOutput: document.getElementById('tempo-output'),
  pauseTempoSlider: document.getElementById('pause-tempo-slider'),
  pauseTempoOutput: document.getElementById('pause-tempo-output'),
  zoomSlider: document.getElementById('zoom-slider'),
  zoomOutput: document.getElementById('zoom-output'),
  startSessionBtn: document.getElementById('start-session-btn'),
  lobbySetupDetails: document.getElementById('lobby-setup-details'),
  lobbySetupSlot: document.getElementById('lobby-setup-slot'),
  pauseSetupSlot: document.getElementById('pause-setup-slot'),
  liveSetupPanel: document.getElementById('live-setup-panel'),
  stringsOptions: document.getElementById('strings-options'),
  stringsPresetSelect: document.getElementById('strings-preset-select'),
  stringsLegendGrid: document.getElementById('strings-legend-grid'),
  stringsFourthCheckbox: document.getElementById('strings-fourth-finger'),
  stringsPolyphonyCheckbox: document.getElementById('strings-polyphony-checkbox'),
  stringsCalibrateBtn: document.getElementById('strings-calibrate-btn'),
  stringsResetCalBtn: document.getElementById('strings-reset-cal-btn'),
  stringsCalibrateStatus: document.getElementById('strings-calibrate-status'),
  saxOptions: document.getElementById('sax-options'),
  saxTranspositionSelect: document.getElementById('sax-transposition'),
  saxAutofitBtn: document.getElementById('sax-autofit-btn'),
  saxCalibrateBtn: document.getElementById('sax-calibrate-btn'),
  saxResetCalBtn: document.getElementById('sax-reset-cal-btn'),
  saxCalibrateStatus: document.getElementById('sax-calibrate-status'),
  concertinaOptions: document.getElementById('concertina-options'),
  concertinaPresetSelect: document.getElementById('concertina-preset-select'),
  concertinaSolverSelect: document.getElementById('concertina-solver-mode'),
  concertinaPolyphonySelect: document.getElementById('concertina-polyphony-select'),
  concertinaAutofitBtn: document.getElementById('concertina-autofit-btn'),
  concertinaCalibrateBtn: document.getElementById('concertina-calibrate-btn'),
  concertinaResetCalBtn: document.getElementById('concertina-reset-cal-btn'),
  concertinaCalibrateStatus: document.getElementById('concertina-calibrate-status'),
  concertinaClarityRow: document.getElementById('concertina-clarity-row'),
  concertinaClaritySlider: document.getElementById('concertina-clarity-slider'),
  concertinaClarityOutput: document.getElementById('concertina-clarity-output'),
  pianoOptions: document.getElementById('piano-options'),
  midiDeviceSummary: document.getElementById('midi-device-summary'),
  pianoLayoutModeSelect: document.getElementById('piano-layout-mode-select'),
  pianoCondensedFields: document.getElementById('piano-condensed-fields'),
  pianoHighwayOctavesSelect: document.getElementById('piano-highway-octaves-select'),
  pianoLhOctaveSelect: document.getElementById('piano-lh-octave-select'),
  pianoRhOctaveSelect: document.getElementById('piano-rh-octave-select'),
  pianoOctaveFlexibleCheckbox: document.getElementById('piano-octave-flexible-checkbox'),
  pianoSynthMonitorCheckbox: document.getElementById('piano-synth-monitor-checkbox'),
  midiLiveMonitor: document.getElementById('midi-live-monitor'),
  midiMappingDetails: document.getElementById('midi-mapping-details'),
  midiMappingSummary: document.getElementById('midi-mapping-summary'),
  midiDeviceMappingsList: document.getElementById('midi-device-mappings-list'),
  midiShowAuxRow: document.getElementById('midi-show-aux-row'),
  midiShowAuxCheckbox: document.getElementById('midi-show-aux-checkbox'),
  midiDeviceRowTemplate: document.getElementById('midi-device-row-template'),
  pianoCalibrateBtn: document.getElementById('piano-calibrate-btn'),
  pianoResetCalBtn: document.getElementById('piano-reset-cal-btn'),
  pianoCalibrateStatus: document.getElementById('piano-calibrate-status'),
  openGuidedCalibrationBtn: document.getElementById('open-guided-calibration-btn'),
  micToggleBtn: document.getElementById('mic-toggle-btn'),
  midiConnectBtn: document.getElementById('midi-connect-btn'),
  inputStatusPill: document.getElementById('input-status-pill'),
  backingVolSlider: document.getElementById('backing-vol-slider'),
  backingVolOutput: document.getElementById('backing-vol-output'),
  leadVolSlider: document.getElementById('lead-vol-slider'),
  leadVolOutput: document.getElementById('lead-vol-output'),
  calibrationDetails: document.getElementById('calibration-details'),
  calibrationSummary: document.getElementById('calibration-summary'),
  latencySlider: document.getElementById('latency-slider'),
  latencyOutput: document.getElementById('latency-output'),
  micCalibrationFields: document.getElementById('mic-calibration-fields'),
  gateLabel: document.getElementById('gate-label'),
  gateSlider: document.getElementById('gate-slider'),
  gateOutput: document.getElementById('gate-output'),
  tuningOffsetLabel: document.getElementById('tuning-offset-label'),
  tuningOffsetSlider: document.getElementById('tuning-offset-slider'),
  tuningOffsetOutput: document.getElementById('tuning-offset-output'),
  tuningOffsetResetBtn: document.getElementById('tuning-offset-reset-btn'),
  polyphonicConstraintsRow: document.getElementById('polyphonic-constraints-row'),
  polyphonicConstraintsCheckbox: document.getElementById('polyphonic-constraints-checkbox'),
  roomFilterCheckbox: document.getElementById('room-filter-checkbox'),
  calibrationPitchReadout: document.getElementById('calibration-pitch-readout'),
  micLevelMeter: document.getElementById('mic-level-meter'),
  privacyBanner: document.getElementById('privacy-banner'),
  dismissPrivacyBannerBtn: document.getElementById('dismiss-privacy-banner-btn'),
  openPauseMenuBtn: document.getElementById('open-pause-menu-btn'),
  playPauseBtn: document.getElementById('play-pause-btn'),
  restartBtn: document.getElementById('restart-btn'),
  skipWaitBtn: document.getElementById('skip-wait-btn'),
  loopABtn: document.getElementById('loop-a-btn'),
  loopBBtn: document.getElementById('loop-b-btn'),
  loopClearBtn: document.getElementById('loop-clear-btn'),
  loopStatusPill: document.getElementById('loop-status-pill'),
  songProgress: document.getElementById('song-progress'),
  timeReadout: document.getElementById('time-readout'),
  hudScore: document.getElementById('hud-score'),
  hudCombo: document.getElementById('hud-combo'),
  hudAccuracy: document.getElementById('hud-accuracy'),
  hudBest: document.getElementById('hud-best'),
  canvasShell: document.getElementById('canvas-shell'),
  canvas: document.getElementById('highway-canvas'),
  pauseDialog: document.getElementById('pause-dialog'),
  pauseSongLabel: document.getElementById('pause-song-label'),
  resumePlayBtn: document.getElementById('resume-play-btn'),
  pauseRestartBtn: document.getElementById('pause-restart-btn'),
  backToLibraryBtn: document.getElementById('back-to-library-btn'),
  pauseLegalBtn: document.getElementById('pause-legal-btn'),
  openLegalBtn: document.getElementById('open-legal-btn'),
  legalDialog: document.getElementById('legal-dialog'),
  lobbyCastBtn: document.getElementById('lobby-cast-btn'),
  stageCastBtn: document.getElementById('stage-cast-btn'),
  exitTvCastBtn: document.getElementById('exit-tv-cast-btn'),
  castDialog: document.getElementById('cast-dialog'),
  castStatusPill: document.getElementById('cast-status-pill'),
  castStopBtn: document.getElementById('cast-stop-btn'),
  castTvFullscreenBtn: document.getElementById('cast-tv-fullscreen-btn'),
  castPresentationBtn: document.getElementById('cast-presentation-btn'),
  castWindowBtn: document.getElementById('cast-window-btn'),
  castDimLocalCheckbox: document.getElementById('cast-dim-local-checkbox'),
  castAppIdInput: document.getElementById('cast-app-id-input'),
  castLatencySlider: document.getElementById('cast-latency-slider'),
  castLatencyOutput: document.getElementById('cast-latency-output'),
  castSenderPlaceholder: document.getElementById('cast-sender-placeholder'),
  castPocketTitle: document.getElementById('cast-pocket-title'),
  castPocketStatus: document.getElementById('cast-pocket-status'),
  castPocketPitch: document.getElementById('cast-pocket-pitch'),
  castShowLocalBtn: document.getElementById('cast-show-local-btn'),
  castPocketStopBtn: document.getElementById('cast-pocket-stop-btn'),
  castReceiverBanner: document.getElementById('cast-receiver-banner'),
  legalStorageSummary: document.getElementById('legal-storage-summary'),
  clearSongsBtn: document.getElementById('clear-songs-btn'),
  clearAllDataBtn: document.getElementById('clear-all-data-btn'),
  calibrationDialog: document.getElementById('calibration-dialog'),
  calibrationDialogSubtitle: document.getElementById('calibration-dialog-subtitle'),
  calibrationRowBar: document.getElementById('calibration-row-bar'),
  calibrationStepStrip: document.getElementById('calibration-step-strip'),
  calibrationStageCard: document.getElementById('calibration-stage-card'),
  calibrationStepCounter: document.getElementById('calibration-step-counter'),
  calibrationStepModeBadge: document.getElementById('calibration-step-mode-badge'),
  calibrationTargetTitle: document.getElementById('calibration-target-title'),
  calibrationTargetHint: document.getElementById('calibration-target-hint'),
  calibrationHoldRow: document.getElementById('calibration-hold-row'),
  calibrationHoldLabel: document.getElementById('calibration-hold-label'),
  calibrationHoldPct: document.getElementById('calibration-hold-pct'),
  calibrationHoldProgress: document.getElementById('calibration-hold-progress'),
  calibrationTapBeats: document.getElementById('calibration-tap-beats'),
  calibrationLiveRow: document.getElementById('calibration-live-row'),
  calibrationLiveReadout: document.getElementById('calibration-live-readout'),
  calibrationLiveLevelMeter: document.getElementById('calibration-live-level-meter'),
  calibrationClippingBanner: document.getElementById('calibration-clipping-banner'),
  calibrationStepFeedback: document.getElementById('calibration-step-feedback'),
  calibrationRedoBtn: document.getElementById('calibration-redo-btn'),
  calibrationSkipBtn: document.getElementById('calibration-skip-btn'),
  calibrationPauseBtn: document.getElementById('calibration-pause-btn'),
  calibrationSummaryCard: document.getElementById('calibration-summary-card'),
  calibrationScratchBadge: document.getElementById('calibration-scratch-badge'),
  calibrationSummaryStats: document.getElementById('calibration-summary-stats'),
  calibrationDetunedWrap: document.getElementById('calibration-detuned-wrap'),
  calibrationDetunedList: document.getElementById('calibration-detuned-list'),
  calibrationResetPresetBtn: document.getElementById('calibration-reset-preset-btn'),
  calibrationProcessBtn: document.getElementById('calibration-process-btn'),
  calibrationStepPillTemplate: document.getElementById('calibration-step-pill-template'),
  calibrationDetunedItemTemplate: document.getElementById('calibration-detuned-item-template'),
};

const mic = new MicrophoneInputController();
const midiInput = new MidiInputController();
const synth = new SynthEngine();
const game = new GameEngine({
  instrumentId: state.instrumentId,
  mode: state.playMode,
  tempoScale: state.tempoPct / 100,
  latencyOffsetMs: savedPrefs.latencyOffsetMs,
});

const renderers = {
  '2d': new Highway2DRenderer({ canvas: els.canvas, lookaheadSec: state.lookaheadSec }),
  '3d': new Highway3DRenderer({
    lookaheadSec: state.lookaheadSec,
    onFallbackNeeded: (reason) => {
      if (viewSwitcher.activeMode === '3d') {
        switchHighwayRenderer('2d', { persist: false });
        setInputStatus(`Switched to 2D Highway (${reason})`, 'idle');
      }
    },
  }),
};

let castController = null;

function isExternalCastActive(castState = state.castState) {
  return Boolean(
    castState && (castState.mode === 'presentation' || castState.mode === 'window') && castState.connected,
  );
}

function publishCurrentCastChart() {
  if (!castController || !state.highwayConfig) return;
  castController.publishChart({
    title: state.currentSongTitle,
    bpm: state.parsedMidi?.bpm ?? 120,
    lookaheadSec: state.lookaheadSec,
    viewMode: state.activeViewMode,
    config: state.highwayConfig,
    notes: game.notes,
  });
}

function publishCastFrameNow({ force = false, now = performance.now() } = {}) {
  if (!castController) return;
  castController.publishFrame({
    now,
    force,
    songTime: game.songTime,
    tempoScale: game.tempoScale,
    viewMode: state.activeViewMode,
    lookaheadSec: state.lookaheadSec,
    activeMidiKeys: midiInput.activeKeys,
    activeMidiByHand: midiInput.activeByHand,
    detectedPitch: state.latestPitch,
    gameSnapshot: game.getSnapshot(),
    hitEffects: game.hitEffects,
    notes: game.notes,
  });
}

function syncSenderCastPlaceholder() {
  const showPocket = isExternalCastActive() && state.castDimLocalStage;
  els.castSenderPlaceholder.hidden = !showPocket;
  if (!showPocket) return;
  els.castPocketTitle.textContent = state.currentSongTitle ? `${state.currentSongTitle} · Casting` : 'Casting Highway';
  els.castPocketStatus.textContent =
    state.castState?.mode === 'presentation' ? 'Casting via Presentation Display' : 'Casting to Receiver Window';
}

function syncCastUI(castState) {
  if (!castState) return;
  state.castState = castState;
  const labels = {
    idle: 'Ready · Not casting',
    tv_fullscreen: castState.wakeLockActive
      ? 'Fullscreen TV Mode Active · Screen Wake Lock On'
      : 'Fullscreen TV Mode Active',
    presentation: castState.connected ? 'Casting Highway to Presentation Screen' : 'Connecting to Cast Display…',
    window: 'Casting Highway to Receiver Window',
  };
  if (castState.error) {
    els.castStatusPill.textContent = castState.error;
    els.castStatusPill.dataset.state = 'error';
  } else {
    els.castStatusPill.textContent = labels[castState.mode] ?? labels.idle;
    els.castStatusPill.dataset.state = castState.connected ? 'active' : 'idle';
  }
  els.castStopBtn.hidden = castState.mode === 'idle';
  els.exitTvCastBtn.hidden = castState.mode !== 'tv_fullscreen';
  els.castTvFullscreenBtn.textContent =
    castState.mode === 'tv_fullscreen' ? '✕ Exit Fullscreen TV Mode' : '⛶ Fullscreen Landscape TV Mode';
  els.castPresentationBtn.disabled = !castState.presentationSupported;
  els.castPresentationBtn.title = castState.presentationSupported
    ? 'Cast highway only to a wireless Presentation or Cast display'
    : 'Presentation API unavailable in this browser — use Fullscreen TV Mode or Receiver Window';
  els.stageCastBtn.textContent = castState.mode === 'idle' ? '📺 Cast' : '📺 Casting';
  syncSenderCastPlaceholder();
}

function syncLatencyOffsetMs(rawMs, { persist = true } = {}) {
  const clamped = Math.max(-200, Math.min(400, Math.round(Number(rawMs) || 0)));
  game.setLatencyOffsetMs(clamped);
  els.latencySlider.value = String(clamped);
  els.latencyOutput.textContent = `${clamped} ms`;
  els.castLatencySlider.value = String(clamped);
  els.castLatencyOutput.textContent = `${clamped} ms`;
  updateRangeProgressFallback(els.latencySlider);
  updateRangeProgressFallback(els.castLatencySlider);
  if (persist) {
    localStore.savePreferences({ latencyOffsetMs: clamped });
  }
}

const viewSwitcher = createHighwayViewSwitcher({
  renderers,
  gpuCapability,
  initialMode: savedPrefs.viewMode,
  getLookaheadSec: () => state.lookaheadSec,
  onModeChanged: ({ mode, persist }) => {
    state.activeViewMode = mode;
    frameBudgetMonitor.reset();
    if (persist) {
      state.viewMode = mode;
      localStore.savePreferences({ viewMode: mode });
    }
    syncViewModeUI();
    publishCurrentCastChart();
  },
});

state.activeViewMode = viewSwitcher.activeMode;

function isMicInstrument(instrumentId) {
  return instrumentId === 'strings' || instrumentId === 'saxophone' || instrumentId === 'concertina';
}

function isPolyphonicMicActive(
  instrumentId = state.instrumentId,
  polyphonyMode = state.concertinaPolyphonyMode,
  stringsPolyphonyEnabled = state.stringsPolyphonyEnabled,
) {
  if (instrumentId === 'concertina') return polyphonyMode === 'polyphonic_experimental';
  if (instrumentId === 'strings') return Boolean(stringsPolyphonyEnabled);
  return false;
}

function buildCurrentPolyphonicSpec(
  instrumentId = state.instrumentId,
  calibrationProfile = state.activeCalibrationProfile,
  offsets = null,
) {
  if (!isMicInstrument(instrumentId)) return null;
  return buildPolyphonicConstraintSpec({
    instrumentId,
    presetConstraintsEnabled: state.polyphonicPresetConstraints,
    stringsPreset: state.stringsPreset,
    saxTransposition: state.saxTransposition,
    concertinaPreset: state.concertinaPreset,
    calibrationProfile,
    calibrationOffsets: offsets ?? buildEffectiveMidiOffsets(calibrationProfile, state.tuningOffsetCents),
    tuningOffsetCents: state.tuningOffsetCents,
  });
}

function supportsSplitTrackRouting(instrumentId = state.instrumentId) {
  return instrumentId === 'concertina' || instrumentId === 'piano';
}

function isEffectiveSplitRouting(instrumentId = state.instrumentId) {
  return (
    supportsSplitTrackRouting(instrumentId) &&
    state.trackRoutingMode === 'split_tracks' &&
    (state.lowerTrackIndex !== null || state.upperTrackIndex !== null)
  );
}

function computeCurrentScoreTrackKey() {
  if (!isEffectiveSplitRouting()) return null;
  const lo = state.lowerTrackIndex ?? 'x';
  const hi = state.upperTrackIndex ?? 'x';
  return `s${lo}-${hi}`;
}

function formatSeconds(sec) {
  const safe = Math.max(0, Math.floor(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem < 10 ? '0' : ''}${rem}`;
}

function setInputStatus(text, statusType = 'idle') {
  els.inputStatusPill.textContent = text;
  els.inputStatusPill.dataset.state = statusType;
}

function updateRangeProgressFallback(input) {
  if (!CSS.supports('accent-color', 'red')) {
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    const val = Number(input.value || 0);
    const pct = ((val - min) / Math.max(1, max - min)) * 100;
    input.style.setProperty('--progress', `${pct}%`);
  }
}

function syncViewModeUI() {
  for (const radio of [...els.viewModeRadios, ...els.lobbyViewModeRadios]) {
    if (radio.value === '3d') {
      radio.disabled = !gpuCapability.supported;
      radio.parentElement.title = gpuCapability.supported ? 'Hardware-accelerated 3D highway' : gpuCapability.reason;
    }
    radio.checked = radio.value === state.activeViewMode;
  }
}

function switchHighwayRenderer(mode, { persist = true } = {}) {
  return viewSwitcher.switchMode(mode, { persist });
}

function syncInstrumentRadios() {
  for (const radio of [...els.instrumentRadios, ...els.pauseInstrumentRadios]) {
    radio.checked = radio.value === state.instrumentId;
  }
}

function syncInstrumentPanels() {
  const isMic = isMicInstrument(state.instrumentId);
  els.stringsOptions.hidden = state.instrumentId !== 'strings';
  els.saxOptions.hidden = state.instrumentId !== 'saxophone';
  els.concertinaOptions.hidden = state.instrumentId !== 'concertina';
  els.pianoOptions.hidden = state.instrumentId !== 'piano';

  // Strictly hide irrelevant input controls per instrument
  els.micToggleBtn.hidden = !isMic;
  els.micCalibrationFields.hidden = !isMic;
  els.midiConnectBtn.hidden = isMic;

  if (state.instrumentId === 'piano') {
    midiInput.enableKeyboardFallback();
    syncMidiDeviceUI(midiInput.getStatus());
  } else {
    midiInput.disableKeyboardFallback();
    midiInput.clearActiveKeys();
  }
}

function getCurrentCalibrationPresetKey(instrumentId = state.instrumentId) {
  return getCalibrationPresetKey(instrumentId, {
    stringsPreset: state.stringsPreset,
    saxTransposition: state.saxTransposition,
    concertinaPreset: state.concertinaPreset,
  });
}

function syncActiveCalibrationProfile() {
  const presetKey = getCurrentCalibrationPresetKey();
  const profile = localStore.getCalibrationProfile(presetKey);
  state.activeCalibrationProfile = profile;
  game.setCalibrationProfile(profile);

  if (isMicInstrument(state.instrumentId)) {
    const offsets = buildEffectiveMidiOffsets(profile, state.tuningOffsetCents);
    mic.setCalibration({
      calibrationOffsets: offsets,
      harmonicWeights: profile?.harmonicWeights ?? null,
      polyphonicSpec: buildCurrentPolyphonicSpec(state.instrumentId, profile, offsets),
    });
  } else {
    mic.setCalibration({
      calibrationOffsets: null,
      harmonicWeights: null,
      polyphonicSpec: null,
    });
  }

  // Update per-instrument calibration status summaries and Reset button visibility
  const strProfile = localStore.getCalibrationProfile(
    getCalibrationPresetKey('strings', { stringsPreset: state.stringsPreset }),
  );
  els.stringsResetCalBtn.hidden = !strProfile;
  if (strProfile) {
    const strCount = Object.keys(strProfile.stringOffsetsCents ?? {}).length;
    const sign = strProfile.globalOffsetCents > 0 ? '+' : '';
    const detuned = strProfile.detunedNotes?.length ?? 0;
    const warnSuffix = detuned > 0 ? ` · ⚠ ${detuned} slipped peg(s)` : '';
    els.stringsCalibrateStatus.textContent = `Calibrated ${strCount} string(s) (median ${sign}${strProfile.globalOffsetCents}¢${warnSuffix}).`;
  } else {
    els.stringsCalibrateStatus.textContent =
      'Step through each open string to calibrate peg intonation curve & ambient mic gate.';
  }

  const saxProfile = localStore.getCalibrationProfile(
    getCalibrationPresetKey('saxophone', { saxTransposition: state.saxTransposition }),
  );
  els.saxResetCalBtn.hidden = !saxProfile;
  if (saxProfile) {
    const sign = saxProfile.globalOffsetCents > 0 ? '+' : '';
    els.saxCalibrateStatus.textContent = `Calibrated 5-note bore curve (${sign}${saxProfile.globalOffsetCents}¢ median · per-register compensation active).`;
  } else {
    els.saxCalibrateStatus.textContent =
      '5-note guided sweep auto-detects horn key (L1 B4) and calibrates low-to-high bore tuning.';
  }

  const concProfile = localStore.getCalibrationProfile(
    getCalibrationPresetKey('concertina', { concertinaPreset: state.concertinaPreset }),
  );
  els.concertinaResetCalBtn.hidden = !concProfile;
  if (concProfile) {
    const reedCount = Object.keys(concProfile.reedOffsetsCents ?? {}).length;
    const sign = concProfile.globalOffsetCents > 0 ? '+' : '';
    const detunedCount = concProfile.detunedNotes?.length ?? 0;
    const detunedNote = detunedCount > 0 ? ` · ${detunedCount} detuned reed(s) compensated` : '';
    els.concertinaCalibrateStatus.textContent = `Calibrated ${reedCount} reed(s) (median ${sign}${concProfile.globalOffsetCents}¢${detunedNote}).`;
  } else {
    els.concertinaCalibrateStatus.textContent =
      'Guided per-reed sweep alternates Push & Pull on each Home Row button (plus optional Inner/Outer rows).';
  }

  const pianoProfile = localStore.getCalibrationProfile('piano:default');
  game.setPianoOptions({
    octaveFlexible: state.pianoOctaveFlexible,
    physicalRange: pianoProfile?.pianoRange ?? null,
  });
  els.pianoResetCalBtn.hidden = !pianoProfile;
  if (pianoProfile) {
    const parts = [];
    if (pianoProfile.pianoRange) {
      parts.push(
        `Range ${midiToNoteName(pianoProfile.pianoRange.minKey)}–${midiToNoteName(pianoProfile.pianoRange.maxKey)}`,
      );
    }
    if (pianoProfile.latencyOffsetMs !== null && pianoProfile.latencyOffsetMs !== undefined) {
      parts.push(`Latency ${pianoProfile.latencyOffsetMs} ms`);
    }
    els.pianoCalibrateStatus.textContent =
      parts.length > 0
        ? `Calibrated: ${parts.join(' · ')}.`
        : 'Frame your physical keyboard span (Lowest–Highest MIDI key) and tap-calibrate audio latency.';
  } else {
    els.pianoCalibrateStatus.textContent =
      'Frame your physical keyboard span (Lowest–Highest MIDI key) and tap-calibrate audio latency.';
  }
}

function syncStringsLegendUI() {
  const preset = STRINGS_PRESETS[state.stringsPreset] ?? STRINGS_PRESETS.violin_4;
  const chips = preset.strings.map((str) => {
    const chip = document.createElement('span');
    chip.className = 'legend-chip';
    const dot = document.createElement('span');
    dot.className = `shape-dot shape-${str.shape}`;
    dot.setAttribute('aria-hidden', 'true');
    dot.textContent = str.symbol;
    const text = document.createTextNode(` ${str.openNoteName}`);
    chip.append(dot, text);
    return chip;
  });
  els.stringsLegendGrid.replaceChildren(...chips);
}

function syncMicProfileForInstrument(instrumentId = state.instrumentId) {
  const isMic = isMicInstrument(instrumentId);
  els.concertinaClarityRow.hidden = instrumentId !== 'concertina';
  if (!isMic) {
    els.calibrationSummary.textContent = 'Audio Latency Calibration';
    syncActiveCalibrationProfile();
    return;
  }

  const key = getMicInstrumentKey(instrumentId);
  const instName = key === 'saxophone' ? 'Saxophone' : key === 'concertina' ? 'Concertina' : 'Strings';
  els.calibrationSummary.textContent = `Audio & ${instName} Mic Calibration`;
  els.gateLabel.textContent = `${instName} Mic Sensitivity Gate (RMS)`;
  els.tuningOffsetLabel.textContent = `${instName} Tuning Offset`;

  const profile = state.micSettings[key];
  state.rmsThreshold = profile.rmsThreshold;
  state.tuningOffsetCents = profile.tuningOffsetCents;
  state.roomFilterEnabled = profile.roomFilterEnabled;
  if (key === 'concertina') {
    state.clarityThreshold = profile.clarityThreshold ?? 0.78;
    els.concertinaClaritySlider.value = String(Math.round(state.clarityThreshold * 100));
    els.concertinaClarityOutput.textContent = state.clarityThreshold.toFixed(2);
    updateRangeProgressFallback(els.concertinaClaritySlider);
  }

  els.gateSlider.value = String(Math.round(state.rmsThreshold * 1000));
  els.gateOutput.textContent = state.rmsThreshold.toFixed(3);
  els.tuningOffsetSlider.value = String(state.tuningOffsetCents);
  els.tuningOffsetOutput.textContent = `${state.tuningOffsetCents > 0 ? '+' : ''}${state.tuningOffsetCents}¢`;
  els.roomFilterCheckbox.checked = state.roomFilterEnabled;
  updateRangeProgressFallback(els.gateSlider);
  updateRangeProgressFallback(els.tuningOffsetSlider);
  const presetKey = getCurrentCalibrationPresetKey(instrumentId);
  const calibrationProfile = localStore.getCalibrationProfile(presetKey);
  state.activeCalibrationProfile = calibrationProfile;
  game.setCalibrationProfile(calibrationProfile);
  const offsets = buildEffectiveMidiOffsets(calibrationProfile, state.tuningOffsetCents);
  mic.setCalibration({
    rmsThreshold: state.rmsThreshold,
    tuningOffsetCents: state.tuningOffsetCents,
    clarityThreshold: key === 'concertina' ? state.clarityThreshold : 0,
    polyphonicEnabled: isPolyphonicMicActive(
      instrumentId,
      state.concertinaPolyphonyMode,
      state.stringsPolyphonyEnabled,
    ),
    calibrationOffsets: offsets,
    harmonicWeights: calibrationProfile?.harmonicWeights ?? null,
    polyphonicSpec: buildCurrentPolyphonicSpec(instrumentId, calibrationProfile, offsets),
  });
}

function syncBestScoreHUD() {
  if (!state.currentSongId) {
    els.hudBest.textContent = '—';
    els.lobbyBest.textContent = '—';
    return;
  }
  const best = localStore.getBestScore({
    songId: state.currentSongId,
    leadTrackIndex: state.leadTrackIndex,
    trackKey: computeCurrentScoreTrackKey(),
    instrumentId: state.instrumentId,
    playMode: state.playMode,
  });
  if (!best) {
    els.hudBest.textContent = '—';
    els.lobbyBest.textContent = '—';
    els.hudBest.title = 'No completed personal run yet for this track, instrument & mode';
    return;
  }
  const formatted = `${best.bestScore} (${best.bestAccuracy}%)`;
  els.hudBest.textContent = formatted;
  els.lobbyBest.textContent = formatted;
  els.hudBest.title = `Best: ${best.bestScore} pts · ${best.bestAccuracy}% · ${best.bestMaxCombo}x max combo (${best.completions} runs)`;
}

function syncFolderSelectOptions() {
  const opts = [];
  const rootOpt = document.createElement('option');
  rootOpt.value = '';
  rootOpt.textContent = 'Uploaded Songs (Root)';
  opts.push(rootOpt);

  const allPaths = new Set(state.customFolders);
  for (const song of state.customSongs) {
    if (song.folderPath) allPaths.add(song.folderPath);
  }
  for (const folderPath of Array.from(allPaths).toSorted((a, b) => a.localeCompare(b))) {
    const opt = document.createElement('option');
    opt.value = folderPath;
    opt.textContent = folderPath;
    opts.push(opt);
  }

  els.songFolderSelect.replaceChildren(...opts);
  els.songFolderSelect.value = state.currentSongFolder || '';
}

function setFolderCollapsedState(folderKey, isOpen) {
  const next = new Set(state.collapsedFolders);
  if (isOpen) {
    next.delete(folderKey);
  } else {
    next.add(folderKey);
  }
  state.collapsedFolders = Array.from(next);
  localStore.savePreferences({ collapsedFolders: state.collapsedFolders });
}

function createSongTreeRow(song) {
  const row = document.createElement('div');
  row.className = 'tree-song-row';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tree-song-btn';
  if (song.id === state.currentSongId) {
    btn.setAttribute('aria-current', 'true');
  }
  if (song.isCustom) {
    btn.draggable = true;
    btn.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('text/buskero-song-id', song.id);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    });
  }

  const titleSpan = document.createElement('span');
  titleSpan.className = 'tree-song-title';
  titleSpan.textContent = song.title;

  const metaSpan = document.createElement('span');
  metaSpan.className = 'tree-song-meta';
  const best = localStore.getBestScore({
    songId: song.id,
    leadTrackIndex: localStore.getSongSettings(song.id)?.leadTrackIndex ?? 0,
    instrumentId: state.instrumentId,
    playMode: state.playMode,
  });
  metaSpan.textContent = best ? `${Math.round(song.bpm)} BPM · ★${best.bestScore}` : `${Math.round(song.bpm)} BPM`;

  btn.append(titleSpan, metaSpan);
  btn.addEventListener('click', () => {
    selectSongById(song.id);
  });
  btn.addEventListener('dblclick', async () => {
    await selectSongById(song.id);
    await enterGameplayStage({ autoPlay: true });
  });

  row.appendChild(btn);
  return row;
}

function createFolderElement(folderNode, isFiltering) {
  const details = document.createElement('details');
  details.className = 'tree-folder';
  details.dataset.folderKey = folderNode.key;
  details.open = folderNode.isOpen;

  const summary = document.createElement('summary');
  summary.className = 'tree-folder-summary';

  const labelSpan = document.createElement('span');
  labelSpan.className = 'tree-folder-label';
  labelSpan.textContent = folderNode.isBuiltin ? `♫ ${folderNode.label}` : `📁 ${folderNode.label}`;

  const countSpan = document.createElement('span');
  countSpan.className = 'tree-folder-count';
  countSpan.textContent = String(folderNode.totalSongCount);

  summary.append(labelSpan, countSpan);

  if (!folderNode.isBuiltin && !folderNode.isRootUploads) {
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'tree-folder-delete';
    deleteBtn.setAttribute('aria-label', `Delete folder ${folderNode.path}`);
    deleteBtn.textContent = '✕';
    deleteBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      await deleteCustomFolder(folderNode.path);
    });
    summary.appendChild(deleteBtn);
  }

  details.appendChild(summary);

  if (!isFiltering) {
    details.addEventListener('toggle', () => {
      setFolderCollapsedState(folderNode.key, details.open);
    });
  }

  if (!folderNode.isBuiltin) {
    const targetFolderPath = folderNode.isRootUploads ? '' : folderNode.path;
    details.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      details.classList.add('is-drop-target');
    });
    details.addEventListener('dragleave', () => {
      details.classList.remove('is-drop-target');
    });
    details.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      details.classList.remove('is-drop-target');

      const draggedSongId = e.dataTransfer?.getData('text/buskero-song-id');
      if (draggedSongId) {
        await moveCustomSongToFolder(draggedSongId, targetFolderPath);
        return;
      }

      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) {
        await importMidiFiles(files, targetFolderPath);
      }
    });
  }

  const childrenWrap = document.createElement('div');
  childrenWrap.className = 'tree-children';

  for (const childFolder of folderNode.children) {
    childrenWrap.appendChild(createFolderElement(childFolder, isFiltering));
  }
  for (const song of folderNode.songs) {
    childrenWrap.appendChild(createSongTreeRow(song));
  }
  if (folderNode.children.length === 0 && folderNode.songs.length === 0) {
    const emptyHint = document.createElement('p');
    emptyHint.className = 'helper-note';
    emptyHint.textContent = 'Empty folder — drag a custom MIDI here';
    childrenWrap.appendChild(emptyHint);
  }

  details.appendChild(childrenWrap);
  return details;
}

function renderSongTree() {
  const tree = buildSongTree({
    builtinSongs: SAMPLE_SONGS,
    customSongs: state.customSongs,
    customFolders: state.customFolders,
    collapsedFolders: state.collapsedFolders,
    filterQuery: state.libraryFilter,
  });

  if (tree.roots.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'tree-empty';
    empty.textContent = `No songs or folders match "${state.libraryFilter}".`;
    els.songTree.replaceChildren(empty);
  } else {
    const nodes = tree.roots.map((rootNode) => createFolderElement(rootNode, tree.isFiltering));
    els.songTree.replaceChildren(...nodes);
  }

  els.customSongActions.hidden = !state.currentSongIsCustom;
  if (state.currentSongIsCustom) {
    syncFolderSelectOptions();
  }
}

async function moveCustomSongToFolder(songId, folderPath) {
  const updated = await songLibrary.updateCustomSongFolder(songId, folderPath);
  if (!updated) return;
  state.customSongs = await songLibrary.listCustomSongs();
  if (state.currentSongId === songId) {
    state.currentSongFolder = updated.folderPath;
  }
  renderSongTree();
}

async function deleteCustomFolder(folderPath) {
  const prefix = normalizeFolderPath(folderPath);
  if (!prefix) return;
  await songLibrary.clearFolderPrefixFromSongs(prefix);
  state.customSongs = await songLibrary.listCustomSongs();
  state.customFolders = state.customFolders.filter((p) => p !== prefix && !p.startsWith(`${prefix}/`));
  state.collapsedFolders = state.collapsedFolders.filter(
    (k) => k !== `folder:${prefix}` && !k.startsWith(`folder:${prefix}/`),
  );
  localStore.savePreferences({
    customFolders: state.customFolders,
    collapsedFolders: state.collapsedFolders,
  });
  if (
    state.currentSongIsCustom &&
    (state.currentSongFolder === prefix || state.currentSongFolder.startsWith(`${prefix}/`))
  ) {
    state.currentSongFolder = '';
  }
  renderSongTree();
}

function persistCurrentSongSettings() {
  if (!state.currentSongId) return;
  const payload = {
    leadTrackIndex: state.leadTrackIndex,
    octaveShift: state.octaveShift,
    semitoneTranspose: state.semitoneTranspose,
  };
  if (supportsSplitTrackRouting()) {
    payload.trackRoutingMode = state.trackRoutingMode;
    payload.lowerTrackIndex = state.lowerTrackIndex;
    payload.upperTrackIndex = state.upperTrackIndex;
  }
  localStore.saveSongSettings(state.currentSongId, payload);
}

function collectTaggedHighwayNotes(parsedMidi) {
  const tracks = parsedMidi?.tracks ?? [];
  if (tracks.length === 0) return [];
  if (!isEffectiveSplitRouting()) {
    return tracks[state.leadTrackIndex]?.notes ?? tracks[0]?.notes ?? [];
  }
  const isConcertina = state.instrumentId === 'concertina';
  const combined = [];
  if (state.upperTrackIndex !== null && tracks[state.upperTrackIndex]) {
    const upperRole = isConcertina ? 'rh' : 'upper';
    for (const n of tracks[state.upperTrackIndex].notes) {
      combined.push({ ...n, handRole: upperRole });
    }
  }
  if (
    state.lowerTrackIndex !== null &&
    state.lowerTrackIndex !== state.upperTrackIndex &&
    tracks[state.lowerTrackIndex]
  ) {
    const lowerRole = isConcertina ? 'lh' : 'lower';
    for (const n of tracks[state.lowerTrackIndex].notes) {
      combined.push({ ...n, handRole: lowerRole });
    }
  }
  return combined.sort((a, b) => a.startTime - b.startTime || b.midi - a.midi);
}

function applyTrackRoleSelection(trackIndex, role) {
  if (!state.parsedMidi) return;
  const tracks = state.parsedMidi.tracks;
  if (role === 'highway') {
    state.leadTrackIndex = trackIndex;
  } else if (role === 'lower') {
    const prevLower = state.lowerTrackIndex;
    state.lowerTrackIndex = trackIndex;
    if (state.upperTrackIndex === trackIndex) {
      if (prevLower !== null && prevLower !== trackIndex) {
        state.upperTrackIndex = prevLower;
      } else {
        const fallback = tracks.findIndex((t, i) => i !== trackIndex && !t.isPercussion);
        state.upperTrackIndex = fallback >= 0 ? fallback : null;
      }
    }
    if (state.upperTrackIndex === null) state.leadTrackIndex = trackIndex;
  } else if (role === 'upper') {
    const prevUpper = state.upperTrackIndex;
    state.upperTrackIndex = trackIndex;
    state.leadTrackIndex = trackIndex;
    if (state.lowerTrackIndex === trackIndex) {
      if (prevUpper !== null && prevUpper !== trackIndex) {
        state.lowerTrackIndex = prevUpper;
      } else {
        const fallback = tracks.findIndex((t, i) => i !== trackIndex && !t.isPercussion);
        state.lowerTrackIndex = fallback >= 0 ? fallback : null;
      }
    }
  } else if (role === 'backing') {
    if (state.trackRoutingMode === 'single') {
      const alt = tracks.findIndex((t, i) => i !== trackIndex && !t.isPercussion);
      if (alt >= 0) state.leadTrackIndex = alt;
    } else {
      if (state.lowerTrackIndex === trackIndex) state.lowerTrackIndex = null;
      if (state.upperTrackIndex === trackIndex) state.upperTrackIndex = null;
      if (state.lowerTrackIndex === null && state.upperTrackIndex === null) {
        const alt = tracks.findIndex((t, i) => i !== trackIndex && !t.isPercussion);
        if (alt >= 0) {
          state.upperTrackIndex = alt;
          state.leadTrackIndex = alt;
        } else {
          state.upperTrackIndex = trackIndex;
        }
      }
    }
  }
  persistCurrentSongSettings();
  rebuildChartFromCurrentSong();
  renderSongTree();
}

function handleRoutingModeSwitch(nextMode) {
  if (!state.parsedMidi || !supportsSplitTrackRouting()) return;
  const normalized = nextMode === 'split_tracks' ? 'split_tracks' : 'single';
  if (normalized === state.trackRoutingMode) return;

  state.trackRoutingMode = normalized;
  if (normalized === 'split_tracks') {
    const rec = recommendSplitTracks(state.parsedMidi, state.instrumentId, {
      concertinaPreset: state.concertinaPreset,
    });
    if (rec.canAutoSplit) {
      state.upperTrackIndex = rec.upperTrackIndex;
      state.lowerTrackIndex = rec.lowerTrackIndex;
      state.leadTrackIndex = rec.upperTrackIndex;
      if (state.instrumentId === 'concertina') {
        state.octaveShift = rec.suggestedOctaveShift;
      }
    } else {
      const upperIdx = state.upperTrackIndex ?? state.leadTrackIndex ?? 0;
      const lowerFallback = state.parsedMidi.tracks.findIndex((t, i) => i !== upperIdx && !t.isPercussion);
      state.upperTrackIndex = upperIdx;
      state.lowerTrackIndex = state.lowerTrackIndex ?? (lowerFallback >= 0 ? lowerFallback : null);
      if (state.instrumentId === 'concertina') {
        state.octaveShift = autoFitConcertinaOctave(
          collectTaggedHighwayNotes(state.parsedMidi),
          state.concertinaPreset,
        );
      }
    }
  } else {
    state.leadTrackIndex = state.upperTrackIndex ?? state.lowerTrackIndex ?? state.leadTrackIndex ?? 0;
    if (state.instrumentId === 'concertina') {
      state.octaveShift = autoFitConcertinaOctave(
        state.parsedMidi.tracks[state.leadTrackIndex]?.notes ?? [],
        state.concertinaPreset,
      );
    }
  }
  persistCurrentSongSettings();
  rebuildChartFromCurrentSong();
  renderSongTree();
}

function syncTracksPanel() {
  if (!state.parsedMidi) return;
  const tracks = state.parsedMidi.tracks;
  const canSplit = supportsSplitTrackRouting() && tracks.length >= 2;
  const splitActive = isEffectiveSplitRouting();
  const isConcertina = state.instrumentId === 'concertina';

  els.trackRoutingFieldset.hidden = !canSplit;
  if (canSplit) {
    els.trackRoutingLegend.textContent = isConcertina ? 'Concertina Hand Routing' : 'Piano Track Routing';
    els.routingSingleLabel.textContent = isConcertina ? 'Split 1 Track' : 'Single Track';
    els.routingSplitLabel.textContent = isConcertina ? 'Track per Hand (LH / RH)' : 'Two Tracks (Lower / Upper)';
    for (const radio of els.trackRoutingModeRadios) {
      radio.checked = radio.value === state.trackRoutingMode;
    }
  }

  if (splitActive) {
    const hiLabel = isConcertina ? 'RH' : 'Upper';
    const loLabel = isConcertina ? 'LH' : 'Lower';
    const hiText = state.upperTrackIndex !== null ? `${hiLabel}: #${state.upperTrackIndex + 1}` : null;
    const loText = state.lowerTrackIndex !== null ? `${loLabel}: #${state.lowerTrackIndex + 1}` : null;
    els.tracksSummary.textContent = `Tracks & Routing (${[hiText, loText].filter(Boolean).join(' · ')})`;
  } else {
    els.tracksSummary.textContent =
      tracks.length > 1 ? `Tracks & Key Transpose (#${state.leadTrackIndex + 1})` : 'Tracks & Key Transpose';
  }

  const totalShift = state.octaveShift * 12 + state.semitoneTranspose;
  const rowNodes = tracks.map((track, idx) => {
    const fragment = els.trackRoutingRowTemplate.content.cloneNode(true);
    const fieldset = fragment.querySelector('.track-routing-row');
    const legend = fragment.querySelector('[data-slot="legend"]');
    const titleEl = fragment.querySelector('[data-slot="title"]');
    const metaEl = fragment.querySelector('[data-slot="meta"]');
    const hiPill = fragment.querySelector('[data-role-pill="highway"]');
    const bgPill = fragment.querySelector('[data-role-pill="backing"]');
    const loPill = fragment.querySelector('[data-role-pill="lower"]');
    const upPill = fragment.querySelector('[data-role-pill="upper"]');
    const loSpan = fragment.querySelector('[data-slot="lower-label"]');
    const upSpan = fragment.querySelector('[data-slot="upper-label"]');

    const trackTitle = `#${idx + 1} ${track.name}`;
    const shiftedMin = Math.max(21, Math.min(108, track.minMidi + totalShift));
    const shiftedMax = Math.max(21, Math.min(108, track.maxMidi + totalShift));
    const spanStr = `${midiToNoteName(shiftedMin)}–${midiToNoteName(shiftedMax)}`;
    legend.textContent = `Role for ${trackTitle}`;
    titleEl.textContent = trackTitle;
    metaEl.textContent = `${track.noteCount} notes · ${spanStr} · ${track.instrumentName}`;

    loSpan.textContent = isConcertina ? 'LH' : 'Lower';
    upSpan.textContent = isConcertina ? 'RH' : 'Upper';

    const radioName = `track-role-${idx}`;
    for (const pill of [hiPill, bgPill, loPill, upPill]) {
      const input = pill.querySelector('input');
      input.name = radioName;
      input.addEventListener('change', () => {
        if (input.checked) applyTrackRoleSelection(idx, input.value);
      });
    }

    if (canSplit && state.trackRoutingMode === 'split_tracks') {
      hiPill.hidden = true;
      bgPill.hidden = false;
      loPill.hidden = false;
      upPill.hidden = false;

      let activeRole = 'backing';
      if (state.upperTrackIndex === idx) activeRole = 'upper';
      else if (state.lowerTrackIndex === idx) activeRole = 'lower';
      loPill.querySelector('input').checked = activeRole === 'lower';
      upPill.querySelector('input').checked = activeRole === 'upper';
      bgPill.querySelector('input').checked = activeRole === 'backing';
    } else {
      hiPill.hidden = false;
      bgPill.hidden = false;
      loPill.hidden = true;
      upPill.hidden = true;

      const isLead = idx === state.leadTrackIndex;
      hiPill.querySelector('input').checked = isLead;
      bgPill.querySelector('input').checked = !isLead;
      if (tracks.length < 2) {
        bgPill.querySelector('input').disabled = true;
      }
    }

    return fieldset;
  });

  els.trackRoutingList.replaceChildren(...rowNodes);
  els.octaveShiftSelect.value = String(state.octaveShift);
  els.semitoneTransposeSelect.value = String(state.semitoneTranspose);
}

function rebuildChartFromCurrentSong() {
  if (!state.parsedMidi || state.parsedMidi.tracks.length === 0) return;

  const tracks = state.parsedMidi.tracks;
  const splitActive = isEffectiveSplitRouting();
  const isConcertina = state.instrumentId === 'concertina';
  const rawHighwayNotes = collectTaggedHighwayNotes(state.parsedMidi);

  const shiftedNotes = rawHighwayNotes.map((n) => ({
    ...n,
    midi: Math.max(21, Math.min(108, n.midi + state.octaveShift * 12 + state.semitoneTranspose)),
  }));

  const pianoRange = state.instrumentId === 'piano' ? state.activeCalibrationProfile?.pianoRange : null;
  const { mappedNotes, config } = mapTrackNotesToHighway(state.instrumentId, shiftedNotes, {
    preferFourthFinger: state.stringsPreferFourth,
    stringsPreset: state.stringsPreset,
    saxTransposition: state.saxTransposition,
    concertinaPreset: state.concertinaPreset,
    solverMode: state.concertinaSolverMode,
    polyphonyMode: state.concertinaPolyphonyMode,
    pianoMinKey: pianoRange?.minKey,
    pianoMaxKey: pianoRange?.maxKey,
    pianoLayoutMode: state.pianoLayoutMode,
    pianoHighwayOctaves: state.pianoHighwayOctaves,
    pianoLhOctave: state.pianoLhOctave,
    pianoRhOctave: state.pianoRhOctave,
    pianoSplitMidi: state.pianoSplitMidi,
  });

  const highwaySet = splitActive
    ? new Set([state.lowerTrackIndex, state.upperTrackIndex].filter((v) => v !== null))
    : new Set([state.leadTrackIndex]);

  const backingNotes = [];
  for (let i = 0; i < tracks.length; i += 1) {
    if (highwaySet.has(i)) continue;
    const shiftBackingOctave = splitActive && isConcertina ? state.octaveShift * 12 : 0;
    for (const n of tracks[i].notes) {
      backingNotes.push({
        ...n,
        midi: Math.max(21, Math.min(108, n.midi + shiftBackingOctave + state.semitoneTranspose)),
      });
    }
  }
  backingNotes.sort((a, b) => a.startTime - b.startTime);

  state.highwayConfig = config;
  state.leadNotes = mappedNotes;
  state.backingNotes = backingNotes;

  game.setInstrument(state.instrumentId);
  game.loadChart(mappedNotes, state.parsedMidi.durationSec);
  synth.resetSchedule(game.songTime);

  const shiftParts = [];
  if (state.octaveShift !== 0) shiftParts.push(`${state.octaveShift > 0 ? '+' : ''}${state.octaveShift} oct`);
  if (state.semitoneTranspose !== 0) {
    shiftParts.push(`${state.semitoneTranspose > 0 ? '+' : ''}${state.semitoneTranspose} st`);
  }
  const shiftLabel = shiftParts.length > 0 ? ` (${shiftParts.join(', ')})` : '';
  const localTag = state.currentSongIsCustom ? ' · Saved Locally' : '';

  let routeLabel = (tracks[state.leadTrackIndex] ?? tracks[0]).name;
  if (splitActive) {
    const hiName = state.upperTrackIndex !== null ? `#${state.upperTrackIndex + 1}` : null;
    const loName = state.lowerTrackIndex !== null ? `#${state.lowerTrackIndex + 1}` : null;
    if (isConcertina) {
      routeLabel = [hiName && `RH ${hiName}`, loName && `LH ${loName}`].filter(Boolean).join(' + ');
    } else {
      routeLabel = [hiName && `Upper ${hiName}`, loName && `Lower ${loName}`].filter(Boolean).join(' + ');
    }
  }

  const metaLine = `${state.parsedMidi.bpm} BPM • ${routeLabel}${shiftLabel}${localTag}`;

  els.selectedSongTitle.textContent = state.currentSongTitle;
  els.songMeta.textContent = metaLine;
  els.pauseSongLabel.textContent = `${state.currentSongTitle} • ${metaLine}`;

  syncTracksPanel();
  syncTransportUI();
  syncBestScoreHUD();
  syncSenderCastPlaceholder();
  publishCurrentCastChart();
  publishCastFrameNow({ force: true });
}

function applyDefaultRoutingForSong(parsedMidi, { preserveShiftIfSingle = false } = {}) {
  const rec = recommendLeadTrack(parsedMidi, state.instrumentId, {
    stringsPreset: state.stringsPreset,
    concertinaPreset: state.concertinaPreset,
  });
  state.leadTrackIndex = rec.leadTrackIndex;
  state.trackRoutingMode = 'single';
  state.lowerTrackIndex = null;
  state.upperTrackIndex = null;

  if (supportsSplitTrackRouting(state.instrumentId) && parsedMidi.tracks.length >= 2) {
    const splitRec = recommendSplitTracks(parsedMidi, state.instrumentId, {
      concertinaPreset: state.concertinaPreset,
    });
    if (splitRec.canAutoSplit) {
      state.trackRoutingMode = 'split_tracks';
      state.lowerTrackIndex = splitRec.lowerTrackIndex;
      state.upperTrackIndex = splitRec.upperTrackIndex;
      state.leadTrackIndex = splitRec.upperTrackIndex;
      state.octaveShift = state.instrumentId === 'concertina' ? splitRec.suggestedOctaveShift : 0;
      return;
    }
  }

  if (preserveShiftIfSingle) return;
  if (state.instrumentId === 'saxophone') {
    const leadTrack = parsedMidi.tracks[rec.leadTrackIndex];
    state.octaveShift = autoFitSaxOctave(leadTrack?.notes ?? [], state.saxTransposition);
  } else if (state.instrumentId === 'concertina') {
    const leadTrack = parsedMidi.tracks[rec.leadTrackIndex];
    state.octaveShift = autoFitConcertinaOctave(leadTrack?.notes ?? [], state.concertinaPreset);
  } else {
    state.octaveShift = rec.suggestedOctaveShift;
  }
}

function loadParsedSong(
  parsedMidi,
  title,
  { songId, isCustom = false, folderPath = '', restoreSavedSettings = true } = {},
) {
  state.parsedMidi = parsedMidi;
  state.currentSongId = songId;
  state.currentSongIsCustom = isCustom;
  state.currentSongFolder = normalizeFolderPath(folderPath);
  state.currentSongTitle = title;
  game.clearLoopRange();

  const savedSongCfg = restoreSavedSettings ? localStore.getSongSettings(songId) : null;
  if (savedSongCfg && savedSongCfg.leadTrackIndex < parsedMidi.tracks.length) {
    state.leadTrackIndex = savedSongCfg.leadTrackIndex;
    state.octaveShift = savedSongCfg.octaveShift;
    state.semitoneTranspose = savedSongCfg.semitoneTranspose;
    if (savedSongCfg.trackRoutingMode !== undefined && supportsSplitTrackRouting()) {
      state.trackRoutingMode = savedSongCfg.trackRoutingMode;
      state.lowerTrackIndex =
        savedSongCfg.lowerTrackIndex != null && savedSongCfg.lowerTrackIndex < parsedMidi.tracks.length
          ? savedSongCfg.lowerTrackIndex
          : null;
      state.upperTrackIndex =
        savedSongCfg.upperTrackIndex != null && savedSongCfg.upperTrackIndex < parsedMidi.tracks.length
          ? savedSongCfg.upperTrackIndex
          : null;
      if (
        state.trackRoutingMode === 'split_tracks' &&
        state.lowerTrackIndex === null &&
        state.upperTrackIndex === null
      ) {
        applyDefaultRoutingForSong(parsedMidi, { preserveShiftIfSingle: true });
      }
    } else {
      state.trackRoutingMode = 'single';
      state.lowerTrackIndex = null;
      state.upperTrackIndex = null;
    }
  } else {
    state.semitoneTranspose = 0;
    applyDefaultRoutingForSong(parsedMidi);
  }

  localStore.savePreferences({ selectedSongId: songId });
  rebuildChartFromCurrentSong();
  renderSongTree();
}

async function selectSongById(songId) {
  const builtin = SAMPLE_SONGS.find((s) => s.id === songId);
  if (builtin) {
    loadParsedSong(builtin.parsed, builtin.title, { songId: builtin.id, isCustom: false, folderPath: '' });
    return true;
  }

  const custom = await songLibrary.getCustomSong(songId);
  if (custom) {
    const parsed = parseMidiBuffer(custom.midiBytes);
    loadParsedSong(parsed, custom.title, {
      songId: custom.id,
      isCustom: true,
      folderPath: custom.folderPath,
    });
    return true;
  }
  return false;
}

function syncTransportUI() {
  const snap = game.getSnapshot();
  els.playPauseBtn.textContent = snap.isPlaying ? 'Pause' : snap.isFinished ? 'Replay' : 'Play';
  els.skipWaitBtn.hidden = !(state.playMode === 'wait' && snap.isWaiting);
  els.hudScore.textContent = String(snap.score);
  els.hudCombo.textContent = `${snap.combo}x`;
  els.hudAccuracy.textContent = `${snap.accuracy}%`;

  const hasA = snap.loopStartSec !== null;
  const hasB = snap.loopEndSec !== null;
  els.loopClearBtn.hidden = !hasA && !hasB;
  if (hasA && hasB) {
    els.loopStatusPill.hidden = false;
    els.loopStatusPill.textContent = `Loop ${formatSeconds(snap.loopStartSec)}–${formatSeconds(snap.loopEndSec)} (×${snap.loopCount})`;
  } else if (hasA) {
    els.loopStatusPill.hidden = false;
    els.loopStatusPill.textContent = `Loop A: ${formatSeconds(snap.loopStartSec)} → set B`;
  } else {
    els.loopStatusPill.hidden = true;
  }

  const duration = Math.max(0.1, snap.durationSec);
  const clampedTime = Math.max(0, Math.min(duration, snap.songTime));
  els.songProgress.value = Math.round((clampedTime / duration) * 100);
  els.timeReadout.textContent = `${formatSeconds(clampedTime)} / ${formatSeconds(duration)}`;
}

function updateMidiDeviceConfig(deviceKey, patch) {
  const cleanKey = normalizeMidiDeviceKey({ deviceKey });
  const prev = state.midiDeviceConfigs[cleanKey] ?? { octaveShift: 0, handRole: 'auto' };
  const nextEntry = { ...prev, ...patch };
  const nextConfigs = { ...state.midiDeviceConfigs, [cleanKey]: nextEntry };
  const saved = localStore.savePreferences({ midiDeviceConfigs: nextConfigs });
  state.midiDeviceConfigs = { ...saved.midiDeviceConfigs };
  midiInput.setDeviceConfigs(state.midiDeviceConfigs);
}

function renderMidiDeviceMappingList(status) {
  const allDevices = status?.devices ?? [];
  const primaryDevices = allDevices.filter((d) => !d.isAuxiliary);
  const auxDevices = allDevices.filter((d) => d.isAuxiliary);
  const visibleDevices = state.showAuxMidiPorts ? allDevices : primaryDevices.length > 0 ? primaryDevices : allDevices;

  els.midiMappingDetails.hidden = allDevices.length === 0;
  els.midiShowAuxRow.hidden = auxDevices.length === 0;
  els.midiShowAuxCheckbox.checked = state.showAuxMidiPorts;

  if (primaryDevices.length >= 2) {
    els.midiMappingDetails.open = true;
    els.midiMappingSummary.textContent = `MIDI Keyboards Detected (${primaryDevices.length}) · Assign LH / RH & Octave`;
  } else {
    els.midiMappingSummary.textContent =
      auxDevices.length > 0
        ? `MIDI Port Mapping & Channels (${visibleDevices.length} active · ${auxDevices.length} aux)`
        : 'MIDI Port Mapping & Channels';
  }

  const rows = visibleDevices.map((dev) => {
    const frag = els.midiDeviceRowTemplate.content.cloneNode(true);
    const fieldset = frag.querySelector('.midi-device-row');
    const legend = frag.querySelector('[data-slot="legend"]');
    const nameEl = frag.querySelector('[data-slot="name"]');
    const metaEl = frag.querySelector('[data-slot="meta"]');
    const roleSelect = frag.querySelector('[data-slot="role"]');
    const octaveSelect = frag.querySelector('[data-slot="octave"]');

    const auxTag = dev.isAuxiliary ? ' (Aux)' : '';
    legend.textContent = `Mapping for ${dev.name}`;
    nameEl.textContent = `${dev.name}${auxTag}`;

    const chList = dev.seenChannels?.length ? `Ch ${dev.seenChannels.join(',')}` : 'No notes yet';
    const lastPart = dev.lastNoteName ? ` · Last ${dev.lastNoteName}` : '';
    metaEl.textContent = `${chList}${lastPart} · ${dev.rxNoteCount ?? 0} rx`;

    const savedCfg = state.midiDeviceConfigs[dev.deviceKey] ?? {
      handRole: dev.handRole ?? 'auto',
      octaveShift: dev.octaveShift ?? 0,
    };
    roleSelect.value = savedCfg.handRole ?? 'auto';
    octaveSelect.value = String(savedCfg.octaveShift ?? 0);

    roleSelect.addEventListener('change', () => {
      updateMidiDeviceConfig(dev.deviceKey, { handRole: roleSelect.value });
    });
    octaveSelect.addEventListener('change', () => {
      updateMidiDeviceConfig(dev.deviceKey, { octaveShift: Number(octaveSelect.value) || 0 });
    });

    return fieldset;
  });

  els.midiDeviceMappingsList.replaceChildren(...rows);
}

function syncMidiDeviceUI(status) {
  if (state.instrumentId !== 'piano') return;
  renderMidiDeviceMappingList(status);

  if (status.lastActivity) {
    const act = status.lastActivity;
    const roleTag = act.handRole && act.handRole !== 'auto' ? ` · ${act.handRole.toUpperCase()}` : '';
    els.midiLiveMonitor.textContent = `Live MIDI: ${act.deviceName} · Ch ${act.channel} · ${act.noteName} (MIDI ${act.midi})${roleTag}`;
    els.midiLiveMonitor.dataset.state = 'active';
  }

  if (!status.supported) {
    els.midiDeviceSummary.textContent =
      'Web MIDI unavailable in this browser. Use computer keys (A–K) or click on-screen piano keys.';
    setInputStatus('Piano Keys Ready: press A–K or click keys', 'idle');
    return;
  }
  if (status.lastError) {
    els.midiDeviceSummary.textContent = status.lastError;
    setInputStatus(`MIDI Error: ${status.lastError}`, 'error');
    return;
  }
  if (status.devices.length === 0) {
    els.midiDeviceSummary.textContent = status.connected
      ? 'Web MIDI ready — no hardware keyboard detected yet. Plug in USB MIDI or click piano keys.'
      : 'Click "Connect MIDI" for USB/Bluetooth keyboards, or play with keys A–K.';
    setInputStatus(
      status.connected ? 'Web MIDI Ready (A–K keys active)' : 'Piano Ready: Connect MIDI or use A–K keys',
      'idle',
    );
    return;
  }
  const primary = status.devices.filter((d) => !d.isAuxiliary);
  const shown = primary.length > 0 ? primary : status.devices;
  const names = shown.map((d) => d.name).join(', ');
  els.midiDeviceSummary.textContent = `Connected MIDI: ${names}`;
  setInputStatus(`MIDI Ready: ${names}`, 'active');
}

async function togglePlayPause() {
  await synth.ensureContext();
  await mic.resumeIfSuspended();
  if (game.isFinished) {
    game.resetPlayback();
    synth.resetSchedule(game.songTime);
    game.isPlaying = true;
  } else {
    game.isPlaying = !game.isPlaying;
    if (!game.isPlaying) {
      synth.stopAllVoices();
    } else {
      synth.resetSchedule(game.songTime);
    }
  }
  syncTransportUI();
  publishCastFrameNow({ force: true });
}

function restartSong({ autoPlay = false } = {}) {
  game.resetPlayback();
  synth.resetSchedule(game.songTime);
  game.isPlaying = autoPlay;
  syncTransportUI();
  publishCastFrameNow({ force: true });
}

function disableMicrophone() {
  mic.stop();
  state.micActive = false;
  state.micAutoManaged = false;
  state.latestPitch = null;
  state.latestRms = 0;
  state.lastMicClipAt = 0;
  delete els.inputStatusPill.dataset.clipping;
  els.micToggleBtn.textContent = 'Enable Microphone';
  if (isMicInstrument(state.instrumentId)) {
    setInputStatus('Microphone disabled', 'idle');
  }
  if (!state.leadGuideUserOverride) {
    els.leadVolSlider.value = '60';
    els.leadVolOutput.textContent = '60%';
    synth.setVolumes({ leadVolume: 0.6 });
    localStore.savePreferences({ leadVolumePct: 60 });
  }
}

async function enableMicrophone({ auto = false } = {}) {
  if (!isMicInstrument(state.instrumentId)) return false;
  try {
    const offsets = buildEffectiveMidiOffsets(state.activeCalibrationProfile, state.tuningOffsetCents);
    await mic.start({
      roomFilterEnabled: state.roomFilterEnabled,
      rmsThreshold: state.rmsThreshold,
      tuningOffsetCents: state.tuningOffsetCents,
      clarityThreshold: state.instrumentId === 'concertina' ? state.clarityThreshold : 0,
      polyphonicEnabled: isPolyphonicMicActive(),
      calibrationOffsets: offsets,
      harmonicWeights: state.activeCalibrationProfile?.harmonicWeights ?? null,
      polyphonicSpec: buildCurrentPolyphonicSpec(state.instrumentId, state.activeCalibrationProfile, offsets),
      captureRawAudio: Boolean(state.calibrationSession && state.calibrationSession.instrumentId !== 'piano'),
    });
    state.micActive = true;
    state.micAutoManaged = auto;
    state.lastMicClipAt = 0;
    delete els.inputStatusPill.dataset.clipping;
    els.micToggleBtn.textContent = 'Disable Microphone';
    const modeTag = mic.mode === 'worklet-worker' ? 'Worker DSP' : 'Audio DSP';
    setInputStatus(`Mic Live (${modeTag}): listening for pitch`, 'active');

    if (!state.leadGuideUserOverride) {
      els.leadVolSlider.value = '0';
      els.leadVolOutput.textContent = '0%';
      synth.setVolumes({ leadVolume: 0 });
    }
    return true;
  } catch (err) {
    state.micActive = false;
    state.micAutoManaged = false;
    els.micToggleBtn.textContent = 'Enable Microphone';
    const reason = err?.message || 'Permission denied';
    setInputStatus(
      auto ? `Mic auto-start paused (${reason}) — click Enable Microphone` : `Mic Error: ${reason}`,
      'error',
    );
    return false;
  }
}

async function toggleMicrophone() {
  if (state.micActive) {
    disableMicrophone();
    return;
  }
  await enableMicrophone({ auto: false });
}

function applyTempoPct(rawPct, { persist = true } = {}) {
  const pct = Math.max(25, Math.min(150, Math.round(Number(rawPct) || 100)));
  state.tempoPct = pct;
  els.tempoSlider.value = String(pct);
  els.tempoOutput.textContent = `${pct}%`;
  els.pauseTempoSlider.value = String(pct);
  els.pauseTempoOutput.textContent = `${pct}%`;
  updateRangeProgressFallback(els.tempoSlider);
  updateRangeProgressFallback(els.pauseTempoSlider);
  game.setTempoScale(pct / 100);
  if (persist) {
    localStore.savePreferences({ tempoPct: pct });
  }
}

function applyTuningOffsetCents(cents, { persist = true, instrumentId = state.instrumentId } = {}) {
  const clamped = Math.max(-100, Math.min(100, Math.round(Number(cents) || 0)));
  const key = getMicInstrumentKey(instrumentId);
  state.micSettings[key].tuningOffsetCents = clamped;

  if (getMicInstrumentKey(state.instrumentId) === key) {
    state.tuningOffsetCents = clamped;
    const offsets = buildEffectiveMidiOffsets(state.activeCalibrationProfile, clamped);
    mic.setCalibration({
      tuningOffsetCents: clamped,
      calibrationOffsets: offsets,
      polyphonicSpec: buildCurrentPolyphonicSpec(state.instrumentId, state.activeCalibrationProfile, offsets),
    });
    els.tuningOffsetSlider.value = String(clamped);
    els.tuningOffsetOutput.textContent = `${clamped > 0 ? '+' : ''}${clamped}¢`;
    updateRangeProgressFallback(els.tuningOffsetSlider);
  }
  if (persist) {
    localStore.saveMicSettings(key, { tuningOffsetCents: clamped });
  }
}

const calibrationWizard = createCalibrationWizard({
  state,
  els,
  localStore,
  calibrationScratch,
  mic,
  midiInput,
  synth,
  game,
  enableMicrophone,
  isMicInstrument,
  getMicInstrumentKey,
  getCurrentCalibrationPresetKey,
  applyTuningOffsetCents,
  syncActiveCalibrationProfile,
  persistCurrentSongSettings,
  rebuildChartFromCurrentSong,
  updateRangeProgressFallback,
});

async function importMidiFiles(files, targetFolderPath = '') {
  if (!files || files.length === 0) return;
  const normFolder = normalizeFolderPath(targetFolderPath);
  if (normFolder && !state.customFolders.includes(normFolder)) {
    state.customFolders = [...state.customFolders, normFolder].toSorted((a, b) => a.localeCompare(b));
    localStore.savePreferences({ customFolders: state.customFolders });
  }

  let lastLoaded = null;
  for (const file of files) {
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const parsed = parseMidiBuffer(bytes);
      if (parsed.tracks.length === 0) {
        throw new Error(`No playable note tracks found in ${file.name}.`);
      }
      const cleanName = file.name.replace(/\.(mid|midi)$/i, '');
      const savedRecord = await songLibrary.saveCustomSong({
        fileName: file.name,
        title: cleanName,
        midiBytes: bytes,
        bpm: parsed.bpm,
        durationSec: parsed.durationSec,
        trackCount: parsed.tracks.length,
        folderPath: normFolder,
      });
      lastLoaded = { parsed, title: cleanName, savedRecord };
    } catch (err) {
      setInputStatus(`MIDI Load Error: ${err?.message || 'Invalid MIDI file'}`, 'error');
    }
  }

  state.customSongs = await songLibrary.listCustomSongs();
  if (lastLoaded) {
    loadParsedSong(lastLoaded.parsed, lastLoaded.title, {
      songId: lastLoaded.savedRecord.id,
      isCustom: true,
      folderPath: lastLoaded.savedRecord.folderPath,
    });
    if (lastLoaded.parsed.tracks.length > 1) {
      els.tracksDetails.open = true;
    }
  } else {
    renderSongTree();
  }
}

async function handleInstrumentChange(nextInstrumentId) {
  if (!nextInstrumentId || nextInstrumentId === state.instrumentId) return;
  state.instrumentId = nextInstrumentId;
  localStore.savePreferences({ instrumentId: state.instrumentId });
  syncInstrumentRadios();
  syncInstrumentPanels();
  syncMicProfileForInstrument(state.instrumentId);

  if (state.parsedMidi) {
    const savedSongCfg = localStore.getSongSettings(state.currentSongId);
    if (!savedSongCfg) {
      applyDefaultRoutingForSong(state.parsedMidi);
    } else if (savedSongCfg.trackRoutingMode === undefined && supportsSplitTrackRouting()) {
      const splitRec = recommendSplitTracks(state.parsedMidi, state.instrumentId, {
        concertinaPreset: state.concertinaPreset,
      });
      if (splitRec.canAutoSplit) {
        state.trackRoutingMode = 'split_tracks';
        state.lowerTrackIndex = splitRec.lowerTrackIndex;
        state.upperTrackIndex = splitRec.upperTrackIndex;
        state.leadTrackIndex = splitRec.upperTrackIndex;
        if (state.instrumentId === 'concertina') {
          state.octaveShift = splitRec.suggestedOctaveShift;
        }
      } else {
        state.trackRoutingMode = 'single';
      }
    } else if (!supportsSplitTrackRouting()) {
      state.trackRoutingMode = 'single';
    }
    rebuildChartFromCurrentSong();
    renderSongTree();
  }

  if (isMicInstrument(state.instrumentId)) {
    if (!state.micActive) {
      await enableMicrophone({ auto: true });
    } else if (mic.roomFilterEnabled !== state.roomFilterEnabled) {
      await enableMicrophone({ auto: state.micAutoManaged });
    } else {
      await mic.resumeIfSuspended();
    }
  } else if (state.micActive) {
    disableMicrophone();
  }
}

async function enterGameplayStage({ autoPlay = true } = {}) {
  if (!state.parsedMidi) return;

  // Move live setup panel cleanly into Pause Menu while Pause dialog is closed
  els.pauseSetupSlot.appendChild(els.liveSetupPanel);
  state.screen = 'stage';
  els.lobbyScreen.hidden = true;
  els.stageScreen.hidden = false;

  viewSwitcher.syncMount(els.canvasShell);
  state.activeViewMode = viewSwitcher.activeMode;
  syncViewModeUI();

  if (isMicInstrument(state.instrumentId) && !state.micActive) {
    await enableMicrophone({ auto: true });
  }
  await synth.ensureContext();
  await mic.resumeIfSuspended();

  restartSong({ autoPlay });
}

function openPauseMenu() {
  if (state.screen !== 'stage' || els.pauseDialog.open) return;
  if (game.isPlaying) {
    game.isPlaying = false;
    synth.stopAllVoices();
    syncTransportUI();
    publishCastFrameNow({ force: true });
  }
  els.pauseDialog.showModal();
}

async function resumeFromPauseMenu() {
  if (els.pauseDialog.open) {
    els.pauseDialog.close('resume');
  }
  await synth.ensureContext();
  await mic.resumeIfSuspended();
  if (game.isFinished) {
    game.resetPlayback();
  }
  synth.resetSchedule(game.songTime);
  game.isPlaying = true;
  syncTransportUI();
  publishCastFrameNow({ force: true });
}

function returnToSongPicker() {
  if (els.pauseDialog.open) {
    els.pauseDialog.close('library');
  }
  if (game.isPlaying) {
    game.isPlaying = false;
  }
  synth.stopAllVoices();
  viewSwitcher.unmountAll();

  // Move live setup panel back into Lobby's collapsible setup disclosure
  els.lobbySetupSlot.appendChild(els.liveSetupPanel);
  state.screen = 'lobby';
  els.stageScreen.hidden = true;
  els.lobbyScreen.hidden = false;

  renderSongTree();
  syncBestScoreHUD();
}

async function refreshLegalStorageSummary() {
  const libSummary = await songLibrary.getLibrarySummary();
  const localSummary = localStore.getStorageSummary();
  const totalKb = ((libSummary.totalBytes + localSummary.approxBytes) / 1024).toFixed(1);
  els.legalStorageSummary.textContent = `Browser Storage: ${libSummary.count} uploaded MIDI(s) · ${localSummary.scoreCount} personal track record(s) · ~${totalKb} KB total`;
  els.clearSongsBtn.disabled = libSummary.count === 0;
}

function setupDialogLightDismissFallback() {
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) dialog.close();
      });
    }
  }

  for (const dialog of [els.pauseDialog, els.legalDialog, els.calibrationDialog, els.castDialog]) {
    dialog.addEventListener('close', () => {
      dialog.returnValue = '';
      if (dialog === els.calibrationDialog) {
        calibrationWizard.teardown();
      }
    });
  }
}

function applySavedPreferencesToUI() {
  syncInstrumentRadios();
  for (const radio of els.playModeRadios) {
    radio.checked = radio.value === state.playMode;
  }

  applyTempoPct(state.tempoPct, { persist: false });

  els.zoomSlider.value = String(Math.round(state.lookaheadSec * 10));
  els.zoomOutput.textContent = `${state.lookaheadSec.toFixed(1)}s`;

  els.stringsPresetSelect.value = state.stringsPreset;
  syncStringsLegendUI();
  els.stringsFourthCheckbox.checked = state.stringsPreferFourth;
  els.stringsPolyphonyCheckbox.checked = state.stringsPolyphonyEnabled;
  els.saxTranspositionSelect.value = state.saxTransposition;
  els.concertinaPresetSelect.value = state.concertinaPreset;
  els.concertinaSolverSelect.value = state.concertinaSolverMode;
  els.concertinaPolyphonySelect.value = state.concertinaPolyphonyMode;
  els.polyphonicConstraintsCheckbox.checked = state.polyphonicPresetConstraints;
  els.pianoLayoutModeSelect.value = state.pianoLayoutMode;
  els.pianoCondensedFields.hidden = state.pianoLayoutMode !== 'condensed';
  els.pianoHighwayOctavesSelect.value = String(state.pianoHighwayOctaves);
  els.pianoLhOctaveSelect.value = state.pianoLhOctave;
  els.pianoRhOctaveSelect.value = state.pianoRhOctave;
  els.pianoOctaveFlexibleCheckbox.checked = state.pianoOctaveFlexible;
  els.pianoSynthMonitorCheckbox.checked = state.pianoSynthMonitor;
  midiInput.setDeviceConfigs(state.midiDeviceConfigs);
  game.setPianoOptions({
    octaveFlexible: state.pianoOctaveFlexible,
    physicalRange: localStore.getCalibrationProfile('piano:default')?.pianoRange ?? null,
  });
  els.castDimLocalCheckbox.checked = state.castDimLocalStage;
  els.castAppIdInput.value = state.castReceiverAppId;
  syncActiveCalibrationProfile();

  els.backingVolSlider.value = String(savedPrefs.backingVolumePct);
  els.backingVolOutput.textContent = `${savedPrefs.backingVolumePct}%`;
  els.leadVolSlider.value = String(savedPrefs.leadVolumePct);
  els.leadVolOutput.textContent = `${savedPrefs.leadVolumePct}%`;
  synth.setVolumes({
    backingVolume: savedPrefs.backingVolumePct / 100,
    leadVolume: savedPrefs.leadVolumePct / 100,
  });

  syncLatencyOffsetMs(game.latencyOffsetMs, { persist: false });

  syncMicProfileForInstrument(state.instrumentId);
  els.lobbySetupDetails.open = !state.lobbySetupCollapsed;
  els.privacyBanner.hidden = state.privacyBannerDismissed;
}

function bindEvents() {
  for (const radio of [...els.instrumentRadios, ...els.pauseInstrumentRadios]) {
    radio.addEventListener('change', async () => {
      if (!radio.checked) return;
      await handleInstrumentChange(radio.value);
    });
  }

  for (const radio of [...els.viewModeRadios, ...els.lobbyViewModeRadios]) {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      switchHighwayRenderer(radio.value, { persist: true });
    });
  }

  for (const radio of els.playModeRadios) {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      state.playMode = radio.value;
      localStore.savePreferences({ playMode: state.playMode });
      game.setMode(state.playMode);
      syncTransportUI();
      syncBestScoreHUD();
      renderSongTree();
    });
  }

  // Collapsible Lobby setup state persistence
  els.lobbySetupDetails.addEventListener('toggle', () => {
    state.lobbySetupCollapsed = !els.lobbySetupDetails.open;
    localStore.savePreferences({ lobbySetupCollapsed: state.lobbySetupCollapsed });
  });

  // Dismissible privacy banner
  els.dismissPrivacyBannerBtn.addEventListener('click', () => {
    state.privacyBannerDismissed = true;
    els.privacyBanner.hidden = true;
    localStore.savePreferences({ privacyBannerDismissed: true });
  });

  // FileTree Filter & New Folder controls
  els.libraryFilterInput.addEventListener('input', () => {
    state.libraryFilter = els.libraryFilterInput.value;
    renderSongTree();
  });

  els.toggleNewFolderBtn.addEventListener('click', () => {
    const show = els.newFolderForm.hidden;
    els.newFolderForm.hidden = !show;
    if (show) {
      els.newFolderInput.value = '';
      els.newFolderInput.focus();
    }
  });

  els.cancelNewFolderBtn.addEventListener('click', () => {
    els.newFolderForm.hidden = true;
    els.newFolderInput.value = '';
  });

  els.newFolderInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) {
      e.preventDefault();
    }
  });

  els.newFolderForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const norm = normalizeFolderPath(els.newFolderInput.value);
    if (!norm) {
      els.newFolderInput.focus();
      return;
    }
    if (!state.customFolders.includes(norm)) {
      state.customFolders = [...state.customFolders, norm].toSorted((a, b) => a.localeCompare(b));
      localStore.savePreferences({ customFolders: state.customFolders });
    }
    els.newFolderForm.hidden = true;
    els.newFolderInput.value = '';
    renderSongTree();
  });

  els.songFolderSelect.addEventListener('change', async () => {
    if (!state.currentSongIsCustom || !state.currentSongId) return;
    await moveCustomSongToFolder(state.currentSongId, els.songFolderSelect.value);
  });

  els.deleteCustomSongBtn.addEventListener('click', async () => {
    if (!state.currentSongIsCustom || !state.currentSongId) return;
    await songLibrary.deleteCustomSong(state.currentSongId);
    state.customSongs = await songLibrary.listCustomSongs();
    const fallback = SAMPLE_SONGS[0];
    loadParsedSong(fallback.parsed, fallback.title, { songId: fallback.id, isCustom: false, folderPath: '' });
  });

  els.midiFileInput.addEventListener('change', async () => {
    const files = Array.from(els.midiFileInput.files ?? []);
    if (files.length > 0) await importMidiFiles(files, '');
    els.midiFileInput.value = '';
  });

  els.midiDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.midiDropzone.classList.add('is-dragover');
  });
  els.midiDropzone.addEventListener('dragleave', () => {
    els.midiDropzone.classList.remove('is-dragover');
  });
  els.midiDropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    els.midiDropzone.classList.remove('is-dragover');
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) await importMidiFiles(files, '');
  });

  els.tempoSlider.addEventListener('input', () => applyTempoPct(els.tempoSlider.value));
  els.pauseTempoSlider.addEventListener('input', () => applyTempoPct(els.pauseTempoSlider.value));

  els.zoomSlider.addEventListener('input', () => {
    const sec = Number(els.zoomSlider.value) / 10;
    state.lookaheadSec = sec;
    els.zoomOutput.textContent = `${sec.toFixed(1)}s`;
    viewSwitcher.activeRenderer.setLookaheadSec(sec);
    localStore.savePreferences({ lookaheadSec: sec });
    updateRangeProgressFallback(els.zoomSlider);
    publishCurrentCastChart();
  });

  els.backingVolSlider.addEventListener('input', () => {
    const pct = Number(els.backingVolSlider.value);
    els.backingVolOutput.textContent = `${pct}%`;
    synth.setVolumes({ backingVolume: pct / 100 });
    localStore.savePreferences({ backingVolumePct: pct });
    updateRangeProgressFallback(els.backingVolSlider);
  });

  els.leadVolSlider.addEventListener('input', () => {
    const pct = Number(els.leadVolSlider.value);
    state.leadGuideUserOverride = true;
    els.leadVolOutput.textContent = `${pct}%`;
    synth.setVolumes({ leadVolume: pct / 100 });
    localStore.savePreferences({ leadVolumePct: pct, leadGuideUserOverride: true });
    updateRangeProgressFallback(els.leadVolSlider);
  });

  els.stringsPresetSelect.addEventListener('change', () => {
    state.stringsPreset = els.stringsPresetSelect.value;
    localStore.savePreferences({ stringsPreset: state.stringsPreset });
    syncStringsLegendUI();
    syncActiveCalibrationProfile();
    if (state.parsedMidi && !localStore.getSongSettings(state.currentSongId)) {
      const rec = recommendLeadTrack(state.parsedMidi, state.instrumentId, { stringsPreset: state.stringsPreset });
      state.leadTrackIndex = rec.leadTrackIndex;
      state.octaveShift = rec.suggestedOctaveShift;
    }
    rebuildChartFromCurrentSong();
  });

  els.stringsFourthCheckbox.addEventListener('change', () => {
    state.stringsPreferFourth = els.stringsFourthCheckbox.checked;
    localStore.savePreferences({ stringsPreferFourth: state.stringsPreferFourth });
    rebuildChartFromCurrentSong();
  });

  els.stringsPolyphonyCheckbox.addEventListener('change', () => {
    state.stringsPolyphonyEnabled = els.stringsPolyphonyCheckbox.checked;
    localStore.savePreferences({ stringsPolyphonyEnabled: state.stringsPolyphonyEnabled });
    mic.setCalibration({
      polyphonicEnabled: isPolyphonicMicActive(),
      polyphonicSpec: buildCurrentPolyphonicSpec(),
    });
  });

  els.saxTranspositionSelect.addEventListener('change', () => {
    state.saxTransposition = els.saxTranspositionSelect.value;
    localStore.savePreferences({ saxTransposition: state.saxTransposition });
    syncActiveCalibrationProfile();
    rebuildChartFromCurrentSong();
  });

  els.saxAutofitBtn.addEventListener('click', () => {
    if (!state.parsedMidi) return;
    const track = state.parsedMidi.tracks[state.leadTrackIndex];
    state.octaveShift = autoFitSaxOctave(track?.notes ?? [], state.saxTransposition);
    persistCurrentSongSettings();
    rebuildChartFromCurrentSong();
  });

  calibrationWizard.bindEvents();

  els.concertinaPresetSelect.addEventListener('change', () => {
    state.concertinaPreset = els.concertinaPresetSelect.value;
    localStore.savePreferences({ concertinaPreset: state.concertinaPreset });
    syncActiveCalibrationProfile();
    if (state.parsedMidi && !localStore.getSongSettings(state.currentSongId)) {
      applyDefaultRoutingForSong(state.parsedMidi);
    }
    rebuildChartFromCurrentSong();
  });

  els.concertinaSolverSelect.addEventListener('change', () => {
    state.concertinaSolverMode = els.concertinaSolverSelect.value;
    localStore.savePreferences({ concertinaSolverMode: state.concertinaSolverMode });
    rebuildChartFromCurrentSong();
  });

  els.concertinaPolyphonySelect.addEventListener('change', () => {
    state.concertinaPolyphonyMode = els.concertinaPolyphonySelect.value;
    localStore.savePreferences({ concertinaPolyphonyMode: state.concertinaPolyphonyMode });
    mic.setCalibration({
      polyphonicEnabled: isPolyphonicMicActive(),
      polyphonicSpec: buildCurrentPolyphonicSpec(),
    });
    rebuildChartFromCurrentSong();
  });

  els.concertinaAutofitBtn.addEventListener('click', () => {
    if (!state.parsedMidi) return;
    const rawNotes = collectTaggedHighwayNotes(state.parsedMidi);
    state.octaveShift = autoFitConcertinaOctave(rawNotes, state.concertinaPreset);
    persistCurrentSongSettings();
    rebuildChartFromCurrentSong();
  });

  els.concertinaClaritySlider.addEventListener('input', () => {
    const threshold = Number((Number(els.concertinaClaritySlider.value) / 100).toFixed(2));
    state.clarityThreshold = threshold;
    state.micSettings.concertina.clarityThreshold = threshold;
    mic.setCalibration({ clarityThreshold: state.instrumentId === 'concertina' ? threshold : 0 });
    els.concertinaClarityOutput.textContent = threshold.toFixed(2);
    localStore.saveMicSettings('concertina', { clarityThreshold: threshold });
    updateRangeProgressFallback(els.concertinaClaritySlider);
  });

  els.micToggleBtn.addEventListener('click', toggleMicrophone);

  els.midiConnectBtn.addEventListener('click', async () => {
    const status = await midiInput.connect();
    syncMidiDeviceUI(status);
  });

  els.pianoLayoutModeSelect.addEventListener('change', () => {
    state.pianoLayoutMode = els.pianoLayoutModeSelect.value;
    els.pianoCondensedFields.hidden = state.pianoLayoutMode !== 'condensed';
    localStore.savePreferences({ pianoLayoutMode: state.pianoLayoutMode });
    rebuildChartFromCurrentSong();
  });

  els.pianoHighwayOctavesSelect.addEventListener('change', () => {
    state.pianoHighwayOctaves = Math.max(2, Math.min(5, Number(els.pianoHighwayOctavesSelect.value) || 3));
    localStore.savePreferences({ pianoHighwayOctaves: state.pianoHighwayOctaves });
    rebuildChartFromCurrentSong();
  });

  els.pianoLhOctaveSelect.addEventListener('change', () => {
    state.pianoLhOctave = els.pianoLhOctaveSelect.value;
    localStore.savePreferences({ pianoLhOctave: state.pianoLhOctave });
    rebuildChartFromCurrentSong();
  });

  els.pianoRhOctaveSelect.addEventListener('change', () => {
    state.pianoRhOctave = els.pianoRhOctaveSelect.value;
    localStore.savePreferences({ pianoRhOctave: state.pianoRhOctave });
    rebuildChartFromCurrentSong();
  });

  els.pianoOctaveFlexibleCheckbox.addEventListener('change', () => {
    state.pianoOctaveFlexible = els.pianoOctaveFlexibleCheckbox.checked;
    localStore.savePreferences({ pianoOctaveFlexible: state.pianoOctaveFlexible });
    game.setPianoOptions({
      octaveFlexible: state.pianoOctaveFlexible,
      physicalRange: state.activeCalibrationProfile?.pianoRange ?? null,
    });
  });

  els.pianoSynthMonitorCheckbox.addEventListener('change', () => {
    state.pianoSynthMonitor = els.pianoSynthMonitorCheckbox.checked;
    localStore.savePreferences({ pianoSynthMonitor: state.pianoSynthMonitor });
  });

  els.midiShowAuxCheckbox.addEventListener('change', () => {
    state.showAuxMidiPorts = els.midiShowAuxCheckbox.checked;
    syncMidiDeviceUI(midiInput.getStatus());
  });

  // Navigation & Pause Menu actions
  els.startSessionBtn.addEventListener('click', () => enterGameplayStage({ autoPlay: true }));
  els.openPauseMenuBtn.addEventListener('click', openPauseMenu);
  els.resumePlayBtn.addEventListener('click', resumeFromPauseMenu);
  els.pauseRestartBtn.addEventListener('click', () => {
    if (els.pauseDialog.open) els.pauseDialog.close('restart');
    restartSong({ autoPlay: true });
  });
  els.backToLibraryBtn.addEventListener('click', returnToSongPicker);

  els.playPauseBtn.addEventListener('click', togglePlayPause);
  els.restartBtn.addEventListener('click', () => restartSong({ autoPlay: game.isPlaying }));
  els.skipWaitBtn.addEventListener('click', () => {
    game.skipCurrentWaitNote();
    syncTransportUI();
    publishCastFrameNow({ force: true });
  });

  els.loopABtn.addEventListener('click', () => {
    const startSec = Math.max(0, game.songTime);
    const existingEnd = game.loopEndSec !== null && game.loopEndSec > startSec + 0.5 ? game.loopEndSec : null;
    game.setLoopRange(startSec, existingEnd);
    syncTransportUI();
  });

  els.loopBBtn.addEventListener('click', () => {
    const endSec = Math.max(0.5, game.songTime);
    const startSec =
      game.loopStartSec !== null && game.loopStartSec < endSec - 0.5 ? game.loopStartSec : Math.max(0, endSec - 4);
    game.setLoopRange(startSec, endSec);
    syncTransportUI();
  });

  els.loopClearBtn.addEventListener('click', () => {
    game.clearLoopRange();
    syncTransportUI();
  });

  els.songProgress.addEventListener('click', (e) => {
    const rect = els.songProgress.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const targetSec = frac * Math.max(0.1, game.durationSec);
    game.seek(targetSec);
    synth.resetSchedule(game.songTime);
    syncTransportUI();
    publishCastFrameNow({ force: true });
  });

  const openCastModal = () => {
    if (castController) syncCastUI(castController.getState());
    els.castDialog.showModal();
  };
  els.lobbyCastBtn.addEventListener('click', openCastModal);
  els.stageCastBtn.addEventListener('click', openCastModal);
  els.exitTvCastBtn.addEventListener('click', () => castController?.stopCast());
  els.castStopBtn.addEventListener('click', () => castController?.stopCast());
  els.castPocketStopBtn.addEventListener('click', () => castController?.stopCast());
  els.castShowLocalBtn.addEventListener('click', () => {
    state.castDimLocalStage = false;
    els.castDimLocalCheckbox.checked = false;
    localStore.savePreferences({ castDimLocalStage: false });
    syncSenderCastPlaceholder();
  });

  els.castTvFullscreenBtn.addEventListener('click', async () => {
    if (!castController) return;
    const entering = castController.getState().mode !== 'tv_fullscreen';
    if (entering && state.screen === 'lobby' && state.parsedMidi) {
      await enterGameplayStage({ autoPlay: false });
    }
    await castController.toggleTvFullscreen(els.stageScreen);
    if (els.castDialog.open) els.castDialog.close();
  });

  els.castPresentationBtn.addEventListener('click', async () => {
    if (!castController) return;
    await castController.startPresentationCast({ castAppId: state.castReceiverAppId });
    publishCurrentCastChart();
    publishCastFrameNow({ force: true });
  });

  els.castWindowBtn.addEventListener('click', async () => {
    if (!castController) return;
    await castController.openReceiverWindow();
    publishCurrentCastChart();
    publishCastFrameNow({ force: true });
  });

  els.castDimLocalCheckbox.addEventListener('change', () => {
    state.castDimLocalStage = els.castDimLocalCheckbox.checked;
    localStore.savePreferences({ castDimLocalStage: state.castDimLocalStage });
    syncSenderCastPlaceholder();
  });

  els.castAppIdInput.addEventListener('input', () => {
    const saved = localStore.savePreferences({ castReceiverAppId: els.castAppIdInput.value });
    state.castReceiverAppId = saved.castReceiverAppId;
    castController?.syncDefaultRequest(state.castReceiverAppId);
  });

  els.castLatencySlider.addEventListener('input', () => {
    syncLatencyOffsetMs(els.castLatencySlider.value);
  });

  const openLegalModal = async () => {
    await refreshLegalStorageSummary();
    els.legalDialog.showModal();
  };
  els.openLegalBtn.addEventListener('click', openLegalModal);
  els.pauseLegalBtn.addEventListener('click', openLegalModal);

  els.clearSongsBtn.addEventListener('click', async () => {
    await songLibrary.clearAllCustomSongs();
    state.customSongs = [];
    if (state.currentSongIsCustom) {
      const fallback = SAMPLE_SONGS[0];
      loadParsedSong(fallback.parsed, fallback.title, { songId: fallback.id, isCustom: false, folderPath: '' });
    } else {
      renderSongTree();
    }
    await refreshLegalStorageSummary();
  });

  els.clearAllDataBtn.addEventListener('click', async () => {
    await songLibrary.clearAllCustomSongs();
    await calibrationScratch.purgeAllRecordings();
    localStore.clearAllLocalStore();
    state.customSongs = [];
    state.customFolders = [];
    state.collapsedFolders = [];
    state.lobbySetupCollapsed = false;
    state.privacyBannerDismissed = false;
    state.leadGuideUserOverride = false;

    const resetPrefs = localStore.loadPreferences();
    state.instrumentId = resetPrefs.instrumentId;
    state.stringsPreset = resetPrefs.stringsPreset;
    state.saxTransposition = resetPrefs.saxTransposition;
    state.stringsPreferFourth = resetPrefs.stringsPreferFourth;
    state.stringsPolyphonyEnabled = resetPrefs.stringsPolyphonyEnabled;
    state.concertinaPreset = resetPrefs.concertinaPreset;
    state.concertinaSolverMode = resetPrefs.concertinaSolverMode;
    state.concertinaPolyphonyMode = resetPrefs.concertinaPolyphonyMode;
    state.polyphonicPresetConstraints = resetPrefs.polyphonicPresetConstraints;
    state.pianoLayoutMode = resetPrefs.pianoLayoutMode;
    state.pianoHighwayOctaves = resetPrefs.pianoHighwayOctaves;
    state.pianoLhOctave = resetPrefs.pianoLhOctave;
    state.pianoRhOctave = resetPrefs.pianoRhOctave;
    state.pianoSplitMidi = resetPrefs.pianoSplitMidi;
    state.pianoOctaveFlexible = resetPrefs.pianoOctaveFlexible;
    state.pianoSynthMonitor = resetPrefs.pianoSynthMonitor;
    state.midiDeviceConfigs = { ...resetPrefs.midiDeviceConfigs };
    state.playMode = resetPrefs.playMode;
    state.tempoPct = resetPrefs.tempoPct;
    state.lookaheadSec = resetPrefs.lookaheadSec;
    state.castReceiverAppId = resetPrefs.castReceiverAppId;
    state.castDimLocalStage = resetPrefs.castDimLocalStage;
    game.setLatencyOffsetMs(resetPrefs.latencyOffsetMs);
    castController?.stopCast();
    castController?.syncDefaultRequest('');
    state.micSettings = {
      strings: { ...resetPrefs.micSettings.strings },
      saxophone: { ...resetPrefs.micSettings.saxophone },
      concertina: { ...resetPrefs.micSettings.concertina },
    };
    state.rmsThreshold = resetPrefs.rmsThreshold;
    state.tuningOffsetCents = resetPrefs.tuningOffsetCents;
    state.roomFilterEnabled = resetPrefs.roomFilterEnabled;
    state.clarityThreshold = resetPrefs.micSettings.concertina.clarityThreshold ?? 0.78;
    applySavedPreferencesToUI();
    syncInstrumentPanels();
    switchHighwayRenderer(gpuCapability.recommendedMode, { persist: false });

    if (state.micActive && !isMicInstrument(state.instrumentId)) {
      disableMicrophone();
    }

    const fallback = SAMPLE_SONGS[0];
    loadParsedSong(fallback.parsed, fallback.title, {
      songId: fallback.id,
      isCustom: false,
      folderPath: '',
      restoreSavedSettings: false,
    });
    await refreshLegalStorageSummary();
  });

  for (const radio of els.trackRoutingModeRadios) {
    radio.addEventListener('change', () => {
      if (radio.checked) handleRoutingModeSwitch(radio.value);
    });
  }

  els.octaveShiftSelect.addEventListener('change', () => {
    state.octaveShift = Number(els.octaveShiftSelect.value) || 0;
    persistCurrentSongSettings();
    rebuildChartFromCurrentSong();
  });

  els.semitoneTransposeSelect.addEventListener('change', () => {
    state.semitoneTranspose = Number(els.semitoneTransposeSelect.value) || 0;
    persistCurrentSongSettings();
    rebuildChartFromCurrentSong();
  });

  els.latencySlider.addEventListener('input', () => {
    syncLatencyOffsetMs(els.latencySlider.value);
  });

  els.gateSlider.addEventListener('input', () => {
    const rms = Number(els.gateSlider.value) / 1000;
    const key = getMicInstrumentKey();
    state.rmsThreshold = rms;
    state.micSettings[key].rmsThreshold = rms;
    mic.setCalibration({ rmsThreshold: rms });
    els.gateOutput.textContent = rms.toFixed(3);
    localStore.saveMicSettings(key, { rmsThreshold: rms });
    updateRangeProgressFallback(els.gateSlider);
  });

  els.tuningOffsetSlider.addEventListener('input', () => {
    applyTuningOffsetCents(els.tuningOffsetSlider.value);
  });

  els.tuningOffsetResetBtn.addEventListener('click', () => {
    applyTuningOffsetCents(0);
  });

  els.polyphonicConstraintsCheckbox.addEventListener('change', () => {
    state.polyphonicPresetConstraints = els.polyphonicConstraintsCheckbox.checked;
    localStore.savePreferences({ polyphonicPresetConstraints: state.polyphonicPresetConstraints });
    mic.setCalibration({
      polyphonicSpec: buildCurrentPolyphonicSpec(),
    });
  });

  els.roomFilterCheckbox.addEventListener('change', async () => {
    const enabled = els.roomFilterCheckbox.checked;
    const key = getMicInstrumentKey();
    state.roomFilterEnabled = enabled;
    state.micSettings[key].roomFilterEnabled = enabled;
    localStore.saveMicSettings(key, { roomFilterEnabled: enabled });
    if (state.micActive) {
      await enableMicrophone({ auto: state.micAutoManaged });
    }
  });

  // Pointer interaction on on-screen Piano keys (works seamlessly in both 2D and 3D renderers)
  let activePointerMidi = null;
  els.canvasShell.addEventListener('pointerdown', (e) => {
    if (state.screen !== 'stage' || state.instrumentId !== 'piano') return;
    const hitMidi = viewSwitcher.activeRenderer.hitTestPianoKey(e.clientX, e.clientY);
    if (hitMidi !== null) {
      activePointerMidi = hitMidi;
      midiInput.pressVirtualKey(hitMidi, 100, 'pointer');
      synth.playPreviewNote(hitMidi, 0.25, 'piano').catch(() => {});
    }
  });
  const releasePointerKey = () => {
    if (activePointerMidi !== null) {
      midiInput.releaseVirtualKey(activePointerMidi, 'pointer');
      activePointerMidi = null;
    }
  };
  window.addEventListener('pointerup', releasePointerKey);
  window.addEventListener('pointercancel', releasePointerKey);

  // Resume suspended AudioContext on first user interaction when auto-started
  const unlockAudioGesture = () => {
    mic.resumeIfSuspended();
  };
  window.addEventListener('pointerdown', unlockAudioGesture, { passive: true });
  window.addEventListener('keydown', unlockAudioGesture, { passive: true });

  // Keyboard shortcuts:
  // - Escape on stage -> Pause Menu
  // - Space on stage -> Skip wait note or toggle on-highway play/pause
  // - Enter in lobby (outside form inputs) -> Start Playing
  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const tag = e.target?.tagName;
    const isInteractiveTarget =
      tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'SUMMARY';

    if (e.key === 'Escape') {
      if (state.screen === 'stage' && !els.pauseDialog.open && !els.legalDialog.open && !els.calibrationDialog.open) {
        e.preventDefault();
        openPauseMenu();
      }
      return;
    }

    if (e.code === 'Space') {
      if (
        state.screen !== 'stage' ||
        isInteractiveTarget ||
        els.pauseDialog.open ||
        els.legalDialog.open ||
        els.calibrationDialog.open
      ) {
        return;
      }
      e.preventDefault();
      if (state.playMode === 'wait' && game.isWaiting) {
        game.skipCurrentWaitNote();
        syncTransportUI();
      } else {
        togglePlayPause();
      }
      return;
    }

    if (e.key === 'Enter') {
      if (state.screen === 'lobby' && !isInteractiveTarget && !els.legalDialog.open && !els.calibrationDialog.open) {
        e.preventDefault();
        enterGameplayStage({ autoPlay: true });
      }
    }
  });

  midiInput.onNoteEvent((ev) => {
    if (state.instrumentId !== 'piano') return;
    if (ev.type === 'noteOn') {
      game.notifyMidiNoteOn(ev.midi, ev.handRole);
      if (ev.source === 'midi') {
        const status = midiInput.getStatus();
        const roleTag = ev.handRole && ev.handRole !== 'auto' ? ` · ${ev.handRole.toUpperCase()}` : '';
        const actNote = status.lastActivity?.noteName ?? '';
        els.midiLiveMonitor.textContent = `Live MIDI: ${ev.deviceName || 'Keyboard'} · Ch ${ev.channel ?? 1} · ${actNote} (MIDI ${ev.midi})${roleTag}`;
        els.midiLiveMonitor.dataset.state = 'active';
        if (state.pianoSynthMonitor) {
          synth.playPreviewNote(ev.midi, 0.22, 'piano').catch(() => {});
        }
      } else if (ev.source === 'keyboard') {
        synth.playPreviewNote(ev.midi, 0.22, 'piano').catch(() => {});
      }
    }
  });

  midiInput.onDevicesChange(syncMidiDeviceUI);

  for (const slider of document.querySelectorAll('input[type="range"]')) {
    updateRangeProgressFallback(slider);
  }
}

/**
 * Decoupled ~60Hz audio/DSP simulation step so pitch polling & game timing stay
 * responsive independently of 2D/3D visual rendering frame rate.
 */
function simulationTick() {
  const now = performance.now();
  const dt = state.lastSimTime ? (now - state.lastSimTime) / 1000 : 0.016;
  state.lastSimTime = now;

  if (state.micActive) {
    mic.setExpectedTargets(isPolyphonicMicActive() && game.isPlaying ? game.getActivePolyphonicTargets() : null);
    const sampled = mic.samplePitch();
    state.latestPitch = sampled.pitch;
    state.latestRms = sampled.rms;
    const isClipping = Boolean(
      state.latestPitch && (state.latestPitch.clipped || state.latestPitch.detectedPitches?.some((p) => p.clipped)),
    );
    if (isClipping) {
      state.lastMicClipAt = now;
      if (els.inputStatusPill.dataset.clipping !== '1') {
        els.inputStatusPill.dataset.clipping = '1';
        setInputStatus('⚠ Mic Clipping — lower OS mic input gain', 'error');
      }
    } else if (els.inputStatusPill.dataset.clipping === '1' && now - state.lastMicClipAt > 1500) {
      delete els.inputStatusPill.dataset.clipping;
      const modeTag = mic.mode === 'worklet-worker' ? 'Worker DSP' : 'Audio DSP';
      setInputStatus(`Mic Live (${modeTag}): listening for pitch`, 'active');
    }
  } else {
    mic.setExpectedTargets(null);
    state.latestPitch = null;
    state.latestRms = 0;
  }

  const prevWaiting = game.isWaiting;
  const prevJudgmentTime = game.lastJudgment?.time ?? null;
  const snap = game.update(dt, {
    pitch: state.latestPitch,
    activeMidiKeys: midiInput.activeKeys,
    activeMidiByHand: midiInput.activeByHand,
  });

  if (snap.didLoopWrap) {
    synth.resetSchedule(snap.songTime);
  }

  synth.scheduleWindow({
    songTime: snap.songTime,
    tempoScale: snap.tempoScale,
    isPaused: !snap.isPlaying || snap.isWaiting,
    leadNotes: state.leadNotes,
    backingNotes: state.backingNotes,
    instrumentId: state.instrumentId,
  });

  publishCastFrameNow({
    now,
    force: snap.didLoopWrap || snap.isWaiting !== prevWaiting || (game.lastJudgment?.time ?? null) !== prevJudgmentTime,
  });

  if (snap.justFinished && snap.qualifiesForHighScore && state.currentSongId) {
    const { isNewBest } = localStore.recordCompletedRun({
      songId: state.currentSongId,
      leadTrackIndex: state.leadTrackIndex,
      trackKey: computeCurrentScoreTrackKey(),
      instrumentId: state.instrumentId,
      playMode: state.playMode,
      score: snap.score,
      accuracy: snap.accuracy,
      maxCombo: snap.maxCombo,
      tempoPct: state.tempoPct,
    });
    if (isNewBest) {
      game.lastJudgment = {
        type: 'perfect',
        label: 'NEW PERSONAL BEST!',
        noteName: `${snap.score} pts`,
        time: snap.songTime,
      };
    }
    syncBestScoreHUD();
  }
}

function renderLoop(timestamp) {
  const frameDeltaMs = state.lastFrameTime ? timestamp - state.lastFrameTime : 16.6;
  state.lastFrameTime = timestamp;

  const hasOpenModal = els.pauseDialog.open || els.legalDialog.open || els.calibrationDialog.open;
  if (state.screen === 'stage' && state.activeViewMode === '3d') {
    const shouldFallback = frameBudgetMonitor.recordFrame(
      frameDeltaMs,
      document.visibilityState === 'visible' && !hasOpenModal,
    );
    if (shouldFallback) {
      switchHighwayRenderer('2d', { persist: false });
      setInputStatus('Switched to 2D Highway for smoother FPS', 'idle');
    }
  }

  if (els.calibrationDialog.open && state.calibrationSession && state.calibrationSession.instrumentId !== 'piano') {
    els.calibrationLiveLevelMeter.value = Math.min(100, Math.round(state.latestRms * 500));
    if (state.latestPitch) {
      const sign = state.latestPitch.centsOff >= 0 ? '+' : '';
      els.calibrationLiveReadout.textContent = `${state.latestPitch.noteName} (${sign}${state.latestPitch.centsOff}¢)`;
    } else {
      els.calibrationLiveReadout.textContent = state.micActive ? 'Listening (quiet)…' : 'Mic disabled';
    }
  }

  if (els.calibrationDetails.open && (state.screen === 'lobby' || els.pauseDialog.open)) {
    els.micLevelMeter.value = Math.min(100, Math.round(state.latestRms * 500));
    if (state.latestPitch) {
      const clipTag =
        state.latestPitch.clipped || state.latestPitch.detectedPitches?.some((p) => p.clipped) ? ' · ⚠ Clipping' : '';
      if (Array.isArray(state.latestPitch.detectedPitches) && state.latestPitch.detectedPitches.length > 1) {
        const chordText = state.latestPitch.detectedPitches
          .slice(0, 4)
          .map((p) => p.noteName)
          .join(' + ');
        els.calibrationPitchReadout.textContent = `${chordText}${clipTag}`;
      } else {
        const sign = state.latestPitch.centsOff >= 0 ? '+' : '';
        const writtenSuffix =
          state.instrumentId === 'saxophone'
            ? ` · Written ${midiToSaxNoteName(state.latestPitch.nearestMidi + (state.highwayConfig?.transposition?.writtenOffset ?? 9))}`
            : '';
        els.calibrationPitchReadout.textContent = `${state.latestPitch.noteName} (${sign}${state.latestPitch.centsOff}¢)${writtenSuffix}${clipTag}`;
      }
    } else {
      els.calibrationPitchReadout.textContent = state.micActive ? 'Listening (quiet)…' : 'Mic disabled';
    }
  }

  if (state.screen === 'stage' && state.highwayConfig) {
    const snap = game.getSnapshot();
    const isPocketController = isExternalCastActive() && state.castDimLocalStage;
    if (isPocketController) {
      if (state.latestPitch) {
        const clipTag =
          state.latestPitch.clipped || state.latestPitch.detectedPitches?.some((p) => p.clipped) ? ' · ⚠ CLIP' : '';
        if (Array.isArray(state.latestPitch.detectedPitches) && state.latestPitch.detectedPitches.length > 1) {
          els.castPocketPitch.textContent = `${state.latestPitch.detectedPitches
            .slice(0, 4)
            .map((p) => p.noteName)
            .join(' + ')}${clipTag}`;
        } else {
          const sign = state.latestPitch.centsOff >= 0 ? '+' : '';
          els.castPocketPitch.textContent = `${state.latestPitch.noteName} (${sign}${state.latestPitch.centsOff}¢)${clipTag}`;
        }
      } else {
        els.castPocketPitch.textContent = state.micActive ? 'Mic Listening (quiet)…' : 'Controller Active';
      }
    } else {
      viewSwitcher.activeRenderer.render({
        config: state.highwayConfig,
        notes: game.notes,
        songTime: snap.songTime,
        bpm: state.parsedMidi?.bpm ?? 120,
        activeMidiKeys: midiInput.activeKeys,
        activeMidiByHand: midiInput.activeByHand,
        detectedPitch: state.latestPitch,
        gameSnapshot: snap,
        hitEffects: game.hitEffects,
      });
    }
    syncTransportUI();
  }

  requestAnimationFrame(renderLoop);
}

async function tryAutoEnableMicOnBoot() {
  if (!isMicInstrument(state.instrumentId)) return;
  try {
    if (navigator.permissions?.query) {
      const perm = await navigator.permissions.query({ name: 'microphone' });
      if (perm.state === 'granted') {
        await enableMicrophone({ auto: true });
        return;
      }
      if (perm.state === 'prompt') {
        setInputStatus('Mic ready — starts automatically on Play or Enable Microphone', 'idle');
      }
    }
  } catch {
    // Some browsers throw on permissions.query({ name: 'microphone' }); ignore cleanly
  }
}

async function initReceiverMode() {
  document.body.dataset.receiverMode = 'true';
  state.screen = 'stage';
  els.lobbyScreen.hidden = true;
  els.stageScreen.hidden = false;
  els.castSenderPlaceholder.hidden = true;
  els.castReceiverBanner.hidden = false;

  const receiver = createHighwayCastReceiver({
    viewSwitcher,
    canvasShell: els.canvasShell,
    hudEls: {
      title: els.selectedSongTitle,
      score: els.hudScore,
      combo: els.hudCombo,
      accuracy: els.hudAccuracy,
      banner: els.castReceiverBanner,
    },
  });
  await receiver.connect();
  receiver.startRenderLoop();
}

async function init() {
  if (isCastReceiverUrl(window.location.search)) {
    await initReceiverMode();
    return;
  }

  setupDialogLightDismissFallback();
  try {
    await calibrationScratch.purgeAllRecordings();
  } catch {
    // ignore startup scratch cleanup failures
  }
  castController = createHighwayCastController({
    onStateChange: syncCastUI,
  });
  castController.syncDefaultRequest(state.castReceiverAppId);
  syncCastUI(castController.getState());

  applySavedPreferencesToUI();
  bindEvents();
  syncInstrumentPanels();
  syncViewModeUI();

  try {
    state.customSongs = await songLibrary.listCustomSongs();
  } catch {
    state.customSongs = [];
  }

  const loadedSaved = await selectSongById(state.currentSongId);
  if (!loadedSaved) {
    const firstSong = SAMPLE_SONGS[0];
    loadParsedSong(firstSong.parsed, firstSong.title, { songId: firstSong.id, isCustom: false, folderPath: '' });
  }

  await tryAutoEnableMicOnBoot();

  state.lastSimTime = performance.now();
  setInterval(simulationTick, 16);
  requestAnimationFrame(renderLoop);
}

init();
