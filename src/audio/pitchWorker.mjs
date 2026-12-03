import { applyCalibrationToPitch } from './pitchCalibration.mjs';
import { detectPitchYIN } from './pitchDetector.mjs';
import { createPolyphonicTracker, detectPolyphonicMultiRes } from './polyphonicDetector.mjs';

const LONG_WINDOW_SAMPLES = 8192;

let rmsThreshold = 0.012;
let tuningOffsetCents = 0;
let clarityThreshold = 0;
let polyphonicEnabled = false;
let calibrationOffsets = null;
let harmonicWeights = null;
let polyphonicSpec = null;
let expectedTargets = null;
let captureRawAudio = false;
let workletPort = null;

const polyHistory = new Float32Array(LONG_WINDOW_SAMPLES);
let polyHistoryFilled = 0;
let prevPolyRms = 0;
const polyTracker = createPolyphonicTracker();

function computeRms(buffer) {
  let sumSq = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    sumSq += buffer[i] * buffer[i];
  }
  return Math.sqrt(sumSq / Math.max(1, buffer.length));
}

function appendPolyHistory(frame, hopSamples) {
  const hop = Math.min(LONG_WINDOW_SAMPLES, Math.max(1, Math.round(Number(hopSamples) || frame.length)));
  if (hop >= LONG_WINDOW_SAMPLES) {
    polyHistory.set(frame.subarray(frame.length - LONG_WINDOW_SAMPLES));
    polyHistoryFilled = LONG_WINDOW_SAMPLES;
    return;
  }
  const srcStart = Math.max(0, frame.length - hop);
  const copyLen = frame.length - srcStart;
  polyHistory.copyWithin(0, copyLen);
  polyHistory.set(frame.subarray(srcStart), LONG_WINDOW_SAMPLES - copyLen);
  polyHistoryFilled = Math.min(LONG_WINDOW_SAMPLES, polyHistoryFilled + copyLen);
}

function handleFrame(payload) {
  const { frame, sampleRate, audioTime, hopSamples } = payload ?? {};
  if (!frame || !sampleRate) return;

  appendPolyHistory(frame, hopSamples);
  const rms = computeRms(frame);
  const uncalibratedPitch = detectPitchYIN(frame, sampleRate, {
    rmsThreshold,
    tuningOffsetCents: 0,
  });
  const calibratedPitch = applyCalibrationToPitch(uncalibratedPitch, calibrationOffsets, tuningOffsetCents);
  let pitch =
    clarityThreshold > 0 && calibratedPitch && calibratedPitch.confidence < clarityThreshold ? null : calibratedPitch;

  if (polyphonicEnabled) {
    const effectiveClarity = clarityThreshold > 0 ? clarityThreshold : 0.55;
    const longBuf = polyHistoryFilled >= LONG_WINDOW_SAMPLES ? polyHistory : frame;
    const shortBuf = frame.subarray(Math.max(0, frame.length - 2048));
    const isSharpOnset = prevPolyRms > 0 && rms > prevPolyRms * 1.65;
    prevPolyRms = rms;

    const rawPoly = detectPolyphonicMultiRes(longBuf, shortBuf, sampleRate, {
      rmsThreshold,
      tuningOffsetCents,
      midiOffsets: calibrationOffsets,
      harmonicWeights,
      constraintSpec: polyphonicSpec,
      expectedTargets,
      clarityThreshold: effectiveClarity,
      yinPitch: calibratedPitch,
      isSharpOnset,
    });
    const polyPitches = polyTracker.update(rawPoly, rms, { rmsThreshold });

    if (polyPitches.length > 0) {
      if (!pitch || !polyPitches.some((p) => p.midi === pitch.nearestMidi)) {
        const primary = polyPitches.reduce(
          (best, cur) => (cur.confidence > best.confidence ? cur : best),
          polyPitches[0],
        );
        pitch = {
          ...primary,
          rms,
        };
      }
      pitch.detectedPitches = polyPitches;
    } else if (polyphonicSpec?.maxVoices === 1 && pitch && pitch.confidence >= Math.max(0.88, effectiveClarity)) {
      pitch.detectedPitches = [
        {
          midi: pitch.nearestMidi,
          nearestMidi: pitch.nearestMidi,
          noteName: pitch.noteName,
          frequencyHz: pitch.frequencyHz,
          rawMidiFloat: pitch.rawMidiFloat,
          midiFloat: pitch.midiFloat,
          centsOff: pitch.centsOff,
          confidence: pitch.confidence,
        },
      ];
    } else {
      pitch = null;
    }
  }

  if (captureRawAudio) {
    const pcmChunk = frame.slice(Math.max(0, frame.length - 512));
    self.postMessage(
      {
        type: 'pitchResult',
        pitch,
        rms,
        audioTime,
        sampleRate,
        pcmChunk,
      },
      [pcmChunk.buffer],
    );
    return;
  }

  self.postMessage({
    type: 'pitchResult',
    pitch,
    rms,
    audioTime,
  });
}

self.onmessage = (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'expectedTargets') {
    expectedTargets = data.expectedTargets ?? null;
    return;
  }

  if (data.type === 'config') {
    if (data.rmsThreshold !== undefined) {
      rmsThreshold = Number(data.rmsThreshold) || 0.012;
    }
    if (data.tuningOffsetCents !== undefined) {
      tuningOffsetCents = Math.max(-100, Math.min(100, Number(data.tuningOffsetCents) || 0));
    }
    if (data.clarityThreshold !== undefined) {
      clarityThreshold = Math.max(0, Math.min(0.95, Number(data.clarityThreshold) || 0));
    }
    if (data.polyphonicEnabled !== undefined) {
      const nextPoly = Boolean(data.polyphonicEnabled);
      if (nextPoly !== polyphonicEnabled) {
        polyTracker.reset();
        prevPolyRms = 0;
      }
      polyphonicEnabled = nextPoly;
    }
    if (data.calibrationOffsets !== undefined) {
      calibrationOffsets = data.calibrationOffsets ?? null;
    }
    if (data.harmonicWeights !== undefined) {
      harmonicWeights = Array.isArray(data.harmonicWeights) ? data.harmonicWeights : null;
    }
    if (data.polyphonicSpec !== undefined) {
      const nextSpec = data.polyphonicSpec ?? null;
      if (nextSpec?.presetId !== polyphonicSpec?.presetId || nextSpec?.mode !== polyphonicSpec?.mode) {
        polyTracker.reset();
      }
      polyphonicSpec = nextSpec;
    }
    if (data.expectedTargets !== undefined) {
      expectedTargets = data.expectedTargets ?? null;
    }
    if (data.captureRawAudio !== undefined) {
      captureRawAudio = Boolean(data.captureRawAudio);
    }
    return;
  }

  if (data.type === 'attachWorkletPort' && data.port) {
    if (workletPort) {
      workletPort.onmessage = null;
      workletPort.close?.();
    }
    workletPort = data.port;
    workletPort.onmessage = (portEvent) => {
      if (portEvent.data?.type === 'audioFrame') {
        handleFrame(portEvent.data);
      }
    };
    return;
  }

  if (data.type === 'audioFrame') {
    handleFrame(data);
  }
};
