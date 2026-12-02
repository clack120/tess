import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('default text effect enables strike and survives a source round trip', () => {
  const original = compileProject('text "actor":\n when start do\n  text_strikethrough = true\n end\nend');
  assert.deepEqual(original.errors, []);
  const project = original.project!;
  const script = JSON.parse(project.objects[0]!.script);
  script[0][1].params = [null, null];
  project.objects[0]!.script = JSON.stringify(script);
  const rebuilt = compileProject(decompileProject(project as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never); vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.targets[0]!.entity.strike, true);
  }
});

test('text effects do not change sprite font flags', () => {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  project.objects[0]!.script = JSON.stringify([[{ id: 'start', type: 'when_run_button_click' },
    { id: 'effect', type: 'text_change_effect', params: ['fontBold', 'on'] }]]);
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never); vm.start(); vm.tick();
  assert.deepEqual(vm.errors, []);
  assert.equal(vm.targets[0]!.entity.fontBold, false);
});

test('repeating the same text colors does not invalidate an unchanged view', () => {
  const project = compileProject('text "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never);
  const entity = vm.targets[0]!.entity;
  vm.ops.textColor(entity, '123456');
  vm.ops.textBgColor(entity, 'abcdef');
  entity.dirty = false;
  const version = entity.version;
  vm.ops.textColor(entity, '#123456');
  vm.ops.textBgColor(entity, '#abcdef');
  assert.equal(entity.dirty, false);
  assert.equal(entity.version, version);
  vm.ops.textColor(entity, '654321');
  assert.equal(entity.dirty, true);
  assert.equal(entity.colour, '#654321');
});
