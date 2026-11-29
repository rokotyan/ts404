import { createProject, createVoice } from './synth-core.mjs';
import { decodeLegacyPattern } from './legacy-pattern.mjs';

const byId = (id) => document.getElementById(id);
const stepCount = 16;
const maxTracks = 8;
const maxPatterns = 64;
const maxSongEntries = 512;
const format = 'ts404-web:1';
const exampleNames = [
  '303 Sequence', 'Apocalypse', 'Drum Sequence', 'FM Bass', 'Fun with FM',
  'Pulse Width', 'Random Sequence', 'SLC_ClubArp', 'SLC_DreamTranz', 'SLC_Energy',
  'SLC_Noize', 'SLC_Ring Mod', 'SLC_TB-3003 Bass', 'sync saw', 'Warm Bath', 'Wind',
];
const pitchNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const noteName = (note) => pitchNames[note % 12] + (Math.floor(note / 12) - 1);
const percent = (value) => Math.round(value * 100) + '%';
const unit = (name) => (value) => Number(value.toFixed(2)) + ' ' + name;
const panText = (value) => value === 0 ? 'Center' : percent(Math.abs(value)) + (value < 0 ? ' L' : ' R');
const blendText = (value) => percent((1 - value) / 2) + ' A';
const range = (path, label, min, max, step, display = percent) => ({ path, label, min, max, step, display });
const choices = (path, label, options, list = false) => ({ path, label, options, list });
const checkbox = (path, label) => ({ path, label, checkbox: true });
const waves = [
  ['saw', 'Pure saw'], ['303', '303 saw'], ['square', 'Square'], ['sine', 'Sine'],
  ['custom', 'User wave'],
];
const oscillator = (index) => [
  choices('oscillators.' + index + '.wave', 'Waveform', waves, true),
  range('oscillators.' + index + '.tune', 'Coarse', -48, 48, 1, unit('st')),
  range('oscillators.' + index + '.fineHz', 'Fine', -1.35, 1.35, 0.01, unit('Hz')),
  range('oscillators.' + index + '.pulseWidth', 'Pulse width', 0, 1, 0.01),
  range('oscillators.' + index + '.level', 'Level', 0, 1, 0.01),
];
const modules = [
  ['osc-one', 'Oscillator 1', oscillator(0)],
  ['osc-two', 'Oscillator 2', [...oscillator(1), range('fmAmount', 'FM amount', 0, 1, 0.01)]],
  ['mix', 'Oscillator mix', [
    range('balance', 'Mix', -1, 1, 0.01, blendText),
    range('ringAmount', 'Ring mod', 0, 1, 0.01),
    checkbox('sync', 'Hard sync'),
    range('oscillators.0.phase', 'Phase', 0, 0.999, 0.001),
  ]],
  ['filter', 'Filter', [
    choices('filter.mode', 'Filter mode', [['lp12', 'Low 12'], ['lp24', 'Low 24'], ['hp12', 'High 12'], ['bp', 'Band-pass'], ['bypass', 'Bypass']], true),
    range('filter.cutoff', 'Cutoff', 0, 1, 0.001),
    range('filter.envAmount', 'Envelope', -1, 1, 0.01),
    range('filter.resonance', 'Resonance', 0, 1, 0.01),
  ]],
  ['envelope', 'Envelope', [
    range('ampEnv.attack', 'Attack', 0, 4, 0.001, unit('s')),
    range('ampEnv.decay', 'Decay', 0, 4, 0.001, unit('s')),
    range('ampEnv.sustain', 'Sustain level', 0, 1, 0.01),
    range('ampEnv.release', 'Release', 0, 4, 0.001, unit('s')),
    range('gateLength', 'Step gate', 0, 1, 0.01),
  ]],
  ['lfo', 'LFO 1', [
    choices('lfo.target', 'LFO target', [['pitch', 'Pitch'], ['resonance', 'Resonance'], ['filter', 'Cutoff']], true),
    range('lfo.rate', 'Speed', 0, 50, 0.01, unit('Hz')),
    range('lfo.amount', 'Amount', -1, 1, 0.01),
    choices('lfo.wave', 'Shape', [['sine', 'Sine'], ['square', 'Square']]),
  ]],
];
const sideModules = [
  ['routing', 'FX routing', [
    range('delay.mix', 'Delay send', 0, 1, 0.01),
    range('delay.time', 'Delay time', 0.0625, 8, 0.0625, unit('beats')),
    range('delay.feedback', 'Feedback', 0, 0.92, 0.01),
    range('delay.pan', 'Delay pan', -1, 1, 0.01, panText),
    checkbox('delay.pingPong', 'Stereo crossfeed'),
  ]],
  ['output', 'Track output', [range('pan', 'Pan', -1, 1, 0.01, panText)]],
  ['distortion', 'Distortion', [range('drive', 'Drive', 0, 1, 0.01)]],
];

