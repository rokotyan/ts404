import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlaybackEngine, createVoice, renderWav } from '../synth-core.mjs';

const sampleRate = 48_000;
const stepFrames = 6_000;
const pad = { id: 'pad', sampleId: 'sample', volume: 1, pan: 0, tune: 0 };
const drums = { master: 1, tracks: [pad] };

function sample(channels, rate = sampleRate) {
  return { id: 'sample', sampleRate: rate, channels: channels.map((channel) => Float32Array.from(channel)) };
}

function playback(project, samples, start = true) {
  const engine = createPlaybackEngine(sampleRate, project);
  engine.setDrumSamples(samples);
  if (start) engine.start();
  return engine;
}

function render(engine, frames, blockSize = frames) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let offset = 0; offset < frames; offset += blockSize) {
    engine.render(left.subarray(offset, offset + blockSize), right.subarray(offset, offset + blockSize));
  }
  return [left, right];
}

function assertSample(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} differs from ${expected}`);
}

test('drum-only subdivisions trigger sample-accurately at their event velocity', () => {
  const project = { bpm: 120, drums, drumSteps: { pad: [[1, 0.5, 0.25, 1], 0] } };
  const samples = [sample([[0.2]])];
  const audio = render(playback(project, samples), stepFrames * 2, 128);
  assert.deepEqual(audio, render(playback(project, samples), stepFrames * 2));
  assert.deepEqual(audio[0], audio[1]);
  const hits = [...audio[0].keys()].filter((frame) => audio[0][frame] !== 0);
  assert.deepEqual(hits, [0, 1500, 3000, 4500]);
  hits.forEach((frame, index) => assertSample(audio[0][frame], [0.2, 0.1, 0.05, 0.2][index]));
});

test('one-shot audition works when stopped and interpolates both sample channels', () => {
  const samples = [sample([[0.8, 0], [0.4, 0]], 24_000)];
  const engine = playback({ drums }, samples, false);
  assert.equal(engine.auditionDrum('missing'), false);
  assert.equal(engine.auditionDrum('pad', 0.5), true);
  const [left, right] = render(engine, 4);
  assertSample(left[0], 0.4);
  assertSample(right[0], 0.2);
  assertSample(left[1], 0.2);
  assertSample(right[1], 0.1);
  assert.equal(engine.playing, false);
});

test('trim, pitch, level, and pan affect a single pad', () => {
  const signal = Float32Array.from({ length: 2048 }, (_, index) => index / 4096);
  const trimmed = { ...pad, trimStart: 0.25, trimEnd: 0.75, tune: 12, pan: 1, volume: 0.5 };
  const engine = playback({ drums: { master: 1, tracks: [trimmed] } }, [sample([signal])], false);
  engine.auditionDrum('pad');
  const [left, right] = render(engine, 520);
  assert.ok(left.every((value) => value === 0));
  assertSample(right[0], 0);
  assertSample(right[150], signal[512 + 2 * 150] * 0.5);
  assert.ok(right.subarray(512).every((value) => value === 0));
});

test('every shared insert effect processes only its assigned drum track', () => {
  const signal = Float32Array.from({ length: 1024 }, (_, index) => Math.cos(2 * Math.PI * 480 * index / sampleRate) * 0.3);
  const samples = [sample([signal])];
  const tracks = [{ ...pad, pan: -1 }, { ...pad, id: 'other', pan: 1 }];
  const run = (effects = []) => render(playback({
    bpm: 120, drums: { master: 1, tracks: [{ ...tracks[0], effects }, tracks[1]] },
    drumSteps: { pad: [1, 0], other: [1, 0] },
  }, samples), stepFrames * 2, 128);
  const [dryLeft, dryRight] = run();
  const presets = { chorus: {}, reverb: {}, eq: { low: 12 }, graphicEq: { outputDb: 6 },
    compressor: {}, bitcrusher: {}, tremolo: {} };
  for (const [type, params] of Object.entries(presets)) {
    const effect = { id: type, type, params, enabled: true };
    const [left, right] = run([effect]);
    assert.ok(left.some((value, index) => Math.abs(value - dryLeft[index]) > 0.0001), type);
    assert.deepEqual(right, dryRight, type);
    assert.deepEqual(run([{ ...effect, enabled: false }]), [dryLeft, dryRight], type);
  }
});

test('drum attacks and tails bypass a synth patch crossfade', () => {
  const patch = (wave) => ({ bpm: 120, voices: [{ ...createVoice(), muted: true,
    steps: [{ gate: false }], oscillators: [{ wave }, { wave: 'sine' }] }], drumSteps: { pad: [1] } });
  const project = { drums, continueCompatiblePatches: true, segments: [patch('sine'), patch('saw')] };
  const samples = [sample([new Float32Array(stepFrames + 24).fill(0.1)])];
  const engine = playback(project, samples);
  assert.equal(engine.segments[1].continuesPrevious, false);
  const [left] = render(engine, stepFrames + 25, 128);
  assertSample(left[stepFrames - 1], 0.1);
  assertSample(left[stepFrames], 0.2);
  assertSample(left[stepFrames + 23], 0.2);
  assertSample(left[stepFrames + 24], 0.1);
});

test('seek fades the outgoing hit and skips destination events already passed', () => {
  const steps = Array(32).fill(0);
  steps[0] = 1;
  steps[16] = [1, 1, 1, 1];
  const samples = [sample([new Float32Array(stepFrames + 24).fill(0.1)])];
  const engine = playback({ drums, bpm: 120, drumSteps: { pad: steps } }, samples);
  render(engine, 3900);
  engine.seek(16, 16);
  const [left] = render(engine, 900, 128);
  assertSample(left[0], 0.1);
  assert.ok(left.subarray(144, 600).every((value) => value === 0));
  assertSample(left[600], 0.1);
  engine.stop();
  const [stopped] = render(engine, 200);
  assertSample(stopped[0], 0.1);
  assert.ok(stopped.subarray(144).every((value) => value === 0));
});

test('offline audio includes one-shot tails and supports a one-loop preview', () => {
  const project = { drums, bpm: 999, drumSteps: { pad: [1] } };
  const drumSamples = [sample([new Float32Array(stepFrames).fill(0.1)])];
  const preview = new DataView(renderWav(project, { sampleRate, drumSamples, includeDrumTail: false }));
  const exported = new DataView(renderWav(project, { sampleRate, drumSamples }));
  const loopFrames = Math.ceil(playback(project, drumSamples).framesPerCycle);
  assert.equal(preview.getUint32(40, true) / 4, loopFrames);
  assert.ok(exported.getUint32(40, true) / 4 > loopFrames);
  assert.equal(exported.getInt16(44 + loopFrames * 4, true), Math.round(0.1 * 32767));
});
