export type BenchmarkBoostMode = 'default' | 'on' | 'off';

export function parseBenchmarkBoost(value: string): BenchmarkBoostMode {
  if (value === 'default' || value === 'on' || value === 'off') return value;
  throw new Error('--boost must be default, on, or off');
}

// Records made before boost selection existed used the script's default.
export function benchmarkBoostConfigMatches(record: { boostMode?: unknown }, mode: BenchmarkBoostMode): boolean {
  return (record.boostMode ?? 'default') === mode;
}

export function benchmarkBoostFailures(
  mode: BenchmarkBoostMode,
  observed: unknown,
  changed: unknown,
  peer?: { boostOn?: unknown },
): string[] {
  const failures: string[] = [];
  if (typeof observed !== 'boolean') failures.push('boost_unavailable');
  else {
    if (mode !== 'default' && observed !== (mode === 'on')) failures.push('boost_setting_mismatch');
    if (peer && typeof peer.boostOn === 'boolean' && peer.boostOn !== observed) failures.push('boost_peer_mismatch');
  }
  if (changed !== false) failures.push('boost_changed_or_unverified');
  return failures;
}

export function benchmarkBoostComplete(row: { ok?: unknown; boostOn?: unknown; boostChanged?: unknown }): boolean {
  return row.ok === true && typeof row.boostOn === 'boolean' && row.boostChanged === false;
}
