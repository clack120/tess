import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

test('legacy comparisons use string equality and parseFloat numeric ordering with or without kernel', () => {
  for (const [type, left, right, expected] of [
    ['boolean_equal', '01', '1', false],
    ['boolean_equal', '1', '1', true],
    ['boolean_bigger', '10x', '2', true],
    ['boolean_smaller', 'bad', '2', true],
  ] as const) {
    const result = compileProject(`var output = 0
function f() do
 stop
 return 1 == 2
end
object "actor":
 when start do
  output = f()
 end
end`);
    assert.deepEqual(result.errors, []);
    const fn = result.project!.functions[0]!;
    const content = JSON.parse(fn.content as string);
    content[0][0].params[3] = { type, params: [{ type: 'text', params: [left] }, null, { type: 'text', params: [right] }] };
    fn.content = JSON.stringify(content);
    for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(structuredClone(result.project) as never); vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(vm.variables[0]!.value, expected, `${type} ${left}, ${right}, kernel=${kernel}`);
      if (kernel) assert.ok(vm.kernel!.stats.runs > 0);
    }
  }
});

test('legacy and/or return Entry boolean-slot values and preserve numeric strings', () => {
  for (const [type, left, right, expected] of [
    ['boolean_and', '0', '2', 0],
    ['boolean_and', '1', '2', 2],
    ['boolean_or', '0', '2', 2],
    ['boolean_or', 'bad', '0', true],
  ] as const) {
    const result = compileProject(`var output = 0
function f() do
 stop
 return 1 == 2
end
object "actor":
 when start do
  output = f()
 end
end`);
    const fn = result.project!.functions[0]!;
    const content = JSON.parse(fn.content as string);
    content[0][0].params[3] = { type, params: [{ type: 'text', params: [left] }, null, { type: 'text', params: [right] }] };
    fn.content = JSON.stringify(content);
    for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(structuredClone(result.project) as never); vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(vm.variables[0]!.value, expected, `${type} ${left}, ${right}, kernel=${kernel}`);
    }
  }
});

test('legacy arithmetic uses JS number-slot coercion and unrounded arithmetic', () => {
  for (const [type, left, right, expected] of [
    ['calc_plus', '10x', '2', 12],
    ['calc_plus', '0.1', '0.2', 0.1 + 0.2],
    ['calc_minus', '0.3', '0.1', 0.3 - 0.1],
    ['calc_times', '0.2', '0.1', 0.2 * 0.1],
    ['calc_divide', '1', '3', 1 / 3],
  ] as const) {
    const result = compileProject(`var output = 0
function f() do
 stop
 return 1 == 2
end
object "actor":
 when start do
  output = f()
 end
end`);
    const fn = result.project!.functions[0]!;
    const content = JSON.parse(fn.content as string);
    content[0][0].params[3] = { type, params: [{ type: 'text', params: [left] }, null, { type: 'text', params: [right] }] };
    fn.content = JSON.stringify(content);
    for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(structuredClone(result.project) as never); vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.equal(vm.variables[0]!.value, expected, `${type} ${left}, ${right}, kernel=${kernel}`);
      if (kernel) assert.ok(vm.kernel!.stats.runs > 0);
    }
  }
});
