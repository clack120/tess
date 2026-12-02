import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

function groupSlots(project: any): unknown[] {
  const found: unknown[] = [];
  const walk = (value: any) => {
    if (!value) return;
    if (typeof value === 'string') {
      if (value.startsWith('[') || value.startsWith('{')) { try { walk(JSON.parse(value)); } catch {} }
      return;
    }
    if (typeof value !== 'object') return;
    if (value.type === 'is_group' || value.type === 'accuracy_of_result') found.push(value.params[0]);
    Object.values(value).forEach(walk);
  };
  project.objects.forEach(walk);
  return found;
}

test('AI group dropdown values and nested input survive decompile and compile', () => {
  const source = `var x = 1\nobject "cat":\n  when start:\n    if ai_is_group(-1):\n      x = ai_probability("2")\n    end\n    if ai_is_group(x):\n      x = 0\n    end\n  end\nend\n`;
  const original = compileProject(source);
  assert.deepEqual(original.errors, []);
  const originalSlots = groupSlots(original.project);
  assert.equal(originalSlots[0], -1);
  assert.equal(originalSlots[1], '2');
  assert.equal((originalSlots[2] as any).type, 'get_variable');
  const decompiled = decompileProject(original.project as never, [], { inline: true });
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, []);
  const rebuiltSlots = groupSlots(rebuilt.project);
  assert.deepEqual(rebuiltSlots.slice(0, 2), originalSlots.slice(0, 2));
  assert.equal((rebuiltSlots[2] as any).type, 'get_variable');
});
