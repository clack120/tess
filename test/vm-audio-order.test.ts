import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

const block = (type: string, params: unknown[] = []) => ({ type, params });
const random = () => block('calc_rand', [null, '1', null, '9']);

function run(type: string, found: boolean) {
  const events: string[] = [];
  const audio = {
    play() { events.push('play'); return () => { events.push('stop'); }; },
    getSpeed() { return 1; }, setSpeed() {}, setVolume() {}, stopAll() {}, stopBgm() {}, resume() {}, pause() {},
  };
  const vm = new Vm({ renderer: null, audio: audio as never });
  const sounds = found ? [{ id: 'tone', name: 'tone', fileurl: '/tone.wav', duration: 1 }] : [];
  vm.load({ scenes: [{ id: 'scene', name: 'scene' }], variables: [], functions: [], messages: [],
    objects: [{ id: 'actor', name: 'actor', scene: 'scene', objectType: 'sprite', entity: {},
      sprite: { pictures: [], sounds }, script: JSON.stringify([[
        block('when_run_button_click'), block(type, ['tone', random(), random()]),
      ]]) }],
  } as never);
  vm.ops.random = () => { events.push('input'); return 1; };
  vm.start(); vm.tick();
  assert.deepEqual(vm.errors, []);
  return events;
}

test('sound ranges do not evaluate endpoints when their sound is missing', () => {
  for (const type of ['sound_from_to', 'sound_from_to_and_wait']) {
    assert.deepEqual(run(type, false), [], type);
    assert.deepEqual(run(type, true), ['input', 'input', 'play'], type);
  }
});

test('timed sound wait starts playback before evaluating its seconds and skips it when missing', () => {
  assert.deepEqual(run('sound_something_second_wait_with_block', false), []);
  assert.deepEqual(run('sound_something_second_wait_with_block', true), ['play', 'input']);
});

test('failed sound playback still waits for the declared duration, as Entry does', () => {
  const audio = { play() { return undefined; }, getSpeed: () => 1, setSpeed() {}, setVolume() {},
    stopAll() {}, stopBgm() {}, resume() {}, pause() {} };
  const vm = new Vm({ renderer: null, audio: audio as never });
  vm.load({ scenes: [{ id: 'scene', name: 'scene' }], variables: [{ id: 'v', name: 'v', value: 0 }], functions: [], messages: [],
    objects: [{ id: 'actor', name: 'actor', scene: 'scene', objectType: 'sprite', entity: {},
      sprite: { pictures: [], sounds: [{ id: 'tone', name: 'tone', fileurl: '/missing.wav', duration: 2 }] },
      script: JSON.stringify([[block('when_run_button_click'), block('sound_something_wait_with_block', ['tone']),
        block('set_variable', ['v', 1])]]) }],
  } as never);
  vm.start(); vm.tick(100); vm.tick(1999);
  assert.equal(vm.variables[0]!.value, 0);
  vm.tick(1); vm.tick(1);
  assert.equal(vm.variables[0]!.value, 1);
  assert.deepEqual(vm.errors, []);
});

test('playback starts before a yielding seconds expression completes', async () => {
  const { compileProject } = await import('@entropy/compiler');
  const result = compileProject(`var out = 0
function duration():
 wait 0
 return 1
end
object "actor":
 when start do
  out = duration()
 end
end`);
  assert.deepEqual(result.errors, []);
  const work = result.project!;
  const script = JSON.parse(work.objects[0]!.script);
  const seconds = script[0][1].params[1];
  script[0][1] = block('sound_something_second_wait_with_block', ['tone', seconds]);
  work.objects[0]!.script = JSON.stringify(script);
  work.objects[0]!.sprite.sounds = [{ id: 'tone', name: 'tone', fileurl: '/tone.wav', duration: 4 }] as never;
  const events: string[] = [];
  const audio = { play() { events.push('play'); return () => events.push('stop'); }, getSpeed: () => 1,
    setSpeed() {}, setVolume() {}, stopAll() {}, stopBgm() {}, resume() {}, pause() {} };
  const vm = new Vm({ renderer: null, audio: audio as never });
  vm.load(work as never); vm.start(); vm.tick(100);
  assert.deepEqual(events, ['play']);
  for (let i = 0; i < 30; i++) vm.tick(100);
  assert.deepEqual(events, ['play', 'stop']);
  assert.deepEqual(vm.errors, []);
});
