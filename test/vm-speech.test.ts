import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm, type SpeechInput, type SpeechLanguage } from '@entropy/vm';
import { encodeWav, resample } from '../packages/vm/src/web/speech-input.ts';

const block = (id: string, type: string, params: unknown[]) => ({ id, type, params, statements: [] });
const number = (value: number) => ({ type: 'number', params: [String(value)] });

class FakeInput implements SpeechInput {
  volume = 37;
  opened = 0;
  calls: Array<{ language: SpeechLanguage; limitMs: number; timed: boolean; signal: AbortSignal }> = [];
  pending: Array<(text: string) => void> = [];
  failOpen = false;
  open(): Promise<void> {
    this.opened += 1;
    return this.failOpen ? Promise.reject(new Error('denied')) : Promise.resolve();
  }
  hasInput(): Promise<boolean> {
    return this.failOpen ? Promise.reject(new Error('denied')) : Promise.resolve(true);
  }
  recognize(language: SpeechLanguage, limitMs: number, timed: boolean, signal: AbortSignal): Promise<string> {
    this.calls.push({ language, limitMs, timed, signal });
    return new Promise((resolve) => {
      this.pending.push(resolve);
      signal.addEventListener('abort', () => resolve(''));
    });
  }
}

function createVm(script: unknown[][], input: SpeechInput | null, aiUtilizeBlocks: string[] = ['audio']) {
  const vm = new Vm({ renderer: null, audio: null, speechInput: input });
  vm.load({
    scenes: [{ id: 's', name: 's' }],
    variables: [{ id: 'out', name: 'out', value: 0 }, { id: 'level', name: 'level', value: 0 }, { id: 'mic', name: 'mic', value: 0 }],
    objects: [{ id: 'o', name: 'o', scene: 's', script, entity: {} }],
    messages: [], functions: [], aiUtilizeBlocks,
  } as never);
  return vm;
}

async function settle(vm: Vm, ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    vm.tick();
  }
}

const value = (vm: Vm, id: string) => vm.variables.find((variable) => variable.id === id)!.value;

test('speech recognition waits for the text and fills the monitor like Entry', async () => {
  const input = new FakeInput();
  const vm = createVm([[
    block('start', 'when_run_button_click', []),
    block('stt', 'speech_to_text_convert', ['Eng', null]),
    block('set', 'set_variable', ['out', block('get', 'speech_to_text_get_value', [])]),
  ]], input);
  assert.deepEqual(vm.unknownBlocks, new Map());
  assert.equal(vm.sttVisible, true, "aiUtilizeBlocks 'audio' shows the monitor");
  vm.start();
  await settle(vm);
  assert.equal(input.calls.length, 1);
  assert.deepEqual({ ...input.calls[0], signal: undefined }, { language: 'Eng', limitMs: 60_000, timed: false, signal: undefined });
  assert.equal(vm.sttName, '음성 인식:영어');
  assert.equal(value(vm, 'out'), 0, 'the script waits for the result');
  input.pending[0]!('hello');
  await settle(vm);
  assert.equal(value(vm, 'out'), 'hello');
  assert.equal(vm.sttValue, 'hello');
  // A restart resets the monitor to Entry's snapshot.
  vm.stop();
  vm.start();
  assert.equal(vm.sttValue, '-');
  assert.equal(vm.sttName, '음성 인식');
});

test('an empty result shows "-" and stopping aborts the recording', async () => {
  const input = new FakeInput();
  const vm = createVm([[
    block('start', 'when_run_button_click', []),
    block('stt', 'timed_speech_to_text_convert', [number(90), 'Kor', null]),
  ]], input);
  vm.start();
  await settle(vm);
  assert.deepEqual({ ...input.calls[0], signal: undefined }, { language: 'Kor', limitMs: 60_000, timed: true, signal: undefined }, 'time is clamped to 1-60 s');
  input.pending[0]!('');
  await settle(vm);
  assert.equal(vm.sttValue, '-');
  vm.stop();
  vm.start();
  await settle(vm);
  vm.stop();
  assert.equal(input.calls[1]!.signal.aborted, true);
});

test('a second convert block returns at once while one recording runs', async () => {
  const input = new FakeInput();
  const vm = createVm([
    [block('a', 'when_run_button_click', []), block('stt1', 'speech_to_text_convert', ['Kor', null])],
    [block('b', 'when_run_button_click', []), block('wait', 'wait_second', [number(0)]),
      block('stt2', 'speech_to_text_convert', ['Jpn', null]), block('set', 'set_variable', ['out', 1])],
  ], input);
  vm.start();
  await settle(vm, 8);
  assert.equal(input.calls.length, 1);
  assert.equal(value(vm, 'out'), 1);
});

test('microphone blocks report the level, input and denied permission', async () => {
  const input = new FakeInput();
  const vm = createVm([[
    block('start', 'when_run_button_click', []),
    block('level', 'set_variable', ['level', block('vol', 'get_microphone_volume', [])]),
    block('mic', 'set_variable', ['mic', block('check', 'check_microphone', [])]),
    block('hide', 'set_visible_speech_to_text', ['HIDE', null]),
  ]], input);
  vm.start();
  await settle(vm, 6);
  assert.equal(value(vm, 'level'), 37);
  assert.equal(value(vm, 'mic'), true);
  assert.equal(vm.sttVisible, false);

  const denied = new FakeInput();
  denied.failOpen = true;
  const failing = createVm([[block('start', 'when_run_button_click', []), block('stt', 'speech_to_text_convert', ['Kor', null])]], denied);
  failing.start();
  await settle(failing);
  assert.equal(failing.errors[0]?.code, 'microphone');
  assert.equal(failing.errors[0]?.blockType, 'speech_to_text_convert');
});

test('without a microphone host recognition yields "-" and the monitor follows aiUtilizeBlocks', async () => {
  const vm = createVm([[
    block('start', 'when_run_button_click', []),
    block('stt', 'speech_to_text_convert', ['Kor', null]),
    block('set', 'set_variable', ['out', block('get', 'speech_to_text_get_value', [])]),
  ]], null, []);
  assert.equal(vm.sttVisible, false);
  vm.start();
  await settle(vm);
  assert.equal(value(vm, 'out'), '-');
});

test('WAV chunks match the header Entry sends', () => {
  const wav = encodeWav(new Float32Array([0, 1, -1]));
  // Captured from Entry: RIFF....WAVEfmt , PCM, mono, 16000 Hz, 32000 B/s, align 2, 16 bit.
  assert.equal(Buffer.from(wav.subarray(0, 44)).toString('hex'),
    '524946462a00000057415645666d74201000000001000100803e0000007d0000020010006461746106000000');
  assert.deepEqual([...new Int16Array(wav.buffer, 44)], [0, 32767, -32768]);
  assert.equal(resample(new Float32Array(480), 48_000).length, 160);
});
