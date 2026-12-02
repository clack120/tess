import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBenchmarkBoost, benchmarkBoostConfigMatches, benchmarkBoostFailures, benchmarkBoostComplete } from '../scripts/benchmark-boost.ts';

test('boost comparison accepts only named modes and old results retain default configuration', () => {
  assert.equal(parseBenchmarkBoost('off'), 'off');
  assert.equal(parseBenchmarkBoost('on'), 'on');
  assert.equal(parseBenchmarkBoost('default'), 'default');
  assert.throws(() => parseBenchmarkBoost('false'), /--boost/);
  assert.equal(benchmarkBoostConfigMatches({}, 'default'), true);
  assert.equal(benchmarkBoostConfigMatches({}, 'off'), false);
  assert.equal(benchmarkBoostConfigMatches({ boostMode: 'off' }, 'off'), true);
  assert.equal(benchmarkBoostConfigMatches({ boostMode: 'off' }, 'on'), false);
});

test('comparisons reject incorrect, changing, unreported, or unequal boost states', () => {
  assert.deepEqual(benchmarkBoostFailures('off', false, false, { boostOn: false }), []);
  assert.deepEqual(benchmarkBoostFailures('on', true, false), []);
  assert.deepEqual(benchmarkBoostFailures('off', true, false), ['boost_setting_mismatch']);
  assert.deepEqual(benchmarkBoostFailures('default', false, false, { boostOn: true }), ['boost_peer_mismatch']);
  assert.deepEqual(benchmarkBoostFailures('default', undefined, undefined), ['boost_unavailable', 'boost_changed_or_unverified']);
  assert.deepEqual(benchmarkBoostFailures('off', false, true), ['boost_changed_or_unverified']);
});

test('resume retains prior records but repeats samples without verified boost state', () => {
  assert.equal(benchmarkBoostComplete({ ok: true }), false);
  assert.equal(benchmarkBoostComplete({ ok: true, boostOn: true, boostChanged: false }), true);
  assert.equal(benchmarkBoostComplete({ ok: true, boostOn: false, boostChanged: true }), false);
  assert.equal(benchmarkBoostComplete({ ok: false, boostOn: false, boostChanged: false }), false);
});
