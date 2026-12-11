import { referenceKind } from '@entropy/core';
import type { ReferenceKind } from '@entropy/core';
import { BLOCK_PARAM_COUNTS } from '../../compiler/src/block-params.ts';
import { isExactNumber, ownsResource, resourceInfo } from './ident.ts';
import { BLOCK_SLOTS } from './block-slots.ts';
import { carriedTrick } from './stmt.ts';
import { isAutoParamName } from '@entropy/core';
import type { DecompileContext, FunctionInfo, RawBlock, RawEntity } from './types.ts';

// Whether the normal syntax would give this block back unchanged, decided from the block alone.
// The rules follow what the compiler makes of the text the decompiler writes; the exact check
// (`exact: 'verify'`, used by `check` and the tests) confirms them against the whole project.

const HEX = /^#[0-9a-fA-F]{6}$/;

// Parameter counts of blocks the compiler writes that BLOCK_PARAM_COUNTS does not list.
const EXTRA_COUNTS: Record<string, number> = {
  get_value_from_table: 4, get_value_from_cell: 3, calc_values_from_table: 4, set_value_from_table: 5,
  get_table_count: 3, get_value_v_lookup: 5,
};

// Statements whose color slot takes a literal color as plain text; the compiler never writes a block there.
const COLOR_STATEMENTS = new Set(['set_color', 'set_fill_color', 'text_change_font_color', 'text_change_bg_color']);
const TEXT_BOX_STATEMENTS = new Set([
  'text_write', 'text_append', 'text_prepend', 'text_flush', 'text_change_font', 'text_change_font_color',
  'text_change_bg_color', 'text_change_effect',
]);
const LITERAL_BLOCKS = new Set(['number', 'text', 'color', 'text_color']);

function isBlock(value: unknown): value is RawBlock {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof (value as RawBlock).type === 'string';
}

const RESOURCE_SLOTS: Record<string, number> = {
  change_to_some_shape: 0, play_bgm: 0, get_sound_duration: 1,
  sound_something_with_block: 0, sound_something_wait_with_block: 0,
  sound_something_second_with_block: 0, sound_something_second_wait_with_block: 0,
  sound_from_to: 0, sound_from_to_and_wait: 0,
};

function slotKind(type: string): 'picture' | 'sound' {
  return type === 'change_to_some_shape' ? 'picture' : 'sound';
}

// A picture or sound slot is written as the resource's name, as a number, or as an expression. The compiler
// reads a name back as the resource block, a number as a number block, and a plain id string not at all.
function resourceSlotChanges(value: unknown, kind: 'picture' | 'sound', ctx: DecompileContext): boolean {
  const getter = kind === 'picture' ? 'get_pictures' : 'get_sounds';
  if (!isBlock(value)) return value !== null && value !== undefined;
  if (value.type === getter) {
    const id = value.params?.[0];
    if (typeof id !== 'string') return true;
    const byId = kind === 'picture' ? ctx.picturesById : ctx.soundsById;
    if (!byId.has(id)) return true;
    // A global function writes the id itself, which the compiler keeps as plain text.
    if (ctx.inFunction && !ownsResource(ctx, resourceInfo(ctx, id, byId))) return true;
    const owner = ctx.inFunction ? ctx.functionOwnerId : ctx.objectId;
    const info = owner ? ctx.resourcesByObject.get(owner) : undefined;
    return (kind === 'picture' ? info?.pictures : info?.sounds)?.has(id) !== true;
  }
  if (value.type === 'text') {
    const text = value.params?.[0];
    if (typeof text !== 'string') return true;
    if (isExactNumber(text)) return true;
    // A text that is a resource's name would come back as the resource block.
    for (const info of ctx.resourcesByObject.values()) {
      for (const item of (kind === 'picture' ? info.pictures : info.sounds).values()) {
        if (item.identifier === text) return true;
      }
    }
  }
  return false;
}

function resolves(kind: ReferenceKind, id: string, ctx: DecompileContext): boolean {
  switch (kind) {
    case 'variable': case 'list': return ctx.varsById.has(id) && !ctx.synthetic.has(id);
    case 'message': return ctx.messagesById.has(id);
    case 'scene': return ctx.scenesById.has(id);
    case 'object': return ctx.objectsById.has(id) || /^(self|mouse|wall(_[a-z]+)?)$/.test(id);
    case 'table': return ctx.tablesById.has(id);
    case 'funcLocal': return true;
    case 'picture': case 'sound': {
      const owner = ctx.inFunction ? ctx.functionOwnerId : ctx.objectId;
      const resources = owner ? ctx.resourcesByObject.get(owner) : undefined;
      return (kind === 'picture' ? resources?.pictures : resources?.sounds)?.has(id) === true;
    }
  }
}

