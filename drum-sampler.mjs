import { normalizeTrackEffects, TrackEffectChain, trackEffectsTail } from './track-effects.mjs';

const MAX_TRACKS = 8;
const MAX_SAMPLES = 64;
const VOICES_PER_TRACK = 4;
const FADE_SECONDS = 0.003;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const number = (value, fallback, min, max) => Number.isFinite(value) ? clamp(value, min, max) : fallback;
const velocity = (value) => number(value, 0, 0, 1);
const splitStep = (step) => Array.isArray(step) && step.length === 4;

function sampleBank(samples) {
  const bank = new Map();
  if (!Array.isArray(samples)) return bank;
  for (const sample of samples.slice(0, MAX_SAMPLES)) {
    const { id, sampleRate, channels } = sample ?? {};
    if (typeof id !== 'string' || !id || !Number.isInteger(sampleRate) || sampleRate < 1 || sampleRate > 384_000
        || !Array.isArray(channels) || channels.length < 1 || channels.length > 2) continue;
    const frames = channels[0]?.length;
    if (!frames || !channels.every((channel) => channel instanceof Float32Array && channel.length === frames)) continue;
    bank.set(id, sample);
  }
  return bank;
}

function trackConfig(source) {
  const pan = number(source.pan, 0, -1, 1);
  const muted = source.muted === true;
  const volume = muted ? 0 : number(source.volume, 1, 0, 1);
  return {
    id: source.id,
    sampleId: source.sampleId,
    leftGain: volume * Math.min(1, 1 - pan),
    rightGain: volume * Math.min(1, 1 + pan),
    pitch: 2 ** (number(source.tune, 0, -24, 24) / 12),
    trimStart: number(source.trimStart, 0, 0, 1),
    trimEnd: number(source.trimEnd, 1, 0, 1),
    muted,
    effects: normalizeTrackEffects(source.effects),
  };
}

function rackTracks(drums) {
  const seen = new Set();
  return (Array.isArray(drums?.tracks) ? drums.tracks : []).slice(0, MAX_TRACKS)
    .filter((track) => {
      if (typeof track?.id !== 'string' || !track.id || seen.has(track.id)) return false;
      seen.add(track.id);
      return true;
    }).map(trackConfig);
}

function stepAt(steps, trackId, index) {
  const lane = steps?.[trackId];
  return Array.isArray(lane) ? lane[index] : undefined;
}

function interpolate(channel, index, fraction) {
  const next = Math.min(index + 1, channel.length - 1);
  const sample = channel[index] + (channel[next] - channel[index]) * fraction;
  return number(sample, 0, -1, 1);
}

class DrumTrack {
  constructor(sampleRate, config) {
    this.sampleRate = sampleRate;
    this.smoothing = 1 - Math.exp(-1 / (sampleRate * 0.01));
    this.edgeFrames = Math.max(1, Math.round(sampleRate * FADE_SECONDS));
    this.hits = Array.from({ length: VOICES_PER_TRACK }, () => ({ sample: null, age: 0 }));
    this.leftGain = config.leftGain;
    this.rightGain = config.rightGain;
    this.serial = 0;
    this.setConfig(config);
  }

  setConfig(config) {
    this.config = config;
    if (config.effects.length) {
      if (this.effects) this.effects.setEffects(config.effects);
      else this.effects = new TrackEffectChain(this.sampleRate, config.effects);
    } else this.effects = null;
  }

  trigger(sample, level) {
    const { trimStart, trimEnd, pitch, muted } = this.config;
    if (!sample || !level || muted || trimEnd <= trimStart) return false;
    const frames = sample.channels[0].length;
    let hit = this.hits[0];
    for (const candidate of this.hits) {
      if (!candidate.sample) {
        hit = candidate;
        break;
      }
      if (candidate.age < hit.age) hit = candidate;
    }
    const previousLeft = hit.sample ? hit.lastLeft : 0;
    const previousRight = hit.sample ? hit.lastRight : 0;
    const position = frames * trimStart;
    const end = frames * trimEnd;
    const increment = sample.sampleRate / this.sampleRate * pitch;
    Object.assign(hit, {
      sample, level, position, end, increment, age: ++this.serial,
      elapsed: 0, lastLeft: 0, lastRight: 0, previousLeft, previousRight,
      edge: Math.min(this.edgeFrames, (end - position) / increment / 2),
      fadeStart: trimStart > 0, fadeEnd: trimEnd < 1,
    });
    return true;
  }

  reset() {
    for (const hit of this.hits) hit.sample = null;
    this.effects?.reset();
  }

