import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { compareCode, compareEntryProjects, decompileProject } from '@entropy/decompiler';
import type { RawEntity } from '@entropy/decompiler';
import { seedMarks, seedPrediction } from '../packages/decompiler/src/check.ts';
import { ProjectReader } from '../packages/decompiler/src/reader.ts';
import type { PassState } from '../packages/decompiler/src/types.ts';

// The default decompile decides the general form from the blocks alone; `exact: 'verify'` compiles again and
// corrects it. Both must give a project whose code, data and layout equal the original.

let counter = 0;
const block = (type: string, params: unknown[] = [], statements: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  id: `p${counter++}`, x: 0, y: 0, type, params, statements,
  movable: null, deletable: 1, emphasized: false, readOnly: null, copyable: true, extensions: [], ...extra,
});
const num = (value: string | number) => block('number', [value]);
const text = (value: string | number) => block('text', [value]);
const hat = () => block('when_run_button_click', [null]);

function projectOf(threads: unknown[][], extra: Partial<RawEntity> = {}): RawEntity {
  return {
    name: 'p', speed: 60, scenes: [{ id: 's1', name: 's' }],
    variables: [{ id: 'v1', name: 'a', variableType: 'variable', value: 0, object: null, visible: false, x: 0, y: 0 }],
    messages: [], functions: [], aiUtilizeBlocks: [], expansionBlocks: [],
    objects: [{
      id: 'o1', name: 'o', objectType: 'sprite', scene: 's1', rotateMethod: 'free', selectedPictureId: null,
      entity: { x: 0, y: 0, scaleX: 1, scaleY: 1, visible: true },
      sprite: { pictures: [], sounds: [] }, script: JSON.stringify(threads),
    }],
    ...extra,
  } as unknown as RawEntity;
}

function rebuilt(project: RawEntity, exact: 'predict' | 'verify') {
  const result = decompileProject(project, [], { inline: true, exact });
  const compiled = compileProject(result.source, { path: '/work/entry.etp', checks: false });
  assert.deepEqual(compiled.errors, [], result.source);
  return { source: result.source, project: compiled.project as unknown as RawEntity };
}

const shapes: Array<[string, unknown[][]]> = [
  ['numbers saved as numbers or as odd text', [[hat(), block('set_variable', ['v1', num(5), null]), block('set_variable', ['v1', num('007'), null]), block('set_variable', ['v1', text(3), null])]]],
  ['colors in color slots and in number blocks', [[hat(), block('set_color', [block('color', ['#102030']), null]), block('text_change_font_color', ['#ABCDEF', null]), block('set_variable', ['v1', num('#00ff00'), null])]]],
  ['a parameter count other than the compiler writes', [[hat(), block('wait_second', [num('1')]), block('hide', [null, null]), block('sound_silent_all', [null])]]],
  ['a value in a label slot', [[hat(), block('show', ['x']), block('repeat_inf', [block('True', [null]), null], [[block('wait_second', [num('1'), null])]])]]],
  ['empty value slots', [[hat(), block('wait_second', [null, null]), block('_if', [null, null], [[block('hide', [null])]])]]],
  ['a flow block carried in a value slot', [[hat(), block('repeat_basic', [num('3'), null], [[block('wait_second', [block('continue_repeat', [null]), null])]])]]],
  ['a variable that does not exist', [[hat(), block('set_variable', ['gone', num('1'), null]), block('change_variable', ['also_gone', num('1'), null])]]],
  ['angle blocks and numbers in angle slots', [[hat(), block('rotate_relative', [num('90'), null]), block('rotate_absolute', [block('angle', ['45']), null]), block('set_variable', ['v1', block('angle', ['45']), null])]]],
  ['a note with spaces at its end', [[hat(), block('hide', [null], [], { comment: { value: 'note  ', width: 160, height: 160, readOnly: false, visible: true, display: true, movable: true, isOpened: true, deletable: 1, type: 'comment', x: 0, y: 0 } })]]],
  ['a forever loop written as while true', [[hat(), block('repeat_while_true', [block('True', [null]), 'while', null], [[block('wait_second', [num('1'), null])]])]]],
];

test('the fast prediction seed marks the same blocks and positions as exact comparison', () => {
  const project = projectOf(shapes.flatMap(([, threads]) => threads));
  const reader = new ProjectReader(project);
  const state = (): PassState => ({ reader, rawBlocks: new Set(), rawThreads: new Set(), threadPositions: new Map(), synthetic: new Map(), dropSynthetic: new Set(), rawEntities: new Set() });
  const exact = state(), fast = state();
  seedMarks(project, exact);
  seedPrediction(project, fast);
  assert.deepEqual(fast.rawBlocks, exact.rawBlocks);
  assert.deepEqual(fast.threadPositions, exact.threadPositions);
});

