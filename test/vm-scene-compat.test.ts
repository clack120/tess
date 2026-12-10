import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

const project = () => {
  const result = compileProject(`scene "A":
 object "a":
  when start do
   x = 123
  end
 end
end
scene "B":
 object "b":
  when start do
   x = 321
  end
 end
end`);
  assert.deepEqual(result.errors, []);
  return result.project!;
};

test('selecting scenes while stopped or paused preserves current object state as Entry does', () => {
  for (const pause of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(project() as never);
    if (pause) { vm.start(); vm.tick(); vm.pause(); }
    const object = vm.targets[0]!.entity;
    object.x = 41;
    vm.selectScene(vm.scenes[1]!.id);
    assert.equal(object.x, 41, `pause=${pause} after leaving`);
    vm.selectScene(vm.scenes[0]!.id);
    vm.selectScene(vm.scenes[0]!.id);
    assert.equal(object.x, 41, `pause=${pause} after returning`);
  }
});

test('scene transition resets the old object, stops its other threads, and fires the new scene event', async () => {
  const { decompileProject } = await import('@entropy/decompiler');
  const compiled = compileProject(`var result = 0
scene "A":
 object "a":
  when start do
   clone
   x = 123
   jump "B"
  end
  when start do
   wait 0.1
   result = 100
  end
 end
end
scene "B":
 object "b":
  when scene start do
   result = result + 1
  end
 end
end`);
  assert.deepEqual(compiled.errors, []);
  const decompiled = decompileProject(compiled.project! as never, [], { inline: true });
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, []);
  for (const work of [compiled.project!, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(structuredClone(work) as never);
    const object = vm.targets[0]!.entity;
    object.x = 41;
    vm.start();
    for (let i = 0; i < 20; i++) vm.tick();
    assert.equal(vm.currentSceneId, vm.scenes[1]!.id);
    assert.equal(object.x, 41);
    assert.equal(vm.targets[0]!.clones.length, 0);
    assert.equal(Number(vm.variables[0]!.value), 1);
    assert.deepEqual(vm.errors, []);
  }
});

test('scene jump at a boundary or to a deleted scene ends its calling script', () => {
  const initial = compileProject(`var result = 0
object "a":
 when start do
  result = 1
 end
end`);
  assert.deepEqual(initial.errors, []);
  for (const jump of [
    { type: 'start_neighbor_scene', params: ['prev', null] },
    { type: 'start_scene', params: ['deleted-scene', null] },
  ]) {
    const work = structuredClone(initial.project!);
    const script = JSON.parse(work.objects[0]!.script);
    script[0].splice(1, 0, { id: 'jump', ...jump, statements: [] });
    work.objects[0]!.script = JSON.stringify(script);
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(work as never); vm.start(); vm.tick();
    assert.equal(Number(vm.variables[0]!.value), 0);
    assert.deepEqual(vm.errors, []);
  }
});

test('decompiling a deleted-scene jump keeps its script-ending behavior', async () => {
  const { decompileProject } = await import('@entropy/decompiler');
  const compiled = compileProject(`var result = 0
object "a":
 when start do
  result = 1
 end
end`);
  const work = compiled.project!;
  const script = JSON.parse(work.objects[0]!.script);
  script[0].splice(1, 0, { id: 'jump', type: 'start_scene', params: ['deleted-scene', null], statements: [] });
  work.objects[0]!.script = JSON.stringify(script);
  const decompiled = decompileProject(work as never, [], { inline: true });
  // The jump to a scene that does not exist is kept as the stored block, pointing at the missing ID.
  assert.match(decompiled.source, /@entry\.start_scene\('=deleted-scene', @null\)/);
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, []);
  for (const item of [work, rebuilt.project!]) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(item as never); vm.start(); vm.tick();
    assert.equal(Number(vm.variables[0]!.value), 0);
    assert.deepEqual(vm.errors, []);
  }
});

test('a failed scene jump inside a function ends the function but lets its caller continue', async () => {
  const { decompileProject } = await import('@entropy/decompiler');
  const compiled = compileProject(`var result = 0
function move_scene():
 jump "B"
end
scene "A":
 object "a":
  when start do
   move_scene()
   result = 7
  end
 end
end
scene "B":
end`);
  assert.deepEqual(compiled.errors, []);
  for (const jump of [
    { type: 'start_scene', params: ['deleted-scene', null] },
    { type: 'start_neighbor_scene', params: ['prev', null] },
  ]) {
    const original = structuredClone(compiled.project!);
    const content = JSON.parse(original.functions[0]!.content as string);
    Object.assign(content[0][0].statements[0][0], jump);
    original.functions[0]!.content = JSON.stringify(content);
    const decompiled = decompileProject(original as never, [], { inline: true });
    const rebuilt = compileProject(decompiled.source);
    assert.deepEqual(rebuilt.errors, []);
    for (const work of [original, rebuilt.project!]) for (const kernel of [false, true]) {
      const vm = new Vm({ renderer: null, audio: null, kernel });
      vm.load(structuredClone(work) as never); vm.start();
      for (let i = 0; i < 10; i++) vm.tick();
      assert.equal(Number(vm.variables[0]!.value), 7, `${jump.type} kernel=${kernel}`);
      assert.deepEqual(vm.errors, []);
    }
  }
});

test('a successful scene jump in a function stops the caller and starts the destination', () => {
  const compiled = compileProject(`var result = 0
function move_scene():
 jump "B"
end
scene "A":
 object "a":
  when start do
   move_scene()
   result = 99
  end
 end
end
scene "B":
 object "b":
  when scene start do
   result = result + 1
  end
 end
end`);
  assert.deepEqual(compiled.errors, []);
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(compiled.project as never); vm.start();
  for (let i = 0; i < 10; i++) vm.tick();
  assert.equal(vm.currentSceneId, vm.scenes[1]!.id);
  assert.equal(Number(vm.variables[0]!.value), 1);
  assert.deepEqual(vm.errors, []);
});