const initial = createProject();
const originalSteps = initial.voices.map((voice) => voice.steps);
let session = normalizeSession({ ...initial, title: 'Initial pattern', patterns: [{ tracks: originalSteps }] });
let trackIndex = 0;
let patternIndex = 0;
let songMode = false;
let audio;
let audioReady;
let playing = false;
let playPending = false;
let frame = 0;
let scopeFrame = 0;
let pendingReset = false;
let importVersion = 0;
let lastPosition = -1;

const canvas = byId('scope');
const scope = canvas.getContext('2d');
const samples = new Float32Array(1024);
const noteOptions = document.createDocumentFragment();
for (let note = 0; note < 128; note += 1) {
  noteOptions.append(new Option(noteName(note), note));
}

function blankSteps() {
  return Array.from({ length: stepCount }, () => ({ note: 36, gate: false, glide: false, accent: false }));
}

function integer(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

function normalizeVoice(source) {
  const defaults = createVoice();
  const patch = { ...source };
  delete patch.steps;
  return {
    ...defaults,
    ...patch,
    oscillators: defaults.oscillators.map((osc, i) => ({ fineHz: 0, phase: 0, ...osc, ...patch.oscillators?.[i] })),
    fmAmount: patch.mixMode === 'fm' ? patch.fmAmount ?? defaults.fmAmount : 0,
    mixMode: patch.mixMode === 'fm' ? 'fm' : 'mix',
    ringAmount: patch.ringAmount ?? (patch.mixMode === 'ring' ? 1 : 0),
    sync: patch.sync ?? (patch.mixMode === 'sync'),
    filter: { ...defaults.filter, ...patch.filter },
    filterEnv: { ...defaults.filterEnv, ...patch.filterEnv },
    ampEnv: { ...defaults.ampEnv, ...patch.ampEnv },
    lfo: { ...defaults.lfo, ...patch.lfo },
    delay: { pan: 0, ...defaults.delay, ...patch.delay },
  };
}

function normalizeSession(data) {
  if (!Array.isArray(data.voices) || !data.voices.length || data.voices.length > maxTracks
      || !Array.isArray(data.patterns) || !data.patterns.length || data.patterns.length > maxPatterns) {
    throw new Error('This file does not contain a supported TS-404 project.');
  }

  const patterns = data.patterns.map(({ tracks }) => ({
    tracks: data.voices.map((_, voice) => blankSteps().map((base, step) => {
      const entry = tracks?.[voice]?.[step];
      return entry ? {
        note: integer(entry.note, base.note, 0, 127),
        gate: Boolean(entry.gate),
        glide: Boolean(entry.glide),
        accent: Boolean(entry.accent),
      } : base;
    })),
  }));

  return {
    format,
    title: String(data.title ?? 'Untitled pattern'),
    bpm: integer(data.bpm, 128, 1, 999),
    master: Number.isFinite(data.master) ? Math.min(1, Math.max(0, data.master)) : 0.8,
    voices: data.voices.map(normalizeVoice),
    patterns,
    playlist: Array.isArray(data.playlist)
      ? data.playlist.slice(0, maxSongEntries).filter((index) => Number.isInteger(index) && index >= 0 && index < patterns.length)
      : [0],
    wavetable: data.wavetable ? Array.from(data.wavetable) : undefined,
    wavetables: data.wavetables ? data.wavetables.map((table) => table ? Array.from(table) : null) : undefined,
  };
}

function songOrder() {
  return songMode && session.playlist.length ? session.playlist : [patternIndex];
}

function engineProject() {
  const order = songOrder();
  return {
    bpm: session.bpm,
    master: session.master,
    wavetable: session.wavetable,
    wavetables: session.wavetables,
    voices: session.voices.map((voice, track) => ({
      ...voice,
      steps: order.flatMap((pattern) => {
        const steps = session.patterns[pattern].tracks[track];
        return steps.map((step, index) => index === stepCount - 1 && step.glide
          ? { ...step, glideTo: steps[0].note }
          : step);
      }),
    })),
  };
}

function selectedSteps() {
  return session.patterns[patternIndex].tracks[trackIndex];
}

function selectedVoice() {
  return session.voices[trackIndex];
}

function syncAudio(reset = false) {
  if (!audio) return;
  pendingReset ||= reset;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    audio?.node.port.postMessage({ type: 'project', project: engineProject(), reset: pendingReset });
    pendingReset = false;
  });
}

