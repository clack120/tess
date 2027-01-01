import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import { makeTar } from '@entropy/compiler';
import { readTar } from '@entropy/decompiler';
import { EntrySession } from '../packages/cli/src/entry-session.ts';
import { readInputs, sourceFromEnt, upload } from '../packages/cli/src/upload.ts';

const CDN = 'https://entry-cdn.pstatic.net';

function archive(pictures: { name: string; filename: string; bytes: Buffer }[]): Buffer {
  const project = {
    name: '작품', scenes: [{ id: 's', name: '장면 1' }],
    objects: [{ id: 'o', name: '오브젝트', sprite: {
      pictures: pictures.map(({ name, filename }, index) => ({
        id: `p${index}`, name, filename, imageType: 'png',
        fileurl: `temp/${filename.slice(0, 2)}/${filename.slice(2, 4)}/image/${filename}.png`,
      })),
      sounds: [],
    } }],
  };
  return gzipSync(makeTar([
    { name: 'temp/project.json', data: Buffer.from(JSON.stringify(project)) },
    ...pictures.map(({ filename, bytes }) => ({
      name: `temp/${filename.slice(0, 2)}/${filename.slice(2, 4)}/image/${filename}.png`, data: bytes,
    })),
  ]));
}

test('plain TAR stays independent if caller changes its header during parsing', async () => {
  const input = gunzipSync(archive([{ name: 'first', filename: 'aaaafirst', bytes: Buffer.from('first asset') }]));
  const pending = sourceFromEnt(input);
  input[0] = 0x1f; input[1] = 0x8b;
  const source = await pending;
  const data = source.files.get('temp/aa/aa/image/aaaafirst.png')!;
  const assetOffset = input.indexOf(Buffer.from('first asset'));
  assert.ok(assetOffset > 0);
  input[assetOffset] = 0x46;
  assert.equal(data.toString(), 'first asset');
});

test('archive upload files retain byte boundaries and are independent of the input archive', async () => {
  const compressed = archive([
    { name: 'first', filename: 'aaaafirst', bytes: Buffer.from('first asset') },
    { name: 'second', filename: 'bbbbsecond', bytes: Buffer.from('second asset') },
  ]);
  for (const input of [compressed, gunzipSync(compressed)]) {
    const source = await sourceFromEnt(input);
    const first = source.files.get('temp/aa/aa/image/aaaafirst.png')!;
    const second = source.files.get('temp/bb/bb/image/bbbbsecond.png')!;
    assert.equal(first.toString(), 'first asset');
    assert.equal(second.toString(), 'second asset');
    const originalInput = Buffer.from(input);
    first[0] = 0x46;
    assert.equal(second.toString(), 'second asset');
    assert.deepEqual(input, originalInput);
    input.fill(0);
    assert.equal(first.toString(), 'First asset');
    assert.equal(second.toString(), 'second asset');
  }
});

