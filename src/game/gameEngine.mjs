export const DEFAULT_TIMING = {
  perfectWindowSec: 0.075,
  goodWindowSec: 0.16,
  waitHoldMs: 75,
  stringsPerfectCents: 35,
  saxPerfectCents: 50,
  concertinaPerfectCents: 25,
  concertinaMaxCents: 40,
  concertinaPolyMinCents: -58,
  concertinaPolyMaxCents: 46,
  maxPitchCents: 50,
  chordClusterSec: 0.035,
};

export class GameEngine {
  constructor(options = {}) {
    this.timing = { ...DEFAULT_TIMING, ...(options.timing ?? {}) };
    this.instrumentId = options.instrumentId ?? 'strings';
    this.mode = options.mode ?? 'realtime'; // 'realtime' | 'wait'
    this.tempoScale = options.tempoScale ?? 1.0;
    this.latencyOffsetMs = options.latencyOffsetMs ?? 0;

    this.notes = [];
    this.durationSec = 0;
    this.songTime = -1.2; // 1.2s lead-in count before t=0
    this.isPlaying = false;
    this.isFinished = false;
    this.isWaiting = false;
    this.waitTargetIndices = [];
    this.waitSatisfiedIndices = new Set();
    this.waitHoldMs = 0;
    this.waitNoteHoldMs = new Map();

    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.counts = { perfect: 0, good: 0, miss: 0 };
    this.lastJudgment = null; // { type: 'perfect'|'good'|'miss'|'wait', label, time }
    this.hitEffects = []; // { laneIndices, color, createdAt, text }
    this.midiFreshPresses = new Set(); // newly triggered MIDI notes in current frame
    this.midiFreshPressesByHand = { lh: new Set(), rh: new Set(), auto: new Set() };
    this.loopStartSec = null;
    this.loopEndSec = null;
    this.loopCount = 0;
    this.didLoopWrap = false;
    this.qualifiesForHighScore = true;
    this.justFinished = false;
    this.reedOffsetsCents = null;
    this.stringOffsetsCents = null;
    this.pianoOctaveFlexible = Boolean(options.pianoOctaveFlexible);
    this.pianoPhysicalRange = options.pianoPhysicalRange ?? null;
  }

  setPianoOptions({ octaveFlexible = false, physicalRange = null } = {}) {
    this.pianoOctaveFlexible = Boolean(octaveFlexible);
    this.pianoPhysicalRange =
      physicalRange && Number.isFinite(physicalRange.minKey) && Number.isFinite(physicalRange.maxKey)
        ? { minKey: Math.round(physicalRange.minKey), maxKey: Math.round(physicalRange.maxKey) }
        : null;
  }

  setCalibrationProfile(profile) {
    this.reedOffsetsCents =
      profile?.reedOffsetsCents && typeof profile.reedOffsetsCents === 'object'
        ? { ...profile.reedOffsetsCents }
        : null;
    this.stringOffsetsCents =
      profile?.stringOffsetsCents && typeof profile.stringOffsetsCents === 'object'
        ? { ...profile.stringOffsetsCents }
        : null;
  }

  loadChart(mappedNotes, durationSec = 0) {
    this.notes = mappedNotes.map((n, idx) => ({
      ...n,
      id: idx,
      status: 'pending', // 'pending' | 'perfect' | 'good' | 'miss'
      hitErrorMs: null,
      waitProgress: 0,
    }));
    this.durationSec = Math.max(
      durationSec,
      this.notes.length > 0 ? this.notes[this.notes.length - 1].endTime + 1.0 : 0,
    );
    this.resetPlayback();
  }

