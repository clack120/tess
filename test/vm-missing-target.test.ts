import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

// Entry's getEntity returns no object and each block fails before continuing.
test('movement toward a missing object reports the block and stops its script', () => {
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  for (const [type, params] of [
    ['locate', ['missing']],
    ['locate_object_time', [0, 'missing']],
    ['locate_object_time', [1, 'missing']],
    ['see_angle_object', ['missing']],
  ] as Array<[string, unknown[]]>) {
    const vm = new Vm();
    vm.load({ scenes: [{ id: 'scene', name: 'scene' }], messages: [], functions: [],
      variables: [{ id: 'out', name: 'out', value: 0 }],
      objects: [{ id: 'object', name: 'object', scene: 'scene', entity: {}, script: [[
        b('start', 'when_run_button_click'), b('bad', type, params), b('after', 'set_variable', ['out', 42]),
      ]] }] } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 0, type);
    assert.equal(vm.errors[0]?.code, 'missing_object', type);
    assert.equal(vm.errors[0]?.blockType, type);
    assert.equal(vm.errors[0]?.blockId, 'bad');
  }
});

test('looking toward the same object remains a no-op', () => {
  const b = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [{ id: 'out', name: 'out', value: 0 }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[b('when_run_button_click'), b('see_angle_object', ['o']), b('set_variable', ['out', 1])]] }] } as never);
  vm.start(); vm.tick();
  assert.equal(vm.variables[0]!.value, 1);
  assert.deepEqual(vm.errors, []);
});

test('distance and touching a missing object stop the containing script', () => {
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  for (const type of ['distance_something', 'reach_something']) {
    const vm = new Vm();
    vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
      variables: [{ id: 'out', name: 'out', value: 0 }], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
        b('start', 'when_run_button_click'), b('set', 'set_variable', ['out', b('bad', type, [null, 'missing', null])]),
        b('after', 'set_variable', ['out', 42]),
      ]] }] } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 0, type);
    assert.equal(vm.errors[0]?.code, 'missing_object', type);
    assert.equal(vm.errors[0]?.blockType, type);
  }
});

test('reading a deleted object property stops the containing script', () => {
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  for (const property of ['x', 'y', 'rotation', 'direction', 'picture_index', 'size', 'picture_name']) {
    const vm = new Vm();
    vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
      variables: [{ id: 'out', name: 'out', value: 0 }], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
        b('start', 'when_run_button_click'),
        b('set', 'set_variable', ['out', b('bad', 'coordinate_object', [null, 'missing', null, property])]),
        b('after', 'set_variable', ['out', 42]),
      ]] }] } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 0, property);
    assert.equal(vm.errors[0]?.code, 'missing_object', property);
    assert.equal(vm.errors[0]?.blockType, 'coordinate_object', property);
    assert.equal(vm.errors[0]?.blockId, 'bad', property);
  }
});

test('object property reads preserve valid targets and unknown property fallback', () => {
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  const target = vm.targets[0]!;
  const entity = target.entity;
  entity.setX(12); entity.setY(-7); entity.setRotation(24); entity.setDirection(35);
  const picture = { id: 'p', name: 'costume', fileurl: '', dimension: { width: 1, height: 1 } };
  target.pictures = [picture]; entity.picture = picture;
  const values: Record<string, unknown> = {
    x: entity.x, y: entity.y, rotation: entity.rotation, direction: entity.direction,
    size: Number(entity.getSize().toFixed(1)), picture_index: 1, picture_name: 'costume',
  };
  for (const [property, expected] of Object.entries(values)) {
    assert.equal(vm.ops.objectProperty(entity, 'self', property), expected, `self ${property}`);
    assert.equal(vm.ops.objectProperty(entity, 'o', property), expected, `object ${property}`);
  }
  assert.equal(vm.ops.objectProperty(entity, 'o', 'invalid'), 0);
  assert.equal(vm.ops.objectProperty(entity, 'missing', 'invalid'), 0);
});