function status(message = '', error = false) {
  const output = byId('status');
  output.textContent = message;
  output.dataset.error = error;
}

function makeButton(label, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.className = className;
  return button;
}

function renderTracks() {
  const tracks = byId('tracks');
  tracks.replaceChildren(...session.voices.map((voice, index) => {
    const button = makeButton('Track ' + (index + 1));
    button.id = 'track-' + index;
    button.setAttribute('aria-pressed', index === trackIndex);
    button.dataset.muted = Boolean(voice.muted);
    button.addEventListener('click', () => {
      trackIndex = index;
      renderTracks();
      renderSteps();
      renderControls();
      byId('track-' + index).focus({ preventScroll: true });
    });
    return button;
  }));
  byId('add-track').disabled = session.voices.length >= maxTracks;
  const muted = Boolean(selectedVoice().muted);
  byId('mute').textContent = muted ? 'Unmute' : 'Mute';
  byId('mute').setAttribute('aria-pressed', muted);
}

const stepHead = document.createElement('tr');
stepHead.append(document.createElement('th'));
const stepLabels = Array.from({ length: stepCount }, (_, index) => {
  const th = document.createElement('th');
  th.scope = 'col';
  th.textContent = String(index + 1).padStart(2, '0');
  stepHead.append(th);
  return th;
});
byId('step-head').append(stepHead);

const stepRows = {};
for (const [key, label] of [['gate', 'Gate'], ['note', 'Note'], ['glide', 'Slide']]) {
  const row = document.createElement('tr');
  const header = document.createElement('th');
  header.scope = 'row';
  header.textContent = label;
  row.append(header);

  stepRows[key] = Array.from({ length: stepCount }, (_, index) => {
    const cell = document.createElement('td');
    const control = key === 'note' ? document.createElement('select') : makeButton('', key === 'gate' ? 'gate' : 'slide');
    control.setAttribute('aria-label', label + ' for step ' + (index + 1));
    if (key === 'note') {
      control.append(noteOptions.cloneNode(true));
      control.addEventListener('change', () => {
        selectedSteps()[index].note = Number(control.value);
        syncAudio();
      });
    } else {
      control.addEventListener('click', () => {
        const step = selectedSteps()[index];
        step[key] = !step[key];
        control.setAttribute('aria-pressed', step[key]);
        syncAudio();
      });
    }
    cell.append(control);
    row.append(cell);
    return control;
  });
  byId('steps').append(row);
}

function renderSteps() {
  selectedSteps().forEach((step, index) => {
    stepRows.note[index].value = String(step.note);
    stepRows.gate[index].setAttribute('aria-pressed', step.gate);
    stepRows.glide[index].setAttribute('aria-pressed', step.glide);
  });
  paintPosition(lastPosition);
}

