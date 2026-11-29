import {
  CONCERTINA_COLUMNS,
  CONCERTINA_DIRECTIONS,
  getCandidatesForMidi,
  getConcertinaPreset,
  midiToConcertinaNoteName,
} from './concertinaLayout.mjs';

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

function unaryCandidateCost(cand, targetMidi, hasNonOuterExact, solverMode) {
  let cost = 0;

  if (solverMode === 'beginner') {
    if (cand.rowId === 'outer') {
      cost += hasNonOuterExact ? 18.0 : 1.5;
    } else if (cand.rowId === 'inner') {
      cost += 0.4;
    }
    if (cand.isReach) cost += 1.8;
    // Slight ergonomic center bias
    if (targetMidi >= 72 && cand.hand === 'lh') cost += 0.7;
    if (targetMidi < 62 && cand.hand === 'rh') cost += 0.7;
  } else {
    // trad_flow: allow cross-row outer duplicates easily when smoothing bellows or avoiding chopping
    if (cand.rowId === 'outer') cost += 1.2;
    else if (cand.rowId === 'inner') cost += 0.2;
    if (cand.isReach) cost += 1.6;
    if (targetMidi >= 71 && cand.hand === 'lh') cost += 2.2;
    if (targetMidi < 62 && cand.hand === 'rh') cost += 1.2;
  }

  // Deterministic tie-breaking: push slight preference when symmetric, center fingers preferred
  if (cand.direction === 'pull') cost += 0.04;
  cost += Math.abs(cand.colIndex - 4.5) * 0.01;
  return cost;
}

