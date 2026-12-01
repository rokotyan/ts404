import { useRef, useState } from 'react';
import { createTrackEffect, maxTrackEffects, trackEffectTypes } from '../track-effects.mjs';
import Select from './components/Select.jsx';
import './track-effects.css';

const addOptions = Object.entries(trackEffectTypes).map(([value, { label }]) => ({ value, label }));
const noEffects = [];

function formatParameter(value, unit) {
  if (unit === '%') return Math.round(value * 100) + '%';
  const number = Number(value.toFixed(2));
  if (unit === ':1' || unit === '°') return number + unit;
  return unit ? number + ' ' + unit : String(number);
}

export default function TrackEffects({ effects = noEffects, onEffectsChange, Parameter }) {
  const [selectedId, setSelectedId] = useState(null);
  const addControl = useRef(null);
  const selected = effects.find((effect) => effect.id === selectedId) ?? effects[0];
  const index = effects.indexOf(selected);
  const definition = selected && trackEffectTypes[selected.type];

  function add(type) {
    if (!Object.hasOwn(trackEffectTypes, type) || effects.length >= maxTrackEffects) return;
    const effect = createTrackEffect(type);
    setSelectedId(effect.id);
    onEffectsChange([...effects, effect]);
  }

  function edit(change) {
    onEffectsChange(effects.map((effect) => effect.id === selected.id ? { ...effect, ...change } : effect));
  }

  function move(offset) {
    const destination = index + offset;
    if (destination < 0 || destination >= effects.length) return;
    const next = [...effects];
    [next[index], next[destination]] = [next[destination], next[index]];
    onEffectsChange(next);
  }

  function remove() {
    const next = effects.filter((effect) => effect.id !== selected.id);
    if (next.length === 0) addControl.current?.focus({ preventScroll: true });
    setSelectedId(next[Math.min(index, next.length - 1)]?.id ?? null);
    onEffectsChange(next);
  }

  return (
    <section className="track-effect-rack" aria-label="Track effects">
      <div className="track-effect-rack-header">
        <h2>Track effects</h2>
        <Select
          ref={addControl}
          className="track-effect-add"
          aria-label="Add effect"
          value=""
          placeholder="+ Add effect"
          options={addOptions}
          disabled={effects.length >= maxTrackEffects}
          onValueChange={add}
        />
      </div>
      {effects.length > 0 && (
        <ol className="track-effect-order" aria-label="Effect order">
          {effects.map((effect, at) => {
            const { label } = trackEffectTypes[effect.type];
            return (
              <li key={effect.id}>
                <button
                  type="button"
                  aria-label={label + ', position ' + (at + 1) + (effect.enabled ? '' : ', bypassed')}
                  aria-pressed={effect === selected}
                  data-bypassed={!effect.enabled || undefined}
                  onClick={() => setSelectedId(effect.id)}
                >{label}</button>
              </li>
            );
          })}
        </ol>
      )}
      {definition && (
        <div className="track-effect-editor" role="group" aria-label={definition.label + ' settings'}>
          <div className="track-effect-actions">
            <button type="button" aria-pressed={!selected.enabled} onClick={() => edit({ enabled: !selected.enabled })}>Bypass</button>
            <button type="button" disabled={index === 0} onClick={() => move(-1)}>Move earlier</button>
            <button type="button" disabled={index === effects.length - 1} onClick={() => move(1)}>Move later</button>
            <button type="button" onClick={remove}>Remove</button>
          </div>
          <div className="track-effect-knobs">
            {definition.parameters.map(({ key, label, min, max, step, unit }) => (
              <Parameter
                key={selected.id + '-' + key}
                label={label}
                labelPrefix={definition.label}
                min={min}
                max={max}
                step={step}
                scale={unit === 'Hz' ? 'log' : undefined}
                value={selected.params[key]}
                display={(value) => formatParameter(value, unit)}
                onChange={(value) => edit({ params: { ...selected.params, [key]: value } })}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
