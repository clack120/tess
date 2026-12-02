import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';
import { PixiRenderer } from '../packages/vm/src/render/renderer.ts';

test('default and invalid layer selectors preserve Entry behavior after a source round trip', () => {
  for (const [option, expected] of [[null, 'FRONT'], ['invalid', 'invalid'], ['__proto__', '__proto__'], [false, false], [-3, -3]] as const) {
    const original = compileProject('object "actor":\n when start do\n  order first\n end\nend');
    assert.deepEqual(original.errors, []);
    const project = original.project!;
    const script = JSON.parse(project.objects[0]!.script);
    script[0][1].params[0] = option;
    project.objects[0]!.script = JSON.stringify(script);
    const rebuilt = compileProject(decompileProject(project as never, [], { inline: true }).source);
    assert.deepEqual(rebuilt.errors, []);
    for (const candidate of [project, rebuilt.project!]) {
      const calls: unknown[] = [];
      const renderer = { attach() {}, addEntity() {}, setScene() {}, flush() {}, moveEntity(_entity: unknown, value: unknown) { calls.push(value); } };
      const vm = new Vm({ renderer: renderer as never, audio: null });
      vm.load(candidate as never); vm.start(); vm.tick();
      assert.deepEqual(vm.errors, []);
      assert.deepEqual(calls, [expected]);
    }
  }
});

test('renderer moves backward only for the BACKWARD selector', () => {
  const back = {}, middle = {}, front = {};
  const children = [back, middle, front].map(entity => ({ __entity: entity }));
  const layer = {
    children,
    getChildIndex(root: unknown) { return this.children.indexOf(root as never); },
    setChildIndex(root: unknown, index: number) { this.children.splice(this.children.indexOf(root as never), 1); this.children.splice(index, 0, root as never); },
  };
  const views = new Map(children.map((root, i) => [[back, middle, front][i], { root, stamps: [], brush: null, paint: null }]));
  const renderer = { layerOf: () => layer, views };
  PixiRenderer.prototype.moveEntity.call(renderer as never, middle as never, 'invalid');
  assert.deepEqual(children.map(child => child.__entity), [back, middle, front]);
  PixiRenderer.prototype.moveEntity.call(renderer as never, middle as never, 'BACKWARD');
  assert.deepEqual(children.map(child => child.__entity), [middle, back, front]);
});
