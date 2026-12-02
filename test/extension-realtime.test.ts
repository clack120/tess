import test from 'node:test';
import assert from 'node:assert/strict';
import { stub } from './stub.ts';
import { CloudClient } from '../packages/extension/src/page/cloud.ts';
import { Vm } from '../packages/vm/src/runtime/engine.ts';
import { compileProject } from '@entropy/compiler';

class Socket {
  static OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  constructor(_url: string) {}
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }
  event(name: string, payload: unknown) { this.onmessage!({ data: '42' + JSON.stringify([name, payload]) }); }
  ack(index: number, updated: boolean, operation?: unknown) {
    const id = /^42(\d+)\[/.exec(this.sent[index]!)![1];
    this.onmessage!({ data: `43${id}` + JSON.stringify([updated, operation]) });
  }
}

async function setup(t: any) {
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a'], ['l', 'l']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 1000);
  t.after(() => cloud.dispose());
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  socket.event('welcome', { seq: 10, variables: [{ id: 'a', variableType: 'variable', value: 10 }, { id: 'l', variableType: 'list', array: [] }] });
  await connecting;
  return { cloud, socket };
}

test('live cloud actions are applied in server order and duplicates are ignored', async t => {
  const { cloud, socket } = await setup(t);
  const action = (seq: number, value: number) => ({ seq, id: 'a', variableType: 'variable', type: 'set', value });
  socket.event('action', action(12, 12));
  assert.equal(cloud.read('a'), 10);
  socket.event('action', action(11, 11));
  assert.equal(cloud.read('a'), 12);
  socket.event('action', action(11, 99));
  assert.equal(cloud.read('a'), 12);
  const insert = { seq: 13, id: 'l', variableType: 'list', type: 'append', key: 'k', data: 1 };
  socket.event('action', insert); socket.event('action', insert);
  assert.deepEqual(cloud.read('l'), [{ key: 'k', data: 1 }]);
});

test('realtime writes wait for their acknowledged action and preserve server order', async t => {
  const { cloud, socket } = await setup(t);
  const first = cloud.applyRealtime('a', { type: 'set', value: 12 });
  const second = cloud.applyRealtime('a', { type: 'set', value: 13 });
  assert.equal(cloud.read('a'), 10, 'local cache stays at the last acknowledged value');
  socket.ack(1, true, { seq: 13, id: 'a', variableType: 'variable', type: 'set', value: 13 });
  socket.event('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 11 });
  assert.equal(cloud.read('a'), 11);
  socket.ack(0, true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 12 });
  await Promise.all([first, second]);
  assert.equal(cloud.read('a'), 13);
  const rejected = cloud.applyRealtime('a', { type: 'set', value: 99 });
  socket.ack(2, false);
  await rejected;
  assert.equal(cloud.read('a'), 13, 'server rejection does not apply the local operation');
});

test('realtime inserts send an anchor, and disconnect rejects pending acknowledgements', async t => {
  const { cloud, socket } = await setup(t);
  socket.event('action', { seq: 11, id: 'l', variableType: 'list', type: 'append', key: 'b', data: 'b' });
  const pending = cloud.applyRealtime('l', { type: 'insert', index: 0, data: 'x' });
  const sent = JSON.parse(socket.sent[0]!.slice(socket.sent[0]!.indexOf('[')))[1];
  assert.equal(sent.beforeKey, 'b');
  socket.ack(0, true, { seq: 12, id: 'l', variableType: 'list', type: 'insert', anchor: 'b', index: 1, key: 'x', data: 'x' });
  await pending;
  assert.deepEqual(cloud.read('l'), [{ key: 'x', data: 'x' }, { key: 'b', data: 'b' }]);
  const interrupted = cloud.applyRealtime('a', { type: 'set', value: 1 });
  socket.onclose!();
  await assert.rejects(interrupted, /connection closed/);
});

for (const packet of ['41', '44{"message":"namespace rejected"}']) {
  test(`Socket.IO namespace termination ${packet.slice(0, 2)} releases pending operations`, async t => {
    const { cloud, socket } = await setup(t);
    const pending = cloud.applyRealtime('a', { type: 'set', value: 12 });
    socket.onmessage!({ data: packet });
    await assert.rejects(pending, /connection closed/);
    assert.equal(socket.readyState, 3);
    assert.equal((cloud as any).ws, null);
    await cloud.applyRealtime('a', { type: 'set', value: 14 });
    assert.equal(cloud.read('a'), 14, 'later edits use the offline cache');
    assert.equal(socket.sent.length, 1, 'no action is sent to the closed namespace');
  });
}

