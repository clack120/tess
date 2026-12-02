import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

test('changing to the next or previous costume without a current costume stops the script', () => {
  for (const direction of ['next', 'prev']) {
    const b = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
    const vm = new Vm();
    vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [{ id: 'out', name: 'out', value: 0 }],
      objects: [{ id: 'o', name: 'o', scene: 's', objectType: 'sprite', entity: {}, sprite: { pictures: [], sounds: [] },
        script: [[b('when_run_button_click'), b('change_to_next_shape', [direction]), b('set_variable', ['out', 1])]] }] } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 0);
    assert.equal(vm.errors[0]?.blockType, 'change_to_next_shape');
  }
});