function paintPosition(step) {
  const previous = stepLabels.findIndex((label) => label.dataset.current === 'true');
  if (previous >= 0) {
    stepLabels[previous].dataset.current = 'false';
    stepRows.gate[previous].dataset.current = 'false';
  }
  const activePattern = step >= 0 ? songOrder()[Math.floor(step / stepCount)] : -1;
  if (activePattern === patternIndex) {
    const index = step % stepCount;
    stepLabels[index].dataset.current = 'true';
    stepRows.gate[index].dataset.current = 'true';
  }
  const currentStep = String(step < 0 ? 1 : step % stepCount + 1).padStart(2, '0');
  byId('position').textContent = currentStep + ' / ' + stepCount;
}

function patchTarget(path) {
  const segments = path.split('.');
  const key = segments.pop();
  const root = path === 'master' ? session : selectedVoice();
  return [segments.reduce((object, segment) => object[segment], root), key];
}

function renderControls() {
  for (const [parameter, input, output] of bindings) {
    const [target, key] = patchTarget(parameter.path);
    if (parameter.list) {
      for (const radio of input.elements) {
        radio.checked = radio.value === target[key];
        if (radio.value === 'custom') {
          const oscillator = Number(parameter.path.split('.')[1]);
          radio.disabled = ![target.table, session.wavetables?.[oscillator], session.wavetable]
            .some((table) => table?.length > 1);
        }
      }
    } else if (parameter.checkbox) {
      input.checked = Boolean(target[key]);
    } else {
      input.value = target[key];
    }
    if (output) updateRange(parameter, input, output, target[key]);
  }
  drawEnvelope();
}

function updateRange(parameter, input, output, value) {
  const { min, max, display } = parameter;
  input.style.setProperty('--fill', percent((Number(input.value) - min) / (max - min)));
  output.value = display(Number.isFinite(value) ? value : Number(input.value));
  input.setAttribute('aria-valuetext', output.value);
}

const bindings = [];

function setParameter(parameter, value) {
  const [target, key] = patchTarget(parameter.path);
  target[key] = value;
  const voice = selectedVoice();
  if (parameter.path === 'fmAmount') voice.mixMode = value > 0 ? 'fm' : 'mix';
  if (parameter.path === 'filter.cutoff' && target.legacy) target.cutoffHz = 40 * 1.05 ** (15 + Math.floor(value * 64));
  if (parameter.path === 'filter.envAmount') delete target.envOctaves;
  if (parameter.path === 'delay.time') delete target.seconds;
  if (parameter.path === 'drive') {
    delete voice.driveMix;
    delete voice.driveCurve;
    delete voice.driveThreshold;
  }
  if (parameter.path.startsWith('ampEnv.')) {
    voice.filterEnv[key] = value;
    if (key === 'attack') {
      delete target.attackIncrement;
      delete voice.filterEnv.attackIncrement;
    }
    if (key === 'decay' || key === 'release') {
      delete target[key + 'Multiplier'];
      delete voice.filterEnv[key + 'Multiplier'];
    }
    drawEnvelope();
  }
  syncAudio();
}

function createParameter(parameter) {
  if (parameter.list) {
    const list = document.createElement('fieldset');
    const legend = document.createElement('legend');
    list.className = 'choice-list';
    legend.textContent = parameter.label;
    list.append(legend);
    for (const [value, text] of parameter.options) {
      const label = document.createElement('label');
      const radio = document.createElement('input');
      const name = document.createElement('span');
      radio.type = 'radio';
      radio.name = parameter.path;
      radio.value = value;
      name.textContent = text;
      label.append(radio, name);
      list.append(label);
    }
    list.addEventListener('change', ({ target }) => setParameter(parameter, target.value));
    bindings.push([parameter, list]);
    return list;
  }

  const label = document.createElement('label');
  const name = document.createElement('span');
  const input = document.createElement(parameter.options ? 'select' : 'input');
  let output;
  label.className = 'parameter';
  name.textContent = parameter.label;
  label.append(name, input);
  if (parameter.options) {
    for (const [value, text] of parameter.options) input.add(new Option(text, value));
  } else if (parameter.checkbox) {
    input.type = 'checkbox';
  } else {
    input.type = 'range';
    input.min = parameter.min;
    input.max = parameter.max;
    input.step = parameter.step;
    output = document.createElement('output');
    output.setAttribute('aria-hidden', 'true');
    label.append(output);
  }
  input.addEventListener(output ? 'input' : 'change', () => {
    const value = parameter.checkbox ? input.checked : output ? Number(input.value) : input.value;
    setParameter(parameter, value);
    if (output) updateRange(parameter, input, output, value);
  });
  bindings.push([parameter, input, output]);
  return label;
}

