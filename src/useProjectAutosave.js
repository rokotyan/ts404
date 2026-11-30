import { useCallback, useLayoutEffect, useRef } from 'react';
import { openProject, patchForPattern } from './project.mjs';

const storageKey = 'ts404-project-autosave';
const saveDelay = 350;

function clampIndex(index, length) {
  return Number.isInteger(index) ? Math.max(0, Math.min(length - 1, index)) : 0;
}

export function restoreProjectAutosave() {
  try {
    const json = window.localStorage.getItem(storageKey);
    if (!json) return null;

    const restored = openProject('Autosave.ts404.json', new TextEncoder().encode(json));
    const session = restored.playlist.length ? restored : { ...restored, playlist: [0] };
    const view = JSON.parse(json).autosave;
    const slotIndex = clampIndex(view?.slotIndex, session.playlist.length);
    const { voices } = patchForPattern(session, session.playlist[slotIndex]);
    const trackIndex = clampIndex(view?.trackIndex, voices.length);
    return { session, slotIndex, trackIndex };
  } catch {
    return null;
  }
}

export function useProjectAutosave({ session, slotIndex, trackIndex }, onError) {
  const latest = useRef(null);
  const saved = useRef(null);
  const notified = useRef(false);

  const flush = useCallback(() => {
    const snapshot = latest.current;
    if (!snapshot || saved.current === snapshot) return;

    const { session: project, slotIndex: slot, trackIndex: track } = snapshot;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({
        ...project,
        autosave: { slotIndex: slot, trackIndex: track },
      }));
      saved.current = snapshot;
      notified.current = false;
    } catch {
      if (!notified.current) onError?.('Autosave could not write to this browser. Use Save to download your project.');
      notified.current = true;
    }
  }, [onError]);

  useLayoutEffect(() => {
    // A lifecycle event can arrive before passive effects for this commit.
    latest.current = { session, slotIndex, trackIndex };
    const timer = window.setTimeout(flush, saveDelay);
    return () => window.clearTimeout(timer);
  }, [session, slotIndex, trackIndex, flush]);

  useLayoutEffect(() => {
    function saveWhenHidden() {
      if (document.visibilityState === 'hidden') flush();
    }

    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', saveWhenHidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', saveWhenHidden);
    };
  }, [flush]);
}
