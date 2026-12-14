const TAU = 2 * Math.PI;
const waveformSize = 2_048;
const sineWave = Float32Array.from({ length: waveformSize }, (_, index) => Math.sin(index * TAU / waveformSize));
const chorusCenterMs = 14;
export const maxTrackEffects = 8;

const parameter = (key, label, min, max, step, initial, unit = '') => ({ key, label, min, max, step, initial, unit });

export const graphicEqBands = [
  ['band31', '31', 31.5], ['band63', '63', 63], ['band125', '125', 125],
  ['band250', '250', 250], ['band500', '500', 500], ['band1k', '1k', 1_000],
  ['band2k', '2k', 2_000], ['band4k', '4k', 4_000], ['band8k', '8k', 8_000],
  ['band16k', '16k', 16_000],
].map(([key, mark, frequency]) => ({ key, mark, frequency }));

export const trackEffectTypes = {
  chorus: {
    label: 'Chorus',
    parameters: [
      parameter('rate', 'Rate', 0.05, 8, 0.05, 0.7, 'Hz'),
      parameter('depth', 'Depth', 0.5, 12, 0.1, 5, 'ms'),
      parameter('mix', 'Mix', 0, 1, 0.01, 0.36, '%'),
    ],
  },
  reverb: {
    label: 'Reverb',
    parameters: [
      parameter('decay', 'Decay', 0.2, 5, 0.05, 1.5, 's'),
      parameter('damping', 'Damping', 0, 0.95, 0.01, 0.42, '%'),
      parameter('mix', 'Mix', 0, 1, 0.01, 0.25, '%'),
    ],
  },
  eq: {
    label: 'EQ',
    parameters: [
      parameter('low', 'Low', -12, 12, 0.25, 0, 'dB'),
      parameter('mid', 'Mid', -12, 12, 0.25, 0, 'dB'),
      parameter('frequency', 'Mid frequency', 200, 4_000, 25, 1_000, 'Hz'),
      parameter('high', 'High', -12, 12, 0.25, 0, 'dB'),
    ],
  },
  graphicEq: {
    label: 'Graphic EQ',
    parameters: [
      ...graphicEqBands.map(({ key, mark }) => parameter(key,
        mark.endsWith('k') ? mark.slice(0, -1) + ' kHz' : mark + ' Hz', -15, 15, 0.5, 0, 'dB')),
      parameter('outputDb', 'Output', -12, 12, 0.1, 0, 'dB'),
    ],
  },
  compressor: {
    label: 'Compressor',
    parameters: [
      parameter('threshold', 'Threshold', -60, 0, 0.5, -18, 'dB'),
      parameter('ratio', 'Ratio', 1, 20, 0.1, 4, ':1'),
      parameter('attack', 'Attack', 1, 100, 1, 8, 'ms'),
      parameter('release', 'Release', 10, 650, 5, 120, 'ms'),
      parameter('makeup', 'Makeup', 0, 18, 0.25, 2, 'dB'),
    ],
  },
  bitcrusher: {
    label: 'Bitcrusher',
    parameters: [
      parameter('bits', 'Bit depth', 2, 16, 1, 8, 'bits'),
      parameter('hold', 'Sample hold', 1, 32, 1, 4, 'samples'),
      parameter('mix', 'Mix', 0, 1, 0.01, 0.5, '%'),
    ],
  },
  tremolo: {
    label: 'Tremolo',
    parameters: [
      parameter('rate', 'Rate', 0.1, 18, 0.1, 4, 'Hz'),
      parameter('depth', 'Depth', 0, 1, 0.01, 0.65, '%'),
      parameter('phase', 'Stereo phase', 0, 180, 1, 0, '°'),
    ],
  },
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const smoothing = (sampleRate, seconds = 0.012) => 1 - Math.exp(-1 / (sampleRate * seconds));
const gainFromDb = (db) => 10 ** (db / 20);
const cycle = (phase) => phase - Math.floor(phase);

function shapeParameters(type, source) {
  return Object.fromEntries(trackEffectTypes[type].parameters.map(({ key, min, max, step, initial }) => {
    const value = source?.[key];
    if (!Number.isFinite(value)) return [key, initial];
    return [key, step >= 1 ? clamp(Math.round(value), min, max) : clamp(value, min, max)];
  }));
}

export function createTrackEffect(type, id = globalThis.crypto.randomUUID()) {
  if (!Object.hasOwn(trackEffectTypes, type)) throw new RangeError('Unknown track effect.');
  return { id, type, enabled: true, params: shapeParameters(type) };
}

export function normalizeTrackEffects(effects) {
  if (!Array.isArray(effects)) return [];
  const ids = new Set();
  const normalized = [];
  for (const [index, effect] of effects.entries()) {
    if (normalized.length === maxTrackEffects) break;
    if (typeof effect?.type !== 'string' || !Object.hasOwn(trackEffectTypes, effect.type)) continue;
    const { type } = effect;
    let id = typeof effect.id === 'string' && effect.id.trim() ? effect.id.trim().slice(0, 96) : type + '-' + index;
    if (ids.has(id)) {
      const prefix = type + '-' + index;
      id = prefix;
      for (let suffix = 1; ids.has(id); suffix += 1) id = prefix + '-' + suffix;
    }
    ids.add(id);
    normalized.push({ id, type, enabled: effect.enabled !== false, params: shapeParameters(type, effect.params) });
  }
  return normalized;
}

export function trackEffectsTail(effects) {
  let seconds = 0;
  for (const { enabled, type, params } of normalizeTrackEffects(effects)) {
    if (!enabled || params.mix === 0) continue;
    if (type === 'chorus') seconds += (chorusCenterMs + params.depth) / 1_000;
    if (type === 'reverb') seconds += params.decay + 0.05;
  }
  return seconds;
}

function sine(phase) {
  const position = cycle(phase) * waveformSize;
  const index = Math.floor(position);
  const current = sineWave[index];
  return current + (sineWave[(index + 1) % waveformSize] - current) * (position - index);
}

function delaySample(buffer, index, frames) {
  const position = index - frames;
  const wrapped = position < 0 ? position + buffer.length : position;
  const previous = Math.floor(wrapped);
  const sample = buffer[previous];
  return sample + (buffer[(previous + 1) % buffer.length] - sample) * (wrapped - previous);
}

class MixedEffect {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.smooth = smoothing(sampleRate);
  }

  output(left, right, wetLeft, wetRight) {
    this.mix += (this.targetMix - this.mix) * this.smooth;
    this.left = left + (wetLeft - left) * this.mix;
    this.right = right + (wetRight - right) * this.mix;
  }
}