function createModule(id, title, parameters) {
  const panel = document.createElement('section');
  const heading = document.createElement('h2');
  const body = document.createElement('div');
  const sliders = document.createElement('div');
  panel.className = 'module surface module-' + id;
  heading.textContent = title;
  body.className = parameters.some((parameter) => parameter.list) ? 'module-body split-controls' : 'module-body';
  sliders.className = 'module-parameters';
  if (id === 'envelope') {
    const graph = document.createElement('canvas');
    const head = document.createElement('div');
    const level = createParameter(range('volume', 'Track level', 0, 1, 0.01));
    graph.id = 'envelope-plot';
    graph.width = 640;
    graph.height = 220;
    graph.setAttribute('aria-hidden', 'true');
    level.classList.add('parameter-vertical');
    head.className = 'envelope-head';
    head.append(graph, level);
    body.append(head);
  }
  for (const parameter of parameters) {
    (parameter.list ? body : sliders).append(createParameter(parameter));
  }
  body.append(sliders);
  if (id === 'output') {
    const mute = makeButton('Mute');
    mute.id = 'mute';
    mute.setAttribute('aria-pressed', 'false');
    body.append(mute);
  }
  panel.append(heading, body);
  return panel;
}

function drawEnvelope() {
  const plot = byId('envelope-plot');
  const context = plot.getContext('2d');
  if (!context) return;

  const { attack, decay, sustain, hold, release } = selectedVoice().ampEnv;
  const durations = [attack, decay, hold ?? 0.25, release]
    .map((value) => Number.isFinite(value) ? Math.max(0, value) : 0);
  const total = durations.reduce((sum, value) => sum + value, 0) || 1;
  const baseline = plot.height - 16;
  const peak = 18;
  const level = Math.max(0, Math.min(1, Number(sustain) || 0));
  const points = [[16, baseline]];
  for (const [index, height] of [1, level, level, 0].entries()) {
    const x = points[index][0] + (plot.width - 32) * (0.09 + 0.64 * durations[index] / total);
    points.push([x, baseline - height * (baseline - peak)]);
  }

  context.clearRect(0, 0, plot.width, plot.height);
  context.lineWidth = 1;
  context.strokeStyle = '#363039';
  context.beginPath();
  for (let x = 16; x < plot.width; x += 48) {
    context.moveTo(x, 0);
    context.lineTo(x, plot.height);
  }
  for (let y = baseline; y > 0; y -= 40) {
    context.moveTo(0, y);
    context.lineTo(plot.width, y);
  }
  context.stroke();

  context.beginPath();
  for (const [x, y] of points) context.lineTo(x, y);
  const shade = context.createLinearGradient(0, peak, 0, baseline);
  shade.addColorStop(0, '#ff9c616e');
  shade.addColorStop(1, '#ff9c611a');
  context.fillStyle = shade;
  context.fill();
  context.strokeStyle = '#ff9c61';
  context.lineWidth = 3;
  context.lineJoin = 'round';
  context.stroke();
}

const side = document.createElement('div');
side.className = 'synth-side';
side.append(...sideModules.map((module) => createModule(...module)));
byId('synth').append(...modules.map((module) => createModule(...module)), side);
byId('master-control').append(createParameter(range('master', 'Master volume', 0, 1, 0.01)));

