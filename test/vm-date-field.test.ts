import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('date dropdown does not execute nested blocks and survives decompilation', () => {
  for (const field of ['INVALID', null, false, -1, { type: 'text', id: 'nested', params: ['YEAR'], statements: [] }]) {
    const compiled = compileProject('var out = 0\nobject "actor":\n when start:\n  out = now("year")\n end\nend');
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
    if (field && typeof field === 'object') assert.equal(typeof restored, 'object');
    else assert.equal(restored, field);
    for (const project of [original, rebuilt.project!]) for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(project as never);
      vm.ops.dateValue = unit => unit === 'YEAR' ? 2026 : 30;
      vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(vm.variables[0]!.value, 30);
    }
  }
});
