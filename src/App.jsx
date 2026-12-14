import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import SynthRack from './SynthRack.jsx';
import Transport from './Transport.jsx';
import StepSequencer from './StepSequencer.jsx';
import PatternSequence from './PatternSequence.jsx';
import PatternSources from './PatternSources.jsx';
import WavePreview from './WavePreview.jsx';
import KeyboardPanel from './KeyboardPanel.jsx';
import DrumSampler from './DrumSampler.jsx';
import { encodeLegacyPattern } from '../legacy-pattern.mjs';
import { trackEffectsTail } from '../track-effects.mjs';
import {
  addDrumTrack, addImportedPatterns, addPattern, addVoice, bpmForPattern, changePatternTempo, createSession,
  drumStepsForPattern, duplicatePatternSlot, duplicateVoice, engineProject, isPatternFile, maxDrumTracks, maxPatterns, maxSongEntries, maxTracks, movePatternSlot,
  openProject, patchForPattern, patternExtension, projectExtension, quartersPerStep, removePatternSlot, removeVoice,
  removeDrumTrack, renamePattern, renameVoice, replacePattern, serializeProject, snapshotPattern,
  setDrumStep, setPatternVoices, setVoiceParameter, stepCount, toggleStepSubdivision, updateDrumTrack,
} from './project.mjs';
import { drumSampleIds, importDrumSample, packDrumSamples, restoreDrumSample, unpackDrumSamples } from './drum-samples.js';
import { useAudioTransport } from './useAudioTransport.js';
import { useDrumSamples } from './useDrumSamples.js';
import { restoreProjectAutosave, useProjectAutosave } from './useProjectAutosave.js';
import { useWavePreviews } from './useWavePreviews.js';

const Rack = memo(SynthRack);
const intervals = [0, 3, 5, 7, 10, 12, 15, 19, 24];
const instrumentTabs = [['ts404', 'TS404'], ['drums', 'Drum Sampler']];

function InstrumentTabs({ value, onChange }) {
  function navigate(event, index) {
    const count = instrumentTabs.length;
    const positions = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 };
    if (!Object.hasOwn(positions, event.key)) return;
    const next = positions[event.key];
    event.preventDefault();
    onChange(instrumentTabs[next][0]);
    event.currentTarget.parentElement.children[next].focus();
  }

  return (
    <div className="instrument-tabs" role="tablist" aria-label="Instruments">
      {instrumentTabs.map(([id, label], index) => (
        <button key={id} id={'tab-' + id} type="button" role="tab" aria-controls={'panel-' + id}
          aria-selected={id === value} tabIndex={id === value ? 0 : -1}
          onClick={() => onChange(id)} onKeyDown={(event) => navigate(event, index)}>{label}</button>
      ))}
    </div>
  );
}

function canTransposeNotes(steps, semitones) {
  return steps.every((step) => (step.substeps ?? [step]).every(({ note }) => {
    const shifted = note + semitones;
    return shifted >= 0 && shifted <= 127;
  }));
}

function recordTrackNote(steps, note, clock) {
  const step = clock.position % steps.length;
  const progress = clock.secondsInStep / clock.secondsPerStep;
  const divisions = steps[step].substeps ? quartersPerStep : 1;
  const offset = Math.round(progress * divisions);
  const index = (step + Number(offset === divisions)) % steps.length;
  const target = steps[index];
  const record = (event) => ({ ...event, note, gate: true, glide: false });
  const changed = target.substeps
    ? { ...target, substeps: target.substeps.map((event, at) => at === offset % divisions ? record(event) : event) }
    : record(target);
  return steps.with(index, changed);
}

function createEditor() {
  const restored = restoreProjectAutosave();
  return { ...(restored ?? { session: createSession(), trackIndex: 0, slotIndex: 0 }), revision: 0 };
}

function selectSlot(editor, slotIndex, session = editor.session) {
  const patternIndex = session.playlist[slotIndex];
  if (patternIndex === undefined || (session === editor.session && slotIndex === editor.slotIndex)) return editor;
  return {
    ...editor,
    session,
    slotIndex,
    trackIndex: Math.min(editor.trackIndex, patchForPattern(session, patternIndex).voices.length - 1),
    revision: editor.revision + (session === editor.session ? 0 : 1),
  };
}