  resetPlayback(leadInSec = 1.2) {
    this.songTime = -Math.abs(leadInSec);
    this.isPlaying = false;
    this.isFinished = false;
    this.isWaiting = false;
    this.waitTargetIndices = [];
    this.waitSatisfiedIndices.clear();
    this.waitHoldMs = 0;
    this.waitNoteHoldMs.clear();
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.counts = { perfect: 0, good: 0, miss: 0 };
    this.lastJudgment = null;
    this.hitEffects = [];
    this.midiFreshPresses.clear();
    this.midiFreshPressesByHand.lh.clear();
    this.midiFreshPressesByHand.rh.clear();
    this.midiFreshPressesByHand.auto.clear();
    this.loopCount = 0;
    this.didLoopWrap = false;
    this.qualifiesForHighScore = this.loopStartSec === null && this.loopEndSec === null;
    this.justFinished = false;

    for (const n of this.notes) {
      n.status = 'pending';
      n.hitErrorMs = null;
      n.waitProgress = 0;
    }
  }

  setMode(mode) {
    this.mode = mode === 'wait' ? 'wait' : 'realtime';
    if (this.mode === 'realtime') {
      this.isWaiting = false;
      this.waitTargetIndices = [];
      this.waitSatisfiedIndices.clear();
      this.waitHoldMs = 0;
    }
  }

  setInstrument(instrumentId) {
    this.instrumentId = instrumentId;
  }

  setTempoScale(scale) {
    this.tempoScale = Math.max(0.25, Math.min(1.5, Number(scale) || 1));
  }

  setLatencyOffsetMs(ms) {
    this.latencyOffsetMs = Math.max(-200, Math.min(400, Number(ms) || 0));
  }

  setLoopRange(startSec, endSec) {
    this.loopStartSec = startSec == null ? null : Math.max(0, Math.min(this.durationSec, Number(startSec)));
    this.loopEndSec = endSec == null ? null : Math.max(0, Math.min(this.durationSec, Number(endSec)));
    if (this.loopStartSec !== null && this.loopEndSec !== null && this.loopEndSec - this.loopStartSec < 0.5) {
      this.loopEndSec = Math.min(this.durationSec, this.loopStartSec + 0.5);
    }
    if (this.loopStartSec !== null || this.loopEndSec !== null) {
      this.qualifiesForHighScore = false;
    }
  }

  clearLoopRange() {
    this.loopStartSec = null;
    this.loopEndSec = null;
    this.loopCount = 0;
  }

  _wrapLoopIfNeeded() {
    if (this.loopStartSec === null || this.loopEndSec === null || this.loopEndSec - this.loopStartSec < 0.5) {
      return false;
    }
    if (this.songTime < this.loopEndSec) {
      return false;
    }
    this.songTime = this.loopStartSec;
    this.isWaiting = false;
    this.waitTargetIndices = [];
    this.waitSatisfiedIndices.clear();
    this.waitHoldMs = 0;
    this.waitNoteHoldMs.clear();
    this.loopCount += 1;

    for (const n of this.notes) {
      if (n.startTime >= this.loopStartSec - 0.05 && n.startTime <= this.loopEndSec + 0.05) {
        n.status = 'pending';
        n.hitErrorMs = null;
        n.waitProgress = 0;
      }
    }
    this.didLoopWrap = true;
    return true;
  }

  seek(timeSec) {
    const clamped = Math.max(-1.2, Math.min(this.durationSec, timeSec));
    this.songTime = clamped;
    this.isFinished = false;
    this.justFinished = false;
    this.isWaiting = false;
    this.waitTargetIndices = [];
    this.waitSatisfiedIndices.clear();
    this.waitHoldMs = 0;
    this.waitNoteHoldMs.clear();
    let skippedPending = false;
    for (const n of this.notes) {
      if (!n.unscored && n.status === 'pending' && n.startTime < clamped - this.timing.goodWindowSec) {
        skippedPending = true;
      }
      n.status = n.startTime < clamped - this.timing.goodWindowSec ? (n.unscored ? 'good' : 'miss') : 'pending';
      n.waitProgress = 0;
    }
    if (skippedPending) {
      this.qualifiesForHighScore = false;
    }
  }

