import {createPlaybackEngine} from './synth-core.mjs';

class TS404Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = createPlaybackEngine(sampleRate, {voices: []});
    this.lastPosition = '';
    this.port.onmessage = ({data}) => {
      try {
        if (data.type === 'project') {
          this.engine.setProject(data.project, {reset: Boolean(data.reset)});
          this.clockGeneration = data.clockGeneration;
        }
        if (data.type === 'start') this.engine.start();
        if (data.type === 'stop') this.engine.stop();
        this.reportPosition();
      } catch (error) {
        this.port.postMessage({type: 'error', message: error.message});
      }
    };
  }

  reportPosition(contextTime) {
    const {step, quarter, steps, cycle, playing} = this.engine;
    const active = playing && step >= 0;
    if (active && contextTime === undefined) return;
    const secondsPerStep = active ? this.engine.secondsPerStep : 0;
    const position = `${step}:${quarter}:${steps}:${cycle}:${playing}:${secondsPerStep}:${this.clockGeneration}`;
    if (position !== this.lastPosition) {
      this.lastPosition = position;
      const message = {type: 'position', step, quarter, steps, cycle, playing};
      if (this.clockGeneration !== undefined) message.clockGeneration = this.clockGeneration;
      if (active && Number.isFinite(contextTime)) {
        message.clock = {contextTime, secondsInStep: this.engine.secondsInStep, secondsPerStep};
      }
      this.port.postMessage(message);
    }
  }

  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    if (left) {
      this.engine.render(left, right);
      // currentFrame is the start of the block, while the engine reports its end.
      this.reportPosition((globalThis.currentFrame + left.length) / sampleRate);
    }
    return true;
  }
}

registerProcessor('ts404-synth', TS404Processor);
