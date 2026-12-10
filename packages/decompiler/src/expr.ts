import { KEY_CODES, STORE_FLAG_ON, isStoreFlag } from '@entropy/core';
import { isModuleBlock, lookup, entropyNumber, entropyString, entropyLiteral, ownsResource, isExactNumber, resourceInfo } from './ident.ts';
import { isBooleanBlock } from '../../compiler/src/expression.ts';
import { expansionBlock } from '@entropy/core';
import { mustBeRaw, rawExpression } from './raw.ts';
import type { DecompileContext, RawBlock, ResourceInfo } from './types.ts';

// Preserve condition values; an empty Entry slot reads as false.
export function conditionOf(block: any, ctx: DecompileContext): string {
  if (block !== null && block !== undefined) return exprOf(block, ctx);
  lossy(ctx);
  return 'false';
}

export function isJudgement(block: any): boolean {
  // These condition-shaped legacy blocks can return a numeric operand.
  if (block?.type === 'boolean_and' || block?.type === 'boolean_or') return false;
  return isBooleanBlock(block);
}

const REVERSE_COMPARE: Record<string, string> = {
  EQUAL: '==', NOT_EQUAL: '!=', GREATER: '>', LESS: '<', GREATER_OR_EQUAL: '>=', LESS_OR_EQUAL: '<=',
};
const REVERSE_ARITHMETIC: Record<string, string> = { PLUS: '+', MINUS: '-', MULTI: '*', DIVIDE: '/' };
const TABLE_CALCULATION_NAMES: Record<string, string> = {
  SUM: 'sum', AVG: 'average', MAX: 'maximum', MIN: 'minimum',
  STDEV: 'stdev', MEDIAN: 'median',
};
const REVERSE_MATH: Record<string, string> = {
  sin: 'sin', cos: 'cos', tan: 'tan', asin_radian: 'asin', acos_radian: 'acos', atan_radian: 'atan',
  ln: 'ln', log: 'log10', floor: 'floor', ceil: 'ceil', round: 'round', abs: 'abs',
  factorial: 'factorial',
};
// The save manager sets its presence flag to 1.
function isStoreFlagTest(block: RawBlock, ctx: DecompileContext): boolean {
  const params = block.params ?? [];
  if (params[1] !== 'EQUAL') return false;
  const read = params[0] as RawBlock | undefined;
  if (read?.type !== 'get_variable') return false;
  const variable = ctx.varsById.get(String(read.params?.[0] ?? ''));
  if (!isStoreFlag(variable?.source.name)) return false;
  const value = params[2] as RawBlock | undefined;
  const literal = value?.type === 'number' || value?.type === 'text'
    ? value.params?.[0]
    : value;
  return Number(literal) === STORE_FLAG_ON;
}

const REVERSE_PROPERTY_COORD: Record<string, string> = {
  x: 'x', y: 'y', rotation: 'angle', direction: 'way', size: 'size',
  picture_name: 'costume', picture_index: 'costume_number',
};
const REVERSE_OBJECT_COORD: Record<string, string> = { x: 'x', y: 'y', rotation: 'angle', direction: 'way', size: 'size' };
const REVERSE_DATE_UNITS: Record<string, string> = {
  YEAR: 'year', MONTH: 'month', DAY: 'day', HOUR: 'hour', MINUTE: 'minute', SECOND: 'second', DAY_OF_WEEK: 'weekday',
};
const REVERSE_HEX_CHANNEL: Record<string, string> = { r: 'red', g: 'green', b: 'blue' };
const REVERSE_STATE: Record<string, string> = {
  is_clicked: 'mouse_down', is_object_clicked: 'clicked', is_boost_mode: 'boost_mode',
  is_touch_supported: 'touchable', get_user_name: 'user_id', get_nickname: 'nickname',
  get_project_timer_value: 'timer', get_canvas_input_value: 'answer',
};

const REVERSE_KEY_CODE: Record<string, string> = {};
for (const [name, code] of Object.entries(KEY_CODES)) {
  if (!(String(code) in REVERSE_KEY_CODE)) REVERSE_KEY_CODE[String(code)] = name;
}

const EMPTY = '0';

