import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('hex color channels use Entry field lookup, including invalid and nested fields', () => {
  for (const kernel of [false, true]) for (const [channel, expected] of [['r', 255], ['invalid', undefined], [null, undefined], [{ type: 'calc_rand', id: 'nested', params: [null, 1, null, 9], statements: [] }, undefined]] as const) {
    const result = compileProject('var out = 99\nobject "actor":\n when start:\n end\nend');
    assert.ok(result.project);
    const block = (type: string, params: unknown[] = []) => ({ type, id: type, params, statements: [] });
    result.project.objects[0]!.script = JSON.stringify([[
      block('when_run_button_click'),
      block('set_variable', [result.project.variables[0]!.id, block('change_hex_to_rgb', ['#ff6600', channel])]),
    ]]);
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(result.project as never);
    let randomCalls = 0;
    vm.ops.random = () => { randomCalls++; return 1; };
    vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.variables[0]!.value, expected);
    assert.equal(randomCalls, 0);
  }
});

test('unusual color channels survive decompilation and recompilation', () => {
  for (const field of ['invalid', null, false, -1, { type: 'calc_rand', id: 'channel', params: [null, 1, null, 9], statements: [] }]) {
    const compiled = compileProject('var out = 0\nobject "actor":\n when start:\n  out = from_hex("#ff6600", red)\n end\nend');
    assert.deepEqual(compiled.errors, []);
    const original = compiled.project!;
    const script = JSON.parse(original.objects[0]!.script);
    script[0][1].params[1].params[1] = field;
    original.objects[0]!.script = JSON.stringify(script);
    const decoded = decompileProject(original as never, [], { inline: true });
    assert.deepEqual(decoded.warnings, []);
    const rebuilt = compileProject(decoded.source);
    assert.deepEqual(rebuilt.errors, []);
    const restored = JSON.parse(rebuilt.project!.objects[0]!.script)[0][1].params[1].params[1];
    if (field && typeof field === 'object') assert.equal(restored.type, field.type);
    else assert.equal(restored, field);
    for (const work of [original, rebuilt.project!]) {
      const vm = new Vm({ renderer: null, audio: null });
      vm.load(work as never); vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(vm.variables[0]!.value, undefined);
    }
  }
});

test('RGB conversion preserves Entry results outside the usual color range', () => {
  for (const kernel of [false, true]) for (const [rgb, expected] of [
    [[-1000, 0, 0], '#2e80000'],
    [[100000, 0, 0], '#78600000'],
    [[0, 0, -20000000], '#312d00'],
    [[256, 255, 255], '#00ffff'],
  ] as const) {
    const result = compileProject('var out = 0\nobject "actor":\n when start:\n end\nend');
    assert.ok(result.project);
    const block = (type: string, params: unknown[] = []) => ({ type, id: type, params, statements: [] });
    result.project.objects[0]!.script = JSON.stringify([[
      block('when_run_button_click'),
      block('set_variable', [result.project.variables[0]!.id, block('change_rgb_to_hex', [...rgb])]),
    ]]);
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(result.project as never); vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.variables[0]!.value, expected);
  }
});

test('missing hex input stops with an error as Entry does', () => {
  for (const kernel of [false, true]) {
    const result = compileProject('var out = 99\nobject "actor":\n when start:\n end\nend');
    assert.ok(result.project);
    const block = (type: string, params: unknown[] = []) => ({ type, id: type, params, statements: [] });
    result.project.objects[0]!.script = JSON.stringify([[
      block('when_run_button_click'),
      block('set_variable', [result.project.variables[0]!.id, block('change_hex_to_rgb', [null, 'r'])]),
    ]]);
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(result.project as never); vm.start(); vm.tick();
    assert.equal(vm.errors.length, 1);
    assert.match(vm.errors[0]!.message, /Cannot read properties of undefined/);
    assert.equal(vm.variables[0]!.value, 99);
  }
});
