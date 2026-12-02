import test from 'node:test';
import assert from 'node:assert/strict';
import { withLocalLearning } from '../packages/vm/src/node/learning-asset.ts';
import { fetchModel } from '../packages/vm/src/runtime/model-fetch.ts';

test('only the matching archived model is advertised to the runner', () => {
  const learning = { type: 'number', url: '/learning/models/u/m/1/' };
  const project = { objects: [], learning } as never;
  const assets = [{ source: '/tmp/model', target: 'learning/models/u/m/1/model.json' }];
  const served = withLocalLearning(project, assets, '/');
  assert.equal(served.learning?._entropyModelUrl, '/learning/models/u/m/1/model.json');
  assert.equal((project as { learning: unknown }).learning, learning);
  assert.equal(withLocalLearning(project, [], '/'), project);
  assert.equal(withLocalLearning({ objects: [], learning: { type: 'number', url: 'learning/models/../../bad' } } as never, assets, '/').learning?._entropyModelUrl, undefined);
});

test('local model routing cannot cause requests to an unrelated site', async () => {
  const requests: string[] = [];
  const fetcher = (async url => { requests.push(String(url)); return new Response('ok'); }) as typeof fetch;
  await fetchModel({ _entropyModelUrl: 'https://evil.example/model.json' }, 'learning/models/u/m/1', fetcher);
  assert.deepEqual(requests, ['https://playentry.org/uploads/learning/models/u/m/1/model.json']);
});
