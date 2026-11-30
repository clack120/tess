import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScript } from '../packages/vm/src/compile/blocks.ts';

test('parseScript fills missing params on every nested block and leaves other data alone', () => {
  const source = [[
    { id: 'a', type: 'when_run_button_click', statements: [] },
    { id: 'b', type: 'repeat_basic', params: [{ id: 'c', type: 'number' }, 5], statements: [[
      { id: 'd', type: 'move_direction', params: null },
      { id: 'e', type: 'if_else', statements: [[{ id: 'f', type: 'stop_repeat' }], []] },
    ]] },
    { note: 'not a block', nested: { id: 'g', type: 'wait_second', extensions: [{ id: 'h', type: 'text' }] } },
  ]];
  const parsed = parseScript(JSON.stringify(source));
  const expected = structuredClone(source) as any;
  expected[0][0].params = [];
  expected[0][1].params[0].params = [];
  expected[0][1].statements[0][0].params = [];
  expected[0][1].statements[0][1].params = [];
  expected[0][1].statements[0][1].statements[0][0].params = [];
  expected[0][2].nested.params = [];
  expected[0][2].nested.extensions[0].params = [];
  assert.deepEqual(parsed, expected);
});

test('parseScript treats already-parsed data with inherited properties like JSON data', () => {
  class Holder { block: unknown; constructor(block: unknown) { this.block = block; } }
  const nullProto = Object.assign(Object.create(null), { id: 'n', type: 'move_direction' });
  const parsed = parseScript([[
    { id: 'a', type: 'x', params: [new Holder({ id: 'b', type: 'y' }), nullProto] },
  ]] as never);
  assert.deepEqual((parsed[0]![0]!.params[0] as Holder).block, { id: 'b', type: 'y', params: [] });
  assert.deepEqual((parsed[0]![0]!.params[1] as { params: unknown[] }).params, []);
  assert.deepEqual(parseScript(''), []);
  assert.deepEqual(parseScript('   '), []);
  assert.deepEqual(parseScript(undefined), []);
});
