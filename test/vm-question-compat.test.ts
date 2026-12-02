import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';

function createVm(message: unknown) {
  const block = (id: string, type: string, params: unknown[]) => ({ id, type, params, statements: [] });
  const script = [[block('start', 'when_run_button_click', []), block('ask', 'ask_and_wait', [message]),
    block('after', 'set_variable', ['out', 1])]];
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'out', name: 'out', value: 0 }],
    objects: [{ id: 'o', name: 'o', scene: 's', script, entity: {} }], messages: [], functions: [] } as never);
  vm.start(); vm.tick();
  return vm;
}

test('empty question stops the script with an identifiable error', () => {
  const vm = createVm('');
  assert.equal(vm.errors[0]?.code, 'empty_question');
  assert.equal(vm.errors[0]?.blockType, 'ask_and_wait');
  assert.equal(vm.question, null);
  assert.equal(vm.variables[0]!.value, 0);
});

test('zero and false questions are valid', () => {
  for (const message of [0, false]) {
    const vm = createVm(message);
    assert.equal(vm.errors.length, 0);
    assert.equal(vm.question, String(message));
  }
});

test('submitting an answer updates the shared answer immediately, even if the question is cancelled', () => {
  const vm = createVm('question');
  vm.submitAnswer('first');
  assert.equal(vm.answer, 'first');
  vm.submitAnswer('ignored');
  assert.equal(vm.answer, 'first');
  vm.stop();
  assert.equal(vm.answer, 'first');
});

test('submitting an empty answer stores the number zero', () => {
  const vm = createVm('question');
  vm.submitAnswer('');
  assert.equal(vm.answer, 0);
  vm.tick();
  assert.equal(vm.answer, 0);
  assert.equal(vm.question, null);
});

test('a waiting question re-evaluates its value until it can open', () => {
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm({ renderer: null, audio: null });
  const scripts = [[b('a', 'when_run_button_click'), b('aq', 'ask_and_wait', ['A'])],
    [b('b', 'when_run_button_click'), b('bq', 'ask_and_wait', [b('get', 'get_variable', ['msg'])])]];
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'msg', name: 'msg', value: 'old' }],
    objects: [{ id: 'o', name: 'o', scene: 's', script: scripts, entity: {} }], messages: [], functions: [], tables: [] } as never);
  vm.start(); vm.tick();
  assert.equal(vm.question, 'A');
  vm.variables[0]!.value = 'new';
  vm.tick();
  vm.pendingAnswer = 'answer'; vm.tick();
  assert.equal(vm.question, 'new');
  vm.stop();
});

test('a different entity replaces a question and releases its previous script', () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const script = (id: string, value: number) => [[block(id, 'when_run_button_click'),
    block(id + 'q', 'ask_and_wait', [id]), block(id + 'set', 'set_variable', ['out', value])]];
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'out', name: 'out', value: 0 }],
    objects: [{ id: 'a', name: 'a', scene: 's', script: script('first', 1), entity: {} },
      { id: 'b', name: 'b', scene: 's', script: script('second', 2), entity: {} }],
    messages: [], functions: [], tables: [] } as never);
  vm.start(); vm.tick(); vm.tick();
  assert.equal(vm.question, 'second');
  assert.equal(vm.variables[0]!.value, 1);
  vm.pendingAnswer = 'answer'; vm.tick();
  assert.equal(vm.variables[0]!.value, 2);
  assert.equal(vm.question, null);
});

test('stopping or leaving the scene cancels active and queued questions', () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const ask = (id: string) => [block(id, 'when_run_button_click'), block(id + 'q', 'ask_and_wait', [id])];
  for (const action of ['stop', 'scene'] as const) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load({ scenes: [{ id: 's', name: 's' }, { id: 'other', name: 'other' }], variables: [],
      objects: [{ id: 'o', name: 'o', scene: 's', script: [ask('first'), ask('second')], entity: {} }],
      messages: [], functions: [], tables: [] } as never);
    vm.start(); vm.tick();
    assert.equal(vm.question, 'first');
    if (action === 'stop') vm.stop(); else vm.selectScene('other');
    assert.equal(vm.question, null);
    assert.equal(vm.pendingAnswer, null);
    vm.tick();
    assert.equal(vm.question, null);
    assert.equal(vm.targets[0]!.entity.dialog, null);
  }
});

test('removing a clone cancels its active and queued questions', () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const ask = (id: string) => [block(id, 'when_run_button_click'), block(id + 'q', 'ask_and_wait', [id])];
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [],
    objects: [{ id: 'o', name: 'o', scene: 's', script: [ask('first'), ask('second')], entity: {} }],
    messages: [], functions: [], tables: [] } as never);
  vm.start(); vm.tick();
  const target = vm.targets[0]!;
  const clone = vm.addClone(target, target.entity)!;
  vm.fireEventOn('start', clone); vm.tick();
  assert.equal(vm.question, 'first');
  assert.ok(clone.dialog);
  clone.removeClone();
  assert.equal(vm.question, null);
  vm.tick();
  assert.equal(vm.question, 'second', 'the original entity may resume its own queued question');
  assert.equal(clone.dialog, null);
});

for (const delay of ['', '  wait 0.1\n']) {
  test(`question value function runs repeatedly while waiting ${delay ? 'with delay' : 'synchronously'}`, () => {
    const compiled = compileProject(`var calls = 0\nfunction next_():\n  calls += 1\n${delay}  return calls\nend\ntext "actor":\n  when start do\n    ask next_()\n  end\nend`);
    assert.deepEqual(compiled.errors, []);
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(compiled.project as never);
    vm.start();
    for (let t = 0; t <= 1000; t += 20) vm.advance(t);
    assert.ok(vm.question);
    assert.ok(Number(vm.variables.find(v => v.name === 'calls')!.value) > 1);
    assert.deepEqual(vm.errors, []);
    vm.stop();
  });
}
