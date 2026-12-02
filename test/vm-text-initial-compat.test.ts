import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('Entry text boxes load entity text, object text, then name by truthiness', () => {
  // Expected results are from the EntryJS player in Chromium.
  const cases = [
    { name: 'nameA', text: 'outer', entityText: 'inner', expected: 'inner' },
    { name: 'nameB', text: 'outer', entityText: '', expected: 'outer' },
    { name: 'nameC', text: '', entityText: 'inner', expected: 'inner' },
    { name: 'nameD', text: '', entityText: '', expected: 'nameD' },
    { name: 'nameE', text: undefined, entityText: undefined, expected: 'nameE' },
    { name: 'nameF', text: 'outer', entityText: ' ', expected: ' ' },
    { name: 'nameG', text: 0, entityText: 0, expected: 'nameG' },
  ];
  const source = cases.map(({ name }) => `object "${name}":\n when start do\n end\nend`).join('\n');
  const compiled = compileProject(source);
  assert.deepEqual(compiled.errors, []);
  const project = compiled.project!;
  for (const [i, sample] of cases.entries()) {
    const object = project.objects[i]! as any;
    object.objectType = 'textBox';
    object.text = sample.text;
    object.entity.text = sample.entityText;
  }
  const roundTrip = compileProject(decompileProject(project as never, [], { inline: true }).source);
  assert.deepEqual(roundTrip.errors, []);
  for (const candidate of [project, roundTrip.project!]) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(structuredClone(candidate) as never);
    assert.deepEqual(vm.targets.map(target => target.entity.text), cases.map(sample => sample.expected));
  }
});
