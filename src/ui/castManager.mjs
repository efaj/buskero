const CAST_CHANNEL_NAME = 'buskero-highway-cast';
const FRAME_THROTTLE_MS = 30;
const DRIFT_SNAP_SEC = 0.12;
const DRIFT_SLEW_ALPHA = 0.35;

/**
 * Determine whether the current page query selects the dedicated cast receiver view.
 * @param {string} [search]
 */
export function isCastReceiverUrl(search = globalThis.location?.search ?? '') {
  try {
    return new URLSearchParams(search).get('receiver') === '1';
  } catch {
    return false;
  }
}

/**
 * Normalize an optional Google Cast App ID (`[A-Za-z0-9_-]{4,16}`).
 * @param {string} [raw]
 */
export function sanitizeCastAppId(raw = '') {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^[A-Za-z0-9_-]{4,16}$/.test(trimmed) ? trimmed : '';
}

/**
 * Build candidate URLs passed to W3C `PresentationRequest`, placing an optional
 * `cast:<APP_ID>` receiver ahead of the local `?receiver=1` page URL.
 * @param {string} receiverUrl
 * @param {string} [castAppId]
 */
export function buildPresentationUrls(receiverUrl, castAppId = '') {
  const cleanId = sanitizeCastAppId(castAppId);
  return cleanId ? [`cast:${cleanId}`, receiverUrl] : [receiverUrl];
}

function resolveReceiverUrl(windowRef) {
  const rawHref = windowRef?.location?.href;
  if (typeof rawHref === 'string' && rawHref.length > 0) {
    try {
      const url = new URL(rawHref);
      url.search = '?receiver=1';
      url.hash = '';
      return url.href;
    } catch {
      // Fallback below when href cannot be parsed as URL
    }
  }
  return '?receiver=1';
}

function serializeChartNote(note, idx) {
  return {
    id: idx,
    targetMidi: note.targetMidi,
    startTime: note.startTime,
    endTime: note.endTime,
    duration: note.duration,
    noteName: note.noteName,
    laneIndices: Array.isArray(note.laneIndices) ? [...note.laneIndices] : [],
    primaryLane: note.primaryLane ?? 0,
    openNote: Boolean(note.openNote),
    stringIndex: note.stringIndex ?? null,
    stringId: note.stringId ?? null,
    rowIndex: note.rowIndex ?? null,
    activeRowIndices: Array.isArray(note.activeRowIndices) ? [...note.activeRowIndices] : null,
    finger: note.finger ?? null,
    hand: note.hand ?? null,
    handRole: note.handRole ?? null,
    manualHand: note.manualHand ?? null,
    manualRowIndex: note.manualRowIndex ?? null,
    foldedMidi: note.foldedMidi ?? null,
    octaveFoldOffset: note.octaveFoldOffset ?? 0,
    subLaneSlot: note.subLaneSlot ?? 'full',
    shape: note.shape ?? null,
    badgeText: note.badgeText ?? null,
    secondaryBadge: note.secondaryBadge ?? null,
    waitPrompt: note.waitPrompt ?? null,
    direction: note.direction ?? null,
    color: note.color ?? null,
    unscored: Boolean(note.unscored),
    isAirCue: Boolean(note.isAirCue),
    chordGroupId: note.chordGroupId ?? null,
    mergedIntoColumnCard: Boolean(note.mergedIntoColumnCard),
    reedKey: note.reedKey ?? null,
    status: note.status ?? 'pending',
    waitProgress: Number((note.waitProgress ?? 0).toFixed(2)),
  };
}

