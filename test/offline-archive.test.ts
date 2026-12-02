import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { makeTar } from '../packages/compiler/src/bundle.ts';
import { offlineImageModel, offlineModel, projectFromArchive, readArchive } from '../packages/vm/src/offline/archive.ts';

test('offline image model requires every safe weight shard', () => {
  const path = 'learning/models/u/m/1';
  const project = { learning: { type: 'image', url: path } };
  const logisticProject = { learning: { type: 'logisticRegression', url: path } };
  const encoder = new TextEncoder();
  const files = new Map([[`${path}/model.json`, encoder.encode(JSON.stringify({ weightsManifest: [{ paths: ['./weights.bin'] }] }))]]);
  assert.equal(offlineImageModel(project, files), undefined);
  assert.equal(offlineImageModel(logisticProject, files), undefined);
  files.set(`${path}/weights.bin`, new Uint8Array([1, 2]));
  assert.deepEqual([...offlineImageModel(project, files)!.keys()], [`https://playentry.org/uploads/${path}/model.json`, `https://playentry.org/uploads/${path}/weights.bin`]);
  assert.deepEqual([...offlineImageModel(logisticProject, files)!.keys()], [`https://playentry.org/uploads/${path}/model.json`, `https://playentry.org/uploads/${path}/weights.bin`]);
  files.set(`${path}/model.json`, encoder.encode(JSON.stringify({ weightsManifest: [{ paths: ['../bad'] }] })));
  assert.equal(offlineImageModel(project, files), undefined);
});

test('offline model lookup accepts normalized paths and rejects unsafe or inactive models', () => {
  const bytes = new Uint8Array([1, 2]);
  const files = new Map([['learning/models/u/m/1/model.json', bytes]]);
  const project = (url: string, extra = {}) => ({ learning: { type: 'text', url, ...extra } });
  assert.deepEqual(offlineModel(project('/learning/models/u/m/1/'), files), { url: 'https://playentry.org/uploads/learning/models/u/m/1/model.json', data: bytes });
  assert.deepEqual(offlineModel({ learning: { type: 'svm', url: 'learning/models/u/m/1' } }, files), { url: 'https://playentry.org/uploads/learning/models/u/m/1/model.json', data: bytes });
  assert.equal(offlineModel(project('learning/models/u/m/1', { isActive: false }), files), undefined);
  assert.equal(offlineModel(project('learning/models/../../secret'), files), undefined);
  assert.equal(offlineModel(project('https://evil.example/learning/models/u/m/1'), files), undefined);
});

test('오프라인 실행기는 gzip과 비압축 TAR에서 작품과 미디어를 읽는다', async () => {
  const project = { name: '테스트', objects: [] };
  const tar = makeTar([
    { name: 'temp/project.json', data: Buffer.from(JSON.stringify(project)) },
    { name: 'temp/media/고양이.png', data: Buffer.from([0, 1, 255]) },
  ]);
  for (const bytes of [tar, gzipSync(tar)]) {
    const { project: loaded, files } = projectFromArchive(await readArchive(bytes));
    assert.deepEqual(loaded, project);
    assert.deepEqual([...files.get('temp/media/고양이.png')!], [0, 1, 255]);
  }
});

test('잘린 TAR과 작품 JSON이 없는 파일은 오류를 알린다', async () => {
  const tar = makeTar([{ name: 'temp/project.json', data: Buffer.from(JSON.stringify({ objects: [] })) }]);
  await assert.rejects(readArchive(tar.subarray(0, 514)), /끊겼습니다/);
  assert.throws(() => projectFromArchive([]), /project.json/);
  assert.throws(() => projectFromArchive([{ name: 'project.json', data: new TextEncoder().encode('{}') }]), /objects/);
});

test('archive paths reject parent segments after normalization and retain safe dot names', () => {
  const project = { name: 'temp/project.json', data: new TextEncoder().encode('{"objects":[]}') };
  const data = new Uint8Array([1]);
  for (const name of ['..', '../x', 'x/..', 'x/../y', '.\\..\\x', '/x/../y', 'x/../../y', 'x\0y']) {
    assert.throws(() => projectFromArchive([project, { name, data }]), /올바르지 않은 파일 경로/);
  }
  for (const name of ['...', '..x', 'x..', 'x/.../y', 'x/..y', 'x/y..']) {
    assert.equal(projectFromArchive([project, { name, data }]).files.get(name), data);
  }
  assert.throws(() => projectFromArchive([project, { name: './x', data }, { name: '/x', data }]), /중복된 파일 경로/);
});