function renderPatterns() {
  const patternSelect = byId('pattern');
  patternSelect.replaceChildren(...session.patterns.map((_, index) => new Option(String(index + 1), index)));
  patternSelect.value = String(patternIndex);
  byId('add-pattern').disabled = session.patterns.length >= maxPatterns;
  const arrangement = byId('arrangement');
  arrangement.hidden = session.patterns.length < 2 && session.playlist.length < 2;
  arrangement.setAttribute('aria-pressed', songMode);
  byId('song-field').hidden = !songMode;
  byId('song-order').value = session.playlist.map((index) => index + 1).join(', ');
}

function renderSession() {
  byId('project-name').textContent = session.title;
  byId('tempo').value = session.bpm;
  renderTempoSlider();
  renderPatterns();
  renderTracks();
  renderSteps();
  renderControls();
}

function changeSession(next) {
  session = normalizeSession(next);
  trackIndex = 0;
  patternIndex = 0;
  songMode = false;
  lastPosition = -1;
  renderSession();
  syncAudio(true);
}

function drawScope() {
  scopeFrame = 0;
  const { width: cssWidth, height: cssHeight } = canvas.getBoundingClientRect();
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.ceil(cssWidth * scale);
  const height = Math.ceil(cssHeight * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  if (!scope || !width || !height) return;
  scope.clearRect(0, 0, width, height);
  scope.lineWidth = 1;
  scope.strokeStyle = '#30272b';
  scope.beginPath();
  for (let x = 0.5; x < width; x += 19 * scale) {
    scope.moveTo(x, 0);
    scope.lineTo(x, height);
  }
  for (let y = 0.5; y < height; y += 12 * scale) {
    scope.moveTo(0, y);
    scope.lineTo(width, y);
  }
  scope.stroke();
  if (playing) audio.analyser.getFloatTimeDomainData(samples);
  scope.strokeStyle = playing ? '#ffa575' : '#725246';
  scope.lineWidth = scale;
  scope.beginPath();
  for (let index = 0; index < samples.length; index += 1) {
    const x = index * width / (samples.length - 1);
    const y = height * (0.5 - (playing ? samples[index] : 0) * 0.42);
    if (index === 0) scope.moveTo(x, y);
    else scope.lineTo(x, y);
  }
  scope.stroke();
  if (playing) scopeFrame = requestAnimationFrame(drawScope);
}

function putTransport(active) {
  playing = active;
  byId('play').dataset.playing = active;
  byId('play').disabled = active;
  byId('stop').disabled = !active;
  byId('scope-state').textContent = active ? 'Playing' : 'Stopped';
  canvas.parentElement.dataset.playing = active;
  cancelAnimationFrame(scopeFrame);
  drawScope();
}

async function createAudio() {
  if (!window.AudioContext || !window.AudioWorkletNode) {
    throw new Error('AudioWorklet is unavailable here. Open the synth on localhost or over HTTPS.');
  }
  const context = new AudioContext({ sampleRate: 44_100 });
  try {
    const resume = context.resume();
    await Promise.all([resume, context.audioWorklet.addModule(new URL('./synth-worklet.mjs', import.meta.url))]);
    const node = new AudioWorkletNode(context, 'ts404-synth', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    const analyser = context.createAnalyser();
    analyser.fftSize = samples.length;
    node.connect(analyser).connect(context.destination);
    node.port.onmessage = ({ data }) => {
      if (data.type === 'error') {
        node.port.postMessage({ type: 'stop' });
        putTransport(false);
        status(data.message || 'The audio engine could not read the project.', true);
        return;
      }
      if (data.type !== 'position') return;
      lastPosition = data.step;
      paintPosition(data.step);
    };
    node.onprocessorerror = () => {
      status('The audio engine stopped. Press Play to reconnect.', true);
      putTransport(false);
      audio = undefined;
      audioReady = undefined;
      context.close().catch(() => {});
    };
    context.onstatechange = () => {
      if (context.state !== 'running' && playing) {
        node.port.postMessage({ type: 'stop' });
        putTransport(false);
      }
    };
    return { context, node, analyser };
  } catch (error) {
    context.close().catch(() => {});
    throw error;
  }
}

async function togglePlay() {
  if (playPending) return;
  if (playing) {
    audio.node.port.postMessage({ type: 'stop' });
    putTransport(false);
    lastPosition = -1;
    paintPosition(-1);
    return;
  }
  playPending = true;
  byId('play').disabled = true;
  try {
    audioReady ??= createAudio();
    audio = await audioReady;
    if (audio.context.state !== 'running') await audio.context.resume();
    audio.node.port.postMessage({ type: 'project', project: engineProject(), reset: true });
    audio.node.port.postMessage({ type: 'start' });
    putTransport(true);
  } catch (error) {
    audioReady = undefined;
    status(error.message || 'Audio playback could not start.', true);
  } finally {
    playPending = false;
    byId('play').disabled = playing;
  }
}

function renderTempoSlider() {
  const slider = byId('tempo-slider');
  slider.value = session.bpm;
  slider.style.setProperty('--fill', percent((session.bpm - Number(slider.min)) / (Number(slider.max) - Number(slider.min))));
  slider.setAttribute('aria-valuetext', session.bpm + ' BPM');
}

async function loadPattern(filename, read) {
  const version = ++importVersion;
  try {
    const bytes = await read();
    if (version !== importVersion) return;
    const title = filename.replace(/(?:\.ts404)?\.(?:pat|json)$/i, '');
    if (/\.pat$/i.test(filename)) {
      const decoded = decodeLegacyPattern(bytes);
      const master = decoded.masterVolume ?? decoded.master;
      changeSession({ ...decoded, voices: decoded.voices ?? decoded.tracks, master, title });
      const { voices, patterns } = session;
      status('Loaded ' + filename + ' · ' + voices.length + (voices.length === 1 ? ' track' : ' tracks')
        + ' · ' + patterns.length + (patterns.length === 1 ? ' pattern' : ' patterns'));
    } else {
      const saved = JSON.parse(new TextDecoder().decode(bytes));
      if (saved.format !== format) throw new Error('Choose a saved TS-404 Web project or an original .pat file.');
      changeSession(saved);
      status('Loaded ' + filename);
    }
  } catch (error) {
    if (version === importVersion) status(error.message || 'The pattern could not be opened.', true);
  }
}

function download(data, type, extension, title = session.title) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = (title.replace(/[\\/:*?"<>|]/g, '-') || 'ts404') + extension;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

byId('open').addEventListener('click', () => byId('file').click());
byId('file').addEventListener('change', ({ target }) => {
  const [file] = target.files;
  if (file) {
    byId('library').value = '';
    loadPattern(file.name, () => file.arrayBuffer());
  }
  target.value = '';
});
for (const name of exampleNames) byId('library').add(new Option(name, name + '.pat'));
byId('library').addEventListener('change', ({ target }) => {
  if (!target.value) return;
  loadPattern(target.value, async () => {
    const response = await fetch(new URL('../' + encodeURIComponent(target.value), import.meta.url));
    if (!response.ok) throw new Error('The pattern library is unavailable. You can still open a local .pat file.');
    return response.arrayBuffer();
  });
});
byId('save').addEventListener('click', () => {
  download(JSON.stringify(session, null, 2), 'application/json', '.ts404.json');
  status('Project saved.');
});
byId('export').addEventListener('click', async ({ currentTarget }) => {
  currentTarget.disabled = true;
  status('Rendering WAV…');
  const title = session.title;
  let worker;
  try {
    const project = engineProject();
    const tail = project.voices.some((voice) => voice.delay.mix > 0.03) ? 2 : 0.4;
    worker = new Worker(new URL('./wav-worker.mjs', import.meta.url), { type: 'module' });
    const buffer = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.buffer);
      worker.onerror = () => reject(new Error('The WAV renderer could not start.'));
      worker.postMessage({ project, tail });
    });
    download(buffer, 'audio/wav', '.wav', title);
    status('WAV exported.');
  } catch (error) {
    status(error.message || 'WAV export failed.', true);
  } finally {
    worker?.terminate();
    currentTarget.disabled = false;
  }
});
byId('play').addEventListener('click', () => {
  if (!playing) togglePlay();
});
byId('stop').addEventListener('click', () => {
  if (playing) togglePlay();
});
document.addEventListener('keydown', (event) => {
  if (event.code === 'Space' && !event.repeat && !event.target.closest('input, select, button, textarea, [contenteditable]')) {
    event.preventDefault();
    togglePlay();
  }
});
byId('tempo').addEventListener('input', ({ target }) => {
  const value = target.valueAsNumber;
  if (Number.isInteger(value) && value >= 1 && value <= 999) {
    session.bpm = value;
    renderTempoSlider();
    syncAudio();
  }
});
byId('tempo').addEventListener('change', ({ target }) => {
  session.bpm = integer(target.valueAsNumber, session.bpm, 1, 999);
  target.value = session.bpm;
  renderTempoSlider();
  syncAudio();
});
byId('tempo-slider').addEventListener('input', ({ target }) => {
  session.bpm = target.valueAsNumber;
  byId('tempo').value = session.bpm;
  renderTempoSlider();
  syncAudio();
});
byId('pattern').addEventListener('change', ({ target }) => {
  patternIndex = Number(target.value);
  if (!songMode) lastPosition = -1;
  renderSteps();
  if (!songMode) syncAudio(true);
});
byId('add-pattern').addEventListener('click', () => {
  if (session.patterns.length >= maxPatterns) return;
  patternIndex = session.patterns.length;
  session.patterns.push({ tracks: session.voices.map(blankSteps) });
  if (session.playlist.length < maxSongEntries) session.playlist.push(patternIndex);
  renderPatterns();
  renderSteps();
  syncAudio(true);
});
byId('arrangement').addEventListener('click', () => {
  songMode = !songMode;
  lastPosition = -1;
  renderPatterns();
  paintPosition(-1);
  syncAudio(true);
});
byId('song-order').addEventListener('change', ({ target }) => {
  const order = target.value.split(/[\s,]+/).filter(Boolean).map((value) => Number(value) - 1);
  if (!order.length || order.length > maxSongEntries || order.some((value) => !Number.isInteger(value) || !session.patterns[value])) {
    target.value = session.playlist.map((index) => index + 1).join(', ');
    status('Enter existing pattern numbers separated by commas.', true);
    return;
  }
  session.playlist = order;
  target.value = order.map((index) => index + 1).join(', ');
  status();
  syncAudio(true);
});
byId('add-track').addEventListener('click', () => {
  if (session.voices.length >= maxTracks) return;
  trackIndex = session.voices.length;
  session.voices.push(normalizeVoice(createVoice()));
  session.patterns.forEach((pattern) => pattern.tracks.push(blankSteps()));
  renderTracks();
  renderSteps();
  renderControls();
  byId('track-' + trackIndex).focus({ preventScroll: true });
  syncAudio();
});
byId('mute').addEventListener('click', () => {
  selectedVoice().muted = !selectedVoice().muted;
  renderTracks();
  syncAudio();
});
byId('shift-left').addEventListener('click', () => {
  const steps = selectedSteps();
  steps.push(steps.shift());
  renderSteps();
  syncAudio();
});
byId('shift-right').addEventListener('click', () => {
  const steps = selectedSteps();
  steps.unshift(steps.pop());
  renderSteps();
  syncAudio();
});
byId('randomize').addEventListener('click', () => {
  const intervals = [0, 3, 5, 7, 10, 12, 15, 19, 24];
  const steps = selectedSteps();
  steps.forEach((step, index) => {
    step.note = 36 + intervals[Math.floor(Math.random() * intervals.length)];
    step.gate = index === 0 || Math.random() < 0.72;
    step.glide = step.gate && Math.random() < 0.17;
  });
  renderSteps();
  syncAudio();
});

renderSession();
new ResizeObserver(() => { if (!playing) drawScope(); }).observe(canvas);
drawScope();
