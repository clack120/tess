import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { addNum, subNum, mulNum, divNum } from '@entropy/core/entry-values';

const BigNumber = createRequire(import.meta.url)('../node_modules/@entrylabs/entry/extern/util/bignumber.min.js');
BigNumber.config({ ERRORS: false });

test('decimal arithmetic matches Entry at conversion and exponent boundaries', () => {
  const values = [0, -0, 1, -1, 0.1, -0.1, 1e-15, 1e-16, 1e15, 1e16,
    Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, Number.MIN_VALUE,
    Number.MAX_VALUE, Infinity, -Infinity, NaN];
  let seed = 19271;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const operations = [['plus', addNum], ['minus', subNum], ['times', mulNum], ['div', divNum]] as const;
  for (let i = 0; i < 2500; i++) {
    const a = i < values.length ** 2 ? values[Math.floor(i / values.length)]!
      : (random() % 2000000000 - 1000000000) * 10 ** (random() % 35 - 17);
    const b = i < values.length ** 2 ? values[i % values.length]!
      : (random() % 2000000000 - 1000000000) * 10 ** (random() % 35 - 17);
    for (const [name, fn] of operations) {
      const expected = new BigNumber(a)[name](b).toNumber();
      assert.ok(Object.is(fn(a, b), expected), `${a} ${name} ${b}`);
    }
  }
});

test('repeated and alternating divisions keep Entry rounding and zero signs', () => {
  const pairs = [[68, 13.15], [-1, 1e21], [1, 2e20], [Number.MIN_VALUE, -2],
    [0, -2], [-0, 2], [1, 0], [-1, 0], [NaN, 2], [Infinity, -2]] as const;
  for (let round = 0; round < 3; round++) {
    for (const [a, b] of pairs) {
      const expected = new BigNumber(a).div(b).toNumber();
      assert.ok(Object.is(divNum(a, b), expected), `${a} / ${b}`);
      assert.ok(Object.is(divNum(68, 13.15), new BigNumber(68).div(13.15).toNumber()));
      assert.ok(Object.is(divNum(a, b), expected), `${a} / ${b} after another division`);
    }
  }
});