test('VM waits for a realtime variable ACK before continuing the script', async t => {
  const { cloud, socket } = await setup(t);
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'a', name: 'a', value: 10, isRealTime: true },
    { id: 'out', name: 'out', value: 0 },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
    b('start', 'when_run_button_click'),
    b('write', 'set_variable', ['a', 42]),
    b('after', 'set_variable', ['out', 1]),
  ]] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start(); vm.tick();
  assert.equal(socket.sent.length, 1);
  assert.equal(vm.variables[0]!.value, 10);
  assert.equal(vm.variables[1]!.value, 0);
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  for (let i = 0; i < 6; i++) await Promise.resolve();
  vm.tick();
  assert.equal(vm.variables[0]!.value, 42);
  assert.equal(vm.variables[1]!.value, 1);
  vm.forceStop();
});

test('a direct edit made while an earlier realtime set waits for its ACK survives that ACK', async t => {
  const { cloud, socket } = await setup(t);
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'a', name: 'a', value: 10, isRealTime: true },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
    b('start', 'when_run_button_click'), b('write', 'set_variable', ['a', 42]),
  ]] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start(); vm.tick();
  vm.variables[0]!.setValue(77);
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(vm.variables[0]!.value, 77);
  vm.flushStore();
  assert.equal(JSON.parse(socket.sent[1]!.slice(socket.sent[1]!.indexOf('[')))[1].value, 77);
  vm.forceStop();
});

test('a direct negative-zero edit while an ACK is pending is retained', async t => {
  const { cloud, socket } = await setup(t);
  socket.event('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 0 });
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', value: 0, isRealTime: true }], objects: [] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  const pending = vm.applyRealtime(vm.variables[0]!, { type: 'set', value: 42 })!;
  vm.variables[0]!.value = -0;
  socket.ack(0, true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  await pending;
  assert.ok(Object.is(vm.variables[0]!.value, -0));
});

test('a realtime slider clamps before sending and exposes its local fallback while awaiting ACK', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', variableType: 'slide', value: 10, minValue: 0, maxValue: 100, isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  const entity = vm.targets[0]!.entity;
  const high = vm.ops.setVariable(entity, 0, 150, true)!;
  const first = JSON.parse(socket.sent[0]!.slice(socket.sent[0]!.indexOf('[')))[1];
  assert.equal(first.variableType, 'slide'); assert.equal(first.value, 100);
  assert.equal(vm.variables[0]!.value, 100, 'local fallback is clamped immediately');
  assert.equal(vm.ops.getVariable(entity, 0), 10, 'truthy cloud value takes precedence');
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'slide', type: 'set', value: 100 });
  await high;
  assert.equal(vm.ops.getVariable(entity, 0), 100);
  socket.event('action', { seq: 12, id: 'a', variableType: 'slide', type: 'set', value: 0 });
  const invalid = vm.ops.setVariable(entity, 0, 'abc', true)!;
  assert.ok(Number.isNaN(vm.ops.getVariable(entity, 0)), 'NaN fallback matches Entry');
  const second = JSON.parse(socket.sent[1]!.slice(socket.sent[1]!.indexOf('[')))[1];
  assert.equal(second.variableType, 'slide'); assert.equal(second.value, null, 'JSON represents NaN as null');
  socket.ack(1, false);
  await invalid;
  assert.ok(Number.isNaN(vm.variables[0]!.value));
});

test('flushing while an older realtime write waits does not send a newer direct edit out of order', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', value: 10, isRealTime: true }], objects: [] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  const pending = vm.applyRealtime(vm.variables[0]!, { type: 'set', value: 42 })!;
  vm.variables[0]!.setValue(77);
  vm.flushStore();
  assert.equal(socket.sent.length, 1);
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  await pending;
  assert.equal(vm.variables[0]!.value, 77);
  vm.flushStore();
  assert.equal(socket.sent.length, 2);
  assert.equal(JSON.parse(socket.sent[1]!.slice(socket.sent[1]!.indexOf('[')))[1].value, 77);
});

test('overlapping acknowledged writes do not mistake an earlier acknowledgement for a direct edit', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', value: 10, isRealTime: true }], objects: [] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  const first = vm.applyRealtime(vm.variables[0]!, { type: 'set', value: 42 })!;
  const second = vm.applyRealtime(vm.variables[0]!, { type: 'set', value: 0 })!;
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  await first;
  socket.ack(1, false);
  await second;
  assert.equal(vm.variables[0]!.value, 0, 'rejected later setter still supplies its Entry fallback');
  vm.flushStore();
  assert.equal(socket.sent.length, 2, 'rejected fallback is not spuriously resent');
});

test('a later direct edit to an object variable survives an older clone acknowledgement', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', object: 'o', value: 10, isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start();
  const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  const pending = vm.ops.setVariable(clone, 0, 42, true)!;
  vm.variables[0]!.setValue(77);
  vm.flushStore();
  assert.equal(socket.sent.length, 1);
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  await pending;
  assert.equal(vm.variables[0]!.value, 77);
  vm.flushStore();
  assert.equal(JSON.parse(socket.sent[1]!.slice(socket.sent[1]!.indexOf('[')))[1].value, 77);
  vm.forceStop();
});

