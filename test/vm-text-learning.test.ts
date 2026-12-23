import test from 'node:test';
import assert from 'node:assert/strict';
import { TextLearning } from '../packages/vm/src/runtime/text-learning.ts';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

const model = { categories: { one: true, two: true }, docCount: { one: 1, two: 1 }, totalDocuments: 2,
  vocabularySize: 2, wordCount: { one: 2, two: 2 }, wordFrequencyCount: { one: { hello: 2 }, two: { world: 2 } } };
const learning = { type: 'text', url: 'learning/models/user/model/1', classes: [{ name: 'one' }, { name: 'two' }] };
const analyzer = async () => ({ analyze: () => [{ morphs: [{ lex: 'hello', tag: 'NNG' }, { lex: 'ignored', tag: 'JX' }] }] });

test('text model is loaded once, V/N/S morphemes are classified, and groups use label order', async () => {
  let requests = 0;
  const classify = new TextLearning(learning, analyzer, (async url => {
    assert.equal(url, 'https://playentry.org/uploads/learning/models/user/model/1/model.json');
    requests++;
    return Response.json(model);
  }) as typeof fetch);
  assert.deepEqual(classify.getResult(), { className: '', probability: 0 });
  await classify.predict('hello');
  assert.equal(classify.getResult().className, 'one');
  assert.equal(classify.getResult(0).probability, 0.75);
  assert.ok(Math.abs(classify.getResult(1).probability - 0.25) < 1e-12);
  await classify.predict('hello');
  assert.equal(requests, 1);
});

test('failed model loads can be retried and project URLs cannot select arbitrary hosts', async () => {
  let requests = 0;
  const classify = new TextLearning(learning, analyzer, (async () => ++requests === 1 ? new Response('', { status: 503 }) : Response.json(model)) as typeof fetch);
  await assert.rejects(classify.predict('hello'), /503/);
  await classify.predict('hello');
  assert.equal(classify.getResult().className, 'one');
  const invalid = new TextLearning({ ...learning, url: 'https://evil.example/model' }, analyzer);
  await assert.rejects(invalid.predict('hello'), /주소/);
});

test('AI text blocks run in the VM and resume only when prediction finishes', async () => {
  const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const vm = new Vm({ textAnalyzer: async () => { await gate; return analyzer(); } });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], learning,
    variables: [{ id: 'out', name: 'out', value: '-' }], objects: [{ id: 'o', name: 'o', scene: 's', entity: {},
      script: [[block('when_run_button_click'), block('insert_text_block_for_test', ['hello']),
        block('set_variable', ['out', block('test_result')])]] }] } as never);
  // Replace the loader so the test does not need the network.
  vm.textLearning = new TextLearning(learning, async () => { await gate; return analyzer(); }, (async () => Response.json(model)) as typeof fetch);
  vm.start(); vm.tick();
  assert.equal(vm.variables[0]!.value, '-');
  release();
  for (let i = 0; i < 20 && vm.variables[0]!.value === '-'; i++) { await new Promise(resolve => setTimeout(resolve, 0)); vm.tick(); }
  assert.equal(vm.variables[0]!.value, 'one');
  assert.deepEqual(vm.errors, []);
  assert.equal(vm.unknownBlocks.size, 0);
});

test('a pending text prediction can finish after stop and restart without resuming its old script', async () => {
  const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const vm = new Vm({ textAnalyzer: analyzer });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], learning,
    variables: [{ id: 'out', name: 'out', value: 0 }], objects: [{ id: 'o', name: 'o', scene: 's', entity: {},
      script: [[block('when_run_button_click'), block('insert_text_block_for_test', ['hello']),
        block('set_variable', ['out', 1])]] }] } as never);
  vm.textLearning = new TextLearning(learning, async () => { await gate; return analyzer(); },
    (async () => Response.json(model)) as typeof fetch);
  vm.start(); vm.tick();
  vm.stop(); vm.start();
  release();
  for (let i = 0; i < 20 && vm.textLearning.getResult().className !== 'one'; i++) await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(vm.textLearning.getResult().className, 'one');
  assert.equal(vm.variables[0]!.value, 0);
});

test('AI text statements and reporters survive source conversion', () => {
  const source = `project:\n  learning_json ${JSON.stringify(JSON.stringify(learning))}\nend\nvar answer1 = ""\nobject "cat":\n  when start:\n    ai_predict("hello")\n    answer1 = ai_class()\n    if ai_is_group(0):\n      answer1 = ai_probability(1)\n    end\n  end\nend\n`;
  const original = compileProject(source);
  assert.deepEqual(original.errors, []);
  const decompiled = decompileProject(original.project as never, [], { inline: true });
  assert.match(decompiled.source, /ai_predict\(/);
  assert.match(decompiled.source, /ai_is_group\(0\)/);
  assert.match(decompiled.source, /ai_probability\(1\)/);
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, []);
  assert.deepEqual(rebuilt.project?.learning, learning);
});
