import { compileProject } from '../../compiler/src/index.ts';
import type { CompileCache } from '../../compiler/src/types.ts';
import type { CompilerHost } from '../../compiler/src/host.ts';
import { blockMeta, exactCode, normalizeCreate } from './exact.ts';
import { layoutThreads } from '../../compiler/src/layout.ts';
import type { ExactNode, ExactOwner, ExactThread } from './exact.ts';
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

export function compileResult(result: DecompileResult, cache?: CompileCache): RawEntity | null {
  const files = new Map<string, Uint8Array>();
  for (const file of [...result.files, ...result.assets]) files.set(resolvePath(ROOT, file.path), file.data);
  const host: CompilerHost = {
    resolve: resolvePath,
    isFile: file => files.has(file),
    readFile: file => files.get(file) ?? null,
    readText: file => files.has(file) ? decoder.decode(files.get(file)!) : null,
  };
  // Only the project is compared, so the diagnostics-only passes are skipped; files whose text did not change keep their parse.
  const compiled = compileProject(result.source, { path: `${ROOT}/entry.etp`, assetDirs: [ROOT], host, cache, checks: false });
  return (compiled.project as unknown as RawEntity | null) ?? null;
}

interface Marks {
  blocks: Set<RawBlock>;
  changed: boolean;
}

