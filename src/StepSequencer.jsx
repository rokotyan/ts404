import { memo, useEffect, useRef, useState } from 'react';
import * as ContextMenu from '@radix-ui/react-context-menu';
import ChromaticNotePicker from './ChromaticNotePicker.jsx';
import RenameDialog from './RenameDialog.jsx';
import StepIcon from './StepIcon.jsx';
import { quartersPerStep, stepCount } from './project.mjs';
import './track-names.css';

const STEP_ROWS = [
  { key: 'gate', label: 'Gate' },
  { key: 'note', label: 'Note' },
  { key: 'glide', label: 'Slide' },
];
const isSplitStep = (step) => step.substeps?.length === quartersPerStep;
const startsBeat = (index) => index > 0 && index % 4 === 0;
const stepHeaderId = (index) => 'step-heading-' + (index + 1);
const quarterHeaderId = (index, quarter) => stepHeaderId(index) + '-part-' + (quarter + 1);
const splitButtonId = (index) => 'step-split-' + (index + 1);

function openContextMenu(trigger, x, y) {
  trigger.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: x, clientY: y,
  }));
}

function openContextMenuFromKeyboard(event) {
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
  event.preventDefault();
  const { left, bottom } = event.currentTarget.getBoundingClientRect();
  openContextMenu(event.currentTarget, left, bottom);
}

const StepSplitToggle = memo(function StepSplitToggle({ index, split, onToggleSplit }) {
  const triggerRef = useRef(null);
  const changedFromMenu = useRef(false);
  const action = (split ? 'Merge' : 'Split') + ' step ' + (index + 1);

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <button
          id={splitButtonId(index)}
          ref={triggerRef}
          type="button"
          className="step-split-toggle"
          aria-label={action}
          aria-keyshortcuts="Shift+F10"
          title={action}
          onClick={() => onToggleSplit(index)}
          onKeyDown={openContextMenuFromKeyboard}
        >
          {String(index + 1).padStart(2, '0')}
          <span className="step-split-mark" aria-hidden="true">{split ? '−' : '+'}</span>
        </button>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className="sequence-context-menu"
          aria-label={'Step ' + (index + 1) + ' actions'}
          onCloseAutoFocus={(event) => {
            if (!changedFromMenu.current) return;
            changedFromMenu.current = false;
            event.preventDefault();
            triggerRef.current?.focus({ preventScroll: true });
          }}
        >
          <ContextMenu.Item className="sequence-context-item" onSelect={() => {
            changedFromMenu.current = true;
            onToggleSplit(index);
          }}>
            {action}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
});

const StepCell = memo(function StepCell({ kind, label, index, quarter, value, isActive, onStepChange }) {
  const accessibleLabel = label + ' for step ' + (index + 1)
    + (quarter === null ? '' : ', part ' + (quarter + 1) + ' of ' + quartersPerStep);
  const headers = 'step-row-' + kind + ' ' + stepHeaderId(index)
    + (quarter === null ? '' : ' ' + quarterHeaderId(index, quarter));
  const cellProps = {
    headers,
    'data-step-index': index,
    'data-beat-start': startsBeat(index) && (quarter === null || quarter === 0) || undefined,
    'data-split-part': quarter === null ? undefined : quarter + 1,
  };

  if (kind === 'note') {
    return (
      <td {...cellProps} style={{ '--pitch-level': value / 127 * 100 + '%' }}>
        <ChromaticNotePicker
          label={accessibleLabel}
          value={value}
          onValueChange={(next) => onStepChange(index, kind, next, quarter)}
        />
      </td>
    );
  }

  return (
    <td {...cellProps}>
      <button
        type="button"
        className={kind === 'gate' ? 'gate' : 'slide'}
        aria-label={accessibleLabel}
        aria-pressed={value}
        data-current={isActive || undefined}
        onClick={() => onStepChange(index, kind, !value, quarter)}
      />
    </td>
  );
});

