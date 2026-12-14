import { useState } from 'react';
import { ENVELOPE_CURVE_RATE, envelopeCurveProgress, readEnvelopeCurve } from '../envelope-curve.mjs';
import Select from './components/Select.jsx';
import { Envelope } from './components/audio-ui/envelope/react';
import { Knob } from './components/audio-ui/knob/react';
import TrackEffects from './TrackEffects.jsx';
import Waveform from './Waveform.jsx';

const percent = (value) => Math.round(value * 100) + '%';
const unit = (name) => (value) => Number(value.toFixed(2)) + ' ' + name;
const maxEnvelopeTime = 4;
const envelopeTimeStep = 0.001;
const seconds = (value) => value > 0 && value < envelopeTimeStep ? '<1 ms' : Number(value.toFixed(3)) + ' s';
const defaultNoteDuration = 1;
const noteDurations = [0.25, 0.5, defaultNoteDuration, 2, 4, 8, 16, 24].map((value) => ({ value, label: seconds(value) }));
const envelopeHandleSize = 24;
const panText = (value) => value === 0 ? 'Center' : percent(Math.abs(value)) + (value < 0 ? ' L' : ' R');
const blendText = (value) => percent((1 - value) / 2) + ' A';
const range = (path, label, min, max, step, display = percent) => ({ path, label, min, max, step, display });
const choices = (path, label, options) => ({ path, label, options });
const checkbox = (path, label) => ({ path, label, checkbox: true });
const waves = [
  ['saw', 'Pure saw'], ['303', '303 saw'], ['square', 'Square'], ['sine', 'Sine'],
  ['custom', 'User wave'],
];
const waveformPaths = {
  saw: 'M2 11V3l16 8V3',
  '303': 'M2 11C4.4 5.1 8.4 3.2 15.4 3v8H18',
  square: 'M2 11V3h8v8h8V3',
  sine: 'M2 7c2.67-5.33 5.33-5.33 8 0s5.33 5.33 8 0',
  custom: 'm2 8 3-4 4 7 4-9 5 8',
};
const oscillator = (index) => [
  range('oscillators.' + index + '.tune', 'Coarse', -48, 48, 1, unit('st')),
  range('oscillators.' + index + '.fineHz', 'Fine', -1.35, 1.35, 0.01, unit('Hz')),
  range('oscillators.' + index + '.pulseWidth', 'Pulse width', 0, 1, 0.01),
  range('oscillators.' + index + '.level', 'Level', 0, 1, 0.01),
  choices('oscillators.' + index + '.wave', 'Waveform', waves),
];
const modules = [
  ['osc-one', 'OSC 1', oscillator(0)],
  ['osc-two', 'OSC 2', [range('fmAmount', 'FM amount', 0, 1, 0.01), ...oscillator(1)]],
  ['mix', 'Mix', [
    range('balance', 'Mix', -1, 1, 0.01, blendText),
    range('ringAmount', 'Ring mod', 0, 1, 0.01),
    range('oscillators.0.phase', 'Phase', 0, 0.999, 0.001),
    checkbox('sync', 'Hard sync'),
  ]],
  ['filter', 'Filter', [
    range('filter.cutoff', 'Cutoff', 0, 1, 0.001),
    range('filter.envAmount', 'Envelope', -1, 1, 0.01),
    range('filter.resonance', 'Resonance', 0, 1, 0.01),
    choices('filter.mode', 'Mode', [['lp12', 'Low 12'], ['lp24', 'Low 24'], ['hp12', 'High 12'], ['bp', 'Band-pass'], ['bypass', 'Bypass']]),
  ]],
  ['envelope', 'Envelope', [
    range('ampEnv.attack', 'Attack', 0, maxEnvelopeTime, envelopeTimeStep, seconds),
    range('ampEnv.decay', 'Decay', 0, maxEnvelopeTime, envelopeTimeStep, seconds),
    range('ampEnv.sustain', 'Sustain', 0, 1, 0.01),
    range('ampEnv.release', 'Release', 0, maxEnvelopeTime, envelopeTimeStep, seconds),
    range('gateLength', 'Step gate', 0, 1, 0.01),
    range('volume', 'Track level', 0, 1, 0.01),
  ]],
  ['lfo', 'LFO', [
    range('lfo.rate', 'Speed', 0, 50, 0.01, unit('Hz')),
    range('lfo.amount', 'Amount', -1, 1, 0.01),
    choices('lfo.target', 'Target', [['pitch', 'Pitch'], ['resonance', 'Resonance'], ['filter', 'Cutoff']]),
    choices('lfo.wave', 'Shape', [['sine', 'Sine'], ['square', 'Square']]),
  ]],
  ['fx', 'FX', [
    range('delay.mix', 'Delay send', 0, 1, 0.01),
    range('delay.time', 'Delay time', 0.0625, 8, 0.0625, unit('beats')),
    range('delay.feedback', 'Feedback', 0, 0.92, 0.01),
    range('delay.pan', 'Delay pan', -1, 1, 0.01, panText),
    checkbox('delay.pingPong', 'Stereo crossfeed'),
  ]],
];
const outputParameters = [
  range('pan', 'Pan', -1, 1, 0.01, panText),
  range('drive', 'Distortion', 0, 1, 0.01),
];
const restPitchOption = { ...checkbox('followPitchOnRests', 'Follow pitch on rests'), defaultChecked: true };

