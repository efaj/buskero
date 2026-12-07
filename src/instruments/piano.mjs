import { midiToNoteName } from '../midi/midiParser.mjs';

const BLACK_KEY_PCS = new Set([1, 3, 6, 8, 10]);

export function isBlackKey(midi) {
  return BLACK_KEY_PCS.has(((midi % 12) + 12) % 12);
}

export function cMidiForOctave(octave = 4) {
  const oct = Math.max(0, Math.min(7, Math.round(Number(octave) || 0)));
  return (oct + 1) * 12;
}

/**
 * Fold an arbitrary 88-key MIDI pitch into `[baseMidi .. baseMidi + spanSemitones]`
 * by whole octaves (`±12`) without ever mashing out-of-window notes onto the edges.
 */
export function foldMidiIntoManualWindow(midi, baseMidi, spanSemitones = 36) {
  const rounded = Math.round(midi);
  let rel = rounded - baseMidi;
  let octaveFoldOffset = 0;
  while (rel < 0) {
    rel += 12;
    octaveFoldOffset -= 1;
  }
  while (rel > spanSemitones) {
    rel -= 12;
    octaveFoldOffset += 1;
  }
  return {
    laneIndex: rel,
    foldedMidi: baseMidi + rel,
    octaveFoldOffset,
  };
}

/**
 * Determine C-aligned Left Hand & Right Hand base anchors for the Condensed Dual-Manual highway.
 */
export function resolveManualBaseMidis(notes = [], options = {}) {
  const sharedOctaves = Math.max(2, Math.min(5, Math.round(Number(options.sharedOctaves ?? 3) || 3)));
  const spanSemitones = sharedOctaves * 12;
  const splitMidi = Number.isFinite(Number(options.splitMidi)) ? Math.round(Number(options.splitMidi)) : 60;

  const lhNotes = [];
  const rhNotes = [];
  for (const n of notes) {
    const m = Math.round(n.midi);
    const isLower =
      n.handRole === 'lower' || n.handRole === 'lh' || (n.handRole !== 'upper' && n.handRole !== 'rh' && m < splitMidi);
    if (isLower) lhNotes.push(m);
    else rhNotes.push(m);
  }

  const pickBestOctave = (subset, candidates, defaultOct) => {
    if (subset.length === 0) return cMidiForOctave(defaultOct);
    let bestOct = candidates[0];
    let bestHits = -1;
    let bestDist = Infinity;
    for (const oct of candidates) {
      const base = cMidiForOctave(oct);
      let hits = 0;
      let penalty = 0;
      for (const m of subset) {
        if (m >= base && m <= base + spanSemitones) {
          hits += 1;
        } else {
          penalty += Math.min(Math.abs(m - base), Math.abs(m - (base + spanSemitones)));
        }
      }
      if (
        hits > bestHits ||
        (hits === bestHits && (penalty < bestDist || (penalty === bestDist && oct === defaultOct)))
      ) {
        bestHits = hits;
        bestDist = penalty;
        bestOct = oct;
      }
    }
    return cMidiForOctave(bestOct);
  };

  const lhOpt = options.lhOctave ?? '2';
  const rhOpt = options.rhOctave ?? '4';

  const lhBaseMidi = lhOpt === 'auto' ? pickBestOctave(lhNotes, [1, 2, 3, 4], 2) : cMidiForOctave(Number(lhOpt));
  let rhBaseMidi;
  if (rhOpt === 'auto') {
    const minRhOct = Math.max(2, Math.min(6, Math.floor(lhBaseMidi / 12) - 1 + 1));
    const candidates = [3, 4, 5, 6].filter((o) => o >= minRhOct);
    rhBaseMidi = pickBestOctave(rhNotes, candidates.length > 0 ? candidates : [4, 5], 4);
  } else {
    rhBaseMidi = cMidiForOctave(Number(rhOpt));
  }

  return {
    sharedOctaves,
    spanSemitones,
    lhBaseMidi,
    rhBaseMidi,
    splitMidi,
  };
}

/**
 * Determine a clean octave-padded `[minKey..maxKey]` keyboard span for Classic mode.
 */
