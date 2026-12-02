import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm, cast } from '@entropy/vm';

test('decimal operations preserve Entry BigNumber results at binary rounding boundaries', () => {
  // Expected values were checked against Entry 4.0.26's bundled BigNumber.
  assert.equal(cast.addNum(9.7724418, 6.1954655e-15), 9.772441800000006);
  assert.equal(cast.subNum(2.2680397e-11, -0.0065080233), 0.006508023322680397);
  assert.equal(cast.mulNum(-148510830000000, 1.299163e-10), -19293.977543529);
  assert.equal(cast.divNum(-399226370, 0.71503603), -558330424.2724664);
  assert.equal(cast.divNum(1, 2e20), 1e-20, 'round a halfway result away from zero');
  assert.equal(cast.divNum(-1, 2e20), -1e-20);
  assert.ok(Object.is(cast.divNum(-1, 1e21), -0));
  assert.equal(cast.addNum(Number.MAX_VALUE, Number.MAX_VALUE), Infinity);
  assert.ok(Number.isNaN(cast.mulNum(0, Infinity)));
  assert.equal(cast.divNum(1, 0), Infinity);
  assert.ok(Object.is(cast.mulNum(-0, 1), -0));
});

test('normal VM and optimized kernel use the same Entry decimal result', () => {
  const compiled = compileProject(`var output = 0
function calculate(a, b):
  stop
  return a + b
end
object "actor":
  when start do
    output = calculate(9.7724418, 0.0000000000000061954655)
  end
end`);
  assert.deepEqual(compiled.errors, []);
  for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(structuredClone(compiled.project) as never); vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 9.772441800000006, `kernel=${kernel}`);
    assert.deepEqual(vm.errors, []);
    if (kernel) assert.ok(vm.kernel!.stats.runs > 0);
  }
});

test('decimal result remains exact after the bounded operand cache is replaced', () => {
  const left = 9.7724418, right = 6.1954655e-15;
  assert.equal(cast.addNum(left, right), 9.772441800000006);
  for (let i = 0; i < 1100; i++) cast.mulNum(i + 0.25, i + 0.75);
  assert.equal(cast.addNum(left, right), 9.772441800000006);
  assert.ok(Object.is(cast.divNum(-1, 1e21), -0));
});
