import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

function project(value: unknown) {
  const compiled = compileProject('object "actor":\n when start:\n end\nend');
  assert.deepEqual(compiled.errors, []);
  const work = compiled.project!;
  work.variables.push({ id: 'timer', name: 'timer', variableType: 'timer', value, visible: true } as never);
  work.variables.push({ id: 'out', name: 'out', variableType: 'variable', value: 'pending' } as never);
  work.variables.push({ id: 'math', name: 'math', variableType: 'variable', value: 'pending' } as never);
  let id = 0;
  const block = (type: string, params: unknown[] = []) => ({ type, id: `b${id++}`, params, statements: [] });
  work.objects[0]!.script = JSON.stringify([[
    block('when_run_button_click'),
    block('set_variable', ['out', block('get_project_timer_value')]),
    block('set_variable', ['math', block('calc_basic', [block('get_project_timer_value'), 'MINUS', 1])]),
  ]]);
  return work;
}

test('saved timer value is visible to the first run and keeps Entry input conversions', async () => {
  const cases = [
    [42, 42, 41], [-3, -3, -4], [1.25, 1.25, .25],
    ['27', 27, 26], ['007', '007', 6], ['hello', 'hello', -1], ['', 0, -1], [null, 0, -1],
  ] as const;
  for (const kernel of [false, true]) for (const [raw, initial, expectedMath] of cases) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(project(raw) as never);
    assert.equal(vm.timerValue(), initial, `loaded ${String(raw)}`);
    vm.start();
    assert.equal(vm.timerValue(), initial, `first start ${String(raw)}`);
    vm.tick(0, false);
    assert.equal(vm.variables.find(variable => variable.id === 'out')?.value, initial);
    assert.equal(vm.variables.find(variable => variable.id === 'math')?.value, expectedMath);
    assert.deepEqual(vm.errors, []);
    await vm.stop();
    assert.equal(vm.timerValue(), 0, `stop ${String(raw)}`);
    vm.start();
    assert.equal(vm.timerValue(), 0, `restart ${String(raw)}`);
    await vm.stop();
  }
});

test('saved timer value persists until the timer advances, and reload uses the new project', async () => {
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project(42) as never);
  vm.start();
  vm.startTimer();
  assert.equal(vm.timerValue(), 42);
  vm.pauseTimer();
  assert.equal(vm.timerValue(), 42);
  vm.startTimer();
  assert.equal(vm.timerValue(), 42);
  vm.tick(100);
  assert.equal(vm.timerValue(), .1);
  vm.resetTimer();
  assert.equal(vm.timerValue(), 0);
  await vm.stop();
  vm.load(project('new value') as never);
  assert.equal(vm.timerValue(), 'new value');
  vm.load(project(null) as never);
  assert.equal(vm.timerValue(), 0);
});
