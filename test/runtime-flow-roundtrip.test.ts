import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('default and unknown repeat options retain their Entry behavior through a source round trip', () => {
  for (const [option, expected] of [[null, 1], ['until', 1], ['while', 0], ['invalid', 0], [false, 0]] as const) {
    const original = compileProject(`var out = 0
object "actor":
 when start do
  until false:
   out = 1
   break
  end
 end
end`);
    assert.deepEqual(original.errors, []);
    const project = original.project!;
    const script = JSON.parse(project.objects[0]!.script);
    script[0][1].params[1] = option;
    project.objects[0]!.script = JSON.stringify(script);
    const rebuilt = compileProject(decompileProject(project as never, [], { inline: true }).source);
    assert.deepEqual(rebuilt.errors, []);
    for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(candidate as never); vm.start();
      for (let i = 0; i < 5; i++) vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(Number(vm.variables.find(v => v.name === 'out')!.value), expected, String(option));
    }
  }
});

test('default stop target stops all scripts and survives a source round trip', () => {
  const original = compileProject(`var out = 0
object "actor":
 when start do
  stop all
  out = "A"
 end
 when start do
  out = "B"
 end
end`);
  assert.deepEqual(original.errors, []);
  const project = original.project!;
  const script = JSON.parse(project.objects[0]!.script);
  script[0][1].params[0] = null;
  project.objects[0]!.script = JSON.stringify(script);
  const rebuilt = compileProject(decompileProject(project as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never); vm.start(); vm.tick(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(Number(vm.variables.find(v => v.name === 'out')!.value), 0);
  }
});

test('invalid stop targets keep both scripts running after a source round trip', () => {
  for (const option of ['invalid', '__proto__', false, -3]) {
    const original = compileProject(`var after = 0
var other = 0
object "actor":
 when start do
  stop all
  after = 1
 end
 when start do
  other = 1
 end
end`);
    assert.deepEqual(original.errors, []);
    const project = original.project!;
    const script = JSON.parse(project.objects[0]!.script);
    script[0][1].params[0] = option;
    project.objects[0]!.script = JSON.stringify(script);
    const rebuilt = compileProject(decompileProject(project as never, [], { inline: true }).source);
    assert.deepEqual(rebuilt.errors, []);
    for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(candidate as never); vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(Number(vm.variables.find(v => v.name === 'after')!.value), 1);
      assert.equal(Number(vm.variables.find(v => v.name === 'other')!.value), 1);
    }
  }
});