// Blocks the normal syntax writes as something else: the compiler has no source form that gives them back.
const LOSSY = new Set([
  'set_effect', 'set_entity_effect', 'set_effect_amount', 'change_scale_percent', 'set_scale_percent',
  'get_x_coordinate', 'get_y_coordinate',
]);

// Angle slots: the compiler writes a literal there as an angle block.
const ANGLE_SLOTS: Record<string, number> = {
  rotate_absolute: 0, rotate_relative: 0, direction_absolute: 0, direction_relative: 0,
};

// A block note is written one `#` line per line and read back trimmed; an empty one is not written at all.
function commentChanges(block: RawBlock): boolean {
  const comment = block.comment;
  if (comment === undefined || comment === null || typeof comment !== 'object') return false;
  const value = String(comment.value ?? '');
  if (!value.trim()) return true;
  return value !== value.trimEnd().split(/[\n\r\u2028\u2029]/).map(line => line.trim()).join('\n');
}

export function predictRaw(block: RawBlock, ctx: DecompileContext): boolean {
  const type = String(block.type ?? '');
  if (commentChanges(block)) return true;
  const params = Array.isArray(block.params) ? block.params : [];
  const first = params[0];

  // A function parameter outside its own function reads as an empty slot; inside, the compiler writes a bare
  // block (no params for text, one empty one for truth values).
  if (type.startsWith('stringParam_') || type.startsWith('booleanParam_')) {
    if (!ctx.funcParamName?.(type)) return true;
    return type.startsWith('stringParam_') ? params.length !== 0 : params.length !== 1 || first !== null;
  }

  // The compiler writes the parameter count Entry's block has; anything else comes back changed.
  if (type.startsWith('func_')) {
    const fn = ctx.functionsById.get(type.slice('func_'.length));
    if (fn) {
      const slot = ctx.parents?.get(block);
      const statement = !slot || slot.slot === -1;
      if (statement) {
        if (fn.params.length + 1 !== params.length || (params.length > 0 && params[params.length - 1] !== null) || fn.saveKind === undefined && false) return true;
      } else if (params.length !== fn.params.length) return true;
    }
    // An argument that was never filled in reads as 0 or false, which the compiler writes as a block.
    if (fn && params.slice(0, fn.params.length).some((param: unknown) => param === null || param === undefined)) return true;
  } else {
    const slots = BLOCK_SLOTS[type];
    const expected = EXTRA_COUNTS[type] ?? BLOCK_PARAM_COUNTS[type] ?? slots?.length;
    if (expected !== undefined && params.length !== expected) return true;
    if (slots && slots.length === params.length) {
      for (let index = 0; index < slots.length; index += 1) {
        // Labels and icons hold nothing; the compiler writes null there.
        if (slots[index] === 'I' && params[index] !== null) return true;
      }
    }
  }

  if (LOSSY.has(type)) return true;
  if (type === 'locate' && (first === 'self')) return true;
  if (ANGLE_SLOTS[type] === 0 && isBlock(first) && first.type === 'number') return true;
  if (type === 'angle') {
    const slot = ctx.parents?.get(block);
    if (!slot || ANGLE_SLOTS[String(slot.parent.type)] !== slot.slot) return true;
  }

  // Entry's text box blocks do nothing on a picture object; the decompiler leaves a note instead.
  if (ctx.spriteScripts && TEXT_BOX_STATEMENTS.has(type)) return true;
  // `while true` is written as a forever loop.
  if (type === 'repeat_while_true' && first && typeof first === 'object' && (first as RawBlock).type === 'True' && params[1] === 'while') return true;

  switch (type) {
    // A list index chosen by name is written as a string, which the compiler reads as text.
    case 'options_for_list': return true;
    case 'open_table': if (params[1] !== '0') return true; break;
    case 'open_table_chart': if (typeof params[1] !== 'string' || String(Number(params[1])) !== params[1]) return true; break;
    case 'insert_data_for_test': if (params.length !== 1 || first !== null) return true; break;
  }

  // Slots the normal syntax has no place for: Entry's forever loop has no condition.
  if (type === 'repeat_inf' && first !== null && first !== undefined) return true;

  // A flow block carried in a value slot is written as the statement it stands for, without its parent.
  if (carriedTrick(block)) return true;
  if (type === 'wait_until_true' && isBlock(first) && first.type === 'boolean_not' && isBlock(first.params?.[1])
      && (first.params[1].type === 'continue_repeat' || first.params[1].type === 'stop_repeat')) return true;

  const resource = RESOURCE_SLOTS[type];
  if (resource !== undefined && resourceSlotChanges(params[resource], resource === 1 && type === 'get_sound_duration' ? 'sound' : slotKind(type), ctx)) return true;

  // A name the compiler cannot find again (a deleted variable, signal, scene, object, table or resource) comes
  // back as a new declaration or not at all.
  for (let index = 0; index < params.length; index += 1) {
    const param = params[index];
    if (typeof param !== 'string') continue;
    const kind = referenceKind(type, index);
    if (kind && !resolves(kind, param, ctx)) return true;
  }

  if (COLOR_STATEMENTS.has(type)) {
    if (isBlock(first)) return LITERAL_BLOCKS.has(String(first.type));
    if (typeof first === 'string') return (HEX.test(first) && /[A-F]/.test(first)) || first === 'transparent';
    return false;
  }

  switch (type) {
    // The compiler writes these primitives from a literal, always with a text parameter.
    case 'number': return typeof first !== 'string' || !isExactNumber(first) || HEX.test(first) || first === 'transparent';
    case 'text': return typeof first !== 'string' || (HEX.test(first) && /[A-F]/.test(first));
    case 'angle': return typeof first !== 'string' || !isExactNumber(first);
    case 'color': case 'text_color': return true;
    case 'get_table_fields': return true;
    // Written by the parent's slot as a name; anywhere else it is only the saved id, which reads back as text.
    case 'get_pictures': case 'get_sounds': return true;
    default: return false;
  }
}

