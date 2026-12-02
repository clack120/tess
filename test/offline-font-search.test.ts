import test from 'node:test';
import assert from 'node:assert/strict';
import { offlineFonts } from '../packages/vm/src/offline/font-search.ts';

test('offline font discovery preserves substring matches for large and small JSON text', () => {
  const faces = ['Nanum Gothic', 'AB', 'ABA', 'BAB', 'a+b', '한글', '', 'missing', 'ab', '(x)', '.*']
    .map((family, id) => ({ family, id }));
  for (const content of ['abab a+b 한글 (x) .*', 'z'.repeat(70_000) + 'abab a+b 한글 (x) .*', 'z'.repeat(70_000)]) {
    const expected = faces.filter(face => face.family === 'Nanum Gothic' || content.includes(face.family.toLowerCase()));
    assert.deepEqual(offlineFonts(faces, content), expected);
  }
});
