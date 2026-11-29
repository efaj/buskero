import {
  CONCERTINA_COLUMNS,
  CONCERTINA_DIRECTIONS,
  getCandidatesForMidi,
  getConcertinaPreset,
  midiToConcertinaNoteName,
  normalizeHandConstraint,
} from './concertinaLayout.mjs';

const VALID_POLYPHONY_MODES = new Set(['monophonic', 'accompaniment_guides', 'polyphonic_experimental']);

export function getHighwayConfig(options = {}) {
  const preset = getConcertinaPreset(options.concertinaPreset);
  const lanes = CONCERTINA_COLUMNS.map((col) => ({
    ...col,
    group: col.hand,
    isAccidental: col.isReach,
    color: '#94a3b8',
  }));

  return {
    id: 'concertina',
    name: `Concertina — ${preset.shortLabel}`,
    concertinaPreset: preset.id,
    rows: preset.rows,
    rowCount: preset.rowCount,
    lanes,
    centerGapBeforeLane: 5,
    centerGapNorm: 0.075,
    centerGapPx: 44,
    groups: [
      { id: 'lh', label: 'Left Hand', startLane: 0, endLane: 4 },
      { id: 'rh', label: 'Right Hand', startLane: 5, endLane: 9 },
    ],
    legend: [
      { id: 'push', name: 'Push', symbol: '»', badge: 'PUSH', color: CONCERTINA_DIRECTIONS.push.color },
      { id: 'pull', name: 'Pull', symbol: '«', badge: 'PULL', color: CONCERTINA_DIRECTIONS.pull.color },
    ],
    bellowsZones: Array.isArray(options.bellowsZones) ? options.bellowsZones : [],
    airCues: Array.isArray(options.airCues) ? options.airCues : [],
    calibrationRef: preset.calibrationRef,
  };
}

function unaryCandidateCost(cand, targetMidi, hasNonOuterExact, solverMode, handConstraint = 'any') {
  let cost = 0;

  if (solverMode === 'beginner') {
    if (cand.rowId === 'outer') {
      cost += hasNonOuterExact ? 18.0 : 1.5;
    } else if (cand.rowId === 'inner') {
      cost += 0.4;
    }
    if (cand.isReach) cost += 1.8;
    if (handConstraint === 'any') {
      if (targetMidi >= 72 && cand.hand === 'lh') cost += 0.7;
      if (targetMidi < 62 && cand.hand === 'rh') cost += 0.7;
    }
  } else {
    // trad_flow: allow cross-row outer duplicates easily when smoothing bellows or avoiding chopping
    if (cand.rowId === 'outer') cost += 1.2;
    else if (cand.rowId === 'inner') cost += 0.2;
    if (cand.isReach) cost += 1.6;
    if (handConstraint === 'any') {
      if (targetMidi >= 71 && cand.hand === 'lh') cost += 2.2;
      if (targetMidi < 62 && cand.hand === 'rh') cost += 1.2;
    }
  }

  if (!cand.exact) cost += 14.0;
  // Deterministic tie-breaking: push slight preference when symmetric, center fingers preferred
  if (cand.direction === 'pull') cost += 0.04;
  cost += Math.abs(cand.colIndex - 4.5) * 0.01;
  return cost;
}

function fingerTransitionCost(prevCand, prevTime, currCand, currTime, solverMode, flipped) {
  let cost = 0;
  const ioiSec = Math.max(0.02, currTime.startTime - prevTime.startTime);
  const samePitch = prevCand.buttonMidi === currCand.buttonMidi;
  if (prevCand.fingerId === currCand.fingerId) {
    const movedButton =
      prevCand.rowId !== currCand.rowId ||
      prevCand.colIndex !== currCand.colIndex ||
      prevCand.direction !== currCand.direction;
    if (!samePitch && movedButton) {
      cost += solverMode === 'trad_flow' ? (ioiSec <= 0.45 ? 7.5 : 3.5) : 2.0;
    } else if (samePitch && prevCand.rowId === currCand.rowId && prevCand.colIndex === currCand.colIndex && !flipped) {
      cost -= 0.15;
    }
  }

  if (prevCand.hand === currCand.hand) {
    cost += Math.abs(currCand.colIndex - prevCand.colIndex) * 0.45;
  } else {
    const lhsNearCenter = prevCand.hand === 'lh' ? prevCand.colIndex >= 2 : currCand.colIndex >= 2;
    const rhsNearCenter = prevCand.hand === 'rh' ? prevCand.colIndex <= 7 : currCand.colIndex <= 7;
    cost += lhsNearCenter && rhsNearCenter ? 0.6 : 3.5;
  }
  return cost;
}

