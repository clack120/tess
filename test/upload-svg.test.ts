import { expect, test } from 'bun:test';
import { sameMedia, uploadedFilename } from '../packages/cli/src/upload.ts';

const local = Buffer.from('<svg width="20"><circle cx="10" r="9" fill="#333"/><path d="M1 2"/></svg>\n');
const cdn = Buffer.from('<svg width="20"><circle cx="10" r="9" fill="#333"></circle><path d="M1 2"></path></svg>');

test('an SVG Entry re-serialized is the same picture', () => {
  expect(sameMedia({ ext: 'svg', bytes: local }, cdn)).toBe(true);
});

test('a different SVG is not the same picture', () => {
  expect(sameMedia({ ext: 'svg', bytes: local }, Buffer.from(cdn.toString().replace('r="9"', 'r="8"')))).toBe(false);
});

test('other formats are still compared byte for byte', () => {
  expect(sameMedia({ ext: 'png', bytes: Buffer.from([1, 2, 3]) }, Buffer.from([1, 2, 3]))).toBe(true);
  expect(sameMedia({ ext: 'png', bytes: Buffer.from([1, 2, 3]) }, Buffer.from([1, 2, 4]))).toBe(false);
  expect(sameMedia({ ext: 'png', bytes: local }, cdn)).toBe(false);
});

test('the editor upload reply gives the server filename in either shape', () => {
  expect(uploadedFilename([{ filename: 'ab12cd34ef', ext: '.svg' }])).toBe('ab12cd34ef');
  expect(uploadedFilename({ uploads: [{ filename: 'ab12cd34ef' }] })).toBe('ab12cd34ef');
  expect(uploadedFilename([{ filename: '../x' }])).toBeUndefined();
  expect(uploadedFilename({})).toBeUndefined();
  expect(uploadedFilename(null)).toBeUndefined();
});
