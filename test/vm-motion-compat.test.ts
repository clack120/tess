import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm, cast } from '@entropy/vm';

const block = (type: string, params: unknown[] = []) => ({ id: `motion-${type}`, type, params, statements: [] });

test('fractional direction and rotation retain Entry mathjs modulo precision', () => {
  const compiled = compileProject('object "a":\n when start do\n end\nend');
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(compiled.project as never);
  const entity = vm.targets[0]!.entity;
  // Values measured using Entry's setDirection and setRotation in Chromium.
  for (const [input, expected] of [[1e-14, 1e-14], [-1e-14, 360],
    [359.99999999999994, 359.99999999999994], [720.123456789, 0.123456789],
    [1e-30, 1e-30], [1e-31, 1e-31], [1e-61, 1e-61], [1e-62, 0]] as const) {
    entity.setDirection(input);
    entity.setRotation(input);
    assert.equal(entity.direction, expected, `direction ${input}`);
    assert.equal(entity.rotation, expected, `rotation ${input}`);
  }
  assert.equal(cast.mod(-5.3295272e-47, -3.8039141e-39), -5.329527220278384e-47);
  assert.ok(Object.is(cast.mod(-0, 360), 0));
});

test('movement and fractional direction survive decompilation and recompilation', () => {
  const compiled = compileProject('object "a":\n when start do\n end\nend');
  const work = compiled.project!;
  work.objects[0]!.script = JSON.stringify([[
    block('when_run_button_click'), block('locate_xy', [1, 2]),
    block('move_to_angle', [90, 10]), block('direction_absolute', ['0.00000000000001']),
  ]]);
  const decompiled = decompileProject(work as never, [], { inline: true });
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, []);
  for (const project of [work, rebuilt.project!]) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(structuredClone(project) as never); vm.start(); vm.tick();
    const entity = vm.targets[0]!.entity;
    assert.equal(entity.x, 11);
    assert.equal(entity.y, 2);
    assert.equal(entity.direction, 1e-14);
    assert.deepEqual(vm.errors, []);
  }
});

test('timed motion uses the original target position while another thread moves both objects', () => {
  const compiled = compileProject('object "a":\n when start do\n end\nend\nobject "b":\n when start do\n end\nend');
  const work = compiled.project!;
  work.objects[0]!.script = JSON.stringify([
    [block('when_run_button_click'), block('locate_object_time', [0.2, work.objects[1]!.id])],
    [block('when_run_button_click'), block('move_x', [10])],
  ]);
  work.objects[1]!.entity!.x = 60;
  work.objects[1]!.script = JSON.stringify([[
    block('when_run_button_click'), block('wait_second', [0.05]), block('locate_x', [120]),
  ]]);
  const decompiled = decompileProject(work as never, [], { inline: true });
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, []);
  for (const project of [work, rebuilt.project!]) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(structuredClone(project) as never); vm.start();
    for (let i = 0; i < 30; i++) vm.tick();
    assert.equal(vm.targets[0]!.entity.x, 70);
    assert.equal(vm.targets[1]!.entity.x, 120);
    assert.deepEqual(vm.errors, []);
  }
});
