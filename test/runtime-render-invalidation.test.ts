import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

function entityVm() {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never);
  return { vm, entity: vm.targets[0]!.entity };
}

test('unchanged costume selection does not invalidate pixels, but dimension changes do', () => {
  const { entity } = entityVm();
  const picture = { id: 'picture', dimension: { width: 10, height: 20 } };
  entity.picture = picture as never;
  entity.width = 10; entity.height = 20; entity.regX = 5; entity.regY = 10;
  entity.dirty = false;
  const version = entity.version;
  entity.setImage(picture as never);
  assert.equal(entity.dirty, false);
  assert.equal(entity.version, version);
  picture.dimension.width = 14;
  entity.setImage(picture as never);
  assert.equal(entity.dirty, true);
  assert.deepEqual([entity.width, entity.height, entity.regX, entity.regY], [14, 20, 7, 10]);
});

test('unchanged effects do not invalidate pixels while actual changes and alpha clamps do', () => {
  const { vm, entity } = entityVm();
  vm.ops.setEffect(entity, 'brightness', 5);
  entity.dirty = false;
  const version = entity.version;
  vm.ops.setEffect(entity, 'brightness', 5);
  vm.ops.addEffect(entity, 'color', 0);
  assert.equal(entity.dirty, false);
  assert.equal(entity.version, version);
  vm.ops.setEffect(entity, 'brightness', 6);
  assert.equal(entity.dirty, true);
  entity.dirty = false;
  vm.ops.setEffect(entity, 'transparency', -100);
  assert.equal(entity.effect.alpha, 1, 'a clamped no-op must still store the clamped value');
  assert.equal(entity.dirty, false);
  vm.ops.setEffect(entity, 'transparency', 100);
  assert.equal(entity.effect.alpha, 0);
  assert.equal(entity.dirty, true);
  entity.dirty = false;
  vm.ops.setEffect(entity, 'transparency', 200);
  assert.equal(entity.effect.alpha, 0);
  assert.equal(entity.dirty, false);
  vm.ops.addEffect(entity, 'transparency', 50);
  assert.equal(entity.effect.alpha, 0);
  assert.equal(entity.dirty, false);
  entity.dirty = false;
  entity.effect.alpha = 2;
  vm.ops.setEffect(entity, 'invalid', 0);
  assert.equal(entity.effect.alpha, 1);
  assert.equal(entity.dirty, true);
});
