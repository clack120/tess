import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deploymentHash, notifyChange, lockVersion } from '../scripts/check-entryjs-deployment.mjs';

const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
const generation = '1'.repeat(32);
const options = { baseline: a, generation, referenceVersion: '4.0.26', currentVersion: '4.0.27', declaredVersion: '^4.0.26', repository: 'owner/repo', token: 'test-token' };
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
function fakeGithub() {
  const issues = []; let posts = 0;
  const fetcher = async (_url, init) => {
    if (init.method === 'POST') { posts++; const issue = JSON.parse(init.body); issues.unshift(issue); return json(issue); }
    return json(issues);
  };
  return { issues, fetcher, count: () => posts };
}

test('hashes a valid deployed JS body and rejects failed, wrong-type, or short responses', async () => {
  const bytes = new Uint8Array(1_000_000).fill(42);
  assert.equal(await deploymentHash(async () => new Response(bytes, { headers: { 'content-type': 'application/javascript' } })),
    createHash('sha256').update(bytes).digest('hex'));
  for (const response of [new Response('', { status: 503 }), new Response(bytes, { headers: { 'content-type': 'text/html' } }),
    new Response('bad', { headers: { 'content-type': 'application/javascript' } })]) {
    await assert.rejects(() => deploymentHash(async () => response));
  }
  await assert.rejects(() => deploymentHash(async () => { throw new Error('network down'); }), /network down/);
});

test('unchanged deployments are quiet while every observed rollback or redeployment is reported once', async () => {
  const gh = fakeGithub();
  for (const [hash, expected] of [[a,'unchanged'], [b,'reported'], [b,'unchanged'], [a,'reported'], [b,'reported'], [b,'unchanged']]) {
    assert.equal(await notifyChange({ ...options, hash, fetcher: gh.fetcher }), expected);
  }
  assert.equal(gh.count(), 3);
  assert.deepEqual(gh.issues[0].assignees, ['owner']);
  assert.match(gh.issues[0].body, new RegExp(`entryjs-deployment-v3:3:${generation}:${a}:${a}:${b}`));
  assert.match(gh.issues[1].body, new RegExp(`entryjs-deployment-v3:2:${generation}:${a}:${b}:${a}`));
  assert.ok(gh.issues[0].body.includes('4.0.26'));
  assert.ok(gh.issues[0].body.includes('4.0.27'));
  assert.match(gh.issues[0].body, /다른 청크와 리소스는 감시하지 않습니다/);
});

test('closed issues and later pages provide the last observation', async () => {
  let calls = 0;
  const result = await notifyChange({ ...options, hash: b, fetcher: async url => {
    calls++;
    if (/[?&]page=1(?:&|$)/.test(url)) return json(Array.from({ length: 100 }, () => ({ body: '' })));
    return json([{ state: 'closed', body: `<!-- entryjs-deployment-v3:1:${generation}:${a}:${a}:${b} -->` }]);
  } });
  assert.equal(result, 'unchanged'); assert.equal(calls, 2);
});

test('updating the checked-in baseline starts a new comparison without repeating old transitions', async () => {
  const gh = fakeGithub();
  assert.equal(await notifyChange({ ...options, hash: b, fetcher: gh.fetcher }), 'reported');
  assert.equal(await notifyChange({ ...options, baseline: c, hash: c, fetcher: gh.fetcher }), 'unchanged');
  assert.equal(await notifyChange({ ...options, baseline: c, hash: a, fetcher: gh.fetcher }), 'reported');
  assert.match(gh.issues[0].body, new RegExp(`entryjs-deployment-v3:2:${generation}:${c}:${c}:${a}`));
  assert.equal(await notifyChange({ ...options, hash: a, generation: '2'.repeat(32), fetcher: gh.fetcher }), 'unchanged');
});

test('lookup and creation failures do not advance state; accepted creation with lost response is not duplicated', async () => {
  let calls = 0;
  await assert.rejects(() => notifyChange({ ...options, hash: b, fetcher: async () => { calls++; return new Response('', { status: 403 }); } }), /lookup failed/);
  assert.equal(calls, 1);
  const gh = fakeGithub();
  await assert.rejects(() => notifyChange({ ...options, hash: b, fetcher: async (url, init) =>
    init.method === 'POST' ? new Response('', { status: 500 }) : gh.fetcher(url, init) }), /creation failed/);
  assert.equal(gh.issues.length, 0);
  await assert.rejects(() => notifyChange({ ...options, hash: b, fetcher: async (url, init) => {
    if (init.method === 'POST') { await gh.fetcher(url, init); throw Error('response lost'); }
    return gh.fetcher(url, init);
  } }), /response lost/);
  assert.equal(await notifyChange({ ...options, hash: b, fetcher: gh.fetcher }), 'unchanged');
  assert.equal(gh.count(), 1);
});

test('lockfile version is explicit and missing entries fail', () => {
  assert.equal(lockVersion('    "@entrylabs/entry": ["@entrylabs/entry@4.0.26", "", {}],'), '4.0.26');
  assert.throws(() => lockVersion('{}'), /Cannot find/);
});
