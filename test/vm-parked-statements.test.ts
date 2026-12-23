import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

// Expected values were read from real EntryJS running the same blocks.
type Block = { id: string; type: string; params: unknown[]; statements: Block[][] };
let next = 0;
const b = (type: string, params: unknown[] = [], statements: Block[][] = []): Block =>
  ({ id: `b${next++}`, type, params, statements });
const n = (value: unknown) => b('number', [String(value)]);
const set = (id: string, value: unknown) => b('set_variable', [id, value, null]);
const change = (id: string, value: unknown) => b('change_variable', [id, value, null]);
const field = (inner: Block | null, rest: Block | null = null) => b('function_field_string', [inner, rest]);

function run(script: Block[], functions: unknown[] = [], options: Record<string, unknown> = {}) {
  const vm = new Vm({ renderer: null, audio: null, ...options });
  vm.load({
    scenes: [{ id: 's', name: 's' }],
    objects: [{ id: 'o', name: 'o', scene: 's', objectType: 'sprite', script: [[b('when_run_button_click', [null]), ...script]],
      sprite: { pictures: [], sounds: [] }, entity: { x: 0, y: 0, visible: true, scaleX: 1, scaleY: 1, width: 10, height: 10 } }],
    variables: ['x', 'y', 'z'].map((id) => ({ id, name: id, variableType: 'variable', value: 0, object: null })),
    functions, messages: [],
    tables: [{ id: 't', name: 't', fields: ['a'], data: [], chart: [] }],
  } as never);
  vm.start();
  for (let at = 0; at < 5; at++) vm.tick();
  const value = (id: string) => vm.variables.find((variable) => variable.id === id)!.getValue() as unknown;
  return { vm, x: value('x'), y: value('y'), z: value('z') };
}

for (const options of [{}, { liveEditing: true }]) {
  const mode = JSON.stringify(options);

  test(`statements in a value slot run and leave undefined ${mode}`, () => {
    const direct = run([set('y', set('x', n(7))), set('z', n(1))], [], options);
    assert.deepEqual([Number(direct.x), direct.y, Number(direct.z)], [7, undefined, 1]);
    const chain = run([set('y', field(set('x', n(7)), field(change('x', n(1)))))], [], options);
    assert.deepEqual([Number(chain.x), chain.y], [8, undefined]);
    assert.equal(chain.vm.unknownBlocks.size, 0);
  });

  test(`a waiting block in a value slot does not hold the script ${mode}`, () => {
    const result = run([set('y', field(b('wait_second', [n(100), null]), field(set('x', n(2))))), set('z', n(1))], [], options);
    assert.deepEqual([Number(result.x), Number(result.z)], [2, 1]);
  });
}

test('a table block in a function header slot does not make the script wait', () => {
  const append = () => b('append_row_to_table', ['t', 'ROW', null]);
  const { vm } = run([set('y', field(append(), field(append()))), set('x', b('get_table_count', ['t', 'ROW']))]);
  assert.equal(vm.tables[0]!.rows.length, 2);
  assert.equal(Number(vm.variables[0]!.getValue()), 3, 'the count includes the field names');
  assert.equal(vm.errors.length, 0);
});

const fn = (id: string, body: Block[], locals: string[] = [], value?: Block) => ({
  id, type: value ? 'value' : 'normal', useLocalVariables: true,
  localVariables: locals.map((local) => ({ id: local, name: local, value: 0 })),
  content: [[value
    ? b('function_create_value', [b('function_field_label', [id, null]), null, null, value], [body])
    : b('function_create', [b('function_field_label', [id, null]), null], [body])]],
});
const local = (id: string) => b('get_func_variable', [id, null]);
const setLocal = (id: string, value: unknown) => b('set_func_variable', [id, value, null]);

test('functions that never wait run as plain calls with fresh locals', () => {
  const add = fn('add', [setLocal('t', b('calc_basic', [local('t'), 'PLUS', n(2)]))], ['t'], local('t'));
  const twice = fn('twice', [set('x', b('func_add')), change('x', b('func_add'))]);
  const result = run([b('func_twice'), set('y', local('nowhere'))], [twice, add]);
  assert.equal(Number(result.x), 4);
  assert.equal(Number(result.y), 0);
});

test('an error inside plain calls still names every function on the way', () => {
  const inner = fn('inner', [b('remove_value_from_list', [n(1), 'missing', null])]);
  const outer = fn('outer', [set('x', n(1)), b('func_inner')]);
  const { vm } = run([b('func_outer'), set('y', n(9))], [outer, inner]);
  assert.equal(vm.errors.length, 1);
  assert.deepEqual(vm.errors[0]!.context!.calls.map((call) => call.name), ['outer', 'inner']);
  assert.equal(vm.errors[0]!.blockType, 'remove_value_from_list');
});

test('a function that waits keeps its callers waiting', () => {
  const slow = fn('slow', [b('wait_second', [n(100), null]), set('x', n(1))]);
  const caller = fn('caller', [b('func_slow'), set('y', n(1))]);
  const result = run([b('func_caller'), set('z', n(1))], [caller, slow]);
  assert.deepEqual([result.x, result.y, result.z].map(Number), [0, 0, 0]);
});

const endless = (extra: Block[] = []) => fn('rec', [b('func_rec'), ...extra]);
const fail = () => b('remove_value_from_list', [n(1), 'missing', null]);

for (const options of [{}, { liveEditing: true }]) {
  test(`after an endless recursion a failing block is skipped for 300 ms ${JSON.stringify(options)}`, () => {
    const soon = run([b('func_rec'), set('x', n(1)), fail(), set('y', n(1))], [endless()], options);
    assert.deepEqual([Number(soon.x), Number(soon.y), soon.vm.errors.length], [1, 1, 0]);
    const late = run([b('func_rec'), b('wait_second', [n(0.001), null]), set('x', n(1)), fail()], [endless()], options);
    assert.equal(late.vm.errors.length, 0);
    const plain = run([set('x', n(1)), fail(), set('y', n(1))], [endless()], options);
    assert.equal(plain.vm.errors.length, 1, 'without the recursion the error still stops the work');
  });
}

test('two endless calls in one function stop with an error instead of freezing', () => {
  const { vm } = run([b('func_rec'), set('y', n(1))], [endless([b('func_rec')])]);
  assert.match(vm.errors[0]!.message, /끝나지 않는 재귀/);
});
