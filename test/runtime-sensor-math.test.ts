import assert from 'node:assert/strict';
import test from 'node:test';
import { Vm } from '@entropy/vm';

const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });

function evaluate(reporters: ReturnType<typeof block>[]) {
  const script = [[block('when_run_button_click'), ...reporters.map((value, index) =>
    block('set_variable', [String(index), value]))]];
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({
    scenes: [{ id: 's', name: 'Scene' }],
    variables: reporters.map((_, index) => ({ id: String(index), name: String(index), value: 0 })),
    objects: [{ id: 'o', name: 'Object', scene: 's', script: JSON.stringify(script), entity: {} }],
    functions: [], messages: [],
  } as never);
  vm.start();
  vm.tick();
  return vm;
}

test('NEO sensor comparisons work without hardware', () => {
  const vm = evaluate([
    block('neo_sensor_between', ['1', '<=', '1.5 px', '<', '3']),
    block('neo_lite_sensor_between', [3, '>=', 2, '=', 2]),
    block('neo_sensor_between', [1, null, 1, null, 3]),
    block('neo_lite_sensor_between', [1, null, 2, null, 3]),
    block('neo_sensor_compare', ['word', '=', 0]),
    block('neo_lite_sensor_compare', [4, 'invalid', 2]),
    block('neo_sensor_between', [1, { type: 'missing_block', params: [] }, 2, '<', 3]),
  ]);
  assert.deepEqual(vm.errors, []);
  assert.deepEqual(vm.variables.map(({ value }) => value), [true, true, false, true, true, false, false]);
});

test('number mapping uses the native rounding rules of each hardware block', () => {
  const vm = evaluate([
    block('neo_lite_sensor_convert', [5, 10, 0, 100, 0]),
    block('neo_sensor_convert', [5, 0, 10, -2, -1]),
    block('KrcGetAnalogMapping', [11, 0, 10, -2, 5]),
    block('LineCodingGetAnalogMapping', [-1, 0, 10, -2, 5]),
    block('ssboard_nano_get_analog_mapping', [4, 0, 10, 0, 100]),
    block('orange_get_analog_value_map', ['1', 0, 3, '0.0', '1.0']),
    block('orange_get_analog_value_map', ['1', 0, 3, '0', '1']),
    block('neo_lite_sensor_convert', [5, 5, 5, 0, 100]),
  ]);
  assert.deepEqual(vm.errors, []);
  assert.deepEqual(vm.variables.map(({ value }) => value), [50, -1, 5, -2, 40, 0.33, 0, NaN]);
});
