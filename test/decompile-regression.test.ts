import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

test('all regression reporter inputs and accuracy survive Entry-to-source round trips', () => {
  const calls = Array.from({ length: 6 }, (_, i) => `  x = ai_regression(${Array.from({ length: i + 1 }, (__, j) => j === 0 ? 'x + 1' : String(j + 1)).join(', ')})`).join('\n');
  const source = `var x = 1\nobject "cat":\n when start:\n${calls}\n  x = ai_regression_accuracy()\n end\nend\n`;
  const original = compileProject(source);
  assert.deepEqual(original.errors, []);
  const decoded = decompileProject(original.project as never, [], { inline: true });
  assert.ok(!decoded.diagnostics.some(d => d.code === 'D1001' || d.code === 'D1002'));
  assert.match(decoded.source, /ai_regression_accuracy\(\)/);
  const rebuilt = compileProject(decoded.source);
  assert.deepEqual(rebuilt.errors, []);
  const collect = (project: any) => {
    const found: Array<{type: string; params: any[]}> = [];
    const visit = (value: any) => {
      if (!value) return;
      if (typeof value === 'string') { if (value.startsWith('[')) { try { visit(JSON.parse(value)); } catch {} } return; }
      if (typeof value !== 'object') return;
      if (/^get_regression_(predict_[1-6]|accuracy)$/.test(value.type ?? '')) found.push(value);
      Object.values(value).forEach(visit);
    };
    project.objects.forEach(visit);
    return found;
  };
  const before = collect(original.project), after = collect(rebuilt.project);
  assert.deepEqual(after.map(b => b.type), before.map(b => b.type));
  for (let i = 0; i < 6; i++) {
    assert.equal(after[i]!.params.length, (i + 1) * 2);
    assert.equal(after[i]!.params[1].type, 'calc_basic');
    assert.deepEqual(after[i]!.params.filter((_, n) => n % 2 === 0), Array(i + 1).fill(null));
  }
});
