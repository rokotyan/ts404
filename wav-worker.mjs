import { renderWav } from './synth-core.mjs';
import { renderWavePreview } from './wave-preview.mjs';

self.onmessage = ({ data: { project, tail, preview, requestId } }) => {
  try {
    if (preview) {
      const result = renderWavePreview(project, preview);
      const buffers = [result.peaks.buffer];
      if (result.levels) buffers.push(result.levels.buffer);
      self.postMessage({ requestId, ...result }, buffers);
      return;
    }
    const buffer = renderWav(project, { loops: 1, tail });
    self.postMessage({ buffer }, [buffer]);
  } catch (error) {
    self.postMessage(preview ? { requestId, error: error.message } : { error: error.message });
  }
};
