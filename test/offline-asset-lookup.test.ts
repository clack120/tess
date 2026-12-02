import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniqueAssetSuffix } from '../packages/vm/src/offline/asset-lookup.ts';

describe('offline archive asset suffix lookup', () => {
  test('returns the only matching archive path', () => {
    const files = new Map([['uploads/images/a.png', 1], ['b.png', 2]]);
    assert.equal(uniqueAssetSuffix(files, 'https://example.invalid/uploads/images/a.png'), 1);
    assert.equal(uniqueAssetSuffix(files, 'https://example.invalid/uploads/images/missing.png'), undefined);
  });

  test('rejects ambiguous suffixes regardless of archive ordering', () => {
    for (const files of [new Map([['a.png', 1], ['images/a.png', 2]]), new Map([['images/a.png', 2], ['a.png', 1]])]) {
      assert.equal(uniqueAssetSuffix(files, 'uploads/images/a.png'), undefined);
    }
  });

  test('matches the original suffix scan for varied paths and empty file values', () => {
    const files = new Map([['', 0], ['a', 1], ['a/b', 2], ['b', 3], ['/a', 4], ['x//b', 5]]);
    for (const url of ['', '/', 'a', '/a', '//a', 'x/a/b', 'x//b', 'no/match', 'x/']) {
      const matches = [...files.keys()].filter(name => url.endsWith('/' + name));
      assert.equal(uniqueAssetSuffix(files, url), matches.length === 1 ? files.get(matches[0]!) : undefined);
    }
  });
});
