import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';
import { decompileProject } from '@entropy/decompiler';

const b = (type: string, params: unknown[] = []) => ({ id: type, type, params, statements: [] });
const project = () => ({ name: 'events', scenes: [{ id: 's', name: 'scene' }], variables: [], messages: [], functions: [],
  objects: [{ id: 'o', name: 'actor', scene: 's', objectType: 'sprite', entity: {}, sprite: { pictures: [], sounds: [] },
    script: JSON.stringify([
      [b('when_hand_detection'), b('move_x', [1])],
      [b('when_pose_landmarker'), b('move_x', [1])],
      [b('when_face_landmarker'), b('move_x', [1])],
      [b('when_object_detector'), b('move_x', [1])],
      [b('move_y', [1])],
      [b('when_run_button_click'), b('move_x', [5])],
    ]) }] });

test('unsupported vision event hats are reported individually and supported starts still run', () => {
  const vm = new Vm(); vm.load(project() as never);
  for (const type of ['when_hand_detection', 'when_pose_landmarker', 'when_face_landmarker', 'when_object_detector']) {
    assert.equal(vm.unknownBlocks.get(type), 1, type);
  }
  assert.equal(vm.unknownBlocks.has('move_y'), false, 'a detached statement is not an event');
  vm.start(); vm.tick();
  assert.equal(vm.targets[0]!.entity.x, 5);
});

test('vision event stacks the decompiler cannot name are kept in the general form', () => {
  const result = decompileProject(project() as never, [], { inline: true });
  assert.deepEqual(result.diagnostics, []);
  for (const type of ['when_hand_detection', 'when_pose_landmarker', 'when_face_landmarker', 'when_object_detector']) {
    assert.match(result.source, new RegExp(`@entry\\.${type}\\(\\)`), type);
  }
});

test('event values match raw string parameters like Entry, including nonstandard slots', () => {
  const work = project();
  work.variables = ['string', 'number', 'other'].map(id => ({ id, name: id, value: 0, variableType: 'variable' })) as never;
  work.objects[0]!.script = JSON.stringify([
    [b('when_some_key_pressed', [null, '65']), b('set_variable', ['string', 1])],
    [b('when_some_key_pressed', [null, 65]), b('set_variable', ['number', 1])],
    [b('when_some_key_pressed', ['65', '66']), b('set_variable', ['other', 1])],
  ]);
  const vm = new Vm(); vm.load(work as never); vm.start(); vm.fireEvent('keyPress', '65'); vm.tick();
  assert.deepEqual(vm.variables.filter(v => ['string', 'number', 'other'].includes(v.name)).map(v => v.value), [1, 0, 1]);
});

test('nonstandard raw key event filters are kept in the general form', () => {
  const work = project();
  work.objects[0]!.script = JSON.stringify([
    [b('when_some_key_pressed', [null, '65']), b('move_x', [1])],
    [b('when_some_key_pressed', [null, 65]), b('move_x', [2])],
    [b('when_some_key_pressed', ['65', '66']), b('move_x', [3])],
  ]);
  const result = decompileProject(work as never, [], { inline: true });
  assert.deepEqual(result.diagnostics, []);
  assert.match(result.source, /when key "a"/i);
  // The two filters that are not a plain key name stay as stored, not turned into a different key.
  assert.equal((result.source.match(/@entry\.when_some_key_pressed\(/g) ?? []).length, 2);
});
