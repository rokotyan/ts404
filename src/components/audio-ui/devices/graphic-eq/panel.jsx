import { useMemo } from 'react';
import { graphicEqBands, trackEffectTypes, trackEqResponse } from '../../../../../track-effects.mjs';
import { Fader } from '../../fader/react.tsx';
import { Plot } from '../../plot/react.tsx';

// Adapted from Audio UI's Graphic EQ, with the graph driven by TS404's filters.
const dbAxis = { ticks: [-12, 0, 12] };
const frequencyAxis = { ticks: [31.5, 125, 500, 2_000, 8_000], format: (value) => (
  value >= 1_000 ? `${value / 1_000}k` : `${Math.round(value)}`
) };
const unity = () => 0;
const formatDb = (value) => `${Number(value.toFixed(2))} dB`;
const gainBands = {
  graphicEq: trackEffectTypes.graphicEq.parameters.slice(0, -1).map((parameter, index) => ({
    ...parameter,
    mark: graphicEqBands[index].mark,
  })),
  eq: trackEffectTypes.eq.parameters.filter(({ key }) => key !== 'frequency').map((parameter) => ({
    ...parameter,
    mark: parameter.label,
  })),
};

function Band({ band, labelPrefix, value, onValueChange }) {
  const { key, label, mark, min, max, step } = band;
  return (
    <Fader.Root
      className="track-eq-band"
      anchor={0}
      orientation="vertical"
      min={min}
      max={max}
      step={step}
      largeStep={2.5}
      value={value}
      onValueChange={(next) => onValueChange(key, next)}
    >
      <Fader.Control className="track-eq-fader-control">
        <Fader.Track className="track-eq-fader-track">
          <Fader.Indicator className="track-eq-fader-indicator" />
        </Fader.Track>
        <Fader.Mark className="track-eq-fader-mark" value={0} />
        <Fader.Thumb
          className="track-eq-fader-thumb"
          aria-label={`${labelPrefix} ${label} gain`}
          getAriaValueText={(_formatted, next) => formatDb(next)}
        />
      </Fader.Control>
      <span className="track-eq-band-label" aria-hidden="true">{mark}</span>
      <span className="track-eq-band-value" aria-hidden="true">{formatDb(value)}</span>
    </Fader.Root>
  );
}

export function GraphicEqPanel({ type, enabled, value, onValueChange, children }) {
  const response = useMemo(() => enabled ? trackEqResponse(type, value) : unity, [type, enabled, value]);
  const { label } = trackEffectTypes[type];
  return (
    <div className="track-effect-device" data-slot="graphic-eq-panel">
      <Plot.Root
        role="img"
        aria-label={enabled ? `${label} frequency response` : `${label} frequency response. Bypassed.`}
        className="track-effect-plot"
        minX={20}
        maxX={20_000}
        minY={-18}
        maxY={18}
        scaleX="log"
      >
        <Plot.Grid x={frequencyAxis} y={dbAxis} />
        <Plot.Curve className="track-effect-plot-fill" fillTo={0} fn={response} />
        <Plot.Curve className="track-effect-plot-response" fn={response} />
      </Plot.Root>
      <div className="track-eq-controls">
        <div className="track-eq-bands" role="group" aria-label={`${label} bands`}>
          {gainBands[type].map((band) => (
            <Band key={band.key} band={band} labelPrefix={label} value={value[band.key]} onValueChange={onValueChange} />
          ))}
        </div>
        {children}
      </div>
    </div>
  );
}
