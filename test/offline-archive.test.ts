import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { makeTar } from '../packages/compiler/src/bundle.ts';
import { projectFromArchive, readArchive } from '../packages/vm/src/offline/archive.ts';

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
