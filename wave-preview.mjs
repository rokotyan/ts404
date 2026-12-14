import { renderWav } from './synth-core.mjs';
import { trackEffectsTail } from './track-effects.mjs';

const sampleRate = 44_100;
const peakCount = 768;
const maxNoteTail = 4.25;
const pcmOffset = 44;
const bytesPerFrame = 4;
const pcmScale = 32_768;
const rest = { note: 45, gate: false, glide: false, accent: false };

function number(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function firstNote(project, trackIndex) {
  for (const segment of project?.segments ?? [project]) {
    const voice = segment?.voices?.[trackIndex];
    for (const [step, cell] of (voice?.steps ?? []).entries()) {
      if (Array.isArray(cell?.substeps) && cell.substeps.length === 4) {
        const quarter = cell.substeps.findIndex((event) => event?.gate);
        if (quarter >= 0) return { segment, voice, event: cell.substeps[quarter], step, quarter };
      } else if (cell?.gate) {
        return { segment, voice, event: cell, step, quarter: null };
      }
    }
  }
  return null;
}

function previewTail(voice, bpm) {
  const release = number(voice.ampEnv?.release, 0.065, 0, maxNoteTail);
  const delay = voice.delay?.mix > 0
    ? number(voice.delay.seconds, number(voice.delay.time, 0.75, 0.03125, 8) * 60 / bpm, 0.01, 3.99)
    : 0;
  const reverb = Math.min(1.25, trackEffectsTail(voice.effects));
  return Math.min(maxNoteTail, Math.max(0.15, release, delay > 0 ? delay + 0.15 : 0, reverb));
}

function quarterFrames(framesPerStep, step, quarter) {
  let remaining = framesPerStep;
  for (let index = 0; index < step; index++) {
    remaining = remaining - Math.ceil(remaining) + framesPerStep;
  }
  const start = Math.ceil(remaining - framesPerStep * ((4 - quarter) / 4));
  const end = Math.ceil(remaining - framesPerStep * ((3 - quarter) / 4));
  return end - start;
}

function isolateNote({ segment, voice, event, step, quarter }, trackIndex) {
  const bpm = number(segment.bpm, 124, 1, 999);
  const note = number(event.note, 45, 0, 127);
  const tail = previewTail(voice, bpm);
  const legacyClock = segment.voices.some((track) => track.filter?.legacy);
  const framesPerStep = legacyClock ? Math.trunc(661_500 / bpm) : sampleRate * 60 / (bpm * 4);
  let frames = Math.ceil(framesPerStep);
  let gateLength = voice.gateLength;
  if (quarter !== null) {
    frames = quarterFrames(framesPerStep, step, quarter);
    const gate = number(gateLength, 0.76, 0, 1);
    // Keep time-based FX at the original BPM while using the event's shorter gate.
    // The native gate is rounded down, and the modern countdown is rounded up.
    gateLength = voice.filter?.legacy
      ? (Math.min(frames - 1, Math.floor(frames * gate)) + 0.25) / framesPerStep
      : (Math.max(1, Math.ceil(frames * gate)) - 0.25) / framesPerStep;
  }

  const voices = segment.voices.map((track, index) => index === trackIndex
    ? { ...track, gateLength, steps: [{ note, gate: true, glide: false, accent: event.accent }] }
    : { ...track, muted: true, effects: [], delay: { ...track.delay, mix: 0 }, steps: [rest] });
  const { drums: _drums, drumSteps: _drumSteps, ...synth } = segment;
  return { project: { ...synth, voices }, note, tail, frameLimit: frames + Math.round(tail * sampleRate) };
}

function waveform(buffer, { frameLimit, showLevels = false } = {}) {
  const audio = new DataView(buffer);
  const totalFrames = audio.getUint32(40, true) / bytesPerFrame;
  const frames = Math.min(totalFrames, frameLimit ?? totalFrames);
  const buckets = Math.min(frames, peakCount);
  const peaks = new Float32Array(buckets * 2);
  const levels = showLevels ? new Float32Array(peaks.length) : null;
  for (let index = 0; index < buckets; index++) {
    const first = Math.floor(index * frames / buckets);
    const end = Math.floor((index + 1) * frames / buckets);
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let squares = 0;
    for (let frame = first; frame < end; frame++) {
      const offset = pcmOffset + frame * bytesPerFrame;
      const left = audio.getInt16(offset, true);
      const right = audio.getInt16(offset + 2, true);
      min = Math.min(min, left, right);
      max = Math.max(max, left, right);
      if (levels) {
        sum += left + right;
        squares += left * left + right * right;
      }
    }
    peaks[index * 2] = min / pcmScale;
    peaks[index * 2 + 1] = max / pcmScale;
    if (levels) {
      const count = (end - first) * 2;
      const mean = sum / count;
      // Show the RMS spread around the local mean, inside the measured peaks.
      const spread = Math.sqrt(Math.max(0, squares / count - mean * mean));
      levels[index * 2] = Math.max(min, mean - spread) / pcmScale;
      levels[index * 2 + 1] = Math.min(max, mean + spread) / pcmScale;
    }
  }
  return { duration: frames / sampleRate, peaks, ...(levels && { levels }) };
}

export function renderWavePreview(project, { mode, trackIndex, drumSamples }) {
  if (mode === 'pattern') {
    const audio = renderWav(project, { sampleRate, drumSamples, includeDrumTail: false });
    return { ...waveform(audio, { showLevels: true }), note: null, step: null, quarter: null };
  }
  if (mode !== 'note') throw new RangeError('Choose a note or pattern waveform.');

  const selected = firstNote(project, trackIndex);
  if (!selected) return { duration: 0, peaks: new Float32Array(), note: null, step: null, quarter: null };

  const { project: isolated, note, tail, frameLimit } = isolateNote(selected, trackIndex);
  const buffer = renderWav(isolated, { sampleRate, tail });
  return { ...waveform(buffer, { frameLimit }), note, step: selected.step, quarter: selected.quarter };
}
