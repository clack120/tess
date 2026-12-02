import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

test('sound duration evaluates a child dropdown block without using its result as an ID', () => {
  const original = compileProject(`var result = 0
object "actor":
  sound ping "ping.mp3" for 42
  when start do
    result = sound_duration("ping")
  end
end`);
  assert.deepEqual(original.errors, []);
  const project = original.project!;
  const sound = project.objects[0]!.sprite.sounds[0]!;
  const script = JSON.parse(project.objects[0]!.script);
  script[0][1].params[1].params[1] = { id: 'nested-sound', type: 'text', params: [sound.id] };
  project.objects[0]!.script = JSON.stringify(script);
  const decompiled = decompileProject(project as never, [], { inline: true });
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, [], decompiled.source);
  for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never); vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.variables.find(variable => variable.name === 'result')!.value, undefined);
  }
});

test('a sound duration field child executes even when its result is ignored', () => {
  const original = compileProject('var result = 0\nobject "actor":\n when start do\n result = sound_duration("missing")\n end\nend');
  const project = original.project!;
  const script = JSON.parse(project.objects[0]!.script);
  script[0][1].params[1].params[1] = { id: 'random-sound', type: 'calc_rand', params: [null, 1, null, 3] };
  project.objects[0]!.script = JSON.stringify(script);
  const rebuilt = compileProject(decompileProject(project as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const candidate of [project, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never);
    let calls = 0;
    vm.ops.random = () => { calls++; return 1; };
    vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(calls, 1);
    assert.equal(vm.variables.find(variable => variable.name === 'result')!.value, undefined);
  }
});

test('sound volume and speed retain their state without an audio output', () => {
  const original = compileProject(`var volume = 0
var speed = 0
object "actor":
  when start do
    sound_volume = 25.5
    sound_volume += 10
    sound_speed = 1.2
    sound_speed += 0.3
    volume = sound_volume
    speed = sound_speed
  end
end`);
  assert.deepEqual(original.errors, []);
  const rebuilt = compileProject(decompileProject(original.project as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const candidate of [original.project!, rebuilt.project!]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never); vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.variables.find(variable => variable.name === 'volume')!.value, 35.5);
    assert.equal(vm.variables.find(variable => variable.name === 'speed')!.value, 1.5);
    vm.stop(); vm.start();
    assert.equal(vm.ops.volume(), 100);
    assert.equal(vm.ops.speed(), 1);
  }
});
