import {createPlaybackEngine} from './synth-core.mjs';

class TS404Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = createPlaybackEngine(sampleRate, {voices: []});
    this.lastPosition = '';
    this.port.onmessage = ({data}) => {
      try {
        if (data.type === 'project') this.engine.setProject(data.project, {reset: Boolean(data.reset)});
        if (data.type === 'start') this.engine.start();
        if (data.type === 'stop') this.engine.stop();
        this.reportPosition();
      } catch (error) {
        this.port.postMessage({type: 'error', message: error.message});
      }
    };
  }

  reportPosition() {
    const {step, steps, cycle, playing} = this.engine;
    const position = `${step}:${steps}:${cycle}:${playing}`;
    if (position !== this.lastPosition) {
      this.lastPosition = position;
      this.port.postMessage({type: 'position', step, steps, cycle, playing});
    }
  }

  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    if (left) this.engine.render(left, right);
    this.reportPosition();
    return true;
  }
}

registerProcessor('ts404-synth', TS404Processor);
