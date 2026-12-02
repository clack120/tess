import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

test('invalid comparison operator evaluates both operands and returns undefined as Entry does', () => {
  for (const kernel of [false, true]) {
    const result = compileProject('var out = 99\nobject "actor":\n when start:\n end\nend');
    assert.ok(result.project);
    let id = 0;
    const block = (type: string, params: unknown[] = []) => ({ type, id: `b${++id}`, params, statements: [] });
    const random = () => block('calc_rand', [null, '1', null, '9']);
    result.project.objects[0]!.script = JSON.stringify([[
      block('when_run_button_click'),
      block('set_variable', [result.project.variables[0]!.id,
        block('boolean_basic_operator', [random(), 'INVALID', random()])]),
    ]]);
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(result.project as never);
    const numbers = [1, 2];
    vm.ops.random = () => numbers.shift()!;
    vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.variables[0]!.value, undefined);
    assert.deepEqual(numbers, []);
  }
});
