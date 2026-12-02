import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { readTar } from '../packages/decompiler/src/tar.ts';
import { localArchiveProject } from '../packages/extension/src/page/local-archive.ts';
import { localArchiveWorkerSource } from '../packages/extension/src/page/local-archive-worker.ts';
import { stub } from './stub.ts';
import { projectFromArchive, readArchive } from '../packages/vm/src/offline/archive.ts';

async function archive(project: unknown, assets: Map<string, Blob>): Promise<Buffer> {
  const chunks: ArrayBuffer[] = [];
  let resolve!: () => void, reject!: (error: Error) => void;
  const done = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  const names = [...assets.keys()];
  const scope = vm.createContext({ TextEncoder, Blob, ReadableStream, CompressionStream, Uint8Array,
    postMessage(data: any) {
      if (data.type === 'asset') queueMicrotask(() => scope.onmessage({ data: { type: 'asset', id: data.id, blob: assets.get(names[data.id]!) } }));
      else if (data.type === 'chunk') chunks.push(data.bytes);
      else if (data.type === 'done') resolve();
      else if (data.type === 'error') reject(new Error(data.message));
    } });
  vm.runInContext(localArchiveWorkerSource(), scope);
  scope.onmessage({ data: { type: 'start', project, names } }); await done;
  return Buffer.from(await new Blob(chunks).arrayBuffer());
}
function work() {
  return { id: 'work', name: '작품', thumb: null, scenes: [], variables: [], functions: [], messages: [],
    objects: [{ id: 'actor', script: '[[{"id":"block","type":"when_run_button_click","params":[]}]]',
      sprite: { pictures: [{ id: 'p', filename: 'aabbpicture', imageType: 'svg', dimension: { width: 10, height: 20 } }],
        sounds: [{ id: 's', filename: 'ccddsound', ext: '.wav', duration: 1 }] } }] };
}

test('local archives include the trained text model at the path used by the offline player', async t => {
  stub(t, globalThis, 'location' as never, { origin: 'https://playentry.org', href: 'https://playentry.org/ws/work' });
  const original = { ...work(), learning: { type: 'text', isActive: true, url: 'learning/models/user/model/1', classes: [{ name: 'a' }] } };
  const { project, assets } = localArchiveProject(original);
  const item = assets.find(asset => asset.label === 'AI 텍스트 학습 모델');
  assert.equal(item?.url, 'https://playentry.org/uploads/learning/models/user/model/1/model.json');
  assert.equal(item?.name, 'learning/models/user/model/1/model.json');
  assert.equal(item?.optional, undefined);
  const files = new Map(assets.map(asset => [asset.name, new Blob([asset === item ? '{"categories":{"a":true}}' : 'asset'])]));
  const loaded = projectFromArchive(await readArchive(await archive(project, files)));
  assert.deepEqual(loaded.project.learning, original.learning);
  assert.equal(new TextDecoder().decode(loaded.files.get(item!.name)), '{"categories":{"a":true}}');
});

test('unsafe or inactive AI model URLs are never requested during local archive creation', t => {
  stub(t, globalThis, 'location' as never, { origin: 'https://playentry.org' });
  for (const learning of [
    { type: 'text', url: 'https://evil.example/model' },
    { type: 'text', url: 'learning/models/../../secret' },
    { type: 'text', isActive: false, url: 'learning/models/user/model/1' },
  ]) {
    assert.equal(localArchiveProject({ ...work(), learning }).assets.some(asset => asset.label === 'AI 텍스트 학습 모델'), false);
  }
});

test('local archives include numeric classifiers for offline inference', t => {
  stub(t, globalThis, 'location' as never, { origin: 'https://playentry.org' });
  const { assets } = localArchiveProject({ ...work(), learning: { type: 'number', url: 'learning/models/u/m/7' } });
  const item = assets.find(asset => asset.label === 'AI 숫자 학습 모델');
  assert.equal(item?.name, 'learning/models/u/m/7/model.json');
  assert.equal(item?.url, 'https://playentry.org/uploads/learning/models/u/m/7/model.json');
});