test('fast seeding matches legacy function bodies and parameter type collisions', () => {
  const argument = block('function_create', []);
  const field = block('function_field_string', [argument, null], [], { copyable: false, assemble: false });
  const create = block('function_create', [field], [], { copyable: false, deletable: false });
  const project = projectOf([], { functions: [{ id: 'f1', content: JSON.stringify([[create, block('hide', [null])]]), localVariables: [] }] });
  const reader = new ProjectReader(project);
  const state = (): PassState => ({ reader, rawBlocks: new Set(), rawThreads: new Set(), threadPositions: new Map(), synthetic: new Map(), dropSynthetic: new Set(), rawEntities: new Set() });
  const exact = state(), fast = state();
  seedMarks(project, exact);
  seedPrediction(project, fast);
  assert.deepEqual(fast.rawBlocks, exact.rawBlocks);
  assert.deepEqual(fast.threadPositions, exact.threadPositions);
});

for (const [name, threads] of shapes) {
  test(`the rules and the exact check both keep ${name}`, () => {
    for (const exact of ['predict', 'verify'] as const) {
      const project = projectOf(threads);
      const { source, project: after } = rebuilt(project, exact);
      const verdict = compareCode(project, after, { positions: true });
      assert.deepEqual(verdict.differences, [], `${exact}\n${source}`);
    }
  });
}

test('verification preserves a predicted raw number inside readable statements', () => {
  const project = projectOf([[hat(), block('repeat_basic', [num(10), null], [[block('move_direction', [num(10), null])]])]]);
  const predicted = rebuilt(project, 'predict');
  const verified = rebuilt(project, 'verify');
  assert.deepEqual(compareCode(project, predicted.project, { positions: true }).differences, []);
  assert.deepEqual(compareCode(project, verified.project, { positions: true }).differences, []);
  assert.equal(predicted.source, verified.source);
});

test('the rules write the readable form where it comes back unchanged', () => {
  const project = projectOf([[hat(), block('move_direction', [num('10'), null]), block('wait_second', [num('1'), null])]]);
  const { source } = rebuilt(project, 'predict');
  assert.doesNotMatch(source, /@entry\./);
});

test('project state outside the code survives a round trip', () => {
  const source = [
    'project:', '  title "state"', '  menu_width 320', '  canvas_width 640',
    '  timer_name "시계"', '  timer_value 12', '  timer_visible true', '  timer_x 100', '  timer_y -40',
    '  answer_value "안녕"', '  answer_visible true', '  expansion_blocks ""', '  ai_blocks ""', 'end',
    'scene "s":', '  object "a":', '    var n = 1', '    when start do', '      n += 1', '    end', '  end',
    '  object "b":', '    when start do', '      wait 1', '    end', '  end', 'end', '',
  ].join('\n');
  const first = compileProject(source, { path: '/work/entry.etp', checks: false });
  assert.deepEqual(first.errors, []);
  const project = first.project as unknown as RawEntity;
  assert.equal((project as any).interface.menuWidth, 320);
  const second = compileProject(decompileProject(project, [], { inline: true }).source, { path: '/work/entry.etp', checks: false });
  assert.deepEqual(second.errors, []);
  const audit = compareEntryProjects(project, second.project as unknown as RawEntity);
  assert.deepEqual(audit.differences, []);
});

test('selection survives regrouping objects in scene order', () => {
  const project = projectOf([[hat()]]);
  const selected = project.objects[0];
  project.scenes.push({ id: 's2', name: 'second' });
  project.objects.push({ ...selected, id: 'o2', name: 'other', script: '[]' });
  selected.scene = 's2';
  project.interface = { object: selected.id };
  const { project: after } = rebuilt(project, 'predict');
  assert.equal(after.objects.find((o: RawEntity) => o.id === after.interface.object)?.name, 'o');
});

test('a selected object that no longer exists is kept as its saved id', () => {
  const project = projectOf([[hat(), block('hide', [null])]], { interface: { menuWidth: 280, canvasWidth: 480, object: 'gone' } } as never);
  const { source, project: after } = rebuilt(project, 'predict');
  assert.match(source, /selected "=gone"/);
  assert.equal((after as any).interface.object, 'gone');
});

test('saved scale ratios and slider bounds that the usual syntax cannot hold are kept exactly', () => {
  const source = [
    'project:', '  title "x"', 'end',
    'scene "s":', '  object "a":', '    scale_ratio_x = 0.30000000000000004', '    scale_ratio_y = 0.1',
    '    var v = 3 from "0" to "10"', '    when start do', '      wait 1', '    end', '  end', 'end', '',
  ].join('\n');
  const first = compileProject(source, { path: '/work/entry.etp', checks: false });
  assert.deepEqual(first.errors, [], source);
  const project = first.project as any;
  assert.equal(project.objects[0].entity.scaleX, 0.30000000000000004);
  assert.equal(project.variables.find((item: any) => item.name === 'v').maxValue, '10');
  const again = decompileProject(project, [], { inline: true });
  assert.match(again.source, /from "0" to "10"/);
  const second = compileProject(again.source, { path: '/work/entry.etp', checks: false }).project as any;
  assert.equal(second.objects[0].entity.scaleX, 0.30000000000000004);
  assert.equal(second.objects[0].entity.scaleY, 0.1);
});
