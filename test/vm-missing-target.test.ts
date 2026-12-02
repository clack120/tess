import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

// Entry's getEntity returns no object and each block fails before continuing.
test('movement toward a missing object reports the block and stops its script', () => {
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  for (const [type, params] of [
    ['locate', ['missing']],
    ['locate_object_time', [0, 'missing']],
    ['locate_object_time', [1, 'missing']],
    ['see_angle_object', ['missing']],
  ] as Array<[string, unknown[]]>) {
    const vm = new Vm();
    vm.load({ scenes: [{ id: 'scene', name: 'scene' }], messages: [], functions: [],
      variables: [{ id: 'out', name: 'out', value: 0 }],
      objects: [{ id: 'object', name: 'object', scene: 'scene', entity: {}, script: [[
        b('start', 'when_run_button_click'), b('bad', type, params), b('after', 'set_variable', ['out', 42]),
      ]] }] } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 0, type);
    assert.equal(vm.errors[0]?.code, 'missing_object', type);
    assert.equal(vm.errors[0]?.blockType, type);
    assert.equal(vm.errors[0]?.blockId, 'bad');
  }
});

test('looking toward the same object remains a no-op', () => {
  const b = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [{ id: 'out', name: 'out', value: 0 }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[b('when_run_button_click'), b('see_angle_object', ['o']), b('set_variable', ['out', 1])]] }] } as never);
  vm.start(); vm.tick();
  assert.equal(vm.variables[0]!.value, 1);
  assert.deepEqual(vm.errors, []);
});

test('distance and touching a missing object stop the containing script', () => {
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  for (const type of ['distance_something', 'reach_something']) {
    const vm = new Vm();
    vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
      variables: [{ id: 'out', name: 'out', value: 0 }], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
        b('start', 'when_run_button_click'), b('set', 'set_variable', ['out', b('bad', type, [null, 'missing', null])]),
        b('after', 'set_variable', ['out', 42]),
      ]] }] } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 0, type);
    assert.equal(vm.errors[0]?.code, 'missing_object', type);
    assert.equal(vm.errors[0]?.blockType, type);
  }
});
