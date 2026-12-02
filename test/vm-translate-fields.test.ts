import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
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

test('translation dropdown values retain their behavior after decompilation', async () => {
  const nested = () => ({ type: 'text', id: 'nested', params: ['ko'], statements: [] });
  for (const [source, target, expectedCalls] of [[nested(), nested(), 1], [null, null, 0], [false, 0, 0], ['ko', nested(), 1]] as const) {
    const compiled = compileProject('var out = 99\nobject "actor":\n when start:\n end\nend');
    assert.deepEqual(compiled.errors, []);
    const original = compiled.project!;
    const block = (type: string, params: unknown[] = []) => ({ type, id: type, params, statements: [] });
    original.objects[0]!.script = JSON.stringify([[
      block('when_run_button_click'),
      block('set_variable', [original.variables[0]!.id, block('get_translated_string', [source, 'hello', target])]),
    ]]);
    const decoded = decompileProject(original as never, [], { inline: true });
    assert.deepEqual(decoded.warnings, []);
    const rebuilt = compileProject(decoded.source);
    assert.deepEqual(rebuilt.errors, []);
    for (const project of [original, rebuilt.project!]) {
      let calls = 0;
      const translator = { translate: async () => { calls++; return 'translated'; }, detect: async () => 'en' };
      const vm = new Vm({ renderer: null, audio: null, translator });
      vm.load(project as never); vm.start();
      for (let i = 0; i < 8; i++) { vm.tick(); await Promise.resolve(); }
      assert.deepEqual(vm.errors, []);
      assert.equal(calls, expectedCalls);
      assert.equal(vm.variables[0]!.value, expectedCalls ? 'translated' : 'hello');
    }
  }
});

test('translation compares raw dropdown fields before requesting the service', async () => {
  for (const kernel of [false, true]) {
    const compiled = compileProject('var out = 99\nobject "actor":\n when start:\n end\nend');
    assert.deepEqual(compiled.errors, []);
    const project = compiled.project!;
    let id = 0;
    const block = (type: string, params: unknown[] = []) => ({ type, id: `${type}-${++id}`, params, statements: [] });
    project.objects[0]!.script = JSON.stringify([[
      block('when_run_button_click'),
      block('set_variable', [project.variables[0]!.id, block('get_translated_string', [block('text', ['ko']), 'hello', block('text', ['ko'])])]),
    ]]);
    let calls = 0;
    const translator = { translate: async () => { calls++; return 'translated'; }, detect: async () => 'en' };
    const vm = new Vm({ renderer: null, audio: null, kernel, translator });
    vm.load(project as never); vm.start();
    for (let i = 0; i < 8; i++) { vm.tick(); await Promise.resolve(); }
    assert.deepEqual(vm.errors, []);
    assert.equal(calls, 1);
    assert.equal(vm.variables[0]!.value, 'translated');
  }
});
