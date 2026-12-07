import { midiToNoteName } from '../midi/midiParser.mjs';

// Computer keyboard layout (1.5 octaves starting at C4 = 60, shiftable by octave)
const KEY_TO_SEMITONE = {
  KeyA: 0, // C
  KeyW: 1, // C#
  KeyS: 2, // D
  KeyE: 3, // D#
  KeyD: 4, // E
  KeyF: 5, // F
  KeyT: 6, // F#
  KeyG: 7, // G
  KeyY: 8, // G#
  KeyH: 9, // A
  KeyU: 10, // A#
  KeyJ: 11, // B
  KeyK: 12, // C5
  KeyO: 13, // C#5
  KeyL: 14, // D5
  KeyP: 15, // D#5
  Semicolon: 16, // E5
};

const VALID_HAND_ROLES = new Set(['auto', 'lh', 'rh', 'ignore']);
const AUXILIARY_PORT_RE = /\b(mackie|hui|editor|midi through|midi din|daw|control surface)\b/i;

export function isAuxiliaryMidiPort(name = '') {
  return AUXILIARY_PORT_RE.test(String(name || ''));
}

export function normalizeMidiDeviceKey(input) {
  const raw = input?.name || input?.deviceKey || input?.id || 'midi-device';
  return String(raw).trim() || 'midi-device';
}

function sanitizeDeviceConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const shiftNum = Number(src.octaveShift);
  const octaveShift = Number.isFinite(shiftNum) ? Math.max(-2, Math.min(2, Math.round(shiftNum))) : 0;
  const handRole = VALID_HAND_ROLES.has(src.handRole) ? src.handRole : 'auto';
  return { octaveShift, handRole };
}

export class MidiInputController {
  constructor() {
    this.midiAccess = null;
    this.supported = typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
    this.devices = [];
    this.activeKeys = new Set();
    this.activeByHand = { lh: new Set(), rh: new Set(), auto: new Set() };
    this.activeBySource = new Map();
    this.deviceConfigs = new Map();
    this.deviceStats = new Map();
    this.lastActivity = null;
    this.keyboardOctaveBase = 60; // C4
    this.listeners = new Set();
    this.deviceListeners = new Set();
    this.lastError = null;
    this._boundKeyDown = this._onKeyDown.bind(this);
    this._boundKeyUp = this._onKeyUp.bind(this);
    this._keyboardBound = false;
  }

