import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { assembleEntryArchive, downloadEntryArchive, requestSavedProject } from '../packages/cli/src/download.ts';
import { readTar } from '../packages/decompiler/src/tar.ts';

const body = '{"content":{"objects":[{"id":"a","unknown":[2,1]}],"scenes":[{"id":"s"}]},"name":"원본"}';

test('the CLI posts the original request and writes exact archive bytes after a retry', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'entry-download-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const output = path.join(folder, 'work.ent');
  const archive = gzipSync('original archive bytes');
  let calls = 0;
  const delays: number[] = [];
  const request: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://playentry.org/rest/project/download');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.body, body);
    if (++calls === 1) return new Response(null, { status: 503 });
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(archive.subarray(0, 1));
        controller.enqueue(archive.subarray(1));
        controller.close();
      },
    }));
  };
  const size = await downloadEntryArchive(body, output, {
    fetch: request, retryDelayMs: 0, retry: (_, attempt) => { delays.push(attempt); },
  });
  assert.equal(size, archive.byteLength);
  assert.deepEqual(await readFile(output), archive);
  assert.equal(calls, 2);
  assert.deepEqual(delays, [1]);
  assert.deepEqual(await readdir(folder), ['work.ent']);
  await assert.rejects(downloadEntryArchive(body, output, { fetch: request }), /이미 있습니다/);
  assert.equal(calls, 2);
});

test('the CLI rejects a successful HTML response and leaves no output', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'entry-download-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const output = path.join(folder, 'work.ent');
  await assert.rejects(downloadEntryArchive(body, output, {
    fetch: async () => new Response('<html>Sign in</html>'),
  }), /압축 파일이 아닙니다/);
  assert.deepEqual(await readdir(folder), []);
});

test('local download fetches media, uses the native archive layout and preserves an explicit project user', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'entry-download-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const output = path.join(folder, 'work.ent');
  const picture = { filename: 'aabbpicture', fileurl: 'https://other.test/uploads/picture.png' };
  const content = { user: 'stored-id', likeCnt: 12, scenes: [], objects: [{ sprite: { pictures: [picture] } }] };
  const calls: string[] = [];
  const size = await assembleEntryArchive(JSON.stringify({ content, name: '작품' }), output, {
    fetch: async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, 'error');
      return String(url).includes('/thumb/') ? new Response(null, { status: 404 }) : new Response('untouched media');
    },
  });
  // The CDN first; the origin only for what the CDN does not have.
  assert.deepEqual(calls, [
    'https://entry-cdn.pstatic.net/uploads/aa/bb/image/aabbpicture.png',
    'https://entry-cdn.pstatic.net/uploads/aa/bb/thumb/aabbpicture.png',
    'https://playentry.org/uploads/aa/bb/thumb/aabbpicture.png',
  ]);
  const archive = await readFile(output);
  assert.equal(size, archive.length);
  const entries = await readTar(archive);
  assert.deepEqual(entries.map(entry => entry.name), ['temp/project.json', 'temp/aa/bb/image/aabbpicture.png']);
  assert.equal(entries[1]!.data.toString(), 'untouched media');
  const project = JSON.parse(entries[0]!.data.toString());
  assert.equal(project.name, '작품');
  assert.equal(project.user, 'stored-id');
  assert.equal(project.isopen, true);
  assert.equal(project.likeCnt, 0);
  assert.equal(project.objects[0].sprite.pictures[0].fileurl, entries[1]!.name);
});

test('local download includes the model and reports model download failures without leaving an archive', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'entry-download-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const output = path.join(folder, 'work.ent');
  const request = JSON.stringify({ name: 'AI', content: { objects: [], scenes: [], learning: {
    type: 'text', isActive: true, url: 'learning/models/user/model/1',
  } } });
  await assert.rejects(assembleEntryArchive(request, output, { fetch: async () => new Response('', { status: 404 }) }), /AI 텍스트 학습 모델[\s\S]*HTTP 404/);
  assert.deepEqual(await readdir(folder), []);
  let requested = '';
  await assembleEntryArchive(request, output, { fetch: async url => { requested = String(url); return Response.json({ categories: {} }); } });
  assert.equal(requested, 'https://entry-cdn.pstatic.net/uploads/learning/models/user/model/1/model.json');
  const entries = await readTar(await readFile(output));
  assert.deepEqual(JSON.parse(entries.find(entry => entry.name === 'learning/models/user/model/1/model.json')!.data.toString()), { categories: {} });
});