class Chorus extends MixedEffect {
  constructor(sampleRate) {
    super(sampleRate);
    this.center = sampleRate * chorusCenterMs / 1_000;
    const frames = Math.ceil(sampleRate * (chorusCenterMs + 12) / 1_000) + 2;
    this.leftDelay = new Float32Array(frames);
    this.rightDelay = new Float32Array(frames);
  }

  setParams({ rate, depth, mix }) {
    this.targetRate = rate / this.sampleRate;
    this.targetDepth = depth * this.sampleRate / 1_000;
    this.targetMix = mix;
  }

  reset() {
    this.leftDelay.fill(0);
    this.rightDelay.fill(0);
    this.index = 0;
    this.phase = 0;
    this.rate = this.targetRate;
    this.depth = this.targetDepth;
    this.mix = this.targetMix;
  }

  process(left, right) {
    this.rate += (this.targetRate - this.rate) * this.smooth;
    this.depth += (this.targetDepth - this.depth) * this.smooth;
    const wetLeft = delaySample(this.leftDelay, this.index, this.center + this.depth * sine(this.phase));
    const wetRight = delaySample(this.rightDelay, this.index, this.center + this.depth * sine(this.phase + 0.25));
    this.leftDelay[this.index] = left;
    this.rightDelay[this.index] = right;
    if (++this.index === this.leftDelay.length) this.index = 0;
    this.phase = cycle(this.phase + this.rate);
    this.output(left, right, wetLeft, wetRight);
  }
}

class ReverbComb {
  constructor(sampleRate, seconds) {
    this.rate = sampleRate;
    this.buffer = new Float32Array(Math.max(1, Math.round(sampleRate * seconds)));
  }

  setDecay(seconds) {
    this.targetFeedback = 0.001 ** (this.buffer.length / (seconds * this.rate));
  }

  reset() {
    this.buffer.fill(0);
    this.index = 0;
    this.damped = 0;
    this.feedback = this.targetFeedback;
  }

