import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

test('queued messages preserve filters, entity order and changes in the next batch', () => {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null }); vm.load(project as never); vm.start();
  const target = vm.targets[0]!;
  const first = target.scripts[0]!;
  const a = { ...first, event: 'when_message_cast', filter: 'a', blockId: 'a' };
  const b = { ...first, event: 'when_message_cast', filter: 'b', blockId: 'b' };
  const all = { ...first, event: 'when_message_cast', filter: null, blockId: 'all' };
  target.scripts = [{ ...first, event: 'other' }, a, b, all];
  const clone = target.addClone(target.entity);
  target.threads.length = 0;
  for (const id of ['a', 'b', 'a', 'none']) vm.queueMessage(id);
  (vm as any).flushMessages();
  assert.deepEqual(target.threads.map(thread => [thread.entity, thread.script.blockId]),
    ['a', 'b', 'a', 'none'].flatMap(id => [target.entity, clone].flatMap(entity => (id === 'none' ? ['all'] : [id, 'all']).map(blockId => [entity, blockId]))));
  // Replacement with the same length must not retain a prior batch's candidates.
  target.threads.length = 0;
  target.scripts[1] = { ...a, event: 'other' };
  for (let i = 0; i < 4; i++) vm.queueMessage('a');
  (vm as any).flushMessages();
  assert.deepEqual(target.threads.map(thread => thread.script.blockId), Array(8).fill('all'));
});

test('overridden event dispatch can mutate scripts between queued messages', () => {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null }); vm.load(project as never); vm.start();
  const target = vm.targets[0]!;
  const receiver = { ...target.scripts[0]!, event: 'when_message_cast', filter: 'a', blockId: 'receiver' };
  target.scripts = [receiver]; target.threads.length = 0;
  const dispatch = vm.fireEvent;
  let calls = 0;
  vm.fireEvent = function(event, id) {
    if (++calls === 2) target.scripts[0] = { ...receiver, event: 'other' };
    return dispatch.call(this, event, id);
  };
  for (let i = 0; i < 4; i++) vm.queueMessage('a');
  (vm as any).flushMessages();
  assert.equal(target.threads.length, 1);
});

test('synchronous custom thread bodies may change receiver scripts during delivery', () => {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null }); vm.load(project as never); vm.start();
  const target = vm.targets[0]!, original = target.scripts[0]!;
  const late = { ...original, event: 'other', filter: 'a', blockId: 'late' };
  const mutate = { ...original, event: 'when_message_cast', filter: 'a', blockId: 'mutate',
    body(entity: typeof target.entity, thread: any) {
      target.scripts[1] = { ...late, event: 'when_message_cast' };
      return original.body(entity, thread);
    } };
  target.scripts = [mutate, late]; target.threads.length = 0;
  for (let i = 0; i < 4; i++) vm.queueMessage('a');
  (vm as any).flushMessages();
  assert.deepEqual(target.threads.map(thread => thread.script.blockId), ['mutate', 'late', 'mutate', 'late', 'mutate', 'late', 'mutate', 'late']);
});

test('overridden entity iteration can change other targets during delivery', () => {
  const project = compileProject('object "first":\n when start do\n end\nend\nobject "second":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null }); vm.load(project as never); vm.start();
  const first = vm.targets[0]!, second = vm.targets[1]!;
  const original = second.scripts[0]!;
  first.scripts = [];
  second.scripts = [{ ...original, event: 'other', filter: 'a', blockId: 'late' }];
  second.threads.length = 0;
  const iterate = first.forEachEntity;
  first.forEachEntity = function(visit) {
    second.scripts[0] = { ...original, event: 'when_message_cast', filter: 'a', blockId: 'late' };
    iterate.call(this, visit);
  };
  for (let i = 0; i < 4; i++) vm.queueMessage('a');
  (vm as any).flushMessages();
  assert.deepEqual(second.threads.map(thread => thread.script.blockId), ['late', 'late', 'late', 'late']);
});

test('a generated script array with an indexed getter uses the original iteration each time', () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const project = { scenes: [{ id: 's', name: 'scene' }], variables: [], functions: [],
    messages: [{ id: 'm', name: 'message' }], objects: [{ id: 'actor', name: 'actor', scene: 's', entity: {},
      script: JSON.stringify([[block('receiver', 'when_message_cast', [null, 'm'])]]) }] };
  const vm = new Vm({ renderer: null, audio: null }); vm.load(project); vm.start();
  const target = vm.targets[0]!, receiver = target.scripts[0]!;
  let reads = 0;
  Object.defineProperty(target.scripts, 0, { configurable: true, get() { reads++; return receiver; } });
  for (let i = 0; i < 4; i++) vm.queueMessage('m');
  (vm as any).flushMessages();
  assert.equal(reads, 4);
  assert.equal(target.threads.length, 4);
});

test('compiler-generated receivers produce the same queued message order as individual delivery', () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const project = { scenes: [{ id: 's', name: 'scene' }], variables: [], functions: [],
    messages: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], objects: [{ id: 'actor', name: 'actor', scene: 's', entity: {},
      script: JSON.stringify([[block('a', 'when_message_cast', [null, 'a'])], [block('b', 'when_message_cast', [null, 'b'])]]) }] };
  const batch = new Vm({ renderer: null, audio: null }), direct = new Vm({ renderer: null, audio: null });
  for (const vm of [batch, direct]) { vm.load(project); vm.start(); vm.targets[0]!.addClone(vm.targets[0]!.entity); }
  for (const id of ['a', 'b', 'b', 'a']) { batch.queueMessage(id); direct.fireEvent('when_message_cast', id); }
  (batch as any).flushMessages();
  const order = (vm: Vm) => vm.targets[0]!.threads.map(thread => [thread.entity.isClone, thread.script.blockId]);
  assert.deepEqual(order(batch), order(direct));
});

test('a generated filter array with an indexed getter is evaluated for every delivery', () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const project = { scenes: [{ id: 's', name: 'scene' }], variables: [], functions: [],
    messages: [{ id: 'm', name: 'message' }], objects: [{ id: 'actor', name: 'actor', scene: 's', entity: {},
      script: JSON.stringify([[block('receiver', 'when_message_cast', [null, 'm'])]]) }] };
  const vm = new Vm({ renderer: null, audio: null }); vm.load(project); vm.start();
  const target = vm.targets[0]!, values = target.scripts[0]!.filterValues!;
  let reads = 0;
  Object.defineProperty(values, 0, { configurable: true, get() { reads++; return 'm'; } });
  for (let i = 0; i < 4; i++) vm.queueMessage('m');
  (vm as any).flushMessages();
  assert.equal(reads, 4);
  assert.equal(target.threads.length, 4);
});
