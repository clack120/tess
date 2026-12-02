// Aggregate only known runtime functions. User code names and URLs stay out of
// benchmark results because both can contain project or account information.
const KNOWN = new Set(['getImageData', 'drawImage', 'bindBuffer', 'flush', 'flushStore', 'draw', 'sync',
  'tick', 'advance', 'resume', 'step', 'decimalParts', 'decimalArithmetic', '(idle)', '(program)', '(garbage collector)']);

export interface CpuProfile {
  nodes: Array<{ id: number; callFrame: { functionName: string; url: string } }>;
  samples?: number[];
  timeDeltas?: number[];
}

export function summarizeCpuProfile(profile: CpuProfile, limit = 15): Array<{ frame: string; ms: number }> {
  const nodes = new Map(profile.nodes.map(node => [node.id, node.callFrame]));
  const totals = new Map<string, number>();
  for (let i = 0; i < (profile.samples?.length ?? 0); i++) {
    const frame = nodes.get(profile.samples![i]!);
    if (!frame) continue;
    const origin = frame.url.startsWith('entropy-generated-') ? 'generated'
      : frame.url.includes('/vm/') ? 'tess' : frame.url.includes('/lib/dist/entry') ? 'entry'
      : frame.url ? 'external' : 'browser';
    const key = `${KNOWN.has(frame.functionName) ? frame.functionName : '(other)'} [${origin}]`;
    totals.set(key, (totals.get(key) ?? 0) + (profile.timeDeltas?.[i] ?? 0));
  }
  return [...totals].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([frame, micros]) => ({ frame, ms: micros / 1000 }));
}