test('a direct list edit is retained until an older list acknowledgement completes', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', variableType: 'list', array: [], isRealTime: true }], objects: [] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  const pending = vm.applyRealtime(vm.variables[0]!, { type: 'append', data: 'first' })!;
  vm.variables[0]!.array.push({ data: 'later' });
  vm.flushStore();
  assert.equal(socket.sent.length, 1);
  socket.ack(0, true, { seq: 11, id: 'l', variableType: 'list', type: 'append', key: 'first', data: 'first' });
  await pending;
  assert.deepEqual(vm.variables[0]!.array, [{ data: 'later' }]);
  vm.flushStore();
  assert.ok(socket.sent.length > 1);
});

test('a synchronous store exception releases its pending guards', () => {
  const writes: unknown[] = [];
  const store = { read: () => 10, write: (_id: string, value: unknown) => writes.push(value),
    applyRealtime: () => { throw new Error('synchronous failure'); } };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', value: 10, isRealTime: true }], objects: [] } as never);
  assert.throws(() => vm.applyRealtime(vm.variables[0]!, { type: 'set', value: 42 }), /synchronous failure/);
  vm.variables[0]!.setValue(77);
  vm.flushStore();
  assert.deepEqual(writes, [77]);
});

test('a pending acknowledgement does not overwrite a newer raw value or edit in a reloaded work', async t => {
  const { cloud, socket } = await setup(t);
  const project = { scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', value: 10, isRealTime: true }], objects: [] };
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load(project as never);
  cloud.setChangeListener(id => vm.readStore(id));
  const first = vm.applyRealtime(vm.variables[0]!, { type: 'set', value: 42 })!;
  vm.variables[0]!.value = 77;
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  await first;
  assert.equal(vm.variables[0]!.value, 77);
  vm.flushStore();
  const second = vm.applyRealtime(vm.variables[0]!, { type: 'set', value: 55 })!;
  vm.load(project as never);
  vm.variables[0]!.setValue(99);
  socket.ack(1, true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 77 });
  socket.ack(2, true, { seq: 13, id: 'a', variableType: 'variable', type: 'set', value: 55 });
  await second;
  assert.equal(vm.variables[0]!.value, 99);
});

for (const [cloudValue, expected] of [[0, 99], [5, 5]] as const) {
  test(`a rejected realtime set keeps Entry's local fallback when cloud value is ${cloudValue}`, async t => {
    const { cloud, socket } = await setup(t);
    socket.event('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: cloudValue });
    const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
    const vm = new Vm({ store: cloud, renderer: null, audio: null });
    vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
      { id: 'a', name: 'a', value: cloudValue, isRealTime: true }, { id: 'out', name: 'out', value: 0 },
    ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
      b('start', 'when_run_button_click'), b('write', 'set_variable', ['a', 99]),
      b('after', 'set_variable', ['out', b('read', 'get_variable', ['a'])]),
    ]] }] } as never);
    cloud.setChangeListener(id => vm.readStore(id));
    vm.start(); vm.tick();
    socket.ack(0, false);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    vm.tick();
    assert.equal(vm.variables[1]!.value, expected);
    vm.flushStore();
    assert.equal(socket.sent.length, 1, 'a rejected operation is not silently retried by periodic flush');
    vm.forceStop();
  });
}

test('realtime writes inside functions wait and cannot enter the numeric kernel', async () => {
  const result = compileProject('var a = 10\nvar out = 0\nfunction f():\n  a = 42\n  return 7\nend\nobject "actor":\n  when start do\n    out = f()\n  end\nend');
  assert.deepEqual(result.errors, []);
  const project = result.project!;
  const variable = project.variables.find((item: any) => item.name === 'a')! as any;
  variable.isRealTime = true;
  const values = new Map([[variable.id, 10]]);
  let acknowledge: (() => void) | undefined;
  const store = {
    read: (id: string) => values.get(id),
    write: (id: string, value: any) => { values.set(id, value); },
    applyRealtime: (id: string, operation: any) => new Promise<void>(resolve => {
      acknowledge = () => { values.set(id, operation.value); resolve(); };
    }),
  };
  const vm = new Vm({ store, kernel: true, renderer: null, audio: null });
  vm.load(project as never); vm.start(); vm.tick();
  assert.equal(vm.kernelPlan?.roots.size ?? 0, 0);
  assert.ok(acknowledge);
  assert.equal(vm.variables.find(item => item.name === 'a')!.value, 10);
  assert.equal(vm.variables.find(item => item.name === 'out')!.value, 0);
  acknowledge!();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  for (let i = 0; i < 3; i++) { vm.flushFunctionCalls(); vm.tick(); }
  assert.equal(vm.variables.find(item => item.name === 'a')!.value, '42');
  assert.equal(vm.variables.find(item => item.name === 'out')!.value, '7');
  vm.forceStop();
});

