const NATIVE_RATE = 44100;
const NATIVE_PI = 3.141592653;
const PCM_SCALE = 16384;
const COEFFICIENT_SCALE = 8192;
const TABLE_LENGTH = 128;
const CUTOFF_TABLE_OFFSET = 15;

function makeCoefficientTables(sampleRate) {
  const sine = new Int32Array(TABLE_LENGTH);
  const cosine = new Int32Array(TABLE_LENGTH);
  for (let index = 0; index < TABLE_LENGTH; index++) {
    const frequency = Math.min(40 * 1.05 ** index, sampleRate * 0.49);
    const radians = 2 * NATIVE_PI * frequency / sampleRate;
    sine[index] = Math.trunc(COEFFICIENT_SCALE * Math.sin(radians));
    cosine[index] = Math.trunc(COEFFICIENT_SCALE * Math.cos(radians));
  }
  return {sine, cosine};
}

const nativeTables = makeCoefficientTables(NATIVE_RATE);

class History {
  input1 = 0;
  input2 = 0;
  output1 = 0;
  output2 = 0;

  advance(input, output) {
    this.input2 = this.input1;
    this.input1 = input;
    this.output2 = this.output1;
    this.output1 = output;
    return output;
  }

  lowPass(input, cosine, alpha) {
    const feed = COEFFICIENT_SCALE - cosine;
    const numerator = (feed >> 1) * (input + this.input2) + feed * this.input1
      + 2 * cosine * this.output1 + (alpha - COEFFICIENT_SCALE) * this.output2;
    const output = Math.trunc((numerator | 0) / (COEFFICIENT_SCALE + alpha));
    return this.advance(input, output);
  }

  bandPass(input, cosine, sine) {
    const numerator = sine * (input - this.input2) + 2 * cosine * this.output1
      + (sine - COEFFICIENT_SCALE) * this.output2;
    const output = Math.trunc((numerator | 0) / (COEFFICIENT_SCALE + sine));
    return this.advance(input, output);
  }

  highPass(input, inverseCutoff, resonance) {
    const difference = input + this.input2 - 2 * this.input1 + 2 * this.output1 - this.output2;
    const numerator = Math.trunc(difference * inverseCutoff + this.output1 * resonance);
    const output = Math.trunc(numerator / (1 + inverseCutoff + resonance));
    return this.advance(input, output);
  }
}

export class LegacyFilter {
  constructor(sampleRate) {
    this.first = new History();
    this.second = new History();
    this.tables = sampleRate === NATIVE_RATE ? nativeTables : makeCoefficientTables(sampleRate);
    this.highPassCoefficient = sampleRate * Math.sqrt(2) / (2 * NATIVE_PI);
  }

  // The original oscillator mixer delivers one-half of full-scale PCM to the filter.
  // Cutoff and resonance use the native control units, with resonance zero at maximum Q.
  tick(input, mode, cutoffRaw, resonanceRaw) {
    if (mode === 'bypass') return input;

    const sample = Math.trunc(input * PCM_SCALE);
    const resonance = Math.max(0, Math.min(32767, Math.trunc(resonanceRaw)));
    if (mode === 'hp12') {
      const cutoff = 0.5 + Math.max(0, cutoffRaw) * 0.01;
      const inverseCutoff = Math.fround(this.highPassCoefficient / cutoff);
      const feedback = Math.fround(resonance * 10 / COEFFICIENT_SCALE);
      return this.first.highPass(sample, inverseCutoff, feedback) / PCM_SCALE;
    }

    // The last valid entry is repeated for cutoff modulation beyond the table.
    const index = Math.max(0, Math.min(TABLE_LENGTH - 1, (cutoffRaw >> 8) + CUTOFF_TABLE_OFFSET));
    const sine = this.tables.sine[index];
    const cosine = this.tables.cosine[index];
    if (mode === 'bp') return this.first.bandPass(sample, cosine, sine) / PCM_SCALE;

    const twoStage = mode === 'lp24';
    const alpha = Math.trunc((sine << 12) / ((twoStage ? 37000 : 35000) - resonance));
    const output = this.first.lowPass(sample, cosine, alpha);
    if (!twoStage) return output / PCM_SCALE;

    const secondInput = Math.trunc(output * 3 / 4);
    return this.second.lowPass(secondInput, cosine, alpha) / PCM_SCALE;
  }
}