/** A fake playentry.org: sign-in, a CDN holding `stored`, the import and delete routes. */
function fakeEntry(stored: Map<string, Buffer>) {
  const calls: string[] = [];
  const imported: string[][] = [];
  const deleted: string[] = [];
  let cookie = '';
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push(`${init?.method ?? 'GET'} ${url.origin === CDN ? 'cdn' : ''}${url.pathname}`);
    if (url.origin === CDN) {
      const bytes = stored.get(url.pathname);
      if (!bytes) return new Response(null, { status: 404 });
      return new Response(init?.method === 'HEAD' ? null : new Uint8Array(bytes), { headers: { 'content-length': String(bytes.length) } });
    }
    if (url.pathname === '/signin') {
      const response = new Response('<meta name="csrf-token" content="csrf"/><script id="__NEXT_DATA__" type="application/json">{"buildId":"build1"}</script>');
      response.headers.append('set-cookie', '_csrf=a; Path=/');
      return response;
    }
    if (url.pathname === '/graphql/SIGNIN_BY_USERNAME') {
      assert.equal(headers.get('csrf-token'), 'csrf');
      const response = Response.json({ data: { signinByUsername: { id: 'u1', nickname: 'tester' } } });
      // Entry clears a cookie and sets the session in the same reply.
      response.headers.append('set-cookie', 'ETR_CHK=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/');
      response.headers.append('set-cookie', 'ETR_SID=session; Path=/');
      return response;
    }
    if (url.pathname === '/_next/data/build1/ko.json') {
      cookie = headers.get('cookie') ?? '';
      return Response.json({ pageProps: {}, initialState: { common: { user: { xToken: 'token' } } } });
    }
    if (url.pathname === '/rest/project/upload') {
      const file = (init?.body as FormData).get('projects') as File;
      const entries = await readTar(gunzipSync(Buffer.from(await file.arrayBuffer())));
      const project = JSON.parse(Buffer.from(entries[0]!.data).toString());
      imported.push(entries.slice(1).map(entry => entry.name));
      for (const entry of entries.slice(1)) {
        const remote = entry.name.replace(/^temp\//, '/uploads/').replace('/sound/', '/');
        if (!stored.has(remote)) stored.set(remote, Buffer.from(entry.data));
      }
      return Response.json({ ...project, _id: 'carrier00000000000000000' });
    }
    if (url.pathname === '/graphql/DELETE_PROJECT') {
      assert.equal(headers.get('x-token'), 'token');
      deleted.push(JSON.parse(String(init?.body)).variables.id);
      return Response.json({ data: { deleteProject: { status: 0, result: { success: 'ok' } } } });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { request, calls, imported, deleted, cookie: () => cookie };
}

test('upload stores WebP and Ogg bytes under .png and .mp3 names', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'entry-upload-media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvBgABEAdQqKLUsoCBiOh/AAA=', 'base64');
  const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(44)]);
  const picture = path.join(dir, 'picture.webp');
  const samePicture = path.join(dir, 'same-picture.png');
  const sound = path.join(dir, 'sound.ogg');
  await Promise.all([writeFile(picture, webp), writeFile(samePicture, webp), writeFile(sound, ogg)]);

  const stored = new Map<string, Buffer>();
  const entry = fakeEntry(stored);
  const target = { kind: 'files-only' } as const;
  const session = await EntrySession.signIn('user', 'pass', entry.request);
  const result = await upload(await readInputs([picture, samePicture, sound], target), {
    target, session, fetch: entry.request, log: () => {},
  });
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.pictures.length, 1);
  assert.equal(result.sounds.length, 1);
  assert.equal(result.pictures[0]!.imageType, 'png');
  assert.equal(result.sounds[0]!.ext, '.mp3');
  assert.match(String(result.pictures[0]!.fileurl), /\.png$/);
  assert.match(String(result.sounds[0]!.fileurl), /\.mp3$/);
  assert.deepEqual(stored.get(String(result.pictures[0]!.fileurl)), webp);
  assert.deepEqual(stored.get(String(result.sounds[0]!.fileurl)), ogg);
});

