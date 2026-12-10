import { referenceKind } from '@entropy/core';
import type { ReferenceKind } from '@entropy/core';
import { entropyNumber, entropyString } from './ident.ts';
import { blocksToLines } from './stmt.ts';
import { exprOf } from './expr.ts';
import { predictRaw } from './predict.ts';
import type { DecompileContext, RawBlock, RawEntity } from './types.ts';

// The general block form (`@entry.type(args) {statements}`) writes any Entry block
// verbatim, in any slot. The decompiler uses it when the normal syntax would not
// compile back to the same block.

const BLOCK_DEFAULTS: Record<string, unknown> = {
  movable: null, deletable: 1, emphasized: false, readOnly: null, copyable: true, assemble: true,
};
const OWN_FIELDS = new Set(['id', 'x', 'y', 'type', 'params', 'statements', 'comment', 'extensions', '_backupParams']);
const PLAIN_TYPE = /^[\p{L}_][\p{L}0-9_]*$/u;

// Key order of a block's fields changes when it is compiled, so the text lists them in a fixed order.
export function metaString(extras: Record<string, unknown>): string {
  return rawString(JSON.stringify(Object.fromEntries(Object.entries(extras).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))));
}

// A quoted raw string: single quotes, the same escapes as normal strings.
export function rawString(value: string): string {
  const json = JSON.stringify(value).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'");
  return `'${json.replace(/[\u2028\u2029]/g, ch => (ch === '\u2028' ? '\\u2028' : '\\u2029'))}'`;
}

export function rawType(type: string): string {
  return PLAIN_TYPE.test(type) ? `@entry.${type}` : `@entry.${entropyString(type)}`;
}

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

// A parameter that is not a block.
export function rawField(value: unknown): string {
  if (value === null || value === undefined) return '@null';
  if (typeof value === 'string') return rawString(value);
  if (typeof value === 'boolean') return `@field(${value})`;
  if (typeof value === 'number' && Number.isFinite(value) && PLAIN_NUMBER.test(String(value))) return `@field(${value})`;
  return `@json(${rawString(JSON.stringify(value) ?? 'null')})`;
}

// Names the compiler cannot resolve from here (another object's variable, a missing function local)
// make the block unwritable in the normal syntax, and the compiler would stop on them.
export function mustBeRaw(block: RawBlock, ctx: DecompileContext): boolean {
  // The normal syntax has no place for the arguments a function call had before its function changed.
  if (Array.isArray(block._backupParams)) return true;
  if (ctx.predict && predictRaw(block, ctx)) return true;
  const type = String(block.type ?? '');
  const params = Array.isArray(block.params) ? block.params : [];
  for (let index = 0; index < params.length; index += 1) {
    const param = params[index];
    if (typeof param !== 'string') continue;
    const kind = referenceKind(type, index);
    if (kind === 'variable' || kind === 'list') {
      const info = ctx.varsById.get(param);
      const owner = ctx.inFunction ? ctx.functionOwnerId : ctx.objectId;
      if (info && info.objectId && info.objectId !== owner) return true;
    } else if (kind === 'funcLocal') {
      if (ctx.funcLocalsById.get(ctx.functionId ?? '')?.get(param) === undefined) return true;
    }
  }
  return false;
}

export function isBlockValue(value: unknown): value is RawBlock {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof (value as RawBlock).type === 'string';
}

// Flags and unknown fields Entropy's blocks carry beyond type, params and statements.
export function blockExtras(block: RawBlock, withComment: boolean): Record<string, unknown> {
  const extras: Record<string, unknown> = {};
  for (const key of Object.keys(block)) {
    if (OWN_FIELDS.has(key)) continue;
    if (Object.hasOwn(BLOCK_DEFAULTS, key) && block[key] === BLOCK_DEFAULTS[key]) continue;
    extras[key] = block[key];
  }
  if (Array.isArray(block.extensions) && block.extensions.length) extras.extensions = block.extensions;
  if (withComment && block.comment !== undefined) extras.comment = block.comment;
  return extras;
}