function transitionCandidateCost(prevCand, prevStep, currCand, currStep, solverMode) {
  let cost = 0;
  const ioiSec = Math.max(0.02, currStep.startTime - prevStep.startTime);
  const gapSec = Math.max(0, currStep.startTime - prevStep.endTime);
  const flipped = prevCand.direction !== currCand.direction;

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

  // Anti-chopping: jumping to a different button/row using the exact same finger on distinct pitches
  const samePitch = Math.round(prevStep.midi) === Math.round(currStep.midi);
  if (prevCand.fingerId === currCand.fingerId) {
    const movedButton =
      prevCand.rowId !== currCand.rowId ||
      prevCand.colIndex !== currCand.colIndex ||
      prevCand.direction !== currCand.direction;
    if (!samePitch && movedButton) {
      if (solverMode === 'trad_flow') {
        cost += ioiSec <= 0.45 ? 7.5 : 3.5;
      } else {
        cost += 2.0;
      }
    } else if (samePitch && prevCand.rowId === currCand.rowId && prevCand.colIndex === currCand.colIndex && !flipped) {
      cost -= 0.15;
    }
  }

  if (prevCand.hand === currCand.hand) {
    cost += Math.abs(currCand.colIndex - prevCand.colIndex) * 0.45;
  } else {
    // Smooth cross-hand bridge around center fingers L3..L5 <-> R6..R8
    const lhsNearCenter = prevCand.hand === 'lh' ? prevCand.colIndex >= 2 : currCand.colIndex >= 2;
    const rhsNearCenter = prevCand.hand === 'rh' ? prevCand.colIndex <= 7 : currCand.colIndex <= 7;
    cost += lhsNearCenter && rhsNearCenter ? 0.6 : 3.5;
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
    rowCount: preset.rowCount,
    rowShortLabel: cand.rowShortLabel,
    direction: cand.direction,
    color: dirMeta.color,
    badgeText,
    secondaryBadge: `${dirMeta.label} ${cand.colId} ${cand.rowShortLabel}`,
    waitPrompt,
    targetMidi: rounded,
    writtenMidi: rounded,
    noteName: concertName,
    outOfRange: Boolean(cand.outOfRange),
    exactButton: Boolean(cand.exact),
    openNote: false,
    unscored,
    isGuide,
    chordGroupId,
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

/**
 * Deterministic minimum-cost Viterbi DP solver for Anglo Concertina button & bellows paths.
 */
export function solveConcertinaSequence(notes = [], options = {}) {
  const preset = getConcertinaPreset(options.concertinaPreset);
  const solverMode = options.solverMode === 'trad_flow' ? 'trad_flow' : 'beginner';
  const polyphonyMode = options.polyphonyMode === 'accompaniment_guides' ? 'accompaniment_guides' : 'monophonic';

  if (!Array.isArray(notes) || notes.length === 0) {
    return { mappedNotes: [], airCues: [], bellowsZones: [], preset };
  }

  // Sort ascending by onset time, highest MIDI first within each onset cluster
  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime || b.midi - a.midi);

  // Cluster simultaneous onsets within 35ms
  const clusters = [];
  for (const n of sorted) {
    const prev = clusters[clusters.length - 1];
    if (prev && n.startTime - prev[0].startTime <= 0.035) {
      prev.push(n);
    } else {
      clusters.push([n]);
    }
  }

  const melodySteps = clusters.map((group) => group[0]);
  const stepCandidates = melodySteps.map((step) => getCandidatesForMidi(preset.id, step.midi));

  // Forward Viterbi DP pass
  const nSteps = melodySteps.length;
  const dpCosts = new Array(nSteps);
  const backPtr = new Array(nSteps);

  for (let t = 0; t < nSteps; t += 1) {
    const cands = stepCandidates[t];
    const hasNonOuter = cands.some((c) => c.rowId !== 'outer');
    dpCosts[t] = new Float64Array(cands.length);
    backPtr[t] = new Int32Array(cands.length);

    for (let c = 0; c < cands.length; c += 1) {
      const unary = unaryCandidateCost(cands[c], melodySteps[t].midi, hasNonOuter, solverMode);
      if (t === 0) {
        dpCosts[t][c] = unary;
        backPtr[t][c] = -1;
        continue;
      }

      const prevCands = stepCandidates[t - 1];
      let bestPrevCost = Infinity;
      let bestPrevIdx = 0;
      for (let p = 0; p < prevCands.length; p += 1) {
        const trans = transitionCandidateCost(prevCands[p], melodySteps[t - 1], cands[c], melodySteps[t], solverMode);
        const total = dpCosts[t - 1][p] + trans + unary;
        if (total < bestPrevCost) {
          bestPrevCost = total;
          bestPrevIdx = p;
        }
      }
      dpCosts[t][c] = bestPrevCost;
      backPtr[t][c] = bestPrevIdx;
    }
  }

  // Backtrack optimal path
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
  const chosenCands = chosenIdx.map((idx, t) => stepCandidates[t][idx]);

  const mappedNotes = [];
  for (let t = 0; t < nSteps; t += 1) {
    const cluster = clusters[t];
    const primaryNote = cluster[0];
    const primaryCand = chosenCands[t];
    const chordGroupId = polyphonyMode === 'accompaniment_guides' && cluster.length > 1 ? `cg-${t}` : null;

    mappedNotes.push(
      formatMappedNote(primaryNote, primaryCand, preset, {
        unscored: false,
        isGuide: false,
        chordGroupId,
      }),
    );

    if (polyphonyMode === 'accompaniment_guides' && cluster.length > 1) {
      const usedCols = new Set([primaryCand.colIndex]);
      const usedButtons = new Set([`${primaryCand.rowId}:${primaryCand.colIndex}`]);
      let attached = 0;

      for (let k = 1; k < cluster.length && attached < 2; k += 1) {
        const sub = cluster[k];
        const subCands = getCandidatesForMidi(preset.id, sub.midi).filter(
          (cand) => cand.direction === primaryCand.direction && !usedButtons.has(`${cand.rowId}:${cand.colIndex}`),
        );
        if (subCands.length === 0) continue;

        let bestSub = subCands[0];
        let bestSubScore = Infinity;
        for (const cand of subCands) {
          let score = cand.exact ? 0 : 10;
          if (cand.hand !== 'lh') score += 5;
          if (usedCols.has(cand.colIndex)) score += 3;
          if (cand.rowId === 'outer') score += solverMode === 'beginner' ? 8 : 1.2;
          if (score < bestSubScore) {
            bestSubScore = score;
            bestSub = cand;
          }
        }

        usedCols.add(bestSub.colIndex);
        usedButtons.add(`${bestSub.rowId}:${bestSub.colIndex}`);
        mappedNotes.push(
          formatMappedNote(sub, bestSub, preset, {
            unscored: true,
            isGuide: true,
            chordGroupId,
          }),
        );
        attached += 1;
      }
    }
  }

  mappedNotes.sort(
    (a, b) => a.startTime - b.startTime || (a.unscored ? 1 : 0) - (b.unscored ? 1 : 0) || b.targetMidi - a.targetMidi,
  );

  const airCues = buildBellowsAirCues(melodySteps, chosenCands);
  const bellowsZones = buildBellowsZones(melodySteps, chosenCands);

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