  process(input, damping, smooth) {
    this.feedback += (this.targetFeedback - this.feedback) * smooth;
    const delayed = this.buffer[this.index];
    this.damped = delayed + (this.damped - delayed) * damping;
    this.buffer[this.index] = input + this.damped * this.feedback;
    if (++this.index === this.buffer.length) this.index = 0;
    return delayed;
  }
}

class DiffusionDelay {
  constructor(sampleRate, seconds) {
    this.buffer = new Float32Array(Math.max(1, Math.round(sampleRate * seconds)));
  }

  reset() {
    this.index = 0;
    this.buffer.fill(0);
  }

  process(input) {
    const output = this.buffer[this.index] - input * 0.5;
    this.buffer[this.index] = input + output * 0.5;
    if (++this.index === this.buffer.length) this.index = 0;
    return output;
  }
}

class Reverb extends MixedEffect {
  constructor(sampleRate) {
    super(sampleRate);
    const combTimes = [0.0297, 0.0371, 0.0411, 0.0437];
    this.leftCombs = combTimes.map((seconds) => new ReverbComb(sampleRate, seconds));
    this.rightCombs = combTimes.map((seconds) => new ReverbComb(sampleRate, seconds + 0.00083));
    this.leftDiffusion = new DiffusionDelay(sampleRate, 0.005);
    this.rightDiffusion = new DiffusionDelay(sampleRate, 0.0056);
    this.dcSmoothing = smoothing(sampleRate, 0.012);
  }

  setParams({ decay, damping, mix }) {
    for (const comb of this.leftCombs) comb.setDecay(decay);
    for (const comb of this.rightCombs) comb.setDecay(decay);
    this.targetDamping = damping;
    this.targetMix = mix;
  }

  reset() {
    for (const comb of this.leftCombs) comb.reset();
    for (const comb of this.rightCombs) comb.reset();
    this.leftDiffusion.reset();
    this.rightDiffusion.reset();
    this.damping = this.targetDamping;
    this.mix = this.targetMix;
    this.leftDc = 0;
    this.rightDc = 0;
  }

  process(left, right) {
    this.damping += (this.targetDamping - this.damping) * this.smooth;
    this.leftDc += (left - this.leftDc) * this.dcSmoothing;
    this.rightDc += (right - this.rightDc) * this.dcSmoothing;
    const inputLeft = left - this.leftDc;
    const inputRight = right - this.rightDc;
    const sendLeft = inputLeft * 0.36 + inputRight * 0.07;
    const sendRight = inputRight * 0.36 + inputLeft * 0.07;
    let wetLeft = 0;
    let wetRight = 0;
    for (let index = 0; index < this.leftCombs.length; index += 1) {
      wetLeft += this.leftCombs[index].process(sendLeft, this.damping, this.smooth);
      wetRight += this.rightCombs[index].process(sendRight, this.damping, this.smooth);
    }
    this.output(left, right, this.leftDiffusion.process(wetLeft), this.rightDiffusion.process(wetRight));
  }
}

function eqCoefficients(type, sampleRate, frequency, gain, q = 0.9) {
  if (gain === 0) return [1, 0, 0, 0, 0];
  const angle = TAU * Math.min(frequency, sampleRate * 0.45) / sampleRate;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const amplitude = 10 ** (gain / 40);
  if (type === 'peak') {
    const alpha = sine / (2 * q);
    const normal = 1 + alpha / amplitude;
    return [(1 + alpha * amplitude) / normal, -2 * cosine / normal, (1 - alpha * amplitude) / normal,
      -2 * cosine / normal, (1 - alpha / amplitude) / normal];
  }

  const sum = amplitude + 1;
  const difference = amplitude - 1;
  const damping = Math.SQRT2 * Math.sqrt(amplitude) * sine;
  if (type === 'low') {
    const normal = sum + difference * cosine + damping;
    return [amplitude * (sum - difference * cosine + damping) / normal,
      2 * amplitude * (difference - sum * cosine) / normal,
      amplitude * (sum - difference * cosine - damping) / normal,
      -2 * (difference + sum * cosine) / normal, (sum + difference * cosine - damping) / normal];
  }

  const normal = sum - difference * cosine + damping;
  return [amplitude * (sum + difference * cosine + damping) / normal,
    -2 * amplitude * (difference + sum * cosine) / normal,
    amplitude * (sum + difference * cosine - damping) / normal,
    2 * (difference - sum * cosine) / normal, (sum - difference * cosine - damping) / normal];
}