// The name a reference parameter is written with, or null when the ID has no declaration.
function referenceName(kind: ReferenceKind, id: string, ctx: DecompileContext): string | null {
  switch (kind) {
    case 'variable': case 'list': {
      const info = ctx.synthetic.has(id) ? undefined : ctx.varsById.get(id);
      // Another object's local variable cannot be named from here.
      const owner = ctx.inFunction ? ctx.functionOwnerId : ctx.objectId;
      if (!info) return null;
      if (!info.objectId || info.objectId === owner) return info.identifier;
      const other = ctx.objectsById.get(info.objectId);
      return other ? `~${other.identifier}:${info.identifier}` : null;
    }
    case 'message': return ctx.messagesById.has(id) ? ctx.messageName(id) : null;
    case 'scene': return ctx.scenesById.get(id)?.identifier ?? null;
    case 'object': return ctx.objectsById.get(id)?.identifier ?? (/^(self|mouse|wall(_[a-z]+)?)$/.test(id) ? id : null);
    case 'table': return ctx.tablesById.get(id)?.identifier ?? null;
    case 'funcLocal': {
      const own = ctx.funcLocalName(id);
      if (own !== null) return own;
      // A local of another function is named by that function and its place among the locals.
      for (const [owner, locals] of ctx.funcLocalsById) {
        const fn = ctx.functionsById.get(owner);
        const index = [...locals.keys()].indexOf(id);
        if (fn && index >= 0) return `~${fn.name}:${index}`;
      }
      return null;
    }
    case 'picture': case 'sound': {
      // Only the resources of the object the script runs for can be named.
      const owner = ctx.inFunction ? ctx.functionOwnerId : ctx.objectId;
      const resources = owner ? ctx.resourcesByObject.get(owner) : undefined;
      const own = (kind === 'picture' ? resources?.pictures : resources?.sounds)?.get(id)?.identifier;
      if (own !== undefined) return own;
      // Another object's picture or sound is named by that object, as its variables are.
      for (const other of ctx.resourceOwnersById.get(id) ?? []) {
        const info = ctx.resourcesByObject.get(other);
        const name = (kind === 'picture' ? info?.pictures : info?.sounds)?.get(id)?.identifier;
        const object = ctx.objectsById.get(other);
        if (name !== undefined && object) return `~${object.identifier}:${name}`;
      }
      return null;
    }
  }
}

// `'name'` for a declared entity, `'=text'` for the stored text itself.
function referenceParam(kind: ReferenceKind, id: string, ctx: DecompileContext): string {
  const name = referenceName(kind, id, ctx);
  return rawString(name !== null && !name.startsWith('=') ? name : `=${id}`);
}

// A block type that names a function or a function parameter is written with that name.
function typeName(type: string, ctx: DecompileContext): string {
  if (type.startsWith('func_')) {
    const fn = ctx.functionsById.get(type.slice('func_'.length));
    if (fn && !fn.saveKind) return `func:${fn.name}`;
  } else {
    const param = ctx.funcParamName(type);
    if (param) return `param:${param}`;
  }
  return /^[=]|^func:|^param:/.test(type) ? `=${type}` : type;
}

interface RawParts {
  head: string;
  lists: Array<string[] | null>;
}

function rawParts(block: RawBlock, ctx: DecompileContext, read: (child: any) => string): RawParts {
  const type = String(block.type ?? '');
  const argsOf = (params: unknown[]) => params.map((param: unknown, index: number) => {
    if (isBlockValue(param)) return read(param);
    const kind = typeof param === 'string' ? referenceKind(type, index) : null;
    return kind ? referenceParam(kind, param as string, ctx) : rawField(param);
  });
  const args = argsOf(Array.isArray(block.params) ? block.params : []);
  const backup = Array.isArray(block._backupParams) ? ` @backup(${argsOf(block._backupParams).join(', ')})` : '';
  const extras = blockExtras(block, true);
  const meta = backup + (Object.keys(extras).length ? ` @meta ${metaString(extras)}` : '');
  const lists = (Array.isArray(block.statements) ? block.statements : []).map((list: unknown) => (
    Array.isArray(list) ? blocksToLines(list as RawBlock[], ctx) : null));
  return { head: `${rawType(typeName(type, ctx))}(${args.join(', ')})${meta}`, lists };
}

