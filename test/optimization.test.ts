import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject, scalarBankNames, verifyEntryProject, type CompileOptions } from '@entropy/compiler';
import { parseEntryBlockData } from '@entropy/core';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

function compile(source: string, options: CompileOptions = {}) {
  const result = compileProject(source, { ...options, strict: true });
  assert.deepEqual(result.errors, []);
  assert.ok(result.project);
  assert.deepEqual(verifyEntryProject(result.project, { rawBlockIds: result.rawBlockIds }), []);
  return result.project;
}

const source = `var coins = "7"
var tag = "007"
var empty = false
var out = 0 visible
var hits = 0
var monitor = 0
var raw_value = 2
shared var high = 0
store var saved = 0
list inventory = ["허브"]

function impact():
  hits += 1
  return true
end

function total():
  if false:
    coins = 100
  end
  return coins
end

object "actor":
  var local_count = 0
  when start do
    if (2 < 6) and not false:
      coins = coins + 3
    else:
      coins = 999
    end
    if false and impact():
      coins = 500
    end
    if 0:
      local_count = 888
    end
    show monitor
    local_count = @entry.get_variable('raw_value')
    out = total() + empty + local_count
  end
end
`;

test('banking rewrites eligible reads and writes and preserves Entry-specific storage', () => {
  const original = compile(source);
  const optimized = compile(source, { scalarBanks: true });
  const banks = optimized.variables.filter(variable => variable.variableType === 'list' && variable.name.startsWith('[Entropy] scalar bank'));
  assert.equal(banks.length, 1);
  assert.deepEqual(banks[0]!.array?.map(item => item.data), [7, '007', 0]);
  for (const name of ['out', 'hits', 'monitor', 'raw_value', 'high', '@saved', 'local_count', 'inventory']) {
    assert.ok(optimized.variables.some(variable => variable.name === name), name);
  }
  for (const name of ['coins', 'tag', 'empty']) {
    assert.ok(original.variables.some(variable => variable.name === name), name);
    assert.ok(!optimized.variables.some(variable => variable.name === name), name);
  }
  assert.match(optimized.objects[0]!.script, /change_value_list_index/);
  assert.ok(optimized.functions.some(fn => fn.content.includes('value_of_index_from_list')));
});

test('constant branches fold without skipping eager boolean operands or emptying a value function', () => {
  const original = compile(source);
  const optimized = compile(source, { optimize: true, scalarBanks: true });
  assert.match(original.objects[0]!.script, /if_else/);
  assert.doesNotMatch(optimized.objects[0]!.script, /if_else|999/);
  assert.match(optimized.objects[0]!.script, /888/);
  assert.match(optimized.objects[0]!.script, /boolean_and_or/);
  const definition = optimized.functions.map(fn => parseEntryBlockData<any>(fn.content)[0]![0]!)
    .find(block => block.params[3]?.type === 'value_of_index_from_list');
  assert.equal(definition?.statements[0][0].type, '_if');

  for (const kernel of [false, true]) {
    const traces = [original, optimized].map(project => {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(project as never);
      vm.start();
      const trace = [];
      for (let i = 0; i < 7; i++) {
        vm.tick();
        const value = (name: string) => Number(vm.variables.find(variable => variable.name === name)?.value);
        trace.push([value('out'), value('hits')]);
      }
      assert.deepEqual(vm.errors, []);
      assert.deepEqual(trace.at(-1), [12, 1]);
      return trace;
    });
    assert.deepEqual(traces[1], traces[0]);
  }
});

test('banks stay bounded and identify slots after the first list', () => {
  const declarations = Array.from({ length: 1025 }, (_, i) => `var slot_${i} = ${i}`).join('\n');
  const project = compile(`${declarations}
object "actor":
  when start do
    say slot_1024
  end
end
`, { scalarBanks: true });
  const banks = project.variables.filter(variable => variable.variableType === 'list');
  assert.deepEqual(banks.map(variable => variable.array?.length), [1024, 1]);
  const [, say] = parseEntryBlockData<any>(project.objects[0]!.script)[0]!;
  assert.equal(say.params[0].params[1], banks[1]!.id);
  assert.deepEqual(say.params[0].params[3].params, ['1']);
});

