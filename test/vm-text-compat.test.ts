import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';

test('underline and strike preserve text box height while font effects remeasure it', () => {
  const result = compileProject('text "t":\n text_content = "hello"\nend');
  const vm = new Vm({ renderer: null, audio: null });
  vm.renderer = { addEntity() {}, removeEntity() {}, flush() {},
    measureTextBox: () => ({ width: 80, height: 30 }) } as never;
  vm.load(result.project as never);
  const entity = vm.targets[0]!.entity;
  entity.height = 15;
  vm.ops.textEffect(entity, 'underLine', 'on');
  assert.equal(entity.width, 80);
  assert.equal(entity.height, 15);
  vm.ops.textEffect(entity, 'strike', 'on');
  assert.equal(entity.height, 15);
  vm.ops.textEffect(entity, 'fontBold', 'on');
  assert.equal(entity.height, 30);
});

test('fractional character positions return undefined, including when used as text', () => {
  const block = (id: string, type: string, params: unknown[]) => ({ id, type, params, statements: [] });
  const character = block('char', 'char_at', [null, 'abc', null, 1.5]);
  const length = block('length', 'length_of_string', [null, character]);
  const script = [[block('start', 'when_run_button_click', []), block('set', 'set_variable', ['out', length])]];
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 'scene' }], variables: [{ id: 'out', name: 'out', value: 0 }],
    objects: [{ id: 'o', name: 'actor', scene: 's', script: JSON.stringify(script), entity: {} }],
    functions: [], messages: [] } as never);
  assert.equal(vm.ops.charAt('abc', 1.5), undefined);
  vm.start(); vm.tick();
  assert.equal(vm.variables[0]!.value, 9);
  assert.equal(vm.errors.length, 0);
});
