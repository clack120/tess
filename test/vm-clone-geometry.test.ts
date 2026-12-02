import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

test('clones snapshot rounded Entry geometry and use the current size as their reset baseline', () => {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never); vm.start();
  const target = vm.targets[0]!;
  const source = target.entity;
  source.setX(12.3456); source.setY(-4.5678);
  source.setRegX(1.2345); source.setRegY(-2.4567);
  source.setRotation(14.5678); source.setDirection(235.6789);
  source.setWidth(20.1234); source.setHeight(30.6789);
  source.setScaleX(2.5); source.setScaleY(-3.5);
  const clone = vm.addClone(target, source)!;
  assert.deepEqual([clone.x, clone.y, clone.regX, clone.regY, clone.rotation, clone.direction, clone.width, clone.height],
    [12.35, -4.57, 1.23, -2.46, 14.57, 235.68, 20.12, 30.68]);
  assert.deepEqual([clone.scaleX, clone.scaleY, clone.scaleOriginX, clone.scaleOriginY], [2.5, -3.5, 2.5, -3.5]);
  clone.setScaleX(7); clone.setScaleY(8); clone.resetSize();
  assert.deepEqual([clone.scaleX, clone.scaleY], [2.5, -3.5]);
  // Changing the picture keeps the rounded registration offset from the original centre.
  clone.setImage({ id: 'p', name: 'p', fileurl: '', dimension: { width: 40, height: 50 } });
  assert.deepEqual([clone.regX, clone.regY, clone.width, clone.height], [11.17, 7.199999999999999, 40, 50]);
  clone.setX(-0.004); clone.setDirection(359.999); clone.setRotation(359.999);
  clone.setScaleX(4.25); clone.setScaleY(-0.5);
  const descendant = vm.addClone(target, clone)!;
  assert.ok(Object.is(descendant.x, -0));
  assert.deepEqual([descendant.rotation, descendant.direction, descendant.scaleOriginX, descendant.scaleOriginY], [0, 0, 4.25, -0.5]);
  descendant.setScaleX(1); descendant.setScaleY(1); descendant.resetSize();
  assert.deepEqual([descendant.scaleX, descendant.scaleY], [4.25, -0.5]);
  vm.stop();
});
