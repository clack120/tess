import test from 'node:test';
import assert from 'node:assert/strict';
import { stub } from './stub.ts';
import { CloudClient } from '../packages/extension/src/page/cloud.ts';
import { Vm } from '../packages/vm/src/runtime/engine.ts';

function client(t: any, initial: Array<{ data: string | number; key: string }> | null) {
  stub(t, globalThis, 'WebSocket', { OPEN: 1 });
  const actions: any[] = [];
  const ids = new Map([['list', 'list']]);
  const cloud = new CloudClient('work', '', initial ? [{ id: 'list', variableType: 'list', array: initial }] : [], ids, ids, new Map([['list', 'mongo']]));
  Object.assign(cloud, { ws: { readyState: 1, send(packet: string) {
    actions.push(JSON.parse(packet.slice(packet.indexOf('[')))[1]);
  } } });
  return { cloud, actions };
}

test('works without shared variables do not request or wait for a cloud connection', async t => {
  let requests = 0;
  stub(t, globalThis, 'fetch', () => {
    requests++;
    return Promise.resolve(new Response('{}'));
  });
  const cloud = new CloudClient('work', '', [{ id: 'local', value: 0 }], new Map(), new Map(), new Map());
  await cloud.connect();
  cloud.dispose();
  assert.equal(requests, 0);
});

test('cloud list writes retain local values before a list arrives from the server', t => {
  stub(t, console, 'log', () => {});
  const { cloud, actions } = client(t, null);
  cloud.write('list', [{ data: 'a' }, { data: 'b' }]);
  assert.deepEqual((cloud.read('list') as any[]).map(item => item.data), ['a', 'b']);
  cloud.write('list', [{ data: 'a' }, { data: 'b' }]);
  assert.equal(actions.length, 2, 'a repeated write sends no duplicate inserts');
});

test('cloud list insertions use the server anchor and fall back to the supplied index', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['list', 'list']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 1000);
  t.after(() => cloud.dispose());
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  const message = (name: string, payload: unknown) => socket.onmessage!({ data: '42' + JSON.stringify([name, payload]) });
  message('welcome', { variables: [{ id: 'list', variableType: 'list', array: [{ key: 'a', data: 'a' }, { key: 'b', data: 'b' }] }] });
  await connecting;
  const insert = (key: string, anchor: string | undefined, index: number) => {
    message('action', { id: 'list', variableType: 'list', type: 'insert', key, data: key, anchor, index });
  };
  insert('x', 'b', 0);
  assert.deepEqual((cloud.read('list') as any[]).map(item => item.data), ['a', 'x', 'b']);
  insert('end', '', 0);
  assert.deepEqual((cloud.read('list') as any[]).map(item => item.data), ['a', 'x', 'b', 'end']);
  insert('fallback', 'missing', 1);
  assert.deepEqual((cloud.read('list') as any[]).map(item => item.data), ['a', 'fallback', 'x', 'b', 'end']);
  insert('legacy', undefined, 2);
  assert.deepEqual((cloud.read('list') as any[]).map(item => item.data), ['a', 'fallback', 'legacy', 'x', 'b', 'end']);
  message('action', { id: 'list', variableType: 'list', type: 'delete', key: 'x', index: 0 });
  assert.deepEqual((cloud.read('list') as any[]).map(item => item.data), ['a', 'fallback', 'legacy', 'b', 'end']);
});

test('scalar writes send the Entry value field even before a database ID is known', t => {
  const { cloud, actions } = client(t, null);
  (cloud as any).variableMongoIds.clear();
  cloud.write('list', false);
  assert.deepEqual(actions, [{ id: 'list', variableType: 'variable', type: 'set', value: false, data: false }]);
});

