import { useCallback, useEffect, useRef, useState } from 'react';

export function useWavePreviews(project, patternIndex, trackIndex, showPattern, drumSamples, enabled = true) {
  const [results, setResults] = useState({});
  const worker = useRef(null);
  const serial = useRef(0);
  const pending = useRef({});

  useEffect(() => {
    const renderer = new Worker(new URL('../wav-worker.mjs', import.meta.url), { type: 'module' });
    worker.current = renderer;
    renderer.onmessage = ({ data }) => {
      const match = Object.entries(pending.current).find(([, request]) => request.id === data.requestId);
      if (match) {
        const [mode, request] = match;
        setResults((current) => ({ ...current, [mode]: { ...request, ...data } }));
      }
    };
    renderer.onerror = () => {
      const error = 'The waveform renderer could not start.';
      const latest = Object.entries(pending.current).map(([mode, request]) => [mode, { ...request, error }]);
      setResults(Object.fromEntries(latest));
    };
    return () => {
      renderer.terminate();
      worker.current = null;
    };
  }, []);

  useEffect(() => {
    if (drumSamples) worker.current?.postMessage({ drumSamples });
  }, [drumSamples]);

  const render = useCallback((mode, project, patternIndex, trackIndex) => {
    const id = ++serial.current;
    pending.current[mode] = { id, patternIndex, trackIndex };
    const timeout = setTimeout(() => {
      worker.current?.postMessage({ project, preview: { mode, trackIndex }, requestId: id });
    }, 100);
    return () => clearTimeout(timeout);
  }, []);

  useEffect(() => {
    if (enabled) return render('note', project, patternIndex, trackIndex);
  }, [render, project, patternIndex, trackIndex, enabled]);
  useEffect(() => {
    if (showPattern) return render('pattern', project, patternIndex);
  }, [render, project, patternIndex, showPattern, drumSamples]);

  return {
    notePreview: results.note?.patternIndex === patternIndex && results.note.trackIndex === trackIndex ? results.note : null,
    patternPreview: results.pattern?.patternIndex === patternIndex ? results.pattern : null,
  };
}
