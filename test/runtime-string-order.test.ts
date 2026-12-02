import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('replace_string evaluates child blocks in parameter order as Entry does', () => {
  const result = compileProject('var out = 0\nobject "actor":\n when start:\n end\nend');
  assert.ok(result.project);
  let id = 0;
  const block = (type: string, params: unknown[] = []) => ({ type, id: `b${++id}`, params, statements: [] });
  const random = () => block('calc_rand', [null, '1', null, '9']);
  result.project.objects[0]!.script = JSON.stringify([[
    block('when_run_button_click'),
    block('set_variable', [result.project.variables[0]!.id,
      block('replace_string', [null, random(), null, random(), null, random()])]),
  ]]);
  const roundtrip = compileProject(decompileProject(result.project as never, [], { inline: true }).source);
  assert.deepEqual(roundtrip.errors, []);
  for (const project of [result.project, roundtrip.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(project as never);
    const numbers = [1, 2, 1];
    vm.ops.random = () => numbers.shift()!;
    vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.variables[0]!.value, '1');
    assert.deepEqual(numbers, []);
  }
});

test('nested string operations and edge values survive the Entry project round trip', () => {
  const source = `var fractional = "pending"
var empty_count = 0
var empty_index = 0
var empty_replace = "pending"
var nested = "pending"
object "actor":
  when start do
    fractional = slice("abcd", 1.5, 3.7)
    empty_count = count("a🙂b", "")
    empty_index = index_of("a", "")
    empty_replace = replace("abc", "", "X")
    nested = join(replace("ababa", "a", "x"), slice("hello", 4, 2))
  end
end`;
  const original = compileProject(source);
  assert.deepEqual(original.errors, []);
  const roundtrip = compileProject(decompileProject(original.project as never, [], { inline: true }).source);
  assert.deepEqual(roundtrip.errors, []);
  for (const project of [original.project!, roundtrip.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(project as never); vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    const values = Object.fromEntries(vm.variables.map(variable => [variable.name, variable.value]));
    assert.deepEqual([values.fractional, values.empty_count, values.empty_index, values.empty_replace, values.nested],
      ['abc', 3, 1, 'aXbXc', 'xbxbxell']);
  }
});
