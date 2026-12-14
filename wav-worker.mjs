import { renderWav } from './synth-core.mjs';
import { renderWavePreview } from './wave-preview.mjs';

let sampleBank = [];

self.onmessage = ({ data: { project, tail, preview, requestId, drumSamples } }) => {
  try {
    if (drumSamples) sampleBank = drumSamples;
    if (!project) return;
    if (preview) {
      const result = renderWavePreview(project, { ...preview, drumSamples: sampleBank });
      const buffers = [result.peaks.buffer];
      if (result.levels) buffers.push(result.levels.buffer);
      self.postMessage({ requestId, ...result }, buffers);
      return;
    }
    const buffer = renderWav(project, { loops: 1, tail, drumSamples: sampleBank });
    self.postMessage({ buffer }, [buffer]);
  } catch (error) {
    self.postMessage(preview ? { requestId, error: error.message } : { error: error.message });
  }
};
