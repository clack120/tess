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

test('text box clones fall back to object text and remeasure like Entry', () => {
  const compiled = compileProject('object "named":\n when start do\n end\nend\nobject "fallback":\n when start do\n end\nend');
  assert.deepEqual(compiled.errors, []);
  const [named, fallback] = compiled.project!.objects as any[];
  named.objectType = fallback.objectType = 'textBox';
  named.text = 'original'; named.entity.text = 'initial';
  fallback.text = ''; fallback.entity.text = 'initial';
  const vm = new Vm({ renderer: null, audio: null });
  vm.measureTextBox = entity => ({ width: entity.text.length * 10, height: 20 });
  vm.load(compiled.project as never); vm.start();
  const target = vm.targets[0]!;
  target.entity.setText('');
  const clone = vm.addClone(target, target.entity)!;
  assert.equal(clone.text, 'original');
  assert.equal(clone.width, 80);
  clone.setText('');
  const nested = vm.addClone(target, clone)!;
  assert.equal(nested.text, 'original');
  assert.equal(nested.width, 80);
  target.entity.setText(' ');
  const whitespace = vm.addClone(target, target.entity)!;
  assert.equal(whitespace.text, ' ');
  assert.equal(whitespace.width, 10);
  const empty = vm.targets[1]!;
  empty.entity.setText('');
  const nameFallback = vm.addClone(empty, empty.entity)!;
  assert.equal(nameFallback.text, 'fallback');
  assert.equal(nameFallback.width, 80);
  vm.stop();
});