export function computeKeyboardRange(notes = [], options = {}) {
  if (options.layoutMode === 'classic_88') {
    return { minKey: 21, maxKey: 108 };
  }
  const calMin = Number(options.calibratedMinKey);
  const calMax = Number(options.calibratedMaxKey);
  if (Number.isFinite(calMin) && Number.isFinite(calMax) && calMax - calMin >= 12) {
    return {
      minKey: Math.max(21, Math.min(96, Math.round(calMin))),
      maxKey: Math.max(33, Math.min(108, Math.round(calMax))),
    };
  }
  if (!notes || notes.length === 0) {
    return { minKey: 48, maxKey: 84 }; // C3..C6 default
  }
  let lo = 127;
  let hi = 0;
  for (const n of notes) {
    const m = Math.round(n.midi);
    if (m < lo) lo = m;
    if (m > hi) hi = m;
  }

  lo = Math.max(21, lo);
  hi = Math.min(108, hi);

  // Pad to full octaves (C..B/C) with comfortable minimum span of 3 octaves (C3..C6)
  let minKey = Math.floor(lo / 12) * 12;
  let maxKey = Math.ceil((hi + 1) / 12) * 12;
  minKey = Math.min(minKey, 48);
  maxKey = Math.max(maxKey, 84);
  if (maxKey - minKey < 36) {
    maxKey = Math.min(108, minKey + 36);
  }
  minKey = Math.max(21, minKey);
  maxKey = Math.min(108, maxKey);

  return { minKey, maxKey };
}

function buildProportionalKeyLanes(
  baseMidi,
  spanSemitones,
  { condensed = false, lhBaseMidi = baseMidi, rhBaseMidi = baseMidi } = {},
) {
  const lanes = [];
  let whiteCount = 0;
  for (let off = 0; off <= spanSemitones; off += 1) {
    if (!isBlackKey(baseMidi + off)) whiteCount += 1;
  }

  let whiteIndex = 0;
  for (let off = 0; off <= spanSemitones; off += 1) {
    const m = baseMidi + off;
    const black = isBlackKey(m);
    const isC = ((m % 12) + 12) % 12 === 0;
    const xNorm = black ? (whiteIndex - 0.32) / whiteCount : whiteIndex / whiteCount;
    const widthNorm = black ? 0.64 / whiteCount : 1 / whiteCount;

    if (condensed) {
      const lhMidi = lhBaseMidi + off;
      const rhMidi = rhBaseMidi + off;
      const lhName = midiToNoteName(lhMidi);
      const rhName = midiToNoteName(rhMidi);
      const pcLabel = rhName.replace(/-?\d+$/, '');
      lanes.push({
        index: off,
        midi: rhMidi,
        lhMidi,
        rhMidi,
        relativeSemitone: off,
        id: `shared-key-${off}`,
        label: isC ? `${lhName}/${rhName}` : pcLabel,
        sublabel: isC ? `L:${lhName}·R:${rhName}` : pcLabel,
        lhLabel: lhName,
        rhLabel: rhName,
        group: 'shared',
        isAccidental: black,
        isC,
        xNorm,
        widthNorm,
        widthWeight: black ? 0.64 : 1,
        color: black ? '#a78bfa' : '#38bdf8',
      });
    } else {
      const name = midiToNoteName(m);
      lanes.push({
        index: off,
        midi: m,
        id: `key-${m}`,
        label: isC || !black ? name : name.replace(/\d+$/, ''),
        sublabel: name,
        group: m < 60 ? 'lh' : 'rh',
        isAccidental: black,
        isC,
        xNorm,
        widthNorm,
        widthWeight: black ? 0.64 : 1,
        color: black ? '#a78bfa' : '#38bdf8',
      });
    }

    if (!black) whiteIndex += 1;
  }

  return { lanes, whiteCount };
}

