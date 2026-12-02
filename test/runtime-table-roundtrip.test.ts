import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('table count preserves unusual and computed properties across decompilation', () => {
  for (const [property, expected] of [
    ['INVALID', 0], [null, 0], [false, 0], [-3, 0],
    [{ id: 'computed-property', type: 'combine_something', params: [null, 'C', null, 'OL'] }, 2],
  ] as const) {
    const original = compileProject(`var result = -1
table scores:
  columns "X", "Y"
  row 3, 77
end
object "actor":
  when start do
    result = row_count(scores)
  end
end`);
    assert.deepEqual(original.errors, []);
    const project = original.project!;
    const script = JSON.parse(project.objects[0]!.script);
    script[0][1].params[1].params[1] = property;
    project.objects[0]!.script = JSON.stringify(script);
    const decompiled = decompileProject(project as never, [], { inline: true });
    assert.deepEqual(decompiled.warnings, []);
    const rebuilt = compileProject(decompiled.source);
    assert.deepEqual(rebuilt.errors, []);
    for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(candidate as never); vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(vm.variables.find(variable => variable.name === 'result')!.value, expected);
    }
    const restored = JSON.parse(rebuilt.project!.objects[0]!.script)[0][1].params[1].params[1];
    if (property === null || typeof property !== 'object') assert.equal(restored, property);
    else assert.equal(restored.type, property.type);
  }
});

test('table edit blocks retain unusual and computed selectors across decompilation', async () => {
  for (const type of ['append_row_to_table', 'insert_row_to_table', 'delete_row_from_table']) {
    for (const property of ['INVALID', null, false, -3,
      { id: 'dynamic', type: 'combine_something', params: [null, 'R', null, 'OW'] }]) {
      const original = compileProject(`table scores:
  columns "X", "Y"
  row 3, 77
end
object "actor":
  when start do
    in scores add row
  end
end`);
      assert.deepEqual(original.errors, []);
      const project = original.project!;
      const script = JSON.parse(project.objects[0]!.script);
      const block = script[0][1];
      block.type = type;
      block.params = type === 'append_row_to_table'
        ? [project.tables[0]!.id, property] : [project.tables[0]!.id, 1, property];
      project.objects[0]!.script = JSON.stringify(script);
      const decompiled = decompileProject(project as never, [], { inline: true });
      assert.deepEqual(decompiled.warnings, []);
      const rebuilt = compileProject(decompiled.source);
      assert.deepEqual(rebuilt.errors, [], decompiled.source);
      const states = [];
      for (const candidate of [project, rebuilt.project!]) {
        const vm = new Vm({ renderer: null, audio: null });
        vm.load(candidate as never); vm.start();
        for (let tick = 0; tick < 5; tick++) { vm.tick(); await Promise.resolve(); }
        assert.deepEqual(vm.errors, []);
        states.push([vm.tables[0]!.fields, vm.tables[0]!.rows]);
      }
      assert.deepEqual(states[1], states[0], `${type}, ${JSON.stringify(property)}`);
      const restored = JSON.parse(rebuilt.project!.objects[0]!.script)[0][1].params[type === 'append_row_to_table' ? 1 : 2];
      if (property === null || typeof property !== 'object') assert.equal(restored, property);
      else assert.equal(restored.type, property.type);
    }
  }
});

test('table aggregation preserves unknown and block-valued calculation fields', () => {
  for (const calculation of ['INVALID', null, false, -3,
    { id: 'calculation', type: 'text', params: ['SUM'] },
    { id: 'calculation-random', type: 'calc_rand', params: [null, 1, null, 3] }]) {
    const original = compileProject(`var result = -1
table scores:
  columns "X"
  row 3
end
object "actor":
  when start do
    result = sum(scores, 1)
  end
end`);
    assert.deepEqual(original.errors, []);
    const project = original.project!;
    const script = JSON.parse(project.objects[0]!.script);
    script[0][1].params[1].params[2] = calculation;
    project.objects[0]!.script = JSON.stringify(script);
    const decompiled = decompileProject(project as never, [], { inline: true });
    assert.deepEqual(decompiled.warnings, []);
    const rebuilt = compileProject(decompiled.source);
    assert.deepEqual(rebuilt.errors, [], decompiled.source);
    for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(candidate as never);
      let calls = 0;
      vm.ops.random = () => { calls++; return 1; };
      vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(vm.variables.find(variable => variable.name === 'result')!.value, 0);
      assert.equal(calls, typeof calculation === 'object' && calculation?.type === 'calc_rand' ? 1 : 0);
    }
  }
});