  renderFrame() {
    let left = 0;
    let right = 0;
    for (const hit of this.hits) {
      if (!hit.sample) continue;
      const index = Math.floor(hit.position);
      const fraction = hit.position - index;
      const sourceLeft = hit.sample.channels[0];
      const sourceRight = hit.sample.channels[1] ?? sourceLeft;
      const fadeIn = hit.fadeStart ? Math.min(1, hit.elapsed / hit.edge) : 1;
      const fadeOut = hit.fadeEnd ? Math.min(1, (hit.end - hit.position) / hit.increment / hit.edge) : 1;
      const gain = hit.level * Math.min(fadeIn, fadeOut);
      const previous = Math.max(0, 1 - hit.elapsed / this.edgeFrames);
      hit.lastLeft = interpolate(sourceLeft, index, fraction) * gain + hit.previousLeft * previous;
      hit.lastRight = interpolate(sourceRight, index, fraction) * gain + hit.previousRight * previous;
      left += hit.lastLeft;
      right += hit.lastRight;
      hit.elapsed++;
      hit.position += hit.increment;
      if (hit.position >= hit.end) hit.sample = null;
    }
    if (this.effects?.active) {
      this.effects.process(left, right);
      left = this.effects.left;
      right = this.effects.right;
    }
    this.leftGain += (this.config.leftGain - this.leftGain) * this.smoothing;
    this.rightGain += (this.config.rightGain - this.rightGain) * this.smoothing;
    this.left = left * this.leftGain;
    this.right = right * this.rightGain;
  }
}

export class DrumSampler {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.smoothing = 1 - Math.exp(-1 / (sampleRate * 0.01));
    const fadeFrames = Math.max(2, Math.round(sampleRate * FADE_SECONDS));
    this.fadeLeft = new Float32Array(fadeFrames);
    this.fadeRight = new Float32Array(fadeFrames);
    this.fadePosition = fadeFrames;
    this.tracks = [];
    this.samples = new Map();
    this.left = 0;
    this.right = 0;
    this.master = 0;
    this.targetMaster = 0;
  }

  get active() {
    return this.tracks.length > 0 || this.fadePosition < this.fadeLeft.length;
  }

  setSamples(samples) {
    this.samples = sampleBank(samples);
  }

  setConfig(drums) {
    const tracks = rackTracks(drums);
    const previous = new Map(this.tracks.map((track) => [track.config.id, track]));
    this.targetMaster = number(drums?.master, 1, 0, 1);
    if (!this.tracks.length) this.master = this.targetMaster;
    this.tracks = tracks.map((config) => {
      const track = previous.get(config.id);
      if (!track) return new DrumTrack(this.sampleRate, config);
      track.setConfig(config);
      return track;
    });
  }

  audition(trackId, strength = 1) {
    const track = this.tracks.find((entry) => entry.config.id === trackId);
    return Boolean(track?.trigger(this.samples.get(track.config.sampleId), velocity(strength)));
  }

  beginStep(steps, index, quarter, elapsed, quarterLength) {
    let hasSplits = false;
    for (const track of this.tracks) {
      const step = stepAt(steps, track.config.id, index);
      track.split = splitStep(step);
      const sinceOnset = track.split ? elapsed - quarter * quarterLength : elapsed;
      const strength = velocity(track.split ? step[quarter] : step);
      // At a manual seek, only trigger events whose first sample has not passed.
      if (strength && sinceOnset < 1) track.trigger(this.samples.get(track.config.sampleId), strength);
      hasSplits ||= track.split;
    }
    return hasSplits;
  }

  beginQuarter(steps, index, quarter) {
    for (const track of this.tracks) {
      if (!track.split) continue;
      const step = stepAt(steps, track.config.id, index);
      const strength = splitStep(step) ? velocity(step[quarter]) : 0;
      if (strength) track.trigger(this.samples.get(track.config.sampleId), strength);
    }
  }

  mixTracks() {
    let left = 0;
    let right = 0;
    for (const track of this.tracks) {
      track.renderFrame();
      left += track.left;
      right += track.right;
    }
    this.master += (this.targetMaster - this.master) * this.smoothing;
    this.left = left * this.master;
    this.right = right * this.master;
  }

  renderFrame() {
    this.mixTracks();
    if (this.fadePosition < this.fadeLeft.length) {
      this.left += this.fadeLeft[this.fadePosition];
      this.right += this.fadeRight[this.fadePosition++];
    }
  }

  fadeOut() {
    if (!this.active) return;
    const size = this.fadeLeft.length;
    for (let frame = 0; frame < size; frame++) {
      this.mixTracks();
      const previous = this.fadePosition + frame;
      const gain = (1 + Math.cos(Math.PI * frame / (size - 1))) * 0.5;
      this.fadeLeft[frame] = (this.left + (this.fadeLeft[previous] ?? 0)) * gain;
      this.fadeRight[frame] = (this.right + (this.fadeRight[previous] ?? 0)) * gain;
    }
    this.fadePosition = 0;
    for (const track of this.tracks) track.reset();
  }
}

export function drumRenderTail(project, samples) {
  const bank = sampleBank(samples);
  const segments = Array.isArray(project?.segments) ? project.segments : [project];
  let tail = 0;
  for (const track of rackTracks(project?.drums)) {
    const sample = bank.get(track.sampleId);
    if (!sample || track.muted || track.trimEnd <= track.trimStart || !(track.leftGain || track.rightGain)) continue;
    const hasHit = segments.some((segment) => {
      const steps = segment?.drumSteps?.[track.id];
      return Array.isArray(steps) && steps.some((step) => splitStep(step) ? step.some(velocity) : velocity(step));
    });
    if (!hasHit) continue;
    const duration = sample.channels[0].length * (track.trimEnd - track.trimStart) / (sample.sampleRate * track.pitch);
    tail = Math.max(tail, duration + trackEffectsTail(track.effects));
  }
  return tail;
}