  notifyMidiNoteOn(midi, handRole = 'auto') {
    const rounded = Math.round(midi);
    this.midiFreshPresses.add(rounded);
    const bucket = handRole === 'lh' ? 'lh' : handRole === 'rh' ? 'rh' : 'auto';
    this.midiFreshPressesByHand[bucket].add(rounded);
  }

  skipCurrentWaitNote() {
    if (this.mode !== 'wait' || this.waitTargetIndices.length === 0) return false;
    this.qualifiesForHighScore = false;
    for (const idx of this.waitTargetIndices) {
      const note = this.notes[idx];
      if (note && note.status === 'pending') {
        note.status = 'good';
        this.counts.good += 1;
      }
    }
    this.isWaiting = false;
    this.waitTargetIndices = [];
    this.waitSatisfiedIndices.clear();
    this.waitHoldMs = 0;
    this.waitNoteHoldMs.clear();
    this.lastJudgment = { type: 'good', label: 'SKIPPED', time: this.songTime };
    return true;
  }

  getAccuracyPercent() {
    const total = this.counts.perfect + this.counts.good + this.counts.miss;
    if (total === 0) return 100;
    const weighted = this.counts.perfect + this.counts.good * 0.65;
    return Math.round((weighted / total) * 100);
  }

  _registerHit(note, type, errorSec = 0) {
    note.status = type;
    note.hitErrorMs = Math.round(errorSec * 1000);
    if (type === 'perfect') {
      this.counts.perfect += 1;
      this.combo += 1;
      this.score += 100 + Math.min(200, this.combo * 5);
    } else if (type === 'good') {
      this.counts.good += 1;
      this.combo += 1;
      this.score += 60 + Math.min(120, this.combo * 3);
    }
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;

    this.lastJudgment = {
      type,
      label: type === 'perfect' ? 'PERFECT' : 'GOOD',
      noteName: note.noteName,
      time: this.songTime,
    };
    this.hitEffects.push({
      laneIndices: note.laneIndices,
      openNote: note.openNote,
      stringIndex: note.stringIndex ?? null,
      stringId: note.stringId ?? null,
      rowIndex: note.rowIndex ?? null,
      activeRowIndices: note.activeRowIndices ?? null,
      manualRowIndex: note.manualRowIndex ?? null,
      color: note.color,
      text: type === 'perfect' ? 'PERFECT' : 'GOOD',
      life: 1.0,
    });
  }

  _registerMiss(note) {
    note.status = 'miss';
    this.counts.miss += 1;
    this.combo = 0;
    this.lastJudgment = {
      type: 'miss',
      label: 'MISS',
      noteName: note.noteName,
      time: this.songTime,
    };
  }