export function getHighwayConfig(options = {}) {
  const layoutMode =
    options.pianoLayoutMode === 'condensed' || options.pianoLayoutMode === 'classic_88'
      ? options.pianoLayoutMode
      : 'classic';

  if (layoutMode === 'condensed') {
    const { sharedOctaves, spanSemitones, lhBaseMidi, rhBaseMidi, splitMidi } = resolveManualBaseMidis(
      options.notes ?? [],
      {
        sharedOctaves: options.pianoHighwayOctaves ?? options.pianoSharedOctaves ?? 3,
        lhOctave: options.pianoLhOctave ?? '2',
        rhOctave: options.pianoRhOctave ?? '4',
        splitMidi: options.pianoSplitMidi ?? 60,
      },
    );
    const { lanes, whiteCount } = buildProportionalKeyLanes(lhBaseMidi, spanSemitones, {
      condensed: true,
      lhBaseMidi,
      rhBaseMidi,
    });
    const octGap = Math.round((rhBaseMidi - lhBaseMidi) / 12);
    const gapText = `${octGap >= 0 ? '+' : ''}${octGap} oct`;
    const lhRange = `${midiToNoteName(lhBaseMidi)}–${midiToNoteName(lhBaseMidi + spanSemitones)}`;
    const rhRange = `${midiToNoteName(rhBaseMidi)}–${midiToNoteName(rhBaseMidi + spanSemitones)}`;

    return {
      id: 'piano',
      layoutMode: 'condensed',
      name: `Piano Shared ${sharedOctaves}-Oct (LH ${lhRange} | RH ${rhRange})`,
      sharedOctaves,
      spanSemitones,
      lhBaseMidi,
      rhBaseMidi,
      splitMidi,
      manualOctaveGap: octGap,
      minKey: lhBaseMidi,
      maxKey: lhBaseMidi + spanSemitones,
      whiteCount,
      lanes,
      manuals: [
        {
          id: 'lh',
          rowIndex: 0,
          shortLabel: 'LH',
          symbol: '◆',
          shape: 'diamond',
          color: '#34d399',
          colorAccidental: '#10b981',
          rangeLabel: lhRange,
          label: `◆ LH ${lhRange}`,
        },
        {
          id: 'rh',
          rowIndex: 1,
          shortLabel: 'RH',
          symbol: '●',
          shape: 'circle',
          color: '#38bdf8',
          colorAccidental: '#c084fc',
          rangeLabel: `${rhRange} (${gapText})`,
          label: `● RH ${rhRange} (${gapText})`,
        },
      ],
      groups: [
        {
          id: 'shared',
          label: `Shared ${sharedOctaves}-Octave Dual Manual (${lhRange} ◆ | ${rhRange} ●)`,
          startLane: 0,
          endLane: lanes.length - 1,
        },
      ],
    };
  }

  const { minKey, maxKey } = computeKeyboardRange(options.notes ?? [], {
    layoutMode,
    calibratedMinKey: options.pianoMinKey,
    calibratedMaxKey: options.pianoMaxKey,
  });
  const { lanes, whiteCount } = buildProportionalKeyLanes(minKey, maxKey - minKey);
  const hasSplitRoles = (options.notes ?? []).some((n) => n.handRole === 'lower' || n.handRole === 'upper');

  return {
    id: 'piano',
    layoutMode,
    name:
      layoutMode === 'classic_88'
        ? 'Piano (A0 – C8 · 88 Keys)'
        : `Piano (${midiToNoteName(minKey)} – ${midiToNoteName(maxKey)})`,
    minKey,
    maxKey,
    whiteCount,
    lanes,
    groups: [
      {
        id: 'lh',
        label: hasSplitRoles ? 'Lower Track (< C4)' : 'Left Hand (< C4)',
        startLane: 0,
        endLane: Math.max(0, Math.min(lanes.length - 1, 60 - minKey - 1)),
      },
      {
        id: 'rh',
        label: hasSplitRoles ? 'Upper Track (C4+)' : 'Right Hand (C4+)',
        startLane: Math.max(0, 60 - minKey),
        endLane: lanes.length - 1,
      },
    ],
  };
}

/**
 * Project live pressed MIDI notes (plus optional `activeByHand`) onto condensed shared key lanes.
 * @returns {Map<number, { lh: boolean, rh: boolean }>}
 */
export function resolveCondensedPianoKeyStates(config, activeMidiKeys, activeByHand = null) {
  const states = new Map();
  if (config?.layoutMode !== 'condensed') return states;

  const markLane = (laneIndex, manual) => {
    let entry = states.get(laneIndex);
    if (!entry) {
      entry = { lh: false, rh: false };
      states.set(laneIndex, entry);
    }
    if (manual === 'lh') entry.lh = true;
    if (manual === 'rh') entry.rh = true;
  };

  const span = config.spanSemitones ?? 36;
  const splitMidi = config.splitMidi ?? 60;
  const lhSet = activeByHand?.lh;
  const rhSet = activeByHand?.rh;
  const autoSet = activeByHand?.auto;

  for (const rawMidi of activeMidiKeys ?? []) {
    const m = Math.round(rawMidi);
    const hasExplicitLh = Boolean(lhSet?.has(m));
    const hasExplicitRh = Boolean(rhSet?.has(m));
    const hasExplicitAuto = Boolean(autoSet?.has(m));
    if (hasExplicitLh) {
      markLane(foldMidiIntoManualWindow(m, config.lhBaseMidi, span).laneIndex, 'lh');
    }
    if (hasExplicitRh) {
      markLane(foldMidiIntoManualWindow(m, config.rhBaseMidi, span).laneIndex, 'rh');
    }
    if (hasExplicitAuto || (!hasExplicitLh && !hasExplicitRh)) {
      if (m < splitMidi) {
        markLane(foldMidiIntoManualWindow(m, config.lhBaseMidi, span).laneIndex, 'lh');
      } else {
        markLane(foldMidiIntoManualWindow(m, config.rhBaseMidi, span).laneIndex, 'rh');
      }
    }
  }
  return states;
}

