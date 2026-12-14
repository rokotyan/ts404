import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addDrumTrack, addImportedPatterns, addPattern, createSession, drumStepsForPattern,
  duplicatePatternSlot, engineProject, maxDrumTracks, openProject, removeDrumTrack,
  replacePattern, serializeProject, setDrumStep, snapshotPattern, updateDrumTrack,
} from '../src/project.mjs';

test('portable patterns preserve quarter velocities and embed their lane assets', () => {
  const session = addDrumTrack(addDrumTrack(createSession()));
  const [kick] = session.drumTracks;
  const sample = { id: 'kick-file', name: 'Kick.wav', type: 'audio/wav', data: 'YQ==' };
  const assigned = updateDrumTrack(session, kick.id, { sampleId: sample.id });
  const edited = setDrumStep(assigned, 0, kick.id, 3, [1, 0, 0.4, 0]);
  const snapshot = snapshotPattern(edited, 0);
  const bytes = new TextEncoder().encode(serializeProject(snapshot, undefined, [sample]));
  const imported = openProject('kick.ts404-pattern', bytes);
  assert.equal(imported.format, 'ts404-web:3');
  assert.deepEqual(imported.drumTracks.map(({ id }) => id), [kick.id]);
  assert.deepEqual(imported.sampleAssets, [sample]);
  assert.deepEqual(drumStepsForPattern(imported, 0, kick.id)[3], [1, 0, 0.4, 0]);
  assert.equal(Object.hasOwn(JSON.parse(serializeProject(imported, { slot: 0 })), 'sampleAssets'), false);
});

test('import remaps conflicting kit IDs without changing other occurrences or exceeding capacity', () => {
  const session = addDrumTrack(createSession());
  const [kick] = session.drumTracks;
  const pattern = setDrumStep(session, 0, kick.id, 0, 0.8);
  const incoming = updateDrumTrack(pattern, kick.id, { sampleId: 'other-kick' });
  const edits = addImportedPatterns(pattern, [incoming, incoming], 1);
  const [, remapped] = edits.drumTracks;
  assert.notEqual(remapped.id, kick.id);
  assert.equal(edits.drumTracks.length, 2);
  assert.deepEqual(Object.keys(edits.patterns[0].drums), [kick.id]);
  assert.deepEqual(Object.keys(edits.patterns[1].drums), [remapped.id]);
  assert.deepEqual(Object.keys(edits.patterns[2].drums), [remapped.id]);

  let full = pattern;
  while (full.drumTracks.length < maxDrumTracks) full = addDrumTrack(full);
  assert.throws(() => addImportedPatterns(full, [incoming], 1), /up to 8 drum tracks/);
  assert.equal(full.patterns.length, 1);
});

test('engine descriptors follow the playlist and synth-only replacement retains the drum lane', () => {
  const plain = createSession();
  const session = addDrumTrack(plain);
  const [kick] = session.drumTracks;
  const edit = setDrumStep(session, 0, kick.id, 0, 0.7);
  const ordered = addPattern(edit, 0);
  const playable = engineProject(ordered, [0, 1, 0]);
  assert.equal(playable.drumSteps[kick.id].length, 48);
  assert.deepEqual([0, 16, 32].map((position) => playable.drumSteps[kick.id][position]), [0.7, 0, 0.7]);
  assert.deepEqual(engineProject(edit, [0], { includeDrums: false }), engineProject(plain, [0]));
  assert.equal(JSON.parse(serializeProject(plain)).format, 'ts404-web:2');

  const replaced = replacePattern(edit, 0, plain);
  assert.deepEqual(replaced.patterns[0].drums, edit.patterns[0].drums);
  const copy = duplicatePatternSlot(replaced, 0);
  const varied = setDrumStep(copy, 1, kick.id, 0, [0, 0, 0, 0]);
  assert.equal(drumStepsForPattern(varied, 0, kick.id)[0], 0.7);
  assert.deepEqual(drumStepsForPattern(varied, 1, kick.id)[0], [0, 0, 0, 0]);
  assert.deepEqual(removeDrumTrack(varied, kick.id).patterns.map(({ drums }) => drums), [undefined, undefined]);
});
