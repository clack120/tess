import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

test('events match current shared scripts for each clone in entity and script order', () => {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never); vm.start();
  const target = vm.targets[0]!;
  const first = target.scripts[0]!;
  const second = { ...first, event: 'custom', filter: 'wanted', blockId: 'second' };
  const wildcard = { ...first, event: 'custom', filter: null, blockId: 'wildcard' };
  const values = { ...first, event: 'custom', filter: 'unused', filterValues: ['wanted', 'other'], blockId: 'values' };
  const skipped = { ...first, event: 'custom', filter: 'other', blockId: 'skipped' };
  target.scripts = [skipped, second, wildcard, values];
  const cloneA = target.addClone(target.entity);
  const cloneB = target.addClone(target.entity);
  const started = vm.fireEvent('custom', 'wanted');
  assert.deepEqual(started.map(thread => [thread.entity, thread.script.blockId]),
    [target.entity, cloneA, cloneB].flatMap(entity => ['second', 'wildcard', 'values'].map(id => [entity, id])));
  assert.deepEqual(vm.fireEvent('missing'), []);
  // Live edits can replace or change scripts without changing array length.
  target.scripts[1] = { ...second, filter: 'other', blockId: 'replacement' };
  const changed = vm.fireEvent('custom', 'wanted');
  assert.deepEqual(changed.map(thread => thread.script.blockId), ['wildcard', 'values', 'wildcard', 'values', 'wildcard', 'values']);
  target.scripts = [second];
  assert.deepEqual(vm.fireEventOn('custom', cloneB, 'wanted').map(thread => [thread.entity, thread.script.blockId]), [[cloneB, 'second']]);
  assert.deepEqual(vm.fireEventOn('custom', cloneB, 'other'), []);
});

test('live edits change message receivers for every existing clone on the next delivery', () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const script = (message: string) => [[block('receiver', 'when_message_cast', [null, message]), block('wait', 'wait_second', [1])]];
  const project = { scenes: [{ id: 's', name: 'scene' }], variables: [], functions: [],
    messages: [{ id: 'm1', name: 'first' }, { id: 'm2', name: 'second' }],
    objects: [{ id: 'actor', name: 'actor', scene: 's', entity: {}, script: JSON.stringify(script('m1')) }] };
  const vm = new Vm({ renderer: null, audio: null }); vm.load(project); vm.start();
  const target = vm.targets[0]!; const clone = target.addClone(target.entity);
  assert.deepEqual(vm.fireEvent('when_message_cast', 'm1').map(thread => thread.entity), [target.entity, clone]);
  project.objects[0]!.script = JSON.stringify(script('m2'));
  vm.patchCode(project);
  assert.deepEqual(vm.fireEvent('when_message_cast', 'm1'), []);
  assert.deepEqual(vm.fireEvent('when_message_cast', 'm2').map(thread => thread.entity), [target.entity, clone]);
});