test('banking keeps existing list lookup order and preserves explicitly named globals', () => {
  const project = compile(`list later = [2] order 3
list first = [1] order 1
var observed = 4
var unused_observed = 0
var state = 0
object "actor":
  when start do
    state = observed + first[1] + later[1]
    say state
  end
end
`, { scalarBanks: true, keepVariables: ['observed', 'unused_observed'] });
  assert.deepEqual(project.variables.filter(variable => variable.variableType === 'list').map(variable => variable.name),
    ['first', 'later', '[Entropy] scalar bank 1']);
  assert.ok(project.variables.some(variable => variable.name === 'observed'));
  assert.ok(project.variables.some(variable => variable.name === 'unused_observed'));
  assert.ok(!project.variables.some(variable => variable.name === 'state'));
});

test('block-count reporters and unresolved variable selectors keep observable project structure', () => {
  const seed = `var pending = 0
object "actor":
  when start do
    if true:
      pending = 1
    end
    say block_count
  end
end
`;
  assert.deepEqual(compile(seed, { optimize: true, scalarBanks: true }), compile(seed));
  const unresolved = seed.replace('say block_count', 'say @entry.get_variable(@entry.text("id"))');
  const project = compile(unresolved, { scalarBanks: true });
  assert.ok(project.variables.some(variable => variable.name === 'pending'));
});

const releaseSource = `var stage = 0
var started = false
var out = 0 visible
var math_result = 0 visible
var list_result = 0 visible
var banner = 0 visible
list choices = [2, 4, 7]
list live = [0]

function abandoned_a(n):
  if n == 0:
    return 98
  end
  return abandoned_b(n - 1)
end

function abandoned_b(n):
  return abandoned_a(n)
end

function only_in_dead_branch():
  return 500
end

function nested():
  return 20
end

function used():
  var slot = 1
  if banner > 0:
    slot = 3
  else:
    slot = 3
  end
  list_result = choices[slot] + length(choices)
  return nested() + list_result
end

text "actor":
  when start do
    started = true
    if started:
      stage = 2
      if stage < 3:
        out = used()
      else:
        out = only_in_dead_branch()
      end
    end
    math_result = (2 + 3) * (4 + 5)
    live[1] = 8
    banner = live[1]
    stop me
    banner = 777
  end
end
`;

test('release optimization propagates local facts, folds typed values and prunes transitively', () => {
  const original = compile(releaseSource);
  const optimized = compile(releaseSource, { optimize: true, scalarBanks: true });
  assert.equal(original.functions.length, 5);
  assert.equal(optimized.functions.length, 2);
  assert.ok(optimized.functions.every(fn => !fn.content.includes('abandoned')));
  assert.ok(!optimized.variables.some(variable => variable.name.includes('abandoned_a return')));
  assert.ok(!optimized.variables.some(variable => variable.name === 'choices'));
  assert.ok(optimized.variables.some(variable => variable.name === 'live'));
  assert.doesNotMatch(optimized.objects[0]!.script, /"_if"|"if_else"|777/);
  assert.match(optimized.objects[0]!.script, /value_of_index_from_list/);
  assert.ok(optimized.functions.every(fn => !fn.content.includes('value_of_index_from_list')));
  const blocks = parseEntryBlockData<any>(optimized.objects[0]!.script)[0]!;
  const math = blocks.find(block => block.type === 'set_variable'
    && block.params[0] === optimized.variables.find(variable => variable.name === 'math_result')!.id);
  assert.deepEqual(math.params[1].params, [45]);

  for (const kernel of [false, true]) {
    const traces = [original, optimized].map(project => {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(project as never);
      vm.start();
      const trace = [];
      for (let i = 0; i < 6; i++) {
        vm.tick();
        vm.flushFunctionCalls();
        trace.push(['out', 'math_result', 'list_result', 'banner'].map(name =>
          vm.variables.find(variable => variable.name === name)?.value));
      }
      assert.deepEqual(vm.errors, []);
      assert.deepEqual(trace.at(-1), [30, 45, 10, '8']);
      return trace;
    });
    assert.deepEqual(traces[1], traces[0]);
  }
});