test('clone realtime variable writes wait for ACK and later reads use the shared cloud value', async t => {
  const { cloud, socket } = await setup(t);
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'a', name: 'a', object: 'o', value: 10, isRealTime: true },
    { id: 'out', name: 'out', value: 0 },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [
    [b('start', 'when_run_button_click'), b('clone', 'create_clone', ['self'])],
    [b('hat', 'when_clone_start'), b('write', 'set_variable', ['a', 42]), b('after', 'set_variable', ['out', 1])],
  ] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start(); vm.tick(); vm.tick();
  assert.equal(vm.targets[0]!.clones.length, 1);
  assert.equal(socket.sent.length, 1);
  assert.equal(vm.variables[1]!.value, 0);
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  for (let i = 0; i < 6; i++) await Promise.resolve();
  vm.tick();
  const clone = vm.targets[0]!.clones[0]!;
  assert.equal(vm.ops.getVariable(clone, 0), 42);
  assert.equal(vm.variables[1]!.value, 1);
  socket.event('action', { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 55 });
  assert.equal(vm.ops.getVariable(clone, 0), 55);
  socket.event('action', { seq: 13, id: 'a', variableType: 'variable', type: 'set', value: 0 });
  assert.equal(vm.ops.getVariable(clone, 0), 42, 'Entry falls back to the clone value for a falsy cloud value');
  vm.forceStop();
});

test('clone change uses the clone numeric test and the current shared value like Entry', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', object: 'o', value: 'abc', isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  vm.start();
  const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  clone.localVars![0]!.value = 'abc';
  socket.event('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 5 });
  const pending = vm.ops.changeVariable(clone, 0, 1, true)!;
  const operation = JSON.parse(socket.sent[0]!.slice(socket.sent[0]!.indexOf('[')))[1];
  assert.equal(operation.value, '51');
  socket.ack(0, true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: '51' });
  await pending;
  assert.equal(clone.localVars![0]!.value, '51');
  vm.forceStop();
});

test('stopping a work waits for its realtime ACK without running later blocks', async t => {
  const { cloud, socket } = await setup(t);
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'a', name: 'a', value: 10, isRealTime: true }, { id: 'out', name: 'out', value: 0 },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
    b('start', 'when_run_button_click'), b('write', 'set_variable', ['a', 42]), b('after', 'set_variable', ['out', 1]),
  ]] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start(); vm.tick();
  let stopped = false;
  const stop = Promise.resolve(vm.stop()).then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  await stop;
  assert.equal(vm.state, 'stop');
  assert.equal(cloud.read('a'), 42);
  assert.equal(vm.variables[1]!.value, 0);
});

test('disposing while an acknowledged action waits on a sequence gap rejects its promise', async t => {
  const { cloud, socket } = await setup(t);
  const pending = cloud.applyRealtime('a', { type: 'set', value: 42 });
  socket.ack(0, true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 42 });
  cloud.dispose();
  await assert.rejects(pending, /connection closed/);
});

test('realtime list blocks wait for acknowledgements and send Entry operations', async t => {
  const { cloud, socket } = await setup(t);
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'l', name: 'l', variableType: 'list', array: [], isRealTime: true }, { id: 'out', name: 'out', value: 0 },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
    b('start', 'when_run_button_click'), b('append', 'add_value_to_list', ['tail', 'l']),
    b('insert', 'insert_value_to_list', ['head', 'l', 1]),
    b('replace', 'change_value_list_index', ['l', 1, 'changed']),
    b('delete', 'remove_value_from_list', [2, 'l']), b('after', 'set_variable', ['out', 1]),
  ]] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start(); vm.tick();
  assert.equal(socket.sent.length, 1);
  assert.equal(vm.variables[0]!.array.length, 0);
  socket.ack(0, true, { seq: 11, id: 'l', variableType: 'list', type: 'append', key: 'tail-key', data: 'tail' });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  vm.tick();
  const insert = JSON.parse(socket.sent[1]!.slice(socket.sent[1]!.indexOf('[')))[1];
  assert.equal(insert.type, 'insert');
  assert.equal(insert.beforeKey, 'tail-key');
  assert.deepEqual(vm.variables[0]!.array.map(item => item.data), ['tail']);
  assert.equal(vm.variables[1]!.value, 0);
  socket.ack(1, true, { seq: 12, id: 'l', variableType: 'list', type: 'insert', key: 'head-key', anchor: 'tail-key', index: 0, data: 'head' });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  vm.tick();
  assert.deepEqual(vm.variables[0]!.array.map(item => item.data), ['head', 'tail']);
  const replace = JSON.parse(socket.sent[2]!.slice(socket.sent[2]!.indexOf('[')))[1];
  assert.equal(replace.type, 'replace'); assert.equal(replace.key, 'head-key');
  socket.ack(2, true, { seq: 13, id: 'l', variableType: 'list', type: 'replace', key: 'head-key', newKey: 'changed-key', data: 'changed' });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  vm.tick();
  const remove = JSON.parse(socket.sent[3]!.slice(socket.sent[3]!.indexOf('[')))[1];
  assert.equal(remove.type, 'delete'); assert.equal(remove.key, 'tail-key');
  socket.ack(3, true, { seq: 14, id: 'l', variableType: 'list', type: 'delete', key: 'tail-key', index: 1 });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  vm.tick();
  assert.deepEqual(vm.variables[0]!.array.map(item => item.data), ['changed']);
  assert.equal(vm.variables[1]!.value, 1);
  vm.forceStop();
});

