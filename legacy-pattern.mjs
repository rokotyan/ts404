const LEGACY_SAMPLE_RATE = 44_100;
const STEPS_PER_PATTERN = 16;
const MAX_VOICES = 8;
const VOICE_LINK_OFFSET = 30;
const SIGNATURE = 'V1.0A\0';
const WAVEFORMS = ['saw', 'square', 'sine', '303', 'custom'];
const FILTER_MODES = ['lp12', 'lp24', 'hp12', 'bp', 'bypass'];

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

// The native reader stores parameters in field-major arrays. Optional arrays
// appear only when their bit is set in the V1.0A header.
const OSCILLATOR_FIELDS = [
  ['', MAX_VOICES], // The voice link matrix is relocated separately when tracks change.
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

function patternLayout(flags, voiceCount, patternCount, songLength, tableLength) {
  const tableOffset = 30 + 36 * voiceCount;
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
  return { flags, voiceCount, patternCount, songLength, tableOffset, tableLength, tableStart,
    delayOffset, patchStart, tempoOffset, stepStart, laneLength, songStart, length: songStart + songLength };
}

function readPattern(input) {
  if (!(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input)) {
    throw new Error('Choose a TS404 V1.0A pattern file.');
  }
  const bytes = ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 30 || !Array.from(SIGNATURE).every((letter, index) => bytes[index] === letter.charCodeAt(0))) {
    throw new Error('Choose a TS404 V1.0A pattern file.');
  }

  const flags = view.getUint16(16, true);
  const voiceCount = view.getUint16(20, true);
  const patternCount = view.getUint16(22, true);
  const songLength = view.getUint16(24, true);
  if ((flags & ~15) || voiceCount < 1 || voiceCount > MAX_VOICES || patternCount < 1 || patternCount > 64 || songLength > 512) {
    throw new Error('The TS404 pattern has an unsupported layout.');
  }

  const tableOffset = 30 + 36 * voiceCount;
  if (tableOffset + 4 > bytes.length) throw new Error('The TS404 pattern is incomplete.');
  const tableLength = view.getUint32(tableOffset, true);
  if (tableLength > 1024) throw new Error('The TS404 pattern has an unsupported wavetable size.');

  const layout = patternLayout(flags, voiceCount, patternCount, songLength, tableLength);
  if (layout.length !== bytes.length) {
    throw new Error('The TS404 pattern size does not match its header.');
  }
  return { ...layout, bytes, view };
}

