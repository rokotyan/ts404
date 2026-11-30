import { Envelope } from './components/audio-ui/envelope/react';
import { Knob } from './components/audio-ui/knob/react';

const percent = (value) => Math.round(value * 100) + '%';
const unit = (name) => (value) => Number(value.toFixed(2)) + ' ' + name;
const seconds = unit('s');
const maxEnvelopeTime = 4;
const envelopeTimeStep = 0.001;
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

function KnobParameter({ label, labelPrefix, value, min, max, step, display, onChange }) {
  const numericValue = Number.parseFloat(value);
  const inputValue = Number.isFinite(numericValue) ? Math.max(min, Math.min(max, numericValue)) : (min + max) / 2;
  const anchor = min < 0 && max > 0 ? 0 : undefined;
  const largeStep = Math.max(step, Math.round((max - min) / (10 * step)) * step);
  const marks = [min, anchor ?? (min + max) / 2, max];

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
  const { path, label, options, checkbox } = parameter;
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
        <input type="checkbox" checked={Boolean(value)} onChange={(event) => change(event.currentTarget.checked)} />
      </label>
    );
  }

  const group = segments[0] === 'oscillators' && path !== 'oscillators.0.phase'
    ? 'Oscillator ' + (Number(segments[1]) + 1)
    : undefined;
  return <KnobParameter {...parameter} labelPrefix={group} value={value} onChange={change} />;
}

const minStageWidth = 0.09;
const durationWidth = 1 - 4 * minStageWidth;
const clamp = (value, max = 1) => Math.max(0, Math.min(max, value));
const duration = (value) => Number.isFinite(value) ? Math.max(0, value) : 0;
const roundEnvelopeTime = (value) => Math.round(value / envelopeTimeStep) * envelopeTimeStep;
const spokenTime = (value) => Number(value.toFixed(3)) + ' seconds';

function EnvelopeHandle({ index, label, time, valueText, description }) {
  const timeAttributes = time === undefined ? undefined : {
    'aria-orientation': 'horizontal',
    'aria-valuemax': maxEnvelopeTime,
    'aria-valuenow': clamp(time, maxEnvelopeTime),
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
      render={(props) => <div {...props} {...timeAttributes} tabIndex={0} />}
    />
  );
}

function EnvelopePlot({ envelope, onParameterChange }) {
  const attack = duration(envelope.attack);
  const decay = duration(envelope.decay);
  const sustain = clamp(Number(envelope.sustain) || 0);
  const release = duration(envelope.release);
  // A minimum display hold keeps the points distinct and the drag mapping
  // reversible when an imported patch has zero timing values.
  const hold = Math.max(0.02, duration(envelope.hold ?? 0.25));
  const total = attack + decay + hold + release;
  const attackEnd = attack;
  const decayEnd = attackEnd + decay;
  const holdEnd = decayEnd + hold;
  const xAt = (index, elapsed) => index * minStageWidth + durationWidth * elapsed / total;
  const points = [
    { x: 0, y: 0 },
    { x: xAt(1, attackEnd), y: 1 },
    { x: xAt(2, decayEnd), y: sustain },
    { x: xAt(3, holdEnd), y: sustain },
    { x: 1, y: 0 },
  ];

  function changeTime(name, current, next) {
    const value = roundEnvelopeTime(clamp(next, maxEnvelopeTime));
    if (value !== roundEnvelopeTime(current)) onParameterChange('ampEnv.' + name, value);
  }

  function changePoints(next, details) {
    // The generic graph proposes free points. Keep the controlled shape so a
    // gesture cannot bend segments, move endpoints or detach the sustain line.
    details.cancel();
    if (details.reason !== 'drag' && details.reason !== 'keyboard') return;
    const index = details.index;
    if (index !== 1 && index !== 2 && index !== 3) return;
    const point = next[index];
    const current = points[index];
    const share = clamp((point.x - index * minStageWidth) / durationWidth);
    if (point.x !== current.x) {
      if (index === 1) changeTime('attack', attack, (decay + hold + release) * share / (1 - share));
      if (index === 2) changeTime('decay', decay, (hold + release) * share / (1 - share) - attack);
      if (index === 3) changeTime('release', release, holdEnd * (1 - share) / share);
    }
    if (index === 2 && point.y !== current.y) {
      const value = Math.round(point.y * 100) / 100;
      if (value !== Math.round(sustain * 100) / 100) onParameterChange('ampEnv.sustain', value);
    }
  }

  return (
    <div className="envelope-plot-frame">
      <Envelope.Root
        id="envelope-plot"
        className="envelope"
        role="group"
        aria-label="Amplitude envelope editor"
        value={points}
        minPoints={5}
        maxPoints={5}
        onValueChange={changePoints}
      >
        <Envelope.Graph className="envelope-graph">
          <Envelope.Fill className="envelope-fill" />
          <Envelope.Line className="envelope-line" />
        </Envelope.Graph>
        <EnvelopeHandle index={1} label="Envelope attack" time={attack} />
        <EnvelopeHandle
          index={2}
          label="Envelope decay and sustain"
          valueText={'Decay ' + spokenTime(decay) + ', sustain ' + percent(sustain)}
          description="Left and right change decay. Up and down change sustain."
        />
        <EnvelopeHandle index={3} label="Envelope release start" time={release} />
      </Envelope.Root>
    </div>
  );
}

function Module({ id, title, parameters, voice, wavetable, wavetables, onParameterChange }) {
  const renderParameter = (parameter) => (
    <SynthParameter
      key={parameter.path}
      parameter={parameter}
      voice={voice}
      wavetable={wavetable}
      wavetables={wavetables}
      onParameterChange={onParameterChange}
    />
  );
  const options = parameters.filter((parameter) => parameter.options || parameter.checkbox);

  return (
    <section className={'module module-' + id}>
      <h2>{title}</h2>
      <div className="module-body">
        {id === 'envelope' && <EnvelopePlot envelope={voice.ampEnv} onParameterChange={onParameterChange} />}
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

export default function SynthRack({ voices, trackIndex, wavetable, wavetables, onParameterChange }) {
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
            wavetable={wavetable}
            wavetables={wavetables}
            onParameterChange={onParameterChange}
          />
        ))}
      </div>
    </section>
  );
}
