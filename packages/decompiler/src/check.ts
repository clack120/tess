import { compileProject } from '../../compiler/src/index.ts';
import type { CompilerHost } from '../../compiler/src/host.ts';
import { exactCode } from './exact.ts';
import type { ExactNode, ExactThread } from './exact.ts';
import type { DecompileResult, PassState, RawBlock, RawEntity } from './types.ts';

// Check a decompiled project by compiling it again, and say which blocks of the original
// would not come back as they were. Those blocks are then written in the general form.

const decoder = new TextDecoder();

function resolvePath(base: string, target: string): string {
  const parts = (target.startsWith('/') ? target : `${base}/${target}`).split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return `/${out.join('/')}`;
}

const ROOT = '/project';

export function compileResult(result: DecompileResult): RawEntity | null {
  const files = new Map<string, Uint8Array>();
  for (const file of [...result.files, ...result.assets]) files.set(resolvePath(ROOT, file.path), file.data);
  const host: CompilerHost = {
    resolve: resolvePath,
    isFile: file => files.has(file),
    readFile: file => files.get(file) ?? null,
    readText: file => files.has(file) ? decoder.decode(files.get(file)!) : null,
  };
  const compiled = compileProject(result.source, { path: `${ROOT}/entry.etp`, assetDirs: [ROOT], host });
  return (compiled.project as unknown as RawEntity | null) ?? null;
}

interface Marks {
  blocks: Set<RawBlock>;
  changed: boolean;
}

function mark(marks: Marks, node: ExactNode) {
  if (!marks.blocks.has(node.src)) {
    if (typeof process !== 'undefined' && process.env?.ENTROPY_DEBUG_MARK === node.type) console.error(`mark ${node.type} ${new Error().stack?.split('\n').slice(2, 5).map(line => line.trim().split(' ')[1]).join('<')}`);
    marks.blocks.add(node.src);
    marks.changed = true;
  }
}

// A block that did not come back. Written in the general form once; if it is already, the
// problem is inside it, so everything under it follows.
function markMissing(marks: Marks, node: ExactNode): void {
  if (!marks.blocks.has(node.src)) { mark(marks, node); return; }
  const pending: ExactNode[] = [node];
  while (pending.length) {
    const next = pending.pop()!;
    mark(marks, next);
    for (const param of next.params) if (typeof param !== 'string') pending.push(param);
    for (const list of next.statements) if (list) pending.push(...list);
  }
}