// Hat blocks have no statement form, so inside a general-form thread they stay blocks.
const HAT_TYPES = new Set([
  'when_run_button_click', 'when_scene_start', 'when_some_key_pressed', 'when_object_click',
  'when_object_click_canceled', 'when_message_cast', 'when_clone_start',
]);

export function positionLine(thread: RawBlock[], ctx: DecompileContext): string[] {
  const position = ctx.threadPositions.get(thread);
  return position ? [`@at ${entropyNumber(position.x)} ${entropyNumber(position.y)}`] : [];
}

// `@at x y` and `@thread { ... }`: a script written block by block, whatever its first block is.
export function threadLines(thread: RawBlock[], ctx: DecompileContext): string[] {
  const at = positionLine(thread, ctx);
  for (const block of thread) if (block && HAT_TYPES.has(block.type ?? '')) ctx.rawBlocks.add(block);
  if (!thread.length) return [...at, '@thread { }'];
  const body = blocksToLines(thread, ctx).map(line => (line === '' ? line : `  ${line}`));
  return [...at, '@thread {', ...body, '}'];
}

// A block and everything under it in the general form.
export function rawWhole(block: RawBlock, ctx: DecompileContext): string {
  return rawExpression(block, ctx, child => rawWhole(child, ctx));
}

export function anyMarked(block: unknown, marked: Set<RawBlock>): boolean {
  if (!isBlockValue(block)) return false;
  if (marked.has(block)) return true;
  return (Array.isArray(block.params) ? block.params : []).some((param: unknown) => anyMarked(param, marked))
    || (Array.isArray(block._backupParams) && block._backupParams.some((param: unknown) => anyMarked(param, marked)));
}

// Every flag of a function definition block, since the compiler's own defaults differ from Entry's.
export function createExtras(block: RawBlock): Record<string, unknown> {
  const extras = blockExtras(block, false);
  for (const key of ['movable', 'deletable', 'emphasized', 'readOnly', 'copyable', 'assemble']) {
    extras[key] = Object.hasOwn(block, key) ? block[key] : BLOCK_DEFAULTS[key];
  }
  // Parameters after the label fields, when they are not the usual ones.
  const params = Array.isArray(block.params) ? block.params.slice(1) : [];
  const isValue = block.type === 'function_create_value';
  const usual = isValue ? params.length === 3 && params[0] === null && params[1] === null : params.length === 1 && params[0] === null;
  // The return expression of a value function is written as `return`; other stray blocks stay as JSON.
  if (!usual) extras.params = params.map((param, index) => (isValue && index === 2 ? null : param));
  return extras;
}

// The function entry's own fields: everything but its id and code.
export function entityExtras(entity: RawEntity): Record<string, unknown> {
  const extras: Record<string, unknown> = {};
  for (const key of Object.keys(entity)) {
    if (key === 'id' || key === 'content') continue;
    // Local variable IDs are made again on every build; names and starting values are what carry over.
    extras[key] = key === 'localVariables' && Array.isArray(entity[key])
      ? entity[key].map((local: RawEntity) => ({ name: local.name, value: local.value })) : entity[key];
  }
  return extras;
}

// `head {first list} {second list}`; long lists open on the head's line and close on their own.
function layout(head: string, lists: Array<string[] | null>): string[] {
  const out: string[] = [];
  let current = head;
  for (const list of lists) {
    if (list === null) current += ' { @null }';
    else if (list.length === 0) current += ' { }';
    else {
      out.push(`${current} {`);
      for (const line of list) out.push(line === '' ? line : `  ${line}`);
      current = '}';
    }
  }
  out.push(current);
  return out;
}

// One statement. Notes on the block become # comments above it.
export function rawStatement(block: RawBlock, ctx: DecompileContext): string[] {
  const { head, lists } = rawParts(block, ctx, child => exprOf(child, ctx));
  return layout(head, lists).flatMap(line => line.split('\n'));
}

// A value or condition. Statement lists make it span several lines.
export function rawExpression(block: RawBlock, ctx: DecompileContext, read: (child: any) => string): string {
  const { head, lists } = rawParts(block, ctx, read);
  return layout(head, lists).join('\n');
}