function StepGrid({ steps, activeStep, activeQuarter, onStepChange, onToggleSplit }) {
  const columns = steps.flatMap((step, index) => isSplitStep(step)
    ? step.substeps.map((substep, quarter) => ({ index, quarter, step: substep }))
    : [{ index, quarter: null, step }]);
  const headingRows = columns.length > steps.length ? 2 : 1;

  function handleContextMenu(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('.step-split-toggle, .chromatic-note-picker')) return;
    const cell = target.closest('[data-step-index]');
    if (!cell) return;
    const trigger = event.currentTarget.querySelector('#' + splitButtonId(Number(cell.dataset.stepIndex)));
    if (!trigger) return;
    event.preventDefault();
    openContextMenu(trigger, event.clientX, event.clientY);
  }

  return (
    <div className="step-scroll" tabIndex={0} aria-label={stepCount + '-step editor'}>
      <table className="step-table" style={{ '--step-count': stepCount, '--quarter-count': quartersPerStep }}
        onContextMenu={handleContextMenu}>
        <colgroup className="step-label-column" span={1} />
        {steps.map((step, index) => isSplitStep(step)
          ? <colgroup className="step-quarter-columns" key={index} span={quartersPerStep} />
          : <colgroup className="step-full-column" key={index} span={1} />)}
        <thead id="step-head">
          <tr>
            <th className="step-row-corner" rowSpan={headingRows} />
            {steps.map((step, index) => {
              const split = isSplitStep(step);
              return (
                <th
                  key={index}
                  id={stepHeaderId(index)}
                  className="step-column-heading"
                  scope={split ? 'colgroup' : 'col'}
                  colSpan={split ? quartersPerStep : 1}
                  rowSpan={split ? 1 : headingRows}
                  aria-label={'Step ' + (index + 1)}
                  data-step-index={index}
                  data-beat-start={startsBeat(index) || undefined}
                  data-split={split || undefined}
                  data-current={index === activeStep || undefined}
                >
                  <StepSplitToggle index={index} split={split} onToggleSplit={onToggleSplit} />
                </th>
              );
            })}
          </tr>
          {headingRows === 2 && (
            <tr>
              {columns.filter(({ quarter }) => quarter !== null).map(({ index, quarter }) => (
                <th
                  key={quarterHeaderId(index, quarter)}
                  id={quarterHeaderId(index, quarter)}
                  className="step-quarter-heading"
                  scope="col"
                  headers={stepHeaderId(index)}
                  aria-label={'Part ' + (quarter + 1) + ' of ' + quartersPerStep}
                  data-step-index={index}
                  data-beat-start={quarter === 0 && startsBeat(index) || undefined}
                  data-split-part={quarter + 1}
                  data-current={index === activeStep && quarter === activeQuarter || undefined}
                >
                  {quarter + 1}
                </th>
              ))}
            </tr>
          )}
        </thead>
        <tbody id="steps">
          {STEP_ROWS.map(({ key, label }) => (
            <tr key={key}>
              <th id={'step-row-' + key} scope="row">{label}</th>
              {columns.map(({ index, quarter, step }) => (
                <StepCell
                  key={index + ':' + quarter}
                  kind={key}
                  label={label}
                  index={index}
                  quarter={quarter}
                  value={step[key]}
                  isActive={key === 'gate' && index === activeStep && (quarter === null || quarter === activeQuarter)}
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
  title, steps, activeStep, activeQuarter,
  voices, trackIndex, canAddTrack, onTrackChange, onAddTrack, onToggleMute,
  onRenameTrack, onDuplicateTrack, onRemoveTrack,
  onStepChange, onToggleSplit, onShift, onRandomize,
  canTransposeDown, canTransposeUp, onTranspose,
  keyboardMode, onToggleKeyboard,
}) {
  const selectedTrack = useRef(null);
  const focusSelectedTrack = useRef(false);
  const tracks = useRef(null);
  const menuAction = useRef(null);
  const [renaming, setRenaming] = useState(null);
  const muted = Boolean(voices[trackIndex]?.muted);
  const muteLabel = muted ? 'Unmute' : 'Mute';

  useEffect(() => {
    if (focusSelectedTrack.current) {
      selectedTrack.current?.focus({ preventScroll: true });
      focusSelectedTrack.current = false;
    }
  }, [trackIndex, voices.length]);

  function focusTrack(index) {
    tracks.current?.querySelector('#track-' + index)?.focus({ preventScroll: true });
  }

  function afterTrackMenu(event, index) {
    const pending = menuAction.current;
    if (pending?.index !== index) return;
    menuAction.current = null;
    event.preventDefault();
    if (pending.action === 'rename') {
      setRenaming(index);
      return;
    }
    focusSelectedTrack.current = true;
    if (pending.action === 'duplicate') {
      onDuplicateTrack(index);
    } else if (!onRemoveTrack(index)) {
      focusSelectedTrack.current = false;
      focusTrack(index);
    }
  }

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
            <div id="tracks" ref={tracks} className="tracks" role="group" aria-label="Synth tracks">
              {voices.map((voice, index) => {
                const number = index + 1;
                const label = 'Track ' + number + (voice.name ? ' · ' + voice.name : '');
                return (
                  <ContextMenu.Root key={index}>
                    <ContextMenu.Trigger asChild>
                      <button
                        id={'track-' + index}
                        type="button"
                        ref={index === trackIndex ? selectedTrack : null}
                        className={voice.name ? 'named-track' : undefined}
                        title={voice.name ? label : undefined}
                        aria-label={label}
                        aria-pressed={index === trackIndex}
                        aria-keyshortcuts="Shift+F10"
                        data-muted={Boolean(voice.muted)}
                        onClick={() => onTrackChange(index)}
                        onKeyDown={openContextMenuFromKeyboard}
                      >
                        {voice.name ? number + ' · ' + voice.name : number}
                      </button>
                    </ContextMenu.Trigger>
                    <ContextMenu.Portal>
                      <ContextMenu.Content className="sequence-context-menu" aria-label={label + ' actions'}
                        onCloseAutoFocus={(event) => afterTrackMenu(event, index)}>
                        <ContextMenu.Item className="sequence-context-item" onSelect={() => {
                          menuAction.current = { index, action: 'rename' };
                        }}>Rename track</ContextMenu.Item>
                        <ContextMenu.Item className="sequence-context-item" disabled={!canAddTrack} onSelect={() => {
                          menuAction.current = { index, action: 'duplicate' };
                        }}>Duplicate track</ContextMenu.Item>
                        <ContextMenu.Separator className="sequence-context-separator" />
                        <ContextMenu.Item className="sequence-context-item" disabled={voices.length <= 1} onSelect={() => {
                          menuAction.current = { index, action: 'remove' };
                        }}>Remove track</ContextMenu.Item>
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                  </ContextMenu.Root>
                );
              })}
            </div>
            <button id="add-track" type="button" className="step-icon-button" aria-label="Add track"
              title="Add track" disabled={!canAddTrack} onClick={() => {
                focusSelectedTrack.current = true;
                onAddTrack();
              }}>
              <StepIcon name="add-track" />
            </button>
            <button id="mute" type="button" className="step-icon-button" aria-label={muteLabel}
              title={muteLabel + ' track'} aria-pressed={muted} onClick={onToggleMute}>
              <StepIcon name={muted ? 'muted' : 'volume'} />
            </button>
          </div>
          <div className="step-tools" role="group" aria-label="Step editing">
            <button id="shift-left" type="button" className="step-icon-button" aria-label="Shift left"
              title="Move the pattern one step earlier" onClick={() => onShift(-1)}>
              <StepIcon name="shift-left" />
            </button>
            <button id="shift-right" type="button" className="step-icon-button" aria-label="Shift right"
              title="Move the pattern one step later" onClick={() => onShift(1)}>
              <StepIcon name="shift-right" />
            </button>
            <div className="pitch-tools" role="group" aria-label="Transpose track notes">
              <span aria-hidden="true">Pitch</span>
              <button type="button" className="step-icon-button" aria-label="Transpose down one semitone"
                title={canTransposeDown ? 'Lower the track by one semitone' : 'Track contains the lowest MIDI note'}
                disabled={!canTransposeDown} onClick={() => onTranspose(-1)}>
                <StepIcon name="pitch-down" />
              </button>
              <button type="button" className="step-icon-button" aria-label="Transpose up one semitone"
                title={canTransposeUp ? 'Raise the track by one semitone' : 'Track contains the highest MIDI note'}
                disabled={!canTransposeUp} onClick={() => onTranspose(1)}>
                <StepIcon name="pitch-up" />
              </button>
            </div>
            <button id="randomize" type="button" className="step-icon-button" aria-label="Randomize"
              title="Randomize notes, gates, and slides on this track" onClick={onRandomize}>
              <StepIcon name="randomize" />
            </button>
            <button type="button" className="step-icon-button" aria-label="Keyboard" title="Keyboard"
              aria-pressed={keyboardMode} onClick={onToggleKeyboard}>
              <StepIcon name="keyboard" />
            </button>
          </div>
        </div>
      </div>
      <StepGrid steps={steps} activeStep={activeStep} activeQuarter={activeQuarter}
        onStepChange={onStepChange} onToggleSplit={onToggleSplit} />
      {renaming !== null && voices[renaming] && (
        <RenameDialog
          title="Rename track"
          label="Track name"
          name={voices[renaming].name}
          placeholder={'Track ' + (renaming + 1)}
          onRename={(name) => onRenameTrack(renaming, name)}
          onClose={() => {
            setRenaming(null);
            focusTrack(renaming);
          }}
        />
      )}
    </section>
  );
}