function eqFilters(type, params, sampleRate) {
  if (type === 'graphicEq') {
    return graphicEqBands.map(({ key, frequency }) => eqCoefficients('peak', sampleRate, frequency, params[key], 1.4));
  }
  return [eqCoefficients('low', sampleRate, 180, params.low),
    eqCoefficients('peak', sampleRate, params.frequency, params.mid),
    eqCoefficients('high', sampleRate, 4_500, params.high)];
}

export function trackEqResponse(type, params, sampleRate = 44_100) {
  const filters = eqFilters(type, params, sampleRate);
  const makeup = type === 'graphicEq' ? params.outputDb : 0;
  return (frequency) => {
    const angle = TAU * frequency / sampleRate;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const cos2 = Math.cos(2 * angle);
    const sin2 = Math.sin(2 * angle);
    return filters.reduce((response, [b0, b1, b2, a1, a2]) => {
      const numerator = (b0 + b1 * cos + b2 * cos2) ** 2 + (b1 * sin + b2 * sin2) ** 2;
      const denominator = (1 + a1 * cos + a2 * cos2) ** 2 + (a1 * sin + a2 * sin2) ** 2;
      return response + 10 * Math.log10(numerator / denominator);
    }, makeup);
  };
}

class StereoBiquad {
  constructor() {
    this.coefficients = new Float64Array(5);
  }

  reset() {
    this.coefficients.set(this.target);
    this.leftFirst = 0;
    this.leftSecond = 0;
    this.rightFirst = 0;
    this.rightSecond = 0;
  }

  process(left, right, smooth) {
    const c = this.coefficients;
    if (smooth) {
      for (let index = 0; index < c.length; index += 1) c[index] += (this.target[index] - c[index]) * smooth;
    }
    this.left = c[0] * left + this.leftFirst;
    this.right = c[0] * right + this.rightFirst;
    this.leftFirst = c[1] * left - c[3] * this.left + this.leftSecond;
    this.leftSecond = c[2] * left - c[4] * this.left;
    this.rightFirst = c[1] * right - c[3] * this.right + this.rightSecond;
    this.rightSecond = c[2] * right - c[4] * this.right;
  }
}

class Equalizer {
  constructor(sampleRate) {
    this.rate = sampleRate;
    this.smooth = smoothing(sampleRate);
    this.low = new StereoBiquad();
    this.mid = new StereoBiquad();
    this.high = new StereoBiquad();
  }

  setParams(params) {
    const [low, mid, high] = eqFilters('eq', params, this.rate);
    this.low.target = low;
    this.mid.target = mid;
    this.high.target = high;
  }

  reset() {
    this.low.reset();
    this.mid.reset();
    this.high.reset();
  }

  process(left, right) {
    this.low.process(left, right, this.smooth);
    this.mid.process(this.low.left, this.low.right, this.smooth);
    this.high.process(this.mid.left, this.mid.right, this.smooth);
    this.left = this.high.left;
    this.right = this.high.right;
  }
}

class GraphicEqualizer {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.smooth = smoothing(sampleRate);
    this.settleFrames = Math.ceil(sampleRate * 0.2);
    this.filters = graphicEqBands.map(() => new StereoBiquad());
  }

  setParams(params) {
    const targets = eqFilters('graphicEq', params, this.sampleRate);
    this.targetGain = gainFromDb(params.outputDb);
    this.filters.forEach((filter, index) => {
      const gain = params[graphicEqBands[index].key];
      if (gain === filter.gain) return;
      filter.gain = gain;
      filter.target = targets[index];
      filter.remaining = this.settleFrames;
      if (gain !== 0) filter.active = true;
    });
  }

  reset() {
    this.gain = this.targetGain;
    for (const filter of this.filters) {
      filter.reset();
      filter.active = filter.gain !== 0;
      filter.remaining = 0;
    }
  }

  process(left, right) {
    for (const filter of this.filters) {
      if (!filter.active) continue;
      filter.process(left, right, filter.remaining ? this.smooth : 0);
      // After sixteen time constants, the coefficients have settled to the target.
      if (filter.remaining && --filter.remaining === 0) filter.coefficients.set(filter.target);
      left = filter.left;
      right = filter.right;
    }
    this.gain += (this.targetGain - this.gain) * this.smooth;
    this.left = left * this.gain;
    this.right = right * this.gain;
  }
}

