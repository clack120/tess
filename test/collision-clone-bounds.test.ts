import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';
import { CollisionSystem } from '../packages/vm/src/collision/detect.ts';
import { MaskStore, solidMask } from '../packages/vm/src/collision/mask.ts';

function fixture() {
  const compiled = compileProject(`object "source":
 costume a "a.png" size 20 20
end
object "target":
 costume b "b.png" size 20 20
end`);
  assert.deepEqual(compiled.errors, []);
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(compiled.project as never);
  const [source, target] = vm.targets.map(item => item.entity);
  return { source: source!, target: target! };
}

test('clone queries agree with individual checks after positions and rotations change', () => {
  const { source, target } = fixture();
  const clones = Array.from({ length: 16 }, () => target.target.addClone(target));
  const actual = new CollisionSystem(new MaskStore(() => solidMask(20, 20)));
  const reference = new CollisionSystem(new MaskStore(() => solidMask(20, 20)));
  let seed = 937;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
  for (let iteration = 0; iteration < 100; iteration++) {
    actual.beginFrame(); reference.beginFrame();
    source.setX(random() * 100 - 50); source.setY(random() * 100 - 50);
    source.setRotation(random() * 360);
    target.setX(random() * 100 - 50); target.setY(random() * 100 - 50);
    target.setVisible(random() > 0.2);
    for (const clone of clones) {
      clone.setX(random() * 150 - 75); clone.setY(random() * 150 - 75);
      clone.setRotation(random() * 360); clone.setVisible(random() > 0.2);
    }
    const expected = [target, ...clones].some(candidate => candidate.visible && reference.touchingEntity(source, candidate, 0.2));
    assert.equal(actual.touchingTarget(source, target.target, 0.2), expected, `case ${iteration}`);
    source.setX(source.x + 80);
    const moved = [target, ...clones].some(candidate => candidate.visible && reference.touchingEntity(source, candidate, 0.2));
    assert.equal(actual.touchingTarget(source, target.target, 0.2), moved, `moved case ${iteration}`);
  }
});

test('clone bounds are refreshed after a mask loader mutates the source directly', () => {
  const { source, target } = fixture();
  const clone = target.target.addClone(target);
  clone.setX(100);
  let first = true;
  const collision = new CollisionSystem(new MaskStore(() => {
    if (first) { first = false; source.x = 100; return null; }
    return solidMask(20, 20);
  }));
  assert.equal(collision.touchingTarget(source, target.target, 0.2), true);
});