function transitionTupleCost(prevTuple, currTuple, solverMode) {
  let cost = 0;
  const ioiSec = Math.max(0.02, currTuple.startTime - prevTuple.startTime);
  const gapSec = Math.max(0, currTuple.startTime - prevTuple.maxEndTime);
  const flipped = prevTuple.direction !== currTuple.direction;

  if (solverMode === 'beginner') {
    if (flipped) cost += 1.5;
  } else if (flipped) {
    if (ioiSec <= 0.28 && gapSec < 0.12) {
      cost += 9.5;
    } else if (ioiSec <= 0.55) {
      cost += 4.5;
    } else if (gapSec < 0.25) {
      cost += 2.0;
    } else {
      cost += 0.8;
    }
  }

  if (flipped && prevTuple.maxEndTime > currTuple.startTime + 0.04) {
    cost += 4.0;
  }

  if (currTuple.lhRep && prevTuple.lhRep) {
    cost += fingerTransitionCost(prevTuple.lhRep, prevTuple, currTuple.lhRep, currTuple, solverMode, flipped);
  }
  if (currTuple.rhRep && prevTuple.rhRep) {
    cost += fingerTransitionCost(prevTuple.rhRep, prevTuple, currTuple.rhRep, currTuple, solverMode, flipped);
  }
  if (!currTuple.lhRep && currTuple.rhRep && !prevTuple.rhRep && prevTuple.lhRep) {
    cost += fingerTransitionCost(prevTuple.lhRep, prevTuple, currTuple.rhRep, currTuple, solverMode, flipped);
  }
  if (!currTuple.rhRep && currTuple.lhRep && !prevTuple.lhRep && prevTuple.rhRep) {
    cost += fingerTransitionCost(prevTuple.rhRep, prevTuple, currTuple.lhRep, currTuple, solverMode, flipped);
  }

  return cost;
}

function formatMappedNote(srcNote, cand, preset, { unscored = false, isGuide = false, chordGroupId = null } = {}) {
  const dirMeta = CONCERTINA_DIRECTIONS[cand.direction];
  const rounded = Math.round(srcNote.midi);
  const concertName = midiToConcertinaNoteName(rounded);
  const diffLabel =
    !cand.exact && cand.semitoneDiff !== 0 ? ` ${cand.semitoneDiff > 0 ? '+' : ''}${cand.semitoneDiff}st` : '';
  const badgeText = `${dirMeta.notePrefix} ${cand.colId}${diffLabel}`;
  const waitPrompt = `${dirMeta.label} • ${cand.colId} ${cand.rowShortLabel} (${concertName})`;

  return {
    ...srcNote,
    laneIndices: [cand.colIndex],
    primaryLane: cand.colIndex,
    colId: cand.colId,
    rowId: cand.rowId,
    rowIndex: cand.rowIndex,
    activeRowIndices: [cand.rowIndex],
    rowCount: preset.rowCount,
    rowShortLabel: cand.rowShortLabel,
    direction: cand.direction,
    color: dirMeta.color,
    badgeText,
    secondaryBadge: `${dirMeta.label} ${cand.colId} ${cand.rowShortLabel}`,
    waitPrompt,
    reedKey: `${cand.rowId}:${cand.colId}:${cand.direction}`,
    targetMidi: rounded,
    writtenMidi: rounded,
    noteName: concertName,
    outOfRange: Boolean(cand.outOfRange),
    exactButton: Boolean(cand.exact),
    openNote: false,
    unscored,
    isGuide,
    chordGroupId,
    mergedIntoColumnCard: false,
    laneBadges: { [cand.colIndex]: badgeText },
  };
}