/**
 * Heuristic melodic finger hint (`1..5`) based on stream/hand and step direction.
 */
export function estimatePianoFinger(midi, prevMidi = null, handRole = 'any') {
  const isRightHand =
    handRole === 'upper' || handRole === 'rh' ? true : handRole === 'lower' || handRole === 'lh' ? false : midi >= 60;
  if (prevMidi == null) {
    return isRightHand ? 1 : 5;
  }
  const diff = midi - prevMidi;
  if (diff === 0) return 2;
  if (isRightHand) {
    if (diff >= 7) return 5;
    if (diff >= 4) return 4;
    if (diff >= 2) return 3;
    if (diff > 0) return 2;
    if (diff <= -5) return 1;
    return 2;
  }
  if (diff <= -7) return 5;
  if (diff <= -4) return 4;
  if (diff <= -2) return 3;
  if (diff < 0) return 2;
  return 1;
}

function formatOctaveFoldTag(offsetOct) {
  if (!offsetOct) return '';
  const abs = Math.abs(offsetOct);
  return offsetOct < 0 ? `↓${abs > 1 ? abs : ''}` : `↑${abs > 1 ? abs : ''}`;
}

export function mapNoteToHighway(midiNote, context = {}) {
  if (context.layoutMode === 'condensed') {
    const spanSemitones = context.spanSemitones ?? 36;
    const lhBaseMidi = context.lhBaseMidi ?? 36;
    const rhBaseMidi = context.rhBaseMidi ?? 60;
    const splitMidi = context.splitMidi ?? 60;
    const rounded = Math.round(midiNote);
    const manualHand =
      context.handRole === 'lower' || context.handRole === 'lh'
        ? 'lh'
        : context.handRole === 'upper' || context.handRole === 'rh'
          ? 'rh'
          : rounded < splitMidi
            ? 'lh'
            : 'rh';
    const baseMidi = manualHand === 'lh' ? lhBaseMidi : rhBaseMidi;
    const { laneIndex, foldedMidi, octaveFoldOffset } = foldMidiIntoManualWindow(rounded, baseMidi, spanSemitones);
    const black = isBlackKey(foldedMidi);
    const noteName = midiToNoteName(rounded);
    const fingerHint = context.fingerHint ?? estimatePianoFinger(rounded, context.prevMidi, manualHand);
    const foldTag = formatOctaveFoldTag(octaveFoldOffset);

    const isLh = manualHand === 'lh';
    const color = isLh ? (black ? '#10b981' : '#34d399') : black ? '#c084fc' : '#38bdf8';
    const prefix = isLh ? 'L' : 'R';
    const shape = isLh ? 'diamond' : 'circle';
    const manualRowIndex = isLh ? 0 : 1;
    const badgeText = foldTag ? `${prefix}${foldTag}·${noteName}` : `${prefix}·${noteName}`;
    const secondaryBadge = `${prefix}·F${fingerHint}`;
    const waitPrompt = `${isLh ? 'LH ◆' : 'RH ●'} ${noteName}${foldTag ? ` (${octaveFoldOffset > 0 ? `+${octaveFoldOffset}` : octaveFoldOffset} oct)` : ''} · F${fingerHint}`;

    return {
      laneIndices: [laneIndex],
      primaryLane: laneIndex,
      color,
      shape,
      badgeText,
      secondaryBadge,
      waitPrompt,
      fingerHint,
      handRole: isLh ? 'lower' : 'upper',
      manualHand,
      manualRowIndex,
      subLaneSlot: 'full',
      targetMidi: rounded,
      writtenMidi: rounded,
      foldedMidi,
      octaveFoldOffset,
      noteName,
      outOfRange: octaveFoldOffset !== 0,
      openNote: false,
      laneBadges: { [laneIndex]: String(fingerHint) },
    };
  }

  const minKey = context.minKey ?? 48;
  const maxKey = context.maxKey ?? 84;
  const handRole = context.handRole === 'lower' || context.handRole === 'upper' ? context.handRole : 'any';
  const rounded = Math.round(midiNote);
  const clamped = Math.max(minKey, Math.min(maxKey, rounded));
  const laneIndex = clamped - minKey;
  const black = isBlackKey(clamped);
  const noteName = midiToNoteName(rounded);
  const fingerHint = context.fingerHint ?? estimatePianoFinger(rounded, context.prevMidi, handRole);

  let color = black ? '#c084fc' : '#38bdf8';
  let secondaryBadge = `F${fingerHint}`;
  if (handRole === 'lower') {
    color = black ? '#10b981' : '#34d399';
    secondaryBadge = `L·F${fingerHint}`;
  } else if (handRole === 'upper') {
    secondaryBadge = `U·F${fingerHint}`;
  }

  return {
    laneIndices: [laneIndex],
    primaryLane: laneIndex,
    color,
    shape: 'pill',
    badgeText: `${noteName}`,
    secondaryBadge,
    fingerHint,
    handRole,
    targetMidi: rounded,
    writtenMidi: rounded,
    noteName,
    outOfRange: rounded < minKey || rounded > maxKey,
    openNote: false,
    laneBadges: { [laneIndex]: String(fingerHint) },
  };
}

