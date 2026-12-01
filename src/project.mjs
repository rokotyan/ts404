import { decodeLegacyPattern } from '../legacy-pattern.mjs';
import { createProject, createVoice } from '../synth-core.mjs';
import { normalizeTrackEffects } from '../track-effects.mjs';

export const stepCount = 16;
export const quartersPerStep = 4;
export const maxTracks = 8;
export const maxPatterns = 64;
export const maxSongEntries = 512;
export const projectExtension = '.ts404';
const format = 'ts404-web:2';
const previousFormat = 'ts404-web:1';

function blankSteps() {
  return Array.from({ length: stepCount }, () => ({ note: 36, gate: false, glide: false, accent: false }));
}

function normalizeVoice(source) {
  const defaults = createVoice();
  const { steps: _steps, effects, ...patch } = source;
  const trackEffects = normalizeTrackEffects(effects);
  return {
    ...defaults,
    ...patch,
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

  const patterns = data.patterns.map(({ tracks, patch, bpm, name }) => ({
    ...(validVoices(patch?.voices) && { patch: normalizePatch(patch) }),
    ...(Number.isFinite(bpm) && { bpm: integer(bpm, 124, 1, 999) }),
    ...(typeof name === 'string' && name.trim() && { name: name.trim() }),
    tracks: (validVoices(patch?.voices) ? patch.voices : data.voices).map((_, voice) =>
      blankSteps().map((base, step) => normalizeStep(tracks?.[voice]?.[step], base))),
  }));

  return {
    ...normalizePatch(data),
    format,
    title: String(data.title ?? 'Untitled pattern'),
    bpm: integer(data.bpm, 128, 1, 999),
    tempoLock: integer(data.tempoLock, null, 1, 999),
    master: level(data.master, 0.8),
    baseMaster: level(data.baseMaster, 1),
    patterns,
    playlist: Array.isArray(data.playlist)
      ? data.playlist.slice(0, maxSongEntries).filter((index) => Number.isInteger(index) && index >= 0 && index < patterns.length)
      : [0],
  };
}

export function createSession() {
  const initial = createProject();
  const tracks = initial.voices.map((voice) => voice.steps);
  return normalizeSession({ ...initial, baseMaster: initial.master, master: 1, title: 'Initial pattern', patterns: [{ tracks }] });
}

export function openProject(filename, bytes) {
  if (/\.pat$/i.test(filename)) {
    const decoded = decodeLegacyPattern(bytes);
    return normalizeSession({
      ...decoded,
      master: decoded.masterVolume,
      title: filename.replace(/\.pat$/i, ''),
    });
  }

  return decodeProject(JSON.parse(new TextDecoder().decode(bytes)));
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
  const { tracks } = imported.patterns[sourceIndex];
  const { master, voices, wavetable, wavetables } = imported;
  return {
    tracks,
    name: imported.title,
    bpm: imported.bpm,
    patch: { master, voices, wavetable, wavetables },
  };
}

export function replacePattern(session, index, imported) {
  return updatePattern(session, index, () => importedPattern(imported));
}

export function setPatternVoices(session, index, voices) {
  if (!session.patterns[index].patch) return { ...session, voices };
  return updatePattern(session, index, (pattern) => ({ ...pattern, patch: { ...pattern.patch, voices } }));
}

export function addVoice(session, index = 0) {
  const patch = patchForPattern(session, index);
  const updated = setPatternVoices(session, index, [...patch.voices, normalizeVoice(createVoice())]);
  return {
    ...updated,
    patterns: updated.patterns.map((pattern, at) => (
      at === index || (patch === session && !pattern.patch)
        ? { ...pattern, tracks: [...pattern.tracks, blankSteps()] }
        : pattern
    )),
  };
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
  const { voices, wavetable, wavetables } = patchForPattern(session, index);
  const copy = {
    ...source,
    name: source.name ?? 'Pattern ' + (index + 1),
    bpm: source.bpm ?? session.bpm,
    patch: { voices, wavetable, wavetables, master: source.patch?.master ?? session.baseMaster ?? 1 },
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

export function engineProject(session, order) {
  const groups = [];
  for (const index of order.length ? order : [0]) {
    const patch = patchForPattern(session, index);
    const bpm = bpmForPattern(session, index);
    const previous = groups.at(-1);
    if (previous?.patch === patch && previous.bpm === bpm) previous.order.push(index);
    else groups.push({ patch, bpm, order: [index] });
  }

  const segments = groups.map(({ patch, bpm, order: indices }) => ({
    bpm,
    master: session.master * (patch === session ? session.baseMaster ?? 1 : patch.master),
    wavetable: patch.wavetable,
    wavetables: patch.wavetables,
    voices: patch.voices.map((voice, track) => ({
      ...voice,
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
  return segments.length === 1 ? segments[0] : { segments };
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