function buildBellowsAirCues(melodySteps, chosenCands) {
  const airCues = [];
  const ratePerSec = 0.2;
  let extension = 0.35; // 0.0 closed .. 1.0 fully open
  let runDirection = null;
  let runTravel = 0;

  for (let i = 0; i < melodySteps.length; i += 1) {
    const step = melodySteps[i];
    const cand = chosenCands[i];
    const dir = cand.direction;
    const travel = Math.max(0.08, Number(step.duration) || 0.35) * ratePerSec;

    if (dir !== runDirection) {
      runDirection = dir;
      runTravel = travel;
    } else {
      runTravel += travel;
    }

    extension = dir === 'pull' ? extension + travel : extension - travel;

    const needsCue = extension >= 0.8 || extension <= 0.15 || runTravel >= 0.76;
    if (!needsCue) continue;

    // Snap cue to largest rest/phrase gap in recent lookback window or right after current note
    let bestCueTime = step.endTime;
    let bestGap = -1;
    const winStart = Math.max(1, i - 3);
    for (let k = winStart; k <= i; k += 1) {
      const gap = melodySteps[k].startTime - melodySteps[k - 1].endTime;
      if (gap >= 0.08 && gap > bestGap) {
        bestGap = gap;
        bestCueTime = melodySteps[k - 1].endTime + Math.min(gap * 0.4, 0.15);
      }
    }
    if (bestGap < 0.08 && i + 1 < melodySteps.length) {
      const nextGap = melodySteps[i + 1].startTime - step.endTime;
      if (nextGap > 0.02) {
        bestCueTime = step.endTime + Math.min(nextGap * 0.45, 0.12);
      }
    }

    const lastCue = airCues[airCues.length - 1];
    if (!lastCue || Math.abs(bestCueTime - lastCue.timeSec) > 0.08) {
      const action = dir === 'pull' ? 'vent' : 'fill';
      airCues.push({
        id: `air-${airCues.length}`,
        timeSec: bestCueTime,
        action,
        label: action === 'vent' ? '[AIR] Close' : '[AIR] Fill',
        direction: dir,
      });
    }

    extension = 0.45;
    runTravel = 0;
  }

  return airCues;
}

function buildBellowsZones(melodySteps, chosenCands) {
  const zones = [];
  for (let i = 0; i < melodySteps.length; i += 1) {
    const step = melodySteps[i];
    const dir = chosenCands[i].direction;
    const nextStart = i + 1 < melodySteps.length ? melodySteps[i + 1].startTime : step.endTime;
    const zoneEnd = Math.max(step.endTime, Math.min(nextStart, step.endTime + 0.18));

    const prevZone = zones[zones.length - 1];
    if (prevZone && prevZone.direction === dir && step.startTime - prevZone.endTime <= 0.45) {
      prevZone.endTime = Math.max(prevZone.endTime, zoneEnd);
    } else {
      zones.push({
        startTime: step.startTime,
        endTime: zoneEnd,
        direction: dir,
      });
    }
  }
  return zones;
}

