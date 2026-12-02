import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('timer dropdowns use Entry defaults and do not run nested blocks', () => {
  for (const kernel of [false, true]) for (const [action, expected] of [
    ['INVALID', []], [null, ['start']], ['RESET', ['reset']],
    [{ type: 'calc_rand', id: 'nested', params: [null, 1, null, 9], statements: [] }, []],
  ] as const) {
    const compiled = compileProject('object "actor":\n when start:\n end\nend');
    assert.deepEqual(compiled.errors, []);
    const block = (type: string, params: unknown[] = []) => ({ type, id: type, params, statements: [] });
    compiled.project!.objects[0]!.script = JSON.stringify([[
      block('when_run_button_click'),
      block('choose_project_timer_action', [null, action, null, null]),
      block('set_visible_project_timer', [null, { type: 'calc_rand', id: 'visible', params: [null, 1, null, 9], statements: [] }, null, null]),
    ]]);
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(compiled.project as never);
    const calls: string[] = [];
    vm.startTimer = () => { calls.push('start'); };
    vm.resetTimer = () => { calls.push('reset'); };
    vm.ops.random = () => { calls.push('random'); return 1; };
    vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.deepEqual(calls, expected);
    assert.equal(vm.timerVisible, false);
  }
});

test('missing timer action keeps the Entry start default after decompilation', () => {
  const compiled = compileProject('object "actor":\n when start:\n end\nend');
  assert.deepEqual(compiled.errors, []);
  const project = compiled.project!;
  const block = (type: string, params: unknown[] = []) => ({ type, id: type, params, statements: [] });
  project.objects[0]!.script = JSON.stringify([[block('when_run_button_click'), block('choose_project_timer_action', [null, null, null, null])]]);
  const decoded = decompileProject(project as never, [], { inline: true });
  assert.deepEqual(decoded.warnings, []);
  const rebuilt = compileProject(decoded.source);
  assert.deepEqual(rebuilt.errors, []);
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(rebuilt.project as never);
  let starts = 0;
  vm.startTimer = () => { starts++; };
  vm.start(); vm.tick();
  assert.deepEqual(vm.errors, []);
  assert.equal(starts, 1);
});