test('local export produces a native gzip/TAR archive, preserves UTF-8 metadata and packages undecodable media bytes unchanged', async t => {
  stub(t, globalThis, 'location' as never, { origin: 'https://playentry.org', href: 'https://playentry.org/ws/work' });
  const original = work(), before = JSON.stringify(original);
  const { project, assets } = localArchiveProject(original);
  assert.equal(assets.length, 4);
  assert.ok(assets.every(asset => asset.url.startsWith('https://playentry.org/uploads/')));
  const bytes = new Uint8Array([0, 255, 8, 19]);
  const files = new Map(assets.map(asset => [asset.name, new Blob([bytes])]));
  const compressed = await archive(project, files);
  assert.deepEqual([...compressed.subarray(0, 10)], [0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255]);
  const tar = gunzipSync(compressed);
  assert.equal(tar.subarray(0, 6).toString(), 'temp/\0');
  assert.equal(tar.subarray(100, 108).toString(), '000755 \0');
  assert.equal(tar.subarray(108, 124).some(Boolean), false);
  assert.equal(tar.subarray(136, 148).some(Boolean), false);
  assert.equal(tar.subarray(148, 157).toString(), '005572 \x005');
  assert.equal(tar.subarray(265, 329).some(Boolean), false);
  assert.equal(tar.subarray(512, 520).toString(), 'temp/aa/');
  const entries = await readTar(compressed);
  const exported = JSON.parse(entries.find(entry => entry.name === 'temp/project.json')!.data.toString());
  assert.equal(exported.name, '작품');
  assert.equal(exported.objects[0].script, original.objects[0]!.script);
  for (const asset of assets) assert.deepEqual(entries.find(entry => entry.name === asset.name)!.data, Buffer.from(bytes));
  assert.ok(exported.objects[0].sprite.pictures[0].fileurl.startsWith('temp/aa/bb/image/'));
  assert.equal(exported.objects[0].sprite.sounds[0].fileurl, 'temp/cc/dd/sound/ccddsound.wav');
  assert.equal(JSON.stringify(original), before, 'saving must not rewrite the editor model');
});

test('local archives accept JSON larger than the server save limit without compacting script defaults', async () => {
  const project = { name: 'large', text: '한'.repeat(5_600_000), script: '[[{"readOnly":null,"params":[]}]]' };
  const entries = await readTar(await archive(project, new Map()));
  const json = entries[0]!.data;
  assert.ok(json.length > 16_730_000);
  const restored = JSON.parse(json.toString());
  assert.equal(restored.text, project.text); assert.equal(restored.script, project.script);
});

test('repeated media is packaged once and unsafe archive paths are rejected', t => {
  stub(t, globalThis, 'location' as never, { origin: 'https://playentry.org', href: 'https://playentry.org/ws/work' });
  const project = work(); project.objects.push(structuredClone(project.objects[0]!));
  assert.equal(localArchiveProject(project).assets.length, 4);
  project.objects[0]!.sprite.pictures[0]!.filename = '../../outside';
  assert.throws(() => localArchiveProject(project), /파일명/);
});

test('native empty zero-duration sound slots preserve metadata and do not block saving or request nonexistent files', async t => {
  stub(t, globalThis, 'location' as never, { origin: 'https://playentry.org', href: 'https://playentry.org/ws/work' });
  const original = work();
  const empty = { id: 'empty', name: 'empty slot', filename: '', ext: '.mp3', duration: 0 };
  original.objects[0]!.sprite.sounds.push(empty);
  const before = JSON.stringify(original);
  const { project, assets } = localArchiveProject(original);
  assert.equal(assets.length, 4);
  assert.ok(assets.every(asset => !asset.url.includes('/.mp3')));
  const entries = await readTar(await archive(project, new Map(assets.map(asset => [asset.name, new Blob(['original bytes'])]))));
  const restored = JSON.parse(entries.find(entry => entry.name === 'temp/project.json')!.data.toString());
  assert.deepEqual(restored.objects[0].sprite.sounds[1], empty);
  assert.equal(JSON.stringify(original), before);
});

test('a playable sound with missing source metadata reports the object and sound instead of silently omitting it', t => {
  stub(t, globalThis, 'location' as never, { origin: 'https://playentry.org', href: 'https://playentry.org/ws/work' });
  const original = work();
  original.objects[0]!.sprite.sounds[0]!.filename = '';
  assert.throws(() => localArchiveProject(original), /오브젝트 'actor'의 소리 's'.*파일명/);
});
