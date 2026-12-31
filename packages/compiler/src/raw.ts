import { referenceKind } from '@entropy/core';
import type { ReferenceKind } from '@entropy/core';
import type { Expr, Node, RawBlockNode, RawFieldNode, RawThreadNode } from '@entropy/parser';
import { compileAnyValue } from './expression.ts';
import { compileStatements } from './statement.ts';
import type { Context } from './context.ts';
import type { CompiledFunction, EntryBlock, EntryParam } from './types.ts';

// Fields the general form never overrides: they define the block itself.
const OWN_FIELDS = new Set(['id', 'type', 'params', 'statements']);

function parseJson(text: string, node: Node, ctx: Context): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    ctx.error(node, `JSON 으로 읽을 수 없는 값입니다: ${text.slice(0, 60)}`);
    return { ok: false };
  }
}

function rawField(node: RawFieldNode, ctx: Context): { ok: true; value: unknown } | { ok: false } {
  switch (node.kind) {
    case 'null': return { ok: true, value: null };
    case 'json': return parseJson(node.value, node, ctx);
    default: return { ok: true, value: node.value };
  }
}

// Menu values that stand for an object without being one.
const SPECIAL_OBJECTS = /^(self|mouse|wall(_[a-z]+)?)$/;

// Find the ID of a name written in a reference slot; `=text` is the stored text itself.
function resolveReference(kind: ReferenceKind, text: string, node: Node, ctx: Context): string | null {
  if (text.startsWith('=')) return text.slice(1);
  // `~object:name` is a variable or list local to another object.
  if (text.startsWith('~') && (kind === 'variable' || kind === 'list')) {
    const cut = text.indexOf(':');
    const owner = cut > 0 ? ctx.objectByName.get(text.slice(1, cut)) : undefined;
    const found = owner?.locals.get(text.slice(cut + 1));
    if (found) return found.id;
    ctx.error(node, `변수 '${text}' 을(를) 찾을 수 없습니다.`);
    return null;
  }
  // `~object:name` is also a picture or sound of another object.
  if (text.startsWith('~') && (kind === 'picture' || kind === 'sound')) {
    const cut = text.indexOf(':');
    const owner = cut > 0 ? ctx.objectByName.get(text.slice(1, cut)) : undefined;
    const found = (kind === 'picture' ? owner?.pictures : owner?.sounds)?.get(text.slice(cut + 1));
    if (found) return found.id;
    ctx.error(node, `${kind === 'picture' ? '모양' : '소리'} '${text}' 을(를) 찾을 수 없습니다.`);
    return null;
  }
  // `~function:index` is a local variable of another function, counted from zero.
  if (text.startsWith('~') && kind === 'funcLocal') {
    const cut = text.lastIndexOf(':');
    const found = cut > 0 ? ctx.functionByName.get(text.slice(1, cut))?.localVariables[Number(text.slice(cut + 1))] : undefined;
    if (found) return found.id;
    ctx.error(node, `함수 지역변수 '${text}' 을(를) 찾을 수 없습니다.`);
    return null;
  }
  const missing = (what: string) => ctx.error(node, `${what} '${text}' 을(를) 찾을 수 없습니다.`);
  switch (kind) {
    case 'variable': case 'list': case 'funcLocal': {
      const found = ctx.lookupVariable(text);
      if (found?.kind === 'variable') return found.entry.id;
      if (found?.kind === 'funcLocal') return found.id;
      if (!found && kind !== 'funcLocal' && ctx.reportOtherLocal(node, text)) return null;
      return missing('변수');
    }
    case 'message': return ctx.messageId(text);
    case 'scene': return ctx.sceneByName.get(text)?.id ?? missing('장면');
    case 'object': return ctx.objectByName.get(text)?.id ?? (SPECIAL_OBJECTS.test(text) ? text : missing('오브젝트'));
    case 'table': return ctx.tableByName.get(text)?.id ?? missing('테이블');
    case 'picture': return ctx.object?.pictures.get(text)?.id ?? missing('모양');
    case 'sound': return ctx.object?.sounds.get(text)?.id ?? missing('소리');
  }
}

// `func:name` and `param:name` types name a function or a parameter of the running function.
function resolveType(type: string, node: Node, ctx: Context): string | null {
  if (type.startsWith('=')) return type.slice(1);
  if (type.startsWith('func:')) {
    const fn = ctx.functionByName.get(type.slice('func:'.length));
    return fn ? `func_${fn.id}` : ctx.error(node, `함수 '${type.slice(5)}' 을(를) 찾을 수 없습니다.`);
  }
  if (type.startsWith('param:')) {
    const param = ctx.funcScope?.params.get(type.slice('param:'.length));
    return param ?? ctx.error(node, `매개변수 '${type.slice(6)}' 은(는) 이 함수에 없습니다.`);
  }
  return type;
}

// A block parameter in the general form: a raw field, or any expression that makes a block.
function rawParam(arg: Expr, ctx: Context): { ok: true; value: EntryParam } | { ok: false } {
  if (arg.type === 'RawField') {
    const field = rawField(arg, ctx);
    return field.ok ? { ok: true, value: field.value as EntryParam } : field;
  }
  const block = compileAnyValue(arg, ctx);
  return block ? { ok: true, value: block } : { ok: false };
}