test('cloud list edits replay in order and preserve the keys of retained items', t => {
  stub(t, console, 'log', () => {});
  const initial = ['head', 'a', 'b', 'c', 'tail'].map((data, i) => ({ data, key: `key${i}` }));
  const server = structuredClone(initial);
  const { cloud, actions } = client(t, initial);
  for (const data of [
    ['head', 'x', 'tail'],
    ['head', 'y', 'z', 'w', 'tail'],
    ['first', 'head', 'y', 'z', 'w', 'tail'],
    ['first', 'head', 'y', 'z', 'w', 'tail'],
    [],
    ['new'],
  ]) {
    cloud.write('list', data.map(data => ({ data })));
    for (const action of actions.splice(0)) {
      if (action.type === 'replace') {
        assert.equal(server[action.index]!.key, action.key);
        server[action.index]!.data = action.data;
        server[action.index]!.key = action.newKey;
      } else if (action.type === 'delete') {
        assert.equal(server[action.index]!.key, action.key);
        server.splice(action.index, 1);
      } else {
        server.splice(action.index, 0, { data: action.data, key: action.key });
      }
    }
    assert.deepEqual(server.map(item => item.data), data);
    assert.deepEqual(cloud.read('list'), server);
  }
});

test('Entry cloud checks, reset and keyed updates follow the server messages', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(_url: string) {}
    send(data: string) { this.sent.push(data); }
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'window', { setInterval });
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'token' } } })));
  const cloud = new CloudClient('work', '', [], new Map([['local', 'entry']]), new Map([['entry', 'local']]), new Map());
  const connecting = cloud.connect();
  await Promise.resolve(); await Promise.resolve();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok((cloud as any).ws, 'socket created');
  const socket = (cloud as any).ws as Socket;
  const message = (event: string, data: unknown) => socket.onmessage!({ data: '42' + JSON.stringify([event, data]) });
  message('check', 'token');
  assert.equal(socket.sent.at(-1), '42["imAlive","token"]');
  socket.onmessage!({ data: '2' });
  assert.equal(socket.sent.at(-1), '3');
  message('welcome', { variables: [{ id: 'entry', _id: 'mongo', variableType: 'list', list: ['a', 'b'], value: { a: 'one', b: 'two' } }] });
  await connecting;
  assert.deepEqual(cloud.read('local'), [{ key: 'a', data: 'one' }, { key: 'b', data: 'two' }]);
  message('action', { _id: 'mongo', variableType: 'list', type: 'replace', index: 0, key: 'b', data: 'changed' });
  assert.deepEqual(cloud.read('local'), [{ key: 'a', data: 'one' }, { key: 'b', data: 'changed' }]);
  message('action', { id: 'entry', variableType: 'list', type: 'delete', index: 0, key: 'missing' });
  assert.equal((cloud.read('local') as any[]).length, 2);
  message('reset', [{ id: 'entry', variableType: 'slide', value: 0 }]);
  assert.equal(cloud.read('local'), 0);
  message('changeMode', 'offline');
  assert.equal(socket.readyState, 3);
});

test('a remote change only refreshes its variable and preserves pending writes to other variables', t => {
  stub(t, globalThis, 'WebSocket', { OPEN: 1 });
  const raw = [
    { id: 'a', name: 'a', variableType: 'variable', isRealTime: true, value: 0 },
    { id: 'b', name: 'b', variableType: 'list', isRealTime: true, array: [{ data: 'first', key: 'k1' }] },
  ];
  const ids = new Map([['a', 'a'], ['b', 'b']]);
  const cloud = new CloudClient('work', '', raw, ids, ids, new Map());
  const actions: any[] = [];
  Object.assign(cloud, { ws: { readyState: 1, send(packet: string) {
    actions.push(JSON.parse(packet.slice(packet.indexOf('[')))[1]);
  }, close() {} } });
  const vm = new Vm({ renderer: null, audio: null, store: cloud });
  vm.load({ scenes: [{ id: 's', name: 's' }], objects: [], variables: raw, functions: [], messages: [] } as never);
  cloud.setChangeListener(id => vm.readStore(id));
  const entity = { isClone: false } as never;

  vm.ops.setVariable(entity, 0, 42);
  (cloud as any).handleAction({ id: 'b', variableType: 'list', type: 'append', key: 'k2', data: 'remote' });
  assert.equal(vm.variables[0]!.value, 42);
  assert.deepEqual(vm.variables[1]!.array.map(item => item.data), ['first', 'remote']);
  vm.flushStore();
  assert.equal(cloud.read('a'), 42);
  assert.deepEqual(actions.map(action => [action.id, action.type]), [['a', 'set']]);
  actions.length = 0;

  vm.ops.listAppend(entity, 1, 'local');
  (cloud as any).handleAction({ id: 'a', variableType: 'variable', type: 'set', value: 7 });
  assert.equal(vm.variables[0]!.value, 7);
  assert.deepEqual(vm.variables[1]!.array.map(item => item.data), ['first', 'remote', 'local']);
  vm.flushStore();
  assert.deepEqual(actions.map(action => [action.id, action.type]), [['b', 'insert']]);
  assert.equal(actions[0].data, 'local');

  // Welcome/reset snapshots still refresh all values through the original no-argument API.
  (cloud as any).handleWelcome({ variables: [
    { id: 'a', variableType: 'variable', value: 9 },
    { id: 'b', variableType: 'list', array: [{ data: 'snapshot', key: 'k3' }] },
  ] });
  assert.equal(vm.variables[0]!.value, 9);
  assert.deepEqual(vm.variables[1]!.array.map(item => item.data), ['snapshot']);
  cloud.dispose();
  (cloud as any).handleAction({ id: 'a', variableType: 'variable', type: 'set', value: 10 });
  assert.equal(vm.variables[0]!.value, 9, 'disposed cloud does not notify the VM');
});

