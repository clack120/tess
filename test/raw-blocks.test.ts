import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject, verifyEntryProject } from '@entropy/compiler';
import { compareCode, decompileProject } from '@entropy/decompiler';
import type { RawEntity } from '@entropy/decompiler';

// Blocks as Entry stores them. The ids and flags are filled in like a saved project would.
let counter = 0;
const block = (type: string, params: unknown[] = [], statements: unknown[] = []) => ({
  id: `b${counter++}`, x: 0, y: 0, type, params, statements,
  movable: null, deletable: 1, emphasized: false, readOnly: null, copyable: true, extensions: [],
});
const num = (value: string) => block('number', [value]);
const hat = () => block('when_run_button_click', [null]);

test('an empty saved thread survives alongside executable stacks', () => {
  const original = projectOf([[], [hat()], []]);
  const { source } = decompileProject(original, [], { inline: true, exact: 'verify' });
  const result = compileProject(source);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(compareCode(original, result.project!).differences, []);
});

function projectOf(threads: unknown[][], extra: Partial<RawEntity> = {}): RawEntity {
  return {
    name: 'raw', speed: 60, scenes: [{ id: 's1', name: 's' }],
    variables: [{ id: 'v1', name: 'a', variableType: 'variable', value: 0, object: null, visible: false, x: 0, y: 0 }],
    messages: [], functions: [], aiUtilizeBlocks: [],
    objects: [{
      id: 'o1', name: 'o', objectType: 'sprite', scene: 's1', rotateMethod: 'free', selectedPictureId: null,
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [], sounds: [] }, script: JSON.stringify(threads),
    }],
    ...extra,
  } as unknown as RawEntity;
}

function compileText(source: string) {
  const result = compileProject(source, { path: '/work/entry.etp' });
  assert.deepEqual(result.errors, [], result.errors.map(error => error.message).join('\n'));
  assert.ok(result.project);
  return result;
}

// Decompile, compile again and require every block, parameter and statement list to be identical.
function roundTrip(project: RawEntity) {
  const first = decompileProject(project, [], { inline: true });
  assert.deepEqual(first.diagnostics, [], first.warnings.join('\n'));
  const compiled = compileText(first.source);
  const verdict = compareCode(project, compiled.project as unknown as RawEntity, { positions: true });
  assert.deepEqual(verdict.differences, [], first.source);
  assert.deepEqual(verifyEntryProject(compiled.project!, { references: false, rawBlockIds: compiled.rawBlockIds }), []);
  // The text does not change on the next round either.
  const second = decompileProject(compiled.project as unknown as RawEntity, [], { inline: true });
  assert.equal(second.source, first.source);
  return first.source;
}

const scriptOf = (project: { objects: Array<{ script: string }> }, index = 0) => JSON.parse(project.objects[index]!.script) as any[][];

function body(source: string) {
  return `project:\n  title "t"\nend\nscene "s":\n  object "o":\n    var a = 0\n    when start do\n${source}\n    end\n  end\nend\n`;
}

test('a command block in a value slot keeps its type and parameters', () => {
  const source = roundTrip(projectOf([[hat(), block('dialog', [block('move_direction', [num('10'), null]), 'speak', null])]]));
  assert.match(source, /^ {6}say @entry\.move_direction\(10, @null\)$/m);
});

test('stop_repeat and continue_repeat work as values', () => {
  const source = roundTrip(projectOf([[
    hat(),
    block('set_variable', ['v1', block('stop_repeat')]),
    block('set_variable', ['v1', block('continue_repeat')]),
  ]]));
  assert.match(source, /@entry\.set_variable\('a', @entry\.stop_repeat\(\)\)/);
  assert.match(source, /@entry\.set_variable\('a', @entry\.continue_repeat\(\)\)/);
});

test('a value block can stand alone as a statement', () => {
  const source = roundTrip(projectOf([[hat(), block('calc_basic', [num('1'), 'PLUS', num('2')])]]));
  assert.match(source, /^ {6}@entry\.calc_basic\(1, 'PLUS', 2\)$/m);
});

test('a block with statements can sit in a value slot', () => {
  const source = roundTrip(projectOf([[
    hat(),
    block('set_variable', ['v1', block('repeat_basic', [num('3')], [[block('move_direction', [num('1'), null])]])]),
  ]]));
  assert.match(source, /@entry\.set_variable\('a', @entry\.repeat_basic\(3\) \{\n {8}forward 1\n {6}\}\)/);
});

