import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypes } from '@entropy/core/strip-types';

test('speech bubble notch changes only when its shape changes', () => {
  class Graphics {
    clears = 0; commands: unknown[][] = [];
    clear() { this.clears++; this.commands = []; return this; }
    roundRect(...args: unknown[]) { this.commands.push(['roundRect', ...args]); return this; }
    circle(...args: unknown[]) { this.commands.push(['circle', ...args]); return this; }
    moveTo(...args: unknown[]) { this.commands.push(['moveTo', ...args]); return this; }
    lineTo(...args: unknown[]) { this.commands.push(['lineTo', ...args]); return this; }
    fill(...args: unknown[]) { this.commands.push(['fill', ...args]); return this; }
    stroke(...args: unknown[]) { this.commands.push(['stroke', ...args]); return this; }
  }
  class Container {
    children: any[] = []; visible = true; x = 0; y = 0;
    position = { set: (x: number, y: number) => { this.x = x; this.y = y; } };
    pivot = { set() {} }; scale = { set() {} };
    addChild(...children: any[]) { this.children.push(...children); }
    destroy() { this.children.length = 0; }
    getChildIndex(child: any) { return this.children.indexOf(child); }
    setChildIndex(child: any, index: number) { this.children.splice(this.children.indexOf(child), 1); this.children.splice(index, 0, child); }
  }
  class Text extends Container {
    text: string; width = 40; height = 20;
    constructor(options: any) { super(); this.text = options.text; }
  }
  const stage = { worldWidth: 480, worldHeight: 270, scale: 1, halfWidth: 240, halfHeight: 135 };
  const entityBounds = (entity: any, rect: any) => Object.assign(rect, entity.bounds);
  const context = vm.createContext({ Graphics, Container, Text, stage, entityBounds });
  const source = stripTypes(fs.readFileSync(new URL('../packages/vm/src/render/overlay.ts', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
  vm.runInContext(`${source}\nthis.Overlay = Overlay;`, context);
  const overlay = new context.Overlay(new Container());
  const entity: { visible: boolean; target: { sceneId: string }; dialog: { message: string; mode: string } | null; bounds: { x: number; y: number; width: number; height: number } } =
    { visible: true, target: { sceneId: 'scene' }, dialog: { message: 'hello', mode: 'speak' },
    bounds: { x: 100, y: 100, width: 20, height: 20 } };
  overlay.currentScene = () => 'scene';
  overlay.setDialog(entity);
  let view = overlay.dialogs.get(entity);
  overlay.placeDialog(entity, view);
  assert.equal(view.notch.clears, 1);
  assert.deepEqual(view.notch.commands.slice(0, 3), [['moveTo', 2, 30], ['lineTo', 2, 39], ['lineTo', 12, 30]]);
  const initialX = view.root.x;
  entity.bounds.x += 10;
  overlay.placeDialog(entity, view);
  assert.equal(view.root.x, initialX + 10, 'position follows the object');
  assert.equal(view.notch.clears, 1, 'movement in the same region retains geometry');
  entity.bounds.x = 400;
  overlay.placeDialog(entity, view);
  assert.equal(view.notch.clears, 2, 'crossing the horizontal midpoint flips the notch');
  assert.deepEqual(view.notch.commands.slice(0, 3), [['moveTo', 38, 30], ['lineTo', 38, 39], ['lineTo', 28, 30]]);
  entity.bounds.y = 0;
  overlay.placeDialog(entity, view);
  assert.equal(view.notch.clears, 3, 'near the top edge the notch flips vertically');
  assert.deepEqual(view.notch.commands.slice(0, 3), [['moveTo', 38, -10], ['lineTo', 38, -19], ['lineTo', 28, -10]]);
  view.text.width = 60; view.text.height = 40;
  overlay.placeDialog(entity, view);
  assert.equal(view.notch.clears, 4, 'changed text dimensions refresh the notch, including multiline or font changes');
  assert.deepEqual(view.notch.commands.slice(0, 3), [['moveTo', 58, -10], ['lineTo', 58, -19], ['lineTo', 48, -10]]);
  entity.dialog!.mode = 'think';
  overlay.setDialog(entity);
  overlay.placeDialog(entity, view);
  assert.equal(view.notch.clears, 5, 'switching to thought bubbles changes shape');
  assert.equal(view.notch.commands[0][0], 'circle');
  entity.visible = false;
  overlay.placeDialog(entity, view);
  assert.equal(view.root.visible, false);
  entity.visible = true;
  overlay.placeDialog(entity, view);
  assert.equal(view.root.visible, true);
  assert.equal(view.notch.clears, 5, 'visibility changes preserve geometry');
  entity.dialog = null;
  overlay.setDialog(entity);
  assert.equal(overlay.dialogs.size, 0);
  entity.dialog = { message: 'new', mode: 'speak' };
  overlay.setDialog(entity);
  view = overlay.dialogs.get(entity);
  overlay.placeDialog(entity, view);
  assert.equal(view.notch.clears, 1, 'a recreated bubble gets its own geometry');
  const originalLineTo = view.notch.lineTo;
  view.notch.lineTo = () => { throw new Error('drawing failed'); };
  entity.bounds.x = 10;
  assert.throws(() => overlay.placeDialog(entity, view), /drawing failed/);
  view.notch.lineTo = originalLineTo;
  entity.bounds.x = 400;
  overlay.placeDialog(entity, view);
  assert.equal(view.notch.clears, 3, 'a failed draw must be retried even after returning to the old shape');
  assert.deepEqual(view.notch.commands.slice(0, 3), [['moveTo', 38, -10], ['lineTo', 38, -19], ['lineTo', 28, -10]]);
});
