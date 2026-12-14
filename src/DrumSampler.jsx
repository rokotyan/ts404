import { useRef, useState } from 'react';
import Select from './components/Select.jsx';
import { quartersPerStep, stepCount } from './project.mjs';
import { KnobParameter } from './SynthRack.jsx';
import TrackEffects from './TrackEffects.jsx';
import Waveform from './Waveform.jsx';
import './drum-sampler.css';

const stepNumbers = Array.from({ length: stepCount }, (_, index) => index);
const stepOptions = stepNumbers.map((value) => ({ value, label: String(value + 1) }));
const partOptions = Array.from({ length: quartersPerStep }, (_, value) => ({ value, label: String(value + 1) }));
const percent = (value) => Math.round(value * 100) + '%';
const semitones = (value) => (value > 0 ? '+' : '') + value + ' st';
const pan = (value) => value === 0 ? 'Center' : percent(Math.abs(value)) + (value < 0 ? ' L' : ' R');
const time = (value) => Number(value.toFixed(3)) + ' s';
const minimumTrim = 0.001;

function trackName(track, index) {
  return track.name || 'Track ' + (index + 1);
}

function DrumGrid({ tracks, lanes, assets, selected, cursor, activeStep, activeQuarter, onSelectTrack, onToggleStep }) {
  const splitColumns = stepNumbers.map((step) => tracks.some(({ id }) => Array.isArray(lanes[id]?.[step])));
  const width = 154 + splitColumns.reduce((total, split) => total + (split ? 108 : 34), 0);

  return (
    <div className="drum-grid" tabIndex={0} aria-label="16-step drum grid">
      <table style={{ '--drum-grid-min-width': width + 'px' }}>
        <caption className="visually-hidden">Drum steps by sample track</caption>
        <colgroup>
          <col className="drum-track-column" />
          {stepNumbers.map((step) => <col key={step} className={splitColumns[step] ? 'drum-split-column' : undefined} />)}
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Track</th>
            {stepNumbers.map((step) => (
              <th key={step} scope="col" aria-label={'Step ' + (step + 1)}
                aria-current={step === activeStep ? 'step' : undefined} data-beat={step % 4 === 0 || undefined}>
                {String(step + 1).padStart(2, '0')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {tracks.map((track, index) => {
            const name = trackName(track, index);
            const asset = assets[track.sampleId];
            const selectedRow = selected === track.id;
            return (
              <tr key={track.id} data-muted={track.muted || undefined}>
                <th scope="row">
                  <button type="button" className="drum-track-select" aria-label={'Select ' + name}
                    aria-pressed={selectedRow} title={asset?.name ?? name} onClick={() => onSelectTrack(track.id)}>
                    <span>{name}</span>
                    <small>{asset?.name ?? 'No sample'}</small>
                  </button>
                </th>
                {stepNumbers.map((step) => {
                  const event = lanes[track.id]?.[step] ?? 0;
                  const split = Array.isArray(event);
                  const velocities = split ? event : [event];
                  return (
                    <td key={step} data-beat={step % 4 === 0 || undefined}>
                      <div className="drum-step-parts" data-split={split || undefined}>
                        {velocities.map((velocity, part) => {
                          const label = name + ', step ' + (step + 1) + (split ? ', part ' + (part + 1) : '');
                          return (
                            <button key={part} type="button" className="drum-step"
                              aria-label={label} aria-pressed={velocity > 0}
                              title={label + ' · ' + percent(velocity) + ' velocity'}
                              data-playing={step === activeStep && (!split || part === activeQuarter) || undefined}
                              data-editing={selectedRow && step === cursor.step && (!split || part === cursor.part) || undefined}
                              style={{ '--drum-hit-strength': percent(velocity * 0.76 + 0.24) }}
                              onClick={() => onToggleStep(track.id, step, part, velocity === 0 ? 1 : 0)} />
                          );
                        })}
                      </div>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SamplePanel({ track, name, asset, onLoad, onAudition, onUpdate, onRemove }) {
  const wave = asset?.wave;
  const hasWave = wave?.peaks?.length > 0 && wave.duration > 0;
  const trimStart = track.trimStart ?? 0;
  const trimEnd = track.trimEnd ?? 1;
  const displayTrim = hasWave ? (fraction) => time(wave.duration * fraction) : percent;

  return (
    <section className="drum-sample-panel" aria-label={name + ' sample settings'}>
      <header className="drum-sample-header">
        <div>
          <h3>{name}</h3>
          {asset && <p className="drum-filename" title={asset.name}>{asset.name}</p>}
        </div>
        <div className="drum-actions">
          <button type="button" aria-label={'Load sample for ' + name} onClick={onLoad}>Load sample</button>
          <button type="button" aria-label={'Audition ' + name} disabled={!asset} onClick={onAudition}>Audition</button>
          <button type="button" aria-label={(track.muted ? 'Unmute ' : 'Mute ') + name} aria-pressed={Boolean(track.muted)}
            onClick={() => onUpdate({ muted: !track.muted })}>{track.muted ? 'Unmute' : 'Mute'}</button>
          <button type="button" aria-label={'Remove ' + name} onClick={onRemove}>Remove</button>
        </div>
      </header>
      <div className="wave-preview-plot drum-waveform">
        {hasWave ? (
          <>
            <Waveform wave={wave} />
            <div className="drum-trim-region" aria-hidden="true"
              style={{ '--drum-trim-start': trimStart * 100 + '%', '--drum-trim-end': trimEnd * 100 + '%' }} />
          </>
        ) : <p>{asset ? 'Preparing waveform…' : 'No sample loaded'}</p>}
      </div>
      <div className="drum-controls">
        <KnobParameter label="Level" min={0} max={1} step={0.01} value={track.volume ?? 1}
          display={percent} onChange={(volume) => onUpdate({ volume })} />
        <KnobParameter label="Pan" min={-1} max={1} step={0.01} value={track.pan ?? 0}
          display={pan} onChange={(pan) => onUpdate({ pan })} />
        <KnobParameter label="Tune" min={-24} max={24} step={1} value={track.tune ?? 0}
          display={semitones} onChange={(tune) => onUpdate({ tune })} />
        {asset && (
          <>
            <KnobParameter label="Start" min={0} max={1} step={0.001} value={trimStart}
              display={displayTrim} onChange={(value) => onUpdate({ trimStart: Math.max(0, Math.min(value, trimEnd - minimumTrim)) })} />
            <KnobParameter label="End" min={0} max={1} step={0.001} value={trimEnd}
              display={displayTrim} onChange={(value) => onUpdate({ trimEnd: Math.min(1, Math.max(value, trimStart + minimumTrim)) })} />
          </>
        )}
      </div>
    </section>
  );
}

function StepPanel({ track, name, lane, cursor, onSelectStep, onSetVelocity, onEditStep }) {
  const event = lane?.[cursor.step] ?? 0;
  const split = Array.isArray(event);

  function toggleSplit() {
    onEditStep(track.id, cursor.step, split ? event[0] : [event, 0, 0, 0]);
    onSelectStep({ ...cursor, part: 0 });
  }

  return (
    <section className="drum-step-panel" aria-label={name + ' step settings'}>
      <h3>Step settings</h3>
      <div className="drum-step-editor">
        <label>
          <span>Step</span>
          <Select aria-label={'Step to edit for ' + name} value={cursor.step} options={stepOptions}
            onValueChange={(step) => onSelectStep({ step: Number(step), part: 0 })} />
        </label>
        {split && (
          <label>
            <span>Part</span>
            <Select aria-label={'Part to edit for ' + name} value={cursor.part} options={partOptions}
              onValueChange={(part) => onSelectStep({ ...cursor, part: Number(part) })} />
          </label>
        )}
        <button type="button" onClick={toggleSplit}>{split ? 'Merge step' : 'Split step'}</button>
      </div>
      <div className="drum-controls">
        <KnobParameter label="Velocity" min={0} max={1} step={0.01}
          value={split ? event[cursor.part] : event} display={percent}
          onChange={(value) => onSetVelocity(track.id, cursor.step, cursor.part, value)} />
      </div>
    </section>
  );
}

export default function DrumSampler({
  tracks = [], lanes = {}, assets = {}, selectedTrackId, activeStep, activeQuarter,
  onSelectTrack, onAddTrack, onRemoveTrack, onUpdateTrack, onLoadSample, onAudition, onEditStep, canAddTrack = true,
}) {
  const fileInput = useRef(null);
  const loadTrack = useRef(null);
  const [cursor, setCursor] = useState({ step: 0, part: 0 });
  const selected = tracks.find((track) => track.id === selectedTrackId) ?? tracks[0];
  const name = selected && trackName(selected, tracks.indexOf(selected));

  function setVelocity(id, step, part, value) {
    const event = lanes[id]?.[step] ?? 0;
    onEditStep(id, step, Array.isArray(event) ? event.with(part, value) : value);
  }

  function toggleStep(id, step, part, value) {
    onSelectTrack(id);
    setCursor({ step, part });
    setVelocity(id, step, part, value);
  }

  function openSample(trackId) {
    loadTrack.current = trackId;
    fileInput.current.click();
  }

  function chooseSample(event) {
    const [file] = event.currentTarget.files;
    event.currentTarget.value = '';
    if (file && loadTrack.current !== null) onLoadSample(loadTrack.current, file);
    loadTrack.current = null;
  }

  return (
    <section className="drum-sampler" aria-labelledby="drum-sampler-heading">
      <header className="drum-sampler-header">
        <h2 id="drum-sampler-heading">Drum sampler</h2>
        <button type="button" disabled={!canAddTrack} onClick={onAddTrack}>Add sample track</button>
      </header>
      <input ref={fileInput} type="file" accept="audio/*,.wav,.aif,.aiff,.caf,.flac,.mp3,.m4a,.ogg,.opus"
        aria-label="Load drum sample file" hidden onChange={chooseSample} />
      {selected ? (
        <>
          <DrumGrid tracks={tracks} lanes={lanes} assets={assets} selected={selected.id} cursor={cursor}
            activeStep={activeStep} activeQuarter={activeQuarter} onSelectTrack={onSelectTrack} onToggleStep={toggleStep} />
          <div className="drum-editor">
            <SamplePanel track={selected} name={name} asset={assets[selected.sampleId]}
              onLoad={() => openSample(selected.id)} onAudition={() => onAudition(selected.id)}
              onUpdate={(changed) => onUpdateTrack(selected.id, changed)} onRemove={() => onRemoveTrack(selected.id)} />
            <StepPanel track={selected} name={name} lane={lanes[selected.id]} cursor={cursor}
              onSelectStep={setCursor} onSetVelocity={setVelocity} onEditStep={onEditStep} />
          </div>
          <TrackEffects key={selected.id} effects={selected.effects} Parameter={KnobParameter}
            onEffectsChange={(effects) => onUpdateTrack(selected.id, { effects })} />
        </>
      ) : <p className="drum-empty">Add a track to load a sample.</p>}
    </section>
  );
}
