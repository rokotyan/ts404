import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { decodeLegacyPattern } from './legacy-pattern.mjs';
import { renderWav } from './synth-core.mjs';

const sampleRate = 44_100;
const bytesPerFrame = 4;
const envelopeHop = 220;
const maxLag = Math.round(sampleRate / 2);
const bandEdges = [0, 80, 160, 320, 640, 1280, 2560, 5120, sampleRate / 2];
const fftSize = 4096;
const round = (value, digits = 3) => Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
const decibels = (amplitude) => 20 * Math.log10(amplitude);

function readPcm(bytes) {
  if (bytes.length < bytesPerFrame || bytes.length % 2 !== 0) {
    throw new Error('Expected a nonempty, interleaved signed 16-bit stereo PCM stream.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    frames: Math.floor(view.byteLength / bytesPerFrame),
    at(frame, channel) {
      return view.getInt16(frame * bytesPerFrame + channel * 2, true) / 32768;
    },
  };
}

function levels(audio, start = 0, frames = audio.frames) {
  const squares = [0, 0];
  let peak = 0;
  let clipped = 0;
  for (let frame = start; frame < start + frames; frame++) {
    for (let channel = 0; channel < 2; channel++) {
      const sample = audio.at(frame, channel);
      const magnitude = Math.abs(sample);
      squares[channel] += sample * sample;
      peak = Math.max(peak, magnitude);
      if (magnitude >= 32767 / 32768) clipped++;
    }
  }
  const rms = Math.sqrt((squares[0] + squares[1]) / (2 * frames));
  return {
    seconds: round(frames / sampleRate, 6),
    rmsDbfs: round(decibels(rms)),
    leftRmsDbfs: round(decibels(Math.sqrt(squares[0] / frames))),
    rightRmsDbfs: round(decibels(Math.sqrt(squares[1] / frames))),
    peakDbfs: round(decibels(peak)),
    clippedSamples: clipped,
  };
}

function envelope(audio) {
  const limit = Math.min(audio.frames, 20 * sampleRate);
  const power = Array.from({ length: Math.floor(limit / envelopeHop) }, (_, index) => {
    const start = index * envelopeHop;
    let sum = 0;
    for (let i = start; i < start + envelopeHop; i++) {
      sum += audio.at(i, 0) ** 2 + audio.at(i, 1) ** 2;
    }
    return sum / (2 * envelopeHop);
  });
  return power.map((_, index) => {
    const first = Math.max(0, index - 2);
    const end = Math.min(power.length, index + 3);
    let sum = 0;
    for (let i = first; i < end; i++) sum += power[i];
    return Math.sqrt(sum / (end - first));
  });
}

function overlap(referenceLength, webLength, lag) {
  const referenceStart = Math.max(0, lag);
  const webStart = Math.max(0, -lag);
  const frames = Math.min(referenceLength - referenceStart, webLength - webStart);
  return { referenceStart, webStart, frames };
}

function envelopeCorrelation(reference, web, lag) {
  const { referenceStart, webStart, frames } = overlap(reference.length, web.length, lag);
  const minimum = Math.min(reference.length, web.length) * 0.75;
  if (frames < Math.max(3, minimum)) return -Infinity;
  let sumA = 0;
  let sumB = 0;
  let squaresA = 0;
  let squaresB = 0;
  let product = 0;
  for (let index = 0; index < frames; index++) {
    const a = reference[referenceStart + index];
    const b = web[webStart + index];
    sumA += a;
    sumB += b;
    squaresA += a * a;
    squaresB += b * b;
    product += a * b;
  }
  const denominator = Math.sqrt((squaresA - sumA ** 2 / frames) * (squaresB - sumB ** 2 / frames));
  return denominator > 0 ? (product - sumA * sumB / frames) / denominator : -Infinity;
}

function waveformMetrics(reference, web, lag, stride = 1, limit = Infinity) {
  const points = overlap(reference.frames, web.frames, lag);
  const frames = Math.min(points.frames, limit);
  if (frames < Math.min(100, reference.frames, web.frames)) {
    return { correlation: null, webToReferenceGainDb: null };
  }
  let referencePower = 0;
  let webPower = 0;
  let product = 0;
  let differentSamples = 0;
  let peakDifference = 0;
  for (let frame = 0; frame < frames; frame += stride) {
    for (let channel = 0; channel < 2; channel++) {
      const a = reference.at(points.referenceStart + frame, channel);
      const b = web.at(points.webStart + frame, channel);
      referencePower += a * a;
      webPower += b * b;
      product += a * b;
      if (a !== b) differentSamples++;
      peakDifference = Math.max(peakDifference, Math.abs(a - b));
    }
  }
  const denominator = Math.sqrt(referencePower * webPower);
  return {
    correlation: denominator ? product / denominator : null,
    webToReferenceGainDb: round(decibels(Math.sqrt(referencePower / webPower))),
    differentSamples,
    peakDifferencePcm16: Math.round(peakDifference * 32768),
  };
}

function align(reference, web, manualLag) {
  const sourceEnvelope = envelope(reference);
  const webEnvelope = envelope(web);
  if (manualLag !== undefined) {
    const { frames } = overlap(reference.frames, web.frames, manualLag);
    if (frames < 1) throw new Error('The fixed delay leaves no audio in common.');
    return {
      lag: manualLag,
      referenceDelayMs: round(1000 * manualLag / sampleRate),
      envelopeCorrelation: round(envelopeCorrelation(sourceEnvelope, webEnvelope, Math.round(manualLag / envelopeHop))),
      method: 'fixed delay',
    };
  }

  const maxHops = Math.floor(maxLag / envelopeHop);
  let estimate = 0;
  let score = envelopeCorrelation(sourceEnvelope, webEnvelope, 0);
  let bestEstimate = score;
  for (let hop = 1; hop <= maxHops; hop++) {
    for (const sign of [-1, 1]) {
      const candidate = sign * hop;
      const correlation = envelopeCorrelation(sourceEnvelope, webEnvelope, candidate);
      // Repeated notes yield many plausible shifts. Favor near-zero shifts
      // before searching for a sample-level match.
      const estimateScore = correlation - 0.15 * hop / maxHops;
      if (estimateScore > bestEstimate + 0.002) {
        score = correlation;
        bestEstimate = estimateScore;
        estimate = candidate * envelopeHop;
      }
    }
  }

  if (score < 0.3) estimate = 0;
  let lag = estimate;
  let bestWaveform = 0.8;
  for (let candidate = estimate - envelopeHop; candidate <= estimate + envelopeHop; candidate++) {
    const { correlation } = waveformMetrics(reference, web, candidate, 17, sampleRate * 3);
    if (correlation > bestWaveform) {
      bestWaveform = correlation;
      lag = candidate;
    }
  }
  return {
    lag,
    referenceDelayMs: round(1000 * lag / sampleRate),
    envelopeCorrelation: round(envelopeCorrelation(sourceEnvelope, webEnvelope, Math.round(lag / envelopeHop))),
    method: bestWaveform > 0.8 ? 'envelope + waveform' : score >= 0.3 ? 'envelope' : 'no reliable alignment',
  };
}

function fft(real, imaginary) {
  const size = real.length;
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j], real[i]];
  }
  for (let length = 2; length <= size; length *= 2) {
    const half = length / 2;
    for (let bin = 0; bin < half; bin++) {
      const phase = -2 * Math.PI * bin / length;
      const cos = Math.cos(phase);
      const sin = Math.sin(phase);
      for (let i = bin; i < size; i += length) {
        const j = i + half;
        const re = real[j] * cos - imaginary[j] * sin;
        const im = real[j] * sin + imaginary[j] * cos;
        real[j] = real[i] - re;
        imaginary[j] = imaginary[i] - im;
        real[i] += re;
        imaginary[i] += im;
      }
    }
  }
}