test('clone realtime list reads follow changes from the shared cloud list', async t => {
  const { cloud, socket } = await setup(t);
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'l', name: 'l', object: 'o', variableType: 'list', array: [], isRealTime: true },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
    b('start', 'when_run_button_click'), b('clone', 'create_clone', ['self']),
  ]] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start(); vm.tick();
  const clone = vm.targets[0]!.clones[0]!;
  socket.event('action', { seq: 11, id: 'l', variableType: 'list', type: 'append', key: 'remote', data: 'remote' });
  assert.equal(vm.ops.listIncludes(clone, 0, 'remote'), true, 'membership reads the current cloud list before any other list operation');
  assert.deepEqual(clone.localVars![0]!.array, [], 'membership does not replace the clone local fallback');
  assert.equal(vm.ops.listLength(clone, 0), 1);
  assert.equal(vm.ops.listValue(clone, 0, 1), 'remote');
  assert.equal(vm.ops.listValue(clone, 0, 'LAST'), 'remote');
  assert.throws(() => vm.ops.listValue(clone, 0, 2), (error: any) => error.inputs?.length?.value === 1,
    'invalid item reports the shared list length, not the local fallback length');
  assert.deepEqual(clone.localVars![0]!.array, [], 'length and item reads also preserve the local fallback');
  socket.event('action', { seq: 12, id: 'l', variableType: 'list', type: 'append', key: 'number', data: 42 });
  assert.equal(vm.ops.listIncludes(clone, 0, '42'), true, 'membership converts shared values as Entry does');
  socket.event('action', { seq: 13, id: 'l', variableType: 'list', type: 'append', key: 'boolean', data: false });
  assert.equal(vm.ops.listIncludes(clone, 0, 'false'), true);
  socket.event('action', { seq: 14, id: 'l', variableType: 'list', type: 'append', key: 'null', data: null });
  assert.throws(() => vm.ops.listIncludes(clone, 0, 'null'), TypeError);
  stub(t, cloud, 'read', () => undefined);
  assert.equal(vm.ops.listLength(clone, 0), 0, 'a missing shared value falls back to the unchanged clone list');
  assert.equal(vm.ops.listIncludes(clone, 0, 'remote'), false);
  assert.throws(() => vm.ops.listValue(clone, 0, 1));
  vm.forceStop();
});

for (const kind of ['append', 'delete', 'insert', 'replace'] as const) {
  for (const mode of ['success', 'reject', 'missing'] as const) {
    test(`clone realtime list ${kind} retains its fallback through ${mode} ACK`, async () => {
      let shared: Array<{ data: string }> | undefined;
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const store = { read: () => shared, write: () => {}, applyRealtime: () => new Promise<void>((yes, no) => { resolve = yes; reject = no; }) };
      const vm = new Vm({ store, renderer: null, audio: null });
      vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
        variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [{ data: 'local' }], isRealTime: true }],
        objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
      vm.start();
      const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
      const local = clone.localVars![0]!;
      shared = [{ data: 'shared' }];
      const pending = (kind === 'append' ? vm.ops.listAppend(clone, 0, 'added', true)
        : kind === 'delete' ? vm.ops.listRemove(clone, 0, 1, true)
        : kind === 'insert' ? vm.ops.listInsert(clone, 0, 1, 'added', true)
        : vm.ops.listReplace(clone, 0, 1, 'added', true))!;
      assert.deepEqual(local.array.map(item => item.data), ['local'], 'pending write must not replace fallback');
      const changed = kind === 'append' ? ['shared', 'added'] : kind === 'delete' ? [] : kind === 'insert' ? ['added', 'shared'] : ['added'];
      if (mode === 'reject') { reject(new Error('refused')); await assert.rejects(pending, /refused/); }
      else { shared = mode === 'missing' ? undefined : changed.map(data => ({ data })); resolve(); await pending; }
      const fallback = kind === 'append' ? ['local', 'added'] : kind === 'delete' ? [] : kind === 'insert' ? ['added', 'local'] : ['added'];
      assert.deepEqual(local.array.map(item => item.data), mode === 'reject' ? ['local'] : mode === 'missing' ? fallback : changed);
      vm.forceStop();
    });
  }
}

