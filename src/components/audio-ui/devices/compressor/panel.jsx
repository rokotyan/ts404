import { trackEffectTypes } from '../../../../../track-effects.mjs';
import { Plot } from '../../plot/react.tsx';

// Adapted from the Audio UI compressor panel for TS404's hard-knee transfer.
const thresholdControl = trackEffectTypes.compressor.parameters.find(({ key }) => key === 'threshold');
const maxDb = 6;
const unity = (inputDb) => inputDb;
const inputAxis = { ticks: [-48, -24, 0] };
const outputAxis = { ticks: [-24] };

function limitThreshold(value) {
  const { min, max, step } = thresholdControl;
  return Math.min(max, Math.max(min, min + Math.round((value - min) / step) * step));
}

export function CompressorPanel({ enabled, value, onValueChange, children }) {
  const { threshold, ratio, makeup } = value;
  const output = enabled ? (inputDb) => (
    Math.min(inputDb, threshold) + Math.max(0, inputDb - threshold) / ratio + makeup
  ) : unity;

  return (
    <div className="track-effect-device" data-slot="compressor-panel">
      <Plot.Root
        role="group"
        aria-label={enabled ? `Compressor transfer curve. Threshold ${threshold} dB, ratio ${ratio} to 1, makeup ${makeup} dB.`
          : 'Compressor transfer curve. Bypassed.'}
        className="track-effect-plot"
        minX={thresholdControl.min}
        maxX={thresholdControl.max}
        minY={thresholdControl.min}
        maxY={Math.max(maxDb, output(threshold) + 3)}
        onValueChange={({ x }) => {
          const next = limitThreshold(x);
          if (next !== threshold) onValueChange('threshold', next);
        }}
      >
        <Plot.Grid x={inputAxis} y={outputAxis} />
        <Plot.Curve className="track-effect-plot-unity" fn={unity} />
        {enabled && <Plot.Line className="track-effect-plot-threshold" axis="x" value={threshold} />}
        <Plot.Curve className="track-effect-plot-response" fn={output} />
        {enabled && (
          <Plot.Handle
            axis="x"
            handle="threshold"
            className="track-effect-plot-handle"
            aria-label="Compressor threshold on curve"
            getAriaValueText={(inputDb) => `${limitThreshold(inputDb)} dB`}
            value={{ x: threshold, y: output(threshold) }}
            defaultValue={{ x: thresholdControl.initial, y: output(thresholdControl.initial) }}
          />
        )}
      </Plot.Root>
      <div className="track-effect-device-controls">{children}</div>
    </div>
  );
}