  _matchPitchEntry(note, pitch) {
    if (!pitch) return { matched: false, centsOff: Infinity };
    const maxCents = this.instrumentId === 'concertina' ? this.timing.concertinaMaxCents : this.timing.maxPitchCents;
    const hasCustomReed =
      this.instrumentId === 'concertina' &&
      this.reedOffsetsCents &&
      note.reedKey &&
      Object.hasOwn(this.reedOffsetsCents, note.reedKey);
    const customReedOffset = hasCustomReed ? Number(this.reedOffsetsCents[note.reedKey]) || 0 : 0;

    if (Array.isArray(pitch.detectedPitches) && pitch.detectedPitches.length > 0) {
      const polyMinCents = this.instrumentId === 'concertina' ? (this.timing.concertinaPolyMinCents ?? -58) : -maxCents;
      const polyMaxCents = this.instrumentId === 'concertina' ? (this.timing.concertinaPolyMaxCents ?? 46) : maxCents;
      let bestMatch = null;
      for (const entry of pitch.detectedPitches) {
        const entryMidi = entry.nearestMidi ?? entry.midi;
        let centsOff = entry.centsOff;
        let matches = entryMidi === note.targetMidi;
        if (hasCustomReed && Number.isFinite(entry.rawMidiFloat)) {
          const reedCents = Math.round((entry.rawMidiFloat - (note.targetMidi + customReedOffset / 100)) * 100);
          if (reedCents >= polyMinCents && reedCents <= polyMaxCents) {
            matches = true;
            centsOff = reedCents;
          }
        }
        if (!matches) continue;
        if (centsOff >= polyMinCents && centsOff <= polyMaxCents) {
          if (!bestMatch || Math.abs(centsOff) < Math.abs(bestMatch.centsOff)) {
            bestMatch = { centsOff };
          }
        }
      }
      if (bestMatch) {
        return { matched: true, centsOff: bestMatch.centsOff };
      }
      return { matched: false, centsOff: Infinity };
    }
    if (hasCustomReed && Number.isFinite(pitch.rawMidiFloat)) {
      const reedCents = Math.round((pitch.rawMidiFloat - (note.targetMidi + customReedOffset / 100)) * 100);
      if (Math.abs(reedCents) <= maxCents) {
        return { matched: true, centsOff: reedCents };
      }
    }
    if (pitch.nearestMidi !== note.targetMidi) return { matched: false, centsOff: Infinity };
    if (Math.abs(pitch.centsOff) <= maxCents) {
      return { matched: true, centsOff: pitch.centsOff };
    }
    return { matched: false, centsOff: Infinity };
  }

  _matchesPitch(note, pitch) {
    return this._matchPitchEntry(note, pitch).matched;
  }

  _markUnscoredGroupSiblings(note, status = 'good') {
    if (!note?.chordGroupId) return;
    for (const candidate of this.notes) {
      if (candidate !== note && candidate.unscored && candidate.chordGroupId === note.chordGroupId) {
        candidate.status = status;
      }
    }
  }

  /**
   * Advance simulation by `dtSec`.
   * @param {number} dtSec - wall-clock delta in seconds
   * @param {object} inputState - { pitch: YINResult|null, activeMidiKeys: Set<number> }
   */
  update(dtSec, inputState = {}) {
    const dt = Math.max(0, Math.min(0.1, dtSec));
    const pitch = inputState.pitch ?? null;
    const activeMidiKeys = inputState.activeMidiKeys ?? new Set();
    const activeMidiByHand = inputState.activeMidiByHand ?? null;
    this.justFinished = false;

    // Decay visual hit bursts
    for (let i = this.hitEffects.length - 1; i >= 0; i -= 1) {
      this.hitEffects[i].life -= dt * 2.6;
      if (this.hitEffects[i].life <= 0) {
        this.hitEffects.splice(i, 1);
      }
    }

    if (!this.isPlaying || this.isFinished) {
      this.midiFreshPresses.clear();
      this.midiFreshPressesByHand.lh.clear();
      this.midiFreshPressesByHand.rh.clear();
      this.midiFreshPressesByHand.auto.clear();
      this.didLoopWrap = false;
      return this.getSnapshot();
    }

    this.didLoopWrap = false;
    if (this.mode === 'wait') {
      this._updateWaitMode(dt, pitch, activeMidiKeys, activeMidiByHand);
    } else {
      this._updateRealtimeMode(dt, pitch, activeMidiKeys, activeMidiByHand);
    }

    this._wrapLoopIfNeeded();

    if (this.songTime >= this.durationSec && !this.isWaiting) {
      const hasPending = this.notes.some((n) => !n.unscored && n.status === 'pending');
      if (!hasPending) {
        for (const n of this.notes) {
          if (n.unscored && n.status === 'pending') n.status = 'good';
        }
        this.isFinished = true;
        this.isPlaying = false;
        this.justFinished = true;
        if (this.counts.perfect + this.counts.good === 0) {
          this.qualifiesForHighScore = false;
        }
      }
    }

    this.midiFreshPresses.clear();
    this.midiFreshPressesByHand.lh.clear();
    this.midiFreshPressesByHand.rh.clear();
    this.midiFreshPressesByHand.auto.clear();
    return this.getSnapshot();
  }