test('propagation respects writes across handlers, mutable lists and lazy function inputs', () => {
  const barrier = `var stage = 0
var output = 0 visible
var gate = 0 visible
list events = [1, 2, 3]
function delayed(n):
  wait gate == 1
  output = n
end
object "actor":
  when start do
    stage = 1
    delayed(events[stage])
  end
  when key "space" do
    events[2] = 5
    stage = 2
    gate = 1
  end
end
`;
  const project = compile(barrier, { optimize: true });
  assert.match(project.objects[0]!.script, /value_of_index_from_list/);
  assert.match(project.objects[0]!.script, /get_variable/);
  assert.equal(project.functions.length, 1);
});

test('folds read-only hidden scalars with Entry initial types and preserves external globals', () => {
  const source = `var base = "7"
var empty = false
var enabled = true
var tag = "007"
var external = 9
var unused_external = 0
var unused = 22
var changing = 0
var result = 0 visible
var text_result = "" visible
store var saved = 1
object "actor":
  when start do
    changing = changing + 1
    if enabled:
      result = base + empty + changing + saved + external
      text_result = tag
    end
  end
end
`;
  const original = compile(source);
  const optimized = compile(source, { optimize: true, keepVariables: ['external', 'unused_external'] });
  for (const name of ['base', 'empty', 'enabled', 'unused']) {
    assert.ok(!optimized.variables.some(variable => variable.name === name), name);
  }
  for (const name of ['tag', 'external', 'unused_external', 'changing', '@saved']) {
    assert.ok(optimized.variables.some(variable => variable.name === name), name);
  }
  assert.doesNotMatch(optimized.objects[0]!.script, /"_if"/);

  for (const kernel of [false, true]) for (const project of [original, optimized]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(project as never);
    vm.variables.find(variable => variable.name === 'external')!.value = 20;
    vm.start();
    for (let i = 0; i < 5; i++) vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.deepEqual(['result', 'text_result'].map(name => vm.variables.find(variable => variable.name === name)?.value),
      [29, '007']);
  }
});

test('keeps an indexed read after a realtime write can yield', () => {
  const project = compile(`list chart = [3, 8, 13]
realtime var gate = 0
var result = 0 visible
function read_chart(pos):
  var index = pos
  var cached = chart[index]
  gate = cached
  result = chart[index]
end
object "actor":
  when start do
    read_chart(1)
  end
end
`, { optimize: true });
  assert.equal(project.functions[0]!.content.match(/"value_of_index_from_list"/g)?.length, 2);
});

const repeatedReadSource = `list chart = [3, 8, 13]
var first = 0 visible
var second = 0 visible
var third = 0 visible
var fourth = 0 visible

function read_chart(pos):
  var index = pos
  var cached = chart[index]
  first = chart[index] + chart[index]
  index = pos + 1
  second = chart[index]
  cached = chart[index]
  third = chart[index]
  cached = 400
  fourth = chart[index]
end

text "counter":
  when start do
    read_chart(1)
  end
end
`;

test('reuses numeric list reads until the index or its function-local cache is written', () => {
  const original = compile(repeatedReadSource);
  const optimized = compile(repeatedReadSource, { optimize: true });
  const countReads = (project: typeof original) => project.functions[0]!.content.match(/"value_of_index_from_list"/g)?.length;
  assert.equal(countReads(original), 7);
  assert.equal(countReads(optimized), 4);
  for (const kernel of [false, true]) for (const project of [original, optimized]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(project as never);
    vm.start();
    for (let i = 0; i < 5; i++) vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.deepEqual(['first', 'second', 'third', 'fourth'].map(name =>
      vm.variables.find(variable => variable.name === name)?.value), [6, 8, 8, 8]);
  }
});

