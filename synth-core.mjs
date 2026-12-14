import { EnvelopeRamp, readEnvelopeCurve } from './envelope-curve.mjs';
import { DrumSampler, drumRenderTail } from './drum-sampler.mjs';
import { LegacyDelay, LegacyVoice } from './legacy-voice.mjs';
import { normalizeTrackEffects, TrackEffectChain } from './track-effects.mjs';

const MAX_VOICES = 8;
const MAX_STEPS = 8192;
const QUARTERS_PER_STEP = 4;
const MAX_DELAY_SECONDS = 4;
const PATTERN_TRANSITION_SECONDS = 0.003;
const LEGACY_SAMPLE_RATE = 44100;
const PCM16_SCALE = 32768;
const NATIVE_TRACK_SCALE = PCM16_SCALE / 4;
const TAU = 2 * Math.PI;
const MIN_CUTOFF = 40 * 1.05 ** 15;
const LOG_CUTOFF_RANGE = 64 * Math.log(1.05);
const FILTER_UPDATE = 8;
const TABLE_303 = Float32Array.from({length: 1024}, (_, index) => (
  index < 853 ? 1 - 2 * 0.995 ** index : -1
));

const WAVES = ['saw', '303', 'square', 'sine', 'triangle', 'noise', 'custom'];
const MODES = ['mix', 'fm', 'ring', 'sync'];
const FILTERS = ['lp12', 'lp24', 'hp12', 'bp', 'bypass'];
const LFO_TARGETS = ['filter', 'cutoff', 'pitch', 'resonance', 'pulseWidth', 'amp'];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function number(value, fallback, min, max) {
  return Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

function choice(value, options, fallback) {
  return options.includes(value) ? value : fallback;
}

function nativePcm(value, master) {
  const sample = Math.imul(value, master) >> 6;
  return (sample < -PCM16_SCALE ? -32767 : Math.min(sample, 32767)) / PCM16_SCALE;
}

function frequency(note) {
  return 440 * 2 ** ((note - 69) / 12);
}

export function createVoice() {
  return {
    volume: 0.72,
    pan: 0,
    muted: false,
    steps: Array.from({length: 16}, () => ({note: 45, gate: false, glide: false, accent: false})),
    oscillators: [
      {wave: '303', tune: 0, fine: 0, level: 0.9, pulseWidth: 0.5},
      {wave: 'square', tune: -12, fine: 0, level: 0.24, pulseWidth: 0.5},
    ],
    mixMode: 'mix',
    balance: 0,
    fmAmount: 0.35,
    sync: false,
    filter: {mode: 'lp24', cutoff: 0.55, resonance: 0.6, envAmount: 0.33},
    filterEnv: {attack: 0.002, decay: 0.16, sustain: 0, release: 0.1},
    ampEnv: {attack: 0.004, decay: 0.22, sustain: 0.72, release: 0.065},
    lfo: {wave: 'sine', rate: 1.6, sync: false, amount: 0, target: 'filter'},
    drive: 0.13,
    delay: {mix: 0.12, feedback: 0.33, time: 0.75, pingPong: true},
    gateLength: 0.76,
  };
}

export function createProject() {
  const voice = createVoice();
  const notes = [33, null, 45, 43, null, 33, 36, null, 33, null, 45, 48, 43, null, 36, 31];
  voice.steps.forEach((step, index) => {
    step.gate = notes[index] !== null;
    step.note = notes[index] ?? 33;
    step.glide = index === 2 || index === 10 || index === 11;
  });
  return {bpm: 124, master: 0.8, voices: [voice]};
}

function normalizeTable(input) {
  if ((!Array.isArray(input) && !ArrayBuffer.isView(input)) || input.length < 2) return null;
  return Float32Array.from(Array.prototype.slice.call(input, 0, 4096), sample => number(sample, 0, -1, 1));
}

function normalizeOscillator(source, fallback, table) {
  const tune = number(source.tune, fallback.tune, -48, 48);
  const fine = number(source.fine, fallback.fine, -100, 100);
  return {
    wave: choice(source.wave, WAVES, fallback.wave),
    tune: tune + fine / 100,
    ratio: 2 ** ((tune + fine / 100) / 12),
    fineHz: number(source.fineHz, 0, -5000, 5000),
    phase: number(source.phase, 0, 0, 0.999999),
    level: number(source.level, fallback.level, 0, 1),
    pulseWidth: number(source.pulseWidth, fallback.pulseWidth, 0, 1),
    table: normalizeTable(source.table) ?? table,
  };
}

function normalizeEnvelope(source, fallback, sampleRate) {
  const rateRatio = LEGACY_SAMPLE_RATE / sampleRate;
  return {
    attack: Math.max(1, number(source.attack, fallback.attack, 0, 12) * sampleRate),
    attackCurve: readEnvelopeCurve(source.attackCurve),
    attackIncrement: Number.isFinite(source.attackIncrement) ? source.attackIncrement * rateRatio : null,
    decay: Math.max(1, number(source.decay, fallback.decay, 0, 12) * sampleRate),
    decayCurve: readEnvelopeCurve(source.decayCurve),
    decayMultiplier: Number.isFinite(source.decayMultiplier)
      ? clamp(source.decayMultiplier, 0, 1) ** rateRatio : null,
    sustain: number(source.sustain, fallback.sustain, 0, 1),
    hold: Number.isFinite(source.hold) ? Math.max(0, source.hold * sampleRate) : Infinity,
    release: Math.max(1, number(source.release, fallback.release, 0, 12) * sampleRate),
    releaseCurve: readEnvelopeCurve(source.releaseCurve),
    releaseMultiplier: Number.isFinite(source.releaseMultiplier)
      ? clamp(source.releaseMultiplier, 0, 0.999999) ** rateRatio : null,
  };
}

function makeDriveTable(shape, threshold) {
  if (!Number.isFinite(shape)) return null;
  return Float32Array.from({length: 1025}, (_, index) => {
    if (index === 0) return 0;
    const amplitude = index / 1024;
    const decibels = 20 * Math.log10(amplitude);
    if (shape === 1) return 10 ** (-((-decibels) ** (0.8 + 0.02 * threshold)) / 20);
    if (decibels <= -25) return amplitude;
    return 10 ** (((decibels + 25) * 0.1 * (threshold + 1) - 25) / 20);
  });
}

function normalizeVoice(source, sampleRate, bpm, tables, continuousLfo) {
  const defaults = createVoice();
  const oscillators = [0, 1].map(index => normalizeOscillator(
    source.oscillators?.[index] ?? {},
    defaults.oscillators[index],
    tables[index],
  ));
  const pan = number(source.pan, defaults.pan, -1, 1);
  const balance = number(source.balance, defaults.balance, -1, 1);
  const filter = source.filter ?? {};
  const lfo = source.lfo ?? {};
  const delay = source.delay ?? {};
  const mode = choice(source.mixMode, MODES, defaults.mixMode);
  const drive = number(source.drive, defaults.drive, 0, 1);
  const driveGain = 1 + drive * 12;
  const lfoRate = number(lfo.rate, defaults.lfo.rate, 0, 50);
  const delayBeats = number(delay.time, defaults.delay.time, 0.03125, 8);
  const delaySeconds = number(delay.seconds, delayBeats * 60 / bpm, 0.01, MAX_DELAY_SECONDS - 0.01);
  const delayPan = number(delay.pan, 0, -1, 1);
  const steps = Array.isArray(source.steps) && source.steps.length ? source.steps : defaults.steps;
  const legacy = Boolean(filter.legacy);
  const cutoff = number(filter.cutoff, defaults.filter.cutoff, 0, 1);
  const cutoffHz = number(filter.cutoffHz, MIN_CUTOFF * Math.exp(LOG_CUTOFF_RANGE * cutoff), 10, 20000);
  const cutoffPosition = Math.log(cutoffHz / MIN_CUTOFF) / LOG_CUTOFF_RANGE;
  const driveMix = number(source.driveMix, 0, 0, 1);
  const resonance = number(filter.resonance, defaults.filter.resonance, 0, 1);
  const lfoAmount = number(lfo.amount, defaults.lfo.amount, -1, 1);
  const fmAmount = mode === 'fm' ? number(source.fmAmount, defaults.fmAmount, 0, 1) : 0;
  const ringAmount = number(source.ringAmount, mode === 'ring' ? 1 : 0, 0, 1);
  const volume = number(source.volume, defaults.volume, 0, 1);
  const delayMix = number(delay.mix, defaults.delay.mix, 0, 1);
  const delayFeedback = number(delay.feedback, defaults.delay.feedback, 0, 0.92);

  return {
    steps: steps.length <= MAX_STEPS ? steps : steps.slice(0, MAX_STEPS),
    effects: normalizeTrackEffects(source.effects),
    volume,
    muted: Boolean(source.muted),
    continuousLfo,
    respectInitialGate: Boolean(source.respectInitialGate),
    followPitchOnRests: source.followPitchOnRests !== false,
    leftPan: Math.cos((pan + 1) * Math.PI / 4),
    rightPan: Math.sin((pan + 1) * Math.PI / 4),
    osc1: oscillators[0],
    osc2: oscillators[1],
    mix1: oscillators[0].level * Math.min(1, 1 - balance),
    mix2: oscillators[1].level * Math.min(1, 1 + balance),
    mode,
    fmDepth: fmAmount * 7,
    ringAmount,
    sync: Boolean(source.sync) || mode === 'sync',
    filterMode: choice(filter.mode, FILTERS, defaults.filter.mode),
    cutoff: cutoffPosition,
    resonance,
    filterAmount: Number.isFinite(filter.envOctaves)
      ? clamp(filter.envOctaves, -5, 5) * Math.LN2 / LOG_CUTOFF_RANGE
      : number(filter.envAmount, defaults.filter.envAmount, -1, 1),
    filterEnv: normalizeEnvelope(source.filterEnv ?? {}, defaults.filterEnv, sampleRate),
    ampEnv: normalizeEnvelope(source.ampEnv ?? {}, defaults.ampEnv, sampleRate),
    lfoWave: choice(lfo.wave, WAVES, defaults.lfo.wave),
    lfoDelta: lfoRate * (lfo.sync ? bpm / 60 : 1) / sampleRate,
    lfoAmount,
    lfoTarget: choice(lfo.target, LFO_TARGETS, defaults.lfo.target),
    driveGain,
    driveScale: drive > 0 ? 1 / Math.tanh(driveGain) : 1,
    driveMix,
    driveTable: !legacy && driveMix > 0 ? makeDriveTable(source.driveCurve, number(source.driveThreshold, 0, 0, 9)) : null,
    delayMix,
    delayFeedback,
    delayFrames: clamp(legacy ? Math.floor(delaySeconds * sampleRate) : Math.round(delaySeconds * sampleRate),
      1, Math.round(MAX_DELAY_SECONDS * sampleRate) - 1),
    delayLeftPan: Math.min(1, 1 - delayPan),
    delayRightPan: Math.min(1, 1 + delayPan),
    pingPong: delay.pingPong ?? defaults.delay.pingPong,
    gateLength: number(source.gateLength, defaults.gateLength, 0, 1),
    legacySettings: legacy ? {
      balance: Math.round((1 - balance) * 128),
      volume: Math.round(volume * 128),
      fmAmount: Math.round(fmAmount * 256),
      ringAmount: Math.round(ringAmount * 256),
      cutoff: Math.round(1 + cutoff * 16383),
      resonance: Math.round((1 - resonance) * 32767),
      envAmount: Number.isFinite(filter.envOctaves)
        ? Math.round(filter.envOctaves * 512 / Math.log2(1.05))
        : Math.round(number(filter.envAmount, defaults.filter.envAmount, -1, 1) * 31500 + 500),
      lfoAmount: Math.round(lfoAmount * 256),
      driveShape: source.driveCurve === 1 ? 1 : 2,
      driveMix: Math.round(driveMix * 128),
      driveThreshold: Math.round(number(source.driveThreshold, 0, 0, 9)),
      leftPan: Math.min(1, 1 - pan),
      rightPan: Math.min(1, 1 + pan),
      cutDelayAtZeroLevel: source.cutDelayAtZeroLevel === true,
      delaySend: Math.round(delayMix * 128),
      delayFeedback: Math.round(delayFeedback * 128),
      delayLeftGain: 64 - Math.max(0, Math.round(delayPan * 64)),
      delayRightGain: 64 + Math.min(0, Math.round(delayPan * 64)),
    } : null,
  };
}

function normalizeProject(project, sampleRate, continuousLfo = project?.continuousLfo === true) {
  const bpm = number(project?.bpm, 124, 1, 999);
  const table = normalizeTable(project?.wavetable);
  const tables = [0, 1].map(index => normalizeTable(project?.wavetables?.[index]) ?? table);
  const sources = Array.isArray(project?.voices) ? project.voices : [];
  const voices = sources.slice(0, MAX_VOICES).map(source => normalizeVoice(source ?? {}, sampleRate, bpm, tables, continuousLfo));
  const drumSteps = project?.drumSteps;
  const drumStepCount = Object.values(drumSteps ?? {}).reduce((total, lane) => (
    Array.isArray(lane) ? Math.max(total, Math.min(lane.length, MAX_STEPS)) : total
  ), 0);

  return {
    bpm,
    master: number(project?.master ?? project?.masterVolume, 0.8, 0, 1),
    voices,
    drumSteps,
    hasLegacyVoices: voices.some((voice) => voice.legacySettings),
    hasSubsteps: voices.some((voice) => voice.steps.some(substepsOf)),
    modernVoiceCount: voices.filter((voice) => !voice.legacySettings).length,
    steps: Math.max(1, drumStepCount, ...voices.map(voice => voice.steps.length)),
  };
}

function stepLength(project, sampleRate) {
  return project.hasLegacyVoices
    ? Math.trunc(661_500 / project.bpm) * sampleRate / LEGACY_SAMPLE_RATE
    : sampleRate * 60 / (project.bpm * 4);
}

function sameOscillatorRouting(before, after) {
  if (before.wave !== after.wave || before.phase !== after.phase) return false;
  if (before.wave !== 'custom' || before.table === after.table) return true;
  return before.table && after.table && before.table.length === after.table.length
    && before.table.every((sample, index) => sample === after.table[index]);
}

function delayRouting(voice) {
  const send = voice.legacySettings?.delaySend ?? voice.delayMix;
  return send > 0 ? `${voice.delayFrames}:${voice.pingPong}` : null;
}

function legacyDelayGroups(voices) {
  const groups = new Map();
  return voices.map((voice, index) => {
    if (!voice.legacySettings?.delaySend) return null;
    const key = LegacyDelay.key(voice);
    if (!groups.has(key)) groups.set(key, index);
    return groups.get(key);
  });
}

function canContinuePatch(before, after) {
  if (before.voices.length !== after.voices.length) return false;
  const beforeDelayGroups = legacyDelayGroups(before.voices);
  const afterDelayGroups = legacyDelayGroups(after.voices);
  return before.voices.every((voice, index) => {
    const next = after.voices[index];
    if (Boolean(voice.legacySettings) !== Boolean(next.legacySettings) || voice.filterMode !== next.filterMode
        || voice.mode !== next.mode || voice.sync !== next.sync || delayRouting(voice) !== delayRouting(next)
        || beforeDelayGroups[index] !== afterDelayGroups[index]
        || !sameOscillatorRouting(voice.osc1, next.osc1) || !sameOscillatorRouting(voice.osc2, next.osc2)) return false;
    const inserts = voice.effects.filter((effect) => effect.enabled);
    const nextInserts = next.effects.filter((effect) => effect.enabled);
    return inserts.length === nextInserts.length && inserts.every((effect, index) => effect.type === nextInserts[index].type);
  });
}

function substepsOf(step) {
  return Array.isArray(step?.substeps) && step.substeps.length === QUARTERS_PER_STEP
    ? step.substeps : undefined;
}

function beginVoiceEvent(voice, position, quarter, frames, substeps, previousEvent, elapsedFrames = 0) {
  const { steps } = voice.config;
  const index = position % steps.length;
  const previousStep = steps[(index + steps.length - 1) % steps.length];
  const nextStep = steps[(index + 1) % steps.length];
  const step = substeps ? substeps[quarter] : steps[index];
  const previous = substeps && quarter > 0
    ? substeps[quarter - 1] : previousEvent ?? substepsOf(previousStep)?.[QUARTERS_PER_STEP - 1] ?? previousStep;
  const next = substeps && quarter < QUARTERS_PER_STEP - 1
    ? substeps[quarter + 1] : substepsOf(nextStep)?.[0] ?? nextStep;
  voice.beginEvent(step, previous, next, frames, false, elapsedFrames);
}

class Envelope {
  value = 0;
  stage = 'idle';
  delta = 0;
  sustain = 0;
  hold = Infinity;
  ramp = new EnvelopeRamp();

  trigger(config) {
    this.stage = 'attack';
    this.delta = (1 - this.value) / config.attack;
    this.ramp.start(this.value, 1, config.attack, config.attackCurve);
  }

  release(config) {
    if (this.stage !== 'idle' && this.stage !== 'release') {
      this.stage = 'release';
      this.delta = this.value / config.release;
      this.ramp.start(this.value, 0, config.release, config.releaseCurve);
    }
  }

  tick(config) {
    const shaped = this.ramp.remaining > 0;
    switch (this.stage) {
      case 'attack':
        this.value = shaped ? this.ramp.tick() : this.value + this.delta;
        if (shaped ? this.ramp.remaining === 0 : this.value >= 1 - 1e-12) {
          this.value = 1;
          this.stage = 'decay';
          this.sustain = config.sustain;
          this.delta = (1 - this.sustain) / config.decay;
          this.ramp.start(this.value, this.sustain, config.decay, config.decayCurve);
        }
        break;
      case 'decay':
        this.value = shaped ? this.ramp.tick() : config.decayMultiplier === null
          ? this.value - this.delta : this.value * config.decayMultiplier;
        if (shaped ? this.ramp.remaining === 0 : this.value <= this.sustain + 1e-8) {
          this.value = this.sustain;
          this.stage = 'sustain';
          this.hold = config.hold;
        }
        break;
      case 'sustain':
        this.value += (config.sustain - this.value) * 0.01;
        if (--this.hold <= 0) this.release(config);
        break;
      case 'release':
        this.value = shaped ? this.ramp.tick() : config.releaseMultiplier === null
          ? this.value - this.delta : this.value * config.releaseMultiplier;
        if (shaped ? this.ramp.remaining === 0 : this.value <= 1e-5) {
          this.value = 0;
          this.stage = 'idle';
        }
        break;
    }
    return this.value;
  }
}

function phaseCorrection(phase, delta) {
  if (phase < delta) {
    const position = phase / delta;
    return position + position - position * position - 1;
  }
  if (phase > 1 - delta) {
    const position = (phase - 1) / delta;
    return position * position + position + position + 1;
  }
  return 0;
}

function sampleWave(wave, phase, delta, width, table, noise) {
  switch (wave) {
    case 'square': {
      const edge = phase - width;
      return (edge < 0 ? 1 : -1) + phaseCorrection(phase, delta)
        - phaseCorrection(edge < 0 ? edge + 1 : edge, delta);
    }
    case 'sine':
      return Math.sin(TAU * phase);
    case 'triangle':
      return 1 - 4 * Math.abs(phase - 0.5);
    case 'noise':
      return noise;
    case 'custom': {
      if (!table) return Math.sin(TAU * phase);
      const position = phase * table.length;
      const index = Math.floor(position);
      return table[index] + (table[(index + 1) % table.length] - table[index]) * (position - index);
    }
    case '303':
      return TABLE_303[Math.floor(phase * 1024)];
    default:
      return 1 - 2 * phase + phaseCorrection(phase, delta);
  }
}

class FilterStage {
  integral1 = 0;
  integral2 = 0;
  a1 = 1;
  a2 = 0;
  a3 = 0;
  damping = 1;

  setCoefficients(cutoff, damping, sampleRate) {
    const frequency = clamp(cutoff, 0.5, sampleRate * 0.44);
    const g = Math.tan(Math.PI * frequency / sampleRate);
    this.damping = damping;
    this.a1 = 1 / (1 + g * (g + this.damping));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  tick(input, mode) {
    const difference = input - this.integral2;
    const band = this.a1 * this.integral1 + this.a2 * difference;
    const low = this.integral2 + this.a2 * this.integral1 + this.a3 * difference;
    this.integral1 = 2 * band - this.integral1;
    this.integral2 = 2 * low - this.integral2;

    if (mode === 'hp12') return input - this.damping * band - low;
    if (mode === 'bp') return band * this.damping;
    return low;
  }
}

class Voice {
  constructor(config, sampleRate, index) {
    this.sampleRate = sampleRate;
    this.seed = (0x4f1bbcdc + 0x9e3779b9 * index) >>> 0;
    this.setConfig(config);
    this.reset();
  }

  get lfoPhaseInCycles() {
    return this.lfoPhase;
  }

  set lfoPhaseInCycles(phase) {
    this.lfoPhase = phase;
  }

  reset() {
    const config = this.config;
    this.noise = this.seed;
    this.amp = new Envelope();
    this.filterEnv = new Envelope();
    this.filter1 = new FilterStage();
    this.filter2 = new FilterStage();
    this.phase1 = config.osc1.phase;
    this.phase2 = config.osc2.phase;
    this.lfoPhase = 0;
    this.filterCountdown = 0;
    this.smoothCutoff = config.cutoff;
    this.smoothVolume = config.muted ? 0 : config.volume;
    this.pitch = frequency(45);
    this.targetPitch = this.pitch;
    this.pitchDelta = 0;
    this.gateCountdown = 0;
    this.slideToGate = false;
    this.accent = false;
    this.delayIndex = 0;
    this.delayLeft?.fill(0);
    this.delayRight?.fill(0);
    this.left = 0;
    this.right = 0;
  }

  setConfig(config) {
    this.config = config;
    if (config.delayMix > 0 && (!this.delayLeft || config.delayFrames >= this.delayLeft.length)) {
      const frames = 2 ** Math.ceil(Math.log2(config.delayFrames + 1));
      const left = new Float32Array(frames);
      const right = new Float32Array(frames);
      if (this.delayLeft) {
        const offset = this.delayIndex;
        const previousSize = this.delayLeft.length;
        left.set(this.delayLeft.subarray(offset));
        left.set(this.delayLeft.subarray(0, offset), previousSize - offset);
        right.set(this.delayRight.subarray(offset));
        right.set(this.delayRight.subarray(0, offset), previousSize - offset);
        this.delayIndex = previousSize;
      }
      this.delayLeft = left;
      this.delayRight = right;
    }
  }

  beginStep(position, frames) {
    const { steps } = this.config;
    const index = position % steps.length;
    this.beginEvent(steps[index], undefined, steps[(index + 1) % steps.length], frames);
  }

  beginEvent(step, _previous, next, frames, held = false, elapsedFrames = 0) {
    const config = this.config;
    const continues = this.slideToGate;
    this.slideToGate = Boolean(step?.gate && step.glide && next?.gate);
    this.gateCountdown = 0;
    this.pitchDelta = 0;

    const gateFrames = held || step?.glide ? Infinity : Math.max(1, frames * config.gateLength);
    if (!step?.gate || elapsedFrames >= gateFrames) {
      this.release();
      return;
    }

    this.pitch = frequency(number(step.note, 45, 0, 127));
    this.targetPitch = this.pitch;
    if (step.glide) {
      this.targetPitch = frequency(number(step.glideTo ?? next?.note, 45, 0, 127));
      this.pitchDelta = (this.targetPitch - this.pitch) / frames;
      this.pitch += this.pitchDelta * elapsedFrames;
    }
    this.accent = step.accent;
    if (!continues) {
      this.amp.trigger(config.ampEnv);
      this.filterEnv.trigger(config.filterEnv);
    }
    this.gateCountdown = gateFrames - elapsedFrames;
  }

  release() {
    this.gateCountdown = 0;
    this.slideToGate = false;
    this.amp.release(this.config.ampEnv);
    this.filterEnv.release(this.config.filterEnv);
  }

  randomSample() {
    let next = this.noise;
    next ^= next << 13;
    next ^= next >>> 17;
    next ^= next << 5;
    this.noise = next >>> 0;
    return this.noise / 0x80000000 - 1;
  }

  tick() {
    const config = this.config;
    if (this.gateCountdown > 0 && --this.gateCountdown <= 0) this.release();
    const amp = this.amp.tick(config.ampEnv);
    const filterEnv = this.filterEnv.tick(config.filterEnv);
    const lfo = config.lfoAmount === 0 ? 0 : config.lfoAmount * sampleWave(
      config.lfoWave, this.lfoPhase, config.lfoDelta, 0.5, null, 0,
    );
    this.lfoPhase += config.lfoDelta;
    if (this.lfoPhase >= 1) this.lfoPhase -= Math.floor(this.lfoPhase);
    let input = 0;

    if (amp > 0) {
      input = this.synth(config, lfo, filterEnv) * amp;
      if (config.lfoTarget === 'amp') input *= 1 - Math.max(0, lfo);
      if (this.accent) input *= 1.2;
      if (config.driveTable) {
        const position = clamp(Math.abs(input), 0, 1) * 1024;
        const index = Math.min(1023, Math.floor(position));
        const left = config.driveTable[index];
        const right = config.driveTable[index + 1];
        const driven = Math.sign(input) * (left + (right - left) * (position - index));
        input += (driven - input) * config.driveMix;
      } else if (config.driveGain > 1) {
        input = Math.tanh(input * config.driveGain) * config.driveScale;
      }
    }

    const targetVolume = config.muted ? 0 : config.volume;
    this.smoothVolume += (targetVolume - this.smoothVolume) * 0.015;
    let left = input * config.leftPan;
    let right = input * config.rightPan;

    if (config.delayMix > 0) {
      const delaySize = this.delayLeft.length;
      const readIndex = (this.delayIndex + delaySize - config.delayFrames) % delaySize;
      const wetLeft = this.delayLeft[readIndex];
      const wetRight = this.delayRight[readIndex];
      if (config.pingPong) {
        this.delayLeft[this.delayIndex] = wetRight * config.delayFeedback;
        this.delayRight[this.delayIndex] = (left + right) * 0.65 + wetLeft * config.delayFeedback;
      } else {
        this.delayLeft[this.delayIndex] = left + wetLeft * config.delayFeedback;
        this.delayRight[this.delayIndex] = right + wetRight * config.delayFeedback;
      }
      if (++this.delayIndex === delaySize) this.delayIndex = 0;
      left += wetLeft * config.delayMix * config.delayLeftPan;
      right += wetRight * config.delayMix * config.delayRightPan;
    }

    this.left = left * this.smoothVolume;
    this.right = right * this.smoothVolume;
  }

  synth(config, lfo, filterEnv) {
    const pitchBend = config.lfoTarget === 'pitch' && lfo !== 0 ? 2 ** lfo : 1;
    const pitch = this.pitch * pitchBend;
    const delta1 = clamp((pitch * config.osc1.ratio + config.osc1.fineHz) / this.sampleRate, 0.000001, 0.45);
    const delta2 = clamp((pitch * config.osc2.ratio + config.osc2.fineHz) / this.sampleRate, 0.000001, 0.45);
    const pulseOffset = config.lfoTarget === 'pulseWidth' ? lfo * 0.4 : 0;
    const noise = config.osc1.wave === 'noise' || config.osc2.wave === 'noise' ? this.randomSample() : 0;
    const second = sampleWave(config.osc2.wave, this.phase2, delta2,
      clamp(config.osc2.pulseWidth + pulseOffset, 0.01, 0.99), config.osc2.table, noise);
    const first = sampleWave(config.osc1.wave, this.phase1, delta1,
      clamp(config.osc1.pulseWidth + pulseOffset, 0.01, 0.99), config.osc1.table, noise);

    const carrierDelta = delta1 * (1 + second * config.fmDepth * config.osc2.level);
    this.phase1 += carrierDelta;
    this.phase2 += delta2;
    if (this.phase1 >= 1 || this.phase1 < 0) {
      this.phase1 -= Math.floor(this.phase1);
      if (config.sync) this.phase2 = config.osc2.phase;
    }
    if (this.phase2 >= 1) this.phase2 -= 1;
    if (this.pitchDelta > 0) this.pitch = Math.min(this.targetPitch, this.pitch + this.pitchDelta);
    if (this.pitchDelta < 0) this.pitch = Math.max(this.targetPitch, this.pitch + this.pitchDelta);

    let input = first * config.mix1 + second * config.mix2;
    if (config.mode === 'fm') input = first * config.osc1.level;
    else input /= Math.max(1, config.mix1 + config.mix2);
    if (config.ringAmount > 0) {
      const ring = first * second * config.osc1.level * config.osc2.level;
      input += (ring - input) * config.ringAmount;
    }

    if (config.filterMode === 'bypass') return input;
    if (--this.filterCountdown <= 0) {
      this.filterCountdown = FILTER_UPDATE;
      const cutoffLfo = config.lfoTarget === 'filter' || config.lfoTarget === 'cutoff' ? lfo * 0.46 : 0;
      const resonanceLfo = config.lfoTarget === 'resonance' ? lfo * 0.7 : 0;
      this.smoothCutoff += (config.cutoff - this.smoothCutoff) * 0.12;
      const cutoffPosition = clamp(this.smoothCutoff + filterEnv * config.filterAmount
        + cutoffLfo + (this.accent ? 0.08 : 0), -0.22, 1.35);
      const cutoff = MIN_CUTOFF * Math.exp(LOG_CUTOFF_RANGE * cutoffPosition);
      const resonance = clamp(config.resonance + resonanceLfo, 0, 1);
      const damping = 1.92 - 1.72 * resonance;
      this.filter1.setCoefficients(cutoff, damping, this.sampleRate);
      if (config.filterMode === 'lp24') {
        this.filter2.setCoefficients(cutoff, 1.23, this.sampleRate);
      }
    }
    const filtered = this.filter1.tick(input, config.filterMode);
    if (config.filterMode === 'lp24') return this.filter2.tick(filtered, 'lp12');
    return filtered;
  }
}

export class SynthEngine {
  step = -1;
  quarter = -1;
  cycle = 0;
  playing = false;
  samplesToStep = 0;
  activeSubsteps = [];
  hasActiveSubsteps = false;

  constructor(sampleRate, project = createProject()) {
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384000) {
      throw new RangeError('Sample rate must be between 8000 Hz and 384000 Hz.');
    }
    this.sampleRate = sampleRate;
    this.voices = [];
    this.setProject(project, {reset: true});
  }

  setProject(project, options) {
    this.setNormalizedProject(normalizeProject(project, this.sampleRate), options);
  }

  holdNote(trackIndex, note) {
    this.voices[trackIndex]?.beginEvent({note, gate: true}, undefined, undefined, this.samplesPerStep, true);
  }

  setNormalizedProject(normalized, {reset = false, continuePatch = false} = {}) {
    const previousStepLength = this.samplesPerStep;
    this.project = normalized;
    this.samplesPerStep = stepLength(normalized, this.sampleRate);
    this.steps = normalized.steps;
    this.voices = normalized.voices.map((config, index) => {
      const existing = reset ? null : this.voices[index];
      const VoiceType = config.legacySettings ? LegacyVoice : Voice;
      if (!(existing instanceof VoiceType)) return new VoiceType(config, this.sampleRate, index);
      existing.setConfig(config);
      return existing;
    });
    this.trackEffects = normalized.voices.map((config, index) => {
      if (!config.effects.length) return null;
      const existing = reset ? null : this.trackEffects?.[index];
      if (!existing) return new TrackEffectChain(this.sampleRate, config.effects);
      existing.setEffects(config.effects, {reusePositions: continuePatch});
      return existing;
    });

    const delays = new Map();
    for (const voice of this.voices) {
      const { config } = voice;
      if (!config.legacySettings) continue;
      const previousDelay = voice.delay;
      voice.delay = null;
      if (!config.legacySettings.delaySend) continue;
      const key = LegacyDelay.key(config);
      const existing = continuePatch ? previousDelay : this.legacyDelays?.get(key);
      const delay = delays.get(key) ?? (reset ? undefined : existing) ?? new LegacyDelay(config);
      if (continuePatch) delay.setConfig(config);
      voice.delay = delay;
      delays.set(key, delay);
    }
    this.legacyDelays = delays;

    if (reset) {
      this.samplesToStep = 0;
      this.step = -1;
      this.quarter = -1;
      this.cycle = 0;
    } else if (previousStepLength && this.samplesToStep > 0) {
      this.samplesToStep *= this.samplesPerStep / previousStepLength;
    }
  }

  start() {
    if (this.playing) return;
    for (const voice of this.voices) voice.reset();
    for (const chain of this.trackEffects) chain?.reset();
    for (const delay of this.legacyDelays.values()) delay.reset();
    this.step = -1;
    this.quarter = -1;
    this.cycle = 0;
    this.samplesToStep = 0;
    this.playing = true;
  }

  stop() {
    this.playing = false;
    this.step = -1;
    this.quarter = -1;
    this.cycle = 0;
    this.samplesToStep = 0;
    for (const voice of this.voices) voice.release();
  }

  quarterEnd() {
    return this.samplesPerStep * ((QUARTERS_PER_STEP - 1 - this.quarter) / QUARTERS_PER_STEP);
  }

  beginBaseStep(previousEvents, elapsed = 0) {
    const quarterLength = this.samplesPerStep / QUARTERS_PER_STEP;
    this.quarter = Math.min(QUARTERS_PER_STEP - 1, Math.floor(elapsed / quarterLength));
    this.hasActiveSubsteps = this.drumSampler?.beginStep(this.project.drumSteps, this.step, this.quarter, elapsed, quarterLength) ?? false;
    this.activeSubsteps.length = 0;
    if (!this.project.hasSubsteps && !previousEvents && elapsed === 0) {
      for (const voice of this.voices) voice.beginStep(this.step, this.samplesPerStep);
      return;
    }

    // Subtract the next boundary from the remaining base frames, including fractional carry.
    const elapsedInQuarter = Math.max(0, Math.floor(elapsed - this.quarter * quarterLength));
    const frames = elapsedInQuarter + Math.ceil(this.samplesToStep - this.quarterEnd());
    for (let index = 0; index < this.voices.length; index++) {
      const voice = this.voices[index];
      const { steps } = voice.config;
      const substeps = substepsOf(steps[this.step % steps.length]);
      if (substeps) {
        this.activeSubsteps[index] = substeps;
        this.hasActiveSubsteps = true;
      }
      const previous = previousEvents?.[index];
      if (previous && voice instanceof Voice) voice.slideToGate = Boolean(previous.gate && previous.glide);
      beginVoiceEvent(voice, this.step, this.quarter, substeps ? frames : this.samplesPerStep,
        substeps, previous, substeps ? elapsedInQuarter : Math.floor(elapsed));
    }
    if (!this.hasActiveSubsteps) this.quarter = 0;
  }

  beginNextQuarter() {
    this.quarter++;
    this.drumSampler?.beginQuarter(this.project.drumSteps, this.step, this.quarter);
    const frames = Math.ceil(this.samplesToStep - this.quarterEnd());
    for (let index = 0; index < this.activeSubsteps.length && index < this.voices.length; index++) {
      if (!this.activeSubsteps[index]) continue;
      const voice = this.voices[index];
      const { steps } = voice.config;
      // Read live notes at the boundary. Adding or removing a split takes effect on the next step visit.
      const substeps = substepsOf(steps[this.step % steps.length]) ?? this.activeSubsteps[index];
      this.activeSubsteps[index] = substeps;
      beginVoiceEvent(voice, this.step, this.quarter, frames, substeps);
    }
  }

  render(left, right, mixFrame) {
    const level = this.project.master * 0.75 / Math.sqrt(Math.max(1, this.project.modernVoiceCount));
    const nativeMaster = Math.round(this.project.master * 256);

    for (let frame = 0; frame < left.length; frame++) {
      if (this.playing) {
        if (this.samplesToStep <= 0) {
          this.samplesToStep += this.samplesPerStep;
          if (++this.step >= this.steps) {
            this.step = 0;
            this.cycle++;
          }
          this.beginBaseStep();
        } else if (this.hasActiveSubsteps && this.quarter < QUARTERS_PER_STEP - 1
            && this.samplesToStep <= this.quarterEnd()) {
          this.beginNextQuarter();
        }
        this.samplesToStep--;
      }

      let leftSample = 0;
      let rightSample = 0;
      let nativeLeft = 0;
      let nativeRight = 0;
      for (let index = 0; index < this.voices.length; index++) {
        const voice = this.voices[index];
        voice.tick();
        const legacy = voice.config.legacySettings;
        const chain = this.trackEffects[index];
        let trackLeft = voice.left;
        let trackRight = voice.right;
        if (chain?.active) {
          // Legacy voices reach the mixer as integers. Keep that path exact for bypassed inserts.
          const scale = legacy ? NATIVE_TRACK_SCALE : 1;
          const muted = voice.config.muted;
          chain.process(muted ? 0 : trackLeft / scale, muted ? 0 : trackRight / scale);
          trackLeft = muted ? 0 : legacy ? Math.round(chain.left * scale) : chain.left;
          trackRight = muted ? 0 : legacy ? Math.round(chain.right * scale) : chain.right;
        }
        if (legacy) {
          nativeLeft += trackLeft;
          nativeRight += trackRight;
        } else {
          leftSample += trackLeft;
          rightSample += trackRight;
        }
      }
      for (const delay of this.legacyDelays.values()) {
        delay.tick();
        nativeLeft += delay.wetLeft;
        nativeRight += delay.wetRight;
      }
      const leftOutput = leftSample * level + nativePcm(nativeLeft, nativeMaster);
      const rightOutput = rightSample * level + nativePcm(nativeRight, nativeMaster);
      if (right) {
        left[frame] = clamp(leftOutput, -1, 1);
        right[frame] = clamp(rightOutput, -1, 1);
      } else {
        left[frame] = clamp((leftOutput + rightOutput) * 0.5, -1, 1);
      }
      mixFrame?.(left, right, frame, leftOutput, rightOutput);
    }
  }
}

class PlaybackEngine {
  constructor(sampleRate, project) {
    this.engine = new SynthEngine(sampleRate, {voices: []});
    this.drumSampler = new DrumSampler(sampleRate);
    this.engine.drumSampler = this.drumSampler;
    this.mixDrumFrame = this.mixDrumFrame.bind(this);
    const transitionFrames = Math.round(sampleRate * PATTERN_TRANSITION_SECONDS);
    this.outgoingLeft = new Float32Array(transitionFrames);
    this.outgoingRight = new Float32Array(transitionFrames);
    this.transitionMix = Float32Array.from({length: transitionFrames}, (_, frame) => (
      (1 - Math.cos(Math.PI * frame / (transitionFrames - 1))) * 0.5
    ));
    this.setProject(project, {reset: true});
  }

  get step() {
    return this.engine.step < 0 ? -1 : this.segments[this.segment].offset + this.engine.step;
  }

  get quarter() {
    return this.engine.quarter;
  }

  get secondsPerStep() {
    return this.engine.samplesPerStep / this.engine.sampleRate;
  }

  get secondsInStep() {
    if (this.engine.step < 0) return 0;
    const {samplesPerStep, samplesToStep, sampleRate} = this.engine;
    return clamp(samplesPerStep - samplesToStep, 0, samplesPerStep) / sampleRate;
  }

  get cycle() {
    return this.segments.length === 1 ? this.engine.cycle : this.sequenceCycle;
  }

  get playing() {
    return this.engine.playing;
  }

  get voices() {
    return this.engine.voices;
  }

  setDrumSamples(samples) {
    this.drumSampler.setSamples(samples);
  }

  auditionDrum(trackId, velocity) {
    return this.drumSampler.audition(trackId, velocity);
  }

  setProject(project, {reset = false, keepPosition = false} = {}) {
    const sources = Array.isArray(project?.segments) ? project.segments : [project];
    const continuousLfo = project?.continuousLfo === true;
    let offset = 0;
    let frames = 0;
    const segments = sources.map((source) => {
      const settings = normalizeProject(source, this.engine.sampleRate, continuousLfo);
      const length = stepLength(settings, this.engine.sampleRate) * settings.steps;
      const entry = {settings, offset, length};
      offset += settings.steps;
      frames += length;
      return entry;
    });
    if (!segments.length || offset > MAX_STEPS) {
      throw new RangeError('Choose a sequence with between 1 and 8192 steps.');
    }
    if (project?.continueCompatiblePatches === true && segments.length > 1) {
      segments.forEach((entry, index) => {
        const previous = segments[(index + segments.length - 1) % segments.length];
        entry.continuesPrevious = canContinuePatch(previous.settings, entry.settings);
      });
    }

    const previous = this.segments;
    const stable = previous?.length === segments.length && (
      segments.length === 1 || previous.every((entry, index) => entry.settings.steps === segments[index].settings.steps)
    );
    const position = this.step;
    const cursor = keepPosition && this.playing && this.steps === offset ? this.playbackCursor() : null;
    const regroup = !cursor && !reset && !stable && this.playing && position >= 0 && this.steps === offset;
    const restart = reset || (!stable && !regroup);
    if (regroup) {
      // A live edit can split or join patches without changing the current sequencer step.
      const cycle = this.cycle;
      this.segment = segments.findLastIndex((entry) => entry.offset <= position);
      this.engine.step = position - segments[this.segment].offset;
      this.sequenceCycle = cycle;
      this.engine.cycle = cycle;
    }
    this.segments = segments;
    this.continuousLfo = continuousLfo;
    this.steps = offset;
    this.framesPerCycle = frames;
    if (cursor || restart) this.drumSampler.fadeOut();
    this.drumSampler.setConfig(project?.drums);
    if (cursor) {
      this.moveToStep(cursor.step, cursor.progress, cursor.cycle);
      return;
    }
    if (restart) {
      this.segment = 0;
      this.sequenceCycle = 0;
      this.transitionFrame = this.outgoingLeft.length;
    }
    const active = segments[this.segment];
    this.engine.setNormalizedProject(active.settings, {reset: restart});
    this.remaining = this.engine.samplesToStep + (active.settings.steps - this.engine.step - 1) * this.engine.samplesPerStep;
  }

  start() {
    if (this.playing) return;
    const first = this.segments[0];
    if (this.segment !== 0) this.engine.setNormalizedProject(first.settings);
    this.segment = 0;
    this.sequenceCycle = 0;
    this.transitionFrame = this.outgoingLeft.length;
    this.engine.start();
    this.remaining = first.length;
  }

  stop({preserveDrumTail = false} = {}) {
    this.engine.stop();
    if (!preserveDrumTail) this.drumSampler.fadeOut();
    this.sequenceCycle = 0;
  }

  advance() {
    // Keep fractional frames from the finished segment on the sample clock.
    const next = (this.segment + 1) % this.segments.length;
    if (next === 0) this.sequenceCycle++;
    if (this.segments[next].continuesPrevious) this.continueTo(next, this.remaining);
    else this.transitionTo(next, 0, this.remaining);
  }

  continueTo(segment, carry) {
    const previousEvents = this.engine.voices.map((voice, index) => {
      const {steps} = voice.config;
      return this.engine.activeSubsteps[index]?.[this.engine.quarter] ?? steps[this.engine.step % steps.length];
    });
    const next = this.segments[segment];
    this.segment = segment;
    this.engine.setNormalizedProject(next.settings, {continuePatch: true});
    if (!this.continuousLfo) for (const voice of this.engine.voices) voice.lfoPhaseInCycles = 0;
    this.engine.step = 0;
    this.engine.samplesToStep = this.engine.samplesPerStep + carry;
    this.engine.beginBaseStep(previousEvents);
    this.remaining = next.length + carry;
  }

  seek(step, patternLength = 0) {
    if (!this.playing || !Number.isInteger(step) || step < 0 || step >= this.steps) return;
    let destination = step;
    let progress = 0;
    if (patternLength !== 0) {
      if (!Number.isInteger(patternLength) || patternLength < 1 || step % patternLength !== 0
          || step + patternLength > this.steps) return;
      const {step: liveStep, progress: liveProgress} = this.playbackCursor();
      const stepInPattern = liveStep % patternLength;
      if (liveStep - stepInPattern === step) return;
      destination += stepInPattern;
      progress = liveProgress;
    }
    this.drumSampler.fadeOut();
    this.moveToStep(destination, progress);
  }

  playbackCursor() {
    const {samplesPerStep, samplesToStep} = this.engine;
    const atBoundary = samplesToStep <= 0;
    const nextStep = this.step + Number(atBoundary);
    return {
      step: nextStep % this.steps,
      progress: clamp(atBoundary ? -samplesToStep / samplesPerStep : 1 - samplesToStep / samplesPerStep,
        0, 1 - Number.EPSILON),
      cycle: this.cycle + Number(nextStep === this.steps),
    };
  }

  moveToStep(step, progress, cycle = this.cycle) {
    const segment = this.segments.findLastIndex((entry) => entry.offset <= step);
    this.transitionTo(segment, step - this.segments[segment].offset, 0, progress);
    this.engine.cycle = cycle;
    this.sequenceCycle = cycle;
  }

  transitionTo(segment, startStep, carry, progress = 0) {
    // The outgoing crossfade renders ahead, so capture the phase at the boundary.
    const lfoPhases = this.continuousLfo ? this.engine.voices.map((voice) => voice.lfoPhaseInCycles) : [];
    const next = this.segments[segment];
    this.engine.stop();
    // Capture the outgoing release and effects before the next patch resets them.
    this.engine.render(this.outgoingLeft, this.outgoingRight);
    this.transitionFrame = 0;
    this.segment = segment;
    this.engine.setNormalizedProject(next.settings);
    this.engine.start();
    for (let index = 0; index < Math.min(lfoPhases.length, this.engine.voices.length); index++) {
      this.engine.voices[index].lfoPhaseInCycles = lfoPhases[index];
    }
    this.engine.step = startStep - 1;
    this.engine.samplesToStep = carry;
    this.remaining = (next.settings.steps - startStep) * this.engine.samplesPerStep + carry;
    if (progress > 0) {
      const elapsed = this.engine.samplesPerStep * progress;
      this.engine.step = startStep;
      this.engine.samplesToStep = this.engine.samplesPerStep - elapsed;
      this.engine.beginBaseStep(undefined, elapsed);
      this.remaining -= elapsed;
    }
  }

  blendTransition(left, right, start, length) {
    const total = this.outgoingLeft.length;
    const end = start + Math.min(length, total - this.transitionFrame);
    for (let index = start; index < end; index++) {
      const frame = this.transitionFrame++;
      const mix = this.transitionMix[frame];
      const outgoingLeft = this.outgoingLeft[frame];
      const outgoingRight = this.outgoingRight[frame];
      if (right) {
        left[index] = outgoingLeft * (1 - mix) + left[index] * mix;
        right[index] = outgoingRight * (1 - mix) + right[index] * mix;
      } else {
        left[index] = (outgoingLeft + outgoingRight) * 0.5 * (1 - mix) + left[index] * mix;
      }
    }
  }

  mixDrumFrame(left, right, frame, synthLeft, synthRight) {
    const transitioning = this.transitionFrame < this.outgoingLeft.length;
    if (transitioning) this.blendTransition(left, right, frame, 1);
    this.drumSampler.renderFrame();
    const drumLeft = this.drumSampler.left;
    const drumRight = this.drumSampler.right;
    if (right) {
      if (drumLeft) left[frame] = clamp((transitioning ? left[frame] : synthLeft) + drumLeft, -1, 1);
      if (drumRight) right[frame] = clamp((transitioning ? right[frame] : synthRight) + drumRight, -1, 1);
    } else if (drumLeft || drumRight) {
      const synth = transitioning ? left[frame] : (synthLeft + synthRight) * 0.5;
      left[frame] = clamp(synth + (drumLeft + drumRight) * 0.5, -1, 1);
    }
  }

  renderChunk(left, right) {
    if (this.drumSampler.active) {
      // Drum voices bypass the synth transition and mix once per transport sample.
      this.engine.render(left, right, this.mixDrumFrame);
    } else {
      this.engine.render(left, right);
      this.blendTransition(left, right, 0, left.length);
    }
  }

  render(left, right, onChunk) {
    if (this.segments.length === 1 || !this.playing) {
      this.renderChunk(left, right);
      onChunk?.(0, left.length, this.engine.project.hasLegacyVoices);
      return;
    }

    for (let offset = 0; offset < left.length;) {
      if (this.remaining <= 0) this.advance();
      const size = Math.min(left.length - offset, Math.ceil(this.remaining));
      const end = offset + size;
      if (offset === 0 && end === left.length) this.renderChunk(left, right);
      else this.renderChunk(left.subarray(offset, end), right?.subarray(offset, end));
      onChunk?.(offset, size, this.engine.project.hasLegacyVoices);
      this.remaining -= size;
      offset = end;
    }
  }
}

export function createPlaybackEngine(sampleRate, project = createProject()) {
  return new PlaybackEngine(sampleRate, project);
}

export function renderWav(project, {sampleRate = 44100, loops = 1, tail = 0, drumSamples, includeDrumTail = true} = {}) {
  const rate = Math.round(sampleRate);
  const engine = createPlaybackEngine(rate, project);
  engine.setDrumSamples(drumSamples);
  const loopCount = Math.round(number(loops, 1, 1, 16));
  const drumTail = includeDrumTail ? drumRenderTail(project, drumSamples) : 0;
  const tailSeconds = Math.min(12, Math.max(number(tail, 0, 0, 12), drumTail));
  const tailFrames = Math.round(tailSeconds * rate);
  const musicFrames = Math.ceil(engine.framesPerCycle * loopCount);
  const frames = musicFrames + tailFrames;
  const pcmBytes = frames * 4;
  if (pcmBytes > 128 * 1024 * 1024) throw new RangeError('Choose fewer loops or a lower WAV sample rate.');

  const wav = new ArrayBuffer(44 + pcmBytes);
  const header = new DataView(wav);
  for (const [offset, id] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
    for (let index = 0; index < 4; index++) header.setUint8(offset + index, id.charCodeAt(index));
  }
  header.setUint32(4, 36 + pcmBytes, true);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 4, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  header.setUint32(40, pcmBytes, true);

  const left = new Float32Array(4096);
  const right = new Float32Array(left.length);
  engine.start();
  let position = 0;
  function writeChunk(start, length, hasLegacyVoices) {
    const scale = hasLegacyVoices ? PCM16_SCALE : 32767;
    for (let frame = start; frame < start + length; frame++) {
      const offset = 44 + (position + frame) * 4;
      header.setInt16(offset, Math.min(32767, Math.round(left[frame] * scale)), true);
      header.setInt16(offset + 2, Math.min(32767, Math.round(right[frame] * scale)), true);
    }
  }

  while (position < frames) {
    if (position === musicFrames) engine.stop({preserveDrumTail: true});
    const boundary = position < musicFrames ? musicFrames : frames;
    const size = Math.min(left.length, boundary - position);
    engine.render(left.subarray(0, size), right.subarray(0, size), writeChunk);
    position += size;
  }
  return wav;
}
