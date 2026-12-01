import { useEffect, useRef } from 'react';
import { noteName } from './ChromaticNotePicker.jsx';
import { quartersPerStep, stepCount } from './project.mjs';
import Waveform from './Waveform.jsx';

export default function WavePreview({
  output, mode, onModeChange, trackIndex, patternIndex, playlist, previewing, playing, readClock,
}) {
  const cursor = useRef(null);
  const cursorTime = useRef(null);
  const hasWave = Boolean(output?.peaks?.length);

  useEffect(() => {
    if (!playing || !hasWave) return;
    const marker = cursor.current;
    const label = cursorTime.current;
    const noteStart = mode === 'note' ? output.step + (output.quarter ?? 0) / quartersPerStep : 0;
    let frame;

    function draw() {
      const clock = readClock();
      let time = -1;
      if (clock && (previewing || playlist[Math.floor(clock.position / stepCount)] === patternIndex)) {
        const step = clock.position % stepCount;
        time = (step - noteStart) * clock.secondsPerStep + clock.secondsInStep;
      }
      marker.hidden = time < 0 || time > output.duration;
      if (!marker.hidden) {
        const fraction = time / output.duration;
        marker.style.left = `${fraction * 100}%`;
        marker.toggleAttribute('data-align-end', fraction > 0.8);
        label.textContent = `${time.toFixed(3)} s`;
      }
      frame = requestAnimationFrame(draw);
    }
    draw();
    return () => {
      cancelAnimationFrame(frame);
      marker.hidden = true;
    };
  }, [hasWave, mode, output, patternIndex, playing, playlist, previewing, readClock]);

  const source = mode === 'pattern' ? 'Pattern mix' : `Track ${trackIndex + 1}`;
  const pitch = output?.note == null ? '' : ` · ${noteName(output.note)}`;
  const step = output?.step == null ? '' : ` · Step ${output.step + 1}${output.quarter == null ? '' : '.' + (output.quarter + 1)}`;

  return (
    <section className="module wave-preview" aria-labelledby="wave-preview-heading">
      <div className="wave-preview-header">
        <h2 id="wave-preview-heading">Wave preview</h2>
        <div className="wave-preview-modes" role="group" aria-label="Wave preview source">
          <button type="button" aria-pressed={mode === 'note'} onClick={() => onModeChange('note')}>Note</button>
          <button type="button" aria-pressed={mode === 'pattern'} onClick={() => onModeChange('pattern')}>Pattern</button>
        </div>
      </div>
      <div className="wave-preview-plot" aria-busy={!output}>
        {hasWave ? (
          <>
            <Waveform wave={output} />
            <div ref={cursor} className="wave-preview-cursor" aria-hidden="true" hidden>
              <span ref={cursorTime} />
            </div>
          </>
        ) : (
          <p role="status">{output?.error ?? (output ? 'No gated notes on this track' : 'Rendering preview…')}</p>
        )}
      </div>
      <div className="wave-preview-caption">
        <span>{source + pitch + step}</span>
        {hasWave && <span>{Number(output.duration.toFixed(3))} s</span>}
      </div>
    </section>
  );
}
