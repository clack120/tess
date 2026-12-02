import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('list option dropdown defaults and non-string values survive execution and round trips', () => {
  for (const [option, expected] of [[null, 'FIRST'], ['FIRST', 'FIRST'], ['LAST', 'LAST'],
    ['RANDOM', 'RANDOM'], ['INVALID', 'INVALID'], ['', ''], [false, false], [3, 3], [-2, -2]] as const) {
    const original = compileProject('var result = 0\nobject "actor":\n when start do\n result = 0\n end\nend');
    assert.deepEqual(original.errors, []);
    const project = original.project!;
    const script = JSON.parse(project.objects[0]!.script);
    script[0][1].params[1] = { id: 'option', type: 'options_for_list', params: [option] };
    project.objects[0]!.script = JSON.stringify(script);
    const decompiled = decompileProject(project as never, [], { inline: true });
    assert.deepEqual(decompiled.warnings, []);
    const rebuilt = compileProject(decompiled.source);
    assert.deepEqual(rebuilt.errors, []);
    for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(candidate as never); vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(vm.variables.find(variable => variable.name === 'result')!.value, expected, String(option));
    }
  }
});
