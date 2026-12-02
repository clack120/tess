import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

function setup(stacks: (id: string) => object[][], kernel: boolean) {
  const compiled = compileProject('var out = 0\nobject "actor":\n when start:\n end\nend');
  assert.deepEqual(compiled.errors, []);
  const project = compiled.project!;
  project.objects[0]!.script = JSON.stringify(stacks(project.variables[0]!.id));
  const vm = new Vm({ renderer: null, audio: null, kernel });
  vm.load(project as never);
  vm.start();
  return vm;
}
let nextId = 0;
const block = (type: string, params: unknown[] = []) => ({ type, id: `clone-test-${++nextId}`, params, statements: [] });

test('removing all clones stops the clone script immediately but lets the original continue', () => {
  for (const kernel of [false, true]) {
    const vm = setup(id => [
      [block('when_run_button_click'), block('create_clone', ['self'])],
      [block('when_clone_start'), block('remove_all_clones'), block('set_variable', [id, 42])],
    ], kernel);
    vm.tick(); vm.tick();
    assert.equal(vm.targets[0]!.clones.length, 0);
    assert.equal(Number(vm.variables[0]!.value), 0);
    assert.equal(vm.errors.length, 0);

    const original = setup(id => [[block('when_run_button_click'), block('remove_all_clones'), block('set_variable', [id, 42])]], kernel);
    original.tick();
    assert.equal(Number(original.variables[0]!.value), 42);
  }
});

test('cloning a missing target reports the block error and stops the script', () => {
  for (const kernel of [false, true]) {
    const vm = setup(id => [[block('when_run_button_click'), block('create_clone', ['missing']), block('set_variable', [id, 42])]], kernel);
    vm.tick();
    assert.equal(Number(vm.variables[0]!.value), 0);
    assert.equal(vm.errors.length, 1);
    assert.equal(vm.errors[0]!.blockType, 'create_clone');
    assert.equal(vm.errors[0]!.code, 'missing_object');
  }
});