test('a direct clone list edit survives an older realtime acknowledgement', async () => {
  let shared: Array<{ data: string }> | undefined;
  let resolve!: () => void;
  const store = { read: () => shared, write: () => {}, applyRealtime: () => new Promise<void>(yes => { resolve = yes; }) };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [{ data: 'local' }], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  vm.start();
  const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  shared = [{ data: 'shared' }];
  const pending = vm.ops.listAppend(clone, 0, 'added', true)!;
  clone.localVars![0]!.array[0]!.data = 'edited';
  shared = [{ data: 'shared' }, { data: 'added' }]; resolve(); await pending;
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['edited']);
  vm.forceStop();
});

test('realtime replacement rejects when a shorter fallback remains after the shared list disappears', async () => {
  let shared: Array<{ data: string }> | undefined;
  let resolve!: () => void;
  const store = { read: () => shared, write: () => {}, applyRealtime: () => new Promise<void>(yes => { resolve = yes; }) };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [{ data: 'local' }], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  vm.start();
  const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  shared = [{ data: 'one' }, { data: 'two' }];
  const pending = vm.ops.listReplace(clone, 0, 2, 'new', true)!;
  shared = undefined; resolve();
  await assert.rejects(pending, TypeError);
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['local']);
  vm.forceStop();
});

test('reordered realtime list ACKs update a clone in server order', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start();
  const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  clone.localVars![0]!.array = [{ data: 'fallback' }];
  const first = vm.ops.listAppend(clone, 0, 'first', true)!;
  const second = vm.ops.listAppend(clone, 0, 'second', true)!;
  socket.ack(1, true, { seq: 12, id: 'l', variableType: 'list', type: 'append', key: 'second', data: 'second' });
  await Promise.resolve();
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['fallback']);
  socket.ack(0, true, { seq: 11, id: 'l', variableType: 'list', type: 'append', key: 'first', data: 'first' });
  await Promise.all([first, second]);
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['first', 'second']);
  vm.forceStop();
});

test('an unmodified realtime list ACK refreshes a clone fallback without applying the rejected write', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  vm.start(); const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  clone.localVars![0]!.array = [{ data: 'fallback' }];
  const pending = vm.ops.listAppend(clone, 0, 'rejected', true)!;
  socket.ack(0, false); await pending;
  assert.deepEqual(clone.localVars![0]!.array, []);
  vm.forceStop();
});

test('an acknowledged clone fallback retains Entry’s shared array reference', async () => {
  let shared: Array<{ data: string }> | undefined;
  let resolve!: () => void;
  const store = { read: () => shared, write: () => {}, applyRealtime: () => new Promise<void>(yes => { resolve = yes; }) };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [{ data: 'local' }], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  vm.start(); const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  shared = [{ data: 'shared' }];
  const pending = vm.ops.listAppend(clone, 0, 'added', true)!;
  shared.push({ data: 'added' }); resolve(); await pending;
  assert.equal(clone.localVars![0]!.array, shared);
  shared.push({ data: 'later remote update' });
  shared = undefined;
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['shared', 'added', 'later remote update']);
  vm.forceStop();
});

test('an acknowledged root write falls back locally if the shared list disappears', async () => {
  let shared: Array<{ data: string }> | undefined;
  let resolve!: () => void;
  const writes: unknown[] = [];
  const store = { read: () => shared, write: (_id: string, value: unknown) => writes.push(value),
    applyRealtime: () => new Promise<void>(yes => { resolve = yes; }) };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', variableType: 'list', array: [{ data: 'local' }], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  vm.start(); shared = [{ data: 'shared' }];
  const pending = vm.ops.listAppend(vm.targets[0]!.entity, 0, 'added', true)!;
  shared = undefined; resolve(); await pending;
  assert.deepEqual(vm.variables[0]!.array.map(item => item.data), ['local', 'added']);
  vm.flushStore();
  assert.deepEqual(writes, [], 'an acknowledged fallback must not be sent twice');
  vm.forceStop();
});

test('clone list fallback survives disconnect and follows offline and reconnected writes', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start(); const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  clone.localVars![0]!.array = [{ data: 'fallback' }];
  const interrupted = vm.ops.listAppend(clone, 0, 'interrupted', true)!;
  socket.close(); socket.onclose!();
  await assert.rejects(interrupted, /connection closed/);
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['fallback']);
  await vm.ops.listAppend(clone, 0, 'offline', true);
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['offline']);
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && (!(cloud as any).ws || (cloud as any).ws === socket); i++) await new Promise(resolve => setTimeout(resolve, 0));
  const next = (cloud as any).ws as Socket;
  assert.notEqual(next, socket);
  next.event('welcome', { seq: 10, variables: [{ id: 'l', variableType: 'list', array: [{ key: 'server', data: 'server' }] }] });
  await connecting;
  assert.equal(vm.ops.listValue(clone, 0, 1), 'server');
  const resumed = vm.ops.listAppend(clone, 0, 'resumed', true)!;
  next.ack(0, true, { seq: 11, id: 'l', variableType: 'list', type: 'append', key: 'resumed', data: 'resumed' });
  await resumed;
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['server', 'resumed']);
  vm.forceStop();
});

