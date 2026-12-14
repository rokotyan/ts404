import { useEffect, useRef, useState } from 'react';
import { Fader } from './components/audio-ui/fader/react.tsx';
import { stepCount } from './project.mjs';

function drawScope(canvas, context, analyser, samples, gridColor, traceColor) {
  const { width: cssWidth, height: cssHeight } = canvas.getBoundingClientRect();
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.ceil(cssWidth * scale);
  const height = Math.ceil(cssHeight * scale);
  if (!width || !height) return;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  context.clearRect(0, 0, width, height);
  context.lineWidth = 1;
  context.strokeStyle = gridColor;
  context.beginPath();
  for (let x = 0.5; x < width; x += 19 * scale) {
    context.moveTo(x, 0);
    context.lineTo(x, height);
  }
  for (let y = 0.5; y < height; y += 12 * scale) {
    context.moveTo(0, y);
    context.lineTo(width, y);
  }
  context.stroke();

  if (analyser) analyser.getFloatTimeDomainData(samples);
  context.strokeStyle = traceColor;
  context.lineWidth = scale;
  context.beginPath();
  for (let index = 0; index < samples.length; index += 1) {
    const x = index * width / (samples.length - 1);
    const y = height * (0.5 - (analyser ? samples[index] : 0) * 0.42);
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.stroke();
}

function Scope({ playing, position, analyser, theme }) {
  const canvasRef = useRef(null);
  const currentStep = String(position < 0 ? 1 : position % stepCount + 1).padStart(2, '0');

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas.getContext('2d');
    if (!context) return undefined;

    const activeAnalyser = playing ? analyser : null;
    const samples = new Float32Array(activeAnalyser?.fftSize ?? 1024);
    const colors = getComputedStyle(canvas);
    const gridColor = colors.getPropertyValue('--scope-grid').trim();
    const traceColor = colors.getPropertyValue(activeAnalyser ? '--scope-active' : '--scope-idle').trim();
    const paint = () => drawScope(canvas, context, activeAnalyser, samples, gridColor, traceColor);
    if (activeAnalyser) {
      let frame;
      const animate = () => {
        paint();
        frame = requestAnimationFrame(animate);
      };
      animate();
      return () => cancelAnimationFrame(frame);
    }

    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [playing, analyser, theme]);

  return (
    <div className="scope" aria-label="Output oscilloscope" data-playing={playing}>
      <canvas id="scope" ref={canvasRef} aria-hidden="true" />
      <span id="position" className="scope-position" aria-hidden="true">{playing ? currentStep : '–'} / {stepCount}</span>
    </div>
  );
}

function Tempo({ bpm, tempoKey, locked, onChange, onToggleLock }) {
  const [draft, setDraft] = useState(null);

  function editTempo(event) {
    const { value, valueAsNumber } = event.currentTarget;
    setDraft({ target: tempoKey, value });
    if (Number.isInteger(valueAsNumber) && valueAsNumber >= 1 && valueAsNumber <= 999) {
      onChange(valueAsNumber);
    }
  }

  function finishTempo(event) {
    const value = event.currentTarget.valueAsNumber;
    if (draft?.target === tempoKey && Number.isFinite(value)) {
      onChange(Math.min(999, Math.max(1, Math.round(value))));
    }
    setDraft(null);
  }

  return (
    <div className="tempo">
      <label className="transport-label" htmlFor="tempo">Tempo · BPM</label>
      <input
        id="tempo"
        type="number"
        inputMode="numeric"
        min="1"
        max="999"
        step="1"
        value={draft?.target === tempoKey ? draft.value : bpm}
        aria-label="Tempo in beats per minute"
        onChange={editTempo}
        onBlur={finishTempo}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
      <button className="tempo-lock" type="button" aria-label="Lock tempo"
        aria-pressed={locked} title={locked ? 'Unlock pattern tempos' : 'Lock tempo for all patterns'} onClick={onToggleLock}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3.5" y="7" width="9" height="6.5" rx="1.15" />
          <path d={locked ? 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2' : 'M10.5 7V5a2.5 2.5 0 0 0-5 0'} />
          <path d="M8 9.5v1.5" />
        </svg>
      </button>
    </div>
  );
}

export default function Transport({
  bpm, theme, tempoKey, tempoLocked, onToggleTempoLock, master, projectVersion,
  onTempoChange, onMasterChange, audio, playbackMode, onPlay, onStop,
}) {
  const { playing, starting } = audio;
  const playingPattern = playing && playbackMode === 'pattern';
  const playingSequence = playing && playbackMode === 'sequence';
  const formatVolume = (value) => Math.round(value * 100) + '%';
  return (
    <section className="transport" aria-label="Transport">
      <Scope playing={playing} position={audio.position} analyser={audio.analyser} theme={theme} />
      <div className="transport-buttons">
        <button id="play-pattern" className="play pattern-play" type="button" aria-label="Play selected pattern"
          title="Play selected pattern" data-playing={playingPattern} disabled={playingPattern || starting}
          onClick={() => onPlay('pattern')}>
          <span className="play-symbol" aria-hidden="true" />Pattern
        </button>
        <button id="play" className="play sequence-play" type="button" aria-label="Play sequence"
          aria-keyshortcuts="Space" title="Play sequence (Space)" data-playing={playingSequence}
          disabled={playingSequence || starting} onClick={() => onPlay('sequence')}>
          <span className="play-symbol" aria-hidden="true" />Sequence
        </button>
        <button id="stop" className="stop" type="button" aria-label="Stop" title="Stop playback" disabled={!playing} onClick={onStop}>
          <span className="stop-symbol" aria-hidden="true" />
        </button>
      </div>
      <Fader.Root className="master-fader" value={master} orientation="horizontal" min={0} max={1}
        step={0.01} largeStep={0.1} onValueChange={onMasterChange}>
        <Fader.Label className="transport-label">Master</Fader.Label>
        <Fader.Value className="master-value">{formatVolume(master)}</Fader.Value>
        <Fader.Control className="master-fader-control">
          <Fader.Track className="master-fader-track">
            <Fader.Indicator className="master-fader-indicator" />
          </Fader.Track>
          <Fader.Thumb className="master-fader-thumb" aria-label="Master volume"
            getAriaValueText={(_formatted, value) => formatVolume(value)} />
        </Fader.Control>
      </Fader.Root>
      <Tempo key={projectVersion} bpm={bpm} tempoKey={tempoKey} locked={tempoLocked}
        onChange={onTempoChange} onToggleLock={onToggleTempoLock} />
    </section>
  );
}