function serializePitchPayload(pitch) {
  if (!pitch) return null;
  return {
    nearestMidi: pitch.nearestMidi ?? pitch.midi ?? null,
    midiFloat: pitch.midiFloat ?? null,
    centsOff: Number.isFinite(pitch.centsOff) ? Math.round(pitch.centsOff) : 0,
    frequencyHz: Number.isFinite(pitch.frequencyHz) ? Math.round(pitch.frequencyHz * 10) / 10 : 0,
    noteName: pitch.noteName ?? '',
    confidence: Number((pitch.confidence ?? 0).toFixed(2)),
    clipped: Boolean(pitch.clipped),
    detectedPitches: Array.isArray(pitch.detectedPitches)
      ? pitch.detectedPitches.slice(0, 6).map((p) => ({
          nearestMidi: p.nearestMidi ?? p.midi,
          midi: p.midi ?? p.nearestMidi,
          noteName: p.noteName ?? '',
          centsOff: Number.isFinite(p.centsOff) ? Math.round(p.centsOff) : 0,
          clipped: Boolean(p.clipped),
        }))
      : null,
  };
}

function serializeSnapshotPayload(snap) {
  if (!snap) return null;
  return {
    instrumentId: snap.instrumentId,
    isPlaying: Boolean(snap.isPlaying),
    isFinished: Boolean(snap.isFinished),
    isWaiting: Boolean(snap.isWaiting),
    tempoScale: snap.tempoScale ?? 1,
    score: snap.score ?? 0,
    combo: snap.combo ?? 0,
    accuracy: snap.accuracy ?? 100,
    counts: snap.counts ? { ...snap.counts } : { perfect: 0, good: 0, miss: 0 },
    lastJudgment: snap.lastJudgment ? { ...snap.lastJudgment } : null,
    waitNoteIds: Array.isArray(snap.waitNotes) ? snap.waitNotes.map((n) => n.id) : [],
  };
}

/**
 * Sender-side Highway Cast Controller supporting:
 * - Fullscreen Landscape TV Cast Mode + Screen Wake Lock (universal OS Screen Cast / Mirroring)
 * - W3C Presentation API (`PresentationRequest`) second-screen receiver / Chromecast App ID
 * - Local Pop-Out Receiver Window (`?receiver=1` via `BroadcastChannel`)
 */
