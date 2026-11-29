import { applyCalibrationToPitch } from './pitchCalibration.mjs';
import { detectPitchYIN } from './pitchDetector.mjs';
import { detectPolyphonicReeds } from './polyphonicDetector.mjs';

let rmsThreshold = 0.012;
let tuningOffsetCents = 0;
let clarityThreshold = 0;
let polyphonicEnabled = false;
let calibrationOffsets = null;
let harmonicWeights = null;
let captureRawAudio = false;
let workletPort = null;

function computeRms(buffer) {
  let sumSq = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    sumSq += buffer[i] * buffer[i];
  }
  return Math.sqrt(sumSq / Math.max(1, buffer.length));
}

function handleFrame(payload) {
  const { frame, sampleRate, audioTime } = payload ?? {};
  if (!frame || !sampleRate) return;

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
    const polyPitches = detectPolyphonicReeds(frame, sampleRate, {
      rmsThreshold,
      tuningOffsetCents,
      midiOffsets: calibrationOffsets,
      harmonicWeights,
      clarityThreshold: effectiveClarity,
      yinPitch: calibratedPitch,
    });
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
    } else if (pitch && pitch.confidence >= Math.max(0.85, effectiveClarity)) {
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
      polyphonicEnabled = Boolean(data.polyphonicEnabled);
    }
    if (data.calibrationOffsets !== undefined) {
      calibrationOffsets = data.calibrationOffsets ?? null;
    }
    if (data.harmonicWeights !== undefined) {
      harmonicWeights = Array.isArray(data.harmonicWeights) ? data.harmonicWeights : null;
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
