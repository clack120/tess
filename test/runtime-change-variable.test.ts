import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm, cast } from '@entropy/vm';

// The original decimal-aware implementation, kept as the oracle for the integer fast path.
function reference(current: unknown, value: unknown): unknown {
  if (cast.isNumber(value) && cast.isNumber(current)) {
    const increment = cast.parseNumber(value) as string | number;
    let places = 0;
    for (const item of [increment, current as string | number]) {
      const text = String(item);
      const dot = text.indexOf('.');
      if (dot !== -1) places = Math.max(places, text.length - dot - 1);
    }
    return cast.addNum(Number(increment), Number(current)).toFixed(Math.min(places, 20));
  }
  return `${current}${value}`;
}

test('variable increments match the decimal-aware reference, including the integer fast path boundaries', () => {
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], objects: [], functions: [], messages: [],
    variables: [{ id: 'v', name: 'v', value: 0 }] } as never);
  const variable = vm.variables[0]!;
  const entity = { localVars: null } as never;
  const safe = Number.MAX_SAFE_INTEGER;
  const values: unknown[] = [
    0, -0, 1, -1, 2, 7, 10, 255, 1e5, -1e5, 123456789, safe, -safe, safe - 1, safe + 1, 2 ** 53, 2 ** 60, 1e20, 1e21, 1e22,
    0.5, -0.5, 0.1, 0.2, 1.25, 1e-7, 1.5e-7, 5e-324, Infinity, -Infinity, NaN, true, false, null, undefined,
    '', '0', '-0', '1', '-1', '007', '00', '-007', '12', '1e2', '1E2', '1e+2', '1e-2', '1.5e3', '9007199254740991',
    '9007199254740992', '-9007199254740991', '1e21', '1e400', '1.', '1.0', '1.50', '-1.50', '.5', '+1', ' 1', '1 ', '0x10',
    'abc', '1\n', 'Infinity', '٣',
  ];
  for (const current of values) {
    for (const increment of values) {
      if (increment === false) continue;
      variable.setValue(current as never);
      const expected = reference(current, increment);
      vm.ops.changeVariable(entity, 0, increment);
      assert.deepEqual(
        [typeof variable.getValue(), variable.getValue()],
        [typeof expected, expected],
        `${typeof current}:${String(current)} += ${typeof increment}:${String(increment)}`,
      );
    }
  }
});

test('repeated integer increments keep text results and reach the safe-integer edge exactly', () => {
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], objects: [], functions: [], messages: [],
    variables: [{ id: 'v', name: 'v', value: 0 }] } as never);
  const variable = vm.variables[0]!;
  const entity = { localVars: null } as never;
  vm.ops.changeVariable(entity, 0, 5);
  assert.equal(variable.getValue(), '5');
  vm.ops.changeVariable(entity, 0, -9);
  assert.equal(variable.getValue(), '-4');
  variable.setValue(String(Number.MAX_SAFE_INTEGER - 1));
  vm.ops.changeVariable(entity, 0, 1);
  assert.equal(variable.getValue(), '9007199254740991');
  vm.ops.changeVariable(entity, 0, 1);
  assert.equal(variable.getValue(), '9007199254740992');
});