/**
 * Sequence-aware Piano highway mapper supporting Classic, Classic 88-Key, and
 * Condensed Shared-Highway Dual-Manual (`LH ◆` + `RH ●`) modes.
 */
export function mapSequenceToHighway(shiftedNotes = [], options = {}) {
  const config = getHighwayConfig({
    ...options,
    notes: shiftedNotes,
  });

  if (config.layoutMode !== 'condensed') {
    const prevMidiByRole = { any: null, lower: null, upper: null };
    const mappedNotes = shiftedNotes.map((n) => {
      const role = n.handRole === 'lower' || n.handRole === 'upper' ? n.handRole : 'any';
      const mapped = mapNoteToHighway(n.midi, {
        layoutMode: config.layoutMode,
        minKey: config.minKey,
        maxKey: config.maxKey,
        handRole: role,
        prevMidi: prevMidiByRole[role],
      });
      prevMidiByRole[role] = n.midi;
      return { ...n, ...mapped };
    });
    return { mappedNotes, config };
  }

  const prevMidiByHand = { lh: null, rh: null };
  const mappedNotes = shiftedNotes.map((n) => {
    const rawRole =
      n.handRole === 'lower' || n.handRole === 'lh'
        ? 'lower'
        : n.handRole === 'upper' || n.handRole === 'rh'
          ? 'upper'
          : 'any';
    const predictedHand =
      rawRole === 'lower' || (rawRole === 'any' && Math.round(n.midi) < config.splitMidi) ? 'lh' : 'rh';
    const mapped = mapNoteToHighway(n.midi, {
      layoutMode: 'condensed',
      spanSemitones: config.spanSemitones,
      lhBaseMidi: config.lhBaseMidi,
      rhBaseMidi: config.rhBaseMidi,
      splitMidi: config.splitMidi,
      handRole: rawRole,
      prevMidi: prevMidiByHand[predictedHand],
    });
    prevMidiByHand[mapped.manualHand] = n.midi;
    return { ...n, ...mapped };
  });

  // Tag simultaneous same-lane LH + RH overlaps so 2D renderer splits them left/right cleanly
  for (let i = 0; i < mappedNotes.length; i += 1) {
    const a = mappedNotes[i];
    for (let j = i + 1; j < mappedNotes.length; j += 1) {
      const b = mappedNotes[j];
      if (b.startTime > a.endTime + 0.04) break;
      if (
        a.primaryLane === b.primaryLane &&
        a.manualHand !== b.manualHand &&
        a.startTime < b.endTime + 0.04 &&
        b.startTime < a.endTime + 0.04
      ) {
        a.subLaneSlot = a.manualHand === 'lh' ? 'lh_half' : 'rh_half';
        b.subLaneSlot = b.manualHand === 'lh' ? 'lh_half' : 'rh_half';
      }
    }
  }

  return { mappedNotes, config };
}
