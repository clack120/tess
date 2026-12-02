import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

function setup() {
  const project = compileProject('text "actor":\n when start do\n end\nend').project!;
  let size = { width: 100, height: 50 };
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never);
  vm.measureTextBox = () => size;
  const entity = vm.targets[0]!.entity;
  entity.setText('same');
  entity.dirty = false;
  return { vm, entity, setSize: (value: typeof size) => { size = value; } };
}

test('repeated text keeps cached pixels unless font measurement changes', () => {
  const { entity, setSize } = setup();
  const version = entity.version;
  entity.setText('same');
  assert.equal(entity.dirty, false);
  assert.equal(entity.version, version);
  setSize({ width: 120, height: 80 });
  entity.setText('same');
  assert.equal(entity.dirty, true);
  assert.equal(entity.width, 120);
  assert.equal(entity.version, version + 1);
  entity.dirty = false;
  entity.setText('different');
  assert.equal(entity.dirty, true);
});

test('repeated text effects still remeasure and invalidate changed metrics', () => {
  const { vm, entity, setSize } = setup();
  vm.ops.textEffect(entity, 'fontBold', 'on');
  entity.dirty = false;
  const version = entity.version;
  vm.ops.textEffect(entity, 'fontBold', 'on');
  assert.equal(entity.dirty, false);
  assert.equal(entity.version, version);
  setSize({ width: 110, height: 60 });
  vm.ops.textEffect(entity, 'fontBold', 'on');
  assert.equal(entity.dirty, true);
  assert.deepEqual([entity.width, entity.height], [110, 60]);
  entity.dirty = false;
  vm.ops.textEffect(entity, 'fontBold', 'off');
  assert.equal(entity.dirty, true);
});

test('text updates request width only while font changes request both dimensions', () => {
  const { vm, entity } = setup();
  const requests: boolean[] = [];
  vm.renderer = { addEntity() {}, removeEntity() {}, flush() {},
    measureTextBox(_entity: unknown, withHeight = true) {
      requests.push(withHeight);
      return { width: 120, height: 80 };
    } } as never;
  delete (vm as unknown as { measureTextBox?: unknown }).measureTextBox;
  entity.height = 50;
  entity.setText('updated');
  assert.deepEqual(requests, [false]);
  assert.deepEqual([entity.width, entity.height], [120, 50]);
  entity.measure();
  assert.deepEqual(requests, [false, true]);
  assert.deepEqual([entity.width, entity.height], [120, 80]);
});
