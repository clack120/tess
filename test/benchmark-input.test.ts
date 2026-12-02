import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStageClick } from '../scripts/benchmark-input.ts';

test('stage click fractions require two finite coordinates in the stage', () => {
  assert.equal(parseStageClick(undefined), null);
  assert.deepEqual(parseStageClick('0.375, 0.1'), [0.375, 0.1]);
  assert.deepEqual(parseStageClick('0,0.999'), [0, 0.999]);
  for (const input of ['', ',', '0', '1,0', '0,1', '1,2', '-0.1,0', 'NaN,0', 'Infinity,0', '1,2,3']) {
    assert.throws(() => parseStageClick(input), Error, input);
  }
});
