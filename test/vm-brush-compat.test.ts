import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';
import { strokeWidth } from '../packages/vm/src/runtime/model.ts';

function setup() {
  const result = compileProject('object "actor":\n when start do\n end\nend');
  assert.deepEqual(result.errors, []);
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(result.project as never);
  return { vm, entity: vm.targets[0]!.entity };
}

test('erasing an active pen clears its current point and the first movement starts a new path', () => {
  const { vm, entity } = setup();
  vm.ops.startDrawing(entity);
  vm.ops.moveX(entity, 30);
  vm.ops.eraseAll(entity);
  assert.equal(entity.brush!.stop, false);
  assert.deepEqual(entity.brush!.path, []);
  vm.ops.moveX(entity, 30);
  assert.deepEqual(entity.brush!.path, [60, 0]);
  vm.ops.moveX(entity, 30);
  assert.deepEqual(entity.brush!.path, [60, 0, 90, 0]);
});

test('erasing an active fill disables its fill until a fill-setting block starts it again', () => {
  const { vm, entity } = setup();
  vm.ops.startFill(entity); vm.ops.moveX(entity, 30); vm.ops.eraseAll(entity);
  assert.equal(entity.paint!.stop, false);
  assert.equal(entity.paint!.fill, false);
  vm.ops.moveX(entity, 30); vm.ops.moveY(entity, 10);
  vm.ops.setFillColor(entity, '#00ff00');
  assert.equal(entity.paint!.strokes.length, 0);
  assert.equal(entity.paint!.fill, true);
  vm.ops.moveX(entity, 10); vm.ops.stopFill(entity);
  assert.equal(entity.paint!.strokes.length, 1);
  assert.equal(entity.paint!.strokes[0]!.color, '#00ff00');
});

test('clone pen style remains independent and pen operations survive a decompile round trip', () => {
  const compiled = compileProject(`object "actor":
 when start do
  start draw
  draw_color = #00ff00
  draw_width = 3
  forward 10 at 90
  stop draw
 end
end`);
  assert.deepEqual(compiled.errors, []);
  const rebuilt = compileProject(decompileProject(compiled.project! as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const work of [compiled.project!, rebuilt.project!]) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(structuredClone(work) as never); vm.start(); vm.tick();
    const entity = vm.targets[0]!.entity;
    assert.equal(entity.brush!.color, '#00ff00');
    assert.equal(entity.brush!.thickness, 3);
    assert.equal(entity.brush!.stop, true);
    assert.deepEqual(entity.brush!.strokes.at(-1)!.points, [0, 0, 10, 0]);
    const clone = vm.targets[0]!.addClone(entity);
    assert.deepEqual(clone.brush!.path, []);
    vm.ops.moveX(clone, 30);
    assert.deepEqual(clone.brush!.path, [], 'stopped clone does not draw');
    vm.ops.startDrawing(clone);
    vm.ops.setThickness(clone, 8);
    assert.equal(entity.brush!.thickness, 3);
    assert.equal(clone.brush!.thickness, 8);
  }
});

test('a clone inherits an active pen but begins its own path at the first movement', () => {
  const { vm, entity } = setup();
  vm.ops.startDrawing(entity); vm.ops.moveX(entity, 30);
  const clone = vm.targets[0]!.addClone(entity);
  assert.equal(clone.brush!.stop, false);
  assert.deepEqual(clone.brush!.path, []);
  vm.ops.moveX(clone, 30);
  assert.deepEqual(clone.brush!.path, [60, 0]);
  vm.ops.moveX(clone, 30);
  assert.deepEqual(clone.brush!.path, [60, 0, 90, 0]);
  assert.deepEqual(entity.brush!.path, [0, 0, 30, 0]);
});

test('a pen width canvas refuses draws at the width of the piece before it', () => {
  const { vm, entity } = setup();
  vm.ops.setThickness(entity, 6);
  vm.ops.startDrawing(entity);
  vm.ops.moveX(entity, 20);
  vm.ops.setThickness(entity, -5);
  vm.ops.moveX(entity, 20);
  assert.equal(entity.brush!.thickness, -5, 'the block still stores what the work asked for');
  assert.equal(strokeWidth(entity.brush!), 6);
  vm.ops.eraseAll(entity);
  assert.equal(strokeWidth(entity.brush!), 1, 'a new shape starts at the canvas default');
});