test('cloud connect waits for welcome and concurrent callers share the same readiness', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 0;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a']]);
  const cloud = new CloudClient('work', '', [{ id: 'a', value: 0 }], ids, ids, new Map(), 1000);
  t.after(() => cloud.dispose());
  const first = cloud.connect();
  assert.equal(cloud.connect(), first, 'parallel callers wait for the same connection');
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  assert.ok(socket);
  let settled = false;
  void first.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false, 'opening a socket is not a welcome');
  socket.readyState = 1;
  let seen: unknown;
  cloud.setChangeListener(() => { seen = cloud.read('a'); });
  socket.onmessage!({ data: '42' + JSON.stringify(['welcome', { variables: [{ id: 'a', variableType: 'variable', value: 17 }] }]) });
  await first;
  assert.equal(seen, 17, 'snapshot is installed before listeners and callers continue');
  assert.equal(cloud.read('a'), 17);
});

test('failed, timed out, blocked or disposed cloud connection cannot apply a late welcome', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 0;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, console, 'error', () => {});
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a']]);
  for (const reason of ['timeout', 'error', 'close', 'namespace-disconnect', 'namespace-error', 'offline', 'blocked', 'dispose'] as const) {
    const cloud = new CloudClient('work', '', [{ id: 'a', value: 0 }], ids, ids, new Map(), reason === 'timeout' ? 30 : 1000);
    const connecting = cloud.connect();
    for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
    const socket = (cloud as any).ws as Socket;
    assert.ok(socket, reason);
    const late = socket.onmessage!;
    if (reason === 'error') socket.onerror!(new Error('failure'));
    if (reason === 'close') socket.onclose!();
    if (reason === 'namespace-disconnect') socket.onmessage!({ data: '41' });
    if (reason === 'namespace-error') socket.onmessage!({ data: '44{"message":"rejected"}' });
    if (reason === 'offline') socket.onmessage!({ data: '42' + JSON.stringify(['changeMode', 'offline']) });
    if (reason === 'blocked') socket.onmessage!({ data: '42' + JSON.stringify(['blocked', { reason: 'items' }]) });
    if (reason === 'dispose') cloud.dispose();
    await connecting;
    assert.equal(socket.readyState, 3, reason);
    assert.equal((cloud as any).ws, null, reason);
    late({ data: '42' + JSON.stringify(['welcome', { variables: [{ id: 'a', variableType: 'variable', value: 99 }] }]) });
    assert.equal(cloud.read('a'), 0, `late welcome after ${reason}`);
    cloud.dispose();
  }
});

test('disposing while cloud metadata is still pending releases connect immediately', async t => {
  let deliver!: (response: Response) => void;
  stub(t, globalThis, 'fetch', () => new Promise<Response>(resolve => { deliver = resolve; }));
  const ids = new Map([['a', 'a']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 1000);
  const connecting = cloud.connect();
  cloud.dispose();
  await connecting;
  deliver(new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  await Promise.resolve(); await Promise.resolve();
  assert.equal((cloud as any).ws, null);
});

test('a welcome timeout clears the handshake heartbeat after closing the socket', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  const cleared: number[] = [];
  const originalClear = globalThis.clearInterval;
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'window', { setInterval: () => 12345 });
  stub(t, globalThis, 'clearInterval', (value: any) => { cleared.push(value); originalClear(value); });
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 30);
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  assert.ok(socket);
  socket.onmessage!({ data: '0' + JSON.stringify({ pingInterval: 1000 }) });
  await connecting;
  assert.equal(socket.readyState, 3);
  assert.ok(cleared.includes(12345), 'heartbeat interval is released');
  cloud.dispose();
});

