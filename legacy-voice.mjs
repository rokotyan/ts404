import { EnvelopeRamp } from './envelope-curve.mjs';
import { LegacyFilter } from './legacy-filter.mjs';

const NATIVE_RATE = 44_100;
const PHASE_LENGTH = 2 ** 22;
const LFO_LENGTH = 2 ** 27;
const ENVELOPE_PEAK = 2 ** 21;
const PCM_LENGTH = 32_768;
const PITCH_MIN = -48;
const PITCH_COUNT = 232;
const EIGHTH_NOTES = Int32Array.from({ length: PITCH_COUNT * 8 }, (_, index) =>
  Math.round(55 * 2 ** ((index / 8 + PITCH_MIN - 21) / 12)));

const waveTable = (calculate) => Int16Array.from({ length: 1024 }, (_, index) => Math.trunc(calculate(index)));
const WAVES = {
  saw: waveTable((index) => 32_767 * (index / 512 - 1)),
  sine: waveTable((index) => 32_767 * Math.sin(Math.PI * index / 512)),
  '303': waveTable((index) => index < 853 ? 32_768 - 65_536 * 0.995 ** index : -32_768),
  square: waveTable((index) => {
    const half = index % 512;
    const value = half < 395 ? 32_767 : 32_768 - 1.1 ** (half - 395);
    return index < 512 ? value : -value;
  }),
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const midiFrequencyEntry = (note, offset) => EIGHTH_NOTES[
  clamp(Math.round((note - PITCH_MIN) * 8) + offset, 0, EIGHTH_NOTES.length - 1)
];
const phaseIncrement = (frequencyEntry) => Math.trunc(Math.min(frequencyEntry, 4095) * 524_288 / 11_025);
const distortionTables = new Map();

function distortionTable(shape, threshold) {
  const key = shape * 10 + threshold;
  if (!distortionTables.has(key)) {
    const table = new Int16Array(16_384);
    for (let index = 1; index < table.length; index++) {
      let db = 20 * Math.log10(index / 16_384);
      if (shape === 1) {
        db = -((-db) ** (0.8 + 0.02 * threshold));
      } else {
        if (db >= -25) db = (db + 25) * Math.fround((threshold + 1) * Math.fround(0.1)) - 25;
        const boost = (9 - threshold) * Math.fround(1.6);
        if (db <= -boost) db += boost;
      }
      table[index] = Math.trunc(32_767 * 10 ** (db / 20));
    }
    distortionTables.set(key, table);
  }
  return distortionTables.get(key);
}

function oscillatorTable(oscillator) {
  if (oscillator.wave === 'custom' && oscillator.table) {
    return waveTable((index) => clamp(
      oscillator.table[Math.floor(index * oscillator.table.length / 1024)] * PCM_LENGTH, -32768, 32767,
    ));
  }
  return WAVES[oscillator.wave] ?? WAVES.sine;
}

function advancePhase(phase, increment) {
  return Math.max(0, phase + increment) % PHASE_LENGTH;
}

export class LegacyDelay {
  static key(config) {
    const { delayFeedback, delayLeftGain, delayRightGain } = config.legacySettings;
    return [config.delayFrames, delayFeedback, delayLeftGain, delayRightGain, config.pingPong].join(':');
  }

  constructor(config) {
    this.setConfig(config);
    this.left = new Int32Array(config.delayFrames);
    this.right = new Int32Array(config.delayFrames);
    this.reset();
  }

  setConfig(config) {
    const { delayFeedback, delayLeftGain, delayRightGain } = config.legacySettings;
    this.feedback = delayFeedback;
    this.leftGain = delayLeftGain;
    this.rightGain = delayRightGain;
    this.pingPong = config.pingPong;
  }

  reset() {
    this.left.fill(0);
    this.right.fill(0);
    this.index = 0;
    this.send = 0;
    this.wetLeft = 0;
    this.wetRight = 0;
  }

  tick() {
    const left = this.left[this.index];
    const right = this.right[this.index];
    this.left[this.index] = ((this.pingPong ? right : left) + this.send) * this.feedback >> 7;
    this.right[this.index] = ((this.pingPong ? left : right) + this.send) * this.feedback >> 7;
    this.wetLeft = left * this.leftGain >> 5;
    this.wetRight = right * this.rightGain >> 5;
    this.index = (this.index + 1) % this.left.length;
    this.send = 0;
  }
}

export class LegacyVoice {
  constructor(config, sampleRate) {
    this.sampleRate = sampleRate;
    this.rateScale = NATIVE_RATE / sampleRate;
    this.setConfig(config);
    this.reset();
  }

  setConfig(config) {
    const { osc1, osc2, ampEnv, legacySettings } = config;
    const previous = this.config;
    this.config = config;
    this.carrierTable = oscillatorTable(osc1);
    this.modulatorTable = oscillatorTable(osc2);
    this.carrierFine = Math.round(osc1.fineHz * PHASE_LENGTH / NATIVE_RATE);
    this.modulatorFine = Math.round(osc2.fineHz * PHASE_LENGTH / NATIVE_RATE);
    this.carrierWidth = osc1.wave === 'square' ? clamp(osc1.pulseWidth, 0.01, 0.99) * PHASE_LENGTH : PHASE_LENGTH / 2;
    this.pulseThreshold = PHASE_LENGTH - Math.round((0.5 - osc2.pulseWidth) * 256) * 16_384;
    this.lfoIncrement = Math.trunc(config.lfoDelta * LFO_LENGTH);
    this.lfoTable = WAVES[config.lfoWave] ?? WAVES.sine;
    this.attackIncrement = Math.max(1, Math.trunc(ampEnv.attackIncrement ?? ENVELOPE_PEAK / ampEnv.attack));
    this.sustain = Math.round(ampEnv.sustain * PCM_LENGTH) * 64;
    this.releaseMultiplier = ampEnv.releaseMultiplier ?? 0.01 ** (1 / ampEnv.release);
    this.decayMultiplier = ampEnv.decayMultiplier ?? Math.max(ampEnv.sustain, 0.00003) ** (1 / ampEnv.decay);
    this.distortion = legacySettings.driveMix
      ? distortionTable(legacySettings.driveShape, legacySettings.driveThreshold)
      : null;
    if (previous && previous.osc1.phase !== osc1.phase) this.carrier = Math.trunc(osc1.phase * PHASE_LENGTH);
  }

  get lfoPhaseInCycles() {
    return this.lfoPhase / LFO_LENGTH;
  }

  set lfoPhaseInCycles(phase) {
    this.lfoPhase = Math.floor(phase * LFO_LENGTH);
  }

  reset() {
    this.filter = new LegacyFilter(this.sampleRate);
    this.carrier = Math.trunc(this.config.osc1.phase * PHASE_LENGTH);
    this.modulator = 0;
    this.lfoPhase = 0;
    this.envelope = 0;
    this.envelopeRamp = new EnvelopeRamp();
    this.stage = 'release';
    this.stepFrame = 0;
    this.stepFrames = 1;
    this.gateFrames = Infinity;
    this.sustainFrame = 0;
    this.started = false;
    this.slide = false;
    this.note = 45;
    this.lastGatedNote = 45;
    this.nextNote = 45;
    this.left = 0;
    this.right = 0;
  }

  beginStep(position, frames) {
    const { steps } = this.config;
    const index = position % steps.length;
    const step = steps[index];
    const previous = steps[(index + steps.length - 1) % steps.length];
    const next = steps[(index + 1) % steps.length];
    this.beginEvent(step, previous, next, frames);
  }

  beginEvent(step, previous, next, frames, held = false, elapsedFrames = 0) {
    const { followPitchOnRests = true, gateLength, respectInitialGate } = this.config;
    const first = !this.started;
    const glide = Boolean(step?.glide);
    const gateFrames = held || glide ? Infinity : Math.trunc(frames * gateLength);
    // Sequencer playback waits for an enabled gate. Native audio comparisons retain the original startup trigger.
    if ((first && !step?.gate && (respectInitialGate || !followPitchOnRests)) || elapsedFrames > gateFrames + 1) return;
    if (first) {
      this.started = true;
      this.envelope = 1;
    }
    if (first || (step?.gate && !previous?.glide)) this.beginEnvelopeStage('attack', ENVELOPE_PEAK);
    const note = Number.isFinite(step?.note) ? clamp(step.note, 0, 127) : 45;
    if (step?.gate) this.lastGatedNote = note;
    this.note = followPitchOnRests ? note : this.lastGatedNote;
    const nextNote = (followPitchOnRests ? step?.glideTo : undefined) ?? next?.note;
    this.nextNote = Number.isFinite(nextNote) ? clamp(nextNote, 0, 127) : this.note;
    this.slide = glide && (followPitchOnRests || Boolean(step?.gate && next?.gate));
    this.stepFrame = elapsedFrames;
    this.stepFrames = frames;
    // Preserve the envelope's timing even when an outgoing pitch slide is suppressed.
    this.gateFrames = gateFrames;
  }

  release() {
    this.gateFrames = Infinity;
    this.beginRelease();
  }

  beginEnvelopeStage(stage, target) {
    const { ampEnv } = this.config;
    this.stage = stage;
    this.envelopeRamp.start(this.envelope, target, ampEnv[stage], ampEnv[stage + 'Curve']);
  }

  beginRelease() {
    if (this.stage !== 'release') this.beginEnvelopeStage('release', 0);
  }

  updateEnvelope() {
    const ramp = this.envelopeRamp;
    if (this.stage === 'attack') {
      this.envelope = ramp.remaining
        ? Math.trunc(ramp.tick()) : Math.min(ENVELOPE_PEAK, this.envelope + this.attackIncrement);
      if (!ramp.remaining && this.envelope === ENVELOPE_PEAK) this.beginEnvelopeStage('decay', this.sustain);
    } else if (this.stage === 'decay') {
      const shaped = ramp.remaining > 0;
      this.envelope = Math.trunc(shaped ? ramp.tick() : this.envelope * this.decayMultiplier);
      if (shaped ? ramp.remaining === 0 : this.decayMultiplier < 1 && this.envelope <= this.sustain) {
        this.stage = 'sustain';
        this.sustainFrame = 0;
      }
    } else {
      if (this.stage === 'sustain' && ++this.sustainFrame > this.config.ampEnv.hold) this.beginRelease();
      if (this.stage === 'release') {
        this.envelope = Math.trunc(ramp.remaining ? ramp.tick() : this.envelope * this.releaseMultiplier);
      }
    }
  }

  oscillatorIncrement(tune, offset) {
    let entry = midiFrequencyEntry(this.note + tune, offset);
    if (this.slide) {
      // Even equal notes can slide from a pitch-modulated start to an unmodulated target.
      const target = midiFrequencyEntry(this.nextNote + tune, 0);
      entry += Math.trunc((target - entry) * this.stepFrame / this.stepFrames);
    }
    return phaseIncrement(entry);
  }

  tick() {
    if (!this.started && !this.config.continuousLfo) return;
    this.lfoPhase = (this.lfoPhase + this.lfoIncrement) % LFO_LENGTH;
    if (!this.started) return;

    const { osc1, osc2, lfoTarget, legacySettings: settings } = this.config;
    const lfo = this.lfoTable[this.lfoPhase >>> 17];
    const modulation = Math.imul(lfo, settings.lfoAmount);
    const pitchChange = lfoTarget === 'pitch' ? Math.imul(modulation, 12) >> 20 : 0;

    const baseModulator = this.oscillatorIncrement(osc2.tune, pitchChange);
    this.modulator = advancePhase(this.modulator, (baseModulator + this.modulatorFine) * this.rateScale);
    const lookup = this.modulator >= this.pulseThreshold ? this.modulator - this.pulseThreshold : this.modulator;
    const modulator = Math.trunc(this.modulatorTable[lookup >>> 12] * osc2.level);

    const baseCarrier = this.oscillatorIncrement(osc1.tune, pitchChange);
    const fm = Math.imul(Math.imul(baseCarrier, settings.fmAmount) >> 10, modulator) >> 8;
    const increment = (baseCarrier + this.carrierFine + fm) * this.rateScale;
    if (this.config.sync && this.carrier + increment >= PHASE_LENGTH) this.modulator = 0;
    this.carrier = advancePhase(this.carrier, increment);
    let carrierIndex = this.carrier >>> 12;
    if (this.carrierWidth !== PHASE_LENGTH / 2) {
      carrierIndex = this.carrier < this.carrierWidth
        ? Math.floor(this.carrier * 512 / this.carrierWidth)
        : 512 + Math.floor((this.carrier - this.carrierWidth) * 512 / (PHASE_LENGTH - this.carrierWidth));
    }
    const carrier = Math.trunc(this.carrierTable[carrierIndex] * osc1.level);
    const blend = (carrier * settings.balance + modulator * (256 - settings.balance)) >> 8;
    const ring = Math.imul(carrier, modulator) >> 15;
    const sample = (blend * (256 - settings.ringAmount) + ring * settings.ringAmount) >> 9;

    let cutoff = settings.cutoff + (Math.imul(settings.envAmount >> 7, this.envelope) >> 15);
    if (lfoTarget === 'filter' || lfoTarget === 'cutoff') cutoff += Math.imul(modulation >> 15, settings.cutoff) >> 8;
    let resonance = settings.resonance;
    if (lfoTarget === 'resonance') resonance += Math.imul(Math.imul(resonance, lfo) >> 15, settings.lfoAmount) >> 8;
    const filtered = this.filter.tick(sample / 16_384, this.config.filterMode, cutoff, resonance);
    // The native mixer scales the sample with the current Q21 envelope before updating it.
    let output = clamp(Math.imul(Math.trunc(filtered * 8192), this.envelope >> 8) >> 14, -32768, 32767);

    if (this.stepFrame++ > this.gateFrames) this.beginRelease();
    this.updateEnvelope();

    if (this.distortion) {
      const index = output < 0 ? ((-output + 1) >> 1) - 1 : output >> 1;
      const wet = Math.sign(output) * this.distortion[index];
      output = (wet * settings.driveMix + output * (128 - settings.driveMix)) >> 7;
    } else if (this.config.driveGain > 1) {
      output = Math.trunc(PCM_LENGTH * Math.tanh(output * this.config.driveGain / PCM_LENGTH) * this.config.driveScale);
    }

    const muted = this.config.muted;
    const dry = muted ? 0 : (output * settings.volume) >> 7;
    this.left = Math.trunc(dry * settings.leftPan);
    this.right = Math.trunc(dry * settings.rightPan);
    const delayCut = settings.cutDelayAtZeroLevel && settings.volume === 0;
    if (this.delay && !muted && !delayCut) this.delay.send += (output * settings.delaySend) >> 8;
  }
}
