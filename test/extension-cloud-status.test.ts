import test from 'node:test';
import assert from 'node:assert/strict';
import { stub } from './stub.ts';
import { CloudClient, cloudStatusMessage } from '../packages/extension/src/page/cloud.ts';

class Socket {
  static OPEN = 1;
  static sockets: Socket[] = [];
  readyState = 1;
  sent: string[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  constructor(_url: string) { Socket.sockets.push(this); }
  send(data: string) { this.sent.push(data); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.(); }
  event(name: string, payload?: unknown) { this.onmessage?.({ data: '42' + JSON.stringify([name, payload]) }); }
}
async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error('condition was not reached');
}
function setup(t: any) {
  Socket.sockets = [];
  stub(t, globalThis, 'WebSocket', Socket);
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: { cloudServerInfo: { url: 'https://example.test', query: 'fixture' } } })));
  const ids = new Map([['a', 'a'], ['l', 'l']]);
  const cloud = new CloudClient('work', '', [], ids, ids, new Map(), 100);
  t.after(() => cloud.dispose());
  return cloud;
}
const snapshot = (value = 1) => ({ seq: 10, variables: [
  { id: 'a', variableType: 'variable', value },
  { id: 'l', variableType: 'list', array: [] },
] });
async function ready(cloud: CloudClient) {
  const connecting = cloud.connect();
  await until(() => Socket.sockets.length === 1);
  Socket.sockets[0]!.event('welcome', snapshot());
  await connecting;
  return Socket.sockets[0]!;
}
test('connection status distinguishes failures, uncertain acknowledgements and disposal', async t => {
  const cloud = setup(t); const states: string[] = [];
  cloud.setStatusListener(state => states.push(state));
  const socket = await ready(cloud);
  const pending = cloud.applyRealtime('a', { type: 'set', value: 12 });
  socket.close();
  await assert.rejects(pending, /connection closed/);
  assert.deepEqual(states, ['idle', 'connected', 'uncertain']);
  assert.match(cloudStatusMessage('uncertain'), /서버 반영 여부/);
  assert.equal(socket.sent.length, 1);
  cloud.dispose();
  assert.equal(states.at(-1), 'uncertain');
});

test('clean socket closure and deliberate disposal are distinct', async t => {
  const cloud = setup(t); const states: string[] = [];
  cloud.setStatusListener(state => states.push(state));
  const socket = await ready(cloud);
  socket.close();
  assert.equal(states.at(-1), 'offline');
  assert.match(cloudStatusMessage('offline'), /동기화되지 않습니다/);
  const other = setup(t); const otherStates: string[] = [];
  other.setStatusListener(state => otherStates.push(state));
  await ready(other);
  other.dispose();
  assert.equal(otherStates.at(-1), 'disposed');
  assert.equal(cloudStatusMessage('disposed'), '');
});


test('metadata failure reports offline without opening a socket', async t => {
  const cloud = setup(t); const states: string[] = [];
  stub(t, globalThis, 'fetch', async () => new Response(JSON.stringify({ data: {} })));
  cloud.setStatusListener(state => states.push(state));
  await cloud.connect();
  assert.deepEqual(states, ['idle', 'offline']);
  assert.equal(Socket.sockets.length, 0);
});

test('disposing a connection with an unconfirmed operation reports uncertainty', async t => {
  const cloud = setup(t); const states: string[] = [];
  cloud.setStatusListener(state => states.push(state));
  await ready(cloud);
  const pending = cloud.applyRealtime('a', { type: 'set', value: 12 });
  cloud.dispose();
  await assert.rejects(pending, /connection closed/);
  assert.equal(states.at(-1), 'uncertain');
});


test('offline mode reports a sequenced acknowledgement still waiting in a gap', async t => {
  const cloud = setup(t); const states: string[] = [];
  cloud.setStatusListener(state => states.push(state));
  const socket = await ready(cloud);
  const pending = cloud.applyRealtime('a', { type: 'set', value: 42 });
  socket.onmessage?.({ data: '430' + JSON.stringify([true, { seq: 12, id: 'a', variableType: 'variable', type: 'set', value: 42 }]) });
  socket.event('changeMode', 'offline');
  await assert.rejects(pending, /connection closed/);
  assert.equal(states.at(-1), 'uncertain');
  assert.equal(socket.sent.length, 1);
});

test('status observers cannot interrupt connection or remain attached after disposal', async t => {
  const cloud = setup(t);
  assert.doesNotThrow(() => cloud.setStatusListener(() => { throw new Error('observer'); }));
  await ready(cloud);
  const states: string[] = [];
  cloud.setStatusListener(state => states.push(state));
  cloud.dispose();
  const count = states.length;
  cloud.dispose();
  assert.equal(states.length, count);
  assert.equal(states.at(-1), 'disposed');
});
