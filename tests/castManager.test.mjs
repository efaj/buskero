import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPresentationUrls,
  createHighwayCastController,
  createHighwayCastReceiver,
  isCastReceiverUrl,
  sanitizeCastAppId,
} from '../src/ui/castManager.mjs';

function makeEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) ?? []) fn(ev);
    },
  };
}

function makeFakeChannelPairClass() {
  const hubs = new Map();
  return class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      if (!hubs.has(name)) hubs.set(name, new Set());
      hubs.get(name).add(this);
    }
    postMessage(data) {
      if (this.closed) return;
      const cloned = structuredClone(data);
      for (const peer of hubs.get(this.name) ?? []) {
        if (peer !== this && !peer.closed && peer.onmessage) {
          peer.onmessage({ data: cloned });
        }
      }
    }
    close() {
      this.closed = true;
      hubs.get(this.name)?.delete(this);
    }
  };
}

test('isCastReceiverUrl, sanitizeCastAppId, and buildPresentationUrls handle URLs and Cast App IDs cleanly', () => {
  assert.equal(isCastReceiverUrl(''), false);
  assert.equal(isCastReceiverUrl('?receiver=0'), false);
  assert.equal(isCastReceiverUrl('?foo=bar&receiver=1'), true);

  assert.equal(sanitizeCastAppId('  EF1A139F  '), 'EF1A139F');
  assert.equal(sanitizeCastAppId('https://bad.url/'), '');
  assert.equal(sanitizeCastAppId('ab'), '');

  assert.deepEqual(buildPresentationUrls('http://127.0.0.1:3000/?receiver=1', ''), [
    'http://127.0.0.1:3000/?receiver=1',
  ]);
  assert.deepEqual(buildPresentationUrls('http://127.0.0.1:3000/?receiver=1', 'EF1A139F'), [
    'cast:EF1A139F',
    'http://127.0.0.1:3000/?receiver=1',
  ]);
});

test('createHighwayCastController + createHighwayCastReceiver sync charts, incremental noteStates, and 60fps interpolation via BroadcastChannel', async () => {
  const FakeChannel = makeFakeChannelPairClass();
  const windowMock = {
    location: { href: 'http://127.0.0.1:3000/' },
    open: () => ({ closed: false, close() {} }),
  };

  let wakeReleases = 0;
  const navigatorMock = {
    wakeLock: {
      async request(kind) {
        assert.equal(kind, 'screen');
        return {
          ...makeEventTarget(),
          async release() {
            wakeReleases += 1;
          },
        };
      },
    },
  };
  const docMock = {
    ...makeEventTarget(),
    body: { dataset: {} },
    visibilityState: 'visible',
    fullscreenElement: null,
  };

  const controller = createHighwayCastController({
    BroadcastChannelRef: FakeChannel,
    PresentationRequestRef: null,
    navigatorRef: navigatorMock,
    documentRef: docMock,
    windowRef: windowMock,
  });

  const renders = [];
  const switchedModes = [];
  let lookahead = 2.5;
  const viewSwitcher = {
    activeMode: '2d',
    switchMode(mode) {
      switchedModes.push(mode);
      this.activeMode = mode;
      return mode;
    },
    activeRenderer: {
      setLookaheadSec(sec) {
        lookahead = sec;
      },
      render(frameState) {
        renders.push({
          songTime: frameState.songTime,
          statuses: frameState.notes.map((n) => n.status),
          waitProgress0: frameState.notes[0]?.waitProgress ?? 0,
        });
      },
    },
  };
  const bannerEl = { hidden: false };
  const receiver = createHighwayCastReceiver({
    viewSwitcher,
    BroadcastChannelRef: FakeChannel,
    hudEls: {
      title: { textContent: '' },
      score: { textContent: '' },
      combo: { textContent: '' },
      accuracy: { textContent: '' },
      banner: bannerEl,
    },
  });

  const notes = [
    { targetMidi: 64, startTime: 0.5, endTime: 1.0, duration: 0.5, noteName: 'E4', status: 'pending', waitProgress: 0 },
    { targetMidi: 65, startTime: 1.0, endTime: 1.5, duration: 0.5, noteName: 'F4', status: 'pending', waitProgress: 0 },
  ];
  controller.publishChart({
    title: 'Kass Theme',
    bpm: 112,
    lookaheadSec: 3.0,
    viewMode: '3d',
    config: { id: 'concertina', lanes: [] },
    notes,
  });

  await controller.openReceiverWindow();
  assert.equal(controller.getState().mode, 'window');
  assert.equal(controller.getState().wakeLockActive, true);

  await receiver.connect();
  assert.deepEqual(switchedModes, ['3d']);
  assert.equal(lookahead, 3.0);
  assert.equal(bannerEl.hidden, true);

  // Send initial playing frame + mutate note[0] waitProgress, verifying throttle & diff
  notes[0].waitProgress = 0.5;
  assert.equal(
    controller.publishFrame({
      now: 1000,
      songTime: 0.5,
      tempoScale: 1,
      viewMode: '3d',
      lookaheadSec: 3.0,
      gameSnapshot: { isPlaying: true, isWaiting: false, tempoScale: 1, score: 0, combo: 0, accuracy: 100 },
      notes,
    }),
    true,
  );
  // Throttled inside 30ms window unless forced
  assert.equal(
    controller.publishFrame({
      now: 1010,
      songTime: 0.51,
      notes,
    }),
    false,
  );

  // Interpolate locally at 60fps on receiver
  receiver.stepFrame(0.05);
  assert.ok(Math.abs(renders.at(-1).songTime - 0.55) < 1e-6);
  assert.equal(renders.at(-1).waitProgress0, 0.5);

  // Small drift (<0.12s) slews smoothly instead of snapping, and Wait mode pauses songTime advance
  notes[0].status = 'perfect';
  notes[0].waitProgress = 1;
  controller.publishFrame({
    now: 1050,
    songTime: 0.59,
    tempoScale: 1,
    viewMode: '3d',
    lookaheadSec: 3.0,
    gameSnapshot: { isPlaying: true, isWaiting: true, tempoScale: 1, score: 100, combo: 1, accuracy: 100 },
    notes,
  });
  const stateBeforeStep = receiver.getState();
  assert.ok(stateBeforeStep.displaySongTime > 0.55 && stateBeforeStep.displaySongTime < 0.59);
  receiver.stepFrame(0.05); // isWaiting=true -> displaySongTime holds steady
  assert.equal(renders.at(-1).songTime, stateBeforeStep.displaySongTime);
  assert.deepEqual(renders.at(-1).statuses, ['perfect', 'pending']);

  await controller.stopCast();
  assert.equal(controller.getState().mode, 'idle');
  assert.equal(wakeReleases, 1);
  assert.equal(receiver.getState().connected, false);
  assert.equal(bannerEl.hidden, false);

  receiver.dispose();
  await controller.dispose();
});

