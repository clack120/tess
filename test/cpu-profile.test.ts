import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCpuProfile } from '../scripts/cpu-profile.ts';

test('CPU summaries aggregate runtime samples without exposing user names or URLs', () => {
  const summary = summarizeCpuProfile({
    nodes: [
      { id: 1, callFrame: { functionName: 'flushStore', url: '/vm/runtime/engine.ts' } },
      { id: 2, callFrame: { functionName: 'private_project_name', url: 'https://example.invalid/secret' } },
      { id: 3, callFrame: { functionName: 'private_generated_name', url: 'entropy-generated-secret' } },
    ],
    samples: [1, 2, 1, 3, 999],
    timeDeltas: [1000, 500, 2000, 100, 500],
  });
  assert.deepEqual(summary, [
    { frame: 'flushStore [tess]', ms: 3 },
    { frame: '(other) [external]', ms: 0.5 },
    { frame: '(other) [generated]', ms: 0.1 },
  ]);
  assert.equal(JSON.stringify(summary).includes('secret'), false);
  assert.equal(summarizeCpuProfile({ nodes: [] }).length, 0);
});
