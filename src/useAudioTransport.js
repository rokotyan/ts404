import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import workletUrl from '../synth-worklet.mjs?worker&url';

const analyserSize = 1024;
const stoppedPlayhead = { position: -1, quarter: -1 };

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

export function useAudioTransport(project, resetRevision, onError) {
  const connection = useRef(null);
  const latest = useRef({ project, resetRevision });
  const pending = useRef(false);
  const running = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [playhead, setPlayhead] = useState(stoppedPlayhead);
  const [analyser, setAnalyser] = useState(null);

  useLayoutEffect(() => {
    latest.current = { project, resetRevision };
  }, [project, resetRevision]);

  useEffect(() => {
    const active = connection.current;
    if (!active?.node) return undefined;

    const frame = requestAnimationFrame(() => {
      const requested = latest.current;
      if (connection.current !== active
        || requested.project !== project || requested.resetRevision !== resetRevision
        || (active.project === project && active.revision === resetRevision)) return;
      const reset = active.revision !== resetRevision;
      if (reset) {
        active.clock = null;
        active.clockGeneration++;
        setPlayhead(stoppedPlayhead);
      }
      active.node.port.postMessage({ type: 'project', project, reset, clockGeneration: active.clockGeneration });
      active.project = project;
      active.revision = resetRevision;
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

  const play = useCallback(async (start = latest.current) => {
    if (pending.current || running.current) return;
    latest.current = start;
    pending.current = true;
    setStarting(true);
    let active = connection.current;
    try {
      if (!active) {
        if (!window.AudioContext || !window.AudioWorkletNode) {
          throw new Error('AudioWorklet is unavailable here. Open the synth on localhost or over HTTPS.');
        }
        const context = new AudioContext({ sampleRate: 44_100 });
        active = { context, clockGeneration: 0 };
        connection.current = active;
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
            stop();
            onError(data.message || 'The audio engine could not read the project.');
          } else if (data.type === 'position' && running.current && data.clockGeneration === active.clockGeneration) {
            const playhead = data.step < 0 ? stoppedPlayhead : { position: data.step, quarter: data.quarter ?? 0 };
            active.clock = data.clock ? { ...data.clock, ...playhead, cycle: data.cycle } : null;
            setPlayhead((previous) => previous.position === playhead.position && previous.quarter === playhead.quarter
              ? previous : playhead);
          }
        };
        node.onprocessorerror = () => {
          stop();
          setAnalyser(null);
          connection.current = null;
          closeConnection(active);
          onError('The audio engine stopped. Press Play to reconnect.');
        };
        context.onstatechange = () => {
          if (context.state !== 'running') stop();
        };
      } else if (active.context.state !== 'running') {
        await active.context.resume();
      }
      if (connection.current !== active) return;

      const current = latest.current;
      active.clock = null;
      active.clockGeneration++;
      active.node.port.postMessage({
        type: 'project', project: current.project, reset: true, clockGeneration: active.clockGeneration,
      });
      active.node.port.postMessage({ type: 'start' });
      active.project = current.project;
      active.revision = current.resetRevision;
      running.current = true;
      setPlaying(true);
    } catch (error) {
      if (connection.current === active) {
        connection.current = null;
        closeConnection(active);
        setAnalyser(null);
        onError(error.message || 'Audio playback could not start.');
      }
    } finally {
      pending.current = false;
      setStarting(false);
    }
  }, [onError, stop]);

  return { playing, starting, ...playhead, analyser, play, stop, readClock };
}