export function colorLiteral(raw: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  if (raw === 'transparent') return 'transparent';
  return entropyString(raw);
}

// Keep missing object IDs in placeholder names so compilation can restore the unresolved target.
export function targetName(ctx: DecompileContext, raw: unknown): string {
  if (raw === 'self' || raw === 'mouse') return raw;
  if (typeof raw === 'string' && raw.startsWith('wall')) return raw;
  const object = ctx.objectsById.get(raw as string);
  if (object) return object.identifier;
  ctx.warn(
    `'${String(raw)}' 을(를) 가리키는 블록이 있지만 그 오브젝트가 작품에 없습니다 — 아이디를 그대로 남겼습니다.`,
  );
  return `_missing_object_${String(raw)}`;
}

// Keep resource IDs in global functions because the calling object is unknown.
function resourceRef(
  ctx: DecompileContext,
  id: string,
  byId: Map<string, ResourceInfo>,
  nameOf: (id: string) => string,
): string {
  if (ctx.inFunction && byId.has(id) && !ownsResource(ctx, resourceInfo(ctx, id, byId))) return entropyString(id);
  return entropyString(nameOf(id));
}

function isParamBlock(type: string): boolean {
  return type.startsWith('stringParam_') || type.startsWith('booleanParam_');
}

// Entry returns 0 for a local ID absent from the running function.
function funcLocal(ctx: DecompileContext, id: string): string | null {
  const name = ctx.funcLocalName(id);
  if (name === null) {
    ctx.notice(
      `'${id}' 은(는) 다른 함수의 지역변수입니다. 엔트리도 이 자리를 0 으로 읽으므로 그렇게 옮겼습니다.`,
    );
  }
  return name;
}

// Event scripts use the owning function's saved local values.
export function externalFuncLocal(ctx: DecompileContext, id: string): { name: string; index: number } | null {
  if (ctx.inFunction) return null;
  for (const [owner, locals] of ctx.funcLocalsById) {
    const localName = locals.get(id);
    const fn = ctx.functionsById.get(owner);
    if (localName === undefined || !fn) continue;
    const index = fn.locals.findIndex(local => local.name === localName);
    if (index >= 0) return { name: fn.name, index };
  }
  return null;
}

class PendingExpression {
  readonly block: RawBlock;
  constructor(block: RawBlock) {
    this.block = block;
  }
}

// Use a stack to read deeply nested value blocks.
// A value that is not a block (an empty slot, a bare number or text) is written as an expression, and the
// compiler makes a block of it. When the rules decide the general form, the block that read it is written
// in full instead.
export class GeneralForm extends Error {
  block: RawBlock;
  constructor(block: RawBlock) {
    super('general form');
    this.block = block;
  }
}

function lossy(ctx: DecompileContext): void {
  if (ctx.predict && ctx.guard !== null && ctx.guard === ctx.currentBlock) throw new GeneralForm(ctx.guard);
}

export function exprOf(block: any, ctx: DecompileContext): string {
  const immediate = immediateExpression(block);
  if (immediate !== null) {
    lossy(ctx);
    return immediate;
  }

  const values = new WeakMap<object, string>();
  const active = new WeakSet<object>();
  const pending: RawBlock[] = [block];
  active.add(block);
  while (pending.length) {
    const current = pending[pending.length - 1]!;
    const read = (child: any): string => {
      const ready = immediateExpression(child);
      if (ready !== null) {
        lossy(ctx);
        return ready;
      }
      if (values.has(child)) return values.get(child)!;
      if (active.has(child)) throw new Error('Entry 값 블록 구조가 자기 자신을 가리킵니다.');
      throw new PendingExpression(child);
    };
    try {
      values.set(current, renderExpression(current, ctx, read));
      active.delete(current);
      pending.pop();
    } catch (error) {
      if (!(error instanceof PendingExpression)) throw error;
      active.add(error.block);
      pending.push(error.block);
    }
  }
  return values.get(block)!;
}

function immediateExpression(block: any): string | null {
  if (block === null || block === undefined) return EMPTY;
  if (typeof block === 'string') return entropyString(block);
  if (typeof block === 'number') return numericValue(block);
  if (typeof block === 'boolean') return block ? 'true' : 'false';
  if (typeof block !== 'object' || !block.type) return EMPTY;
  return null;
}