test('a condition inside arithmetic inside a condition keeps its structure', () => {
  const inner = block('boolean_basic_operator', [num('1'), 'EQUAL', num('1')]);
  const arithmetic = block('calc_basic', [inner, 'PLUS', num('1')]);
  const condition = block('boolean_basic_operator', [arithmetic, 'BIGGER', num('0')]);
  roundTrip(projectOf([[hat(), block('_if', [condition], [[block('wait_second', [num('1'), null])]])]]));
});

test('empty slots, missing parameters and extra parameters are not filled in or dropped', () => {
  const project = projectOf([[hat(), block('move_direction', [null, null, 'extra']), block('wait_second', [])]]);
  const source = roundTrip(project);
  assert.match(source, /^ {6}@entry\.move_direction\(@null, @null, 'extra'\)$/m);
  assert.match(source, /^ {6}@entry\.wait_second\(\)$/m);
  const rebuilt = scriptOf(compileText(source).project!)[0]!;
  assert.deepEqual(rebuilt[2].params, []);
  assert.deepEqual(rebuilt[1].params, [null, null, 'extra']);
});

test('unknown block types and their statement lists are kept', () => {
  const unknown = block('brand_new_block', [num('1'), 'X', null], [[block('stop_repeat')], []]);
  const source = roundTrip(projectOf([[hat(), unknown]]));
  assert.match(source, /@entry\.brand_new_block\(1, 'X', @null\) \{\n {8}@entry\.stop_repeat\(\)\n {6}\} \{ \}/);
  const rebuilt = scriptOf(compileText(source).project!)[0]![1];
  assert.equal(rebuilt.type, 'brand_new_block');
  assert.equal(rebuilt.statements.length, 2);
  assert.deepEqual(rebuilt.statements[1], []);
});

test('block types that are not identifiers are quoted', () => {
  const source = roundTrip(projectOf([[hat(), block('type with spaces', [])]]));
  assert.match(source, /@entry\."type with spaces"\(\)/);
});

test('blocks outside any script are kept as threads with their position', () => {
  const floating = [block('move_direction', [num('5'), null])];
  floating[0]!.x = 120.5; floating[0]!.y = -33;
  const source = roundTrip(projectOf([[hat()], floating]));
  assert.match(source, /@at 120\.5 -33\n {4}@thread \{\n {6}forward 5\n {4}\}/);
});

test('the compiler writes the general form exactly as given', () => {
  const result = compileText(body(`      @entry.move_direction(@null, 'x') @meta '{"movable":true,"emphasized":true}'\n      @entry.wait_second()`));
  const thread = scriptOf(result.project!)[0]!;
  assert.equal(thread[1].type, 'move_direction');
  // The parameter list has exactly what was written: no default fills the empty slot or adds an indicator.
  assert.deepEqual(thread[1].params, [null, 'x']);
  assert.equal(thread[1].movable, true);
  assert.equal(thread[1].emphasized, true);
  assert.deepEqual(thread[2].params, []);
});

test('param literals: strings, null, fields and JSON', () => {
  const source = body(`      @entry.custom_block('text', @null, @field(3), @field(true), @json('{"k":[1,2]}'), 4)`);
  const thread = scriptOf(compileText(source).project!)[0]!;
  assert.deepEqual(thread[1].params.slice(0, 5), ['text', null, 3, true, { k: [1, 2] }]);
  assert.equal(thread[1].params[5].type, 'number');
});

test('names in reference slots become the IDs of the project', () => {
  const result = compileText(body(`      @entry.set_variable('a', 5)`));
  const variable = result.project!.variables.find(item => item.name === 'a')!;
  assert.equal(scriptOf(result.project!)[0]![1].params[0], variable.id);
  // A leading = writes the ID itself and a missing name is an error.
  const literal = compileText(body(`      @entry.set_variable('=ghost-id', 5)`));
  assert.equal(scriptOf(literal.project!)[0]![1].params[0], 'ghost-id');
  const missing = compileProject(body(`      @entry.set_variable('nothing', 5)`), { path: '/work/entry.etp' });
  assert.ok(missing.errors.length > 0);
});

