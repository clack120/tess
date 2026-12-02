import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

test('speech recording and microphone reporters survive Entropy round-trip', () => {
  const source = 'var value = ""\nobject "cat":\n  when start:\n    voice_record("Kor")\n    voice_record("Eng", 7)\n    if microphone_available():\n      value = microphone_volume()\n    end\n    value = voice_text\n  end\nend\n';
  const original = compileProject(source);
  assert.deepEqual(original.errors, []);
  const decompiled = decompileProject(original.project as never, [], { inline: true });
  assert.ok(!decompiled.diagnostics.some(d => d.code === 'D1001' || d.code === 'D1002'));
  const rebuilt = compileProject(decompiled.source);
  assert.deepEqual(rebuilt.errors, []);
  const script = JSON.stringify(rebuilt.project!.objects[0]!.script);
  for (const type of ['speech_to_text_convert', 'timed_speech_to_text_convert', 'check_microphone', 'get_microphone_volume', 'speech_to_text_get_value']) assert.ok(script.includes(type), type);
  assert.ok(rebuilt.project!.aiUtilizeBlocks?.includes('audio'));
});