test('optional bank map uses display names in slot order without adding runtime data', () => {
  const declarations = Array.from({ length: 1024 }, (_, i) => `var item_${i} = ${i}`).join('\n');
  const input = `list inventory as "[Entropy] scalar bank 1" = [9]
var debug_value = 1
${declarations}
var tail_slot as "마지막 칸%0A\\n확인" = 42
text "actor":
  when start do
    write tail_slot
  end
end
`;
  const keepVariables = ['debug_value'];
  const plain = compile(input, { scalarBanks: true, keepVariables });
  const { entropyScalarMap, ...rest } = compile(input, { scalarBankMap: true, keepVariables });
  assert.deepEqual(rest, plain);
  assert.equal(scalarBankNames(plain, '[Entropy] scalar bank 2'), undefined);
  assert.deepEqual(scalarBankNames({ entropyScalarMap }, '[Entropy] scalar bank 3'), ['마지막 칸%0A\n확인']);
  assert.equal(entropyScalarMap!['[Entropy] scalar bank 2']!.split('\n').length, 1024);
  assert.equal(entropyScalarMap!['[Entropy] scalar bank 2']!.split('\n')[1023], 'item_1023');
  assert.deepEqual(entropyScalarMap!['[Entropy] scalar bank 3'], '마지막 칸%250A%0A확인');
  assert.equal(compile('var x = 0 visible', { scalarBankMap: true }).entropyScalarMap, undefined);
});

test('debug slot names survive source round trips and describe only surviving slots', () => {
  const project = compile(`var unused = 0
var count = 0
var increment = 2
text "actor":
  when start do
    count = count + increment
    write count
  end
end
`, { optimize: true, scalarBankMap: true });
  assert.deepEqual(project.entropyScalarMap, { '[Entropy] scalar bank 1': 'count' });
  const source = decompileProject(project, [], { inline: true }).source;
  assert.deepEqual(compile(source).entropyScalarMap, project.entropyScalarMap);
});

test('embedded names follow bank values, preserving every generated slot and list ID', () => {
  const input = Array.from({ length: 1025 }, (_, i) => `var state_${i} = ${i}`).join('\n') + `
var tail_name as "끝%0A\\n확인" = 4
var result = 0 visible
list existing = [1, 2]
text "actor":
  when start do
    state_1024 = state_1023 + existing[2]
    result = state_1024 + tail_name
  end
end`;
  const plain = compile(input, { scalarBanks: true });
  const embedded = compile(input, { scalarBankMap: 'embedded' });
  assert.equal(embedded.entropyScalarMap, undefined);
  const lists = embedded.variables.filter(v => v.variableType === 'list');
  assert.deepEqual(lists.map(v => v.array!.length), [2, 1025, 3]);
  assert.equal(scalarBankNames(embedded, 'existing'), undefined);
  assert.equal(scalarBankNames(embedded, lists[1]!.name)![1023], 'state_1023');
  assert.deepEqual(scalarBankNames(embedded, lists[2]!.name), ['state_1024', '끝%0A\n확인']);
  const rebuilt = compile(decompileProject(embedded, [], { inline: true }).source);
  assert.deepEqual(scalarBankNames(rebuilt, lists[2]!.name), ['state_1024', '끝%0A\n확인']);
  for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(embedded as never);
    vm.start();
    for (let i = 0; i < 4; i++) vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.variables.find(v => v.name === 'result')!.value, 1029);
  }
  for (const bank of lists.slice(1)) {
    bank.array!.pop();
    bank.name = bank.name.replace(/ \[map\]$/, '');
  }
  assert.deepEqual(embedded, plain);
});

test('bank trailers require a marked bank, correct count and intact names', () => {
  const input = 'var score = 0\nvar day = 1';
  const project = compile(input, { scalarBankMap: 'embedded' });
  const bank = project.variables.find(v => v.variableType === 'list')!;
  const tail = bank.array!.at(-1)!;
  const valid = String(tail.data);
  assert.match(bank.name, / \[map\]$/);
  assert.deepEqual(scalarBankNames(project, bank.name), ['score', 'day']);
  for (const text of ['Entropy:slots:1:score', valid.slice(0, -1), valid.replace('day', 'sun'),
    valid.replace('slots:2:', 'slots:3:'), valid.replace('slots:2:2:', 'slots:2:1:')]) {
    tail.data = text;
    assert.equal(scalarBankNames(project, bank.name), undefined);
  }
  tail.data = valid;
  bank.name = '[Entropy] scalar bank 2 [map]';
  assert.equal(scalarBankNames(project, bank.name), undefined);
  bank.name = '[Entropy] scalar bank 1';
  assert.equal(scalarBankNames(project, bank.name), undefined);
  const plain = compile('var x = 1\nvar y = "Entropy:slots:1:x"', { scalarBanks: true });
  assert.equal(scalarBankNames(plain, '[Entropy] scalar bank 1'), undefined);
});