export function createHighwayCastController({
  BroadcastChannelRef = globalThis.BroadcastChannel,
  PresentationRequestRef = globalThis.PresentationRequest,
  navigatorRef = globalThis.navigator,
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  screenRef = globalThis.screen,
  onStateChange = null,
} = {}) {
  const receiverUrl = resolveReceiverUrl(windowRef);
  let mode = 'idle'; // 'idle' | 'tv_fullscreen' | 'presentation' | 'window'
  let connected = false;
  let wakeLockSentinel = null;
  let wakeLockActive = false;
  let error = null;
  let presentationConn = null;
  let defaultRequest = null;
  let popupWindow = null;
  let broadcastChannel = null;
  let fullscreenEntered = false;
  let lastFrameSentAt = -Infinity;
  let lastChart = null;
  let lastFrame = null;
  let lastSentNoteStates = [];

  function notifyState() {
    onStateChange?.(getState());
  }

  function getState() {
    return {
      mode,
      connected,
      presentationSupported: typeof PresentationRequestRef === 'function',
      wakeLockActive,
      receiverUrl,
      error,
    };
  }

  async function requestWakeLock() {
    if (!navigatorRef?.wakeLock?.request) return false;
    try {
      if (wakeLockSentinel) {
        wakeLockActive = true;
        return true;
      }
      const sentinel = await navigatorRef.wakeLock.request('screen');
      wakeLockSentinel = sentinel;
      wakeLockActive = true;
      sentinel?.addEventListener?.('release', () => {
        if (wakeLockSentinel === sentinel) {
          wakeLockSentinel = null;
          wakeLockActive = false;
          notifyState();
        }
      });
      notifyState();
      return true;
    } catch {
      wakeLockActive = false;
      return false;
    }
  }

  async function releaseWakeLock() {
    const sentinel = wakeLockSentinel;
    wakeLockSentinel = null;
    wakeLockActive = false;
    if (sentinel?.release) {
      try {
        await sentinel.release();
      } catch {
        // Ignore release errors when document is already inactive
      }
    }
  }

  function setTvDataset(active) {
    const body = documentRef?.body;
    if (!body?.dataset) return;
    if (active) {
      body.dataset.tvCast = 'true';
    } else {
      delete body.dataset.tvCast;
    }
  }

  function sendPacket(packet) {
    let payloadStr = null;
    if (presentationConn && presentationConn.state === 'connected' && typeof presentationConn.send === 'function') {
      try {
        payloadStr = JSON.stringify(packet);
        presentationConn.send(payloadStr);
      } catch {
        // Ignore transient send failures on closing connection
      }
    }
    if (broadcastChannel) {
      try {
        broadcastChannel.postMessage(packet);
      } catch {
        // Ignore closed channel
      }
    }
  }

  function replayStateToReceiver() {
    if (lastChart) {
      sendPacket(lastChart);
    }
    if (lastFrame) {
      const fullStates = lastSentNoteStates.map(([status, wp], idx) => [idx, status, wp]);
      sendPacket({ ...lastFrame, noteStates: fullStates });
    }
  }

  function ensureBroadcastChannel() {
    if (broadcastChannel || typeof BroadcastChannelRef !== 'function') return broadcastChannel;
    broadcastChannel = new BroadcastChannelRef(CAST_CHANNEL_NAME);
    broadcastChannel.onmessage = (event) => {
      if (event?.data?.type === 'hello') {
        replayStateToReceiver();
      } else if (event?.data?.type === 'bye' && mode === 'window') {
        stopCast();
      }
    };
    return broadcastChannel;
  }

  function wirePresentationConnection(conn) {
    if (!conn) return;
    if (presentationConn && presentationConn !== conn) {
      try {
        presentationConn.onconnect = null;
        presentationConn.onclose = null;
        presentationConn.onterminate = null;
        presentationConn.onmessage = null;
        presentationConn.close?.();
      } catch {
        // ignore cleanup error
      }
    }
    presentationConn = conn;
    mode = 'presentation';
    connected = conn.state === 'connected';
    error = null;

    conn.onconnect = () => {
      mode = 'presentation';
      connected = true;
      error = null;
      requestWakeLock();
      replayStateToReceiver();
      notifyState();
    };
    conn.onmessage = (event) => {
      try {
        const msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (msg?.type === 'hello') {
          replayStateToReceiver();
        }
      } catch {
        // Ignore malformed receiver message
      }
    };
    const handleDisconnect = () => {
      if (presentationConn === conn) {
        presentationConn = null;
        if (mode === 'presentation') {
          mode = 'idle';
          connected = false;
          releaseWakeLock();
          notifyState();
        }
      }
    };
    conn.onclose = handleDisconnect;
    conn.onterminate = handleDisconnect;

    if (connected) {
      requestWakeLock();
      replayStateToReceiver();
    }
    notifyState();
  }

  function handleVisibilityChange() {
    if (documentRef?.visibilityState === 'visible' && mode !== 'idle' && !wakeLockSentinel) {
      requestWakeLock();
    }
  }

  function handleFullscreenChange() {
    const fsEl = documentRef?.fullscreenElement ?? null;
    if (fsEl) {
      fullscreenEntered = true;
      return;
    }
    if (fullscreenEntered && mode === 'tv_fullscreen') {
      fullscreenEntered = false;
      mode = 'idle';
      connected = false;
      setTvDataset(false);
      screenRef?.orientation?.unlock?.();
      releaseWakeLock();
      notifyState();
    }
  }

  documentRef?.addEventListener?.('visibilitychange', handleVisibilityChange);
  documentRef?.addEventListener?.('fullscreenchange', handleFullscreenChange);

  function syncDefaultRequest(castAppId = '') {
    if (typeof PresentationRequestRef !== 'function' || !navigatorRef?.presentation) {
      defaultRequest = null;
      return null;
    }
    try {
      const req = new PresentationRequestRef(buildPresentationUrls(receiverUrl, castAppId));
      req.addEventListener?.('connectionavailable', (event) => {
        if (event?.connection) {
          wirePresentationConnection(event.connection);
        }
      });
      defaultRequest = req;
      navigatorRef.presentation.defaultRequest = req;
      return req;
    } catch {
      return null;
    }
  }

  async function stopCast() {
    const prevMode = mode;
    if (prevMode === 'presentation' || prevMode === 'window') {
      sendPacket({ type: 'bye' });
    }

    mode = 'idle';
    connected = false;
    error = null;
    fullscreenEntered = false;
    setTvDataset(false);
    lastSentNoteStates = [];

    if (presentationConn) {
      const conn = presentationConn;
      presentationConn = null;
      try {
        conn.onclose = null;
        conn.onterminate = null;
        conn.close?.();
        conn.terminate?.();
      } catch {
        // ignore close errors
      }
    }

    if (broadcastChannel) {
      try {
        broadcastChannel.close?.();
      } catch {
        // ignore
      }
      broadcastChannel = null;
    }

    if (popupWindow) {
      try {
        if (!popupWindow.closed) popupWindow.close?.();
      } catch {
        // ignore
      }
      popupWindow = null;
    }

    if (prevMode === 'tv_fullscreen' && documentRef?.fullscreenElement && documentRef?.exitFullscreen) {
      try {
        await documentRef.exitFullscreen();
      } catch {
        // ignore
      }
    }

    try {
      screenRef?.orientation?.unlock?.();
    } catch {
      // ignore unsupported orientation unlock
    }

    await releaseWakeLock();
    notifyState();
  }

  async function toggleTvFullscreen(stageEl) {
    if (mode === 'tv_fullscreen') {
      await stopCast();
      return false;
    }
    if (mode !== 'idle') {
      await stopCast();
    }
    mode = 'tv_fullscreen';
    connected = true;
    error = null;
    fullscreenEntered = false;
    setTvDataset(true);
    await requestWakeLock();
    notifyState();

    if (stageEl?.requestFullscreen) {
      try {
        await stageEl.requestFullscreen();
        fullscreenEntered = Boolean(documentRef?.fullscreenElement);
      } catch {
        // Allow software TV layout mode even if Fullscreen API fails (e.g. iOS Safari)
      }
    }

    try {
      await screenRef?.orientation?.lock?.('landscape');
    } catch {
      // Orientation lock requires fullscreen on Android Chrome and is unsupported on desktop
    }
    return true;
  }

  async function startPresentationCast({ castAppId = '' } = {}) {
    if (typeof PresentationRequestRef !== 'function') {
      error = 'Presentation API unavailable in this browser — use Fullscreen TV Cast or Receiver Window.';
      notifyState();
      return null;
    }
    if (mode !== 'idle') {
      await stopCast();
    }
    error = null;
    try {
      const req = new PresentationRequestRef(buildPresentationUrls(receiverUrl, castAppId));
      const conn = await req.start();
      wirePresentationConnection(conn);
      return conn;
    } catch (err) {
      mode = 'idle';
      connected = false;
      error = err?.name === 'NotAllowedError' ? 'Cast selection cancelled.' : err?.message || 'Unable to start cast.';
      notifyState();
      return null;
    }
  }

  async function openReceiverWindow() {
    if (mode !== 'idle') {
      await stopCast();
    }
    error = null;
    const channel = ensureBroadcastChannel();
    const popup = windowRef?.open?.(receiverUrl, 'buskero-highway-receiver', 'popup,width=1280,height=720');
    if (windowRef?.open && !popup) {
      broadcastChannel?.close?.();
      broadcastChannel = null;
      mode = 'idle';
      connected = false;
      error = 'Popup blocked — allow popups or open ?receiver=1 in another window.';
      notifyState();
      return null;
    }
    popupWindow = popup ?? null;
    mode = 'window';
    connected = Boolean(channel || popupWindow);
    await requestWakeLock();
    replayStateToReceiver();
    notifyState();
    return popupWindow;
  }

  function publishChart({
    title = '',
    bpm = 120,
    lookaheadSec = 2.5,
    viewMode = '2d',
    config = null,
    notes = [],
  } = {}) {
    if (!config) return;
    const serializedNotes = notes.map((note, idx) => serializeChartNote(note, idx));
    lastSentNoteStates = serializedNotes.map((n) => [n.status, n.waitProgress]);
    lastChart = {
      type: 'chart',
      title,
      bpm,
      lookaheadSec,
      viewMode,
      config,
      notes: serializedNotes,
    };
    if (mode === 'presentation' || mode === 'window') {
      sendPacket(lastChart);
    }
  }

  function publishFrame({
    now = typeof performance !== 'undefined' ? performance.now() : Date.now(),
    force = false,
    songTime = 0,
    tempoScale = 1,
    viewMode = '2d',
    lookaheadSec = 2.5,
    activeMidiKeys = null,
    activeMidiByHand = null,
    detectedPitch = null,
    gameSnapshot = null,
    hitEffects = [],
    notes = [],
  } = {}) {
    if (mode !== 'presentation' && mode !== 'window') return false;
    if (!force && now - lastFrameSentAt < FRAME_THROTTLE_MS) return false;
    lastFrameSentAt = now;

    const noteStates = [];
    for (let i = 0; i < notes.length; i += 1) {
      const n = notes[i];
      const status = n.status ?? 'pending';
      const wp = Math.round((n.waitProgress || 0) * 100) / 100;
      const prev = lastSentNoteStates[i];
      if (!prev || prev[0] !== status || prev[1] !== wp) {
        noteStates.push([i, status, wp]);
        lastSentNoteStates[i] = [status, wp];
      }
    }

    lastFrame = {
      type: 'frame',
      songTime,
      tempoScale,
      viewMode,
      lookaheadSec,
      activeMidiKeys: Array.from(activeMidiKeys ?? []),
      activeMidiByHand: activeMidiByHand
        ? {
            lh: Array.from(activeMidiByHand.lh ?? []),
            rh: Array.from(activeMidiByHand.rh ?? []),
          }
        : null,
      detectedPitch: serializePitchPayload(detectedPitch),
      gameSnapshot: serializeSnapshotPayload(gameSnapshot),
      hitEffects: Array.isArray(hitEffects) ? hitEffects.map((e) => ({ ...e })) : [],
      noteStates,
    };
    sendPacket(lastFrame);
    return true;
  }

  function dispose() {
    documentRef?.removeEventListener?.('visibilitychange', handleVisibilityChange);
    documentRef?.removeEventListener?.('fullscreenchange', handleFullscreenChange);
    if (defaultRequest && navigatorRef?.presentation?.defaultRequest === defaultRequest) {
      navigatorRef.presentation.defaultRequest = null;
    }
    return stopCast();
  }

  return {
    getState,
    syncDefaultRequest,
    toggleTvFullscreen,
    startPresentationCast,
    openReceiverWindow,
    stopCast,
    publishChart,
    publishFrame,
    dispose,
  };
}