function bandPower(audio, start, frames) {
  const powers = Array(bandEdges.length - 1).fill(0);
  const window = Float64Array.from({ length: fftSize }, (_, index) =>
    0.5 - 0.5 * Math.cos(2 * Math.PI * index / (fftSize - 1)));
  const real = new Float64Array(fftSize);
  const imaginary = new Float64Array(fftSize);
  const count = Math.min(64, Math.max(1, Math.ceil(frames / (fftSize / 2))));
  for (let block = 0; block < count; block++) {
    const offset = Math.round(block * Math.max(0, frames - fftSize) / Math.max(1, count - 1));
    for (let channel = 0; channel < 2; channel++) {
      const available = Math.min(fftSize, frames - offset);
      for (let index = 0; index < fftSize; index++) {
        real[index] = index < available ? audio.at(start + offset + index, channel) * window[index] : 0;
      }
      imaginary.fill(0);
      fft(real, imaginary);
      let band = 0;
      for (let bin = 1; bin < fftSize / 2; bin++) {
        const hz = bin * sampleRate / fftSize;
        while (hz >= bandEdges[band + 1]) band++;
        powers[band] += real[bin] ** 2 + imaginary[bin] ** 2;
      }
    }
  }
  const total = powers.reduce((sum, power) => sum + power, 0);
  return powers.map((power) => total ? power / total : 0);
}

