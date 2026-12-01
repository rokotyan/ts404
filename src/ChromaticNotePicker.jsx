import { useId, useLayoutEffect, useRef, useState } from 'react';

const pitchNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const notesPerOctave = pitchNames.length;
const maxNote = 127;
const isMidiNote = (note) => note >= 0 && note <= maxNote;
const octaveOf = (note) => Math.floor(note / notesPerOctave) - 1;
export const noteName = (note) => pitchNames[note % notesPerOctave] + octaveOf(note);
const edge = 8;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const pitchPositions = pitchNames.map((_, index) => {
  const angle = index * 2 * Math.PI / notesPerOctave;
  return {
    left: 50 + 41 * Math.sin(angle) + '%',
    top: 50 - 41 * Math.cos(angle) + '%',
  };
});

function positionPopup(trigger, popup) {
  const anchor = trigger.getBoundingClientRect();
  const viewport = window.visualViewport;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const viewportRight = viewportLeft + (viewport?.width ?? document.documentElement.clientWidth);
  const viewportBottom = viewportTop + (viewport?.height ?? document.documentElement.clientHeight);
  const { offsetWidth: width, offsetHeight: height } = popup;
  const below = viewportBottom - anchor.bottom;
  const above = anchor.top - viewportTop;
  const nearTop = below >= height + 2 * edge || below >= above
    ? anchor.bottom + edge
    : anchor.top - height - edge;
  const left = clamp((anchor.left + anchor.right - width) / 2, viewportLeft + edge, viewportRight - width - edge);
  const top = clamp(nearTop, viewportTop + edge, viewportBottom - height - edge);
  popup.style.setProperty('--pitch-picker-left', left + 'px');
  popup.style.setProperty('--pitch-picker-top', top + 'px');
  popup.dataset.positioned = '';
}

export default function ChromaticNotePicker({ label, value, onValueChange }) {
  const popupId = useId();
  const triggerRef = useRef(null);
  const popupRef = useRef(null);
  const pitchButtons = useRef([]);
  const [open, setOpen] = useState(false);
  const selectedPitch = value % notesPerOctave;
  const octave = octaveOf(value);
  const [activePitch, setActivePitch] = useState(selectedPitch);
  const firstInOctave = (octave + 1) * notesPerOctave;
  const lastPitch = Math.min(notesPerOctave - 1, maxNote - firstInOctave);

  useLayoutEffect(() => {
    const popup = popupRef.current;
    const trigger = triggerRef.current;
    if (!open || !popup.matches(':popover-open')) return undefined;

    const position = () => positionPopup(trigger, popup);
    position();
    popup.querySelector('button[aria-pressed="true"]')?.focus({ preventScroll: true });
    const viewport = window.visualViewport;
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
      delete popup.dataset.positioned;
    };
  }, [open]);

  function prepareSelection() {
    if (popupRef.current.matches(':popover-open')) return;
    setActivePitch(selectedPitch);
  }

  function changeOctave(direction) {
    const offset = direction * notesPerOctave;
    const nextNote = value + offset;
    if (!isMidiNote(nextNote)) return;

    // Keep focus in the popover if this change disables the octave button.
    if (!isMidiNote(nextNote + offset)) {
      pitchButtons.current[selectedPitch]?.focus({ preventScroll: true });
    }
    setActivePitch(selectedPitch);
    onValueChange(nextNote);
  }

  function movePitchFocus(event, pitch) {
    const count = lastPitch + 1;
    const destinations = {
      ArrowRight: (pitch + 1) % count,
      ArrowDown: (pitch + 1) % count,
      ArrowLeft: (pitch + count - 1) % count,
      ArrowUp: (pitch + count - 1) % count,
      Home: 0,
      End: lastPitch,
    };
    if (!Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    pitchButtons.current[destinations[event.key]]?.focus({ preventScroll: true });
  }

  function selectPitch(note) {
    popupRef.current.hidePopover();
    triggerRef.current.focus({ preventScroll: true });
    onValueChange(note);
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="step-note-select"
        aria-label={label}
        aria-description={'Current note ' + noteName(value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popupId}
        popoverTarget={popupId}
        onClick={prepareSelection}
      >
        {noteName(value)}
      </button>
      <div
        ref={popupRef}
        id={popupId}
        className="chromatic-note-picker"
        role="dialog"
        aria-labelledby={popupId + '-label'}
        popover="auto"
        onToggle={(event) => setOpen(event.newState === 'open')}
        onMouseDown={(event) => {
          const button = event.target;
          if (event.button !== 0 || !(button instanceof HTMLButtonElement) || button.disabled) return;
          // Safari can give mouse focus to the scroll container instead of the button.
          event.preventDefault();
          button.focus({ preventScroll: true });
        }}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && !event.currentTarget.contains(next) && next !== triggerRef.current) {
            event.currentTarget.hidePopover();
          }
        }}
      >
        <h3 id={popupId + '-label'} className="chromatic-note-title">{label}</h3>
        <div className="chromatic-note-wheel">
          <div role="group" aria-label="Chromatic pitches">
            {pitchNames.map((name, pitch) => {
              const note = firstInOctave + pitch;
              const isSharp = name.endsWith('♯');
              return (
                <button
                  key={name}
                  ref={(button) => { pitchButtons.current[pitch] = button; }}
                  type="button"
                  className="chromatic-note-option"
                  data-sharp={isSharp || undefined}
                  style={pitchPositions[pitch]}
                  tabIndex={pitch === Math.min(activePitch, lastPitch) ? 0 : -1}
                  disabled={!isMidiNote(note)}
                  aria-label={name.replace('♯', ' sharp') + ' ' + octave}
                  aria-pressed={note === value}
                  onFocus={() => setActivePitch(pitch)}
                  onKeyDown={(event) => movePitchFocus(event, pitch)}
                  onClick={() => selectPitch(note)}
                >
                  {name}
                </button>
              );
            })}
          </div>
          <div className="chromatic-note-octave" role="group" aria-label="Octave">
            <span>Octave</span>
            <button type="button" aria-label="Lower octave" disabled={!isMidiNote(value - notesPerOctave)} onClick={() => changeOctave(-1)}>−</button>
            <output aria-live="polite">{octave}</output>
            <button type="button" aria-label="Raise octave" disabled={!isMidiNote(value + notesPerOctave)} onClick={() => changeOctave(1)}>+</button>
          </div>
        </div>
      </div>
    </>
  );
}
