import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

const source = `var false_result = "pending"
var empty_result = "pending"
var text_zero = "pending"
function f():
 var local = 0
 local = false
 false_result = local
 local = ""
 empty_result = local
 local = "0"
 text_zero = local
end
object "actor":
 when start do
  f()
 end
end`;

test('function local reads use Entry zero fallback and survive source round trips', () => {
  const original = compileProject(source);
  assert.deepEqual(original.errors, []);
  const rebuilt = compileProject(decompileProject(original.project as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const candidate of [original.project!, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never); vm.start();
    for (let i = 0; i < 10; i++) vm.tick();
    assert.deepEqual(vm.errors, []);
    const results = Object.fromEntries(vm.variables.map(variable => [variable.name, variable.value]));
    assert.deepEqual([results.false_result, results.empty_result, results.text_zero], [0, 0, '0']);
  }
});

test('writing an absent function local evaluates its value then stops at the write', () => {
  const original = compileProject(source);
  assert.deepEqual(original.errors, []);
  const project = original.project!;
  const fn = project.functions[0]!;
  const content = JSON.parse(fn.content);
  const write = content[0][0].statements[0][0];
  write.params[0] = `${fn.id}_missing`;
  write.params[1] = { id: 'random-value', type: 'calc_rand', params: [null, 1, null, 3] };
  fn.content = JSON.stringify(content);
  const rebuilt = compileProject(decompileProject(project as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never);
    let calls = 0;
    vm.ops.random = () => { calls++; return 1; };
    vm.start();
    for (let i = 0; i < 10 && !vm.errors.length; i++) vm.tick();
    assert.equal(calls, 1);
    assert.equal(vm.errors[0]!.blockType, 'set_func_variable');
    assert.equal(vm.errors[0]!.code, 'missing_variable');
    assert.equal(vm.variables.find(variable => variable.name === 'false_result')!.value, 'pending');
  }
});

test('function locals accessed by event scripts use the function defaults', async () => {
  const original = compileProject(`var before = 0
var after = 0
var invoked = 0
function f():
 var local = 8
 invoked = local
end
object "actor":
 when start do
  f()
 end
end`);
  assert.deepEqual(original.errors, []);
  const project = original.project!;
  const fn = project.functions[0]!;
  const id = fn.localVariables[0]!.id;
  const variableId = (name: string) => project.variables.find(variable => variable.name === name)!.id;
  const get = () => ({ id: 'read-local', type: 'get_func_variable', params: [id] });
  const script = JSON.parse(project.objects[0]!.script);
  script[0].splice(1, 0,
    { id: 'before', type: 'set_variable', params: [variableId('before'), get()] },
    { id: 'write', type: 'set_func_variable', params: [id, 77] },
    { id: 'after', type: 'set_variable', params: [variableId('after'), get()] });
  project.objects[0]!.script = JSON.stringify(script);
  const decompiled = decompileProject(project as never, [], { inline: true });
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, [], decompiled.source);
  for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never); vm.start();
    for (let i = 0; i < 10; i++) vm.tick();
    assert.deepEqual(vm.errors, []);
    const results = Object.fromEntries(vm.variables.map(variable => [variable.name, variable.value]));
    assert.deepEqual([results.before, results.after, results.invoked], [8, 77, 77], `kernel=${kernel}`);
    const restoredId = candidate.functions[0]!.localVariables[0]!.id;
    const stopped = vm.stop();
    for (let i = 0; i < 10 && vm.state === 'stopping'; i++) { vm.flushFunctionCalls(); await Promise.resolve(); }
    await stopped;
    assert.equal(vm.functionLocalDefaults[restoredId], 8);
  }
});
