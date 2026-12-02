import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';
import { maskFromPixels } from '../packages/vm/src/collision/mask.ts';

test('text collision includes self and a hidden target but excludes a hidden source', () => {
  const original = compileProject(`text "a":
 text_content = "hello"
end
text "b":
 text_content = "world"
end`);
  assert.deepEqual(original.errors, []);
  const rebuilt = compileProject(decompileProject(original.project! as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const work of [original.project!, rebuilt.project!]) {
    const vm = new Vm({ renderer: null, audio: null }); vm.load(work as never);
    const [a, b] = vm.targets.map(target => target.entity);
    assert.equal(vm.ops.touching(a!, a!.target.id), true);
    assert.equal(vm.ops.touching(a!, b!.target.id), true);
    b!.setVisible(false);
    assert.equal(vm.ops.touching(a!, b!.target.id), true);
    a!.setVisible(false);
    assert.equal(vm.ops.touching(a!, b!.target.id), false);
  }
});

test('text emptied at runtime does not touch another text in either direction', () => {
  const work = compileProject(`text "a":
 text_content = "hello"
end
text "b":
 text_content = "world"
end`);
  assert.deepEqual(work.errors, []);
  const renderer = { addEntity() {}, measureTextBox: (entity: { text: string; height: number }) => ({ width: entity.text.length * 10, height: entity.height }) };
  const vm = new Vm({ renderer: renderer as never, audio: null });
  vm.load(work.project as never);
  const [a, b] = vm.targets.map(target => target.entity);
  a!.setText('');
  assert.equal(a!.width, 0);
  assert.equal(vm.ops.touching(a!, b!.target.id), false);
  assert.equal(vm.ops.touching(b!, a!.target.id), false);
  a!.setText('hello');
  assert.equal(vm.ops.touching(a!, b!.target.id), true);
  assert.equal(vm.ops.touching(b!, a!.target.id), true);
  // A wrapping text can keep nonzero dimensions and a colored background after
  // its content is cleared; Entry still has no bounds for the empty text.
  a!.lineBreak = true;
  a!.width = 60;
  a!.bgColor = '#ff0000';
  a!.setText('');
  assert.equal(a!.width, 60);
  assert.equal(vm.ops.touching(a!, b!.target.id), false);
  assert.equal(vm.ops.touching(b!, a!.target.id), false);
  assert.equal(vm.ops.touching(a!, a!.target.id), false);
  assert.equal(vm.ops.touching(a!, 'mouse'), false);
  assert.equal(vm.ops.touching(a!, 'not-there'), false);
  a!.setX(240);
  assert.equal(vm.ops.touching(a!, 'wall_right'), false);
});

test('sprite collision includes self but excludes a hidden sprite target', () => {
  const result = compileProject(`object "a":
 costume a "a.png" size 20 20
end
object "b":
 costume b "b.png" size 20 20
end`, { path: 'test.etp' });
  assert.deepEqual(result.errors, []);
  const vm = new Vm({ renderer: null, audio: null }); vm.load(result.project as never);
  const pixels = new Uint8Array(20 * 20 * 4);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  const mask = maskFromPixels(pixels, 20, 20);
  for (const target of vm.targets) for (const picture of target.pictures) (vm as any).masks.put(picture.id, mask);
  const [a, b] = vm.targets.map(target => target.entity);
  assert.equal(vm.ops.touching(a!, a!.target.id), true);
  assert.equal(vm.ops.touching(a!, b!.target.id), true);
  b!.setVisible(false);
  assert.equal(vm.ops.touching(a!, b!.target.id), false);
  const clone = vm.targets[0]!.addClone(a!);
  a!.setVisible(false);
  assert.equal(vm.ops.touching(clone, clone.target.id), true, 'visible clone can touch itself');
});

test('device and touch detection follows Entry UA parser and legacy touch capability', async () => {
  const { entryDeviceEnvironment } = await import('../packages/vm/src/web/device.ts');
  const ipad = 'Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';
  const androidTablet = 'Mozilla/5.0 (Linux; Android 11; SM-T500) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';
  const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';
  for (const [ua, type] of [[ipad, 'tablet'], [androidTablet, 'tablet'], [iphone, 'mobile'], [desktop, 'desktop']] as const) {
    assert.equal(entryDeviceEnvironment(ua, {}, {}).deviceType, type);
  }
  assert.equal(entryDeviceEnvironment(desktop, {}, { msMaxTouchPoints: 1 }).touch, true);
  assert.equal(entryDeviceEnvironment(desktop, {}, { maxTouchPoints: 1 }).touch, true);
  assert.equal(entryDeviceEnvironment(desktop, { ontouchstart: null }, {}).touch, true);
  assert.equal(entryDeviceEnvironment(desktop, {}, {}).touch, false);
});