test('an offline welcome installs the snapshot before closing the connection', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a']]);
  const cloud = new CloudClient('work', '', [{ id: 'a', value: 0 }], ids, ids, new Map(), 1000);
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  assert.ok(socket);
  socket.onmessage!({ data: '42' + JSON.stringify(['welcome', { isOffline: true, variables: [{ id: 'a', variableType: 'variable', value: 23 }] }]) });
  await connecting;
  assert.equal(cloud.read('a'), 23);
  assert.equal(socket.readyState, 3);
  assert.equal((cloud as any).ws, null);
});

test('streamed welcome acknowledges chunks and replays pre-snapshot actions in sequence', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    url: string;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(url: string) { this.url = url; }
    send(data: string) { this.sent.push(data); }
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a'], ['l', 'l']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 1000);
  t.after(() => cloud.dispose());
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  assert.ok(socket.url.includes('&stream=1&'));
  const message = (name: string, value?: unknown, ack = '') => socket.onmessage!({ data: '42' + ack + JSON.stringify(value === undefined ? [name] : [name, value]) });
  message('action', { seq: 12, id: 'l', variableType: 'list', type: 'append', key: 'existing', data: 'already in snapshot' });
  message('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 11 });
  message('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 999 });
  message('welcome:begin', { seq: 10, variables: [{ id: 'a', variableType: 'variable', value: 10 }, { id: 'l', variableType: 'list' }] });
  message('welcome:chunk', { id: 'l', seq: 12, keys: ['existing'], values: ['already in snapshot'] }, '7');
  message('welcome:chunk', { id: 'l', seq: 12, keys: [], values: [] }, '8');
  message('welcome:chunk', { id: 'unknown', seq: 12 }, '9');
  message('welcome:chunk', undefined, '10');
  assert.deepEqual(socket.sent, ['437[]', '438[]', '439[]', '4310[]']);
  assert.equal(cloud.read('a'), undefined, 'partial snapshot is not exposed');
  message('action', { seq: 13, id: 'l', variableType: 'list', type: 'append', key: 'after', data: 'after snapshot' });
  message('welcome:end');
  await connecting;
  assert.equal(cloud.read('a'), 11);
  assert.deepEqual(cloud.read('l'), [{ key: 'existing', data: 'already in snapshot' }, { key: 'after', data: 'after snapshot' }]);
  message('action', { seq: 12, id: 'l', variableType: 'list', type: 'append', key: 'existing', data: 'already in snapshot' });
  assert.equal((cloud.read('l') as any[]).length, 2, 'late action covered by list snapshot is ignored');
  message('action', { seq: 13, id: 'l', variableType: 'list', type: 'append', key: 'after', data: 'after snapshot' });
  assert.equal((cloud.read('l') as any[]).length, 2, 'already replayed sequenced action is ignored');
});

test('legacy welcome deduplicates buffered list inserts already in its snapshot', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['l', 'l']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 1000);
  t.after(() => cloud.dispose());
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  const message = (name: string, value: unknown) => socket.onmessage!({ data: '42' + JSON.stringify([name, value]) });
  message('action', { id: 'l', variableType: 'list', type: 'append', key: 'one', data: 1 });
  message('action', { id: 'l', variableType: 'list', type: 'append', key: 'one', data: 1 });
  message('action', { id: 'l', variableType: 'list', type: 'append', key: 'two', data: 2 });
  message('welcome', { variables: [{ id: 'l', variableType: 'list', array: [{ key: 'one', data: 1 }] }] });
  await connecting;
  assert.deepEqual(cloud.read('l'), [{ key: 'one', data: 1 }, { key: 'two', data: 2 }]);
});

