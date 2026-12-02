import test from 'node:test';
import assert from 'node:assert/strict';
import { benchmarkCompleted, benchmarkFailures, benchmarkSceneConflict } from '../scripts/benchmark-result.ts';

const valid = () => ({ engine: 'tess', sceneKnown: true, sceneHashVersion: 2, sceneCheckedDuringSample: true, sceneChanged: false, elapsedMs: 1000, rafFrames: 30, medianFrameMs: 33, p95FrameMs: 50,
  state: { state: 'run', frames: 60, errorCount: 0, unknownCount: 0 } });

test('only running samples with measured frame intervals and VM ticks are complete', () => {
  const good = valid();
  assert.deepEqual(benchmarkFailures(good), []);
  assert.equal(benchmarkCompleted({ ...good, ok: true }), true);
  const noFrames = { ...good, rafFrames: 0, medianFrameMs: null, p95FrameMs: null };
  assert.deepEqual(benchmarkFailures(noFrames), ['no_frame_samples']);
  assert.equal(benchmarkCompleted({ ...noFrames, ok: true }), false, 'old incorrectly successful rows must be retried');
  const sparse = { ...good, rafFrames: 1, medianFrameMs: 2366.6, p95FrameMs: 2366.6 };
  assert.deepEqual(benchmarkFailures(sparse), ['insufficient_frame_samples']);
  assert.equal(benchmarkCompleted({ ...sparse, ok: true }), false, 'sparse old samples cannot be treated as complete');
  assert.deepEqual(benchmarkFailures({ ...good, rafFrames: 5 }), []);
  assert.deepEqual(benchmarkFailures({ ...good, state: { ...good.state, state: 'stop' } }), ['not_running']);
  assert.deepEqual(benchmarkFailures({ ...good, state: { ...good.state, frames: 0 } }), ['no_vm_ticks']);
  assert.deepEqual(benchmarkFailures({ ...good, elapsedMs: 0 }), ['no_frame_samples']);
  assert.equal(benchmarkCompleted({ ...good, ok: false }), false);
});

test('errors and changed scenes make samples fail', () => {
  const sample = { ...valid(), state: { state: 'run', frames: 60, errorCount: 1, unknownCount: 0 } };
  assert.deepEqual(benchmarkFailures(sample, ['Error'], false), ['vm_error', 'page_error', 'scene_changed']);
  assert.equal(benchmarkCompleted({ ...sample, ok: true }), false);
  assert.deepEqual(benchmarkFailures({ ...valid(), engine: 'entry', state: { state: 'run' } }), []);
});

test('unsupported or unreported Tess blocks cannot be treated as complete comparisons', () => {
  const good = valid();
  const unsupported = { ...good, state: { ...good.state, unknownCount: 2 } };
  assert.deepEqual(benchmarkFailures(unsupported), ['unsupported_blocks']);
  assert.equal(benchmarkCompleted({ ...unsupported, ok: true }), false);
  const missing = { ...good, state: { state: 'run', frames: 60, errorCount: 0 } };
  assert.deepEqual(benchmarkFailures(missing), ['unknown_block_status_missing']);
  assert.equal(benchmarkCompleted({ ...missing, ok: true }), false);
});

test('a sample without an observed scene cannot be treated as complete', () => {
  const sample = { ...valid(), sceneKnown: false };
  assert.deepEqual(benchmarkFailures(sample), ['scene_unverified']);
  assert.equal(benchmarkCompleted({ ...sample, ok: true }), false);
  assert.deepEqual(benchmarkFailures({ ...valid(), sceneChanged: true }), ['scene_changed']);
  assert.equal(benchmarkCompleted({ ...valid(), sceneCheckedDuringSample: false, ok: true }), false);
  const { sceneKnown: _sceneKnown, ...legacy } = valid();
  assert.equal(benchmarkCompleted({ ...legacy, ok: true }), false);
  assert.equal(benchmarkCompleted({ ...valid(), sceneHashVersion: 1, ok: true }), false);
});

test('paired engine samples must identify the same scene', () => {
  const entry = { ...valid(), engine: 'entry', run: 1, ok: true, observedSceneHash: 'one' };
  assert.equal(benchmarkSceneConflict([entry], 'tess', 1, 'one'), false);
  assert.equal(benchmarkSceneConflict([entry], 'tess', 1, 'two'), true);
  assert.equal(benchmarkSceneConflict([entry], 'tess', 2, 'two'), false);
  assert.equal(benchmarkSceneConflict([{ ...entry, ok: false }], 'tess', 1, 'two'), false);
  assert.equal(benchmarkSceneConflict([entry], 'tess', 1, null), false);
});