// Pair up the blocks of two lists: equal ends first, then a common subsequence of the middle.
function diffList(before: ExactNode[], after: ExactNode[], marks: Marks): void {
  let start = 0;
  while (start < before.length && start < after.length && before[start]!.key === after[start]!.key) start += 1;
  let endB = before.length, endA = after.length;
  while (endB > start && endA > start && before[endB - 1]!.key === after[endA - 1]!.key) { endB -= 1; endA -= 1; }
  const left = before.slice(start, endB), right = after.slice(start, endA);
  if (!left.length) return;
  const matches: Array<[number, number]> = [];
  if (left.length * right.length <= 250000) {
    const table = Array.from({ length: left.length + 1 }, () => new Int32Array(right.length + 1));
    for (let i = left.length - 1; i >= 0; i -= 1) {
      for (let j = right.length - 1; j >= 0; j -= 1) {
        table[i]![j] = left[i]!.key === right[j]!.key ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    let i = 0, j = 0;
    while (i < left.length && j < right.length) {
      if (left[i]!.key === right[j]!.key) { matches.push([i, j]); i += 1; j += 1; }
      else if (table[i + 1]![j]! >= table[i]![j + 1]!) i += 1;
      else j += 1;
    }
  }
  matches.push([left.length, right.length]);
  let li = 0, rj = 0;
  for (const [mi, mj] of matches) {
    // The blocks between two matches changed; pair them in order.
    for (let k = li; k < mi; k += 1) diffNode(left[k]!, k - li + rj < mj ? right[k - li + rj] : undefined, marks);
    li = mi + 1;
    rj = mj + 1;
  }
}

// Mark the smallest part of a block that does not come back as it was.
function diffNode(before: ExactNode, after: ExactNode | undefined, marks: Marks): void {
  if (!after) { markMissing(marks, before); return; }
  // A different kind of block came back: this block's syntax changed it (or, if it is already in
  // the general form, something inside it did not compile).
  if (before.type !== after.type) { markMissing(marks, before); return; }
  // Look inside first: a body that came back with other blocks changes this block's shape too.
  const size = marks.blocks.size;
  before.params.forEach((param, index) => {
    const other = after.params[index];
    if (typeof param === 'string') return;
    // A block that came back as a plain value, or not at all, did not compile.
    if (typeof other === 'string' || !other) {
      // Already written in the general form but still lost: the parent's own syntax drops it.
      if (marks.blocks.has(param.src)) mark(marks, before);
      markMissing(marks, param);
      return;
    }
    if (param.key === other.key) return;
    // A value of another kind in this slot: the parent's syntax turned it into something else.
    if (param.type !== other.type && !marks.blocks.has(before.src)) { mark(marks, before); return; }
    diffNode(param, other, marks);
  });
  before.statements.forEach((list, index) => {
    const other = after.statements[index];
    if (list && other) diffList(list, other, marks);
  });
  // The children do not explain the difference, so this block itself is wrong.
  if (marks.blocks.size === size) mark(marks, before);
}

function threadKey(thread: ExactThread): string {
  return thread.blocks.map(block => block.key).join(',');
}

// One pass: compare the rebuilt project with the original, and record what must change.
export function locateDifferences(
  original: RawEntity,
  rebuilt: RawEntity,
  state: PassState,
): { changed: boolean; remaining: number } {
  const before = exactCode(original, { read: owner => state.reader.read(owner) });
  const after = new Map(exactCode(rebuilt).map(owner => [owner.label, owner]));
  const marks: Marks = { blocks: state.rawBlocks, changed: false };
  let remaining = 0;
  for (const owner of before) {
    const peer = after.get(owner.label);
    if (!peer) { remaining += owner.threads.length; continue; }
    if (owner.kind === 'function' && owner.extra !== peer.extra) {
      remaining += 1;
      if (!state.rawEntities.has(owner.entity)) { state.rawEntities.add(owner.entity); marks.changed = true; }
    }
    owner.threads.forEach((thread, index) => {
      const other = peer.threads[index];
      if (!other) { remaining += 1; return; }
      if (threadKey(thread) !== threadKey(other)) {
        diffList(thread.blocks, other.blocks, marks);
        remaining += 1;
        const source = thread.source;
        // Threads whose head cannot be an event stay as written.
        if (source && !state.rawThreads.has(source) && thread.blocks[0] && other.blocks[0]
            && thread.blocks[0].own !== other.blocks[0].own) {
          state.rawThreads.add(source);
          marks.changed = true;
        }
      } else if (typeof thread.x === 'number' && typeof thread.y === 'number'
          && (thread.x !== other.x || thread.y !== other.y)) {
        const source = thread.source;
        if (source && !state.threadPositions.has(source)) {
          state.threadPositions.set(source, { x: thread.x, y: thread.y });
          marks.changed = true;
        }
        remaining += 1;
      }
    });
  }
  return { changed: marks.changed, remaining };
}

// For debugging: the threads that still differ, and whether their first differing block is already marked.
export function describeRemaining(original: RawEntity, rebuilt: RawEntity, state: PassState): string[] {
  const before = exactCode(original, { read: owner => state.reader.read(owner) });
  const after = new Map(exactCode(rebuilt).map(owner => [owner.label, owner]));
  const out: string[] = [];
  for (const owner of before) {
    const peer = after.get(owner.label);
    owner.threads.forEach((thread, index) => {
      const other = peer?.threads[index];
      if (other && threadKey(thread) === threadKey(other)) return;
      const first = thread.blocks.findIndex((block, at) => block.key !== other?.blocks[at]?.key);
      const block = thread.blocks[first];
      out.push(`${owner.label} t${index} b${first} ${block?.type} marked=${block ? state.rawBlocks.has(block.src) : '-'} blocks ${thread.blocks.length}/${other?.blocks.length}`);
    });
  }
  return out;
}
