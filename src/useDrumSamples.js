import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { drumSampleIds, restoreDrumSample } from './drum-samples.js';

export function useDrumSamples(tracks, onError) {
  const [assets, setAssets] = useState({});
  const latest = useRef(assets);
  const sampleKey = JSON.stringify(drumSampleIds(tracks).sort());
  const ids = useMemo(() => JSON.parse(sampleKey), [sampleKey]);

  useLayoutEffect(() => { latest.current = assets; }, [assets]);

  const rememberSamples = useCallback((samples) => {
    if (!samples.length) return;
    setAssets((current) => ({ ...current, ...Object.fromEntries(samples.map((asset) => [asset.id, asset])) }));
  }, []);

  useEffect(() => {
    const wanted = new Set(ids);
    if (Object.keys(assets).some((id) => !wanted.has(id))) {
      setAssets((current) => Object.fromEntries(Object.entries(current).filter(([id]) => wanted.has(id))));
    }
  }, [ids, assets]);

  useEffect(() => {
    let active = true;
    const missing = ids.filter((id) => !Object.hasOwn(latest.current, id));
    if (missing.length) {
      Promise.allSettled(missing.map(restoreDrumSample)).then((results) => {
        if (!active) return;
        rememberSamples(results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []));
        const failure = results.find((result) => result.status === 'rejected');
        if (failure) onError(failure.reason?.message || 'A drum sample could not be restored.');
      });
    }
    return () => { active = false; };
  }, [ids, onError, rememberSamples]);

  const drumSamples = useMemo(() => ids.flatMap((id) => {
    if (!Object.hasOwn(assets, id)) return [];
    const { sampleRate, channels } = assets[id];
    return [{ id, sampleRate, channels }];
  }), [assets, ids]);

  return { assets, drumSamples, rememberSamples };
}
