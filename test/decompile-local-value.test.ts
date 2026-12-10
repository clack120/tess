import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('a local-variable write in a value slot executes and survives source roundtrip', () => {
  const source = 'var out = 0\nvar after = 0\nfunction foo():\n var n = 0\n out = set_local_value(n, "5") + 1\n after = n\nend\nobject "cat":\n when start:\n  foo()\n end\nend\n';
  const first = compileProject(source);
  assert.deepEqual(first.errors, []);
  const decompiled = decompileProject(first.project as never, [], { inline: true });
  assert.match(decompiled.source, /set_local_value\(n, "5"\)/);
  assert.ok(!decompiled.diagnostics.some(d => d.blockType === 'set_func_variable'));
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, []);
  const vm = new Vm(); vm.load(rebuilt.project as never); vm.start();
  for (let i = 0; i < 20; i++) vm.tick();
  assert.ok(Number.isNaN(vm.variables.find(v => v.name === 'out')!.value));
  assert.equal(vm.variables.find(v => v.name === 'after')!.value, '5');
  assert.deepEqual(vm.errors, []);
  assert.equal(vm.unknownBlocks.size, 0);
});