test('local image download includes every manifest weight and rejects unsafe paths', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'entry-image-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const output = path.join(folder, 'image.ent');
  const request = JSON.stringify({ name: 'AI', content: { objects: [], scenes: [], learning: { type: 'image', url: 'learning/models/u/m/1' } } });
  let calls: string[] = [];
  await assembleEntryArchive(request, output, { fetch: async url => {
    calls.push(String(url));
    return String(url).endsWith('model.json') ? Response.json({ weightsManifest: [{ paths: ['./weights.bin'] }] }) : new Response('weight data');
  } });
  assert.equal(calls.length, 2);
  const entries = await readTar(await readFile(output));
  assert.equal(entries.find(entry => entry.name === 'learning/models/u/m/1/weights.bin')?.data.toString(), 'weight data');
  const invalid = path.join(folder, 'invalid.ent');
  await assert.rejects(assembleEntryArchive(request, invalid, { fetch: async () => Response.json({ weightsManifest: [{ paths: ['../secret'] }] }) }), /경로/);
  assert.deepEqual(await readdir(folder), ['image.ent']);
});

test('a public project lookup sends only the anonymous CSRF cookie to Entry', async () => {
  const id = '6a4bb5341503c832186dc170';
  const original = { id, name: 'osu!', objects: [], scenes: [], learning: { keep: true }, parent: { id: 'root' } };
  const calls: string[] = [];
  const request: typeof fetch = async (url, options) => {
    calls.push(String(url));
    if (calls.length === 1) {
      const headers = new Headers();
      headers.append('set-cookie', '_csrf=anonymous; Path=/');
      headers.append('set-cookie', 'ETR_SID=ignored; HttpOnly');
      return new Response('<meta name="csrf-token" content="token"/>', { headers });
    }
    const headers = new Headers(options?.headers);
    assert.equal(headers.get('cookie'), '_csrf=anonymous');
    assert.equal(headers.get('csrf-token'), 'token');
    assert.equal(options?.redirect, 'error');
    assert.equal(JSON.parse(String(options?.body)).variables.id, id);
    return Response.json({ data: { project: original } });
  };
  const payload = JSON.parse(await requestSavedProject(id, request));
  assert.deepEqual(calls, [
    `https://playentry.org/ws/${id}?type=normal&mode=block&lang=ko`,
    'https://playentry.org/graphql/SELECT_PROJECT',
  ]);
  assert.equal(payload.content.parent, id);
  assert.equal(payload.content.origin, 'root');
  assert.equal('user' in payload.content, false);
  assert.deepEqual(payload.content.externalModules, []);
  assert.deepEqual(payload.content.externalModulesLite, []);
  assert.deepEqual(payload.content.learning, original.learning);
});

test('local download waits out a 429 and leaves out media the server no longer has', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'entry-download-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const output = path.join(folder, 'work.ent');
  const pictures = [{ filename: 'aabbkept' }, { filename: 'ccddgone' }];
  const content = { scenes: [], objects: [{ sprite: { pictures } }] };
  let limited = false;
  const missing: string[] = [];
  await assembleEntryArchive(JSON.stringify({ content, name: '작품' }), output, {
    missing,
    fetch: async url => {
      const href = String(url);
      if (href.includes('/thumb/') || href.includes('ccddgone')) return new Response(null, { status: 404 });
      if (!limited) {
        limited = true;
        return new Response(null, { status: 429, headers: { 'retry-after': '1' } });
      }
      return new Response('kept');
    },
  });
  const entries = await readTar(await readFile(output));
  assert.deepEqual(entries.map(entry => entry.name), ['temp/project.json', 'temp/aa/bb/image/aabbkept.png']);
  assert.equal(missing.length, 1);
  assert.match(missing[0]!, /ccddgone/);
});
