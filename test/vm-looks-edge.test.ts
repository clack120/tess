import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

test('changing to the next or previous costume without a current costume stops the script', () => {
  for (const direction of ['next', 'prev']) {
    const b = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
    const vm = new Vm();
    vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [{ id: 'out', name: 'out', value: 0 }],
      objects: [{ id: 'o', name: 'o', scene: 's', objectType: 'sprite', entity: {}, sprite: { pictures: [], sounds: [] },
        script: [[b('when_run_button_click'), b('change_to_next_shape', [direction]), b('set_variable', ['out', 1])]] }] } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 0);
    assert.equal(vm.errors[0]?.blockType, 'change_to_next_shape');
  }
});

test('effect boundaries, reset and clone state survive a decompile round trip', async () => {
  const { compileProject } = await import('@entropy/compiler');
  const { decompileProject } = await import('@entropy/decompiler');
  const original = compileProject(`object "actor":
 when start do
  effect_brightness = 150
  effect_color = 10
  effect_alpha = 125
  effect_alpha += -50
 end
end`);
  assert.deepEqual(original.errors, []);
  const rebuilt = compileProject(decompileProject(original.project! as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const project of [original.project!, rebuilt.project!]) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(structuredClone(project) as never); vm.start(); vm.tick();
    const entity = vm.targets[0]!.entity;
    assert.deepEqual([entity.effect.brightness, entity.effect.hsv, entity.effect.alpha], [150, 10, 0.5]);
    const clone = vm.targets[0]!.addClone(entity);
    entity.resetFilter();
    assert.deepEqual([entity.effect.brightness, entity.effect.hsv, entity.effect.alpha], [0, 0, 1]);
    assert.deepEqual([clone.effect.brightness, clone.effect.hsv, clone.effect.alpha], [150, 10, 0.5]);
    assert.deepEqual(vm.errors, []);
  }
});
