import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypes } from '@entropy/core/strip-types';

test('table grid is retained for value edits and rebuilt for geometry changes', () => {
  let clears = 0;
  class Graphics {
    clear() { clears++; return this; }
    roundRect() { return this; } rect() { return this; } fill() { return this; }
    stroke() { return this; } moveTo() { return this; } lineTo() { return this; }
  }
  class Container { children: unknown[] = []; position = { set() {} }; addChild(...v: unknown[]) { this.children.push(...v); } }
  class Text extends Container {
    text = ''; style: { fill: unknown } = { fill: '#16161a' }; resolution = 1; visible = true; height = 11;
    constructor(_options: unknown) { super(); }
  }
  const stage = { width: 480, height: 270 };
  const context = vm.createContext({ Graphics, Container, Text, stage });
  const source = stripTypes(fs.readFileSync(new URL('../packages/vm/src/render/overlay.ts', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
  vm.runInContext(`${source}\nthis.Overlay = Overlay;`, context);
  const overlay = Object.create(context.Overlay.prototype);
  const table = { name: 'Table', fields: ['A'], rows: [[1]] };
  const frame = new Graphics();
  overlay.openTable = table;
  overlay.tableView = { root: new Container(), frame, title: new Text({}), cells: [], geometry: null };
  overlay.drawTable();
  assert.equal(clears, 1);
  assert.equal(overlay.tableView.cells[2].text, '1');
  table.rows[0]![0] = 2;
  overlay.drawTable();
  assert.equal(clears, 1, 'editing a cell keeps the grid');
  assert.equal(overlay.tableView.cells[2].text, '2', 'the cell still updates');
  table.rows.push([3]);
  overlay.drawTable();
  assert.equal(clears, 2, 'adding a visible row rebuilds the grid');
  table.fields.push('B');
  overlay.drawTable();
  assert.equal(clears, 3, 'changing columns rebuilds the grid');
  stage.width = 640;
  overlay.drawTable();
  assert.equal(clears, 4, 'resizing the stage rebuilds the grid');
  const originalLineTo = frame.lineTo;
  frame.lineTo = () => { throw new Error('grid failed'); };
  stage.width = 800;
  assert.throws(() => overlay.drawTable(), /grid failed/);
  frame.lineTo = originalLineTo;
  stage.width = 640;
  overlay.drawTable();
  assert.equal(clears, 6, 'a failed grid draw is retried even after returning to the old geometry');
});
