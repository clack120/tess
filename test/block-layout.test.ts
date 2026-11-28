import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { makeBlock } from '../packages/compiler/src/context.ts';
import { estimatedThreadHeight, layoutThreads } from '../packages/compiler/src/layout.ts';

test('short scripts are placed close together, long nested scripts leave room', () => {
  const hat = () => makeBlock('hat', 'when_scene_start');
  const action = () => makeBlock('action', 'hide');
  const nested = makeBlock('loop', 'repeat_while_true', [], [[action(), action(), action(), action(), action()]]);
  const first = [hat(), action()];
  const second = [hat(), action(), action(), nested];
  const third = [hat(), action()];
  layoutThreads([first, second, third]);
  assert.deepEqual([first[0]!.y, second[0]!.y, third[0]!.y], [30, 112, 112 + 34 + 28 * 2 + 43 + 28 * 5 + 5 + 15]);
  assert.equal(estimatedThreadHeight(first), 67);
});

test('both conditional branches and empty branches contribute height', () => {
  const action = () => makeBlock('action', 'hide');
  const conditional = makeBlock('if', 'if_else', [], [[action(), action()], []]);
  const thread = [makeBlock('hat', 'when_scene_start'), conditional];
  assert.equal(estimatedThreadHeight(thread), 34 + 71 + 56 + 20 + 5);
});

test('many scripts wrap into columns and a tall script keeps its own space', () => {
  const hat = () => makeBlock('hat', 'when_scene_start');
  const action = () => makeBlock('action', 'hide');
  const tall = [hat(), ...Array.from({ length: 50 }, action)];
  const short = [hat(), action()];
  const rest = Array.from({ length: 20 }, () => [hat(), action()]);
  layoutThreads([tall, short, ...rest]);
  assert.deepEqual([tall[0]!.x, tall[0]!.y], [50, 30]);
  assert.deepEqual([short[0]!.x, short[0]!.y], [650, 30]);
  assert.ok(rest.some(thread => thread[0]!.x > short[0]!.x));
});

test('compiled events and brush-default scripts are laid out in source order', () => {
  const result = compileProject(`scene "s":
  object "o":
    draw_width = 2
    when start do
      hide
    end
    when cloned do
      show
    end
  end
end`);
  assert.deepEqual(result.errors, []);
  const scripts = JSON.parse(result.project!.objects[0]!.script);
  assert.equal(scripts.length, 3);
  assert.deepEqual(scripts.map((thread: any[]) => thread[0].x), [50, 50, 50]);
  assert.deepEqual(scripts.map((thread: any[]) => thread[0].y), [30, 112, 194]);
});
