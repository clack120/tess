// Keep incomplete, stopped, and invalid samples eligible for a later retry.
interface Sample {
  ok?: boolean;
  engine?: string;
  sceneKnown?: boolean;
  sceneHashVersion?: number;
  sceneCheckedDuringSample?: boolean;
  sceneChanged?: boolean;
  elapsedMs?: number;
  rafFrames?: number;
  medianFrameMs?: number | null;
  p95FrameMs?: number | null;
  state?: { state?: string; frames?: number; errorCount?: number; unknownCount?: number };
  pageErrorTypes?: unknown[];
  pageErrors?: unknown[];
}
export function benchmarkFailures(sample: Sample, pageErrorTypes: unknown[] = [], sceneMatches = true) {
  const failures = [];
  if (!Number.isFinite(sample?.elapsedMs) || (sample.elapsedMs ?? 0) <= 0 ||
      !Number.isInteger(sample?.rafFrames) || (sample.rafFrames ?? 0) < 1 ||
      !Number.isFinite(sample?.medianFrameMs) || (sample.medianFrameMs ?? 0) <= 0 ||
      !Number.isFinite(sample?.p95FrameMs) || (sample.p95FrameMs ?? 0) <= 0) failures.push('no_frame_samples');
  else if ((sample.rafFrames ?? 0) < 5) failures.push('insufficient_frame_samples');
  if (sample?.state?.state !== 'run') failures.push('not_running');
  if (sample?.engine === 'tess' && (!Number.isFinite(sample?.state?.frames) || (sample.state?.frames ?? 0) <= 0)) failures.push('no_vm_ticks');
  if ((sample?.state?.errorCount ?? 0) > 0) failures.push('vm_error');
  if (sample?.engine === 'tess') {
    const unknown = sample?.state?.unknownCount;
    if (!Number.isInteger(unknown) || (unknown ?? -1) < 0) failures.push('unknown_block_status_missing');
    else if (unknown! > 0) failures.push('unsupported_blocks');
  }
  if (pageErrorTypes.length > 0) failures.push('page_error');
  if (sample?.sceneKnown !== true || sample.sceneHashVersion !== 2 || sample.sceneCheckedDuringSample !== true) failures.push('scene_unverified');
  if (!sceneMatches || sample?.sceneChanged) failures.push('scene_changed');
  return failures;
}

export function benchmarkCompleted(row: Sample) {
  return row?.ok === true && benchmarkFailures(row, row.pageErrorTypes ?? row.pageErrors ?? []).length === 0;
}

// A run is only comparable when both engines ended in the same named scene.
export function benchmarkSceneConflict(rows: Array<Sample & { run?: number; observedSceneHash?: string | null }>,
  engine: string, run: number, observedSceneHash: string | null): boolean {
  if (!observedSceneHash) return false;
  const other = engine === 'entry' ? 'tess' : 'entry';
  const peer = rows.findLast(row => row.engine === other && row.run === run && benchmarkCompleted(row) && !!row.observedSceneHash);
  return !!peer && peer.observedSceneHash !== observedSceneHash;
}