// The parameters of a block written in the general form: names in reference slots become IDs.
function rawArgs(args: Expr[], type: string, ctx: Context): EntryParam[] | null {
  const params: EntryParam[] = [];
  let failed = false;
  args.forEach((arg, index) => {
    const kind = arg.type === 'RawField' && arg.kind === 'string' ? referenceKind(type, index) : null;
    if (kind && arg.type === 'RawField' && arg.kind === 'string') {
      const id = resolveReference(kind, arg.value, arg, ctx);
      if (id === null) failed = true;
      else params.push(id);
      return;
    }
    const param = rawParam(arg, ctx);
    if (param.ok) params.push(param.value);
    else failed = true;
  });
  return failed ? null : params;
}

// Build the block exactly as written: no defaults, no reordering, no normalisation.
export function compileRawBlock(node: RawBlockNode, ctx: Context): EntryBlock | null {
  let failed = false;
  const type = resolveType(node.blockType, node, ctx);
  if (type === null) failed = true;
  const params = rawArgs(node.args, type ?? node.blockType, ctx);
  const backup = node.backup ? rawArgs(node.backup, type ?? node.blockType, ctx) : null;
  if (params === null || (node.backup && backup === null)) failed = true;
  const lists: Array<EntryBlock[] | null> = [];
  for (const list of node.lists) lists.push(list === null ? null : compileStatements(list, ctx));
  let meta: Record<string, unknown> | null = null;
  if (node.meta !== null) {
    const parsed = parseJson(node.meta, node, ctx);
    if (!parsed.ok) failed = true;
    else if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
      ctx.error(node, '@meta 는 JSON 객체여야 합니다.');
      failed = true;
    } else meta = parsed.value as Record<string, unknown>;
  }
  if (failed) return null;
  const previous = ctx.currentNode;
  ctx.currentNode = node;
  const block = ctx.block(type!, params!, lists as EntryBlock[][]);
  if (backup) (block as unknown as Record<string, unknown>)._backupParams = backup;
  ctx.currentNode = previous;
  // Entry's flags as they are on an ordinary block, not the compiler's per-type choices.
  Object.assign(block, { movable: null, deletable: 1, emphasized: false, readOnly: null, copyable: true, assemble: true });
  if (meta) for (const [key, value] of Object.entries(meta)) if (!OWN_FIELDS.has(key)) (block as unknown as Record<string, unknown>)[key] = value;
  ctx.rawBlockIds.add(block.id);
  return block;
}

// Fields from `@create '{json}'` on a function definition block. Returns `threadIndex`, the place of
// the definition among the function's stacks, when it is not the first.
export function applyCreateMeta(block: EntryBlock, text: string, node: Node, ctx: Context): number | undefined {
  const parsed = parseJson(text, node, ctx);
  if (!parsed.ok) return undefined;
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    ctx.error(node, '@create 는 JSON 객체여야 합니다.');
    return undefined;
  }
  let threadIndex: number | undefined;
  for (const [key, value] of Object.entries(parsed.value as Record<string, unknown>)) {
    if (key === 'threadIndex') {
      if (Number.isInteger(value) && (value as number) > 0) threadIndex = value as number;
      else ctx.error(node, 'threadIndex 는 1 이상의 정수여야 합니다.');
    } else if (key === 'params' && Array.isArray(value)) {
      // Parameters after the label fields, when they are not the compiler's usual ones.
      const isValue = block.type === 'function_create_value';
      value.forEach((item, index) => { if (!(isValue && index === 2)) block.params[index + 1] = item as EntryParam; });
      if (!isValue) block.params.length = value.length + 1;
    } else if (!OWN_FIELDS.has(key)) (block as unknown as Record<string, unknown>)[key] = value;
  }
  ctx.rawBlockIds.add(block.id);
  return threadIndex;
}

// Fields from `@entity '{json}'` on a function: its type, other fields, and local variable names and values.
export function applyEntityMeta(fn: CompiledFunction, text: string, node: Node, ctx: Context): void {
  const parsed = parseJson(text, node, ctx);
  if (!parsed.ok) return;
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    ctx.error(node, '@entity 는 JSON 객체여야 합니다.');
    return;
  }
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed.value as Record<string, unknown>)) {
    if (key === 'id' || key === 'content') continue;
    if (key === 'type' && typeof value === 'string') fn.type = value;
    else if (key === 'localVariables' && Array.isArray(value)) {
      value.forEach((item, index) => {
        const local = fn.localVariables[index];
        if (!local || !item || typeof item !== 'object') return;
        const { name, value: initial } = item as { name?: unknown; value?: unknown };
        if (name !== undefined) local.name = name as string;
        if (initial !== undefined) local.value = initial as string | number | boolean;
      });
    } else extra[key] = value;
  }
  fn.extra = extra;
}

// A thread written block by block, whatever the first block is.
export function compileRawThread(node: RawThreadNode, ctx: Context): EntryBlock[] {
  return compileStatements(node.body, ctx);
}
