import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import workletUrl from '../synth-worklet.mjs?worker&url';

const analyserSize = 1024;
const stoppedPlayhead = { position: -1, quarter: -1 };
const noDrumSamples = [];

function closeConnection(connection) {
  if (!connection) return;

  const { context, node } = connection;
  context.onstatechange = null;
  if (node) {
    node.onprocessorerror = null;
    node.port.onmessage = null;
    node.port.close();
    node.disconnect();
  }
  if (context.state !== 'closed') context.close().catch(() => {});
}

function syncProject(active, { project, resetRevision, patternLoopRevision }) {
  if (active.project === project && active.revision === resetRevision) return false;
  const reset = active.revision !== resetRevision;
  const keepPosition = reset && patternLoopRevision != null && active.patternLoopRevision === patternLoopRevision;
  if (reset) {
    active.clock = null;
    active.clockGeneration++;
  }
  active.node.port.postMessage({ type: 'project', project, reset, keepPosition, clockGeneration: active.clockGeneration });
  active.project = project;
  active.revision = resetRevision;
  active.patternLoopRevision = patternLoopRevision;
  return reset && !keepPosition;
}

function syncDrumSamples(active, samples) {
  if (active.drumSamples === samples) return;
  active.node.port.postMessage({ type: 'drum-samples', samples });
  active.drumSamples = samples;
}