test('a pre-welcome sequence gap waits for the missing action before releasing connect', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 3000);
  t.after(() => cloud.dispose());
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  const message = (name: string, value: unknown) => socket.onmessage!({ data: '42' + JSON.stringify([name, value]) });
  message('action', { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 12 });
  message('welcome', { seq: 10, variables: [{ id: 'a', variableType: 'variable', value: 10 }] });
  let connected = false;
  void connecting.then(() => { connected = true; });
  await Promise.resolve();
  assert.equal(connected, false);
  assert.equal(cloud.read('a'), 10);
  message('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 11 });
  await connecting;
  assert.equal(cloud.read('a'), 12);
});

test('mixed sequenced and legacy pre-welcome actions retain applicable arrival order', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 1000);
  t.after(() => cloud.dispose());
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  const message = (name: string, value: unknown) => socket.onmessage!({ data: '42' + JSON.stringify([name, value]) });
  message('action', { seq: 11, id: 'a', variableType: 'variable', type: 'set', value: 11 });
  message('action', { id: 'a', variableType: 'variable', type: 'set', value: 99 });
  message('welcome', { seq: 10, variables: [{ id: 'a', variableType: 'variable', value: 10 }] });
  await connecting;
  assert.equal(cloud.read('a'), 99);
});

test('malformed or interrupted welcome chunks never install a partial snapshot', async t => {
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
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['l', 'l']]);
  for (const reason of ['invalid', 'dispose', 'timeout'] as const) {
    const cloud = new CloudClient('work', '', [{ id: 'l', variableType: 'list', array: [{ key: 'old', data: 1 }] }], ids, ids, new Map(), reason === 'timeout' ? 40 : 1000);
    const connecting = cloud.connect();
    for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
    const socket = (cloud as any).ws as Socket;
    const message = socket.onmessage!;
    message({ data: '42' + JSON.stringify(['welcome:begin', { variables: [{ id: 'l', variableType: 'list' }] }]) });
    message({ data: '421' + JSON.stringify(['welcome:chunk', { id: 'l', keys: ['new'], values: [2] }]) });
    assert.deepEqual(socket.sent, ['431[]']);
    if (reason === 'invalid') message({ data: '422' + JSON.stringify(['welcome:chunk', { id: 'l', keys: ['bad'], values: [] }]) });
    if (reason === 'dispose') cloud.dispose();
    await connecting;
    assert.equal(socket.readyState, 3, reason);
    message({ data: '42' + JSON.stringify(['welcome:end']) });
    assert.deepEqual(cloud.read('l'), [{ key: 'old', data: 1 }], reason);
    assert.deepEqual(socket.sent, ['431[]'], 'invalid chunk is not acknowledged');
    cloud.dispose();
  }
});

test('stream progress renews the welcome timeout without reordering list chunks', async t => {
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
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['l', 'l']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 1000);
  t.after(() => cloud.dispose());
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  const message = (name: string, data?: unknown, ack = '') => socket.onmessage!({ data: '42' + ack + JSON.stringify(data === undefined ? [name] : [name, data]) });
  message('welcome:begin', { variables: [{ id: 'l', variableType: 'list' }] });
  await new Promise(resolve => setTimeout(resolve, 600));
  message('welcome:chunk', { id: 'l', keys: ['second'], values: [2] }, '1');
  await new Promise(resolve => setTimeout(resolve, 600));
  message('welcome:chunk', { id: 'l', keys: ['first'], values: [1] }, '2');
  message('welcome:end');
  await connecting;
  assert.equal(socket.readyState, 1, 'progress prevents a false welcome timeout');
  assert.deepEqual(socket.sent, ['431[]', '432[]']);
  assert.deepEqual(cloud.read('l'), [{ key: 'second', data: 2 }, { key: 'first', data: 1 }], 'chunks retain wire order');
});

test('a lost initial sequence eventually releases the queued action', async t => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    constructor(_url: string) {}
    send(_data: string) {}
    close() { this.readyState = 3; }
  }
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 3000);
  t.after(() => cloud.dispose());
  const connecting = cloud.connect();
  for (let i = 0; i < 50 && !(cloud as any).ws; i++) await new Promise(resolve => setTimeout(resolve, 0));
  const socket = (cloud as any).ws as Socket;
  const message = (name: string, value: unknown) => socket.onmessage!({ data: '42' + JSON.stringify([name, value]) });
  message('action', { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 12 });
  message('welcome', { seq: 10, variables: [{ id: 'a', variableType: 'variable', value: 10 }] });
  await connecting;
  assert.equal(cloud.read('a'), 12);
});
