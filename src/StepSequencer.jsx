import { memo, useEffect, useRef } from 'react';
import ChromaticNotePicker from './ChromaticNotePicker.jsx';
import { stepCount } from './project.mjs';

const STEP_INDICES = Array.from({ length: stepCount }, (_, index) => index);
const STEP_ROWS = [
  { key: 'gate', label: 'Gate' },
  { key: 'note', label: 'Note' },
  { key: 'glide', label: 'Slide' },
];
const StepCell = memo(function StepCell({ kind, label, index, value, isActive, onStepChange }) {
  const accessibleLabel = label + ' for step ' + (index + 1);
  if (kind === 'note') {
    return (
      <td>
        <ChromaticNotePicker
          label={accessibleLabel}
          value={value}
          onValueChange={(next) => onStepChange(index, kind, next)}
        />
      </td>
    );
  }

  return (
    <td>
      <button
        type="button"
        className={kind === 'gate' ? 'gate' : 'slide'}
        aria-label={accessibleLabel}
        aria-pressed={value}
        data-current={isActive || undefined}
        onClick={() => onStepChange(index, kind, !value)}
      />
    </td>
  );
});

function StepGrid({ steps, activeStep, onStepChange }) {
  return (
    <div className="step-scroll" tabIndex={0} aria-label="16-step editor">
      <table className="step-table">
        <thead id="step-head">
          <tr>
            <th />
            {STEP_INDICES.map((index) => (
              <th key={index} scope="col" data-current={index === activeStep || undefined}>
                {String(index + 1).padStart(2, '0')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody id="steps">
          {STEP_ROWS.map(({ key, label }) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              {steps.map((step, index) => (
                <StepCell
                  key={index}
                  kind={key}
                  label={label}
                  index={index}
                  value={step[key]}
                  isActive={key === 'gate' && index === activeStep}
                  onStepChange={onStepChange}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function StepSequencer({
  title, steps, activeStep,
  voices, trackIndex, canAddTrack, onTrackChange, onAddTrack, onToggleMute,
  onStepChange, onShift, onRandomize,
}) {
  const selectedTrack = useRef(null);
  const focusAddedTrack = useRef(false);
  const muted = Boolean(voices[trackIndex]?.muted);

  useEffect(() => {
    if (focusAddedTrack.current) {
      selectedTrack.current?.focus({ preventScroll: true });
      focusAddedTrack.current = false;
    }
  }, [trackIndex, voices.length]);

  return (
    <section className="sequencer surface" aria-labelledby="sequencer-heading">
      <div className="sequencer-header">
        <div className="sequencer-title">
          <h2 id="sequencer-heading">Step sequences</h2>
          {title && <p id="project-name" className="project-name">{title}</p>}
        </div>
        <div className="sequencer-controls">
          <div className="track-picker">
            <span className="track-picker-label" aria-hidden="true">Track</span>
            <div id="tracks" className="tracks" role="group" aria-label="Synth tracks">
              {voices.map((voice, index) => (
                <button
                  key={index}
                  id={'track-' + index}
                  type="button"
                  ref={index === trackIndex ? selectedTrack : null}
                  aria-label={'Track ' + (index + 1)}
                  aria-pressed={index === trackIndex}
                  data-muted={Boolean(voice.muted)}
                  onClick={() => onTrackChange(index)}
                >
                  {index + 1}
                </button>
              ))}
            </div>
            <button id="add-track" type="button" disabled={!canAddTrack} onClick={() => {
              focusAddedTrack.current = true;
              onAddTrack();
            }}>Add track</button>
            <button id="mute" type="button" aria-pressed={muted} onClick={onToggleMute}>
              {muted ? 'Unmute' : 'Mute'}
            </button>
          </div>
          <div className="step-tools" role="group" aria-label="Step editing">
            <button id="shift-left" type="button" title="Move the pattern one step earlier" onClick={() => onShift(-1)}>
              Shift left
            </button>
            <button id="shift-right" type="button" title="Move the pattern one step later" onClick={() => onShift(1)}>
              Shift right
            </button>
            <button id="randomize" type="button" title="Randomize notes, gates, and slides on this track" onClick={onRandomize}>
              Randomize
            </button>
          </div>
        </div>
      </div>
      <StepGrid steps={steps} activeStep={activeStep} onStepChange={onStepChange} />
    </section>
  );
}
