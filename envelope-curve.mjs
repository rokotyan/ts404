export const ENVELOPE_CURVE_RATE = 11;
export const ENVELOPE_CURVE_EPSILON = 0.005;

export function readEnvelopeCurve(value) {
  if (!Number.isFinite(value)) return undefined;
  return Math.abs(value) < ENVELOPE_CURVE_EPSILON ? 0 : Math.max(-1, Math.min(1, value));
}

export function envelopeCurveProgress(phase, curve) {
  if (!curve) return phase;
  const rate = curve * ENVELOPE_CURVE_RATE;
  return Math.expm1(rate * phase) / Math.expm1(rate);
}

export class EnvelopeRamp {
  remaining = 0;

  start(from, to, frames, curve) {
    if (curve === undefined) {
      this.remaining = 0;
      return;
    }
    this.remaining = Math.ceil(frames);
    this.value = from;
    this.target = to;
    const rate = curve * ENVELOPE_CURVE_RATE;
    this.growth = Math.expm1(rate / this.remaining);
    this.increment = (to - from) * (rate ? this.growth / Math.expm1(rate) : 1 / this.remaining);
  }

  tick() {
    if (--this.remaining === 0) return this.target;
    this.value += this.increment;
    // Equal steps in time multiply the exponential's increments by a constant.
    this.increment += this.increment * this.growth;
    return this.value;
  }
}