function compare(reference, web, manualLag) {
  const { lag, ...alignment } = align(reference, web, manualLag);
  const { referenceStart, webStart, frames } = overlap(reference.frames, web.frames, lag);
  const referenceBands = bandPower(reference, referenceStart, frames);
  const webBands = bandPower(web, webStart, frames);
  const waveform = waveformMetrics(reference, web, lag);
  return {
    reference: levels(reference),
    web: levels(web),
    referenceMinusWebMs: round((reference.frames - web.frames) * 1000 / sampleRate),
    aligned: {
      ...alignment,
      overlapSeconds: round(frames / sampleRate, 6),
      waveformCorrelation: round(waveform.correlation),
      webToReferenceGainDb: waveform.webToReferenceGainDb,
      differentSamples: waveform.differentSamples,
      peakDifferencePcm16: waveform.peakDifferencePcm16,
      bands: referenceBands.map((power, index) => ({
        hz: [bandEdges[index], bandEdges[index + 1]],
        referencePowerPercent: round(100 * power, 2),
        webPowerPercent: round(100 * webBands[index], 2),
        webMinusReferenceDb: round(10 * Math.log10(webBands[index] / power), 2),
      })),
    },
  };
}

function run(args) {
  const [referencePath, patternPath, ...options] = args;
  if (!referencePath || !patternPath || options.length % 2) {
    throw new Error('Usage: node web/compare-audio.mjs <windows.raw> <matching.pat> [--loops 1–16] [--lag-ms ms] [--web-wav output.wav]');
  }
  let loops;
  let webPath;
  let manualLag;
  for (let index = 0; index < options.length; index += 2) {
    const [name, value] = options.slice(index, index + 2);
    if (name === '--loops') {
      loops = Number(value);
      if (!Number.isInteger(loops) || loops < 1 || loops > 16) throw new Error('Choose 1–16 loops.');
    } else if (name === '--web-wav') {
      webPath = value;
    } else if (name === '--lag-ms') {
      manualLag = Math.round(Number(value) * sampleRate / 1000);
      if (!Number.isSafeInteger(manualLag)) throw new Error('Choose a numeric fixed delay in milliseconds.');
    } else {
      throw new Error('Unknown option ' + name);
    }
  }

  const referenceBytes = readFileSync(referencePath);
  if (referenceBytes.toString('ascii', 0, 4) === 'RIFF') {
    throw new Error('Expected headerless Windows .raw data in signed 16-bit stereo at 44.1 kHz.');
  }
  const reference = readPcm(referenceBytes);
  const project = decodeLegacyPattern(readFileSync(patternPath));
  const order = project.playlist.length ? project.playlist : [0];
  project.voices.forEach((voice, index) => {
    voice.steps = order.flatMap(pattern => project.patterns[pattern].tracks[index]);
  });
  const framesPerLoop = sampleRate * 60 / (project.bpm * 4) * project.voices[0].steps.length;
  loops ??= Math.min(16, Math.max(1, Math.round(reference.frames / framesPerLoop)));
  const wav = Buffer.from(renderWav(project, { sampleRate, loops }));
  const web = readPcm(wav.subarray(44));
  const report = {
    pattern: basename(patternPath), bpm: project.bpm, sampleRate, loops,
    discardedReferenceBytes: referenceBytes.length % bytesPerFrame,
    ...compare(reference, web, manualLag),
  };
  if (webPath) writeFileSync(webPath, wav, { flag: 'wx' });
  console.log(JSON.stringify(report, null, 2));
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