class Compressor {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.smooth = smoothing(sampleRate);
  }

  setParams({ threshold, ratio, attack, release, makeup }) {
    this.threshold = gainFromDb(threshold);
    this.slope = 1 / ratio - 1;
    this.attack = smoothing(this.sampleRate, attack / 1_000);
    this.release = smoothing(this.sampleRate, release / 1_000);
    this.targetMakeup = gainFromDb(makeup);
  }

  reset() {
    this.gain = 1;
    this.makeup = this.targetMakeup;
  }

  process(left, right) {
    const peak = Math.max(Math.abs(left), Math.abs(right));
    const gain = peak > this.threshold ? (peak / this.threshold) ** this.slope : 1;
    this.gain += (gain - this.gain) * (gain < this.gain ? this.attack : this.release);
    this.makeup += (this.targetMakeup - this.makeup) * this.smooth;
    const level = this.gain * this.makeup;
    this.left = left * level;
    this.right = right * level;
  }
}

class Bitcrusher extends MixedEffect {
  setParams({ bits, hold, mix }) {
    this.steps = 2 ** (bits - 1);
    this.hold = hold;
    this.targetMix = mix;
    this.remaining = Math.min(this.remaining ?? 0, hold);
  }

  reset() {
    this.remaining = 0;
    this.heldLeft = 0;
    this.heldRight = 0;
    this.mix = this.targetMix;
  }

  quantize(input) {
    return clamp(Math.round(input * this.steps), -this.steps, this.steps - 1) / this.steps;
  }

  process(left, right) {
    if (this.remaining === 0) {
      this.heldLeft = this.quantize(left);
      this.heldRight = this.quantize(right);
      this.remaining = this.hold;
    }
    this.remaining -= 1;
    this.output(left, right, this.heldLeft, this.heldRight);
  }
}

class Tremolo {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.smooth = smoothing(sampleRate);
  }

  setParams({ rate, depth, phase }) {
    this.targetRate = rate / this.sampleRate;
    this.targetDepth = depth;
    this.targetOffset = phase / 360;
  }

  reset() {
    this.phase = 0;
    this.rate = this.targetRate;
    this.depth = this.targetDepth;
    this.offset = this.targetOffset;
  }

  process(left, right) {
    this.rate += (this.targetRate - this.rate) * this.smooth;
    this.depth += (this.targetDepth - this.depth) * this.smooth;
    this.offset += (this.targetOffset - this.offset) * this.smooth;
    this.left = left * (1 - this.depth * (1 - sine(this.phase)) * 0.5);
    this.right = right * (1 - this.depth * (1 - sine(this.phase + this.offset)) * 0.5);
    this.phase = cycle(this.phase + this.rate);
  }
}

const processors = { chorus: Chorus, reverb: Reverb, eq: Equalizer, graphicEq: GraphicEqualizer,
  compressor: Compressor, bitcrusher: Bitcrusher, tremolo: Tremolo };

export class TrackEffectChain {
  constructor(sampleRate, effects) {
    this.sampleRate = sampleRate;
    this.stages = [];
    this.setEffects(effects);
    this.left = 0;
    this.right = 0;
  }

  setEffects(effects, { reusePositions = false } = {}) {
    const previous = this.stages;
    const byId = reusePositions ? null : new Map(previous.map((stage) => [stage.id, stage]));
    this.stages = normalizeTrackEffects(effects).filter((effect) => effect.enabled).map(({ id, type, params }, index) => {
      const existing = reusePositions ? previous[index] : byId.get(id);
      if (existing?.type === type) {
        if (Object.keys(params).some((key) => params[key] !== existing.params[key])) {
          existing.processor.setParams(params);
        }
        return { id, type, params, processor: existing.processor };
      }
      const processor = new processors[type](this.sampleRate);
      processor.setParams(params);
      processor.reset();
      return { id, type, params, processor };
    });
    this.active = this.stages.length > 0;
  }

  reset() {
    for (const { processor } of this.stages) processor.reset();
    this.left = 0;
    this.right = 0;
  }

  process(left, right) {
    for (let index = 0; index < this.stages.length; index += 1) {
      const { processor } = this.stages[index];
      processor.process(left, right);
      left = processor.left;
      right = processor.right;
    }
    this.left = left;
    this.right = right;
  }
}