// Entry number fields return text; arithmetic preserves a raw numeric slot's type.
function numericValue(value: number): string {
  return `(${entropyNumber(value)} * 1)`;
}

function renderExpression(
  block: any,
  ctx: DecompileContext,
  read: (block: any) => string,
): string {
  const previous = ctx.currentBlock, guard = ctx.guard;
  ctx.currentBlock = block;
  ctx.guard = null;
  try {
    // Blocks the normal syntax cannot reproduce are written in the general form.
    if (ctx.rawBlocks.has(block) || mustBeRaw(block, ctx)) return rawExpression(block, ctx, read);
    if (isModuleBlock(block.type)) ctx.usesModules = true;
    ctx.guard = block;
    try {
      return renderValue(block, ctx, read);
    } catch (error) {
      if (!(error instanceof GeneralForm) || error.block !== block) throw error;
      ctx.guard = null;
      return rawExpression(block, ctx, read);
    }
  }
  finally { ctx.currentBlock = previous; ctx.guard = guard; }
}

function renderValue(block: any, ctx: DecompileContext, read: (block: any) => string): string {

  const p = block.params ?? [];
  const at = (i: number) => p[i];
  const condition = (value: any) => {
    if (value !== null && value !== undefined) return read(value);
    lossy(ctx);
    return 'false';
  };
  const raw = () => rawExpression(block, ctx, read);

  const classifier = /^(get_predict|is_result)_([1-6])$/.exec(String(block.type));
  if (classifier) {
    const count = Number(classifier[2]);
    const inputs = Array.from({ length: count }, (_, i) => read(at(i * 2 + 1)));
    if (classifier[1] === 'is_result') {
      const field = at(count * 2);
      if (field == null || !['string', 'number', 'boolean'].includes(typeof field)) return raw();
      inputs.push(entropyLiteral(field));
    }
    return `${classifier[1] === 'is_result' ? 'ai_predict_is' : 'ai_predict_class'}(${inputs.join(', ')})`;
  }

  const logistic = /^get_logistic_regression_probability_([1-6])$/.exec(String(block.type));
  if (logistic) {
    const count = Number(logistic[1]);
    const inputs = Array.from({ length: count }, (_, i) => read(at(i * 2 + 1)));
    const field = at(count * 2);
    if (field == null || !['string', 'number', 'boolean'].includes(typeof field)) return raw();
    inputs.push(entropyLiteral(field));
    return `ai_logistic_probability(${inputs.join(', ')})`;
  }

  const cluster = /^get_cluster_centriod_index_([1-6])$/.exec(String(block.type));
  if (cluster) {
    const inputs = Array.from({ length: Number(cluster[1]) }, (_, i) => read(at(i * 2 + 1)));
    return `ai_cluster(${inputs.join(', ')})`;
  }

  const regression = /^get_regression_predict_([1-6])$/.exec(String(block.type));
  if (regression) {
    const inputs = Array.from({ length: Number(regression[1]) }, (_, i) => read(at(i * 2 + 1)));
    return `ai_regression(${inputs.join(', ')})`;
  }

  const numberAi = /^(get_number_learning_predict|get_number_learning_predict_param|is_number_learning_group)_([1-6])$/.exec(String(block.type));
  if (numberAi) {
    const count = Number(numberAi[2]);
    const mode = numberAi[1] === 'get_number_learning_predict' ? 'ai_number_class' : numberAi[1] === 'is_number_learning_group' ? 'ai_number_group' : 'ai_number_value';
    const args = Array.from({ length: count }, (_, index) => read(at(index * 2 + 1)));
    const extras = mode === 'ai_number_class' ? 0 : mode === 'ai_number_group' ? 1 : 2;
    for (let i = 0; i < extras; i++) {
      const field = at(count * 2 + i);
      args.push(field == null ? '""' : typeof field === 'object' ? read(field) : entropyLiteral(field));
    }
    return `${mode}(${args.join(', ')})`;
  }

  switch (block.type) {
    case 'get_result_info': {
      const field = at(0);
      if (field == null || !['string', 'number', 'boolean'].includes(typeof field)) return raw();
      return `ai_train_info(${entropyLiteral(field)})`;
    }
    case 'get_regression_accuracy': return 'ai_regression_accuracy()';
    case 'message_cast':
    case 'message_cast_wait': {
      const type = entropyString(block.type);
      const id = at(0);
      if (id == null) return `entry_value(${type})`;
      if (typeof id !== 'string') return raw();
      if (id !== 'null' && ctx.messagesById.has(id)) {
        return `entry_value(${type}, ${entropyString(ctx.messageName(id))})`;
      }
      return `entry_value(${type}, ${entropyString(id)}, "id")`;
    }
    // Preserve literal text such as leading zeros instead of converting it to a number.
    case 'number': case 'text': {
      if (typeof at(0) === 'number') return numericValue(at(0));
      if (typeof at(0) === 'boolean') return at(0) ? 'true' : 'false';
      const raw = String(at(0) ?? '');
      // A text block stays a text block, even when its text looks like a number.
      if (block.type === 'text') {
        if (raw === 'transparent') return 'transparent';
        if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
        return entropyString(raw);
      }
      // Color literals compile to text blocks, so a number block holding one needs the general form.
      if (raw === 'transparent' || /^#[0-9a-fA-F]{6}$/.test(raw)) return rawExpression(block, ctx, read);
      return isExactNumber(raw) ? raw : entropyString(raw);
    }
    case 'angle': return entropyNumber(Number(at(0)) || 0);

    case 'get_variable': return ctx.varName(at(0));
    case 'get_func_variable': {
      const external = externalFuncLocal(ctx, String(at(0) ?? ''));
      return external ? `entry_value("get_func_variable", ${entropyString(external.name)}, ${external.index})`
        : funcLocal(ctx, at(0)) ?? '0';
    }

    case 'coordinate_object': {
      const target = at(1);
      const coordinate = lookup(REVERSE_PROPERTY_COORD, at(3)) ?? lookup(REVERSE_OBJECT_COORD, at(3));
      if (!coordinate) return raw();
      if (target === 'self' || target === null) return coordinate;
      return `${coordinate}(${entropyString(targetName(ctx, target))})`;
    }
    case 'get_x_coordinate': return 'x';
    case 'get_y_coordinate': return 'y';
    // Legacy blocks coerce their operands and use JavaScript arithmetic. Modern
    // operators use BigNumber, and PLUS can concatenate nonnumeric values.
    case 'calc_mod': case 'calc_share': case 'calc_plus': case 'calc_minus':
    case 'calc_times': case 'calc_divide':
      return `entry_value(${entropyString(block.type)}, ${read(at(0))}, ${read(at(2))})`;
    // Legacy equality compares strings; ordering parses both values as numbers.
    case 'boolean_equal': case 'boolean_bigger': case 'boolean_smaller':
      return `entry_value(${entropyString(block.type)}, ${read(at(0))}, ${read(at(2))})`;
    // Entry resolves FIRST, LAST, and RANDOM in list index slots.
    case 'options_for_list': {
      const option = at(0);
      if (option == null) return '"FIRST"';
      if (typeof option === 'string') return entropyString(option);
      if (typeof option === 'number' || typeof option === 'boolean') {
        return `entry_value("options_for_list", ${entropyLiteral(option)})`;
      }
      return raw();
    }

    case 'coordinate_mouse': {
      const coordinate = lookup(REVERSE_OBJECT_COORD, at(1));
      return coordinate ? `${coordinate}(${entropyString('mouse')})` : raw();
    }

    case 'calc_basic': {
      const op = lookup(REVERSE_ARITHMETIC, at(1));
      if (!op) return raw();
      return `(${read(at(0))} ${op} ${read(at(2))})`;
    }
    case 'quotient_and_mod': {
      const op = at(5) === 'MOD' ? '%' : '//';
      return `(${read(at(1))} ${op} ${read(at(3))})`;
    }
    case 'calc_rand': return `random(${read(at(1))}, ${read(at(3))})`;
    case 'calc_operation': {
      const op = at(3);
      if (op === 'square') return `(${read(at(1))} ** 2)`;
      if (op === 'root') return `(${read(at(1))} ** 0.5)`;
      if (op === 'unnatural') return `fraction(${read(at(1))})`;
      const fn = lookup(REVERSE_MATH, op);
      if (fn) return `${fn}(${read(at(1))})`;
      if (op == null) return `entry_value("calc_operation", ${read(at(1))})`;
      if (typeof op === 'string' || typeof op === 'number' || typeof op === 'boolean') {
        return `entry_value("calc_operation", ${read(at(1))}, ${entropyLiteral(op)})`;
      }
      return raw();
    }

    case 'boolean_basic_operator': {
      const op = lookup(REVERSE_COMPARE, at(1));
      if (!op) return raw();
      if (isStoreFlagTest(block, ctx)) return 'can_save';
      return `(${read(at(0))} ${op} ${read(at(2))})`;
    }
    case 'boolean_and_or': {
      // Entry applies Boolean here, so an empty side is false.
      const side = (i: number) => at(i) == null ? 'false' : read(at(i));
      return `(${side(0)} ${at(1) === 'AND' ? 'and' : 'or'} ${side(2)})`;
    }
    // Unlike boolean_and_or, these use getBooleanValue and may return numbers.
    case 'boolean_and': case 'boolean_or':
      return `entry_value(${entropyString(block.type)}, ${condition(at(0))}, ${condition(at(2))})`;
    case 'boolean_not': {
      // Keep the Boolean cast when removing paired not blocks.
      let value = at(1);
      let negate = true;
      const seen = new Set<RawBlock>([block]);
      while (value?.type === 'boolean_not') {
        if (seen.has(value)) throw new Error('Entry 값 블록 구조가 자기 자신을 가리킵니다.');
        seen.add(value);
        value = value.params?.[1];
        negate = !negate;
      }
      const inner = condition(value);
      if (negate) return `not (${inner})`;
      return value == null || isJudgement(value) ? inner : `not (not (${inner}))`;
    }
    case 'True': return 'true';
    case 'False': return 'false';
    // Keep judgement expressions directly because Entropy value slots accept them.
    case 'get_boolean_value': return `boolean_value(${condition(at(0))})`;
    case 'is_clicked': case 'is_object_clicked': case 'is_boost_mode':
    case 'is_touch_supported': case 'get_user_name': case 'get_nickname':
    case 'get_project_timer_value': case 'get_canvas_input_value':
      return REVERSE_STATE[block.type];
    case 'get_sound_volume': return 'sound_volume';
    case 'model_is_trained': return 'ai_is_trained()';
    case 'get_cluster_centriod_count': return 'ai_cluster_count()';
    case 'get_cluster_centriod_value': return `ai_cluster_centroid(${read(at(0))}, ${entropyLiteral(at(1) ?? 0)})`;
    case 'set_func_variable': {
      const external = externalFuncLocal(ctx, String(at(0) ?? ''));
      if (external) return `entry_value("set_func_variable", ${entropyString(external.name)}, ${external.index}, ${read(at(1))})`;
      const name = ctx.funcLocalName(String(at(0) ?? ''));
      return name === null ? `entry_value("set_func_variable", ${entropyString(String(at(0) ?? ''))}, ${read(at(1))})`
        : `set_local_value(${name}, ${read(at(1))})`;
    }
    case 'speech_to_text_get_value': return 'voice_text';
    case 'check_microphone': return 'microphone_available()';
    case 'get_microphone_volume': return 'microphone_volume()';
    case 'test_result': return 'ai_class()';
    case 'is_group': return `ai_is_group(${at(0) == null ? '0' : typeof at(0) === 'object' ? read(at(0)) : entropyLiteral(at(0))})`;
    case 'accuracy_of_result': return `ai_probability(${at(0) == null ? '0' : typeof at(0) === 'object' ? read(at(0)) : entropyLiteral(at(0))})`;
    case 'get_sound_speed': return 'sound_speed';
    case 'get_block_count': {
      const target = at(0);
      if (!target || target === 'all') return 'block_count';
      return `block_count(${entropyString(targetName(ctx, target))})`;
    }
    case 'is_press_some_key': {
      // Keep unnamed key codes as numbers.
      const code = String(at(0) ?? '').trim();
      const key = lookup(REVERSE_KEY_CODE, code) ?? (/^[0-9]{1,3}$/.test(code) ? code : null);
      return key ? `key_down(${entropyString(key)})` : raw();
    }
    case 'reach_something': return `touching(${entropyString(targetName(ctx, at(1)))})`;
    case 'distance_something': return `distance(${entropyString(targetName(ctx, at(1)))})`;
    case 'is_current_device_type': return `(device == ${entropyString(at(0))})`;
    case 'is_type': {
      const field = at(2);
      const name = lookup({ number: 'is_number', en: 'is_english', ko: 'is_korean' }, field);
      if (name) return `${name}(${read(at(0))})`;
      if (field == null) return `entry_value("is_type", ${read(at(0))})`;
      // A literal-looking child must remain a block in this dropdown slot.
      const choice = typeof field === 'object'
        ? ['text', 'number', 'angle', 'True', 'False'].includes(field.type) ? `join(${read(field)}, "")` : read(field)
        : entropyLiteral(field);
      return `entry_value("is_type", ${read(at(0))}, ${choice})`;
    }

    case 'value_of_index_from_list': {
      const list = ctx.varName(at(1));
      return `${list}[${read(at(3))}]`;
    }
    case 'char_at': {
      const index = read(at(3));
      const target = read(at(1));
      // Unary operators need grouping; other expressions already form one primary.
      const primary = target.startsWith('not ') || target.startsWith('-') ? `(${target})` : target;
      return `${primary}[${index}]`;
    }
    case 'length_of_list': return `length(${ctx.varName(at(1))})`;
    case 'length_of_string': return `length(${read(at(1))})`;
    case 'is_included_in_list': return `contains(${ctx.varName(at(1))}, ${read(at(3))})`;
    case 'combine_something': return `join(${read(at(1))}, ${read(at(3))})`;
    case 'substring': return `slice(${read(at(1))}, ${read(at(3))}, ${read(at(5))})`;
    case 'count_match_string': return `count(${read(at(0))}, ${read(at(2))})`;
    case 'index_of_string': return `index_of(${read(at(1))}, ${read(at(3))})`;
    case 'replace_string': return `replace(${read(at(1))}, ${read(at(3))}, ${read(at(5))})`;
    case 'reverse_of_string': return `reverse(${read(at(1))})`;
    case 'change_string_case': {
      const mode = at(3);
      if (mode === 'toUpperCase' || mode === 'toLowerCase') return `${mode === 'toUpperCase' ? 'uppercase' : 'lowercase'}(${read(at(1))})`;
      if (mode == null) return `entry_value("change_string_case", ${read(at(1))})`;
      if (typeof mode === 'string' || typeof mode === 'number' || typeof mode === 'boolean') {
        return `entry_value("change_string_case", ${read(at(1))}, ${entropyLiteral(mode)})`;
      }
      return raw();
    }
    case 'get_date': {
      const field = at(1);
      const unit = lookup(REVERSE_DATE_UNITS, field);
      if (unit) return `now(${entropyString(unit)})`;
      if (field == null) return 'entry_value("get_date")';
      const choice = typeof field === 'object'
        ? ['text', 'number', 'angle', 'True', 'False'].includes(field.type) ? `join(${read(field)}, "")` : read(field)
        : entropyLiteral(field);
      return `entry_value("get_date", ${choice})`;
    }
    case 'change_rgb_to_hex': return `to_hex(${read(at(0))}, ${read(at(1))}, ${read(at(2))})`;
    case 'change_hex_to_rgb': {
      const field = at(1);
      const channel = lookup(REVERSE_HEX_CHANNEL, field);
      if (channel) return `from_hex(${read(at(0))}, ${channel})`;
      if (field == null) return `entry_value("change_hex_to_rgb", ${read(at(0))})`;
      const value = typeof field === 'object'
        ? ['text', 'number', 'angle', 'True', 'False'].includes(field.type) ? `join(${read(field)}, "")` : read(field)
        : entropyLiteral(field);
      return `entry_value("change_hex_to_rgb", ${read(at(0))}, ${value})`;
    }
    case 'get_translated_string': {
      const source = at(0), target = at(2);
      if (typeof source === 'string' && typeof target === 'string') {
        return `get_translated_string(${entropyString(source)}, ${read(at(1))}, ${entropyString(target)})`;
      }
      const savedField = (value: any) => value == null ? 'entry_field()'
        : typeof value === 'object' ? `entry_field(${read(value)})` : entropyLiteral(value);
      return `entry_value("get_translated_string", ${read(at(1))}, ${savedField(source)}, ${savedField(target)})`;
    }
    case 'text_read': return `text_content(${entropyString(targetName(ctx, at(0)))})`;

    case 'get_table_count': {
      const table = ctx.tableName(at(0));
      const property = at(1);
      if (property === 'ROW' || property === 'COL') {
        return `${property === 'COL' ? 'column_count' : 'row_count'}(${table})`;
      }
      if (property == null) return `entry_value("get_table_count", ${table})`;
      const value = typeof property === 'object' ? read(property) : entropyLiteral(property);
      return `entry_value("get_table_count", ${table}, ${value})`;
    }
    case 'get_value_from_table':
      return `${ctx.tableName(at(0))}[${read(at(1))}, ${read(at(2))}]`;
    case 'get_value_from_cell':
      return `${ctx.tableName(at(0))}[${read(at(1))}]`;
    // Entry stores one-based column numbers even when the dropdown displays names.
    case 'get_table_fields': {
      const value = String(at(0) ?? '');
      return isExactNumber(value) ? value : entropyLiteral(at(0));
    }
    case 'get_value_from_last_row':
      return `last_row(${ctx.tableName(at(0))}, ${read(at(1))})`;
    case 'calc_values_from_table': {
      const option = at(2);
      const calc = typeof option === 'string' ? lookup(TABLE_CALCULATION_NAMES, option) : undefined;
      const table = ctx.tableName(at(0));
      const column = read(at(1));
      if (calc) return `${calc}(${table}, ${column})`;
      if (option == null) return `entry_value("calc_values_from_table", ${table}, ${column})`;
      // Keep a block in the field slot even if its expression decompiles as a literal.
      const value = typeof option === 'object' ? `join(${read(option)}, "")` : entropyLiteral(option);
      return `entry_value("calc_values_from_table", ${table}, ${column}, ${value})`;
    }
    case 'get_coefficient':
      return `correlation(${ctx.tableName(at(0))}, ${read(at(1))}, ${read(at(2))})`;
    case 'get_value_v_lookup':
      return `lookup(${ctx.tableName(at(0))}, ${read(at(1))}, `
        + `${read(at(2))}, ${read(at(3))})`;

    // General value slots return the saved ID, not the resource's display name.
    case 'get_pictures': case 'get_sounds': return entropyString(at(0) ?? '');
    case 'get_sound_duration': {
      const sound = at(1);
      if (sound && typeof sound === 'object') return `entry_value("get_sound_duration", join(${read(sound)}, ""))`;
      return `sound_duration(${resourceRef(ctx, sound, ctx.soundsById, ctx.soundName)})`;
    }
    // Both primitive color pickers hold a plain hex string.
    case 'color': case 'text_color': return colorLiteral(String(at(0) ?? ''));

    default: {
      const expansion = expansionBlock(block.type);
      if (expansion) {
        const args = expansion.slots.map((slot, i) => (slot === 'value'
          ? read(at(i))
          : entropyString(String(at(i) ?? ''))));
        return `${block.type}(${args.join(', ')})`;
      }

      const paramName = ctx.funcParamName?.(block.type);
      if (paramName) return paramName;
      // Entry treats another function's parameter as an empty slot.
      if (isParamBlock(block.type)) {
        ctx.notice(
          `'${block.type}' 은(는) 다른 함수의 매개변수입니다. 엔트리도 이 자리를 빈 값으로 읽으므로 그렇게 옮겼습니다.`,
        );
        return block.type.startsWith('booleanParam_') ? 'false' : EMPTY;
      }

      if (block.type.startsWith('func_')) {
        const fn = ctx.functionsById.get(block.type.slice('func_'.length));
        if (fn) {
          const args = p.filter((_: unknown, i: number) => i < fn.params.length)
            .map((param: unknown) => read(param));
          return `${fn.name}(${args.join(', ')})`;
        }
      }
      return raw();
    }
  }
}
