import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject, createCompileCache } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

test('the exactness check leaves its parses for the next compile', () => {
  const { project } = compileProject('scene "s":\n  object "o":\n    when start do\n      show\n    end\n  end\nend');
  const cache = createCompileCache();
  decompileProject(project as never, [], { exact: true, cache });
  assert.ok(cache.asts.size > 0);
  assert.equal(cache.parsed, cache.asts.size);
});
