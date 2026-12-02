import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../packages/vm/src/node/cli.ts', import.meta.url));

test('check distinguishes partially supported image and cluster models from unsupported model types', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entropy-ai-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const type of ['image', 'cluster', 'decisionTree', 'unknown', 'number', 'text', 'regression']) {
    const file = path.join(dir, `${type}.etp`);
    const learning = JSON.stringify(JSON.stringify({ type, url: 'learning/models/u/m/1' }));
    const reporter = type === 'number' ? 'ai_number_class(1)' : type === 'regression' ? 'ai_regression(1)' : 'ai_probability(0)';
    fs.writeFileSync(file, `project:\n  learning_json ${learning}\nend\nvar out = 0\nobject "cat":\n  when start:\n    out = ${reporter}\n  end\nend\n`);
    const output = execFileSync(process.execPath, [cli, 'check', file], { encoding: 'utf8' });
    if (type === 'text' || type === 'number' || type === 'regression') {
      assert.match(output, /인식하지 못한 블록이 없습니다/);
      assert.doesNotMatch(output, /AI 학습 모델.*아직 실행할 수 없습니다/);
    } else if (type === 'image' || type === 'cluster' || type === 'decisionTree') {
      assert.match(output, new RegExp(`AI 학습 모델 '${type}'.*일부 기능만 지원`));
      assert.doesNotMatch(output, /인식하지 못한 블록이 없습니다/);
    } else {
      assert.match(output, new RegExp(`AI 학습 모델 '${type}'.*아직 실행할 수 없습니다`));
      assert.doesNotMatch(output, /인식하지 못한 블록이 없습니다/);
    }
  }
});
