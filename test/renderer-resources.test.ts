import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypes } from '@entropy/core/strip-types';

function setup() {
  const cache = new Map<string, any>(), aliases = new Set<string>(), unloads: string[] = [];
  const pending: Array<() => void> = [];
  let held = false, holdUnload = false;
  const failures = new Set<string>();
  const unloadsPending: Array<() => void> = [];
  const assets = {
    resolver: { removeAlias: (src: string) => aliases.delete(src) },
    async load({ src }: { src: string }) {
      if (failures.has(src)) throw new Error('broken image');
      aliases.add(src);
      if (held) await new Promise<void>(resolve => pending.push(resolve));
      if (!cache.has(src)) cache.set(src, { source: { resource: {} }, width: 10, height: 10, destroyed: false });
      return cache.get(src);
    },
    async unload(src: string) {
      unloads.push(src);
      if (holdUnload) await new Promise<void>(resolve => unloadsPending.push(resolve));
      const texture = cache.get(src); if (texture) texture.destroyed = true;
      cache.delete(src);
    },
  };
  class Container { children: unknown[] = []; destroy() {} }
  const context = vm.createContext({ URL, AbortController, document: {
    baseURI: 'https://example.test/',
    createElement: () => ({ getContext: () => ({ measureText: () => ({ width: 20, alphabeticBaseline: -5 }) }) }),
  },
    fontStringFromTextStyle: (style: { fontSize: number; fontFamily: string }) => `${style.fontSize}px ${style.fontFamily}`,
    CanvasTextMetrics: {
      measureFont: () => ({ ascent: 18, fontSize: 22 }),
      measureText: (text: string) => ({ lines: text.split('\n') }),
    },
    Application: class {
      renderer = { resolution: 1 };
      stage = { renderGroup: null };
      canvas = { addEventListener() {}, removeEventListener() {} };
      destroy() {}
    }, Container, TextStyle: class {}, Texture: { EMPTY: {} }, Assets: assets,
    Color: class { alpha = 1; toNumber() { return 0; } }, svgSharpness: () => 2,
    loadYield: () => () => undefined,
    stage: { scale: 1, worldWidth: 640, worldHeight: 360 }, MAX_SHARPNESS: 6,
  });
  const source = stripTypes(fs.readFileSync(new URL('../packages/vm/src/render/renderer.ts', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
  vm.runInContext(`${source}\nthis.Engine=PixiRenderer;this.colors=colorCache;this.color=usableColor;`, context);
  const create = () => { const engine = new context.Engine(); engine.ready = true; return engine; };
  const picture = (id = 'p', fileurl = '/picture.png') => ({ id, fileurl, imageType: 'png', dimension: { width: 10, height: 10 } });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  return { create, picture, cache, aliases, unloads, pending, context, settle, unloadsPending,
    failures, resume: () => { held = false; },
    hold: () => { held = true; }, holdUnload: () => { holdUnload = true; } };
}

test('stamp applies its captured colour filter and releases it on erase', () => {
  const { create, context } = setup();
  let destroyed = false;
  context.ColorMatrixFilter = class { matrix: number[] = []; destroy() { destroyed = true; } };
  context.Sprite = class {
    scale = { set() {} }; pivot = { set() {} }; position = { set() {} };
    rotation = 0; alpha = 1; filters: unknown[] = []; destroy() {}
    constructor(_texture: unknown) {}
  };
  const renderer = create();
  const picture = { id: 'p', dimension: { width: 10, height: 10 } };
  const entity = { target: { sceneId: 's' }, stamps: [{ picture, x: 0, y: 0, regX: 0, regY: 0,
    scaleX: 1, scaleY: 1, rotation: 0, alpha: 1, brightness: 35, hue: 60, hsv: 0 }] };
  const view = { root: {}, stamps: [], brush: null, paint: null };
  const layer = { children: [], getChildIndex: () => -1, addChildAt() {} };
  renderer.views.set(entity, view); renderer.sceneLayers.set('s', layer);
  renderer.textures.set('p', { width: 10, height: 10 });
  renderer.stamp(entity);
  const stamp = view.stamps[0] as any;
  assert.equal(stamp.filters.length, 1);
  assert.ok(stamp.__stampFilter.matrix.some((v: number, i: number) => v !== (i % 6 === 0 ? 1 : 0)));
  renderer.eraseAll(entity);
  assert.equal(destroyed, true);
  assert.equal(view.stamps.length, 0);
});

test('text boxes share their style and keep the previous color on invalid input', () => {
  const { create, context } = setup();
  context.TextStyle = class { constructor(options?: object) { Object.assign(this, options); } };
  context.Color = class {
    alpha = 1;
    private readonly value: string;
    constructor(value: string) {
      if (value === 'invalid') throw new Error('Invalid color');
      this.value = value;
    }
    toNumber() { return this.value === 'red' ? 0xff0000 : 0x0000ff; }
  };
  const renderer = create();
  renderer.textResolution = () => 1;
  const entity = { text: 'Sample', colour: 'red', fontFamily: 'sans-serif', fontSize: 16, width: 100, height: 30, lineBreak: true };
  const view = () => ({
    text: { style: null as any, anchor: { set() {} }, position: { set() {} } },
    background: { clear() {} }, decoration: { clear() {} }, colour: null,
  });
  const first = view(), second = view();
  renderer.syncTextBox(entity, first);
  renderer.syncTextBox(entity, second);
  assert.equal(first.text.style, second.text.style);
  renderer.syncTextBox({ ...entity, colour: 'invalid', width: 70 }, second);
  assert.notEqual(first.text.style, second.text.style);
  assert.equal(first.text.style.wordWrapWidth, 100);
  assert.equal(second.text.style.wordWrapWidth, 70);
  assert.equal(second.text.style.fill.color, 0xff0000);
  renderer.syncTextBox({ ...entity, colour: 'blue' }, second);
  assert.equal(second.text.style.fill.color, 0x0000ff);
  assert.equal(first.text.style.fill.color, 0xff0000);
});

test('text baselines follow the two Entry render modes and keep the wrap threshold', () => {
  const { create, context } = setup();
  context.TextStyle = class { constructor(options: object) { Object.assign(this, options); } };
  const renderer = create();
  renderer.textResolution = () => 1;
  const entity = { text: 'A\nB', colour: '#000000', fontFamily: 'sans-serif', fontSize: 20, width: 100, height: 60, lineBreak: false };
  let top = 0;
  const view = {
    text: { text: '', anchor: { set() {} }, position: { set(_x: number, y: number) { top = y; } } },
    background: { clear() {} }, decoration: { clear() {} }, colour: null,
  };
  const draw = () => renderer.syncTextBox(entity, view);
  draw();
  assert.equal(top, -24);
  renderer.options.boost = false;
  draw();
  assert.equal(top, -13);
  entity.lineBreak = true;
  draw();
  assert.equal(top, -26);
  entity.height = 64;
  draw();
  assert.equal(top, -26);
  entity.height = 84;
  draw();
  assert.equal(top, -38);
  renderer.options.boost = true;
  draw();
  assert.ok(Math.abs(top - (-39.9)) < 0.001);
  entity.height = 35;
  draw();
  assert.equal(view.text.text, 'A');
  renderer.options.boost = false;
  draw();
  assert.equal(view.text.text, 'A\nB');
});

test('multiline text decoration follows each aligned line', () => {
  const { create, context } = setup();
  context.TextStyle = class { constructor(options: object) { Object.assign(this, options); } };
  context.CanvasTextMetrics.measureText = () => ({ lines: ['abcd', 'a'], lineWidths: [40, 10], maxLineWidth: 40 });
  const renderer = create(); renderer.textResolution = () => 1;
  const rects: number[][] = [];
  const decoration = { clear() {}, rect(...args: number[]) { rects.push(args); return this; }, fill() { return this; } };
  const text = { text: '', x: 0, anchor: { x: 0, set(x: number) { this.x = x; } },
    position: { set(x: number) { text.x = x; } } };
  renderer.syncTextBox({ text: 'abcd\na', colour: '#000000', fontFamily: 'sans-serif', fontSize: 20,
    width: 100, height: 60, lineBreak: false, textAlign: 2, underLine: true, strike: true },
    { text, background: { clear() {} }, decoration, colour: null });
  assert.equal(rects.length, 4);
  assert.equal(rects[0]![2], 40);
  assert.equal(rects[2]![2], 10);
  assert.equal(rects[2]![0] - rects[0]![0], 30);
  assert.equal(rects[2]![1] - rects[0]![1], 22);
  rects.length = 0;
  renderer.options.boost = false;
  renderer.syncTextBox({ text: 'abcd\na', colour: '#000000', fontFamily: 'sans-serif', fontSize: 20,
    width: 100, height: 60, lineBreak: false, textAlign: 2, underLine: true, strike: true },
    { text, background: { clear() {} }, decoration, colour: null });
  assert.equal(rects.length, 0);
});

test('text hit testing reads glyph alpha and reuses the mask for identical text', () => {
  const { create, context } = setup();
  const renderer = create();
  let readbacks = 0;
  context.CanvasTextGenerator = {
    getCanvasAndContext() {
      return { canvasAndContext: { context: { getImageData() {
        readbacks++;
        return { data: [0, 0, 0, 0, 0, 0, 0, 255] };
      } } } };
    },
    returnCanvasAndContext() {},
  };
  const actor = { dirty: false };
  const clone = { dirty: false };
  const style = { styleKey: 'normal' };
  const view = () => ({ colour: { alpha: 1 }, text: {
    text: 'A', style, x: 0, y: 0,
    bounds: { minX: -1, maxX: 1, minY: 0, maxY: 1 },
  } });
  renderer.views.set(actor, view());
  renderer.views.set(clone, view());
  assert.equal(renderer.textHitAt(actor, -0.5, 0.5), false);
  assert.equal(renderer.textHitAt(actor, 0.5, 0.5), true);
  assert.equal(renderer.textHitAt(clone, 0.5, 0.5), true);
  assert.equal(renderer.textHitAt(clone, 1, 0.5), false);
  assert.equal(readbacks, 1);
});

test('preload warms each texture source once and keeps later costumes within the upload budget', async () => {
  const { create, picture } = setup();
  const renderer = create();
  const shared = { pixelWidth: 4000, pixelHeight: 4000 };
  const sources = new Map([['a', shared], ['copy', shared], ['b', { ...shared }], ['c', { ...shared }]]);
  const uploads: object[] = [];
  renderer.app.renderer.texture = { initSource(source: object) { uploads.push(source); } };
  renderer.setSvgBudget = () => {};
  renderer.loadPicture = async (item: { id: string }) => {
    renderer.textures.set(item.id, { source: sources.get(item.id) });
  };
  const targets = [{ pictures: ['a', 'copy', 'b', 'c'].map(id => picture(id)) }];
  await renderer.preload(targets);
  assert.deepEqual(uploads, []);
  await renderer.preload(targets, undefined, undefined, false, true);
  assert.deepEqual(uploads, [shared, sources.get('b')]);
  await renderer.preload(targets, undefined, undefined, false, true);
  assert.equal(uploads.length, 2);
});

test('inspection reuses unchanged bounds and redraws movement, scene changes and removals', () => {
  const { create, context } = setup();
  let now = 1000;
  context.performance = { now: () => now };
  context.entityBounds = (entity: any, out: any) => Object.assign(out, entity.rect);
  const renderer = create();
  const drawn: number[][] = [];
  let clears = 0, strokes = 0;
  const bounds = { clear() { clears++; drawn.length = 0; }, rect(...args: number[]) { drawn.push(args); }, stroke() { strokes++; } };
  const clones = { clear() {}, rect() {}, stroke() {} };
  const rotated = { clear() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {} };
  const highlight = { clear() {}, rect() {}, fill() {}, stroke() {} };
  renderer.inspection = { entity: null, bounds, clones, rotated, highlight, all: true, at: -Infinity, rectangles: new Float64Array(0), count: 0 };
  renderer.sceneLayers.set('scene', { visible: true });
  const entity = { target: { sceneId: 'scene' }, removed: false, rect: { x: 10, y: 20, width: 30, height: 40 } };
  renderer.views.set(entity, {});
  const tick = () => { renderer.inspection.at = -Infinity; renderer.drawInspection(); };
  tick(); assert.equal(clears, 1); assert.deepEqual(drawn, [[10, 20, 30, 40]]);
  tick(); assert.equal(clears, 1); assert.equal(strokes, 1);
  entity.rect.x = 11; now += 20; renderer.drawInspection(); assert.equal(clears, 1);
  now += 15; renderer.drawInspection(); assert.equal(clears, 2); assert.deepEqual(drawn, [[11, 20, 30, 40]]);
  entity.rect.x = 50; tick(); assert.equal(clears, 3); assert.deepEqual(drawn, [[50, 20, 30, 40]]);
  renderer.sceneLayers.get('scene').visible = false; tick(); assert.equal(clears, 4); assert.deepEqual(drawn, []);
  renderer.sceneLayers.get('scene').visible = true; tick(); assert.equal(clears, 5);
  entity.removed = true; tick(); assert.equal(clears, 6); assert.deepEqual(drawn, []);
  const first = { target: entity.target, removed: false, rect: { x: 1, y: 2, width: 3, height: 4 } };
  const second = { target: entity.target, removed: false, rect: { x: 5, y: 6, width: 7, height: 8 } };
  renderer.views.set(first, {}); renderer.views.set(second, {});
  tick(); assert.deepEqual(drawn, [[1, 2, 3, 4], [5, 6, 7, 8]]);
  second.rect.x = 9; tick(); assert.deepEqual(drawn, [[1, 2, 3, 4], [9, 6, 7, 8]]);
  first.removed = true; tick(); assert.deepEqual(drawn, [[9, 6, 7, 8]]);
  renderer.inspection.all = false; tick(); assert.deepEqual(drawn, []);
  renderer.inspection.all = true; tick(); assert.deepEqual(drawn, [[9, 6, 7, 8]]);
});

test('inspection follows rotated object corners even when the enclosing bounds stay unchanged', () => {
  const { create, context } = setup();
  context.performance = { now: () => 1000 };
  context.entityBounds = (entity: any, out: any) => Object.assign(out, entity.rect);
  const renderer = create();
  const paths: number[][] = [];
  const selected: number[][] = [];
  let clears = 0;
  const bounds = { clear() {}, rect() {}, stroke() {} };
  const clones = { clear() {}, rect() {}, stroke() {} };
  const rotated = {
    clear() { clears++; paths.length = 0; },
    moveTo(x: number, y: number) { paths.push([x, y]); },
    lineTo(x: number, y: number) { paths[paths.length - 1]!.push(x, y); },
    closePath() {}, stroke() {},
  };
  const highlight = {
    clear() { selected.length = 0; },
    moveTo(x: number, y: number) { selected.push([x, y]); return this; },
    lineTo(x: number, y: number) { selected.at(-1)!.push(x, y); return this; },
    closePath() {}, stroke() {},
  };
  renderer.inspection = { entity: null, bounds, clones, rotated, highlight, all: true, at: -Infinity, rectangles: new Float64Array(0), count: 0 };
  renderer.sceneLayers.set('scene', { visible: true });
  let matrix = [1, 1, -1, 1, 50, 20];
  const entity = { target: { sceneId: 'scene' }, removed: false, rotation: 45, type: 'sprite', width: 10, height: 20,
    lineBreak: false, textAlign: 1, rect: { x: 30, y: 20, width: 30, height: 30 },
    worldMatrix(out: Float64Array) { out.set(matrix); return out; } };
  renderer.views.set(entity, {});
  const tick = () => { renderer.inspection.at = -Infinity; renderer.drawInspection(); };
  tick(); assert.deepEqual(paths, [[50, 20, 60, 30, 40, 50, 30, 40]]);
  tick(); assert.equal(clears, 1);
  matrix = [1, -1, 1, 1, 30, 30]; entity.rotation = -45;
  tick(); assert.deepEqual(paths, [[30, 30, 40, 20, 60, 40, 50, 50]]);
  entity.type = 'textBox';
  tick(); assert.deepEqual(paths, [[20, 20, 30, 10, 50, 30, 40, 40]]);
  entity.rotation = 90; tick(); assert.deepEqual(paths, []);
  tick(); assert.equal(clears, 4);
  Object.assign(entity, { x: 4, y: 7, rotation: -45 });
  renderer.inspection.all = false;
  renderer.inspection.entity = entity;
  tick();
  assert.deepEqual(selected, [[20, 20, 30, 10, 50, 30, 40, 40], [321, 173, 327, 173], [324, 170, 324, 176]]);
  renderer.setScene('other');
  renderer.drawInspection();
  assert.deepEqual(selected, []);
});

test('inspection separates original and clone bounds and updates their cached styles', () => {
  const { create, context } = setup();
  context.performance = { now: () => 1000 };
  context.entityBounds = (entity: any, out: any) => Object.assign(out, entity.rect);
  const renderer = create();
  const originalRects: number[][] = [], cloneRects: number[][] = [];
  const colors: number[] = [];
  let clears = 0;
  const bounds = { clear() { clears++; originalRects.length = 0; }, rect(...args: number[]) { originalRects.push(args); }, stroke(style: any) { colors.push(style.color); } };
  const clones = { clear() { cloneRects.length = 0; }, rect(...args: number[]) { cloneRects.push(args); }, stroke(style: any) { colors.push(style.color); } };
  const rotated = { clear() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {} };
  const highlight = { clear() {}, rect() {}, fill() {}, stroke() {} };
  renderer.inspection = { entity: null, bounds, clones, rotated, highlight, all: true, at: -Infinity, rectangles: new Float64Array(0), count: 0 };
  renderer.sceneLayers.set('scene', { visible: true });
  const first = { target: { sceneId: 'scene' }, isClone: false, rect: { x: 1, y: 2, width: 3, height: 4 } };
  const second = { target: first.target, isClone: true, rect: { x: 5, y: 6, width: 7, height: 8 } };
  renderer.views.set(first, {}); renderer.views.set(second, {});
  const tick = () => { renderer.inspection.at = -Infinity; renderer.drawInspection(); };
  tick();
  assert.deepEqual(originalRects, [[1, 2, 3, 4]]);
  assert.deepEqual(cloneRects, [[5, 6, 7, 8]]);
  assert.deepEqual(colors, [0x3488cf, 0x45b96b]);
  tick(); assert.equal(clears, 1);
  second.isClone = false; tick();
  assert.deepEqual(originalRects, [[1, 2, 3, 4], [5, 6, 7, 8]]);
  assert.deepEqual(cloneRects, []);
  second.isClone = true; first.isClone = true; tick();
  assert.deepEqual(originalRects, []);
  assert.deepEqual(cloneRects, [[1, 2, 3, 4], [5, 6, 7, 8]]);
  renderer.views.delete(first); renderer.views.delete(second); tick();
  assert.deepEqual(cloneRects, []);
});

test('raster textures survive other runners and leave the shared cache when the last runner closes', async () => {
  const { create, picture, cache, aliases, unloads, settle } = setup();
  for (let i = 0; i < 40; i++) {
    const first = create(), second = create();
    await Promise.all([first.loadPicture(picture()), second.loadPicture(picture('other', 'https://example.test/picture.png'))]);
    assert.equal(cache.size, 1);
    const texture = cache.values().next().value;
    first.destroy(); await settle(); assert.equal(texture.destroyed, false);
    second.destroy(); await settle(); assert.equal(texture.destroyed, true);
    assert.equal(cache.size, 0); assert.equal(aliases.size, 0);
  }
  assert.equal(unloads.length, 40);
});

test('project edits keep unchanged textures and release only replaced or removed costumes', async () => {
  const { create, picture, cache, unloads, settle } = setup();
  const renderer = create();
  renderer.setSvgBudget = () => {};
  const first = picture('first', '/first.png'), second = picture('second', '/second.png');
  await renderer.preload([{ pictures: [first, second] }]);
  const kept = renderer.textures.get('first'), replaced = renderer.textures.get('second');
  await renderer.preload([{ pictures: [first, { ...second, fileurl: '/new.png' }] }]);
  await settle();
  assert.equal(renderer.textures.get('first'), kept);
  assert.notEqual(renderer.textures.get('second'), replaced);
  assert.equal(replaced.destroyed, true);
  assert.deepEqual(unloads, ['https://example.test/second.png']);
  await renderer.preload([{ pictures: [first] }]); await settle();
  assert.equal(renderer.textures.size, 1);
  assert.equal(renderer.images.size, 1);
  assert.equal(renderer.pictures.size, 1);
  assert.equal(cache.size, 1);
  renderer.destroy(); await settle(); assert.equal(cache.size, 0);
});

test('entering an unloaded scene refreshes static costumes and never stretches a stale costume while loading', async () => {
  const s = setup(), renderer = s.create();
  renderer.options.lazyAssets = true;
  renderer.app.renderer.render = () => {};
  renderer.applyEffects = () => {};
  const first = s.picture('first'), second = s.picture('second', '/second.png');
  const entity = { target: { sceneId: 'second' }, picture: first, visible: true, dirty: true,
    x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, effect: { alpha: 1 }, width: 10, height: 10, regX: 0, regY: 0 };
  const sprite: any = { texture: {}, visible: true };
  const view = { root: { position: { set() {} }, scale: { set() {} }, pivot: { set() {} }, destroy() {} }, sprite, stamps: [] };
  renderer.views.set(entity, view);
  renderer.sceneLayers.set('first', { visible: true, destroy() {} });
  renderer.sceneLayers.set('second', { visible: false, destroy() {} });
  renderer.flush(); assert.equal(entity.dirty, false); assert.equal(renderer.textures.size, 0);
  renderer.setScene('second'); assert.equal(entity.dirty, true);
  renderer.flush(); await s.settle(); renderer.flush();
  const kept = sprite.texture;
  assert.equal(kept, renderer.textures.get('first')); assert.equal(sprite.visible, true);
  s.hold(); entity.picture = second; entity.width = 300; entity.dirty = true;
  renderer.flush(); await s.settle(); assert.equal(sprite.visible, false);
  entity.picture = first; entity.width = 10; entity.dirty = true;
  renderer.flush(); assert.equal(sprite.visible, true); assert.equal(sprite.texture, kept);
  s.pending[0]!(); await s.settle();
  entity.picture = second; entity.width = 300; entity.dirty = true; renderer.flush();
  assert.equal(sprite.visible, true); assert.equal(sprite.texture, renderer.textures.get('second'));
  assert.equal(sprite.width, 300, 'the requested width is applied to the loaded costume');
  renderer.destroy(); await s.settle();
});

test('a late costume load cannot repopulate a destroyed renderer or retain its global texture', async () => {
  const { create, picture, cache, aliases, pending, hold, settle } = setup();
  hold(); const renderer = create(); const job = renderer.loadPicture(picture());
  await settle(); assert.equal(pending.length, 1); renderer.destroy(); pending[0]!(); await job; await settle();
  assert.equal(renderer.textures.size, 0); assert.equal(renderer.images.size, 0);
  assert.equal(cache.size, 0); assert.equal(aliases.size, 0);
});

test('a new runner waits for old unloads of the same URL before acquiring a replacement texture', async () => {
  const { create, picture, cache, unloadsPending, holdUnload, settle } = setup();
  const first = create(); await first.loadPicture(picture());
  const old = cache.values().next().value;
  holdUnload(); first.destroy(); await settle();
  const second = create(); const job = second.loadPicture(picture()); await settle();
  assert.equal(second.textures.size, 0);
  unloadsPending[0]!(); await job;
  assert.notEqual(cache.values().next().value, old);
  assert.equal(second.textures.get('p').destroyed, false);
  second.destroy(); await settle(); unloadsPending[1]!(); await settle(); assert.equal(cache.size, 0);
});

test('dynamic pen colors have a bounded cache and reset drops queued entity references', () => {
  const { context, create } = setup();
  for (let i = 0; i < 10000; i++) context.color(String(i));
  assert.equal(context.colors.size, 1024);
  const renderer = create(); renderer.penDirty.add({}); renderer.reset();
  assert.equal(renderer.penDirty.size, 0); renderer.destroy();
});

test('reset releases owned Graphics contexts along with their containing entity tree', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(new URL('../packages/vm/package.json', import.meta.url));
  const { Container, Graphics } = await import(require.resolve('pixi.js'));
  const { PixiRenderer } = await import('../packages/vm/src/render/renderer.ts');
  const renderer = new PixiRenderer();
  const root = new Container(), graphic = new Graphics();
  const context = graphic.context;
  root.addChild(graphic);
  (renderer as any).views.set({}, { root, stamps: [] });
  renderer.reset();
  assert.equal(graphic.destroyed, true); assert.equal(context.destroyed, true);
});

test('the renderer counts completed draws rather than idle or failed flushes', async () => {
  const { PixiRenderer } = await import('../packages/vm/src/render/renderer.ts');
  const renderer = new PixiRenderer();
  renderer.flush();
  assert.equal(renderer.renderCount, 0);
  (renderer as any).ready = true;
  (renderer.app as any).renderer = { render() {} };
  renderer.flush(); renderer.flush();
  assert.equal(renderer.renderCount, 2);
  (renderer.app as any).renderer.render = () => { throw new Error('draw failed'); };
  assert.throws(() => renderer.flush(), /draw failed/);
  assert.equal(renderer.renderCount, 2);
});

test('reloading a replaced costume cannot wait for or publish its older pending download', async () => {
  const s = setup(), renderer = s.create(); renderer.setSvgBudget = () => {};
  s.hold(); const old = renderer.loadPicture(s.picture('p', '/old.png'));
  await s.settle(); assert.equal(s.pending.length, 1);
  s.resume();
  const replacementLoad = renderer.preload([{ pictures: [s.picture('p', '/new.png')] }]);
  await s.settle();
  assert.ok(renderer.textures.has('p'), 'the replacement must load before the older request finishes');
  await replacementLoad;
  const texture = renderer.textures.get('p');
  assert.equal(texture, s.cache.get('https://example.test/new.png'));
  s.pending[0]!(); await old; await s.settle();
  assert.equal(renderer.textures.get('p'), texture);
  assert.equal(s.cache.has('https://example.test/old.png'), false);
  renderer.destroy(); await s.settle(); assert.equal(s.cache.size, 0);
});

test('removing a costume while it loads does not resurrect its texture or collision image', async () => {
  const s = setup(), renderer = s.create(); renderer.setSvgBudget = () => {};
  s.hold(); const old = renderer.loadPicture(s.picture()); await s.settle();
  await renderer.preload([]);
  s.pending[0]!(); await old; await s.settle();
  assert.equal(renderer.textures.size, 0); assert.equal(renderer.images.size, 0);
  assert.equal(s.cache.size, 0); renderer.destroy();
});

test('a superseded preload does not continue downloading removed costumes or report old progress', async () => {
  const s = setup(), renderer = s.create(); renderer.setSvgBudget = () => {};
  s.hold(); let reports = 0;
  const old = renderer.preload([{ pictures: Array.from({ length: 30 }, (_, i) => s.picture(String(i), `/${i}.png`)) }], undefined, () => reports++);
  await s.settle(); assert.equal(s.pending.length, 12);
  await renderer.preload([]); s.resume();
  for (const resolve of s.pending) resolve();
  await old; await s.settle();
  assert.equal(reports, 0); assert.equal(renderer.textures.size, 0); assert.equal(s.cache.size, 0);
  renderer.destroy();
});

test('failed costumes retry on project reload without retrying every frame', async () => {
  const s = setup(), renderer = s.create(); renderer.setSvgBudget = () => {};
  s.failures.add('https://example.test/picture.png');
  await renderer.preload([{ pictures: [s.picture()] }]);
  assert.equal(renderer.textures.get('p'), s.context.Texture.EMPTY);
  s.failures.clear();
  await renderer.loadPicture(s.picture());
  assert.equal(renderer.textures.get('p'), s.context.Texture.EMPTY, 'one failed load stays cached for the current run');
  await renderer.preload([{ pictures: [s.picture()] }]);
  assert.notEqual(renderer.textures.get('p'), s.context.Texture.EMPTY);
  renderer.destroy(); await s.settle(); assert.equal(s.cache.size, 0);
});

test('an old SVG rebake cannot replace a reloaded costume or leak its new rasterization', async () => {
  const s = setup(), renderer = s.create(); renderer.setSvgBudget = () => {};
  renderer.loadVector = async (_picture: unknown, url: string, resolution: number) => {
    const src = url + '?scale=' + resolution;
    return { texture: await renderer.loadTexture(src, {}), src };
  };
  const picture = { ...s.picture('p', '/old.svg'), imageType: 'svg' };
  renderer.pictures.set('p', picture);
  const texture = await renderer.loadTexture('/old.svg?scale=1', {});
  renderer.svgBaked.set('p', { url: '/old.svg', src: '/old.svg?scale=1', resolution: 1 });
  renderer.textures.set('p', texture);
  s.hold(); const bake = renderer.bakeVector('p', '/old.svg', 2); await s.settle();
  s.resume();
  const replacementLoad = renderer.preload([{ pictures: [s.picture('p', '/new.png')] }]);
  await s.settle();
  assert.ok(renderer.textures.has('p'), 'the replacement must load before the older request finishes');
  await replacementLoad;
  const replacement = renderer.textures.get('p');
  s.pending[0]!(); await bake; await s.settle();
  assert.equal(renderer.textures.get('p'), replacement); assert.equal(renderer.svgBaked.size, 0);
  assert.equal(s.cache.size, 1);
  renderer.destroy(); await s.settle(); assert.equal(s.cache.size, 0);
});

test('finishing an obsolete load cannot remove a newer pending request for the same costume', async () => {
  const s = setup(), renderer = s.create(); renderer.setSvgBudget = () => {};
  s.hold(); const old = renderer.loadPicture(s.picture('p', '/old.png')); await s.settle();
  const next = s.picture('p', '/new.png');
  const loading = renderer.preload([{ pictures: [next] }]); await s.settle();
  assert.equal(s.pending.length, 2);
  const current = renderer.loading.get('p');
  s.pending[0]!(); await old; await s.settle();
  assert.equal(renderer.loading.get('p'), current);
  const repeated = renderer.loadPicture(next); await s.settle(); assert.equal(s.pending.length, 2);
  s.pending[1]!(); await Promise.all([loading, repeated]);
  assert.equal(renderer.textures.get('p'), s.cache.get('https://example.test/new.png'));
  renderer.destroy(); await s.settle(); assert.equal(s.cache.size, 0);
});

test('unchanged costumes share a pending load across project reloads', async () => {
  const s = setup(), renderer = s.create(); renderer.setSvgBudget = () => {};
  s.hold(); const old = renderer.loadPicture(s.picture()); await s.settle();
  const loading = renderer.preload([{ pictures: [s.picture()] }]); await s.settle();
  assert.equal(s.pending.length, 1);
  s.pending[0]!(); await Promise.all([old, loading]);
  assert.equal(renderer.textures.get('p'), s.cache.get('https://example.test/picture.png'));
  renderer.destroy(); await s.settle(); assert.equal(s.cache.size, 0);
});
