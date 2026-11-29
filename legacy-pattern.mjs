const LEGACY_SAMPLE_RATE = 44_100;
const STEPS_PER_PATTERN = 16;
const WAVEFORMS = ['saw', 'square', 'sine', '303', 'custom'];
const FILTER_MODES = ['lp12', 'lp24', 'hp12', 'bp', 'bypass'];

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

// The native reader stores parameters in field-major arrays. Optional arrays
// appear only when their bit is set in the V1.0A header.
const OSCILLATOR_FIELDS = [
  ['', 8], // Voice editing links.
  ['waveB', 2], ['waveA', 2],
  ['tuneB', 4], ['tuneA', 4], ['fineB', 4], ['fineA', 4],
  ['mix', 4], ['phase', 4],
];

const PATCH_FIELDS = [
  ['delaySend', 32],
  ['driveShape', 2], ['driveMix', 2], ['driveIndex', 2],
  ['filterMode', 2], ['cutoff', 4], ['resonance', 4], ['filterEnvelope', 4],
  ['lfoAmount', 4], ['lfoRate', 8, 'float'], ['lfoTarget', 2], ['lfoWave', 2],
  ['', 4], ['', 8], ['', 2], ['', 2],
  ['ring', 4], ['fm', 4, 'int', 1], ['sync', 4, 'int', 8],
  ['pulseWidth', 4, 'int', 4], ['', 4, 'int', 4],
  ['attackIncrement', 8, 'float'], ['decayMultiplier', 4, 'float'],
  ['sustainSamples', 4], ['releaseMultiplier', 8, 'float'],
  ['sustainLevel', 4], ['gateLength', 4, 'float'], ['volume', 4, 'int', 2],
];

function readFields(view, offset, voices, fields, flags) {
  for (const [name, bytes, type, flag] of fields) {
    if (flag && !(flags & flag)) continue;
    for (const voice of voices) {
      if (name) {
        let value;
        if (type === 'float') {
          value = bytes === 8 ? view.getFloat64(offset, true) : view.getFloat32(offset, true);
          if (!Number.isFinite(value)) throw new Error('The pattern contains an invalid synth setting.');
        } else {
          value = bytes === 2 ? view.getInt16(offset, true) : view.getInt32(offset, true);
        }
        voice[name] = value;
      }
      offset += bytes;
    }
  }
}

function timeToLevel(multiplier, level) {
  if (multiplier >= 1) return 0;
  if (multiplier <= 0) return 0.001;
  return clamp(Math.log(level) / (LEGACY_SAMPLE_RATE * Math.log(multiplier)), 0, 4);
}

function decodeVoice(raw, delay) {
  const sustain = clamp(raw.sustainLevel / 32_768);
  const envelope = {
    attack: clamp(2 ** 21 / Math.max(raw.attackIncrement, 1) / LEGACY_SAMPLE_RATE, 0, 4),
    attackIncrement: raw.attackIncrement,
    decay: timeToLevel(raw.decayMultiplier, Math.max(sustain, 0.01)),
    sustain,
    release: timeToLevel(Math.min(raw.releaseMultiplier, 0.99996), 0.01),
    hold: clamp(raw.sustainSamples / LEGACY_SAMPLE_RATE, 0, 10),
    decayMultiplier: clamp(raw.decayMultiplier),
    releaseMultiplier: clamp(raw.releaseMultiplier),
  };
  const blend = clamp(raw.mix / 256);
  const fmAmount = clamp((raw.fm ?? 0) / 256);
  const ringAmount = clamp(raw.ring / 256);
  const sync = Boolean(raw.sync);
  const cutoffPosition = clamp((raw.cutoff - 1) / 16_383);
  const cutoffHz = 40 * 1.05 ** (15 + Math.floor(clamp(raw.cutoff, 0, 16_384) / 256));
  const waveFor = (index) => WAVEFORMS[index] ?? 'saw';

  // Oscillator A is the FM carrier and the hard-sync master. The native pitch
  // control adds a fixed frequency offset rather than a fixed number of cents.
  return {
    volume: clamp((raw.volume ?? 128) / 128),
    pan: 0,
    muted: false,
    gateLength: clamp(raw.gateLength),
    oscillators: [
      {
        wave: waveFor(raw.waveA), tune: raw.tuneA, fine: 0,
        fineHz: raw.fineA * LEGACY_SAMPLE_RATE / 2 ** 22,
        level: 1, pulseWidth: 0.5, phase: (raw.phase & 511) / 512,
      },
      {
        wave: waveFor(raw.waveB), tune: raw.tuneB, fine: 0,
        fineHz: raw.fineB * LEGACY_SAMPLE_RATE / 2 ** 22,
        level: 1, pulseWidth: clamp(0.5 - (raw.pulseWidth ?? 0) / 256),
      },
    ],
    balance: 1 - 2 * blend,
    mixMode: fmAmount ? 'fm' : ringAmount ? 'ring' : sync ? 'sync' : 'mix',
    fmAmount,
    ringAmount,
    sync,
    filter: {
      mode: FILTER_MODES[raw.filterMode] ?? 'bypass',
      cutoff: cutoffPosition,
      cutoffHz,
      legacy: true,
      resonance: clamp(1 - raw.resonance / 32_767),
      envAmount: clamp((raw.filterEnvelope - 500) / 31_500, -1, 1),
      envOctaves: Math.log2(1.05) * raw.filterEnvelope / 512,
    },
    filterEnv: { ...envelope },
    ampEnv: envelope,
    lfo: {
      wave: raw.lfoWave === 1 ? 'square' : 'sine',
      rate: clamp(raw.lfoRate, 0, 50),
      sync: false,
      amount: clamp(raw.lfoAmount / 256, -1, 1),
      target: ['pitch', 'resonance', 'filter', 'pitch'][raw.lfoTarget] ?? 'pitch',
    },
    drive: clamp(raw.driveMix / 128) * clamp((9 - raw.driveIndex) / 9),
    driveCurve: raw.driveShape,
    driveThreshold: clamp(raw.driveIndex, 0, 9),
    driveMix: clamp(raw.driveMix / 128),
    delay: {
      time: delay.time,
      feedback: delay.feedback,
      mix: clamp(raw.delaySend / 128),
      pan: delay.pan,
      pingPong: false,
    },
  };
}

