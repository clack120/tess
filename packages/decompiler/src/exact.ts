import { parseEntryBlockData } from '@entropy/core';
import { referenceKind } from '@entropy/core';
import { named } from './audit.ts';
import type { RawBlock, RawEntity } from './types.ts';

// An exact view of an Entry project's code: every block, param and statement list,
// with generated IDs replaced by what they refer to. Block IDs and coordinates of
// nested blocks are not part of it (see the tutorial's "원본 보존 범위").

export interface ExactNode {
  // Digest of the whole subtree; equal digests mean equal code.
  key: string;
  // Digest of everything except the child blocks (type, parameter count, literals, extras).
  own: string;
  pre?: string;
  type: string;
  params: Array<ExactNode | string>;
  statements: Array<ExactNode[] | null>;
  src: RawBlock;
}

export interface ExactThread {
  blocks: ExactNode[];
  // The thread as read from the project.
  source: RawBlock[];
  x: unknown;
  y: unknown;
}

export interface ExactOwner {
  kind: 'object' | 'function';
  label: string;
  // The raw project entity (object or function) the threads came from.
  entity: RawEntity;
  threads: ExactThread[];
  // Function header data outside the blocks.
  extra: string;
}

const DEFAULTS: Record<string, unknown> = {
  movable: null, deletable: 1, emphasized: false, readOnly: null, copyable: true, assemble: true,
};
// The compiler writes these blocks' editor flags itself, so they are not compared.
const HEADER_TYPES = new Set(['function_create', 'function_create_value', 'function_field_label', 'function_field_string', 'function_field_boolean']);
// `_backupParams` is Entry's cache of a function call's old arguments; it holds stale IDs.
const SKIPPED = new Set(['id', 'x', 'y', 'type', 'params', 'statements', 'extensions', 'comment', '_backupParams']);

function safe(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined';
}

