import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('type dropdown retains malformed nested fields without executing them', () => {
  const compiled = compileProject('var out = 1\nobject "actor":\n when start:\n  out = is_english("abc")\n end\nend');
  assert.deepEqual(compiled.errors, []);
  const original = compiled.project!;
  const script = JSON.parse(original.objects[0]!.script);
  script[0][1].params[1].params[2] = { type: 'text', id: 'nested', params: ['en'], statements: [] };
  original.objects[0]!.script = JSON.stringify(script);
  const decoded = decompileProject(original as never, [], { inline: true });
  assert.deepEqual(decoded.warnings, []);
  const rebuilt = compileProject(decoded.source);
  assert.deepEqual(rebuilt.errors, []);
  for (const project of [original, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(project as never); vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.variables[0]!.value, false);
  }
});