  _isPianoNoteMatched(note, activeMidiKeys, activeMidiByHand = null) {
    if (activeMidiKeys.has(note.targetMidi) || this.midiFreshPresses.has(note.targetMidi)) {
      return true;
    }
    const minPhys = this.pianoPhysicalRange?.minKey ?? 36;
    const maxPhys = this.pianoPhysicalRange?.maxKey ?? 96;
    const isPhysicallyOutOfRange = note.targetMidi < minPhys || note.targetMidi > maxPhys;
    if (
      Number.isFinite(note.foldedMidi) &&
      note.octaveFoldOffset &&
      (this.pianoOctaveFlexible || isPhysicallyOutOfRange)
    ) {
      if (activeMidiKeys.has(note.foldedMidi) || this.midiFreshPresses.has(note.foldedMidi)) {
        return true;
      }
    }
    if (this.pianoOctaveFlexible) {
      const targetPc = ((note.targetMidi % 12) + 12) % 12;
      const useHandScope = Boolean(activeMidiByHand) && (note.manualHand === 'lh' || note.manualHand === 'rh');
      const activePools = useHandScope
        ? [activeMidiByHand[note.manualHand], activeMidiByHand.auto].filter(Boolean)
        : [activeMidiKeys];
      const freshPools = useHandScope
        ? [this.midiFreshPressesByHand[note.manualHand], this.midiFreshPressesByHand.auto]
        : [this.midiFreshPresses];
      for (const pool of activePools) {
        for (const k of pool) {
          if (((k % 12) + 12) % 12 === targetPc) return true;
        }
      }
      for (const pool of freshPools) {
        for (const k of pool) {
          if (((k % 12) + 12) % 12 === targetPc) return true;
        }
      }
    }
    return false;
  }

  _updateRealtimeMode(dt, pitch, activeMidiKeys, activeMidiByHand = null) {
    this.isWaiting = false;
    this.songTime += dt * this.tempoScale;
    const judgedTime = this.songTime - this.latencyOffsetMs / 1000;
    const isPiano = this.instrumentId === 'piano';

    for (let i = 0; i < this.notes.length; i += 1) {
      const note = this.notes[i];
      if (note.status !== 'pending') continue;

      if (note.unscored) {
        if (judgedTime >= note.startTime) {
          note.status = 'good';
        }
        continue;
      }

      const delta = judgedTime - note.startTime;
      if (delta < -this.timing.goodWindowSec) {
        break; // Notes are sorted by startTime
      }

      if (delta > this.timing.goodWindowSec) {
        this._registerMiss(note);
        this._markUnscoredGroupSiblings(note, 'good');
        continue;
      }

      // Within active hit window [-goodWindowSec .. +goodWindowSec]
      const midiPressed = isPiano && this._isPianoNoteMatched(note, activeMidiKeys, activeMidiByHand);
      const pitchMatch = !isPiano ? this._matchPitchEntry(note, pitch) : { matched: false, centsOff: Infinity };

      if (midiPressed) {
        const type = Math.abs(delta) <= this.timing.perfectWindowSec ? 'perfect' : 'good';
        this._registerHit(note, type, delta);
        this._markUnscoredGroupSiblings(note, type);
      } else if (pitchMatch.matched) {
        const perfectCents =
          this.instrumentId === 'strings'
            ? this.timing.stringsPerfectCents
            : this.instrumentId === 'concertina'
              ? this.timing.concertinaPerfectCents
              : this.timing.saxPerfectCents;
        const isTightTime = Math.abs(delta) <= this.timing.perfectWindowSec;
        const isTightPitch = Math.abs(pitchMatch.centsOff) <= perfectCents;
        const type = isTightTime && isTightPitch ? 'perfect' : 'good';
        this._registerHit(note, type, delta);
        this._markUnscoredGroupSiblings(note, type);
      }
    }
  }