function mark(marks: Marks, node: ExactNode) {
  if (marks.blocks.has(node.src)) return;
  marks.blocks.add(node.src);
  marks.changed = true;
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
    for (const param of next.backup ?? []) if (typeof param !== 'string') pending.push(param);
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
  const sides: Array<[Array<ExactNode | string>, Array<ExactNode | string> | null | undefined]> = [[before.params, after.params]];
  if (before.backup) sides.push([before.backup, after.backup]);
  for (const [list, peers] of sides) list.forEach((param, index) => {
    const other = peers?.[index];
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
  // This block's own fields (type, literals, lists, flags) came back different, whatever its children did; or the
  // children do not explain the difference. Either way the block itself is wrong, and waiting a pass to say so
  // costs one more compile for every level of nesting.
  if (before.own !== after.own || marks.blocks.size === size) mark(marks, before);
}

function threadKey(thread: ExactThread): string {
  return thread.blocks.map(block => block.key).join(',');
}

// One pass: compare the rebuilt project with the original, and record what must change. Only the owners that
// differed last time are compared; when they all match, one full comparison confirms the rest still does.
export function locateDifferences(
  original: RawEntity,
  rebuilt: RawEntity,
  state: PassState,
): { changed: boolean; remaining: number } {
  let result = compareOwners(original, rebuilt, state, state.dirty);
  if (!result.changed && state.dirty) result = compareOwners(original, rebuilt, state, undefined);
  return result;
}

function compareOwners(
  original: RawEntity,
  rebuilt: RawEntity,
  state: PassState,
  only: Set<string> | undefined,
): { changed: boolean; remaining: number } {
  const before = (state.original ??= exactCode(original, { read: owner => state.reader.read(owner) }));
  const after = new Map(exactCode(rebuilt, { only }).map(owner => [owner.label, owner]));
  const marks: Marks = { blocks: state.rawBlocks, changed: false };
  const dirty = new Set<string>();
  let remaining = 0;
  for (const owner of before) {
    if (only && !only.has(owner.label)) continue;
    const peer = after.get(owner.label);
    const start = remaining;
    if (!peer) { remaining += owner.threads.length; dirty.add(owner.label); continue; }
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
    if (remaining > start) dirty.add(owner.label);
  }
  state.dirty = dirty;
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

const HEADER_COPYABLE_FALSE = new Set(['function_create', 'function_create_value', 'function_field_label', 'function_field_string', 'function_field_boolean']);

// What the compiler gives a block written in the normal syntax, for a block comment.
const DEFAULT_COMMENT: Record<string, unknown> = {
  width: 160, height: 160, readOnly: false, visible: true, display: true, movable: true, isOpened: true, deletable: 1, type: 'comment',
};

// Fields only the general form can carry: any flag or unknown field, or a comment that is not the one the
// compiler would make. Knowing this before the first compile saves the passes that would find it out.
function needsGeneralForm(node: Pick<ExactNode, 'type' | 'meta'>): boolean {
  // The flags the compiler gives a block of this type; the others are the usual defaults, which `meta` leaves out.
  const header = HEADER_COPYABLE_FALSE.has(node.type);
  const created = node.type === 'function_create' || node.type === 'function_create_value';
  const meta = node.meta ?? {};
  const noAssemble = node.type === 'function_field_string' || node.type === 'function_field_boolean';
  if (header && meta.copyable !== false) return true;
  if (noAssemble && meta.assemble !== false) return true;
  if (created && meta.deletable !== false) return true;
  for (const key of Object.keys(meta)) {
    if (key === 'comment') continue;
    if (key === 'copyable' && header) continue;
    if (key === 'assemble' && noAssemble) continue;
    if (key === 'deletable' && created) continue;
    return true;
  }
  const comment = meta.comment as Record<string, unknown> | undefined;
  if (!comment) return false;
  for (const key of Object.keys(comment)) {
    if (key !== 'value' && comment[key] !== DEFAULT_COMMENT[key]) return true;
  }
  return Object.keys(DEFAULT_COMMENT).some(key => !Object.hasOwn(comment, key));
}

// Where the compiler puts a script that has no `@at`: objects are laid out one below the other, and a
// function's definition stack starts at 50,30 while its other stacks stay at 0,0.
function autoPositions(owner: Pick<ExactOwner, 'kind' | 'threads'>): Array<{ x: number; y: number } | undefined> {
  if (owner.kind === 'function') {
    const first = owner.threads.findIndex(thread => String(thread.source[0]?.type).startsWith('function_create'));
    return owner.threads.map((_, index) => (index === first ? { x: 50, y: 30 } : { x: 0, y: 0 }));
  }
  // The layout reads statement lists only; the first block of each thread is copied to take the position.
  const shape = (block: any): any => ({
    x: 0, y: 0,
    statements: (Array.isArray(block?.statements) ? block.statements : []).map((list: any) => (Array.isArray(list) ? list.map(shape) : list)),
  });
  const copies = owner.threads.map(thread => (thread.source as unknown[]).map(shape));
  layoutThreads(copies as never);
  return copies.map(thread => (thread[0] ? { x: thread[0].x, y: thread[0].y } : undefined));
}

// Prediction only needs positions and block metadata, not canonical subtree digests.
// Keep the full canonical tree lazy for the verification path.
export function seedPrediction(original: RawEntity, state: PassState): void {
  for (const kind of ['object', 'function'] as const) {
    for (const entity of original[kind === 'object' ? 'objects' : 'functions'] ?? []) {
      let sources: RawBlock[][];
      try { sources = state.reader.read(entity); } catch { continue; }
      const pending: RawBlock[] = [];
      const paramTypes = new Map<string, string>();
      if (kind === 'function') {
        const create = sources.find(thread => thread[0]?.type?.startsWith('function_create'))?.[0];
        let field = create?.params?.[0], count = 0;
        const visited = new Set<unknown>();
        while (field && typeof field === 'object' && !visited.has(field)) {
          visited.add(field);
          if (field.type === 'function_field_string' || field.type === 'function_field_boolean') {
            const type = field.params?.[0]?.type;
            if (type) paramTypes.set(type, `${field.type}:${count++}`);
          }
          field = field.params?.[1];
        }
      }
      const threads = sources.map(source => ({ source })) as ExactThread[];
      const auto = autoPositions({ kind, threads });
      sources.forEach((thread, index) => {
        const head = thread[0];
        const place = auto[index];
        if (place && typeof head?.x === 'number' && typeof head?.y === 'number' && (head.x !== place.x || head.y !== place.y)) {
          state.threadPositions.set(thread, { x: head.x, y: head.y });
        }
        if (kind === 'function' && head && String(head.type).startsWith('function_create')) pending.push(normalizeCreate(head, thread));
        else pending.push(...thread);
      });
      const seen = new Set<object>();
      while (pending.length) {
        const block = pending.pop()!;
        if (!block || typeof block !== 'object' || Array.isArray(block) || seen.has(block)) continue;
        seen.add(block);
        const type = typeof block.type === 'string' ? block.type : '';
        const canonicalType = type.startsWith('func_') ? `func:${type.slice(5)}` : (paramTypes.get(type) ?? type);
        if (needsGeneralForm({ type: canonicalType, meta: blockMeta(block) })) state.rawBlocks.add(block);
        for (const values of [block.params, block._backupParams]) {
          if (Array.isArray(values)) for (const value of values) if (value && typeof value === 'object' && !Array.isArray(value)) pending.push(value as RawBlock);
        }
        if (Array.isArray(block.statements)) for (const list of block.statements) if (Array.isArray(list)) pending.push(...list);
      }
    }
  }
}

// Write blocks whose own fields the normal syntax cannot express in the general form, and the positions
// the compiler would not choose, from the start; finding them out costs a compile each.
export function seedMarks(original: RawEntity, state: PassState): void {
  const owners = (state.original ??= exactCode(original, { read: owner => state.reader.read(owner) }));
  const pending: ExactNode[] = [];
  for (const owner of owners) {
    const auto = autoPositions(owner);
    owner.threads.forEach((thread, index) => {
      pending.push(...thread.blocks);
      const place = auto[index];
      if (place && typeof thread.x === 'number' && typeof thread.y === 'number' && (thread.x !== place.x || thread.y !== place.y)) {
        state.threadPositions.set(thread.source, { x: thread.x, y: thread.y });
      }
    });
  }
  while (pending.length) {
    const node = pending.pop()!;
    if (needsGeneralForm(node)) state.rawBlocks.add(node.src);
    for (const param of node.params) if (typeof param !== 'string') pending.push(param);
    if (node.backup) for (const param of node.backup) if (typeof param !== 'string') pending.push(param);
    for (const list of node.statements) if (list) pending.push(...list);
  }
}