export function decodeLegacyPattern(input) {
  if (!(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input)) {
    throw new Error('Choose a TS404 V1.0A pattern file.');
  }
  const bytes = ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = 'V1.0A\0';
  if (bytes.length < 30 || !Array.from(signature).every((letter, index) => bytes[index] === letter.charCodeAt(0))) {
    throw new Error('Choose a TS404 V1.0A pattern file.');
  }

  const flags = view.getUint16(16, true);
  const voiceCount = view.getUint16(20, true);
  const patternCount = view.getUint16(22, true);
  const songLength = view.getUint16(24, true);
  if ((flags & ~15) || voiceCount < 1 || voiceCount > 8 || patternCount < 1 || patternCount > 64 || songLength > 512) {
    throw new Error('The TS404 pattern has an unsupported layout.');
  }

  const tableOffset = 30 + 36 * voiceCount;
  if (tableOffset + 4 > bytes.length) throw new Error('The TS404 pattern is incomplete.');
  const tableLength = view.getUint32(tableOffset, true);
  if (tableLength > 1024) throw new Error('The TS404 pattern has an unsupported wavetable size.');

  const tableStart = tableOffset + 4;
  const delayOffset = tableStart + 2 * tableLength;
  const patchStart = delayOffset + 32;
  const patchBytesPerVoice = PATCH_FIELDS.reduce((total, [, length, , flag]) => (
    !flag || (flags & flag) ? total + length : total
  ), 0);
  const tempoOffset = patchStart + voiceCount * patchBytesPerVoice;
  const stepStart = tempoOffset + 4;
  const laneLength = STEPS_PER_PATTERN * voiceCount * patternCount;
  const songStart = stepStart + 4 * laneLength;
  if (songStart + songLength !== bytes.length) {
    throw new Error('The TS404 pattern size does not match its header.');
  }

  const bpm = view.getInt32(tempoOffset, true);
  if (bpm < 1 || bpm > 999) throw new Error('The TS404 pattern has an invalid tempo.');
  const masterVolume = clamp(view.getUint16(18, true) / 256);
  const wavetable = Array.from({ length: tableLength }, (_, index) => (
    view.getInt16(tableStart + 2 * index, true) / 32_768
  ));
  // The two stored delay-settings blocks load into the same variables.
  const delay = {
    pan: clamp(view.getInt32(delayOffset + 20, true) / 64, -1, 1),
    feedback: clamp(view.getInt32(delayOffset + 24, true) / 128, 0, 0.92),
    time: clamp(view.getInt32(delayOffset + 28, true) / 4, 0.125, 2),
  };

  const rawVoices = Array.from({ length: voiceCount }, () => ({}));
  readFields(view, 30, rawVoices, OSCILLATOR_FIELDS, flags);
  readFields(view, patchStart, rawVoices, PATCH_FIELDS, flags);
  const voices = rawVoices.map((raw) => decodeVoice(raw, delay));

  const patterns = Array.from({ length: patternCount }, (_, pattern) => ({
    tracks: voices.map((_, voice) => {
      const first = stepStart + (pattern + voice * patternCount) * STEPS_PER_PATTERN;
      return Array.from({ length: STEPS_PER_PATTERN }, (_, step) => {
        const index = first + step;
        const pitch = bytes[index];
        if (pitch > 95) throw new Error('The TS404 pattern contains an invalid note.');
        const glide = Boolean(bytes[index + 2 * laneLength]);
        // The fourth lane is reserved in this executable. Slides target the
        // following pitch even when that step's gate is off.
        const decoded = { note: pitch + 21, gate: Boolean(bytes[index + laneLength]), glide, accent: false };
        if (glide) decoded.glideTo = bytes[first + (step + 1) % STEPS_PER_PATTERN] + 21;
        return decoded;
      });
    }),
  }));

  const playlist = Array.from(bytes.subarray(songStart));
  if (playlist.some((index) => index >= patternCount)) {
    throw new Error('The TS404 playlist points to a missing pattern.');
  }

  return { bpm, masterVolume, voices, patterns, playlist, wavetable, flags };
}