test('raw assets skip files already on the server, rename taken names and delete the carrier', async t => {
  const mine = Buffer.from('my picture');
  const theirs = Buffer.from('someone else');
  const kept = Buffer.from('already there');
  const stored = new Map([
    ['/uploads/aa/aa/image/aaaataken.png', theirs],
    ['/uploads/bb/bb/image/bbbbkept.png', kept],
  ]);
  const entry = fakeEntry(stored);
  const session = await EntrySession.signIn('tester', 'secret', entry.request);
  // The cleared cookie is dropped, not sent back empty.
  assert.equal(entry.cookie(), '_csrf=a; ETR_SID=session');

  const folder = await mkdtemp(path.join(tmpdir(), 'entry-upload-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const file = path.join(folder, 'work.ent');
  await writeFile(file, archive([
    { name: 'mine', filename: 'aaaataken', bytes: mine },
    { name: 'kept', filename: 'bbbbkept', bytes: kept },
  ]));
  const target = { kind: 'files-only' } as const;
  const result = await upload(await readInputs([file], target), { target, session, fetch: entry.request, log: () => {} });

  const renamed = '958b6ccf3c0973e231962e1c7fef1d97';
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.reused, ['bbbbkept']);
  assert.deepEqual(entry.imported, [[`temp/${renamed.slice(0, 2)}/${renamed.slice(2, 4)}/image/${renamed}.png`]]);
  assert.deepEqual(entry.deleted, ['carrier00000000000000000']);
  assert.deepEqual(result.pictures.map(picture => picture.filename), [renamed, 'bbbbkept']);
  assert.equal(result.pictures[0]!.fileurl, `/uploads/${renamed.slice(0, 2)}/${renamed.slice(2, 4)}/image/${renamed}.png`);
  assert.equal(stored.get('/uploads/aa/aa/image/aaaataken.png'), theirs);
});

test('a taken XXH3 name uses a 64-character BLAKE3 name, then a random name if both are taken', async () => {
  const bytes = Buffer.from('picture data');
  const other = Buffer.from('other bytes!');
  const primary = '6de844c6945a2bf5b5386afea2438394';
  const fallback = 'c1befa9a29e03151ef0bd6d27e783c417ba87dade801056061c612cc3a82402f';
  const remotePath = (name: string) => `/uploads/${name.slice(0, 2)}/${name.slice(2, 4)}/image/${name}.png`;
  const target = { kind: 'files-only' } as const;
  for (const bothTaken of [false, true]) {
    const stored = new Map([[remotePath(primary), other]]);
    if (bothTaken) stored.set(remotePath(fallback), other);
    const entry = fakeEntry(stored);
    const session = await EntrySession.signIn('tester', 'secret', entry.request);
    const source = await sourceFromEnt(archive([{ name: 'asset', filename: 'OldFileName', bytes }]));
    const result = await upload(source, { target, session, fetch: entry.request, log: () => {} });
    const name = String(result.pictures[0]!.filename);
    assert.deepEqual(result.failed, []);
    assert.ok(entry.calls.includes(`GET cdn${remotePath(primary)}`));
    assert.deepEqual(stored.get(remotePath(primary)), other);
    assert.deepEqual(stored.get(remotePath(name)), bytes);
    if (bothTaken) {
      assert.deepEqual(stored.get(remotePath(fallback)), other);
      assert.match(name, /^[0-9a-f]{32}$/);
      assert.notEqual(name, primary);
    } else {
      assert.equal(name, fallback);
      assert.match(name, /^[0-9a-f]{64}$/);
    }
  }
});

test('verification survives separate uploads and retains the published path case', async t => {
  const bytes = Buffer.from('picture');
  const remotePath = '/uploads/Ab/Cd/image/AbCdPicture.png';
  const entry = fakeEntry(new Map([[remotePath, bytes]]));
  const session = await EntrySession.signIn('tester', 'secret', entry.request);
  const folder = await mkdtemp(path.join(tmpdir(), 'entry-asset-cache-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const file = path.join(folder, 'verified.jsonl');
  const run = async (verificationCache: string | false) => upload(await sourceFromEnt(archive([
    { name: 'first', filename: 'AbCdPicture', bytes },
    { name: 'second', filename: 'otherPicture', bytes },
  ])), { target: { kind: 'files-only' }, session, fetch: entry.request, log: () => {}, verificationCache });
  assert.deepEqual((await run(file)).reused, ['AbCdPicture']);
  assert.equal(entry.calls.filter(call => call.includes('cdn')).length, 2);
  assert.deepEqual((await run(file)).reused, ['AbCdPicture']);
  assert.equal(entry.calls.filter(call => call.includes('cdn')).length, 2);
  assert.deepEqual((await run(false)).reused, ['AbCdPicture']);
  assert.equal(entry.calls.filter(call => call.includes('cdn')).length, 4);
  assert.deepEqual(entry.imported, []);
});

test('SVG and its player PNG travel together in the .ent', async () => {
  const entry = fakeEntry(new Map());
  const session = await EntrySession.signIn('tester', 'secret', entry.request);
  const target = { kind: 'files-only' } as const;
  const makeSource = () => ({
    project: { objects: [{ sprite: { pictures: [{
      filename: 'aaaashape', name: 'shape', imageType: 'svg',
      fileurl: 'temp/aa/aa/image/aaaashape.svg', pngurl: 'temp/aa/aa/image/aaaashape.png',
    }] } }] },
    files: new Map([
      ['temp/aa/aa/image/aaaashape.svg', Buffer.from('<svg width="2" height="2"></svg>')],
      ['temp/aa/aa/image/aaaashape.png', Buffer.from('player PNG')],
    ]),
  });
  const missing = makeSource();
  missing.files.delete('temp/aa/aa/image/aaaashape.png');
  const options = { target, session, fetch: entry.request, log: () => {} };
  await assert.rejects(upload(missing, options), /SVG와 같은 이름의 PNG/);
  assert.deepEqual(entry.imported, []);
  const result = await upload(makeSource(), options);
  const name = String(result.pictures[0]!.filename);
  const prefix = `${name.slice(0, 2)}/${name.slice(2, 4)}/image/${name}`;
  assert.deepEqual(result.failed, []);
  assert.deepEqual(entry.imported, [[`temp/${prefix}.svg`, `temp/${prefix}.png`]]);
  assert.equal(result.pictures[0]!.pngurl, `/uploads/${prefix}.png`);
  assert.deepEqual(entry.calls.filter(call => call.includes('/rest/')), ['POST /rest/project/upload']);
});

test('a project JSON whose picture is neither beside it nor on Entry is not uploaded', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'entry-upload-test-'));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const entry = fakeEntry(new Map([['/uploads/bb/bb/image/bbbbkept.png', Buffer.from('on entry')]]));
  const session = await EntrySession.signIn('tester', 'secret', entry.request);
  const project = { name: '작품', scenes: [], objects: [{ id: 'o', name: '오브젝트', sprite: { sounds: [], pictures: [
    { id: 'a', name: 'kept', filename: 'bbbbkept', imageType: 'png', fileurl: null },
    { id: 'b', name: 'lost', filename: 'ccccgone', imageType: 'png', fileurl: null },
  ] } }] };
  const file = path.join(folder, 'project.json');
  await writeFile(file, JSON.stringify(project));
  const target = { kind: 'project', id: '0123456789abcdef01234567' } as const;
  await assert.rejects(upload(await readInputs([file], target), { target, session, fetch: entry.request, log: () => {} }),
    /lost.*ccccgone/s);
  assert.deepEqual(entry.calls.filter(call => call.includes('graphql/UPDATE') || call.includes('rest/')), []);
});

test('the size check counts what MongoDB stores, not the escaped JSON', async () => {
  const { bsonSize } = await import('../packages/cli/src/upload.ts');
  assert.equal(bsonSize({}), 5);
  assert.equal(bsonSize({ a: 'xy' }), 5 + 1 + 2 + 4 + 2 + 1);
  assert.equal(bsonSize({ n: 1, b: true, z: null, l: ['q'] }), 5 + (1 + 2 + 8) + (1 + 2 + 1) + (1 + 2) + (1 + 2 + (5 + 1 + 2 + 4 + 1 + 1)));
  // A script full of quotes: JSON doubles its escapes, BSON keeps the text.
  const script = JSON.stringify([[{ type: 'text', params: ['"'.repeat(1000)] }]]);
  const project = { objects: [{ script }] };
  assert.ok(JSON.stringify(project).length > 2 * script.length - 100);
  assert.ok(bsonSize(project) < script.length + 100);
});
