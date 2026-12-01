import { memo, useMemo } from 'react';

function areaPath(range, duration) {
  const bins = range.length / 2;
  const upper = [];
  const lower = [];
  for (let bin = 0; bin < bins; bin++) {
    const time = bins === 1 ? 0 : bin * duration / (bins - 1);
    upper.push(`${time},${50 - 50 * range[bin * 2 + 1]}`);
    lower.push(`${time},${50 - 50 * range[bin * 2]}`);
  }
  return `M${upper.join('L')}L${lower.reverse().join('L')}Z`;
}

export default memo(function Waveform({ wave, axisDuration = wave.duration, overlay = false }) {
  const peaks = useMemo(() => areaPath(wave.peaks, wave.duration), [wave]);
  const levels = useMemo(() => wave.levels && areaPath(wave.levels, wave.duration), [wave]);

  return (
    <svg
      className={overlay ? 'envelope-waveform' : undefined}
      viewBox={`0 0 ${axisDuration} 100`}
      preserveAspectRatio="none"
      aria-hidden={overlay || undefined}
      role={overlay ? undefined : 'img'}
      aria-label={overlay ? undefined : 'Rendered waveform'}
    >
      <path className={levels ? 'waveform-peak-range' : undefined} d={peaks} vectorEffect="non-scaling-stroke" />
      {levels && <path className="waveform-level-range" d={levels} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
});
