import test from 'node:test';
import assert from 'node:assert/strict';
import { sameMedia, uploadedFilename } from '../packages/cli/src/upload.ts';

const local = Buffer.from('<svg width="20"><circle cx="10" r="9" fill="#333"/><path d="M1 2"/></svg>\n');
const cdn = Buffer.from('<svg width="20"><circle cx="10" r="9" fill="#333"></circle><path d="M1 2"></path></svg>');

test('an SVG Entry re-serialized is the same picture', () => {
  assert.equal(sameMedia({ ext: 'svg', bytes: local }, cdn), true);
});

test('a different SVG is not the same picture', () => {
  assert.equal(sameMedia({ ext: 'svg', bytes: local }, Buffer.from(cdn.toString().replace('r="9"', 'r="8"'))), false);
});

test('other formats are still compared byte for byte', () => {
  assert.equal(sameMedia({ ext: 'png', bytes: Buffer.from([1, 2, 3]) }, Buffer.from([1, 2, 3])), true);
  assert.equal(sameMedia({ ext: 'png', bytes: Buffer.from([1, 2, 3]) }, Buffer.from([1, 2, 4])), false);
  assert.equal(sameMedia({ ext: 'png', bytes: local }, cdn), false);
});

test('the editor upload reply gives the server filename in either shape', () => {
  assert.equal(uploadedFilename([{ filename: 'ab12cd34ef', ext: '.svg' }]), 'ab12cd34ef');
  assert.equal(uploadedFilename({ uploads: [{ filename: 'ab12cd34ef' }] }), 'ab12cd34ef');
  assert.equal(uploadedFilename([{ filename: '../x' }]), undefined);
  assert.equal(uploadedFilename({}), undefined);
  assert.equal(uploadedFilename(null), undefined);
});
