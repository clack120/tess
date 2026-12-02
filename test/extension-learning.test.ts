import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { stripTypes } from '@entropy/core/strip-types';

test('extension requests and retains Entry learning data for AI blocks', async () => {
  const source = stripTypes(fs.readFileSync(new URL('../packages/extension/src/page/entry-project.ts', import.meta.url), 'utf8'));
  let requested: { query: string; variables: { id: string } } | undefined;
  const learning = { type: 'text', url: 'learning/models/u/m/1', classes: [{ name: 'a' }] };
  const sandbox: Record<string, unknown> = { URL, location: { origin: 'https://playentry.org' },
    document: { querySelector: () => ({ content: 'csrf' }) },
    fetch: async (_url: string, options: { body: string }) => {
      requested = JSON.parse(options.body);
      return { ok: true, json: async () => ({ data: { project: { id: 'id1', objects: [], learning } } }) };
    } };
  vm.createContext(sandbox);
  vm.runInContext(`${source.replace(/^import[^;]*;$/gm, '').replace(/^export /gm, '')}\nthis.callFetch = fetchWork;`, sandbox);
  const result = await (sandbox.callFetch as (id: string) => Promise<{ learning: unknown }>)('id1');
  assert.match(requested!.query, /\blearning\b/);
  assert.equal(requested!.variables.id, 'id1');
  assert.equal(result.learning, learning);
});
