import { renderWav } from './synth-core.mjs';

self.onmessage = ({ data: { project, tail } }) => {
  try {
    const buffer = renderWav(project, { loops: 1, tail });
    self.postMessage({ buffer }, [buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