function decodePattern(layout) {
  const { bytes, view, flags, voiceCount, patternCount, tableLength, tableStart,
    delayOffset, patchStart, tempoOffset, stepStart, laneLength, songStart } = layout;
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

export function decodeLegacyPattern(input) {
  return decodePattern(readPattern(input));
}

const parameter = (value, fallback, min = 0, max = 1) =>
  Number.isFinite(value) ? clamp(value, min, max) : fallback;

function unsupported(feature) {
  throw new Error(`Windows .pat cannot save ${feature}. Use Save web pattern to keep these settings.`);
}

function validateVoice(voice, allowApproximate) {
  if (!voice || typeof voice !== 'object') unsupported('a missing track patch');
  if (!voice.filter?.legacy && !allowApproximate) unsupported('the modern synth without conversion');
  if (voice.muted || (voice.pan ?? 0) !== 0) unsupported('track mute or pan');
  if (voice.effects?.length) unsupported('track insert effects');
  if (['attack', 'decay', 'release'].some((stage) => (
    Number.isFinite(voice.ampEnv?.[stage + 'Curve']) || Number.isFinite(voice.filterEnv?.[stage + 'Curve'])
  ))) unsupported('custom envelope curves');

  const { lfo, oscillators = [] } = voice;
  if (lfo?.amount && ['pulseWidth', 'amp'].includes(lfo.target)) unsupported('this LFO target');
  if (voice.filter?.legacy) {
    if (voice.followPitchOnRests === false) unsupported('the Follow pitch on rests setting');
    const [a, b] = oscillators;
    if (oscillators.some((osc) => osc && (!WAVEFORMS.includes(osc.wave ?? 'saw')
      || (osc.level ?? 1) !== 1 || (osc.fine ?? 0) !== 0))) unsupported('these oscillator settings');
    if (a?.wave === 'square' && (a.pulseWidth ?? 0.5) !== 0.5) unsupported('oscillator 1 pulse width');
    if ((b?.phase ?? 0) !== 0) unsupported('oscillator 2 phase');
    if (voice.drive > 0 && !(voice.driveMix > 0)) unsupported('modern drive on a legacy track');
    if (lfo?.amount && (lfo.sync || !['sine', 'square'].includes(lfo.wave ?? 'sine'))) unsupported('these LFO settings');
  }

  if (!Array.isArray(voice.steps) || voice.steps.length !== STEPS_PER_PATTERN) unsupported('a pattern outside the 16-step layout');
  voice.steps.forEach((step, index, steps) => {
    if (step?.substeps) unsupported('subdivided steps');
    if (step?.accent || (Number.isFinite(step?.velocity) && step.velocity !== 1)) unsupported('step accent or velocity');
    if (!Number.isInteger(step?.note) || step.note < 21 || step.note > 116) unsupported('notes outside MIDI 21–116');
    if (step.glide && Number.isFinite(step.glideTo) && step.glideTo !== steps[(index + 1) % steps.length]?.note) {
      unsupported('a slide target other than the following step');
    }
  });
}

function voiceFields(voice, bpm) {
  const modern = !voice.filter?.legacy;
  const [a = {}, b = {}] = voice.oscillators ?? [];
  const { filter = {}, lfo = {}, ampEnv = {}, delay = {} } = voice;
  const envelopePeak = 2 ** 21;
  const duration = (name, fallback) => Math.max(1, LEGACY_SAMPLE_RATE * parameter(ampEnv[name], fallback, 0, 12));
  const sustain = parameter(ampEnv.sustain, 0.72);
  const balance = parameter(voice.balance, 0, -1, 1);
  const levelA = parameter(a.level, 1) * Math.min(1, 1 - balance);
  const levelB = parameter(b.level, 1) * Math.min(1, 1 + balance);
  const oscillatorGain = modern ? clamp(levelA + levelB) : 1;
  const volume = parameter(voice.volume, modern ? 0.72 : 1);
  const drive = parameter(voice.drive, 0);
  const wave = (source, fallback) => {
    if (source === 'triangle') return WAVEFORMS.indexOf('sine');
    const index = WAVEFORMS.indexOf(source);
    return index < 0 ? WAVEFORMS.indexOf(fallback) : index;
  };
  const tuneA = parameter(a.tune, 0, -48, 48);
  const tuneB = parameter(b.tune, -12, -48, 48);
  const note = voice.steps?.find((step) => step.gate)?.note ?? 45;
  const fine = (oscillator, tune) => {
    const fineHz = parameter(oscillator.fineHz, 0, -5_000, 5_000);
    const baseHz = 440 * 2 ** ((note + Math.round(tune) - 69) / 12);
    const offset = tune - Math.round(tune) + parameter(oscillator.fine, 0, -100, 100) / 100;
    const approximated = modern ? baseHz * (2 ** (offset / 12) - 1) : 0;
    return Math.round(clamp(fineHz + approximated, -5_000, 5_000) * 2 ** 22 / LEGACY_SAMPLE_RATE);
  };
  const target = { pitch: 0, resonance: 1, filter: 2, cutoff: 2 }[lfo.target] ?? 2;

  return {
    waveA: wave(a.wave, '303'), waveB: wave(b.wave, 'square'),
    tuneA: Math.round(tuneA), tuneB: Math.round(tuneB),
    fineA: fine(a, tuneA), fineB: fine(b, tuneB),
    mix: Math.round(modern && oscillatorGain > 0 ? 256 * levelA / (levelA + levelB) : (1 - balance) * 128),
    phase: Math.min(511, Math.round(parameter(a.phase, 0) * 512)),
    delaySend: Math.round(parameter(delay.mix, 0) * Number(oscillatorGain > 0) * 128),
    driveShape: voice.driveCurve === 1 ? 1 : 2,
    driveMix: Math.round(parameter(voice.driveMix, modern ? drive : 0) * 128),
    driveIndex: Math.round(parameter(voice.driveThreshold, modern ? (1 - drive) * 9 : 0, 0, 9)),
    filterMode: Math.max(FILTER_MODES.indexOf(filter.mode ?? 'lp24'), 0),
    cutoff: Math.round(1 + parameter(filter.cutoff, 0.55) * 16_383),
    resonance: Math.round((1 - parameter(filter.resonance, 0.6)) * 32_767),
    filterEnvelope: Math.round(Number.isFinite(filter.envOctaves)
      ? filter.envOctaves * 512 / Math.log2(1.05) : parameter(filter.envAmount, 0.33, -1, 1) * 31_500 + 500),
    lfoAmount: Math.round(parameter(lfo.amount, 0, -1, 1) * 256),
    lfoRate: clamp(parameter(lfo.rate, 1.6, 0, 50) * (lfo.sync ? bpm / 60 : 1), 0, 50),
    lfoTarget: target,
    lfoWave: lfo.wave === 'square' ? 1 : 0,
    ring: Math.round(parameter(voice.ringAmount, voice.mixMode === 'ring' ? 1 : 0) * 256),
    fm: voice.mixMode === 'fm' ? Math.round(parameter(voice.fmAmount, 0.35) * 256) : 0,
    sync: Number(Boolean(voice.sync) || voice.mixMode === 'sync'),
    pulseWidth: Math.round((0.5 - parameter(b.pulseWidth, 0.5)) * 256),
    attackIncrement: Number.isFinite(ampEnv.attackIncrement) ? ampEnv.attackIncrement : envelopePeak / duration('attack', 0.004),
    decayMultiplier: parameter(ampEnv.decayMultiplier, Math.max(sustain, 0.00003) ** (1 / duration('decay', 0.22))),
    sustainSamples: Math.round(parameter(ampEnv.hold, 10, 0, 10) * LEGACY_SAMPLE_RATE),
    releaseMultiplier: parameter(ampEnv.releaseMultiplier, 0.01 ** (1 / duration('release', 0.065))),
    sustainLevel: Math.round(sustain * 32_768),
    gateLength: parameter(voice.gateLength, 0.76),
    volume: Math.round(volume * oscillatorGain * 128),
  };
}

function sourceVoiceIndices(voices, original) {
  const hasProvenance = voices.some((voice) => Number.isInteger(voice.legacyVoiceIndex));
  return voices.map((voice, index) => {
    const previous = hasProvenance ? voice.legacyVoiceIndex : index;
    return previous >= 0 && previous < (original?.voiceCount ?? 0) ? previous : -1;
  });
}

function writeFields(output, original, data, originals, indices, names, offset, originalOffset) {
  for (const [name, size, type, flag] of names) {
    const existed = original && (!flag || (original.flags & flag));
    if (!flag || (output.flags & flag)) {
      for (let index = 0; index < data.length; index++) {
        const previousIndex = indices[index];
        const previous = existed && previousIndex >= 0;
        const start = offset + index * size;
        if (previous) {
          const from = originalOffset + previousIndex * size;
          output.bytes.set(original.bytes.subarray(from, from + size), start);
        }
        if (!name || (previous && data[index][name] === originals[previousIndex][name])) continue;
        const value = data[index][name];
        if (type === 'float') {
          if (size === 8) output.view.setFloat64(start, value, true);
          else output.view.setFloat32(start, value, true);
        } else if (size === 2) output.view.setInt16(start, value, true);
        else output.view.setInt32(start, value, true);
      }
      offset += size * output.voiceCount;
    }
    if (existed) originalOffset += size * original.voiceCount;
  }
}

function writeVoiceLinks(output, original, data, originals, indices) {
  const unchangedOrder = original?.voiceCount === data.length && indices.every((previous, index) => previous === index);
  const sameWaves = (one, other) => one?.waveA === other?.waveA && one?.waveB === other?.waveB;
  const editedWaves = data.map((voice, index) => !sameWaves(voice, originals[indices[index]]));

  indices.forEach((previous, index) => {
    const from = VOICE_LINK_OFFSET + index * MAX_VOICES;
    const row = output.bytes.subarray(from, from + MAX_VOICES);
    if (!unchangedOrder) {
      row.fill(0);
      if (previous >= 0) {
        const oldRow = VOICE_LINK_OFFSET + previous * MAX_VOICES;
        indices.forEach((oldPeer, peer) => {
          if (oldPeer >= 0 && (index === peer || oldPeer !== previous)) row[peer] = original.bytes[oldRow + oldPeer];
        });
      }
    }

    // Windows installs waveforms only for enabled links. Keep new voices
    // enabled and unlink waveform edits that would otherwise overwrite a peer.
    if (!unchangedOrder || editedWaves[index]) row[index] ||= 1;
    data.forEach((peer, peerIndex) => {
      if (row[peerIndex] && (!unchangedOrder || editedWaves[index] || editedWaves[peerIndex])
          && !sameWaves(data[index], peer)) {
        row[peerIndex] = 0;
        row[index] ||= 1;
        output.bytes[VOICE_LINK_OFFSET + peerIndex * (MAX_VOICES + 1)] ||= 1;
      }
    });
  });
}

function delayFields(voice, bpm, previous) {
  const delay = voice.delay ?? {};
  const legacy = Boolean(voice.filter?.legacy);
  const send = Math.round(parameter(delay.mix, 0) * 128);
  const beats = parameter(delay.time, 0.5, 0.03125, 8);
  const seconds = Number.isFinite(delay.seconds) ? delay.seconds * bpm / 60 : beats;
  const time = legacy ? beats : seconds;
  if (legacy && send > 0) {
    if (delay.pingPong) unsupported('ping-pong delay on a legacy track');
    if (Math.abs(seconds - beats) > 1e-8) unsupported('delay in absolute seconds');
    if (time !== previous?.time && (time < 0.25 || time > 2 || !Number.isInteger(time * 4))) {
      unsupported('this delay time, which must be ¼–2 beats in quarter-beat increments');
    }
  }
  return [
    Math.round(parameter(delay.pan, 0, -1, 1) * 64),
    Math.round(parameter(delay.feedback, 0.33, 0, 0.92) * 128),
    time === 0.125 && previous?.time === time ? 0 : Math.round(clamp(time, 0.25, 2) * 4),
  ];
}

function writeDelay(output, original, decoded, voices, bpm) {
  const previous = decoded?.voices[0].delay;
  const sends = voices.filter((voice) => Math.round(parameter(voice.delay?.mix, 0) * 128) > 0);
  const [first, ...others] = (sends.length ? sends : [voices[0]]).map((voice) => delayFields(voice, bpm, previous));
  if (others.some((fields) => fields.some((value, index) => value !== first[index]))) {
    unsupported('different delay settings on tracks that send to the shared delay');
  }
  const { bytes, view, delayOffset } = output;
  if (original) bytes.set(original.bytes.subarray(original.delayOffset, original.patchStart), delayOffset);
  const originalFields = decoded && delayFields(decoded.voices[0], decoded.bpm, previous);
  first.forEach((value, index) => {
    if (originalFields && value === originalFields[index]) return;
    view.setInt32(delayOffset + 4 + index * 4, value, true);
    view.setInt32(delayOffset + 20 + index * 4, value, true);
  });
}

function wavetableSamples(input) {
  if ((!Array.isArray(input) && !ArrayBuffer.isView(input)) || !(input.length >= 2)) return null;
  return Int16Array.from(Array.prototype.slice.call(input, 0, 4_096), (sample) => (
    Math.min(32_767, Math.trunc(parameter(sample, 0, -1, 1) * 32_768))
  ));
}

function sameTable(first, next) {
  return first.length === next.length && first.every((value, index) => value === next[index]);
}

function exportWavetable(project, decoded) {
  const original = wavetableSamples(decoded?.wavetable);
  const global = wavetableSamples(project.wavetable) ?? original;
  const tables = project.wavetables?.map(wavetableSamples) ?? [];
  const uses = tables.filter(Boolean);
  for (const voice of project.voices) {
    voice.oscillators?.forEach((oscillator, index) => {
      const own = wavetableSamples(oscillator?.table);
      if (own) uses.push(own);
      if (oscillator?.wave !== 'custom') return;
      const table = own ?? tables[index] ?? global;
      if (!table) unsupported('a custom oscillator without a wavetable');
      uses.push(table);
    });
  }
  const table = uses[0] ?? global;
  if (table && uses.some((other) => !sameTable(table, other))) unsupported('multiple independent wavetables');
  if (!table && decoded) return Int16Array.from(decoded.wavetable, (sample) => sample * 32_768);
  if (table && (table.length === 1024 || (original && sameTable(table, original)))) return table;

  // The native oscillator reads a 1024-sample cycle. Render smaller web tables
  // to that size with the same sample selection as the legacy oscillator.
  return Int16Array.from({ length: 1024 }, (_, index) => table
    ? table[Math.floor(index * table.length / 1024)] : Math.trunc(32_767 * Math.sin(index * Math.PI / 512)));
}

function writeSteps(output, original, patternIndex, voices, indices) {
  const { bytes, stepStart, laneLength } = output;
  voices.forEach((voice, track) => {
    const previous = indices[track];
    const originalFirst = previous >= 0
      ? original.stepStart + (patternIndex + previous * original.patternCount) * STEPS_PER_PATTERN : -1;
    voice.steps.forEach((step, index) => {
      const at = stepStart + track * STEPS_PER_PATTERN + index;
      bytes[at] = step.note - 21;
      [step.gate, step.glide].forEach((value, lane) => {
        const old = originalFirst >= 0 ? original.bytes[originalFirst + index + original.laneLength * (lane + 1)] : 0;
        bytes[at + laneLength * (lane + 1)] = Boolean(value) === Boolean(old) ? old : Number(Boolean(value));
      });
      if (originalFirst >= 0) bytes[at + 3 * laneLength] = original.bytes[originalFirst + index + 3 * original.laneLength];
    });
  });
}

export function encodeLegacyPattern(project, { original, patternIndex = 0, allowApproximate = false } = {}) {
  const { bpm, voices } = project ?? {};
  if (!Array.isArray(voices) || voices.length < 1 || voices.length > MAX_VOICES) unsupported('this number of tracks');
  if (!Number.isInteger(bpm) || bpm < 1 || bpm > 999) unsupported('this tempo');
  for (const voice of voices) validateVoice(voice, allowApproximate);

  const source = original == null ? null : readPattern(original);
  const decoded = source && decodePattern(source);
  if (source && (!Number.isInteger(patternIndex) || patternIndex < 0 || patternIndex >= source.patternCount)) {
    throw new Error('The original .pat does not contain the selected pattern.');
  }
  const previousVoices = decoded?.voices.map((voice) => voiceFields(voice, decoded.bpm)) ?? [];
  const indices = sourceVoiceIndices(voices, source);
  const data = voices.map((voice) => voiceFields(voice, bpm));
  const optionalFields = [['fm', 0, 1], ['volume', 128, 2], ['pulseWidth', 0, 4], ['sync', 0, 8]];
  const flags = optionalFields.reduce((mask, [name, fallback, bit]) => (
    data.some((voice) => voice[name] !== fallback) ? mask | bit : mask
  ), decoded?.flags ?? 15);
  const wavetable = exportWavetable(project, decoded);
  const playlist = source?.patternCount === 1 ? decoded.playlist : [0];
  const layout = patternLayout(flags, voices.length, 1, playlist.length, wavetable.length);
  const bytes = new Uint8Array(layout.length);
  const view = new DataView(bytes.buffer);
  const output = { ...layout, bytes, view };
  if (source) bytes.set(source.bytes.subarray(0, 30));
  else bytes.set(Array.from(SIGNATURE, (letter) => letter.charCodeAt(0)));

  view.setUint16(16, flags, true);
  const master = Math.round(parameter(project.master ?? project.masterVolume, decoded?.masterVolume ?? 0.8) * 256);
  if (!decoded || master !== Math.round(decoded.masterVolume * 256)) view.setUint16(18, master, true);
  view.setUint16(20, voices.length, true);
  view.setUint16(22, 1, true);
  view.setUint16(24, playlist.length, true);
  view.setUint32(layout.tableOffset, wavetable.length, true);
  wavetable.forEach((value, index) => view.setInt16(layout.tableStart + index * 2, value, true));
  writeDelay(output, source, decoded, voices, bpm);
  writeFields(output, source, data, previousVoices, indices, OSCILLATOR_FIELDS, 30, 30);
  writeVoiceLinks(output, source, data, previousVoices, indices);
  writeFields(output, source, data, previousVoices, indices, PATCH_FIELDS, layout.patchStart, source?.patchStart);
  view.setInt32(layout.tempoOffset, bpm, true);
  writeSteps(output, source, patternIndex, voices, indices);
  bytes.set(playlist, layout.songStart);
  return bytes;
}