// Whether a function's definition block and header come back from `function name(params)` unchanged. The
// compiler writes the function's label, then for each parameter a label of its name (unless Entry would
// name it the same way by itself) and the parameter's own field.
export function predictHeader(create: RawBlock, fn: FunctionInfo): boolean {
  if (predictCreate(create)) return true;
  const expected: Array<{ label: string } | { boolean: boolean }> = [{ label: fn.displayLabel && fn.displayLabel !== fn.name ? fn.displayLabel : fn.name }];
  fn.params.forEach((param, index) => {
    const boolean = param.endsWith('?');
    const name = boolean ? param.slice(0, -1) : param;
    if (!isAutoParamName(name, index)) expected.push({ label: name });
    expected.push({ boolean });
  });
  let node: unknown = create.params?.[0];
  for (const want of expected) {
    if (!isBlock(node) || !Array.isArray(node.params) || node.params.length !== 2) return true;
    if ('label' in want) {
      if (node.type !== 'function_field_label' || node.params[0] !== want.label) return true;
    } else {
      const inner = node.params[0];
      if (node.type !== (want.boolean ? 'function_field_boolean' : 'function_field_string') || !isBlock(inner)) return true;
      const prefix = want.boolean ? 'booleanParam_' : 'stringParam_';
      const count = want.boolean ? 1 : 0;
      const params = Array.isArray(inner.params) ? inner.params : [];
      if (!String(inner.type).startsWith(prefix) || params.length !== count
          || (want.boolean && params[0] !== null)) return true;
    }
    node = node.params[1];
  }
  return node !== null;
}

// The definition block itself: its parameter count is the one the compiler writes.
export function predictCreate(create: RawBlock): boolean {
  if (commentChanges(create)) return true;
  const expected = BLOCK_PARAM_COUNTS[String(create.type)];
  return expected !== undefined && (create.params?.length ?? 0) !== expected;
}

// Whether the function's own fields (kind, use of local variables, their starting values) are what the
// compiler gives a function written as `function name(params)` with `var` lines for its locals.
export function predictEntity(entity: RawEntity, create: RawBlock): boolean {
  const locals = Array.isArray(entity.localVariables) ? entity.localVariables : [];
  if ((entity.useLocalVariables ?? false) !== (locals.length > 0)) return true;
  if ((entity.type ?? 'normal') !== (create.type === 'function_create_value' ? 'value' : 'normal')) return true;
  return locals.some((local: RawEntity) => {
    const value = local?.value;
    if (typeof local?.name !== 'string' || local.name === '') return true;
    return !(typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)));
  });
}