test('unavailable realtime mappings keep clone writes local until the mapping is restored', async () => {
  let available = false, shared = [{ data: 'server' }], resolve!: () => void, sends = 0;
  const store = { read: () => shared, write: () => {}, canApplyRealtime: () => available,
    applyRealtime: () => { sends++; return new Promise<void>(yes => { resolve = yes; }); } };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  vm.start(); const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  clone.localVars![0]!.array = [{ data: 'fallback' }];
  assert.equal(vm.ops.listAppend(clone, 0, 'offline', true), undefined);
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['fallback', 'offline']);
  assert.equal(sends, 0);
  available = true;
  assert.equal(vm.ops.listValue(clone, 0, 1), 'server');
  const pending = vm.ops.listAppend(clone, 0, 'resumed', true)!;
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['fallback', 'offline']);
  shared = [{ data: 'server' }, { data: 'resumed' }]; resolve(); await pending;
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['server', 'resumed']);
  assert.equal(sends, 1);
  vm.forceStop();
});

test('a pending clone list ACK does not alter a replacement project', async () => {
  let shared: Array<{ data: string }> | undefined;
  let resolve!: () => void;
  const store = { read: () => shared, write: () => {}, applyRealtime: () => new Promise<void>(yes => { resolve = yes; }) };
  const project = { scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [{ data: 'local' }], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load(project as never); vm.start();
  const clone = vm.addClone(vm.targets[0]!, vm.targets[0]!.entity)!;
  shared = [{ data: 'shared' }];
  const pending = vm.ops.listAppend(clone, 0, 'added', true)!;
  vm.load(project as never);
  const replacement = vm.variables[0]!;
  replacement.array = [{ data: 'new project' }];
  shared = [{ data: 'shared' }, { data: 'added' }]; resolve(); await pending;
  assert.deepEqual(replacement.array.map(item => item.data), ['new project']);
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['local']);
  vm.forceStop();
});

test('a clone removed before an ACK still receives its acknowledged fallback', async () => {
  let shared: Array<{ data: string }> | undefined;
  let resolve!: () => void;
  const store = { read: () => shared, write: () => {}, applyRealtime: () => new Promise<void>(yes => { resolve = yes; }) };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'l', name: 'l', object: 'o', variableType: 'list', array: [{ data: 'local' }], isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  vm.start(); const target = vm.targets[0]!;
  const clone = vm.addClone(target, target.entity)!;
  shared = [{ data: 'shared' }];
  const pending = vm.ops.listAppend(clone, 0, 'added', true)!;
  clone.removeClone();
  shared = [{ data: 'shared' }, { data: 'added' }]; resolve(); await pending;
  assert.equal(target.clones.length, 0);
  assert.deepEqual(clone.localVars![0]!.array.map(item => item.data), ['shared', 'added']);
  vm.forceStop();
});

test('two clones await their reordered realtime acknowledgements before continuing', async t => {
  const { cloud, socket } = await setup(t);
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'a', name: 'a', value: 10, isRealTime: true }, { id: 'out', name: 'out', value: 0 },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [
    [b('start', 'when_run_button_click'), b('c1', 'create_clone', ['self']), b('c2', 'create_clone', ['self'])],
    [b('hat', 'when_clone_start'), b('inc', 'change_variable', ['a', 1]), b('done', 'change_variable', ['out', 1])],
  ] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.start(); vm.tick(); vm.tick();
  assert.equal(socket.sent.length, 2);
  const sent = socket.sent.map(packet => JSON.parse(packet.slice(packet.indexOf('[')))[1].value);
  assert.deepEqual(sent, ['11', '11'], 'Entry computes each increment from the current value before its ACK');
  socket.ack(1, true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: '11' });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  vm.tick();
  assert.equal(vm.variables[1]!.value, 0);
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: '11' });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  vm.tick();
  assert.equal(vm.variables[0]!.value, '11');
  assert.equal(vm.variables[1]!.value, '2');
  vm.forceStop();
});

test('an asynchronous function input completes before the realtime operation is sent once', async () => {
  const compiled = compileProject('var a = 10\nvar calls = 0\nvar out = 0\nfunction f():\n  calls += 1\n  wait 0.01\n  return 42\nend\nobject "actor":\n  when start do\n    a = f()\n    out = 1\n  end\nend');
  assert.deepEqual(compiled.errors, []);
  const project = compiled.project!;
  const a = project.variables.find((item: any) => item.name === 'a')! as any;
  a.isRealTime = true;
  const values = new Map([[a.id, 10]]);
  const gate: { release?: () => void; calls: number } = { calls: 0 };
  const store = {
    read: (id: string) => values.get(id), write: (id: string, value: any) => { values.set(id, value); },
    applyRealtime: (id: string, operation: any) => new Promise<void>(resolve => {
      gate.calls++;
      gate.release = () => { values.set(id, operation.value); resolve(); };
    }),
  };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load(project as never); vm.start();
  for (let i = 0; i < 12 && !gate.release; i++) { vm.tick(); vm.flushFunctionCalls(); await Promise.resolve(); }
  assert.ok(gate.release);
  assert.equal(gate.calls, 1);
  assert.equal(vm.variables.find(item => item.name === 'calls')!.value, '1');
  assert.equal(vm.variables.find(item => item.name === 'out')!.value, 0);
  gate.release!();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  for (let i = 0; i < 3; i++) { vm.tick(); vm.flushFunctionCalls(); }
  assert.equal(vm.variables.find(item => item.name === 'out')!.value, '1');
  assert.equal(gate.calls, 1);
  vm.forceStop();
});

