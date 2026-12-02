import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

test('translation language dropdowns do not execute nested blocks', () => {
  for (const slot of [0, 2]) for (const kernel of [false, true]) {
    const compiled = compileProject('var out = 99\nobject "actor":\n when start:\n end\nend');
    assert.deepEqual(compiled.errors, []);
    const project = compiled.project!;
    const block = (type: string, params: unknown[] = []) => ({ type, id: type, params, statements: [] });
    const fields: unknown[] = ['ko', '', 'en'];
    fields[slot] = block('calc_rand', [null, 1, null, 9]);
    project.objects[0]!.script = JSON.stringify([[
      block('when_run_button_click'),
      block('set_variable', [project.variables[0]!.id, block('get_translated_string', fields)]),
    ]]);
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(project as never);
    let calls = 0;
    vm.ops.random = () => { calls++; return 1; };
    vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(calls, 0);
    assert.equal(vm.variables[0]!.value, '문장이 없습니다');
  }
});
