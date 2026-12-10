import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Vm } from '@entropy/vm';

const block = (id: string, type: string, params: unknown[]) => ({ id, type, params, statements: [] });
function projectWith(blocks: unknown[]) {
  const result = compileProject('object "actor":\n when start do\n end\nend');
  assert.deepEqual(result.errors, []);
  const project = result.project!;
  project.objects[0]!.script = JSON.stringify([[block('hat', 'when_run_button_click', []), ...blocks]]);
  project.aiUtilizeBlocks = ['audio', 'tts'];
  return project;
}
function roundtrip(project: ReturnType<typeof projectWith>) {
  const decompiled = decompileProject(project as never, [], { inline: true });
  assert.ok(!decompiled.diagnostics.some(d => d.code === 'D1001' || d.code === 'D1002'));
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, [], decompiled.source);
  return rebuilt.project!;
}

test('default speech monitor visibility and voice settings survive round trips', () => {
  const original = projectWith([block('hide', 'set_visible_speech_to_text', ['HIDE']),
    block('show', 'set_visible_speech_to_text', [null]), block('voice', 'set_tts_property', [null, null, null])]);
  for (const candidate of [original, roundtrip(original)]) for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load(candidate as never); vm.start(); vm.tick();
    assert.deepEqual(vm.errors, []);
    assert.equal(vm.sttVisible, true);
    assert.deepEqual(vm.targets[0]!.entity.voice, { speaker: 'kyuri', speed: 0, pitch: 0, volume: 1 });
  }
});

test('empty speech recognition language defaults survive source round trips', () => {
  const project = projectWith([block('one', 'speech_to_text_convert', [null]),
    block('two', 'timed_speech_to_text_convert', [5, null])]);
  const rebuilt = roundtrip(project);
  const script = JSON.parse(rebuilt.objects[0]!.script);
  // The empty slots come back as saved; the player reads an empty language as Korean.
  assert.equal(script[0][1].params[0], null);
  assert.equal(script[0][2].params[1], null);
});