// Child keys are folded into a digest so keys stay small however deep the code is.
function digest(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

// Canonical form of one block, built without recursion so deep scripts are safe.
function build(root: RawBlock, labelOf: (id: string) => string | undefined, params: Map<string, string>): ExactNode {
  const done = new Map<object, ExactNode>();
  const stack: Array<{ block: RawBlock; seen: boolean }> = [{ block: root, seen: false }];
  while (stack.length) {
    const top = stack[stack.length - 1]!;
    const block = top.block;
    if (done.has(block)) { stack.pop(); continue; }
    const params_ = Array.isArray(block.params) ? block.params : [];
    const lists = Array.isArray(block.statements) ? block.statements : [];
    if (!top.seen) {
      top.seen = true;
      for (const param of params_) if (param && typeof param === 'object' && !Array.isArray(param) && !done.has(param)) stack.push({ block: param, seen: false });
      for (const list of lists) if (Array.isArray(list)) for (const child of list) if (child && typeof child === 'object' && !done.has(child)) stack.push({ block: child, seen: false });
      if (stack[stack.length - 1] !== top) continue;
    }
    stack.pop();
    const type = typeof block.type === 'string' ? block.type : '';
    const outParams = params_.map((param: unknown, index: number): ExactNode | string => {
      if (param && typeof param === 'object' && !Array.isArray(param)) return done.get(param)!;
      if (typeof param === 'string' && referenceKind(type, index)) return `ref:${labelOf(param) ?? `?${param}`}`;
      return safe(param);
    });
    const outLists = lists.map((list: unknown) => Array.isArray(list)
      ? list.map((child: RawBlock) => done.get(child) ?? ({ key: safe(child), own: safe(child), type: '', params: [], statements: [], src: child } as ExactNode))
      : null);
    let canonicalType = type;
    if (type.startsWith('func_')) canonicalType = `func:${labelOf(type.slice(5)) ?? `?${type.slice(5)}`}`;
    else if (params.has(type)) canonicalType = params.get(type)!;
    const meta: Record<string, unknown> = {};
    for (const key of Object.keys(block).sort()) {
      if (SKIPPED.has(key)) continue;
      if (HEADER_TYPES.has(type) && Object.hasOwn(DEFAULTS, key)) continue;
      if (Object.hasOwn(DEFAULTS, key) && block[key] === DEFAULTS[key]) continue;
      meta[key] = block[key];
    }
    if (Array.isArray(block.extensions) && block.extensions.length) meta.extensions = block.extensions;
    const comment = typeof block.comment?.value === 'string' ? block.comment.value.trimEnd() : '';
    if (comment.trim()) meta.comment = comment;
    const ownText = safe([canonicalType, outParams.map(item => typeof item === 'string' ? item : null),
      outLists.map(list => list === null ? null : list.length), Object.keys(meta).length ? meta : 0]);
    const own = digest(ownText);
    const key = digest(safe([canonicalType, outParams.map(item => typeof item === 'string' ? item : item.key),
      outLists.map(list => list === null ? null : list.map(child => child.key)), Object.keys(meta).length ? meta : 0]));
    done.set(block, { key, own, ...(typeof process !== 'undefined' && process.env?.ENTROPY_EXACT_PRE ? { pre: ownText } : {}), type: canonicalType, params: outParams, statements: outLists, src: block });
  }
  return done.get(root)!;
}

const createCache = new WeakMap<RawBlock, RawBlock>();

// Older Entry saves put the body after a function's definition block instead of inside it.
export function normalizeCreate(block: RawBlock, thread: RawBlock[]): RawBlock {
  if (!block || !String(block.type).startsWith('function_create') || block.statements?.[0]?.length) return block;
  if (thread.length < 2 && Array.isArray(block.statements) && block.statements.length) return block;
  let made = createCache.get(block);
  if (!made) {
    made = { ...block, statements: [thread.slice(1)] };
    createCache.set(block, made);
  }
  return made;
}

function normalizeThread(thread: RawBlock[]): RawBlock[] {
  const head = thread[0];
  return head && String(head.type).startsWith('function_create') ? [normalizeCreate(head, thread)] : thread;
}

// The definition stack first; the compiler writes it first and the order of the others is kept.
function sortedThreads(threads: RawBlock[][]): RawBlock[][] {
  const first = threads.findIndex(thread => thread[0]?.type?.startsWith('function_create'));
  return first <= 0 ? threads : [threads[first]!, ...threads.slice(0, first), ...threads.slice(first + 1)];
}

export interface ExactOptions {
  // Parse an object's or function's code; lets callers keep block identities.
  read?(owner: RawEntity): RawBlock[][];
}

export function exactCode(project: RawEntity, options: ExactOptions = {}): ExactOwner[] {
  const refs = new Map<string, string>();
  const index = (items: RawEntity[], kind: string, name: (item: RawEntity) => string) => {
    const list = named(items, name);
    for (const { item, label } of list) refs.set(item.id, `${kind}:${label}`);
    return list;
  };
  index(project.scenes ?? [], 'scene', item => String(item.name));
  const objects = index(project.objects ?? [], 'object', item => `${refs.get(item.scene) ?? item.scene}/${item.name}`);
  index(project.variables ?? [], 'variable', item => `${refs.get(item.object) ?? item.object ?? null}/${item.variableType ?? 'variable'}/${item.name}`);
  index(project.messages ?? [], 'signal', item => String(item.name));
  index(project.tables ?? [], 'table', item => String(item.name));
  const parsed = new Map<RawEntity, RawBlock[][]>();
  const read = (owner: RawEntity, field: string): RawBlock[][] => {
    let value = parsed.get(owner);
    if (!value) {
      try { value = options.read ? options.read(owner) : parseEntryBlockData<RawBlock>(owner[field] ?? []); } catch { value = []; }
      parsed.set(owner, value);
    }
    return value;
  };
  // Functions are matched by position: the decompiler keeps their order, and names may be missing or repeated.
  const functions = (project.functions ?? []).map((item: RawEntity, position: number) => {
    const label = `#${position + 1}`;
    refs.set(item.id, `function:${label}`);
    return { item, label, key: label };
  });
  const result: ExactOwner[] = [];
  // Functions can run for the object that owns them, so they see every object's resources.
  const assets = new Map<string, string>();
  for (const { item, key } of objects) {
    for (const kind of ['pictures', 'sounds']) {
      for (const { item: asset, key: label } of named(item.sprite?.[kind] ?? [], a => String(a.name))) {
        if (!assets.has(asset.id)) assets.set(asset.id, `objects[${key}].sprite.${kind}[${label}]`);
      }
    }
  }
  for (const { item, key } of objects) {
    const local = new Map(refs);
    for (const kind of ['pictures', 'sounds']) {
      for (const { item: asset, key: label } of named(item.sprite?.[kind] ?? [], a => String(a.name))) {
        local.set(asset.id, `objects[${key}].sprite.${kind}[${label}]`);
      }
    }
    const labelOf = (id: string) => local.get(id);
    result.push({
      kind: 'object', label: `object:${key}`, entity: item, extra: '',
      threads: read(item, 'script').map(thread => ({
        blocks: thread.map(block => build(block, labelOf, new Map())),
        source: thread,
        x: thread[0]?.x, y: thread[0]?.y,
      })),
    });
  }
  for (const { item, key } of functions) {
    const local = new Map([...assets, ...refs]);
    const locals = named(item.localVariables ?? [], variable => String(variable.name));
    for (const { item: variable, key: name } of locals) local.set(variable.id, `local:${name}`);
    const blocks = read(item, 'content');
    const create = blocks.find(thread => thread[0]?.type?.startsWith('function_create'))?.[0];
    const paramTypes = new Map<string, string>();
    let field = create?.params?.[0], count = 0;
    const seen = new Set<unknown>();
    while (field && typeof field === 'object' && !seen.has(field)) {
      seen.add(field);
      if (field.type === 'function_field_string' || field.type === 'function_field_boolean') {
        const type = field.params?.[0]?.type;
        if (type) paramTypes.set(type, `${field.type}:${count++}`);
      }
      field = field.params?.[1];
    }
    const labelOf = (id: string) => local.get(id);
    result.push({
      kind: 'function', label: `function:${key}`, entity: item,
      extra: safe([item.type ?? 'normal', item.useLocalVariables ?? false, locals.map(({ item: variable }) => [variable.name, variable.value])]),
      threads: sortedThreads(blocks).map(thread => ({
        source: thread,
        blocks: normalizeThread(thread).map(block => build(block, labelOf, paramTypes)),
        x: thread[0]?.x, y: thread[0]?.y,
      })),
    });
  }
  return result;
}

export interface CodeDifference {
  owner: string;
  thread: number;
  path: string;
  reason: string;
}

// Compare two projects' code exactly and say where they first differ in each thread.
export function compareCode(before: RawEntity, after: RawEntity, options: { positions?: boolean } & ExactOptions = {}): { differences: CodeDifference[]; threads: number; blocks: number } {
  const left = exactCode(before, options), right = exactCode(after);
  const byLabel = new Map(right.map(owner => [owner.label, owner]));
  const differences: CodeDifference[] = [];
  let threads = 0, blocks = 0;
  const count = (nodes: ExactNode[]) => { for (const node of nodes) { blocks += 1; count(node.statements.flatMap(list => list ?? [])); } };
  for (const owner of left) {
    const other = byLabel.get(owner.label);
    if (!other) { differences.push({ owner: owner.label, thread: -1, path: '', reason: 'missing' }); continue; }
    if (owner.extra !== other.extra) differences.push({ owner: owner.label, thread: -1, path: 'header', reason: `${owner.extra} -> ${other.extra}` });
    if (owner.threads.length !== other.threads.length) differences.push({ owner: owner.label, thread: -1, path: 'threads', reason: `${owner.threads.length} -> ${other.threads.length}` });
    owner.threads.forEach((thread, i) => {
      threads += 1;
      for (const block of thread.blocks) { blocks += 1; count(block.statements.flatMap(list => list ?? [])); }
      const peer = other.threads[i];
      if (!peer) return;
      const a = thread.blocks.map(block => block.key).join('\n'), b = peer.blocks.map(block => block.key).join('\n');
      if (a !== b) {
        const at = thread.blocks.findIndex((block, k) => block.key !== peer.blocks[k]?.key);
        differences.push({ owner: owner.label, thread: i, path: `[${at}]`, reason: `${thread.blocks[at]?.type} vs ${peer.blocks[at]?.type}` });
      } else if (options.positions && (thread.x !== peer.x || thread.y !== peer.y)) {
        differences.push({ owner: owner.label, thread: i, path: 'position', reason: `${thread.x},${thread.y} -> ${peer.x},${peer.y}` });
      }
    });
  }
  return { differences, threads, blocks };
}
