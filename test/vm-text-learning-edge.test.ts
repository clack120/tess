import test from 'node:test';
import assert from 'node:assert/strict';
import { TextLearning } from '../packages/vm/src/runtime/text-learning.ts';

const bayes = { categories: { a: true, b: true }, docCount: { a: 2, b: 1 }, totalDocuments: 3,
  vocabularySize: 0, wordCount: { a: 0, b: 0 }, wordFrequencyCount: { a: {}, b: {} } };
const fetcher = (async () => Response.json(bayes)) as typeof fetch;
const analyzer = async () => ({ analyze: () => [] });
const path = 'learning/models/user/model/1';

test('Entry metadata supplies explicit labels or legacy JSON encoded classes', async () => {
  for (const fields of [
    { labels: ['b', 'a'], classes: [{ name: 'ignored' }] },
    { classes: [JSON.stringify([{ name: 'b' }, { name: 'a' }])] },
  ]) {
    const classifier = new TextLearning({ type: 'text', url: path, ...fields }, analyzer, fetcher);
    await classifier.predict('');
    assert.equal(classifier.getResult().className, 'a');
    assert.equal(classifier.getResult(0).className, 'b');
    assert.equal(classifier.getResult(1).className, 'a');
    assert.equal(classifier.getResult(-1).className, 'a');
    assert.deepEqual(classifier.getResult(2), { className: '', probability: 0 });
  }
});

test('simultaneous predictions share a pending model and later completion updates the result', async () => {
  let resolveFirst!: (value: { analyze: (text: string) => Array<{ morphs: Array<{ lex: string; tag: string }> }> }) => void;
  const firstAnalyzer = new Promise<{ analyze: (text: string) => Array<{ morphs: Array<{ lex: string; tag: string }> }> }>(resolve => { resolveFirst = resolve; });
  let reads = 0; let calls = 0;
  const m = { ...bayes, vocabularySize: 2, wordCount: { a: 1, b: 1 }, wordFrequencyCount: { a: { a: 1 }, b: { b: 1 } }, docCount: { a: 1, b: 1 }, totalDocuments: 2 };
  const classify = new TextLearning({ type: 'text', url: path, labels: ['a', 'b'] },
    () => ++calls === 1 ? firstAnalyzer : Promise.resolve({ analyze: text => [{ morphs: [{ lex: text, tag: 'NNG' }] }] }),
    (async () => { reads++; return Response.json(m); }) as typeof fetch);
  const a = classify.predict('a');
  await classify.predict('b');
  assert.equal(classify.getResult().className, 'b');
  resolveFirst({ analyze: text => [{ morphs: [{ lex: text, tag: 'NNG' }] }] });
  await a;
  assert.equal(classify.getResult().className, 'a');
  assert.equal(reads, 1);
});