  _findNextPendingGroup() {
    let firstIdx = -1;
    for (let i = 0; i < this.notes.length; i += 1) {
      if (!this.notes[i].unscored && this.notes[i].status === 'pending') {
        firstIdx = i;
        break;
      }
    }
    if (firstIdx === -1) return [];

    const firstTime = this.notes[firstIdx].startTime;
    const group = [firstIdx];
    for (let j = firstIdx + 1; j < this.notes.length; j += 1) {
      if (this.notes[j].unscored || this.notes[j].status !== 'pending') continue;
      if (this.notes[j].startTime - firstTime <= this.timing.chordClusterSec) {
        group.push(j);
      } else {
        break;
      }
    }
    return group;
  }

  _updateWaitMode(dt, pitch, activeMidiKeys, activeMidiByHand = null) {
    const group = this._findNextPendingGroup();
    if (group.length === 0) {
      this.isWaiting = false;
      this.songTime += dt * this.tempoScale;
      return;
    }

    const targetTime = this.notes[group[0]].startTime;
    const nextTime = this.songTime + dt * this.tempoScale;

    if (nextTime < targetTime) {
      this.songTime = nextTime;
      for (const n of this.notes) {
        if (n.unscored && n.status === 'pending' && n.startTime <= this.songTime) {
          n.status = 'good';
        }
      }
      this.isWaiting = false;
      this.waitTargetIndices = [];
      this.waitSatisfiedIndices.clear();
      this.waitHoldMs = 0;
      return;
    }

    // Clamp cleanly right at the next unhit note/chord timestamp
    this.songTime = targetTime;
    this.isWaiting = true;

    const groupKey = group.join(',');
    const prevKey = this.waitTargetIndices.join(',');
    if (groupKey !== prevKey) {
      this.waitTargetIndices = group;
      this.waitSatisfiedIndices.clear();
      this.waitHoldMs = 0;
      this.waitNoteHoldMs.clear();
    }

    // Check polyphonic MIDI / virtual keyboard satisfaction (Piano ONLY)
    let anyMidiMatch = false;
    if (this.instrumentId === 'piano') {
      for (const idx of group) {
        const note = this.notes[idx];
        if (this._isPianoNoteMatched(note, activeMidiKeys, activeMidiByHand)) {
          this.waitSatisfiedIndices.add(idx);
          note.waitProgress = 1;
          anyMidiMatch = true;
        }
      }
    }

    if (anyMidiMatch && this.waitSatisfiedIndices.size === group.length) {
      for (const idx of group) {
        this._registerHit(this.notes[idx], 'perfect', 0);
        this._markUnscoredGroupSiblings(this.notes[idx], 'perfect');
      }
      this.isWaiting = false;
      this.waitTargetIndices = [];
      this.waitSatisfiedIndices.clear();
      this.waitHoldMs = 0;
      this.waitNoteHoldMs.clear();
      return;
    }

    // Check Microphone pitch hold (>= waitHoldMs) across single-note or polyphonic Concertina chord groups
    if (this.instrumentId !== 'piano') {
      if (group.length > 1) {
        for (const idx of group) {
          if (this.waitSatisfiedIndices.has(idx)) continue;
          const note = this.notes[idx];
          const prevHold = this.waitNoteHoldMs.get(idx) ?? 0;
          const nextHold = this._matchesPitch(note, pitch) ? prevHold + dt * 1000 : Math.max(0, prevHold - dt * 250);
          this.waitNoteHoldMs.set(idx, nextHold);
          note.waitProgress = Math.min(1, nextHold / this.timing.waitHoldMs);
          if (nextHold >= this.timing.waitHoldMs) {
            this.waitSatisfiedIndices.add(idx);
            note.waitProgress = 1;
          }
        }
        if (this.waitSatisfiedIndices.size === group.length) {
          for (const idx of group) {
            this._registerHit(this.notes[idx], 'perfect', 0);
            this._markUnscoredGroupSiblings(this.notes[idx], 'perfect');
          }
          this.isWaiting = false;
          this.waitTargetIndices = [];
          this.waitSatisfiedIndices.clear();
          this.waitHoldMs = 0;
          this.waitNoteHoldMs.clear();
        }
        return;
      }

      const primaryNote = this.notes[group[0]];
      if (this._matchesPitch(primaryNote, pitch)) {
        this.waitHoldMs += dt * 1000;
        const progress = Math.min(1, this.waitHoldMs / this.timing.waitHoldMs);
        primaryNote.waitProgress = progress;
        if (this.waitHoldMs >= this.timing.waitHoldMs) {
          this._registerHit(primaryNote, 'perfect', 0);
          this._markUnscoredGroupSiblings(primaryNote, 'perfect');
          this.isWaiting = false;
          this.waitTargetIndices = [];
          this.waitSatisfiedIndices.clear();
          this.waitHoldMs = 0;
          this.waitNoteHoldMs.clear();
        }
      } else {
        // Decay hold gently so brief vibrato dips don't completely zero progress
        this.waitHoldMs = Math.max(0, this.waitHoldMs - dt * 250);
        const progress = Math.min(1, this.waitHoldMs / this.timing.waitHoldMs);
        if (!this.waitSatisfiedIndices.has(group[0])) {
          primaryNote.waitProgress = progress;
        }
      }
    }
  }

