import { useState } from 'react';
import { Piano } from './components/audio-ui/piano/react';
import { useComputerKeyboard } from './hooks/use-computer-keyboard';
import { COMPUTER_KEYBOARD_BASE, NOTE_KEYS } from './lib/computer-keyboard';
import './keyboard.css';

const keyLabels = Object.keys(NOTE_KEYS).map((code) => (
  code === 'Semicolon' ? ';' : code === 'Quote' ? "'" : code.slice(3)
));

export default function KeyboardPanel({ enabled, recording, starting, onRecord, onNoteOn, onNoteOff }) {
  const [held, setHeld] = useState([]);
  const { octave, velocity } = useComputerKeyboard({
    enabled,
    onNoteOn(note, velocity) {
      setHeld((notes) => [...notes, note]);
      onNoteOn(note, velocity);
    },
    onNoteOff(note) {
      setHeld((notes) => notes.filter((pitch) => pitch !== note));
      onNoteOff(note);
    },
  });
  if (!enabled) return null;

  const first = COMPUTER_KEYBOARD_BASE + octave * 12;
  return (
    <section className="module keyboard-panel" aria-labelledby="performance-keyboard-heading">
      <div className="keyboard-panel-header">
        <h2 id="performance-keyboard-heading">Keyboard</h2>
        <span className="keyboard-hint"><kbd>Z</kbd> <kbd>X</kbd> Octave · <kbd>C</kbd> <kbd>V</kbd> Velocity {Math.round(velocity * 100)}%</span>
        <button type="button" className="keyboard-record" aria-label="Record keyboard notes" aria-pressed={recording}
          disabled={starting} onClick={onRecord}>
          <span aria-hidden="true" />{recording ? 'Recording' : 'Record'}
        </button>
      </div>
      <Piano.Root className="performance-piano" aria-label="Play selected track"
        minPitch={first} maxPitch={first + keyLabels.length - 1} activeNotes={held}
        onNoteOn={(note) => onNoteOn(note, velocity)} onNoteOff={onNoteOff}>
        {({ pitches }) => pitches.map((pitch) => (
          <Piano.Key className="performance-key" key={pitch} pitch={pitch}>
            <span aria-hidden="true">{keyLabels[pitch - first]}</span>
            <Piano.Label className="performance-key-pitch" />
          </Piano.Key>
        ))}
      </Piano.Root>
    </section>
  );
}