  onNoteEvent(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  onDevicesChange(cb) {
    this.deviceListeners.add(cb);
    return () => this.deviceListeners.delete(cb);
  }

  _recomputeActiveSets() {
    this.activeKeys.clear();
    this.activeByHand.lh.clear();
    this.activeByHand.rh.clear();
    this.activeByHand.auto.clear();
    for (const sourceMap of this.activeBySource.values()) {
      for (const entry of sourceMap.values()) {
        this.activeKeys.add(entry.midi);
        if (entry.handRole === 'lh') {
          this.activeByHand.lh.add(entry.midi);
        } else if (entry.handRole === 'rh') {
          this.activeByHand.rh.add(entry.midi);
        } else {
          this.activeByHand.auto.add(entry.midi);
        }
      }
    }
  }

  _hasPrimaryConnectedInput() {
    if (this.midiAccess?.inputs) {
      for (const input of this.midiAccess.inputs.values()) {
        if (!isAuxiliaryMidiPort(input?.name)) return true;
      }
      return false;
    }
    return this.devices.some((d) => !d.isAuxiliary);
  }

  _getDeviceConfig(deviceKey, isAux = isAuxiliaryMidiPort(deviceKey)) {
    if (this.deviceConfigs.has(deviceKey)) {
      return this.deviceConfigs.get(deviceKey);
    }
    if (isAux && this._hasPrimaryConnectedInput()) {
      return { octaveShift: 0, handRole: 'ignore' };
    }
    return { octaveShift: 0, handRole: 'auto' };
  }

  setDeviceConfigs(configMap = {}) {
    this.deviceConfigs.clear();
    if (configMap && typeof configMap === 'object') {
      for (const [key, val] of Object.entries(configMap)) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey) continue;
        const clean = sanitizeDeviceConfig(val);
        if (clean.octaveShift !== 0 || clean.handRole !== 'auto' || isAuxiliaryMidiPort(cleanKey)) {
          this.deviceConfigs.set(cleanKey, clean);
        }
      }
    }
    this._rebuildDeviceListFromInputs();
    this._emitDevices();
  }

  setDeviceConfig(deviceKey, patch = {}) {
    const cleanKey = String(deviceKey || '').trim();
    if (!cleanKey) return;
    const prev = this._getDeviceConfig(cleanKey);
    const next = sanitizeDeviceConfig({ ...prev, ...patch });
    if (next.octaveShift === 0 && next.handRole === 'auto' && !isAuxiliaryMidiPort(cleanKey)) {
      this.deviceConfigs.delete(cleanKey);
    } else {
      this.deviceConfigs.set(cleanKey, next);
    }
    this._rebuildDeviceListFromInputs();
    this._emitDevices();
  }

  _emitNote(type, midi, velocity = 100, source = 'midi', extra = {}) {
    const payload = {
      type,
      midi,
      rawMidi: extra.rawMidi ?? midi,
      velocity,
      source,
      channel: extra.channel ?? null,
      deviceId: extra.deviceId ?? null,
      deviceKey: extra.deviceKey ?? null,
      deviceName: extra.deviceName ?? null,
      handRole: extra.handRole ?? 'auto',
      activeKeys: new Set(this.activeKeys),
      activeByHand: {
        lh: new Set(this.activeByHand.lh),
        rh: new Set(this.activeByHand.rh),
        auto: new Set(this.activeByHand.auto),
      },
    };
    for (const cb of this.listeners) {
      cb(payload);
    }
  }

  _emitDevices() {
    const snapshot = this.getStatus();
    for (const cb of this.deviceListeners) {
      cb(snapshot);
    }
  }

  _buildDeviceEntry(input) {
    const id = input?.id || normalizeMidiDeviceKey(input);
    const deviceKey = normalizeMidiDeviceKey(input);
    const name = input?.name || 'MIDI Keyboard';
    const isAuxiliary = isAuxiliaryMidiPort(name);
    const cfg = this._getDeviceConfig(deviceKey, isAuxiliary);
    const stats = this.deviceStats.get(id);
    return {
      id,
      deviceKey,
      name,
      manufacturer: input?.manufacturer || '',
      isAuxiliary,
      octaveShift: cfg.octaveShift,
      handRole: cfg.handRole,
      rxNoteCount: stats?.rxNoteCount ?? 0,
      seenChannels: stats ? Array.from(stats.seenChannels).toSorted((a, b) => a - b) : [],
      lastMidi: stats?.lastMidi ?? null,
      lastRawMidi: stats?.lastRawMidi ?? null,
      lastNoteName: stats?.lastNoteName ?? '',
      lastChannel: stats?.lastChannel ?? null,
    };
  }

  _rebuildDeviceListFromInputs() {
    if (!this.midiAccess?.inputs) {
      this.devices = this.devices.map((d) => this._buildDeviceEntry(d));
      return;
    }
    const devices = [];
    for (const input of this.midiAccess.inputs.values()) {
      devices.push(this._buildDeviceEntry(input));
    }
    this.devices = devices;
  }

  getStatus() {
    return {
      supported: this.supported,
      connected: Boolean(this.midiAccess),
      devices: this.devices.map((d) => ({ ...d, seenChannels: [...(d.seenChannels ?? [])] })),
      activeKeys: new Set(this.activeKeys),
      activeByHand: {
        lh: new Set(this.activeByHand.lh),
        rh: new Set(this.activeByHand.rh),
        auto: new Set(this.activeByHand.auto),
      },
      lastActivity: this.lastActivity ? { ...this.lastActivity } : null,
      lastError: this.lastError,
    };
  }

  async connect() {
    if (!this.supported) {
      this.lastError =
        'Web MIDI is not supported in this browser (use Chrome, Edge, or Firefox, or use Mic / On-Screen Keys).';
      this._emitDevices();
      return this.getStatus();
    }

    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      this._refreshInputs();
      this.midiAccess.onstatechange = () => this._refreshInputs();
      this.lastError = null;
    } catch (err) {
      this.lastError = err?.message || 'Web MIDI access was denied.';
    }

    this._emitDevices();
    return this.getStatus();
  }

  _refreshInputs() {
    if (!this.midiAccess) return;
    const devices = [];
    const activeIds = new Set();
    for (const input of this.midiAccess.inputs.values()) {
      const id = input.id || normalizeMidiDeviceKey(input);
      activeIds.add(id);
      if (!this.deviceStats.has(id)) {
        this.deviceStats.set(id, {
          rxNoteCount: 0,
          seenChannels: new Set(),
          lastMidi: null,
          lastRawMidi: null,
          lastNoteName: '',
          lastChannel: null,
        });
      }
      devices.push(this._buildDeviceEntry(input));
      input.onmidimessage = (event) => this._handleMidiMessage(event, input);
    }

    let releasedStale = false;
    for (const sourceId of [...this.activeBySource.keys()]) {
      const colonIdx = sourceId.lastIndexOf(':ch');
      if (colonIdx > 0) {
        const devId = sourceId.slice(0, colonIdx);
        if (!activeIds.has(devId)) {
          this.activeBySource.delete(sourceId);
          releasedStale = true;
        }
      }
    }
    if (releasedStale) {
      this._recomputeActiveSets();
    }

    this.devices = devices;
    this._emitDevices();
  }

  _triggerSourceNoteOn(sourceId, rawMidi, effectiveMidi, velocity, source, extra = {}) {
    let sourceMap = this.activeBySource.get(sourceId);
    if (!sourceMap) {
      sourceMap = new Map();
      this.activeBySource.set(sourceId, sourceMap);
    }
    const roundedRaw = Math.round(rawMidi);
    const roundedMidi = Math.round(effectiveMidi);
    sourceMap.set(roundedRaw, {
      midi: roundedMidi,
      handRole: extra.handRole ?? 'auto',
      channel: extra.channel ?? null,
      deviceKey: extra.deviceKey ?? null,
    });
    this._recomputeActiveSets();
    this._emitNote('noteOn', roundedMidi, velocity, source, { ...extra, rawMidi: roundedRaw });
  }

  _triggerSourceNoteOff(sourceId, rawMidi, source, extra = {}) {
    const sourceMap = this.activeBySource.get(sourceId);
    const roundedRaw = Math.round(rawMidi);
    const entry = sourceMap?.get(roundedRaw) ?? null;
    if (sourceMap) {
      sourceMap.delete(roundedRaw);
      if (sourceMap.size === 0) {
        this.activeBySource.delete(sourceId);
      }
    }
    this._recomputeActiveSets();
    const effectiveMidi = entry?.midi ?? Math.round(extra.fallbackMidi ?? roundedRaw);
    this._emitNote('noteOff', effectiveMidi, 0, source, {
      ...extra,
      handRole: entry?.handRole ?? extra.handRole ?? 'auto',
      rawMidi: roundedRaw,
    });
  }

  _releaseSourceChannel(sourceId, source, extra = {}) {
    const sourceMap = this.activeBySource.get(sourceId);
    if (!sourceMap || sourceMap.size === 0) return;
    const entries = Array.from(sourceMap.entries());
    this.activeBySource.delete(sourceId);
    this._recomputeActiveSets();
    for (const [rawMidi, entry] of entries) {
      this._emitNote('noteOff', entry.midi, 0, source, {
        ...extra,
        handRole: entry.handRole,
        rawMidi,
      });
    }
  }

  _dispatchChannelMessage(statusByte, data1, data2, input = null) {
    const cmd = statusByte & 0xf0;
    const channel = (statusByte & 0x0f) + 1;
    const deviceId = input?.id || 'midi-default';
    const deviceKey = input ? normalizeMidiDeviceKey(input) : 'midi-default';
    const deviceName = input?.name || 'MIDI Keyboard';
    const cfg = this._getDeviceConfig(deviceKey, isAuxiliaryMidiPort(deviceName));
    if (cfg.handRole === 'ignore') return;

    const sourceId = `${deviceId}:ch${channel}`;
    const extraBase = {
      channel,
      deviceId,
      deviceKey,
      deviceName,
      handRole: cfg.handRole,
    };

    if (cmd === 0x90 && data2 > 0) {
      const effectiveMidi = Math.max(0, Math.min(127, data1 + cfg.octaveShift * 12));
      let stats = this.deviceStats.get(deviceId);
      if (!stats) {
        stats = {
          rxNoteCount: 0,
          seenChannels: new Set(),
          lastMidi: null,
          lastRawMidi: null,
          lastNoteName: '',
          lastChannel: null,
        };
        this.deviceStats.set(deviceId, stats);
      }
      const prevCount = stats.rxNoteCount;
      const prevChSize = stats.seenChannels.size;
      stats.rxNoteCount += 1;
      stats.seenChannels.add(channel);
      stats.lastMidi = effectiveMidi;
      stats.lastRawMidi = data1;
      stats.lastNoteName = midiToNoteName(effectiveMidi);
      stats.lastChannel = channel;
      this.lastActivity = {
        deviceId,
        deviceKey,
        deviceName,
        channel,
        rawMidi: data1,
        midi: effectiveMidi,
        noteName: stats.lastNoteName,
        velocity: data2,
        handRole: cfg.handRole,
      };
      this._triggerSourceNoteOn(sourceId, data1, effectiveMidi, data2, 'midi', extraBase);
      if (prevCount === 0 || stats.seenChannels.size !== prevChSize) {
        this._rebuildDeviceListFromInputs();
        this._emitDevices();
      }
      return;
    }

    if (cmd === 0x80 || (cmd === 0x90 && data2 === 0)) {
      const fallbackMidi = Math.max(0, Math.min(127, data1 + cfg.octaveShift * 12));
      this._triggerSourceNoteOff(sourceId, data1, 'midi', { ...extraBase, fallbackMidi });
      return;
    }

    if (cmd === 0xb0 && (data1 === 120 || data1 === 123)) {
      this._releaseSourceChannel(sourceId, 'midi', extraBase);
    }
  }

  _handleMidiMessage(event, input = null) {
    const data = event?.data;
    if (!data || data.length === 0) return;

    let runningStatus = 0;
    let i = 0;
    while (i < data.length) {
      const byte = data[i];
      // System Real-Time messages (0xF8..0xFF, e.g. Roland 0xFE Active Sensing) can appear anywhere
      if (byte >= 0xf8) {
        i += 1;
        continue;
      }
      // System Common messages (0xF0..0xF7) clear running status
      if (byte >= 0xf0) {
        runningStatus = 0;
        if (byte === 0xf0) {
          i += 1;
          while (i < data.length && data[i] !== 0xf7) i += 1;
          i += 1;
        } else if (byte === 0xf1 || byte === 0xf3) {
          i += 2;
        } else if (byte === 0xf2) {
          i += 3;
        } else {
          i += 1;
        }
        continue;
      }

      if (byte >= 0x80) {
        runningStatus = byte;
        i += 1;
      } else if (!runningStatus) {
        i += 1;
        continue;
      }

      const cmd = runningStatus & 0xf0;
      const expectedDataBytes = cmd === 0xc0 || cmd === 0xd0 ? 1 : 2;
      if (i >= data.length) break;
      // Collect data bytes while skipping any interleaved real-time bytes
      const dBytes = [];
      while (i < data.length && dBytes.length < expectedDataBytes) {
        const b = data[i];
        if (b >= 0xf8) {
          i += 1;
          continue;
        }
        if (b >= 0x80) break;
        dBytes.push(b);
        i += 1;
      }
      if (dBytes.length === expectedDataBytes) {
        this._dispatchChannelMessage(runningStatus, dBytes[0], dBytes[1] ?? 0, input);
      }
    }
  }

  pressVirtualKey(midi, velocity = 100, source = 'virtual', handRole = 'auto') {
    const rounded = Math.round(midi);
    const sourceId = `virtual:${source}`;
    const existing = this.activeBySource.get(sourceId)?.get(rounded);
    if (!existing) {
      this._triggerSourceNoteOn(sourceId, rounded, rounded, velocity, source, { handRole });
    }
  }

  releaseVirtualKey(midi, source = 'virtual') {
    const rounded = Math.round(midi);
    const sourceId = `virtual:${source}`;
    if (this.activeBySource.get(sourceId)?.has(rounded)) {
      this._triggerSourceNoteOff(sourceId, rounded, source);
    }
  }

  clearActiveKeys() {
    const snapshot = [];
    for (const [sourceId, sourceMap] of this.activeBySource.entries()) {
      for (const [rawMidi, entry] of sourceMap.entries()) {
        snapshot.push({ sourceId, rawMidi, entry });
      }
    }
    this.activeBySource.clear();
    this._recomputeActiveSets();
    for (const item of snapshot) {
      this._emitNote('noteOff', item.entry.midi, 0, 'reset', {
        rawMidi: item.rawMidi,
        handRole: item.entry.handRole,
        channel: item.entry.channel,
        deviceKey: item.entry.deviceKey,
      });
    }
  }

  enableKeyboardFallback() {
    if (this._keyboardBound || typeof window === 'undefined') return;
    window.addEventListener('keydown', this._boundKeyDown);
    window.addEventListener('keyup', this._boundKeyUp);
    this._keyboardBound = true;
  }

  disableKeyboardFallback() {
    if (!this._keyboardBound || typeof window === 'undefined') return;
    window.removeEventListener('keydown', this._boundKeyDown);
    window.removeEventListener('keyup', this._boundKeyUp);
    this._keyboardBound = false;
  }

  _onKeyDown(event) {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (event.code === 'KeyZ') {
      this.keyboardOctaveBase = Math.max(24, this.keyboardOctaveBase - 12);
      return;
    }
    if (event.code === 'KeyX') {
      this.keyboardOctaveBase = Math.min(84, this.keyboardOctaveBase + 12);
      return;
    }
    const semitone = KEY_TO_SEMITONE[event.code];
    if (semitone !== undefined) {
      this.pressVirtualKey(this.keyboardOctaveBase + semitone, 96, 'keyboard');
    }
  }

  _onKeyUp(event) {
    const semitone = KEY_TO_SEMITONE[event.code];
    if (semitone !== undefined) {
      this.releaseVirtualKey(this.keyboardOctaveBase + semitone, 'keyboard');
    }
  }
}
