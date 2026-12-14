import {createPlaybackEngine, SynthEngine} from './synth-core.mjs';
import {trackEffectsTail} from './track-effects.mjs';

class TS404Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = createPlaybackEngine(sampleRate, {voices: []});
    this.lastPosition = '';
    this.pendingSeek = null;
    this.heldNote = null;
    this.auditionTail = 0;
    this.port.onmessage = ({data}) => {
      try {
        if (data.type === 'note-on') {
          this.noteOn(data);
          return;
        }
        if (data.type === 'note-off') {
          this.noteOff(data.note);
          return;
        }
        if (data.type === 'seek') {
          this.pendingSeek = data;
          return;
        }
        if (data.type === 'drum-samples') {
          this.engine.setDrumSamples(data.samples);
          return;
        }
        if (data.type === 'drum-audition') {
          this.engine.auditionDrum(data.trackId);
          return;
        }
        if (data.type === 'project') {
          this.engine.setProject(data.project, {reset: Boolean(data.reset), keepPosition: Boolean(data.keepPosition)});
          this.clockGeneration = data.clockGeneration;
          if (data.reset) this.pendingSeek = null;
        }
        if (data.type === 'start') this.engine.start();
        if (data.type === 'stop') {
          this.pendingSeek = null;
          this.engine.stop();
        }
        this.reportPosition();
      } catch (error) {
        const audition = data.type === 'note-on' || data.type === 'note-off' || data.type === 'drum-audition';
        this.port.postMessage({type: 'error', message: error.message, ...(audition && {audition: true})});
      }
    };
  }

  noteOn({project, trackIndex, note, velocity}) {
    if (!Number.isInteger(note) || note < 0 || note > 127) return;
    const source = project ? project.segments?.[0] ?? project : this.auditionProject;
    if (!source?.voices?.[trackIndex]) return;
    if (!this.audition || project || this.auditionTrack !== trackIndex) {
      const reset = this.auditionTrack !== trackIndex;
      // Preserve the track's index and mixer gain while the other voices stay silent.
      const voices = source.voices.map((voice, index) => index === trackIndex
        ? {...voice, steps: undefined}
        : {muted: true, filter: {legacy: voice?.filter?.legacy}, delay: {mix: 0}});
      this.audition ??= new SynthEngine(sampleRate, {voices: []});
      this.audition.setProject({...source, voices}, {reset});
      this.auditionProject = source;
      this.auditionTrack = trackIndex;
    }
    this.audition.holdNote(trackIndex, note);
    this.heldNote = note;
    this.auditionGain = Number.isFinite(velocity) ? Math.min(1, Math.max(0, velocity)) : 1;
  }

  noteOff(note) {
    if (this.heldNote === null || (note != null && this.heldNote !== note)) return;
    this.heldNote = null;
    const config = this.audition.voices[this.auditionTrack].config;
    const delay = config.delayMix > 0 ? 2 * config.delayFrames : 0;
    const effects = trackEffectsTail(config.effects);
    this.auditionTail = Math.ceil(Math.min(12 * sampleRate,
      config.ampEnv.release + delay + (effects + 0.15) * sampleRate));
    this.audition.stop();
  }

  mixAudition(left, right) {
    if (this.noteLeft?.length !== left.length) {
      this.noteLeft = new Float32Array(left.length);
      this.noteRight = new Float32Array(left.length);
    }
    this.audition.render(this.noteLeft, right ? this.noteRight : undefined);
    const gain = this.auditionGain;
    for (let index = 0; index < left.length; index++) {
      left[index] = Math.min(1, Math.max(-1, left[index] + this.noteLeft[index] * gain));
      if (right) right[index] = Math.min(1, Math.max(-1, right[index] + this.noteRight[index] * gain));
    }
    if (this.heldNote === null) {
      this.auditionTail -= left.length;
      if (this.auditionTail <= 0) this.audition = null;
    }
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
      if (this.pendingSeek) {
        const {step, patternLength, clockGeneration} = this.pendingSeek;
        this.pendingSeek = null;
        this.engine.seek(step, patternLength);
        this.clockGeneration = clockGeneration;
      }
      this.engine.render(left, right);
      if (this.audition) this.mixAudition(left, right);
      // currentFrame is the start of the block, while the engine reports its end.
      this.reportPosition((globalThis.currentFrame + left.length) / sampleRate);
    }
    return true;
  }
}

registerProcessor('ts404-synth', TS404Processor);