export function useAudioTransport(project, resetRevision, onError, patternLoopRevision, drumSamples = noDrumSamples) {
  const connection = useRef(null);
  const latest = useRef({ project, resetRevision, patternLoopRevision });
  const latestDrumSamples = useRef(drumSamples);
  const pending = useRef(false);
  const running = useRef(false);
  const heldNote = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [playhead, setPlayhead] = useState(stoppedPlayhead);
  const [analyser, setAnalyser] = useState(null);

  useLayoutEffect(() => {
    latest.current = { project, resetRevision, patternLoopRevision };
  }, [project, resetRevision, patternLoopRevision]);

  useLayoutEffect(() => {
    latestDrumSamples.current = drumSamples;
    const active = connection.current;
    if (active?.node) syncDrumSamples(active, drumSamples);
  }, [drumSamples]);

  useEffect(() => {
    const active = connection.current;
    if (!active?.node) return undefined;

    const frame = requestAnimationFrame(() => {
      const requested = latest.current;
      if (connection.current !== active
        || requested.project !== project || requested.resetRevision !== resetRevision) return;
      if (syncProject(active, requested)) setPlayhead(stoppedPlayhead);
    });
    return () => cancelAnimationFrame(frame);
  }, [project, resetRevision]);

  useEffect(() => {
    // Fast Refresh can keep React state after disposing the browser audio connection.
    setPlaying(false);
    setStarting(false);
    setPlayhead(stoppedPlayhead);
    setAnalyser(null);
    return () => {
      const active = connection.current;
      connection.current = null;
      pending.current = false;
      running.current = false;
      heldNote.current = null;
      closeConnection(active);
    };
  }, []);

  const stop = useCallback(() => {
    if (!running.current) return;
    running.current = false;
    const active = connection.current;
    if (active) {
      active.clock = null;
      active.node?.port.postMessage({ type: 'stop' });
    }
    setPlaying(false);
    setPlayhead(stoppedPlayhead);
  }, []);

  const seek = useCallback((step, patternLength) => {
    const active = connection.current;
    if (!running.current || !active?.node) return;
    syncProject(active, latest.current);
    active.clock = null;
    active.node.port.postMessage({ type: 'seek', step, patternLength, clockGeneration: ++active.clockGeneration });
  }, []);

  const readClock = useCallback(() => {
    const active = connection.current;
    const clock = active?.clock;
    if (!running.current || !clock || active.context.state !== 'running'
      || active.revision !== latest.current.resetRevision) return null;

    const { position, quarter, cycle, secondsPerStep } = clock;
    const elapsed = clock.secondsInStep + (active.context.currentTime - clock.contextTime);
    const secondsInStep = Math.min(secondsPerStep, Math.max(0, elapsed));
    return { position, quarter, cycle, secondsInStep, secondsPerStep };
  }, []);

  const noteOff = useCallback((note) => {
    const held = heldNote.current;
    if (!held || (note != null && note !== held.note)) return;
    heldNote.current = null;
    connection.current?.node?.port.postMessage({ type: 'note-off' });
  }, []);

  const getConnection = useCallback(async () => {
    let active = connection.current;
    if (!active) {
      if (!window.AudioContext || !window.AudioWorkletNode) {
        throw new Error('AudioWorklet is unavailable here. Open the synth on localhost or over HTTPS.');
      }
      const context = new AudioContext({ sampleRate: 44_100 });
      active = { context, clockGeneration: 0 };
      connection.current = active;
      active.ready = (async () => {
        await Promise.all([context.resume(), context.audioWorklet.addModule(workletUrl)]);
        if (connection.current !== active) return;

        const node = new AudioWorkletNode(context, 'ts404-synth', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        active.node = node;
        const scope = context.createAnalyser();
        scope.fftSize = analyserSize;
        node.connect(scope).connect(context.destination);
        setAnalyser(scope);

        node.port.onmessage = ({ data }) => {
          if (data.type === 'error') {
            if (data.audition) noteOff();
            else stop();
            onError(data.message || 'The audio engine could not read the project.');
          } else if (data.type === 'position' && running.current && data.clockGeneration === active.clockGeneration) {
            const playhead = data.step < 0 ? stoppedPlayhead : { position: data.step, quarter: data.quarter ?? 0 };
            active.clock = data.clock ? { ...data.clock, ...playhead, cycle: data.cycle } : null;
            setPlayhead((previous) => previous.position === playhead.position && previous.quarter === playhead.quarter
              ? previous : playhead);
          }
        };
        node.onprocessorerror = () => {
          noteOff();
          stop();
          setAnalyser(null);
          connection.current = null;
          closeConnection(active);
          onError('The audio engine stopped. Press Play to reconnect.');
        };
        context.onstatechange = () => {
          if (context.state !== 'running') {
            noteOff();
            stop();
          }
        };
      })();
    }

    try {
      await active.ready;
      if (connection.current !== active) return null;
      if (active.context.state !== 'running') await active.context.resume();
      return connection.current === active ? active : null;
    } catch (error) {
      if (connection.current === active) {
        active.failed = true;
        connection.current = null;
        closeConnection(active);
        setAnalyser(null);
      }
      if (active.failed) throw error;
      return null;
    }
  }, [noteOff, onError, stop]);

  const prepareKeyboard = useCallback(() => {
    getConnection().catch((error) => onError(error.message || 'Keyboard audio could not start.'));
  }, [getConnection, onError]);

  const auditionDrum = useCallback(async (trackId) => {
    try {
      const active = await getConnection();
      if (!active) return;
      syncDrumSamples(active, latestDrumSamples.current);
      syncProject(active, latest.current);
      active.node.port.postMessage({ type: 'drum-audition', trackId });
    } catch (error) {
      onError(error.message || 'The drum sample could not play.');
    }
  }, [getConnection, onError]);

  const noteOn = useCallback(async ({ project, trackIndex, note, velocity }) => {
    if (!Number.isInteger(note) || note < 0 || note > 127) return;
    const held = { note };
    heldNote.current = held;
    try {
      const active = await getConnection();
      if (!active || heldNote.current !== held) return;
      active.node.port.postMessage({
        type: 'note-on', trackIndex, note, velocity, ...(active.auditionProject !== project && { project }),
      });
      active.auditionProject = project;
    } catch (error) {
      if (heldNote.current === held) {
        heldNote.current = null;
        onError(error.message || 'The keyboard note could not start.');
      }
    }
  }, [getConnection, onError]);

  const play = useCallback(async (start = latest.current) => {
    if (pending.current || running.current) return;
    latest.current = start;
    pending.current = true;
    setStarting(true);
    try {
      const active = await getConnection();
      if (!active) return;
      const current = latest.current;
      active.clock = null;
      active.clockGeneration++;
      syncDrumSamples(active, latestDrumSamples.current);
      active.node.port.postMessage({
        type: 'project', project: current.project, reset: true, clockGeneration: active.clockGeneration,
      });
      active.node.port.postMessage({ type: 'start' });
      active.project = current.project;
      active.revision = current.resetRevision;
      active.patternLoopRevision = current.patternLoopRevision;
      running.current = true;
      setPlaying(true);
    } catch (error) {
      onError(error.message || 'Audio playback could not start.');
    } finally {
      pending.current = false;
      setStarting(false);
    }
  }, [getConnection, onError]);

  return { playing, starting, ...playhead, analyser, play, stop, seek, readClock, prepareKeyboard, noteOn, noteOff, auditionDrum };
}