export function KnobParameter({ label, labelPrefix, value, min, max, step, scale, display, onChange }) {
  const numericValue = Number.parseFloat(value);
  const inputValue = Number.isFinite(numericValue) ? Math.max(min, Math.min(max, numericValue)) : (min + max) / 2;
  const anchor = min < 0 && max > 0 ? 0 : undefined;
  const largeStep = Math.max(step, Math.round((max - min) / (10 * step)) * step);
  const midpoint = scale === 'log' ? Math.sqrt(min * max) : (min + max) / 2;
  const marks = [min, anchor ?? midpoint, max];

  return (
    <Knob.Root
      className="knob"
      value={inputValue}
      min={min}
      max={max}
      step={step}
      largeStep={largeStep}
      dragMode="vertical"
      anchor={anchor}
      scale={scale}
      onValueChange={onChange}
    >
      <Knob.Control className="knob-control">
        <Knob.Track className="knob-track" />
        <Knob.Indicator className="knob-indicator" />
        <Knob.Thumb className="knob-thumb" getAriaValueText={(_, next) => display(next)} />
        {marks.map((mark) => (
          <Knob.Mark className="knob-mark" key={mark} value={mark}><span className="knob-tick" /></Knob.Mark>
        ))}
      </Knob.Control>
      <Knob.Label className="knob-label">
        {labelPrefix && <span className="visually-hidden">{labelPrefix} </span>}
        {label}
      </Knob.Label>
      <Knob.Value className="knob-value" aria-hidden="true">{({ value: next }) => display(next)}</Knob.Value>
    </Knob.Root>
  );
}