test('createHighwayCastController supports W3C PresentationRequest and Fullscreen TV Wake Lock lifecycle', async () => {
  const createdUrls = [];
  const fakeConn = {
    ...makeEventTarget(),
    state: 'connected',
    sent: [],
    closed: false,
    send(msg) {
      this.sent.push(JSON.parse(msg));
    },
    close() {
      this.closed = true;
    },
  };
  class FakePresentationRequest {
    constructor(urls) {
      this.urls = urls;
      this.listeners = new Map();
      createdUrls.push(urls);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    async start() {
      return fakeConn;
    }
  }

  let orientationLocked = null;
  let orientationUnlocked = false;
  const docMock = {
    ...makeEventTarget(),
    body: { dataset: {} },
    visibilityState: 'visible',
    fullscreenElement: null,
    async exitFullscreen() {
      this.fullscreenElement = null;
    },
  };
  const stageMock = {
    async requestFullscreen() {
      docMock.fullscreenElement = stageMock;
      docMock.dispatchEvent({ type: 'fullscreenchange' });
    },
  };
  const navigatorMock = {
    presentation: { defaultRequest: null },
    wakeLock: {
      async request() {
        return { ...makeEventTarget(), async release() {} };
      },
    },
  };

  const controller = createHighwayCastController({
    BroadcastChannelRef: null,
    PresentationRequestRef: FakePresentationRequest,
    navigatorRef: navigatorMock,
    documentRef: docMock,
    windowRef: { location: { href: 'http://localhost:3000/' } },
    screenRef: {
      orientation: {
        async lock(mode) {
          orientationLocked = mode;
        },
        unlock() {
          orientationUnlocked = true;
        },
      },
    },
  });

  controller.syncDefaultRequest('AB12CD34');
  assert.ok(navigatorMock.presentation.defaultRequest instanceof FakePresentationRequest);
  assert.deepEqual(createdUrls[0], ['cast:AB12CD34', 'http://localhost:3000/?receiver=1']);

  await controller.toggleTvFullscreen(stageMock);
  assert.equal(controller.getState().mode, 'tv_fullscreen');
  assert.equal(docMock.body.dataset.tvCast, 'true');
  assert.equal(orientationLocked, 'landscape');

  // Exiting OS fullscreen cleanly exits tv_fullscreen mode
  docMock.fullscreenElement = null;
  docMock.dispatchEvent({ type: 'fullscreenchange' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(controller.getState().mode, 'idle');
  assert.equal(docMock.body.dataset.tvCast, undefined);
  assert.equal(orientationUnlocked, true);

  await controller.startPresentationCast({ castAppId: 'AB12CD34' });
  assert.equal(controller.getState().mode, 'presentation');
  controller.publishChart({ config: { id: 'strings', lanes: [] }, notes: [] });
  assert.equal(fakeConn.sent.at(-1).type, 'chart');

  await controller.stopCast();
  assert.equal(fakeConn.sent.at(-1).type, 'bye');
  assert.equal(fakeConn.closed, true);

  await controller.dispose();
});

test('Cast controller + receiver preserve Condensed Dual-Manual Piano metadata and activeMidiByHand', async () => {
  const FakeChannel = makeFakeChannelPairClass();
  const windowMock = {
    location: { href: 'http://127.0.0.1:3000/' },
    open: () => ({ closed: false, close() {} }),
  };
  const docMock = {
    ...makeEventTarget(),
    body: { dataset: {} },
    visibilityState: 'visible',
    fullscreenElement: null,
  };
  const controller = createHighwayCastController({
    BroadcastChannelRef: FakeChannel,
    PresentationRequestRef: null,
    navigatorRef: {},
    documentRef: docMock,
    windowRef: windowMock,
  });

  let latestFrame = null;
  const viewSwitcher = {
    activeMode: '2d',
    switchMode(mode) {
      this.activeMode = mode;
      return mode;
    },
    activeRenderer: {
      setLookaheadSec() {},
      render(frameState) {
        latestFrame = frameState;
      },
    },
  };
  const receiver = createHighwayCastReceiver({
    viewSwitcher,
    BroadcastChannelRef: FakeChannel,
    hudEls: {
      title: { textContent: '' },
      score: { textContent: '' },
      combo: { textContent: '' },
      accuracy: { textContent: '' },
      banner: { hidden: false },
    },
  });

  const notes = [
    {
      targetMidi: 24,
      startTime: 0.5,
      endTime: 1.0,
      duration: 0.5,
      noteName: 'C1',
      status: 'pending',
      waitProgress: 0,
      manualHand: 'lh',
      manualRowIndex: 0,
      shape: 'diamond',
      badgeText: 'L·C1',
      octaveFoldOffset: 12,
      subLaneSlot: 'lh_half',
    },
    {
      targetMidi: 60,
      startTime: 0.5,
      endTime: 1.0,
      duration: 0.5,
      noteName: 'C4',
      status: 'pending',
      waitProgress: 0,
      manualHand: 'rh',
      manualRowIndex: 1,
      shape: 'circle',
      badgeText: 'R·C4',
      octaveFoldOffset: 0,
      subLaneSlot: 'rh_half',
    },
  ];
  controller.publishChart({
    title: 'Dual Manual Etude',
    bpm: 100,
    lookaheadSec: 2.5,
    viewMode: '3d',
    config: {
      id: 'piano',
      layoutMode: 'condensed',
      highwayOctaves: 3,
      lhMinKey: 36,
      lhMaxKey: 72,
      rhMinKey: 60,
      rhMaxKey: 96,
      lanes: [],
    },
    notes,
  });

  await controller.openReceiverWindow();
  await receiver.connect();
  controller.publishFrame({
    force: true,
    now: 2000,
    songTime: 0.4,
    tempoScale: 1,
    viewMode: '3d',
    lookaheadSec: 2.5,
    activeMidiKeys: new Set([36, 60]),
    activeMidiByHand: { lh: new Set([36]), rh: new Set([60]) },
    gameSnapshot: { isPlaying: true, isWaiting: false, tempoScale: 1, score: 0, combo: 0, accuracy: 100 },
    notes,
  });

  receiver.stepFrame(0);
  assert.ok(latestFrame);
  assert.equal(latestFrame.config.layoutMode, 'condensed');
  assert.equal(latestFrame.notes[0].manualHand, 'lh');
  assert.equal(latestFrame.notes[0].manualRowIndex, 0);
  assert.equal(latestFrame.notes[0].shape, 'diamond');
  assert.equal(latestFrame.notes[0].badgeText, 'L·C1');
  assert.equal(latestFrame.notes[0].octaveFoldOffset, 12);
  assert.equal(latestFrame.notes[0].subLaneSlot, 'lh_half');
  assert.equal(latestFrame.notes[1].manualHand, 'rh');
  assert.equal(latestFrame.notes[1].manualRowIndex, 1);
  assert.equal(latestFrame.notes[1].subLaneSlot, 'rh_half');
  assert.deepEqual([...latestFrame.activeMidiByHand.lh], [36]);
  assert.deepEqual([...latestFrame.activeMidiByHand.rh], [60]);

  await controller.stopCast();
  receiver.dispose();
  await controller.dispose();
});