function download(data, type, extension, title) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = (title.replace(/[\\/:*?"<>|]/g, '-') || 'ts404') + extension;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function renderExport(project, drumSamples) {
  const worker = new Worker(new URL('../wav-worker.mjs', import.meta.url), { type: 'module' });
  try {
    const last = project.segments?.at(-1) ?? project;
    const originalTail = last.voices.some((voice) => voice.delay.mix > 0.03) ? 2 : 0.4;
    const tail = Math.max(originalTail, ...last.voices.map((voice) => trackEffectsTail(voice.effects)));
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.buffer);
      worker.onerror = () => reject(new Error('The WAV renderer could not start.'));
      worker.postMessage({ project, tail, drumSamples });
    });
  } finally {
    worker.terminate();
  }
}

async function openWithDrumSamples(filename, bytes) {
  const { sampleAssets, ...project } = openProject(filename, bytes);
  const samples = await unpackDrumSamples(sampleAssets, project.drumTracks);
  return { project, samples };
}

function restoredStatus(message, samples) {
  return samples.some((sample) => sample.memoryOnly)
    ? { message: message + '. Browser sample storage is unavailable. Use Save for a portable copy.', error: true }
    : { message, error: false };
}

export default function App() {
  const [{ session, trackIndex, slotIndex, revision, importStatus }, setEditor] = useState(createEditor);
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const [projectVersion, setProjectVersion] = useState(0);
  const [status, setStatus] = useState({ message: '', error: false });
  const [exporting, setExporting] = useState(false);
  const [playbackMode, setPlaybackMode] = useState('sequence');
  const [instrument, setInstrument] = useState('ts404');
  const [drumTrackId, setDrumTrackId] = useState(null);
  const [waveMode, setWaveMode] = useState('note');
  const [keyboardMode, setKeyboardMode] = useState(false);
  const [recordingTarget, setRecordingTarget] = useState(null);
  const inputRef = useRef(null);
  const importVersion = useRef(0);
  const patternImports = useRef(new Map());
  const drumImports = useRef(new Map());

  const { playlist } = session;
  const patternIndex = playlist[slotIndex];
  const sequenceProject = useMemo(() => engineProject(session, session.playlist), [session]);
  const selectedProject = useMemo(() => engineProject(session, [patternIndex]), [session, patternIndex]);
  const sequenceRevision = revision + ':sequence';
  const patternRevision = revision + ':pattern:' + patternIndex;
  const previewing = playbackMode === 'pattern';
  const reportError = useCallback((message) => setStatus({ message, error: true }), []);
  const { assets, drumSamples, rememberSamples } = useDrumSamples(session.drumTracks, reportError);
  const { notePreview, patternPreview } = useWavePreviews(selectedProject, patternIndex, trackIndex,
    instrument === 'ts404' && waveMode === 'pattern', drumSamples, instrument === 'ts404');
  useProjectAutosave({ session, slotIndex, trackIndex }, reportError);
  const audio = useAudioTransport(previewing ? selectedProject : sequenceProject,
    previewing ? patternRevision : sequenceRevision, reportError, previewing ? revision : null, drumSamples);
  const { play, stop: stopAudio, seek, playing, starting, noteOn, noteOff, readClock, prepareKeyboard, auditionDrum } = audio;
  const editedPattern = session.patterns[patternIndex];
  const { voices, wavetable, wavetables } = patchForPattern(session, patternIndex);
  const steps = editedPattern.tracks[trackIndex];
  const activeSlot = audio.position < 0 ? -1 : previewing ? slotIndex : Math.floor(audio.position / stepCount);
  const playingPattern = playlist[activeSlot];
  const activeStep = playingPattern === patternIndex
    ? audio.position % stepCount
    : null;
  const tempoPattern = playingPattern ?? patternIndex;
  const bpm = bpmForPattern(session, tempoPattern);
  const tempoLocked = session.tempoLock != null;
  const availableSlots = Math.min(maxPatterns - session.patterns.length, maxSongEntries - playlist.length);
  const recording = recordingTarget?.patternIndex === patternIndex && recordingTarget.trackIndex === trackIndex
    && recordingTarget.revision === revision;
  const selectedDrumTrack = session.drumTracks.find(({ id }) => id === drumTrackId) ?? session.drumTracks.at(-1);
  const drumLanes = Object.fromEntries(session.drumTracks.map(({ id }) => [id, drumStepsForPattern(session, patternIndex, id)]));

  const stop = useCallback(() => {
    setRecordingTarget(null);
    stopAudio();
    noteOff();
  }, [noteOff, stopAudio]);

  const playSource = useCallback((mode) => {
    if (starting) return;
    if (mode === 'sequence') setRecordingTarget(null);
    setPlaybackMode(mode);
    if (!playing) {
      play(mode === 'pattern'
        ? { project: selectedProject, resetRevision: patternRevision, patternLoopRevision: revision }
        : { project: sequenceProject, resetRevision: sequenceRevision });
    }
  }, [starting, playing, play, selectedProject, patternRevision, revision, sequenceProject, sequenceRevision]);

  useEffect(() => {
    if (recordingTarget && (!recording || (!playing && !starting))) setRecordingTarget(null);
  }, [playing, recording, recordingTarget, starting]);

  useEffect(() => () => noteOff(), [noteOff, patternIndex, projectVersion, trackIndex]);

  useEffect(() => {
    if (importStatus) setStatus(importStatus);
  }, [importStatus]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    const pageColor = getComputedStyle(root).getPropertyValue('--page').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', pageColor);
    try {
      localStorage.setItem('ts404-theme', theme);
    } catch {}
  }, [theme]);

  useEffect(() => {
    function handleSpace(event) {
      if (event.code !== 'Space' || event.repeat || event.defaultPrevented
        || event.target instanceof Element && event.target.closest('input, select, button, textarea, [contenteditable], [role="listbox"], [role="menu"], [popover]')) return;

      event.preventDefault();
      if (playing) stop();
      else playSource('sequence');
    }

    document.addEventListener('keydown', handleSpace);
    return () => document.removeEventListener('keydown', handleSpace);
  }, [playSource, stop, playing]);

  const loadPattern = useCallback(async (filename, read, targetIndex) => {
    if (!isPatternFile(filename)) {
      reportError('Choose a .ts404-pattern or .pat file to load into the selected pattern.');
      return;
    }
    const version = importVersion.current;
    const request = Symbol();
    patternImports.current.set(targetIndex, request);
    const currentRequest = () => version === importVersion.current && patternImports.current.get(targetIndex) === request;
    try {
      const bytes = await read();
      if (!currentRequest()) return;
      const { project: imported, samples } = await openWithDrumSamples(filename, bytes);
      if (!currentRequest()) return;
      rememberSamples(samples);
      let message = 'Loaded ' + filename + ' · ' + imported.bpm + ' BPM';
      if (imported.patterns.length > 1) message += ' · First pattern in the file’s playback order';
      setEditor((current) => {
        try {
          const next = replacePattern(current.session, targetIndex, imported);
          const editing = current.session.playlist[current.slotIndex] === targetIndex;
          return {
            ...current,
            session: next,
            trackIndex: editing ? Math.min(current.trackIndex, patchForPattern(next, targetIndex).voices.length - 1) : current.trackIndex,
            revision: current.revision + 1,
            importStatus: restoredStatus(message, samples),
          };
        } catch (error) {
          return { ...current, importStatus: { message: error.message, error: true } };
        }
      });
    } catch (error) {
      if (currentRequest()) reportError(error.message || 'The pattern could not be opened.');
    }
  }, [rememberSamples, reportError]);

  const dropPatterns = useCallback(async (files, gap) => {
    if (availableSlots <= 0) return;
    const version = importVersion.current;
    const results = await Promise.allSettled(files.slice(0, availableSlots)
      .map(async (file) => openWithDrumSamples(file.name, await file.arrayBuffer())));
    if (version !== importVersion.current) return;

    const loaded = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    if (!loaded.length) {
      reportError(results[0]?.reason?.message || 'These patterns could not be opened.');
      return;
    }
    const imports = loaded.map(({ project }) => project);
    const samples = loaded.flatMap((entry) => entry.samples);
    rememberSamples(samples);
    setEditor((current) => {
      if (current.session.playlist !== playlist) {
        return { ...current, importStatus: { message: 'The sequence changed while the files were loading. Drop them again to choose their position.', error: true } };
      }
      try {
        const next = addImportedPatterns(current.session, imports, gap);
        const added = next.playlist.length - playlist.length;
        if (!added) return current;
        const skipped = files.length - added;
        const message = 'Added ' + (added === 1 ? imports[0].title : added + ' patterns')
          + (skipped ? ' · ' + skipped + ' skipped' : '');
        return { ...selectSlot(current, gap, next), importStatus: restoredStatus(message, samples) };
      } catch (error) {
        return { ...current, importStatus: { message: error.message, error: true } };
      }
    });
  }, [availableSlots, playlist, rememberSamples, reportError]);

  function replaceSession(next, message, samples = []) {
    importVersion.current++;
    patternImports.current.clear();
    drumImports.current.clear();
    setDrumTrackId(null);
    setRecordingTarget(null);
    rememberSamples(samples);
    setEditor((current) => ({
      session: next.playlist.length ? next : { ...next, playlist: [0] },
      trackIndex: 0, slotIndex: 0, revision: current.revision + 1,
    }));
    setProjectVersion((value) => value + 1);
    setStatus(restoredStatus(message, samples));
  }

  function newProject() {
    if (!window.confirm('Start a new project? This replaces the project in this browser. Use Save first to keep a copy.')) return;
    stop();
    setPlaybackMode('sequence');
    replaceSession(createSession({ blank: true }), 'New project started.');
  }

  async function loadSession(file) {
    const version = ++importVersion.current;
    patternImports.current.clear();
    try {
      const { project: next, samples } = await openWithDrumSamples(file.name, await file.arrayBuffer());
      if (version !== importVersion.current) return;
      replaceSession(next, 'Loaded ' + file.name, samples);
    } catch (error) {
      if (version === importVersion.current) reportError(error.message || 'The project could not be opened.');
    }
  }

  function chooseFile(event) {
    const input = event.currentTarget;
    const [file] = input.files;
    if (!file) return;
    input.value = '';
    if (isPatternFile(file.name)) loadPattern(file.name, () => file.arrayBuffer(), patternIndex);
    else loadSession(file);
  }

  async function saveProject() {
    try {
      const samples = await packDrumSamples(session.drumTracks, assets);
      download(serializeProject(session, undefined, samples), 'application/json', projectExtension, session.title);
      setStatus({ message: 'Project saved.', error: false });
    } catch (error) {
      reportError(error.message || 'The project could not be saved.');
    }
  }

  function renamePatternSlot(slot, name) {
    setEditor((current) => {
      const next = renamePattern(current.session, current.session.playlist[slot], name);
      return next === current.session ? current : { ...current, session: next };
    });
  }

  async function exportPatternSlot(slot, mode) {
    const index = session.playlist[slot];
    if (index === undefined) return;
    const snapshot = snapshotPattern(session, index);
    try {
      if (mode === 'legacy') {
        const [{ tracks, legacyPatternIndex }] = snapshot.patterns;
        const original = snapshot.legacySource
          ? Uint8Array.from(atob(snapshot.legacySource), (byte) => byte.charCodeAt(0))
          : undefined;
        const buffer = encodeLegacyPattern({
          bpm: snapshot.bpm,
          master: snapshot.baseMaster,
          voices: snapshot.voices.map((voice, track) => ({ ...voice, steps: tracks[track] })),
          wavetable: snapshot.wavetable,
          wavetables: snapshot.wavetables,
        }, { original, patternIndex: legacyPatternIndex ?? 0, allowApproximate: true });
        if (snapshot.voices.some((voice) => !voice.filter.legacy)
            && !window.confirm('Save a Windows .pat? The original synthesizer will approximate some of this pattern’s sound settings.')) return;
        download(buffer, 'application/octet-stream', '.pat', snapshot.title);
      } else {
        const samples = await packDrumSamples(snapshot.drumTracks, assets);
        download(serializeProject(snapshot, undefined, samples), 'application/json', patternExtension, snapshot.title);
      }
      const synthOnly = mode === 'legacy' && snapshot.drumTracks?.length;
      setStatus({ message: 'Saved ' + snapshot.title + (synthOnly ? ' · Windows .pat contains the TS404 part' : ''), error: false });
    } catch (error) {
      reportError(error.message || 'The pattern could not be saved.');
    }
  }

  async function exportWav() {
    setExporting(true);
    setStatus({ message: 'Rendering WAV…', error: false });
    try {
      const segments = sequenceProject.segments ?? [sequenceProject];
      const pendingSamples = drumSampleIds(session.drumTracks.filter((track) => !track.muted && track.volume > 0
        && track.trimEnd > track.trimStart && segments.some(({ drumSteps }) => drumSteps?.[track.id]?.some((step) => (
          Array.isArray(step) ? step.some((velocity) => velocity > 0) : step > 0
        )))));
      const loaded = new Map(drumSamples.map((sample) => [sample.id, sample]));
      const samples = await Promise.all(pendingSamples.map(async (id) => {
        const { sampleRate, channels } = loaded.get(id) ?? await restoreDrumSample(id);
        return { id, sampleRate, channels };
      }));
      const buffer = await renderExport(sequenceProject, samples);
      download(buffer, 'audio/wav', '.wav', session.title);
      setStatus({ message: 'WAV exported.', error: false });
    } catch (error) {
      reportError(error.message || 'WAV export failed.');
    } finally {
      setExporting(false);
    }
  }

  function chooseInstrument(value) {
    setInstrument(value);
    if (value === 'drums') {
      setRecordingTarget(null);
      noteOff();
    }
  }

  function addDrum() {
    setEditor((current) => ({ ...current, session: addDrumTrack(current.session) }));
    setDrumTrackId(null);
  }

  function editDrum(id, updates) {
    setEditor((current) => ({ ...current, session: updateDrumTrack(current.session, id, updates) }));
  }

  function removeDrum(id) {
    drumImports.current.delete(id);
    setEditor((current) => ({ ...current, session: removeDrumTrack(current.session, id) }));
  }

  function editDrumStep(id, stepIndex, step) {
    setEditor((current) => ({
      ...current,
      session: setDrumStep(current.session, current.session.playlist[current.slotIndex], id, stepIndex, step),
    }));
  }

  async function loadDrumSample(id, file) {
    const version = importVersion.current;
    const request = Symbol();
    drumImports.current.set(id, request);
    const currentRequest = () => version === importVersion.current && drumImports.current.get(id) === request;
    try {
      const sample = await importDrumSample(file);
      if (!currentRequest()) return;
      rememberSamples([sample]);
      editDrum(id, { sampleId: sample.id, trimStart: 0, trimEnd: 1 });
      setStatus(restoredStatus('Loaded ' + sample.name, [sample]));
    } catch (error) {
      if (currentRequest()) reportError(error.message || 'The drum sample could not be loaded.');
    } finally {
      if (currentRequest()) drumImports.current.delete(id);
    }
  }

  function setTempo(nextBpm) {
    setEditor((current) => bpmForPattern(current.session, tempoPattern) === nextBpm ? current : {
      ...current, session: changePatternTempo(current.session, tempoPattern, nextBpm),
    });
  }

  function toggleTempoLock() {
    setEditor((current) => ({
      ...current,
      session: {
        ...current.session,
        tempoLock: current.session.tempoLock == null ? bpmForPattern(current.session, tempoPattern) : null,
      },
    }));
  }

  function setMaster(master) {
    setEditor((current) => ({ ...current, session: { ...current.session, master } }));
  }

  function setContinuousLfo(continuousLfo) {
    setEditor((current) => ({ ...current, session: { ...current.session, continuousLfo } }));
  }

  const selectTrack = useCallback((index) => {
    setEditor((current) => ({ ...current, trackIndex: index }));
  }, []);

  const newTrack = useCallback(() => {
    setEditor((current) => {
      const index = current.session.playlist[current.slotIndex];
      const count = patchForPattern(current.session, index).voices.length;
      return count >= maxTracks ? current : {
        ...current, session: addVoice(current.session, index), trackIndex: count,
      };
    });
  }, []);

  const renameTrack = useCallback((track, name) => {
    setEditor((current) => {
      const pattern = current.session.playlist[current.slotIndex];
      const next = renameVoice(current.session, pattern, track, name);
      return next === current.session ? current : { ...current, session: next };
    });
  }, []);

  const duplicateTrack = useCallback((track) => {
    setEditor((current) => {
      const pattern = current.session.playlist[current.slotIndex];
      const next = duplicateVoice(current.session, pattern, track);
      return next === current.session ? current : {
        ...current, session: next, trackIndex: patchForPattern(next, pattern).voices.length - 1,
      };
    });
  }, []);

  const removeTrack = useCallback((track) => {
    const patch = patchForPattern(session, patternIndex);
    const voice = patch.voices[track];
    if (!voice || patch.voices.length <= 1) return false;
    const affected = patch === session ? session.patterns.filter((pattern) => !pattern.patch).length : 1;
    const scope = affected > 1 ? `Its steps will be removed from ${affected} patterns that share this track.` : 'Its steps and effects will be removed.';
    if (!window.confirm(`Remove ${voice.name || `Track ${track + 1}`}? ${scope}`)) return false;

    stop();
    setEditor((current) => {
      const pattern = current.session.playlist[current.slotIndex];
      if (pattern !== patternIndex || patchForPattern(current.session, pattern).voices[track] !== voice) return current;
      const next = removeVoice(current.session, pattern, track);
      if (next === current.session) return current;
      const lastTrack = patchForPattern(next, pattern).voices.length - 1;
      return {
        ...current, session: next, revision: current.revision + 1,
        trackIndex: Math.min(current.trackIndex - Number(track < current.trackIndex), lastTrack),
      };
    });
    return true;
  }, [patternIndex, session, stop]);

  const updateVoice = useCallback((edit) => {
    setEditor((current) => {
      const index = current.session.playlist[current.slotIndex];
      const voices = patchForPattern(current.session, index).voices
        .map((voice, index) => index === current.trackIndex ? edit(voice) : voice);
      return { ...current, session: setPatternVoices(current.session, index, voices) };
    });
  }, []);

  const toggleMute = useCallback(() => {
    updateVoice((voice) => ({ ...voice, muted: !voice.muted }));
  }, [updateVoice]);

  const editParameter = useCallback((path, value) => {
    updateVoice((voice) => setVoiceParameter(voice, path, value));
  }, [updateVoice]);

  const changeEffects = useCallback((effects) => {
    updateVoice((voice) => ({ ...voice, effects }));
  }, [updateVoice]);

  const chooseSlot = useCallback((index) => {
    setEditor((current) => selectSlot(current, index));
  }, []);

  const activateSlot = useCallback((index) => {
    chooseSlot(index);
    if (playing && !previewing) seek(index * stepCount, stepCount);
  }, [chooseSlot, playing, previewing, seek]);

  const addSlot = useCallback((gap) => {
    setEditor((current) => {
      const source = current.session.playlist[current.slotIndex];
      const next = addPattern(current.session, source, gap);
      return next === current.session ? current : selectSlot(current, gap, next);
    });
  }, []);

  const moveSlot = useCallback((from, gap) => {
    setEditor((current) => {
      const next = movePatternSlot(current.session, from, gap);
      return next === current.session ? current : selectSlot(current, gap > from ? gap - 1 : gap, next);
    });
  }, []);

  const duplicateSlot = useCallback((index) => {
    setEditor((current) => {
      const next = duplicatePatternSlot(current.session, index);
      return next === current.session ? current : selectSlot(current, index + 1, next);
    });
  }, []);

  const removeSlot = useCallback((index) => {
    patternImports.current.clear();
    setEditor((current) => {
      const next = removePatternSlot(current.session, index);
      if (next === current.session) return current;
      const target = current.slotIndex > index ? current.slotIndex - 1 : current.slotIndex;
      return selectSlot(current, Math.min(target, next.playlist.length - 1), next);
    });
  }, []);

  const updateSteps = useCallback((edit, target) => {
    setEditor((current) => {
      const index = current.session.playlist[current.slotIndex];
      if (target && (target.patternIndex !== index || target.trackIndex !== current.trackIndex || target.revision !== current.revision)) return current;
      const patterns = current.session.patterns.map((pattern, patternNumber) => {
        if (patternNumber !== index) return pattern;
        return {
          ...pattern,
          tracks: pattern.tracks.map((track, trackNumber) => trackNumber === current.trackIndex ? edit(track) : track),
        };
      });
      return { ...current, session: { ...current.session, patterns } };
    });
  }, []);

  function toggleKeyboard() {
    if (keyboardMode) {
      noteOff();
      setRecordingTarget(null);
    } else prepareKeyboard();
    setKeyboardMode(!keyboardMode);
  }

  function toggleRecording() {
    if (recording) setRecordingTarget(null);
    else {
      setRecordingTarget({ patternIndex, trackIndex, revision });
      playSource('pattern');
    }
  }

  function playKeyboardNote(note, velocity) {
    noteOn({ project: selectedProject, trackIndex, note, velocity });
    if (recording) {
      const clock = readClock();
      if (clock) updateSteps((track) => recordTrackNote(track, note, clock), recordingTarget);
    }
  }

  const editStep = useCallback((index, key, value, quarter = null) => {
    updateSteps((track) => track.map((step, position) => {
      if (position !== index) return step;
      if (quarter === null) return { ...step, [key]: value };
      if (!step.substeps) return step;
      return {
        ...step,
        substeps: step.substeps.map((part, at) => at === quarter ? { ...part, [key]: value } : part),
      };
    }));
  }, [updateSteps]);

  const toggleStepSplit = useCallback((index) => {
    updateSteps((track) => track.map((step, position) => position === index ? toggleStepSubdivision(step) : step));
  }, [updateSteps]);

  function shiftSteps(direction) {
    updateSteps((track) => direction < 0
      ? [...track.slice(1), track[0]]
      : [track.at(-1), ...track.slice(0, -1)]);
  }

  function transposeNotes(semitones) {
    updateSteps((track) => {
      if (!canTransposeNotes(track, semitones)) return track;
      const transpose = (step) => ({ ...step, note: step.note + semitones });
      return track.map((step) => step.substeps
        ? { ...step, substeps: step.substeps.map(transpose) }
        : transpose(step));
    });
  }

  function randomizeSteps() {
    function randomize(step, first) {
      const note = 36 + intervals[Math.floor(Math.random() * intervals.length)];
      const gate = first || Math.random() < 0.72;
      return { ...step, note, gate, glide: gate && Math.random() < 0.17 };
    }
    const next = steps.map((step, index) => step.substeps ? {
      ...step,
      substeps: step.substeps.map((part, quarter) => randomize(part, index === 0 && quarter === 0)),
    } : randomize(step, index === 0));
    updateSteps(() => next);
  }

  return (
    <main className="instrument">
      <header className="instrument-header">
        <h1 className="brand">TS<span>404</span></h1>
        <div className="file-actions">
          <button type="button" aria-label="New project" disabled={starting} onClick={newProject}>New</button>
          <button id="open" type="button" aria-label="Open pattern or project" onClick={() => inputRef.current.click()}>Open</button>
          <input id="file" ref={inputRef} type="file" accept={[projectExtension, patternExtension, '.pat', '.json'].join(',')} hidden onChange={chooseFile} />
          <PatternSources patternIndex={patternIndex} onLoadPattern={loadPattern} onError={reportError} />
          <button id="save" type="button" aria-label="Save project" onClick={saveProject}>Save</button>
          <button id="export" type="button" disabled={exporting} onClick={exportWav}>Export WAV</button>
          <button className="theme-switch" type="button" aria-label="Dark mode" aria-pressed={theme === 'dark'}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {theme === 'dark' ? (
                <>
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19" />
                </>
              ) : <path d="M20.8 15.5A9 9 0 0 1 8.5 3.2 9 9 0 1 0 20.8 15.5Z" />}
            </svg>
          </button>
        </div>
        <Transport
          bpm={bpm}
          theme={theme}
          tempoKey={tempoLocked ? 'global' : tempoPattern}
          tempoLocked={tempoLocked}
          onToggleTempoLock={toggleTempoLock}
          master={session.master}
          projectVersion={projectVersion}
          onTempoChange={setTempo}
          onMasterChange={setMaster}
          audio={audio}
          playbackMode={playbackMode}
          onPlay={playSource}
          onStop={stop}
        />
      </header>

      <PatternSequence
        projectVersion={projectVersion}
        playlist={playlist}
        patterns={session.patterns}
        selectedSlot={slotIndex}
        activeSlot={activeSlot}
        continuousLfo={session.continuousLfo}
        onContinuousLfoChange={setContinuousLfo}
        canAdd={availableSlots > 0}
        canDuplicate={availableSlots > 0}
        onSelectSlot={chooseSlot}
        onActivateSlot={activateSlot}
        onAddSlot={addSlot}
        onMoveSlot={moveSlot}
        onDuplicateSlot={duplicateSlot}
        onRemoveSlot={removeSlot}
        onDropFiles={dropPatterns}
        onRenamePattern={renamePatternSlot}
        onExportPattern={exportPatternSlot}
      />

      <InstrumentTabs value={instrument} onChange={chooseInstrument} />

      <div id="panel-ts404" role="tabpanel" aria-labelledby="tab-ts404" hidden={instrument !== 'ts404'}>
        <StepSequencer
          title={editedPattern.name ?? (patternIndex === 0 ? session.title : '')}
          steps={steps}
          activeStep={activeStep}
          activeQuarter={audio.quarter}
          voices={voices}
          trackIndex={trackIndex}
          canAddTrack={voices.length < maxTracks}
          onTrackChange={selectTrack}
          onAddTrack={newTrack}
          onRenameTrack={renameTrack}
          onDuplicateTrack={duplicateTrack}
          onRemoveTrack={removeTrack}
          keyboardMode={keyboardMode}
          onToggleKeyboard={toggleKeyboard}
          onToggleMute={toggleMute}
          onStepChange={editStep}
          onToggleSplit={toggleStepSplit}
          onShift={shiftSteps}
          canTransposeDown={canTransposeNotes(steps, -1)}
          canTransposeUp={canTransposeNotes(steps, 1)}
          onTranspose={transposeNotes}
          onRandomize={randomizeSteps}
        />

        <KeyboardPanel
          enabled={keyboardMode && instrument === 'ts404'}
          recording={recording}
          starting={starting}
          onRecord={toggleRecording}
          onNoteOn={playKeyboardNote}
          onNoteOff={noteOff}
        />

        <Rack
          voices={voices}
          trackIndex={trackIndex}
          bpm={selectedProject.bpm}
          notePreview={notePreview}
          wavetable={wavetable}
          wavetables={wavetables}
          onParameterChange={editParameter}
          onEffectsChange={changeEffects}
        />
        <WavePreview
          mode={waveMode}
          onModeChange={setWaveMode}
          output={waveMode === 'note' ? notePreview : patternPreview}
          trackIndex={trackIndex}
          patternIndex={patternIndex}
          playlist={playlist}
          previewing={previewing}
          playing={playing && instrument === 'ts404'}
          readClock={audio.readClock}
        />
      </div>

      <div id="panel-drums" role="tabpanel" aria-labelledby="tab-drums" hidden={instrument !== 'drums'}>
        <DrumSampler
          tracks={session.drumTracks}
          lanes={drumLanes}
          assets={assets}
          selectedTrackId={selectedDrumTrack?.id}
          activeStep={activeStep}
          activeQuarter={audio.quarter}
          onSelectTrack={setDrumTrackId}
          onAddTrack={addDrum}
          onRemoveTrack={removeDrum}
          onUpdateTrack={editDrum}
          onLoadSample={loadDrumSample}
          onAudition={auditionDrum}
          onEditStep={editDrumStep}
          canAddTrack={session.drumTracks.length < maxDrumTracks}
        />
      </div>

      <footer className="instrument-footer">
        <p id="status" role="status" aria-live="polite" data-error={status.error}>{status.message}</p>
        <span><kbd>Space</kbd> Play sequence / stop</span>
      </footer>
    </main>
  );
}
