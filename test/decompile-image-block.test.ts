import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

test('image input and continuous capture blocks survive source round trip', () => {
  const original = compileProject('object "cat":\n  when start:\n    ai_image_input()\n    ai_image_camera("start")\n    ai_image_camera("stop")\n  end\nend\n');
  assert.deepEqual(original.errors, []);
  const source = decompileProject(original.project as never, [], { inline: true });
  assert.ok(!source.diagnostics.some(d => d.code === 'D1002'));
  const rebuilt = compileProject(source.source);
  assert.deepEqual(rebuilt.errors, []);
  const script = JSON.parse(rebuilt.project!.objects[0]!.script as string);
  assert.deepEqual(script[0].slice(1).map((block: { type: string; params: unknown[] }) => [block.type, block.params[0]]), [
    ['insert_data_for_test', null], ['video_capture_for_image_test', 'start'], ['video_capture_for_image_test', 'stop'],
  ]);
});

test('camera display, flip and opacity blocks survive source round trip', () => {
  const original = compileProject('object "cat":\n  when start:\n    camera_screen("on")\n    camera_flip("hflip")\n    camera_flip("vflip")\n    camera_opacity(42)\n    camera_screen("off")\n  end\nend\n');
  assert.deepEqual(original.errors, []);
  const source = decompileProject(original.project as never, [], { inline: true });
  assert.ok(!source.diagnostics.some(d => d.code === 'D1002'));
  const rebuilt = compileProject(source.source);
  assert.deepEqual(rebuilt.errors, []);
  const script = JSON.parse(rebuilt.project!.objects[0]!.script as string);
  assert.deepEqual(script[0].slice(1).map((block: { type: string }) => block.type), [
    'media_pipe_video_screen', 'media_pipe_flip_camera', 'media_pipe_flip_camera', 'media_pipe_set_opacity_camera', 'media_pipe_video_screen',
  ]);
});
