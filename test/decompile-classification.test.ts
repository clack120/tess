import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

test('classification predictions and metrics retain all input and dropdown slots', () => {
  const assignments = Array.from({ length: 6 }, (_, i) => {
    const inputs = Array.from({ length: i + 1 }, (_, j) => String(j + 1)).join(', ');
    return `result = ai_predict_class(${inputs})\n if ai_predict_is(${inputs}, "class A"):\n result = ai_train_info("accuracy")\n end`;
  }).join('\n');
  const source = `var result = 0\nobject "cat":\n when start:\n${assignments}\n end\nend\n`;
  const original = compileProject(source);
  assert.deepEqual(original.errors, []);
  const decoded = decompileProject(original.project as never, [], { inline: true });
  assert.equal(decoded.diagnostics.some(item => item.code === 'D1001'), false);
  const rebuilt = compileProject(decoded.source);
  assert.deepEqual(rebuilt.errors, []);
  const blocks = JSON.parse(rebuilt.project!.objects[0]!.script as string)[0];
  for (let n = 1; n <= 6; n++) {
    const prediction = blocks[1 + (n - 1) * 2].params[1];
    const condition = blocks[2 + (n - 1) * 2].params[0];
    assert.equal(prediction.type, `get_predict_${n}`);
    assert.equal(condition.type, `is_result_${n}`);
    assert.equal(condition.params[n * 2], 'class A');
    assert.equal(blocks[2 + (n - 1) * 2].statements[0][0].params[1].params[0], 'accuracy');
  }
});