function buildStepItemsFromCluster(cluster, polyphonyMode, hasSplitRoles) {
  // Deduplicate identical (midi, hand) within the same 35ms onset window
  const deduped = [];
  const seen = new Set();
  for (const n of cluster) {
    const hand = normalizeHandConstraint(n.handRole);
    const key = `${Math.round(n.midi)}:${hand}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ note: n, hand });
  }

  deduped.sort((a, b) => {
    const rank = (h) => (h === 'rh' ? 0 : h === 'any' ? 1 : 2);
    return rank(a.hand) - rank(b.hand) || b.note.midi - a.note.midi;
  });

  if (polyphonyMode === 'polyphonic_experimental') {
    const selected = [];
    const rhItems = deduped.filter((x) => x.hand === 'rh');
    const lhItems = deduped.filter((x) => x.hand !== 'rh');
    if (rhItems.length > 0) selected.push(rhItems[0]);
    for (const item of lhItems) {
      if (selected.length >= 4) break;
      selected.push(item);
    }
    for (let i = 1; i < rhItems.length && selected.length < 4; i += 1) {
      selected.push(rhItems[i]);
    }
    return selected.map((item) => ({ ...item, unscored: false, isGuide: false }));
  }

  if (polyphonyMode === 'accompaniment_guides') {
    return deduped.slice(0, 4).map((item, idx) => ({
      ...item,
      unscored: idx > 0,
      isGuide: idx > 0,
    }));
  }

  // 'monophonic'
  if (!hasSplitRoles) {
    return [{ ...deduped[0], unscored: false, isGuide: false }];
  }

  // Split-hand monophonic: score RH/top note and optionally show top simultaneous LH bass as visual guide
  const primary = deduped[0];
  const result = [{ ...primary, unscored: false, isGuide: false }];
  if (primary.hand === 'rh') {
    const lhTop = deduped.find((x) => x.hand === 'lh');
    if (lhTop) {
      result.push({ ...lhTop, unscored: true, isGuide: true });
    }
  }
  return result;
}

function summarizeTuple(cands, stepItems, startTime, maxEndTime, baseUnary) {
  let lhRep = null;
  let rhRep = null;
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    if (c.hand === 'lh' && (!lhRep || stepItems[i].note.midi > lhRep._midi)) {
      lhRep = { ...c, _midi: stepItems[i].note.midi };
    }
    if (c.hand === 'rh' && (!rhRep || stepItems[i].note.midi > rhRep._midi)) {
      rhRep = { ...c, _midi: stepItems[i].note.midi };
    }
  }
  return {
    cands,
    direction: cands[0].direction,
    startTime,
    maxEndTime,
    unaryCost: baseUnary,
    lhRep,
    rhRep,
  };
}

function buildStepTuples(stepItems, presetId, solverMode) {
  const startTime = stepItems[0].note.startTime;
  let maxEndTime = stepItems[0].note.endTime ?? startTime + (stepItems[0].note.duration ?? 0.25);
  for (let i = 1; i < stepItems.length; i += 1) {
    const et = stepItems[i].note.endTime ?? stepItems[i].note.startTime + (stepItems[i].note.duration ?? 0.25);
    if (et > maxEndTime) maxEndTime = et;
  }

  const perItemCands = stepItems.map((item) => {
    const cands = getCandidatesForMidi(presetId, item.note.midi, { hand: item.hand });
    const hasNonOuter = cands.some((c) => c.rowId !== 'outer');
    return cands.map((c) => ({
      cand: c,
      unary: unaryCandidateCost(c, item.note.midi, hasNonOuter, solverMode, item.hand),
    }));
  });

  if (stepItems.length === 1) {
    return perItemCands[0].map((entry) => summarizeTuple([entry.cand], stepItems, startTime, maxEndTime, entry.unary));
  }

  const tuples = [];
  for (const dir of ['push', 'pull']) {
    const dirLists = perItemCands.map((list) =>
      list
        .filter((e) => e.cand.direction === dir)
        .sort((a, b) => a.unary - b.unary)
        .slice(0, 6),
    );
    if (dirLists.some((l) => l.length === 0)) continue;

    const chosen = new Array(stepItems.length);
    const usedBtns = new Set();

    const search = (depth, runningCost) => {
      if (tuples.length >= 48) return;
      if (depth === stepItems.length) {
        let extra = 0;
        for (let i = 0; i < chosen.length; i += 1) {
          for (let j = i + 1; j < chosen.length; j += 1) {
            if (chosen[i].colIndex === chosen[j].colIndex) {
              const rowDist = Math.abs(chosen[i].rowIndex - chosen[j].rowIndex);
              extra += rowDist === 1 ? 3.0 : 9.0;
            } else if (chosen[i].fingerId === chosen[j].fingerId) {
              extra += 2.5;
            }
          }
        }
        tuples.push(summarizeTuple([...chosen], stepItems, startTime, maxEndTime, runningCost + extra));
        return;
      }

      for (const entry of dirLists[depth]) {
        const btnKey = `${entry.cand.rowId}:${entry.cand.colIndex}`;
        if (usedBtns.has(btnKey)) continue;
        usedBtns.add(btnKey);
        chosen[depth] = entry.cand;
        search(depth + 1, runningCost + entry.unary);
        usedBtns.delete(btnKey);
      }
    };

    search(0, 0);
  }

  if (tuples.length > 0) {
    tuples.sort((a, b) => a.unaryCost - b.unaryCost);
    return tuples.slice(0, 24);
  }

  // Fallback if an out-of-range accidental chord cannot unify into a single push/pull tuple
  const fallbackCands = perItemCands.map((list) => [...list].sort((a, b) => a.unary - b.unary)[0]);
  return [
    summarizeTuple(
      fallbackCands.map((e) => e.cand),
      stepItems,
      startTime,
      maxEndTime,
      fallbackCands.reduce((s, e) => s + e.unary, 0),
    ),
  ];
}

/**
 * Deterministic minimum-cost Viterbi DP solver for Anglo Concertina button & bellows paths.
 * Supports single-track split-hand solving as well as hand-assigned `LH` / `RH` dual tracks
 * and full polyphonic joint Push/Pull clusters.
 */
export function solveConcertinaSequence(notes = [], options = {}) {
  const preset = getConcertinaPreset(options.concertinaPreset);
  const solverMode = options.solverMode === 'trad_flow' ? 'trad_flow' : 'beginner';
  const polyphonyMode = VALID_POLYPHONY_MODES.has(options.polyphonyMode) ? options.polyphonyMode : 'monophonic';

  if (!Array.isArray(notes) || notes.length === 0) {
    return { mappedNotes: [], airCues: [], bellowsZones: [], preset };
  }

  const hasSplitRoles = notes.some((n) => normalizeHandConstraint(n.handRole) !== 'any');

  // Sort ascending by onset time, highest MIDI first within each onset cluster
  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime || b.midi - a.midi);

  // Cluster simultaneous onsets within 35ms
  const rawClusters = [];
  for (const n of sorted) {
    const prev = rawClusters[rawClusters.length - 1];
    if (prev && n.startTime - prev[0].startTime <= 0.035) {
      prev.push(n);
    } else {
      rawClusters.push([n]);
    }
  }

  const stepItemsList = rawClusters.map((cluster) => buildStepItemsFromCluster(cluster, polyphonyMode, hasSplitRoles));
  const stepTuples = stepItemsList.map((items) => buildStepTuples(items, preset.id, solverMode));

  // Forward Viterbi DP pass over cluster tuples
  const nSteps = stepTuples.length;
  const dpCosts = new Array(nSteps);
  const backPtr = new Array(nSteps);

  for (let t = 0; t < nSteps; t += 1) {
    const tuples = stepTuples[t];
    dpCosts[t] = new Float64Array(tuples.length);
    backPtr[t] = new Int32Array(tuples.length);

    for (let c = 0; c < tuples.length; c += 1) {
      const currTup = tuples[c];
      if (t === 0) {
        dpCosts[t][c] = currTup.unaryCost;
        backPtr[t][c] = -1;
        continue;
      }

      const prevTuples = stepTuples[t - 1];
      let bestPrevCost = Infinity;
      let bestPrevIdx = 0;
      for (let p = 0; p < prevTuples.length; p += 1) {
        const trans = transitionTupleCost(prevTuples[p], currTup, solverMode);
        const total = dpCosts[t - 1][p] + trans + currTup.unaryCost;
        if (total < bestPrevCost) {
          bestPrevCost = total;
          bestPrevIdx = p;
        }
      }
      dpCosts[t][c] = bestPrevCost;
      backPtr[t][c] = bestPrevIdx;
    }
  }

  // Backtrack optimal tuple path
  const chosenIdx = new Array(nSteps);
  let lastBestCost = Infinity;
  let lastBest = 0;
  const lastRow = dpCosts[nSteps - 1];
  for (let c = 0; c < lastRow.length; c += 1) {
    if (lastRow[c] < lastBestCost) {
      lastBestCost = lastRow[c];
      lastBest = c;
    }
  }
  chosenIdx[nSteps - 1] = lastBest;
  for (let t = nSteps - 1; t > 0; t -= 1) {
    chosenIdx[t - 1] = backPtr[t][chosenIdx[t]];
  }
  const chosenTuples = chosenIdx.map((idx, t) => stepTuples[t][idx]);

  const mappedNotes = [];
  for (let t = 0; t < nSteps; t += 1) {
    const items = stepItemsList[t];
    const cands = chosenTuples[t].cands;
    const isMulti = items.length > 1;
    const chordGroupId = isMulti ? `cg-${t}` : null;

    const clusterMapped = items.map((item, k) =>
      formatMappedNote(item.note, cands[k], preset, {
        unscored: item.unscored,
        isGuide: item.isGuide,
        chordGroupId,
      }),
    );

    // Consolidate same-column multi-row hits (e.g. L4 Inner + L4 Home) onto one shared hurdle card
    const byLane = new Map();
    for (const mn of clusterMapped) {
      let arr = byLane.get(mn.primaryLane);
      if (!arr) {
        arr = [];
        byLane.set(mn.primaryLane, arr);
      }
      arr.push(mn);
    }
    for (const sameCol of byLane.values()) {
      if (sameCol.length < 2) continue;
      sameCol.sort((a, b) => (a.unscored ? 1 : 0) - (b.unscored ? 1 : 0) || b.targetMidi - a.targetMidi);
      const card = sameCol[0];
      const mergedRows = Array.from(new Set(sameCol.map((m) => m.rowIndex))).sort((a, b) => a - b);
      const rowLabels = mergedRows.map((ri) => preset.rows[ri]?.shortLabel ?? String(ri)).join('+');
      const noteNames = sameCol
        .slice()
        .sort((a, b) => a.rowIndex - b.rowIndex)
        .map((m) => m.noteName)
        .join('+');
      const dirLabel = CONCERTINA_DIRECTIONS[card.direction]?.label ?? 'PUSH';
      card.activeRowIndices = mergedRows;
      card.rowShortLabel = rowLabels;
      card.waitPrompt = `${dirLabel} • ${card.colId} ${rowLabels} (${noteNames})`;
      for (let j = 1; j < sameCol.length; j += 1) {
        sameCol[j].mergedIntoColumnCard = true;
      }
    }

    if (polyphonyMode === 'polyphonic_experimental' && clusterMapped.length > 1) {
      const scored = clusterMapped.filter((m) => !m.unscored);
      if (scored.length > 1) {
        const dirLabel = CONCERTINA_DIRECTIONS[scored[0].direction]?.label ?? 'PUSH';
        const colsSummary = Array.from(new Set(scored.map((m) => m.colId))).join('+');
        const notesSummary = scored
          .slice()
          .sort((a, b) => a.targetMidi - b.targetMidi)
          .map((m) => m.noteName)
          .join('+');
        scored[0].waitPrompt = `${dirLabel} • ${colsSummary} (${notesSummary})`;
      }
    }

    for (const mn of clusterMapped) {
      mappedNotes.push(mn);
    }
  }

  mappedNotes.sort(
    (a, b) => a.startTime - b.startTime || (a.unscored ? 1 : 0) - (b.unscored ? 1 : 0) || b.targetMidi - a.targetMidi,
  );

  const summarySteps = stepItemsList.map((items) => {
    const primary = items[0].note;
    let maxEnd = primary.endTime ?? primary.startTime + (primary.duration ?? 0.25);
    for (let i = 1; i < items.length; i += 1) {
      const et = items[i].note.endTime ?? items[i].note.startTime + (items[i].note.duration ?? 0.25);
      if (et > maxEnd) maxEnd = et;
    }
    return {
      startTime: primary.startTime,
      endTime: maxEnd,
      duration: Math.max(0.08, maxEnd - primary.startTime),
    };
  });
  const summaryCands = chosenTuples.map((tup) => ({ direction: tup.direction }));
  const airCues = buildBellowsAirCues(summarySteps, summaryCands);
  const bellowsZones = buildBellowsZones(summarySteps, summaryCands);

  return { mappedNotes, airCues, bellowsZones, preset };
}

export function mapSequenceToHighway(notes = [], options = {}) {
  const { mappedNotes, airCues, bellowsZones } = solveConcertinaSequence(notes, options);
  const config = getHighwayConfig({
    ...options,
    airCues,
    bellowsZones,
  });
  return { mappedNotes, config };
}

export function mapNoteToHighway(midiNote, context = {}) {
  const { mappedNotes } = solveConcertinaSequence(
    [{ midi: midiNote, startTime: 0, endTime: 0.5, duration: 0.5 }],
    context,
  );
  return mappedNotes[0];
}