  getActivePolyphonicTargets() {
    if (!this.isPlaying || this.isFinished || this.instrumentId === 'piano') {
      return null;
    }

    let activeNotes = [];
    if (this.mode === 'wait') {
      const indices = this.waitTargetIndices.length > 0 ? this.waitTargetIndices : this._findNextPendingGroup();
      if (indices.length === 0) return null;
      const firstNote = this.notes[indices[0]];
      if (!firstNote || (this.waitTargetIndices.length === 0 && firstNote.startTime - this.songTime > 0.2)) {
        return null;
      }
      activeNotes = indices.map((idx) => this.notes[idx]).filter(Boolean);
    } else {
      const judgedTime = this.songTime - this.latencyOffsetMs / 1000;
      const windowSec = this.timing.goodWindowSec + 0.06;
      for (let i = 0; i < this.notes.length; i += 1) {
        const note = this.notes[i];
        if (note.unscored || note.status !== 'pending') continue;
        const delta = judgedTime - note.startTime;
        if (delta < -windowSec) break;
        if (Math.abs(delta) <= windowSec) {
          activeNotes.push(note);
        }
      }
    }

    if (activeNotes.length === 0) return null;
    const midis = Array.from(new Set(activeNotes.map((n) => n.targetMidi))).toSorted((a, b) => a - b);
    const direction = activeNotes.find((n) => n.direction)?.direction ?? null;
    return { midis, direction };
  }

  getSnapshot() {
    return {
      instrumentId: this.instrumentId,
      mode: this.mode,
      tempoScale: this.tempoScale,
      songTime: this.songTime,
      durationSec: this.durationSec,
      isPlaying: this.isPlaying,
      isFinished: this.isFinished,
      isWaiting: this.isWaiting,
      waitNotes: this.waitTargetIndices.map((idx) => this.notes[idx]).filter(Boolean),
      score: this.score,
      combo: this.combo,
      maxCombo: this.maxCombo,
      accuracy: this.getAccuracyPercent(),
      counts: { ...this.counts },
      lastJudgment: this.lastJudgment,
      loopStartSec: this.loopStartSec,
      loopEndSec: this.loopEndSec,
      loopCount: this.loopCount,
      didLoopWrap: this.didLoopWrap,
      qualifiesForHighScore: this.qualifiesForHighScore,
      justFinished: this.justFinished,
    };
  }
}