test('reloading a project after enabling realtime recompiles its variable writes', async () => {
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const project = { scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'a', name: 'a', value: 10, isRealTime: false }, { id: 'out', name: 'out', value: 0 },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
    b('start', 'when_run_button_click'), b('write', 'set_variable', ['a', 42]), b('after', 'set_variable', ['out', 1]),
  ]] }] };
  const gate: { release?: () => void } = {};
  const values = new Map<string, any>([['a', 10]]);
  const store = {
    read: (id: string) => values.get(id), write: (id: string, value: any) => { values.set(id, value); },
    applyRealtime: (id: string, operation: any) => new Promise<void>(resolve => { gate.release = () => { values.set(id, operation.value); resolve(); }; }),
  };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load(project as never); vm.start(); vm.tick();
  assert.equal(vm.variables[1]!.value, 1);
  assert.equal(Boolean(gate.release), false);
  vm.forceStop();
  project.variables[0]!.isRealTime = true;
  vm.load(project as never); vm.start(); vm.tick();
  assert.ok(gate.release);
  assert.equal(vm.variables[1]!.value, 0);
  gate.release!();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  vm.tick();
  assert.equal(vm.variables[1]!.value, 1);
  vm.forceStop();
});

test('legacy stores without an opt-in realtime method keep synchronous block behaviour', () => {
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const store = { read: () => 10, write: () => {} };
  const vm = new Vm({ store, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [
    { id: 'a', name: 'a', value: 10, isRealTime: true },
  ], objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
    b('start', 'when_run_button_click'), b('write', 'set_variable', ['a', 42]),
  ]] }] } as never);
  vm.start(); vm.tick();
  assert.equal(vm.variables[0]!.value, 42);
  vm.forceStop();
});

test('missing cloud mappings and disposed stores retain local realtime writes', async t => {
  const { cloud, socket } = await setup(t);
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const project = (id: string) => ({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id, name: id, value: 10, isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[
      b('start', 'when_run_button_click'), b('write', 'set_variable', [id, 42]),
    ]] }] });
  const missing = new Vm({ store: cloud, renderer: null, audio: null });
  missing.load(project('not-mapped') as never); missing.start(); missing.tick();
  assert.equal(missing.variables[0]!.value, 42);
  assert.equal(socket.sent.length, 0);
  const disposed = new Vm({ store: cloud, renderer: null, audio: null });
  disposed.load(project('a') as never);
  cloud.dispose();
  disposed.start(); disposed.tick();
  assert.equal(disposed.variables[0]!.value, 42);
  assert.equal(socket.sent.length, 0);
});

test('a remote update does not overwrite an unflushed direct VM edit', async t => {
  const { cloud, socket } = await setup(t);
  const vm = new Vm({ store: cloud, renderer: null, audio: null });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'a', name: 'a', value: 10, isRealTime: true }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [] }] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  vm.variables[0]!.setValue(42);
  socket.event('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 11 });
  assert.equal(vm.variables[0]!.value, 42);
  vm.flushStore();
  const action = JSON.parse(socket.sent[0]!.slice(socket.sent[0]!.indexOf('[')))[1];
  assert.equal(action.value, 42);
});

test('a lost live sequence waits briefly and then applies the next acknowledged action', async t => {
  const { cloud, socket } = await setup(t);
  const pending = cloud.applyRealtime('a', { type: 'set', value: 12 });
  let complete = false;
  void pending.then(() => { complete = true; });
  socket.ack(0, true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 12 });
  await Promise.resolve();
  assert.equal(complete, false);
  await pending;
  assert.equal(cloud.read('a'), 12);
  socket.event('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 11 });
  assert.equal(cloud.read('a'), 12, 'a late skipped sequence cannot undo a newer action');
});

test('legacy write acknowledgements advance the shared sequence without applying an optimistic edit twice', async t => {
  const { cloud, socket } = await setup(t);
  cloud.write('a', 11);
  const pending = cloud.applyRealtime('a', { type: 'set', value: 12 });
  socket.ack(1, true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 12 });
  socket.event('action', { seq: 13, id: 'a', variableType: 'variable', type: 'set', value: 13 });
  assert.equal(cloud.read('a'), 11);
  socket.ack(0, true, { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 11 });
  await pending;
  assert.equal(cloud.read('a'), 13);
});