function SynthParameter({ parameter, voice, wavetable, wavetables, onParameterChange }) {
  const { path, label, options, checkbox, defaultChecked = false } = parameter;
  const segments = path.split('.');
  const value = segments.reduce((target, segment) => target?.[segment], voice);
  const change = (next) => onParameterChange(path, next);

  if (options) {
    const waveform = options === waves;
    const index = Number(segments[1]);
    const hasCustomWave = [voice.oscillators?.[index]?.table, wavetables?.[index], wavetable]
      .some((table) => table?.length > 1);
    return (
      <fieldset className="choice-list">
        <legend>{label}</legend>
        <div className={waveform ? 'choice-options waveform-options' : 'choice-options'}>
          {options.map(([optionValue, text]) => (
            <label className="choice-button" key={optionValue} title={waveform ? text : undefined}>
              <input
                type="radio"
                name={path}
                value={optionValue}
                aria-label={waveform ? text : undefined}
                checked={value === optionValue}
                disabled={optionValue === 'custom' && !hasCustomWave}
                onChange={(event) => change(event.currentTarget.value)}
              />
              <span>
                {waveform ? (
                  <svg
                    className="waveform-icon"
                    width="18"
                    height="13"
                    viewBox="0 0 20 14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path d={waveformPaths[optionValue]} />
                  </svg>
                ) : text}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  if (checkbox) {
    return (
      <label className="parameter parameter-switch">
        <span>{label}</span>
        <input type="checkbox" checked={Boolean(value ?? defaultChecked)} onChange={(event) => change(event.currentTarget.checked)} />
      </label>
    );
  }

  const group = segments[0] === 'oscillators' && path !== 'oscillators.0.phase'
    ? 'Oscillator ' + (Number(segments[1]) + 1)
    : undefined;
  return <KnobParameter {...parameter} labelPrefix={group} value={value} onChange={change} />;
}

const clamp = (value, max = 1) => Math.max(0, Math.min(max, value));
const duration = (value) => Number.isFinite(value) ? Math.max(0, value) : 0;
const roundEnvelopeTime = (value) => Math.round(value / envelopeTimeStep) * envelopeTimeStep;
const spokenTime = (value) => value > 0 && value < envelopeTimeStep
  ? 'Less than one millisecond'
  : Number(value.toFixed(3)) + ' seconds';
const isDecayOff = (voice) => voice.filter.legacy && voice.ampEnv.decayMultiplier === 1
  && readEnvelopeCurve(voice.ampEnv.decayCurve) === undefined;

function EnvelopeHandle({ index, label, time, maxTime, valueText, description, offset, point, elapsed }) {
  const timeAttributes = time === undefined ? undefined : {
    'aria-orientation': 'horizontal',
    'aria-valuemax': maxTime,
    'aria-valuenow': clamp(time, maxTime),
  };

  // The curve draws its fixed endpoints without handles, so let Tab reach
  // each available point instead of starting at the library's index zero.
  return (
    <Envelope.Point
      className="envelope-point"
      index={index}
      aria-label={label}
      aria-description={description}
      getAriaValueText={() => valueText ?? spokenTime(time)}
      render={(props) => (
        <div
          {...props}
          {...timeAttributes}
          style={{ ...props.style, marginLeft: offset }}
          data-coordinate={seconds(elapsed) + ' · ' + percent(point.y)}
          data-align={point.x < 0.16 ? 'start' : point.x > 0.84 ? 'end' : undefined}
          data-below={point.y > 0.8 || undefined}
          tabIndex={0}
        />
      )}
    />
  );
}

function originalCurve(envelope, stage, legacy) {
  if (stage.name !== 'decay' && stage.name !== 'release') return undefined;
  const multiplier = envelope[stage.name + 'Multiplier'];
  if (!legacy && !Number.isFinite(multiplier)) return undefined;
  // Approximate the native stage over the duration represented by the knobs.
  const rate = multiplier > 0 && multiplier < 1
    ? 44_100 * stage.time * Math.log(multiplier)
    : Math.log(stage.name === 'decay' ? Math.max(stage.y, 0.00003) : 0.01);
  return readEnvelopeCurve(rate / ENVELOPE_CURVE_RATE);
}

function EnvelopeCurveHandle({ index, stage, from, to, onReset }) {
  const label = stage.name[0].toUpperCase() + stage.name.slice(1) + ' curve';
  const x = (from.x + to.x) / 2;
  const y = from.y + (to.y - from.y) * envelopeCurveProgress(0.5, from.curve);
  const magnitude = Math.round((stage.override ?? 0) * 100);
  const readout = stage.override === undefined ? 'Original curve' : `Curve ${magnitude > 0 ? '+' : ''}${magnitude}%`;

  function reset(event) {
    event.preventDefault();
    event.stopPropagation();
    onReset();
  }

  return (
    <Envelope.Segment
      className="envelope-curve"
      index={index}
      aria-label={label}
      aria-orientation="vertical"
      aria-description="Drag vertically or use Up and Down to bend. Double-click or press Delete to restore the original curve."
      getAriaValueText={() => readout}
      render={(props) => (
        <div
          {...props}
          data-coordinate={readout}
          data-align={x < 0.16 ? 'start' : x > 0.84 ? 'end' : undefined}
          data-below={y > 0.8 || undefined}
          tabIndex={0}
          onDoubleClickCapture={reset}
          onKeyDownCapture={(event) => {
            if (event.key === 'Delete' || event.key === 'Backspace') reset(event);
          }}
        />
      )}
    />
  );
}

function EnvelopePlot({ envelope, legacy, gateRelease, notePreview, onParameterChange }) {
  const [maxNoteDuration, setMaxNoteDuration] = useState(defaultNoteDuration);
  const attack = duration(envelope.attack);
  const decay = duration(envelope.decay);
  const sustain = clamp(Number(envelope.sustain) || 0);
  const release = duration(envelope.release);
  const hold = duration(envelope.hold ?? 0.25);
  const decayOff = gateRelease !== undefined;
  const attackEnd = decayOff ? Math.min(attack, gateRelease) : attack;
  const attackShare = attackEnd < attack ? attackEnd / attack : 1;
  const attackLevel = envelopeCurveProgress(attackShare, readEnvelopeCurve(envelope.attackCurve));
  const decayEnd = attack + decay;
  const releaseStart = gateRelease ?? decayEnd + hold;
  const stages = [
    {
      name: 'attack', label: 'Envelope attack', time: attack, end: attackEnd, y: attackLevel,
      maxTime: Math.min(maxEnvelopeTime, gateRelease ?? Infinity), editable: attackShare === 1,
    },
    ...(decayOff ? [] : [
      { name: 'decay', label: 'Envelope decay and sustain', time: decay, end: decayEnd, y: sustain, maxTime: maxEnvelopeTime },
      {
        name: 'hold', label: 'Envelope release start', time: hold, end: releaseStart, y: sustain, maxTime: 10,
        description: 'Left and right change the sustain hold time.',
      },
    ]),
    ...(decayOff && Number.isFinite(gateRelease) && gateRelease > attackEnd
      ? [{ name: 'gate', end: gateRelease, y: attackLevel, editable: false }]
      : []),
    ...(Number.isFinite(releaseStart)
      ? [{ name: 'release', label: 'Envelope release', time: release, end: releaseStart + release, y: 0, maxTime: maxEnvelopeTime }]
      : []),
  ].map((stage) => {
    const key = stage.name + 'Curve';
    const override = readEnvelopeCurve(envelope[key]);
    const curve = override ?? originalCurve(envelope, stage, legacy);
    return { ...stage, key, override, curve: stage.name === 'attack' && curve !== undefined ? curve * attackShare : curve };
  });
  const visibleStages = stages.filter(({ end }) => end <= maxNoteDuration + Number.EPSILON * maxNoteDuration);
  const points = [
    { x: 0, y: 0 },
    ...visibleStages.map(({ end, y }) => ({ x: clamp(end / maxNoteDuration), y })),
  ];
  visibleStages.forEach(({ curve }, index) => { points[index].curve = curve; });
  const nextStage = stages[visibleStages.length];
  const lastPoint = points.at(-1);
  if (nextStage && lastPoint.x < 1) {
    const share = (1 - lastPoint.x) / (nextStage.end / maxNoteDuration - lastPoint.x);
    const progress = envelopeCurveProgress(share, nextStage.curve);
    lastPoint.curve = nextStage.curve === undefined ? undefined : share * nextStage.curve;
    points.push({ x: 1, y: lastPoint.y + (nextStage.y - lastPoint.y) * progress });
  }

  function isBendable(stage, index) {
    return stage.editable !== false && stage.name !== 'hold'
      && points[index].x < points[index + 1].x && points[index].y !== points[index + 1].y;
  }

  function changePoints(next, details) {
    // Apply edits to the ADSR parameters and preserve the linked sustain points.
    details.cancel();
    const index = details.index;
    if (details.reason === 'curve') {
      const stage = visibleStages[index];
      if (stage && isBendable(stage, index)) {
        const curve = Math.round((next[index].curve ?? 0) * 100) / 100;
        if (curve !== stage.override) onParameterChange('ampEnv.' + stage.key, curve);
      }
      return;
    }
    if (details.reason !== 'drag' && details.reason !== 'keyboard') return;
    const stage = visibleStages[index - 1];
    if (!stage || stage.editable === false) return;
    const point = next[index];
    const current = points[index];
    if (point.x !== current.x) {
      const elapsed = stage.time + (point.x - current.x) * maxNoteDuration;
      const visibleTime = maxNoteDuration - (stage.end - stage.time);
      const value = clamp(roundEnvelopeTime(elapsed), Math.min(stage.maxTime, visibleTime));
      if (value !== stage.time) onParameterChange('ampEnv.' + stage.name, value);
    }
    if (stage.name === 'decay' && point.y !== current.y) {
      const value = Math.round(point.y * 100) / 100;
      if (value !== Math.round(sustain * 100) / 100) onParameterChange('ampEnv.sustain', value);
    }
  }

  return (
    <div>
      <div className="envelope-plot-frame">
        <Envelope.Root
          id="envelope-plot"
          className="envelope"
          role="group"
          aria-label="Amplitude envelope editor"
          aria-description={decayOff ? 'Decay is off. The preview shows the gate and release of one note without slide.' : undefined}
          value={points}
          minPoints={points.length}
          maxPoints={points.length}
          constrainPointToNeighbors={false}
          onValueChange={changePoints}
        >
          <Envelope.Graph className="envelope-graph">
            {notePreview?.peaks?.length > 0 && <Waveform wave={notePreview} axisDuration={maxNoteDuration} overlay />}
            <Envelope.Fill className="envelope-fill" />
            <Envelope.Line className="envelope-line" />
          </Envelope.Graph>
          {visibleStages.map((stage, index) => isBendable(stage, index) && (
            <EnvelopeCurveHandle
              key={stage.key}
              index={index}
              stage={stage}
              from={points[index]}
              to={points[index + 1]}
              onReset={() => {
                if (stage.override !== undefined) onParameterChange('ampEnv.' + stage.key, undefined);
              }}
            />
          ))}
          {visibleStages.map((stage, index) => {
            if (stage.editable === false) return null;
            const point = points[index + 1];
            const prior = points.slice(1, index + 1).filter(({ y }) => Math.abs(y - point.y) < 0.15);
            let offset;
            // Give close handles distinct targets while keeping the curve at its true timestamps.
            if (point.x > 0.8) {
              offset = -envelopeHandleSize * prior.filter(({ x }) => x === point.x).length;
            } else if (prior.length) {
              const gaps = prior.map(({ x }, i) => `calc(${(prior.length - i) * envelopeHandleSize}px - ${(point.x - x) * 100}%)`);
              offset = `max(0px, ${gaps.join(', ')})`;
            }
            const editsSustain = stage.name === 'decay';
            return (
              <EnvelopeHandle
                key={stage.name}
                index={index + 1}
                label={stage.label}
                time={editsSustain ? undefined : stage.time}
                maxTime={stage.maxTime}
                valueText={editsSustain ? 'Decay ' + spokenTime(decay) + ', sustain ' + percent(sustain) : undefined}
                description={editsSustain ? 'Left and right change decay. Up and down change sustain.' : stage.description}
                offset={offset}
                point={point}
                elapsed={stage.end}
              />
            );
          })}
        </Envelope.Root>
      </div>
      <div className="envelope-time-axis">
        <span>0 s</span>
        <span>{seconds(maxNoteDuration / 2)}</span>
        <Select
          aria-label="Maximum displayed note duration"
          className="envelope-duration"
          value={maxNoteDuration}
          options={noteDurations}
          onValueChange={(value) => setMaxNoteDuration(Number(value))}
        />
      </div>
    </div>
  );
}

function Module({ id, title, parameters, voice, bpm, notePreview, wavetable, wavetables, onParameterChange }) {
  const decayOff = id === 'envelope' && isDecayOff(voice);
  const eventDuration = 15 / bpm / (notePreview?.quarter == null ? 1 : 4);
  const gateRelease = decayOff ? voice.gateLength * eventDuration : undefined;
  const renderParameter = (parameter) => (
    <SynthParameter
      key={parameter.path}
      parameter={decayOff && parameter.path === 'ampEnv.decay' ? { ...parameter, display: () => 'Off' } : parameter}
      voice={voice}
      wavetable={wavetable}
      wavetables={wavetables}
      onParameterChange={onParameterChange}
    />
  );
  const options = parameters.filter((parameter) => parameter.options || parameter.checkbox);
  if (id === 'envelope' && voice.filter.legacy) options.push(restPitchOption);

  return (
    <section className={'module module-' + id}>
      <h2>{title}</h2>
      <div className="module-body">
        {id === 'envelope' && (
          <EnvelopePlot
            envelope={voice.ampEnv}
            legacy={Boolean(voice.filter.legacy)}
            gateRelease={gateRelease}
            notePreview={notePreview}
            onParameterChange={onParameterChange}
          />
        )}
        <div className="module-knobs">
          {parameters.filter((parameter) => !parameter.options && !parameter.checkbox).map(renderParameter)}
        </div>
        {id === 'envelope' && (
          <div className="module-knobs module-output-knobs" role="group" aria-label="Track output">
            {outputParameters.map(renderParameter)}
          </div>
        )}
        {options.length > 0 && <div className="module-options">{options.map(renderParameter)}</div>}
      </div>
    </section>
  );
}

export default function SynthRack({ voices, trackIndex, bpm, notePreview, wavetable, wavetables, onParameterChange, onEffectsChange }) {
  const voice = voices[trackIndex];

  return (
    <section className="synth-rack" aria-label="Synth parameters">
      <div className="synth" id="synth">
        {modules.map(([id, title, parameters]) => (
          <Module
            key={id}
            id={id}
            title={title}
            parameters={parameters}
            voice={voice}
            bpm={bpm}
            notePreview={id === 'envelope' ? notePreview : undefined}
            wavetable={wavetable}
            wavetables={wavetables}
            onParameterChange={onParameterChange}
          />
        ))}
      </div>
      <TrackEffects key={trackIndex} effects={voice.effects} onEffectsChange={onEffectsChange} Parameter={KnobParameter} />
    </section>
  );
}
