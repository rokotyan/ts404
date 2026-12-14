import { decodeLegacyPattern } from '../legacy-pattern.mjs';
import { createProject, createVoice } from '../synth-core.mjs';
import { normalizeTrackEffects } from '../track-effects.mjs';

export const stepCount = 16;
export const quartersPerStep = 4;
export const maxTracks = 8;
export const maxPatterns = 64;
export const maxSongEntries = 512;
export const projectExtension = '.ts404';
export const patternExtension = '.ts404-pattern';
export const patternFileExtension = /\.(?:pat|ts404-pattern)$/i;
const format = 'ts404-web:2';
const previousFormat = 'ts404-web:1';

export function isPatternFile(filename) {
  return patternFileExtension.test(filename);
}

function blankSteps() {
  return Array.from({ length: stepCount }, () => ({ note: 36, gate: false, glide: false, accent: false }));
}

function normalizeVoice(source) {
  const defaults = createVoice();
  const { steps: _steps, effects, name, ...patch } = source;
  const trackEffects = normalizeTrackEffects(effects);
  const title = normalizedTrackName(name);
  return {
    ...defaults,
    ...patch,
    ...(title && { name: title }),
    ...(trackEffects.length > 0 && { effects: trackEffects }),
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

function normalizedTrackName(name) {
  return typeof name === 'string' ? name.trim() : '';
}

function integer(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

function level(value, fallback) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

function normalizePatch(data) {
  return {
    master: level(data.master, 1),
    voices: data.voices.map(normalizeVoice),
    wavetable: data.wavetable ? Array.from(data.wavetable) : undefined,
    wavetables: data.wavetables ? data.wavetables.map((table) => table ? Array.from(table) : null) : undefined,
    ...(typeof data.legacySource === 'string' && data.legacySource.length <= 65_536 && { legacySource: data.legacySource }),
  };
}

function validVoices(voices) {
  return Array.isArray(voices) && voices.length > 0 && voices.length <= maxTracks;
}

function normalizeEvent(entry, fallback) {
  return {
    note: integer(entry?.note, fallback.note, 0, 127),
    gate: Boolean(entry?.gate),
    glide: Boolean(entry?.glide),
    accent: Boolean(entry?.accent),
  };
}

function normalizeStep(entry, fallback) {
  if (!entry) return fallback;
  const step = normalizeEvent(entry, fallback);
  if (Array.isArray(entry.substeps) && entry.substeps.length === quartersPerStep) {
    step.substeps = Array.from(entry.substeps, (part) => normalizeEvent(part, step));
  }
  return step;
}

export function toggleStepSubdivision(step) {
  if (step.substeps) return step.substeps[0];
  return {
    ...step,
    substeps: Array.from({ length: quartersPerStep }, (_, part) => part === 0
      ? { ...step }
      : { note: step.note, gate: false, glide: false, accent: false }),
  };
}

function normalizeSession(data) {
  if (!validVoices(data.voices)
      || !Array.isArray(data.patterns) || !data.patterns.length || data.patterns.length > maxPatterns) {
    throw new Error('This file does not contain a supported TS-404 project.');
  }

  const patterns = data.patterns.map(({ tracks, patch, bpm, name, legacyPatternIndex }) => ({
    ...(validVoices(patch?.voices) && { patch: normalizePatch(patch) }),
    ...(Number.isFinite(bpm) && { bpm: integer(bpm, 124, 1, 999) }),
    ...(typeof name === 'string' && name.trim() && { name: name.trim() }),
    ...(Number.isInteger(legacyPatternIndex) && legacyPatternIndex >= 0 && legacyPatternIndex < maxPatterns && { legacyPatternIndex }),
    tracks: (validVoices(patch?.voices) ? patch.voices : data.voices).map((_, voice) =>
      blankSteps().map((base, step) => normalizeStep(tracks?.[voice]?.[step], base))),
  }));

  return {
    ...normalizePatch(data),
    format,
    title: String(data.title ?? 'Untitled pattern'),
    bpm: integer(data.bpm, 128, 1, 999),
    tempoLock: integer(data.tempoLock, null, 1, 999),
    continuousLfo: data.continuousLfo === true,
    master: level(data.master, 0.8),
    baseMaster: level(data.baseMaster, 1),
    patterns,
    playlist: Array.isArray(data.playlist)
      ? data.playlist.slice(0, maxSongEntries).filter((index) => Number.isInteger(index) && index >= 0 && index < patterns.length)
      : [0],
  };
}

export function createSession({ blank = false } = {}) {
  const initial = createProject();
  const tracks = initial.voices.map((voice) => blank ? blankSteps() : voice.steps);
  const title = blank ? 'Untitled project' : 'Initial pattern';
  return normalizeSession({ ...initial, baseMaster: initial.master, master: 1, title, patterns: [{ tracks }] });
}

export function openProject(filename, bytes) {
  if (/\.pat$/i.test(filename)) {
    const decoded = decodeLegacyPattern(bytes);
    const source = ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
    return normalizeSession({
      ...decoded,
      voices: decoded.voices.map((voice, legacyVoiceIndex) => ({ ...voice, legacyVoiceIndex })),
      patterns: decoded.patterns.map((pattern, legacyPatternIndex) => ({ ...pattern, legacyPatternIndex })),
      legacySource: btoa(Array.from(source, (byte) => String.fromCharCode(byte)).join('')),
      master: 1,
      baseMaster: decoded.masterVolume,
      title: filename.replace(/\.pat$/i, ''),
    });
  }

  const session = decodeProject(JSON.parse(new TextDecoder().decode(bytes)));
  if (filename.toLowerCase().endsWith(patternExtension) && session.patterns.length !== 1) {
    throw new Error('A web pattern file must contain exactly one pattern.');
  }
  return session;
}

export function decodeProject(data) {
  if (data?.format !== format && data?.format !== previousFormat) {
    throw new Error('Choose a supported TS-404 project or an original .pat file.');
  }
  return normalizeSession(data);
}

export function serializeProject(session, autosave) {
  return JSON.stringify({ ...session, format, ...(autosave && { autosave }) }, null, autosave ? undefined : 2);
}

export function patchForPattern(session, index) {
  return session.patterns[index].patch ?? session;
}

export function bpmForPattern(session, index) {
  return session.tempoLock ?? session.patterns[index]?.bpm ?? session.bpm;
}

export function changePatternTempo(session, index, bpm) {
  if (session.tempoLock != null) return { ...session, tempoLock: bpm };
  if (session.patterns[index].bpm === undefined) return { ...session, bpm };
  return updatePattern(session, index, (pattern) => ({ ...pattern, bpm }));
}

function updatePattern(session, index, update) {
  return {
    ...session,
    patterns: session.patterns.map((pattern, at) => at === index ? update(pattern) : pattern),
  };
}

function importedPattern(imported) {
  const sourceIndex = imported.playlist[0] ?? 0;
  const { tracks, name, legacyPatternIndex } = imported.patterns[sourceIndex];
  const sourcePatch = patchForPattern(imported, sourceIndex);
  const { voices, wavetable, wavetables, legacySource } = sourcePatch;
  const master = imported.master * (sourcePatch === imported ? imported.baseMaster : sourcePatch.master);
  return {
    tracks,
    name: name ?? imported.title,
    bpm: bpmForPattern(imported, sourceIndex),
    legacyPatternIndex,
    patch: { master, voices, wavetable, wavetables, legacySource },
  };
}

export function replacePattern(session, index, imported) {
  return updatePattern(session, index, () => importedPattern(imported));
}

export function renamePattern(session, index, name) {
  const title = name.trim() || undefined;
  if (!session.patterns[index] || session.patterns[index].name === title) return session;
  return updatePattern(session, index, (pattern) => ({ ...pattern, name: title }));
}

export function snapshotPattern(session, index) {
  const { name, tracks, legacyPatternIndex } = session.patterns[index];
  const patch = patchForPattern(session, index);
  const { voices, wavetable, wavetables, legacySource } = patch;
  const title = name ?? 'Pattern ' + (index + 1);
  return {
    title,
    bpm: bpmForPattern(session, index),
    master: 1,
    baseMaster: patch === session ? session.baseMaster : patch.master,
    voices,
    wavetable,
    wavetables,
    legacySource,
    patterns: [{ name: title, tracks, legacyPatternIndex }],
    playlist: [0],
  };
}

export function setPatternVoices(session, index, voices) {
  if (!session.patterns[index].patch) return { ...session, voices };
  return updatePattern(session, index, (pattern) => ({ ...pattern, patch: { ...pattern.patch, voices } }));
}

function updateTrackLanes(session, index, voices, update) {
  const usesSharedRack = !session.patterns[index].patch;
  const updated = setPatternVoices(session, index, voices);
  return {
    ...updated,
    patterns: updated.patterns.map((pattern, at) => (
      at === index || (usesSharedRack && !pattern.patch)
        ? { ...pattern, tracks: update(pattern.tracks, at === index) }
        : pattern
    )),
  };
}

function appendVoice(session, index, voice, steps) {
  const { voices } = patchForPattern(session, index);
  return updateTrackLanes(session, index, [...voices, voice],
    (tracks, isSelectedPattern) => [...tracks, isSelectedPattern ? steps : blankSteps()]);
}

export function addVoice(session, index = 0) {
  return appendVoice(session, index, normalizeVoice(createVoice()), blankSteps());
}

export function renameVoice(session, index, trackIndex, name) {
  if (!session.patterns[index]) return session;
  const { voices } = patchForPattern(session, index);
  const voice = voices[trackIndex];
  const title = normalizedTrackName(name);
  if (!voice || (voice.name ?? '') === title) return session;
  const { name: _name, ...patch } = voice;
  const renamed = title ? { ...patch, name: title } : patch;
  return setPatternVoices(session, index, voices.with(trackIndex, renamed));
}

export function duplicateVoice(session, index, trackIndex) {
  const steps = session.patterns[index]?.tracks[trackIndex];
  if (!steps) return session;
  const { voices } = patchForPattern(session, index);
  if (voices.length >= maxTracks || !voices[trackIndex]) return session;
  return appendVoice(session, index, structuredClone(voices[trackIndex]), structuredClone(steps));
}

export function removeVoice(session, index, trackIndex) {
  if (!Number.isInteger(index) || !session.patterns[index] || !Number.isInteger(trackIndex)) return session;
  const { voices } = patchForPattern(session, index);
  if (voices.length <= 1 || !voices[trackIndex]) return session;
  return updateTrackLanes(session, index, voices.toSpliced(trackIndex, 1),
    (tracks) => tracks.toSpliced(trackIndex, 1));
}

function insertPatterns(session, patterns, gap) {
  const capacity = Math.min(maxPatterns - session.patterns.length, maxSongEntries - session.playlist.length);
  const added = patterns.slice(0, Math.max(0, capacity));
  if (!added.length) return session;
  const indices = added.map((_, index) => session.patterns.length + index);
  return {
    ...session,
    patterns: [...session.patterns, ...added],
    playlist: session.playlist.toSpliced(gap, 0, ...indices),
  };
}

export function addPattern(session, index = 0, gap = session.playlist.length) {
  const { patch, bpm } = session.patterns[index];
  const next = { tracks: (patch ?? session).voices.map(blankSteps) };
  if (patch) next.patch = { ...patch };
  if (bpm !== undefined) next.bpm = bpm;
  return insertPatterns(session, [next], gap);
}

export function addImportedPatterns(session, imports, gap) {
  return insertPatterns(session, imports.map(importedPattern), gap);
}

export function duplicatePatternSlot(session, slot) {
  const index = session.playlist[slot];
  const source = session.patterns[index];
  if (!source) return session;
  const { voices, wavetable, wavetables, legacySource } = patchForPattern(session, index);
  const copy = {
    ...source,
    name: source.name ?? 'Pattern ' + (index + 1),
    bpm: source.bpm ?? session.bpm,
    patch: { voices, wavetable, wavetables, legacySource, master: source.patch?.master ?? session.baseMaster ?? 1 },
  };
  return insertPatterns(session, [copy], slot + 1);
}

export function movePatternSlot(session, from, gap) {
  const index = session.playlist[from];
  const to = gap > from ? gap - 1 : gap;
  if (index === undefined || gap < 0 || gap > session.playlist.length || from === to) return session;
  return { ...session, playlist: session.playlist.toSpliced(from, 1).toSpliced(to, 0, index) };
}

export function removePatternSlot(session, slot) {
  const index = session.playlist[slot];
  if (index === undefined || session.playlist.length < 2) return session;
  const playlist = session.playlist.toSpliced(slot, 1);
  if (playlist.includes(index)) return { ...session, playlist };
  return {
    ...session,
    patterns: session.patterns.toSpliced(index, 1),
    playlist: playlist.map((pattern) => pattern > index ? pattern - 1 : pattern),
  };
}

function soundPatchKey({ voices, wavetable, wavetables }) {
  const soundVoices = voices.map(({ name: _name, legacyVoiceIndex: _originalTrack, steps: _steps, effects, ...voice }) => ({
    ...voice,
    followPitchOnRests: voice.followPitchOnRests !== false,
    effects: effects?.filter(({ enabled }) => enabled !== false).map(({ type, params }) => ({ type, params })) ?? [],
  }));
  return JSON.stringify([soundVoices, wavetable, wavetables], (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
}

export function engineProject(session, order) {
  const groups = [];
  const keys = new Map();
  const keyFor = (patch) => {
    if (!keys.has(patch)) keys.set(patch, soundPatchKey(patch));
    return keys.get(patch);
  };

  for (const index of order.length ? order : [0]) {
    const patch = patchForPattern(session, index);
    const bpm = bpmForPattern(session, index);
    const master = patch === session ? session.baseMaster ?? 1 : patch.master;
    const previous = groups.at(-1);
    if (previous?.bpm === bpm && previous.master === master
        && (previous.patch === patch || keyFor(previous.patch) === keyFor(patch))) previous.order.push(index);
    else groups.push({ patch, bpm, master, order: [index] });
  }

  const segments = groups.map(({ patch, bpm, master, order: indices }) => ({
    bpm,
    master: session.master * master,
    wavetable: patch.wavetable,
    wavetables: patch.wavetables,
    voices: patch.voices.map((voice, track) => ({
      ...voice,
      respectInitialGate: true,
      cutDelayAtZeroLevel: true,
      steps: indices.flatMap((pattern) => {
        const steps = session.patterns[pattern].tracks[track];
        const firstNote = (steps[0].substeps?.[0] ?? steps[0]).note;
        return steps.map((step, index) => {
          if (index !== stepCount - 1) return step;
          if (step.substeps) {
            const last = step.substeps.at(-1);
            return last.glide ? { ...step, substeps: [...step.substeps.slice(0, -1), { ...last, glideTo: firstNote }] } : step;
          }
          return step.glide ? { ...step, glideTo: firstNote } : step;
        });
      }),
    })),
  }));
  const project = segments.length === 1 ? segments[0] : { segments };
  return { ...project, continueCompatiblePatches: true, continuousLfo: session.continuousLfo };
}

export function setVoiceParameter(voice, path, value) {
  const [group, key, field] = path.split('.');
  if (group === 'oscillators') {
    return {
      ...voice,
      oscillators: voice.oscillators.map((oscillator, index) => index === Number(key)
        ? { ...oscillator, [field]: value }
        : oscillator),
    };
  }

  if (!key) {
    const patch = { ...voice, [group]: value };
    if (group === 'fmAmount') patch.mixMode = value > 0 ? 'fm' : 'mix';
    if (group === 'drive') {
      delete patch.driveMix;
      delete patch.driveCurve;
      delete patch.driveThreshold;
    }
    return patch;
  }

  const target = { ...voice[group], [key]: value };
  const patch = { ...voice, [group]: target };
  if (path === 'filter.cutoff' && target.legacy) target.cutoffHz = 40 * 1.05 ** (15 + Math.floor(value * 64));
  if (path === 'filter.envAmount') delete target.envOctaves;
  if (path === 'delay.time') delete target.seconds;
  if (group === 'ampEnv') {
    patch.filterEnv = { ...voice.filterEnv, [key]: value };
    if (value === undefined && key.endsWith('Curve')) {
      delete target[key];
      delete patch.filterEnv[key];
    }
    const nativeKey = {
      attack: 'attackIncrement', decay: 'decayMultiplier', release: 'releaseMultiplier',
    }[key];
    if (nativeKey) {
      delete target[nativeKey];
      delete patch.filterEnv[nativeKey];
    }
  }
  return patch;
}