test('an ID that points nowhere survives the round trip as written', () => {
  const dangling = block('set_variable', ['gone', num('1'), null]);
  const source = roundTrip(projectOf([[hat(), dangling]]));
  assert.match(source, /'=gone'/);
});

test('the normal syntax stays in use where it compiles back to the same blocks', () => {
  const compiled = compileText(body(`      forward 10\n      a = 1\n      repeat 3:\n        wait 1\n      end`));
  const result = decompileProject(compiled.project as unknown as RawEntity, [], { inline: true });
  assert.doesNotMatch(result.source, /@entry\./);
  assert.match(result.source, /forward 10/);
});

test('the general form is used for a block only when its normal syntax would change it', () => {
  // One statement stays in the readable form while the odd one beside it is written in full.
  const project = projectOf([[hat(), block('move_direction', [num('10'), null]), block('wait_second', [null, null])]]);
  const source = roundTrip(project);
  assert.match(source, /^ {6}forward 10$/m);
  assert.match(source, /^ {6}@entry\.wait_second\(@null, @null\)$/m);
});

test('function bodies and headers keep every block', () => {
  const header = block('function_create', [block('function_field_label', ['f', null])], [[]]);
  const content = [[header, block('calc_basic', [num('1'), 'PLUS', num('2')]), block('stop_repeat')]];
  const project = projectOf([[hat()]], { functions: [{ id: 'fn1', content: JSON.stringify(content), useLocalVariables: false }] } as never);
  const source = roundTrip(project);
  assert.match(source, /^function f\(\) @header @entry\.function_field_label\(/m);
  assert.match(source, /@entry\.calc_basic\(1, 'PLUS', 2\)/);
});

test('block comments in the general form keep their text and size', () => {
  const odd = block('move_direction', [null, null]) as Record<string, unknown>;
  odd.comment = { x: 5, y: 6, width: 170, height: 90, value: 'note', readOnly: false, visible: true, display: true, movable: true, isOpened: false, deletable: 1, type: 'comment' };
  roundTrip(projectOf([[hat(), odd]]));
});

test('a general-form block cannot hide a syntax error: bad lists are reported', () => {
  const broken = compileProject(body(`      @entry.repeat_basic(3) { forward 1`), { path: '/work/entry.etp' });
  assert.ok(broken.errors.length > 0);
});

test('_backupParams and a function definition flag come back exactly', () => {
  const call = block('func_x1', [num('1')]);
  (call as any)._backupParams = [num('7'), null];
  const source = roundTrip(projectOf([[hat(), call]], {
    functions: [{
      id: 'x1', type: 'normal', fieldNames: [], localVariables: [],
      content: JSON.stringify([[{ ...block('function_create', [block('function_field_label', ['f', null])]), deletable: false, copyable: false }, block('wait_second', [num('1')])]]),
    }],
  } as never));
  assert.match(source, /@backup\(/);
});

test('a function whose definition is not the first stack keeps its place', () => {
  const create = { ...block('function_create', [block('function_field_label', ['f', null])]), deletable: false, copyable: false };
  const source = roundTrip(projectOf([[hat()]], {
    functions: [{
      id: 'x1', type: 'normal', fieldNames: [], localVariables: [],
      content: JSON.stringify([[block('comment')], [create, block('wait_second', [num('1')])]]),
    }],
  } as never));
  assert.match(source, /"threadIndex":1/);
});

test('a block comment keeps its size and open state', () => {
  const commented = { ...block('wait_second', [num('1')]), comment: { id: 'c1', x: 0, y: 0, width: 220, height: 90, value: ' note ', isOpened: false } };
  roundTrip(projectOf([[hat(), commented]]));
});

test('a realtime variable that belongs to an object compiles', () => {
  const source = 'project:\n  title "t"\nend\nscene "s":\n  object "o":\n    realtime var rt = 0\n    when start do\n      rt = 1\n    end\n  end\nend\n';
  const result = compileProject(source, { path: '/work/entry.etp' });
  assert.deepEqual(result.errors.map(error => error.message), []);
  const variable = result.project!.variables.find(item => item.name === 'rt') as any;
  assert.equal(variable.isRealTime, true);
  assert.ok(variable.object);
});