/**
 * Dedicated full-screen Highway Cast Receiver (`?receiver=1`).
 * Listens over W3C `PresentationReceiver` and `BroadcastChannel`, maintains an
 * interpolated 60 fps `displaySongTime`, and renders via `viewSwitcher`.
 */
export function createHighwayCastReceiver({
  viewSwitcher,
  canvasShell = null,
  hudEls = {},
  BroadcastChannelRef = globalThis.BroadcastChannel,
  navigatorRef = globalThis.navigator,
  requestAnimationFrameRef = globalThis.requestAnimationFrame,
  cancelAnimationFrameRef = globalThis.cancelAnimationFrame,
} = {}) {
  let chart = null;
  let hasFrame = false;
  let connected = false;
  let displaySongTime = -1.2;
  let targetSongTime = -1.2;
  let tempoScale = 1;
  let activeViewMode = viewSwitcher?.activeMode ?? '2d';
  let lookaheadSec = 2.5;
  let activeMidiKeys = new Set();
  let activeMidiByHand = { lh: new Set(), rh: new Set() };
  let detectedPitch = null;
  let gameSnapshot = {
    isPlaying: false,
    isFinished: false,
    isWaiting: false,
    tempoScale: 1,
    score: 0,
    combo: 0,
    accuracy: 100,
    counts: { perfect: 0, good: 0, miss: 0 },
    lastJudgment: null,
    waitNotes: [],
  };
  let hitEffects = [];
  let rafId = null;
  let lastFrameAt = 0;
  let broadcastChannel = null;
  const presentationConns = new Set();

  function updateHud() {
    if (hudEls.title) {
      hudEls.title.textContent = chart?.title ? `${chart.title} · TV Receiver` : 'Buskero TV Receiver';
    }
    if (hudEls.score) hudEls.score.textContent = String(gameSnapshot.score ?? 0);
    if (hudEls.combo) hudEls.combo.textContent = `${gameSnapshot.combo ?? 0}x`;
    if (hudEls.accuracy) hudEls.accuracy.textContent = `${gameSnapshot.accuracy ?? 100}%`;
    if (hudEls.banner) {
      hudEls.banner.hidden = Boolean(chart && connected);
    }
  }

  function applyChartMessage(msg) {
    if (!msg?.config) return;
    chart = {
      title: msg.title ?? '',
      bpm: Number(msg.bpm) || 120,
      lookaheadSec: Number(msg.lookaheadSec) || 2.5,
      viewMode: msg.viewMode ?? '2d',
      config: msg.config,
      notes: Array.isArray(msg.notes) ? msg.notes.map((n) => ({ ...n })) : [],
    };
    connected = true;
    lookaheadSec = chart.lookaheadSec;
    if (viewSwitcher && chart.viewMode && chart.viewMode !== activeViewMode) {
      viewSwitcher.switchMode(chart.viewMode, { persist: false });
      activeViewMode = viewSwitcher.activeMode;
    }
    viewSwitcher?.activeRenderer?.setLookaheadSec?.(lookaheadSec);
    updateHud();
  }

  function applyFrameMessage(msg) {
    if (!msg) return;
    connected = true;
    const incomingTime = Number(msg.songTime);
    if (Number.isFinite(incomingTime)) {
      targetSongTime = incomingTime;
      const diff = incomingTime - displaySongTime;
      if (!hasFrame || Math.abs(diff) >= DRIFT_SNAP_SEC) {
        displaySongTime = incomingTime;
      } else {
        displaySongTime += diff * DRIFT_SLEW_ALPHA;
      }
      hasFrame = true;
    }

    if (Number.isFinite(msg.tempoScale)) {
      tempoScale = msg.tempoScale;
    }
    if (Number.isFinite(msg.lookaheadSec) && msg.lookaheadSec !== lookaheadSec) {
      lookaheadSec = msg.lookaheadSec;
      viewSwitcher?.activeRenderer?.setLookaheadSec?.(lookaheadSec);
    }
    if (viewSwitcher && msg.viewMode && msg.viewMode !== activeViewMode) {
      viewSwitcher.switchMode(msg.viewMode, { persist: false });
      activeViewMode = viewSwitcher.activeMode;
    }

    activeMidiKeys = new Set(Array.isArray(msg.activeMidiKeys) ? msg.activeMidiKeys : []);
    activeMidiByHand = {
      lh: new Set(Array.isArray(msg.activeMidiByHand?.lh) ? msg.activeMidiByHand.lh : []),
      rh: new Set(Array.isArray(msg.activeMidiByHand?.rh) ? msg.activeMidiByHand.rh : []),
    };
    detectedPitch = msg.detectedPitch ?? null;
    hitEffects = Array.isArray(msg.hitEffects) ? msg.hitEffects : [];

    if (chart && Array.isArray(msg.noteStates)) {
      for (const entry of msg.noteStates) {
        const [idx, status, wp] = entry;
        const note = chart.notes[idx];
        if (note) {
          note.status = status;
          note.waitProgress = wp;
        }
      }
    }

    const snap = msg.gameSnapshot ?? {};
    const waitNotes =
      chart && Array.isArray(snap.waitNoteIds) ? snap.waitNoteIds.map((idx) => chart.notes[idx]).filter(Boolean) : [];
    gameSnapshot = {
      ...snap,
      waitNotes,
    };
    updateHud();
  }

  function handleMessage(raw) {
    let msg = raw;
    if (typeof raw === 'string') {
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'chart') {
      applyChartMessage(msg);
    } else if (msg.type === 'frame') {
      applyFrameMessage(msg);
    } else if (msg.type === 'bye') {
      connected = false;
      hasFrame = false;
      gameSnapshot = { ...gameSnapshot, isPlaying: false, isWaiting: false, waitNotes: [] };
      updateHud();
    }
  }

  function stepFrame(dtSec = 0) {
    const dt = Math.max(0, Math.min(0.1, Number(dtSec) || 0));
    if (gameSnapshot?.isPlaying && !gameSnapshot?.isWaiting) {
      displaySongTime += dt * (gameSnapshot.tempoScale ?? tempoScale);
    }
    if (chart && viewSwitcher?.activeRenderer) {
      viewSwitcher.activeRenderer.render({
        config: chart.config,
        notes: chart.notes,
        songTime: displaySongTime,
        bpm: chart.bpm,
        activeMidiKeys,
        activeMidiByHand,
        detectedPitch,
        gameSnapshot,
        hitEffects,
      });
    }
  }

  function registerPresentationConnection(conn) {
    if (!conn || presentationConns.has(conn)) return;
    presentationConns.add(conn);
    conn.addEventListener?.('message', (ev) => handleMessage(ev.data));
    conn.addEventListener?.('close', () => presentationConns.delete(conn));
    conn.addEventListener?.('terminate', () => presentationConns.delete(conn));
    try {
      conn.send?.(JSON.stringify({ type: 'hello' }));
    } catch {
      // Ignore if connection is not ready yet
    }
  }

  async function connect() {
    if (viewSwitcher && canvasShell) {
      viewSwitcher.syncMount(canvasShell);
      activeViewMode = viewSwitcher.activeMode;
    }
    updateHud();

    if (typeof BroadcastChannelRef === 'function') {
      broadcastChannel = new BroadcastChannelRef(CAST_CHANNEL_NAME);
      broadcastChannel.onmessage = (event) => handleMessage(event.data);
      broadcastChannel.postMessage({ type: 'hello' });
    }

    const receiver = navigatorRef?.presentation?.receiver;
    if (receiver?.connectionList) {
      try {
        const list = await receiver.connectionList;
        for (const conn of list.connections ?? []) {
          registerPresentationConnection(conn);
        }
        list.addEventListener?.('connectionavailable', (ev) => {
          registerPresentationConnection(ev.connection);
        });
      } catch {
        // PresentationReceiver may be unavailable outside presentation context
      }
    }
  }

  function startRenderLoop() {
    if (typeof requestAnimationFrameRef !== 'function' || rafId !== null) return;
    lastFrameAt = typeof performance !== 'undefined' ? performance.now() : 0;
    const tick = (now) => {
      const dt = lastFrameAt ? (now - lastFrameAt) / 1000 : 0.016;
      lastFrameAt = now;
      stepFrame(dt);
      rafId = requestAnimationFrameRef(tick);
    };
    rafId = requestAnimationFrameRef(tick);
  }

  function dispose() {
    if (rafId !== null && typeof cancelAnimationFrameRef === 'function') {
      cancelAnimationFrameRef(rafId);
      rafId = null;
    }
    if (broadcastChannel) {
      try {
        broadcastChannel.postMessage({ type: 'bye' });
        broadcastChannel.close?.();
      } catch {
        // ignore
      }
      broadcastChannel = null;
    }
    presentationConns.clear();
  }

  return {
    connect,
    startRenderLoop,
    stepFrame,
    handleMessage,
    dispose,
    getState: () => ({
      connected,
      hasChart: Boolean(chart),
      displaySongTime,
      targetSongTime,
      viewMode: activeViewMode,
      lookaheadSec,
      gameSnapshot,
      notes: chart?.notes ?? [],
    }),
  };
}
