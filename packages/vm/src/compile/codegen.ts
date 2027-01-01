// Compile blocks once into generators; yield only where Entry gives up the frame.
import { mulNum, subNum } from '@entropy/core/entry-values';
import { functionLabel } from '../runtime/save.ts';
import { saveFunctionKind } from '@entropy/core';
import { isBlock, parseScript, findFunctionDefine, functionBody, collectParams, type RawBlock, type FunctionEntry } from './blocks.ts';
import { blockCounts } from './block-count.ts';
import { isNumber } from '../runtime/cast.ts';
export type { RawBlock, FunctionEntry } from './blocks.ts';
import type { GeneratedTrace } from '../runtime/diagnostics.ts';
import { expansionBlock } from '@entropy/core';
import { blockShape } from './block-shapes.ts';

let nextSourceId = 0;

export interface CompileInput {
  liveEditing?: boolean;
  clusterTraining?: boolean;
  numberTraining?: boolean;
  decisionTreeTraining?: boolean;
  regressionTraining?: boolean;
  logisticTraining?: boolean;
  svmTraining?: boolean;
  objects: Array<{ id: string; scene?: string; script: string | RawBlock[][] }>;
  // sharedList marks lists no object owns; generated code then reads them without an entity lookup.
  variables: Array<{ id: string; variableType?: string; sharedList?: boolean; realtime?: boolean }>;
  functions: FunctionEntry[];
  scenes: Array<{ id: string }>;
  messages: Array<{ id: string }>;
  tables: Array<{ id: string }>;
}

export interface ScriptPlan {
  targetIndex: number;
  event: string;
  filter: string | null;
  filterValues?: string[];
  blockId: string;
  index: number;
}

export interface CompiledProgram {
  source: string;
  plans: ScriptPlan[];
  unknown: Map<string, number>;
  // Null means the project may read any key.
  keys: Set<number> | null;
  trace: GeneratedTrace;
}

const HATS: Record<string, string> = {
  when_run_button_click: 'start',
  when_some_key_pressed: 'keyPress',
  mouse_clicked: 'mouse_clicked',
  mouse_click_cancled: 'mouse_click_cancled',
  when_object_click: 'when_object_click',
  when_object_click_canceled: 'when_object_click_canceled',
  when_message_cast: 'when_message_cast',
  when_scene_start: 'when_scene_start',
  when_clone_start: 'when_clone_start',
};

const HAT_FILTER: Record<string, number> = {
  when_some_key_pressed: 1,
  when_message_cast: 1,
};

const RESERVED_PARAM = /^(string|boolean)Param_/;
const INPUT_CONTROL = new Set(['_if', 'if_else', 'repeat_basic', 'repeat_while_true', 'wait_until_true']);

// Entry has no spin limit; this guard yields only as a last resort to keep the runner stoppable.
const SPIN_LIMIT = 10_000_000;

// Use a fixed depth limit because VM calls use frame stacks rather than Entry's JS stack.
const CALL_DEPTH_LIMIT = 100_000;
// How deep plain calls may nest on the JS stack.
const DIRECT_CALL_DEPTH = 256;
const NUMBER_LITERAL = /^\(?-?\d+(?:\.\d+)?\)?$/;

type Kind = 'num' | 'str' | 'bool' | 'any';

interface Value {
  code: string;
  kind: Kind;
  constant?: string | number | boolean;
}

const NULL_VALUE: Value = { code: 'undefined', kind: 'any' };

function literal(value: unknown): string {
  // Escape work text so it cannot impersonate generated block markers, and escape line separators,
  // which engines disagree on counting as lines when they report error positions.
  return JSON.stringify(value === undefined ? null : value).replaceAll('/*@entropy:', '/\\u002a@entropy:')
    .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

// Treat values that cannot convert to strings as empty so malformed data cannot abort compilation.
function text(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return '';
  }
  try {
    return String(value);
  } catch {
    return '';
  }
}

// Numeric conversion can throw on the same malformed values as text conversion.
function number(value: unknown): number {
  try {
    return Number(value);
  } catch {
    return NaN;
  }
}

// Ignore inherited table keys so project text cannot inject prototype values into generated code.
function pick<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

// Sanitize block types before generated comments so project data cannot inject JavaScript.
function comment(type: string): string {
  return `/* ${String(type).replace(/[^\w.-]+/g, ' ').slice(0, 60)} */`;
}

// What Entry's `breakLoop` and `continueLoop` return, which a value slot then holds.
const LOOP_CONTROLS: Record<string, number> = { stop_repeat: 3, continue_repeat: 2 };

function controlValue(param: unknown): number | undefined {
  return isBlock(param) ? pick(LOOP_CONTROLS, param.type) : undefined;
}

// Entry keeps a block found in a dropdown as plain data and never runs it.
function isSlot(block: RawBlock, at: number): boolean {
  return blockShape(block.type)?.slots.includes(at) ?? true;
}

function holdsControl(block: RawBlock): boolean {
  return (block.params ?? []).some((param, at) => isBlock(param) && isSlot(block, at) &&
    (controlValue(param) !== undefined || holdsControl(param)));
}

// Blocks a value slot only starts: they wait, or steer the script around them.
const UNPARKABLE = new Set([
  'wait_second', 'wait_until_true', 'dialog_time', 'move_xy_time', 'locate_xy_time', 'locate_object_time',
  'rotate_by_time', 'direction_relative_duration', 'message_cast_wait', 'ask_and_wait',
  'sound_something_wait_with_block', 'sound_something_second_wait_with_block', 'sound_from_to_and_wait',
  'read_text_wait_with_block', 'stop_repeat', 'continue_repeat', 'stop_object', 'restart_project', 'stop_run',
]);

// Keep carriers with other effects because Entry evaluates all input slots.
function inertValue(param: unknown): boolean {
  if (!isBlock(param)) return true;
  if ((param.statements?.length ?? 0) > 0) return false;
  if (param.type.startsWith('func_') || param.type === 'set_func_variable' || param.type === 'calc_rand' ||
      param.type === 'message_cast' || param.type === 'message_cast_wait') return false;
  if (param.type === 'function_field_string' || param.type === 'function_field_boolean') {
    return false;
  }
  return (param.params ?? []).every(inertValue);
}

// The result of arithmetic on two typed numbers, which works use to turn text into a number.
function folded(operate: (a: number, b: number) => number, left: string, right: string): string | null {
  if (!NUMBER_LITERAL.test(left) || !NUMBER_LITERAL.test(right)) return null;
  const result = operate(Number(left.replace(/[()]/g, '')), Number(right.replace(/[()]/g, '')));
  if (!Number.isFinite(result) || Object.is(result, -0)) return null;
  return result < 0 ? `(${result})` : String(result);
}

export class Codegen {
  readonly trace: GeneratedTrace = { sourceId: `entropy-generated-${++nextSourceId}.js`, sites: [] };
  private readonly traceBlocks: RawBlock[] = [];
  private readonly input: CompileInput;
  private readonly varIndex = new Map<string, number>();
  private readonly targetIndex = new Map<string, number>();
  private readonly funcIndex = new Map<string, number>();
  private readonly definitions = new Map<FunctionEntry, RawBlock[] | null>();
  private readonly tableIndex = new Map<string, number>();
  private readonly localVarIds = new Set<string>();
  private readonly plans: ScriptPlan[] = [];
  private readonly bodies: string[] = [];
  private readonly functionSources: string[] = [];
  private readonly liveBlocks = new Map<string, string>();
  private readonly liveSequences = new Map<string, string[]>();
  private readonly liveChecks = new Map<string, string>();
  private readonly liveTypes = new Map<string, string>();
  readonly unknown = new Map<string, number>();
  private needsBlockCounts = false;
  private compiledBlocks = 0;
  private keys: Set<number> | null = new Set();

  private paramSlots: Map<string, number> | null = null;
  // Declared locals of the function being compiled, as JS bindings. Live code keeps them in an object.
  private localNames: Map<string, string> | null = null;
  // Functions that never yield run as plain calls instead of thread frames. The number is how many
  // such calls nest inside; the limit bounds the JS stack.
  private readonly direct = new Map<number, number>();
  private readonly directSources = new Map<number, string>();
  private callees: Set<number> | null = null;
  // Functions that always recurse without end, which works call to overflow the stack on purpose.
  private readonly endless = new Set<string>();
  // The script being compiled calls one: a block that fails right after is skipped, not fatal.
  private guarded = false;
  private loopDepth = 0;
  // Inside an `if` of a script and outside loops: whether a loop control leaves it.
  private outerIf: boolean | null = null;
  // Loops that can skip yielding need a spin guard.
  private readonly spinning: boolean[] = [];
  // Depths of the loops that a control in an inner loop leaves or continues.
  private readonly labelled = new Set<number>();
  // Ending a function executor jumps to this label.
  private funcLabel: string | null = null;

  constructor(input: CompileInput) {
    this.input = input;
    input.variables.forEach((variable, index) => {
      this.varIndex.set(variable.id, index);
    });
    input.objects.forEach((object, index) => {
      this.targetIndex.set(object.id, index);
    });
    (input.tables ?? []).forEach((table, index) => {
      this.tableIndex.set(table.id, index);
    });
    input.functions.forEach((fn, index) => {
      this.funcIndex.set(fn.id, index);
      for (const local of fn.localVariables ?? []) {
        this.localVarIds.add(local.id);
      }
    });
  }

  compile(): CompiledProgram {
    return this.finish(this.compileSteps());
  }

  private finish<T>(steps: Generator<void, T, unknown>): T {
    let result = steps.next();
    while (!result.done) result = steps.next();
    return result.value;
  }

  async compileAsync(pause: () => Promise<void> | undefined, signal?: AbortSignal): Promise<CompiledProgram> {
    const steps = this.compileSteps();
    for (;;) {
      signal?.throwIfAborted();
      const result = steps.next();
      if (result.done) return result.value;
      const pending = pause();
      if (pending) await pending;
    }
  }

  *compileSteps(): Generator<void, CompiledProgram, unknown> {
    for (const index of this.functionOrder()) {
      this.functionSources[index] = yield* this.compileFunction(this.input.functions[index]!, index);
      yield;
    }
    for (const [targetIndex, object] of this.input.objects.entries()) {
      const script = parseScript(object.script);
      for (const stack of script) {
        const hat = stack[0];
        if (!hat) {
          continue;
        }
        const event = pick(HATS, hat.type);
        if (!event) {
          // Detached statements are intentionally ignored; a known event hat
          // would run in Entry and must be reported as unsupported instead.
          if (blockShape(hat.type)?.event) this.note(hat.type);
          continue;
        }
        const filterIndex = pick(HAT_FILTER, hat.type);
        const filter =
          filterIndex === undefined ? null : text(hat.params[filterIndex]);
        // Entry's event dispatcher matches the delivered string against every
        // raw parameter, without converting numeric fields to strings.
        const filterValues = filterIndex === undefined ? undefined : hat.params.filter((value): value is string => typeof value === 'string');
        if (event === 'keyPress') for (const value of filterValues ?? []) this.keys?.add(Number(value));
        this.guarded = this.callsEndless(stack);
        const body = yield* this.compileStack(stack.slice(1), '  ', `object:${object.id}:${hat.id}`);
        this.plans.push({
          targetIndex,
          event,
          filter,
          filterValues,
          blockId: hat.id,
          index: this.bodies.length,
        });
        this.bodies.push(this.input.liveEditing
          ? `function* (e, th) { const ctx = { entity: e, locals: R.functionLocalDefaults }; try {\n${body}} catch (x) { if (x !== R.liveCode.exit) throw x; } }`
          : `function* (e, th) {\n${body}}`);
        yield;
      }
    }
    return { source: yield* this.emitModule(), plans: this.plans, unknown: this.unknown, keys: this.keys, trace: this.trace };
  }

  // Callees first, so a caller knows which of them never yield. Members of a cycle see each other
  // unsettled and stay thread frames, which keeps recursion off the JS stack.
  private functionOrder(): number[] {
    const functions = this.input.functions;
    for (const fn of functions) {
      const define = this.definition(fn);
      if (define && functionBody(define).some((block) => block.type === `func_${fn.id}`)) this.endless.add(`func_${fn.id}`);
    }
    if (this.input.liveEditing) return functions.map((_, index) => index);
    const order: number[] = [];
    const seen = new Set<number>();
    for (let root = 0; root < functions.length; root++) {
      if (seen.has(root)) continue;
      seen.add(root);
      const path = [{ index: root, calls: this.callsIn(root) }];
      while (path.length) {
        const top = path[path.length - 1]!;
        const next = top.calls.pop();
        if (next === undefined) order.push(path.pop()!.index);
        else if (!seen.has(next)) {
          seen.add(next);
          path.push({ index: next, calls: this.callsIn(next) });
        }
      }
    }
    return order;
  }

  private callsEndless(blocks: RawBlock[]): boolean {
    if (!this.endless.size) return false;
    const open: unknown[] = [...blocks];
    while (open.length) {
      const block = open.pop();
      if (!isBlock(block)) continue;
      if (this.endless.has(block.type)) return true;
      for (const stack of block.statements ?? []) for (const inner of stack ?? []) open.push(inner);
    }
    return false;
  }

  private callsIn(index: number): number[] {
    const calls = new Set<number>();
    const open: unknown[] = [...this.definition(this.input.functions[index]!) ?? []];
    while (open.length) {
      const block = open.pop();
      if (!isBlock(block)) continue;
      const callee = block.type.startsWith('func_') ? this.funcIndex.get(block.type.slice('func_'.length)) : undefined;
      if (callee !== undefined) calls.add(callee);
      for (const param of block.params) open.push(param);
      for (const stack of block.statements ?? []) for (const inner of stack ?? []) open.push(inner);
    }
    return [...calls];
  }

  // Whether reading this value may call a function that yields.
  private hasCall(param: unknown): boolean {
    if (!isBlock(param)) return false;
    if (param.type.startsWith('func_') && !this.direct.has(this.funcIndex.get(param.type.slice('func_'.length)) ?? -1)) return true;
    return param.params.some((inner) => this.hasCall(inner));
  }

  // Store a clicked reporter's value in th.state.result for inspection.
  compileProbe(block: RawBlock): string {
    for (const index of this.functionOrder()) {
      this.functionSources[index] = this.finish(this.compileFunction(this.input.functions[index]!, index));
    }
    const result = this.value(block);
    this.bodies.push(`function* (e, th) {\n  th.state.result = ${result.code};\n}`);
    return this.finish(this.emitModule());
  }

  compileStackProbe(stack: RawBlock[]): string {
    for (const index of this.functionOrder()) {
      this.functionSources[index] = this.finish(this.compileFunction(this.input.functions[index]!, index));
    }
    this.bodies.push(`function* (e, th) {\n${this.finish(this.compileStack(stack))}}`);
    return this.finish(this.emitModule());
  }

  // Keep source pieces small enough to yield during serialization and trace
  // indexing. Markers are removed once, before joining the finished module.
  private *moduleParts(): Generator<string> {
    yield '"use strict";\nconst O = R.ops, V = R.variables, T = R.targets, C = R.cast, L = R.functionLocalDefaults;\nconst n = C.num, s = C.str, b = C.bool, nf = C.field;';
    if (this.needsBlockCounts) yield `\nconst B = ${literal(blockCounts(this.input))};`;
    yield '\nconst F = [], FP = [];';
    for (const [index, source] of this.directSources) yield `\nFP[${index}] = ${source};`;
    for (const [index, source] of this.functionSources.entries()) yield `\nF[${index}] = ${source};`;
    yield '\nreturn { scripts: [\n';
    for (const [index, body] of this.bodies.entries()) yield (index ? ',\n' : '') + body;
    yield '\n], functions: F, direct: FP';
    if (this.input.liveEditing) {
      yield ', blocks: {';
      let separator = '';
      for (const [id, source] of this.liveBlocks) {
        yield `${separator}${literal(id)}: ${source}`;
        separator = ',\n';
      }
      yield '}, sequences: ';
      yield* this.recordParts(this.liveSequences);
      yield ', blockTypes: ';
      yield* this.recordParts(this.liveTypes);
      yield ', checks: {';
      separator = '';
      for (const [id, source] of this.liveChecks) {
        yield `${separator}${literal(id)}: ${source}`;
        separator = ',\n';
      }
      yield '}';
    }
    yield ' };';
  }

  private *recordParts(entries: Map<string, string | string[]>): Generator<string> {
    // Retain JSON's property ordering, including numeric block IDs.
    const pairs = Object.entries(Object.fromEntries(entries));
    yield '{';
    for (let index = 0; index < pairs.length; index += 128) {
      yield (index ? ',' : '') + literal(Object.fromEntries(pairs.slice(index, index + 128))).slice(1, -1);
    }
    yield '}';
  }

  private *emitModule(): Generator<void, string, unknown> {
    let line = 3, column = 1; // new Function adds two header lines.
    const clean: string[] = [];
    let emitted = 0;
    this.trace.sites = [];
    const advance = (part: string) => {
      clean.push(part);
      emitted += part.length;
      let end = -1;
      for (const match of part.matchAll(/[\n\u2028\u2029]/g)) { line++; end = match.index; }
      column = end < 0 ? column + part.length : part.length - end;
    };
    for (const part of this.moduleParts()) {
      let previous = 0;
      for (const match of part.matchAll(/\/\*@entropy:(\d+)\*\//g)) {
        advance(part.slice(previous, match.index));
        previous = match.index + match[0].length;
        const block = this.traceBlocks[Number(match[1])]!;
        this.trace.sites.push({ line, column, blockId: block.id, blockType: block.type });
        if (emitted >= 16_384) { emitted = 0; yield; }
      }
      advance(part.slice(previous));
      if (emitted >= 16_384) { emitted = 0; yield; }
    }
    return `${clean.join('')}\n//# sourceURL=${this.trace.sourceId}`;
  }

  private marker(block: RawBlock): string {
    return `/*@entropy:${this.traceBlocks.push(block) - 1}*/`;
  }

  private definition(fn: FunctionEntry): RawBlock[] | null {
    if (!this.definitions.has(fn)) this.definitions.set(fn, findFunctionDefine(parseScript(fn.content)));
    return this.definitions.get(fn)!;
  }

  private *compileFunction(fn: FunctionEntry, index: number): Generator<void, string, unknown> {
    const saving = saveFunctionKind(functionLabel(fn.content));
    const stack = this.definition(fn);
    const define = stack?.[0];
    if (!define) {
      return 'function* () {}';
    }
    if (saving && functionBody(stack!).length === 0 && define.type !== 'function_create_value') {
      return saving === 'wait'
        ? 'function* (e, th, P) { yield* O.saveStoreWait(); }'
        : 'function* (e, th, P) { O.saveStore(); }';
    }
    const params = collectParams(define.params[0]);
    this.paramSlots = new Map(params.map((name, index) => [name, index]));
    const previousLoopDepth = this.loopDepth;
    this.loopDepth = 0;

    const ids = [...new Set((fn.localVariables ?? []).map((local) => text(local.id)))];
    let locals = '';
    if (this.input.liveEditing) {
      locals = `  const L = {${ids.map((id) => `[${literal(id)}]: R.functionLocalDefaults[${literal(id)}]`).join(', ')}};\n`;
    } else {
      this.localNames = new Map(ids.map((id, at) => [id, `lv${at}`]));
      if (ids.length) locals = `  let ${ids.map((id, at) => `lv${at} = L[${literal(id)}]`).join(', ')};\n`;
    }
    this.callees = new Set();
    const previousLabel = this.funcLabel;
    this.funcLabel = 'fn';
    const statements = functionBody(stack!);
    this.guarded = this.callsEndless(statements);
    const body = yield* this.compileStack(statements, '    ', `function:${fn.id}`);
    this.funcLabel = previousLabel;

    // Beyond the depth limit, a call runs no body and produces no value.
    const returnsValue = define.type === 'function_create_value';
    const result = returnsValue ? this.liveCheck(`return:${fn.id}`, this.value(define.params[3]).code) : '';
    // Empty native definitions execute their header before the final return slot.
    const empty = statements.length === 0;
    const emptyValue = empty && returnsValue
      ? `    { const before = th.suspensions;\n    ${result};\n` +
        `    const asynchronous = th.suspensions !== before;\n    yield asynchronous ? 2 : 0;\n` +
        `    if (!asynchronous) { const again = th.suspensions;\n    ${result};\n` +
        `    if (th.suspensions !== again) yield 2;\n    } }\n`
      : '';
    const callees = this.callees;
    this.callees = null;
    this.localNames = null;
    const kind = returnsValue ? 'finishes' : 'procedure';
    const nested = Math.max(0, ...[...callees].map((callee) => this.direct.get(callee) ?? 0)) + 1;
    if (!this.input.liveEditing && saving !== 'wait' && !(empty && (returnsValue || !saving)) &&
      nested <= DIRECT_CALL_DEPTH && !/\byield\b/.test(body + result)) {
      this.paramSlots = null;
      this.loopDepth = previousLoopDepth;
      this.direct.set(index, nested);
      this.directSources.set(index, this.marker(define) + `function (e, th, P) {\n` +
        `  if (th.depth >= ${CALL_DEPTH_LIMIT}) return O.overflow();\n` +
        `  try {\n${saving ? '  O.saveStore();\n' : ''}${locals}  fn: {\n${body}  }\n` +
        (returnsValue ? `  return ${result};\n` : '') +
        `  } catch (x) { th.failedIn(F[${index}], x); throw x; }\n}`);
      return `((g) => { g.prototype.${kind} = true; return g; })(function* (e, th, P) { return FP[${index}](e, th, P); })`;
    }
    // On pause, finish skips the value function body and evaluates its return expression.
    let source =
      `function* (e, th, P) {\n` +
      `  if (th.depth >= ${CALL_DEPTH_LIMIT}) return O.overflow();\n` +
      `  th.depth += 1;\n` +
      `  try {\n` +
      (saving === 'wait' ? '  yield* O.saveStoreWait();\n' : saving === 'async' ? '  O.saveStore();\n' : '') +
      locals +
      (this.input.liveEditing ? '  const ctx = { entity: e, params: P, locals: L };\n' : '');
    const liveExit = this.input.liveEditing ? ' && x !== R.liveCode.exit' : '';
    const syncEntity = this.input.liveEditing ? '  e = ctx.entity;\n' : '';
    source += returnsValue
      ? `  try {\n  fn: {\n${emptyValue}${body}  }\n  } catch (x) { if (x !== th.finish${liveExit}) throw x; }\n${syncEntity}  return ${result};\n`
      : this.input.liveEditing
        ? `  try {\n${empty && !saving ? '    yield 0;\n' : ''}${body}  } catch (x) { if (x !== R.liveCode.exit) throw x; }\n`
        : `  fn: {\n${empty && !saving ? '    yield 0;\n' : ''}${body}  }\n`;
    source += '  } finally { th.depth -= 1; }\n}';

    this.paramSlots = null;
    this.loopDepth = previousLoopDepth;
    // Mark the prototype once to avoid extra work on each call.
    return this.marker(define) + `((g) => { g.prototype.${kind} = true; return g; })(${source})`;
  }

  // Ending a function executor leaves its caller alive and still evaluates its return expression.
  private endExecutor(): string {
    if (this.input.liveEditing) return 'throw R.liveCode.exit;';
    return this.funcLabel ? `break ${this.funcLabel};` : 'return;';
  }

  private *compileStack(blocks: RawBlock[], indent = '  ', sequenceId = 'probe'): Generator<void, string, unknown> {
    if (this.input.liveEditing) {
      const ids: string[] = [];
      this.liveSequences.set(sequenceId, ids);
      for (const [index, block] of blocks.entries()) {
        const id = block.id ?? `${sequenceId}:${index}`;
        ids.push(id);
        this.liveTypes.set(id, block.type);
        const current = { ...block, id };
        const marker = this.marker(current);
        const body = marker + (yield* this.compileStatement(current, '  '));
        this.liveBlocks.set(id, `function* (ctx, th) { let e = ctx.entity; const P = ctx.params, L = ctx.locals;\n${body}}`);
        if (++this.compiledBlocks % 32 === 0) yield;
      }
      return `${indent}yield R.liveCode.sequence(${literal(sequenceId)}, ctx, th);\n`;
    }
    const out: string[] = [];
    for (const block of blocks) {
      const marker = this.marker(block);
      out.push(marker + (yield* this.compileStatement(block, indent)));
      if (++this.compiledBlocks % 32 === 0) yield;
    }
    return out.join('');
  }

  private *compileStatement(block: RawBlock, ind: string): Generator<void, string, unknown> {
    let body = yield* this.statementCode(block, ind);
    if (body && this.guarded && !block.statements?.length) {
      body = `${ind}try {\n${body}${ind}} catch (x) { if (!O.errorIgnored(x)) throw x; }\n`;
    }
    if (!body || INPUT_CONTROL.has(block.type) || !this.hasCall(block) || holdsControl(block)) return body;
    return `${ind}do { const evaluation = th.asyncCalls;\n${body}` +
      `${ind}if (th.asyncCalls !== evaluation) { const repeat = R.state === 'pause'; yield 2; if (repeat) continue; }\n` +
      `${ind}break;\n${ind}} while (true);\n`;
  }

  private *statementCode(block: RawBlock, ind: string): Generator<void, string, unknown> {
    const p = block.params;
    const line = (code: string) => `${ind}${code}\n`;

    if (holdsControl(block)) {
      const carried = yield* this.carrier(block, ind);
      if (carried !== null) return carried;
    }

    switch (block.type) {
      case 'move_direction':
        return line(`O.moveDirection(e, ${this.num(p[0])});`);
      case 'bounce_wall':
        return line('O.bounceWall(e);');
      case 'move_x':
        return line(`O.moveX(e, ${this.num(p[0])});`);
      case 'move_y':
        return line(`O.moveY(e, ${this.num(p[0])});`);
      case 'move_to_angle':
        // Entry evaluates ANGLE then VALUE before converting either to a number.
        return line(`{ const angle = ${this.raw(p[0])}; const distance = ${this.raw(p[1])}; ${this.marker(block)}O.moveToAngle(e, Number(distance), Number(angle)); }`);
      case 'locate_x':
        return line(`O.locateX(e, ${this.num(p[0])});`);
      case 'locate_y':
        return line(`O.locateY(e, ${this.num(p[0])});`);
      case 'locate_xy':
        return line(`O.locateXY(e, ${this.numOf(p[0])}, ${this.numOf(p[1])});`);
      case 'locate':
        return line(`O.locateTo(e, ${this.field(p[0])});`);
      case 'move_xy_time':
        return line(
          `yield* O.moveXYTime(e, ${this.numOf(p[0])}, ${this.numOf(p[1])}, ${this.numOf(p[2])});`,
        );
      case 'locate_xy_time':
        return line(
          `yield* O.locateXYTime(e, ${this.numOf(p[0])}, ${this.numOf(p[1])}, ${this.numOf(p[2])});`,
        );
      case 'locate_object_time':
        return line(`yield* O.locateObjectTime(e, ${this.num(p[0])}, ${this.field(p[1])});`);
      case 'rotate_relative':
        return line(`O.rotateRelative(e, ${this.num(p[0])});`);
      case 'direction_relative':
        return line(`O.directionRelative(e, ${this.num(p[0])});`);
      case 'rotate_absolute':
        return line(`O.rotateAbsolute(e, ${this.num(p[0])});`);
      case 'direction_absolute':
        return line(`O.directionAbsolute(e, ${this.num(p[0])});`);
      case 'rotate_by_time':
        return line(`yield* O.rotateByTime(e, ${this.numOf(p[0])}, ${this.numOf(p[1])});`);
      case 'direction_relative_duration':
        return line(`yield* O.directionByTime(e, ${this.numOf(p[0])}, ${this.numOf(p[1])});`);
      case 'see_angle_object':
        return line(`O.seeAngleObject(e, ${this.field(p[0])});`);

      case 'show':
        return line('e.setVisible(true);');
      case 'hide':
        return line('e.setVisible(false);');
      case 'dialog':
        return line(`O.dialog(e, ${this.raw(p[0])}, ${this.field(p[1])});`);
      case 'dialog_time':
        return line(`yield* O.dialogTime(e, ${this.raw(p[0])}, ${this.numOf(p[1])}, ${this.field(p[2])});`);
      case 'remove_dialog':
        return line('O.removeDialog(e);');
      case 'change_to_some_shape':
        return line(`O.setPicture(e, ${this.str(p[0])});`);
      case 'change_to_next_shape':
        return line(`O.nextPicture(e, ${this.field(p[0])});`);
      case 'add_effect_amount':
        return line(`O.addEffect(e, ${this.field(p[0])}, ${this.num(p[1])});`);
      case 'change_effect_amount':
        return line(`O.setEffect(e, ${this.field(p[0])}, ${this.num(p[1])});`);
      case 'erase_all_effects':
        return line('e.resetFilter();');
      case 'change_scale_size':
        return line(`{ const amount = ${this.num(p[0])}; ${this.marker(block)}e.setSize(e.getSize() + amount); }`);
      case 'set_scale_size':
        return line(`e.setSize(${this.num(p[0])});`);
      case 'stretch_scale_size':
        return line(`O.stretchSize(e, ${this.raw(p[0])}, ${this.num(p[1])});`);
      case 'reset_scale_size':
        return line('e.resetSize();');

      case 'set_scale_percent':
        return line(`O.setScalePercent(e, ${this.num(p[0])});`);
      case 'change_scale_percent':
        return line(`O.changeScalePercent(e, ${this.num(p[0])});`);
      // Legacy opacity runs in the opposite direction from transparency.
      case 'set_effect':
      case 'set_entity_effect':
        return line(
          text(p[0]) === 'opacity'
            ? `O.setEffect(e, 'transparency', 100 - ${this.num(p[1])});`
            : `O.setEffect(e, ${this.field(p[0])}, ${this.num(p[1])});`,
        );
      case 'set_effect_amount':
        return line(`O.addEffect(e, ${this.field(p[0])}, ${this.num(p[1])});`);
      case 'reset_project_timer':
        return line("O.timerAction('RESET');");
      case 'flip_x':
        return line('e.setScaleY(-e.getScaleY());');
      case 'flip_y':
        return line('e.setScaleX(-e.getScaleX());');
      case 'change_object_index':
        return line(`O.changeObjectIndex(e, ${this.field(p[0] ?? 'FRONT')});`);

      case 'wait_second':
        return line(`yield* O.waitSecond(${this.num(p[0])});`);
      case 'repeat_basic':
        return yield* this.repeatBasic(block, ind);
      case 'repeat_inf':
        return yield* this.loop(`while (${this.liveCheck(block.id, 'true')}) {`, block.statements?.[0] ?? [], ind, false, block.id);
      // Maze loops cost no frame; guard nonempty bodies and skip empty ones, matching Entry.
      case 'ai_repeat_until_reach':
        return block.statements?.[0]?.length
          ? yield* this.loop(`while (true) {`, block.statements[0], ind, true, block.id)
          : '';
      case 'repeat_while_true':
        return yield* this.repeatWhile(block, ind);
      case '_if':
        return yield* this.leavable(function* (this: Codegen) { return (
          line(`if (${this.condition(p[0])}) {`) +
          (yield* this.compileStack(block.statements?.[0] ?? [], `${ind}  `, `${block.id}:0`)) +
          line('}')
        ); }.bind(this), ind);
      case 'if_else':
        return yield* this.leavable(function* (this: Codegen) { return (
          line(`if (${this.condition(p[0])}) {`) +
          (yield* this.compileStack(block.statements?.[0] ?? [], `${ind}  `, `${block.id}:0`)) +
          line('} else {') +
          (yield* this.compileStack(block.statements?.[1] ?? [], `${ind}  `, `${block.id}:1`)) +
          line('}')
        ); }.bind(this), ind);
      case 'wait_until_true': {
        const condition = this.liveCheck(block.id, this.bool(p[0]));
        return this.hasCall(p[0]) || this.input.liveEditing
          ? line(`while (true) { const before = th.asyncCalls; const ready = ${condition}; if (th.asyncCalls !== before) { yield 2; if (ready) break; } else if (ready) break; else yield 0; }`)
          : line(`while (!(${condition})) { yield 0; }`);
      }
      case 'stop_repeat':
        return line(this.unwind('leave'));
      case 'continue_repeat': {
        const go = this.unwind('again', true);
        return go ? line(`{ yield 0; ${go} }`) : '';
      }
      case 'stop_object':
        return this.stopObject(text(p[0] ?? 'all'), ind);
      case 'restart_project':
        return line('O.restart(); O.die();');
      case 'stop_run':
        return line('O.stopRun(); O.die();');
      case 'create_clone':
        return line(`O.createClone(e, ${this.field(p[0])});`);
      // Removing a clone ends all its scripts, including this one.
      case 'delete_clone':
        return line('if (e.isClone) { e.removeClone(); O.die(); }');
      case 'remove_all_clones':
        return line('O.removeAllClones(e); if (e.isClone) O.die();');

      case 'message_cast':
        return line(`O.castMessage(${this.field(p[0])});`);
      case 'message_cast_wait':
        return line(`yield* O.castMessageWait(${this.field(p[0])});`);
      case 'start_scene':
        return line(`if (O.startScene(${this.field(p[0])})) O.die(); ${this.endExecutor()}`);
      case 'start_neighbor_scene':
        return line(`if (O.startNeighborScene(${this.field(p[0])})) O.die(); ${this.endExecutor()}`);
      case 'switch_scope':
        return line(`${this.input.liveEditing ? 'ctx.entity = ' : ''}e = O.entityOf(${this.field(p[0])}) || e;`);

      case 'set_variable':
        return line(`${this.realtime(p[0]) ? 'yield* O.waitRealtime(' : ''}O.setVariable(e, ${this.varRef(p[0])}, ${this.raw(p[1])}${this.realtime(p[0]) ? ', true' : ''})${this.realtime(p[0]) ? ')' : ''};`);
      case 'change_variable':
        return line(`${this.realtime(p[0]) ? 'yield* O.waitRealtime(' : ''}O.changeVariable(e, ${this.varRef(p[0])}, ${this.raw(p[1])}${this.realtime(p[0]) ? ', true' : ''})${this.realtime(p[0]) ? ')' : ''};`);
      case 'show_variable':
        return line(`O.showVariable(e, ${this.varRef(p[0])}, true);`);
      case 'hide_variable':
        return line(`O.showVariable(e, ${this.varRef(p[0])}, false);`);
      case 'add_value_to_list':
        return line(`${this.realtime(p[1]) ? 'yield* O.waitRealtime(' : ''}O.listAppend(e, ${this.varRef(p[1])}, ${this.raw(p[0])}${this.realtime(p[1]) ? ', true' : ''})${this.realtime(p[1]) ? ')' : ''};`);
      case 'remove_value_from_list':
        return line(`${this.realtime(p[1]) ? 'yield* O.waitRealtime(' : ''}O.listRemove(e, ${this.varRef(p[1])}, ${this.numeral(p[0])}${this.realtime(p[1]) ? ', true' : ''})${this.realtime(p[1]) ? ')' : ''};`);
      case 'insert_value_to_list':
        // Entry evaluates DATA before INDEX, including calls that yield or fail.
        return line(`{ const data = ${this.raw(p[0])}; const index = ${this.numeral(p[2])}; ${this.marker(block)}${this.realtime(p[1]) ? 'yield* O.waitRealtime(' : ''}O.listInsert(e, ${this.varRef(p[1])}, index, data${this.realtime(p[1]) ? ', true' : ''})${this.realtime(p[1]) ? ')' : ''}; }`);
      case 'change_value_list_index': {
        const list = this.sharedList(p[0]);
        const call = list ? `O.listSet(${list}, ${this.numeral(p[1])}, ${this.raw(p[2])}${this.realtime(p[0]) ? ', true' : ''})`
          : `O.listReplace(e, ${this.varRef(p[0])}, ${this.numeral(p[1])}, ${this.raw(p[2])}${this.realtime(p[0]) ? ', true' : ''})`;
        return line(this.realtime(p[0]) ? `yield* O.waitRealtime(${call});` : `${call};`);
      }
      case 'show_list':
        return line(`O.showList(${this.varRef(p[0])}, true);`);
      case 'hide_list':
        return line(`O.showList(${this.varRef(p[0])}, false);`);
      case 'ask_and_wait':
        return line(`yield* O.askAndWait(e, function* () { return ${this.raw(p[0])}; });`);
      case 'insert_text_block_for_test':
        return line(`yield* O.predictText(${this.str(p[0])});`);
      case 'set_cluster_option_k':
        return line(`O.clusterOption('k', parseInt(${this.str(p[0])}, 10));`);
      case 'set_cluster_option_centroids':
        return line(`O.clusterOption('initialCentroids', ${literal(p[0] ?? null)});`);
      case 'set_number_learning_option_k':
        return line(`yield* O.numberOption(parseInt(${this.num(p[0])}, 10));`);
      case 'set_decisiontree_option':
        return line(`O.decisionTreeOption(${literal(p[0] ?? null)}, parseFloat(${this.num(p[1])}));`);
      case 'set_svm_option':
        return line(`O.svmOption(${literal(p[0] ?? null)}, parseFloat(${this.num(p[1])}));`);
      case 'set_logistic_regression_option':
        return line(`O.logisticOption(${literal(p[0] ?? null)}, parseFloat(${this.num(p[1])}));`);
      case 'set_regression_option':
        return line(`O.regressionOption(${literal(p[0] ?? null)}, parseFloat(${this.num(p[1])}));`);
      case 'set_logistic_regression_optimizer':
        return line(`O.logisticOption('optimizer', ${literal(p[0] ?? null)});`);
      case 'set_kernel_linear':
        return line('yield* O.svmLinear();');
      case 'set_kernel_option':
        return line(`O.svmKernel(${literal(p[0] ?? null)}, ${literal(p[1] ?? null)}, parseFloat(${this.num(p[2])}));`);
      case 'retrain_model':
        if (this.input.clusterTraining) return line('yield* O.clusterTrain();');
        if (this.input.numberTraining) return line('yield* O.numberTrain();');
        if (this.input.decisionTreeTraining) return line('yield* O.decisionTreeTrain();');
        if (this.input.regressionTraining) return line('yield* O.regressionTrain();');
        if (this.input.logisticTraining) return line('yield* O.logisticTrain();');
        if (this.input.svmTraining) return line('yield* O.svmTrain();');
        {
          this.note(block.type);
          return line(comment(block.type));
        }
      case 'insert_data_for_test':
        return line('yield* O.imageInput();');
      case 'video_capture_for_image_test':
        return line(`O.imageCamera(${this.field(p[0])});`);
      case 'media_pipe_video_screen':
        return line(`yield* O.videoScreen(${this.field(p[0])});`);
      case 'media_pipe_flip_camera':
        return line(`yield* O.videoFlip(${this.field(p[0])});`);
      case 'media_pipe_set_opacity_camera':
        return line(`yield* O.videoOpacity(${this.num(p[0])});`);
      case 'set_visible_answer':
        return line(`O.showAnswer(${this.field(p[0])} !== 'HIDE');`);
      case 'speech_to_text_convert':
        return line(`yield* O.speechToText(${this.field(p[0])}, null);`);
      case 'timed_speech_to_text_convert':
        return line(`yield* O.speechToText(${this.field(p[1])}, ${this.num(p[0])});`);
      case 'set_visible_speech_to_text':
        return line(`O.showSpeechText(${this.field(p[0] ?? 'SHOW')} === 'SHOW');`);
      case 'set_func_variable':
        return line(`${this.setLocal(p[0], this.raw(p[1]))};`);

      case 'text_write':
        return line(`e.setText(${this.str(p[0])});`);
      case 'text_append':
        return line(`{ const value = ${this.str(p[0])}; ${this.marker(block)}e.setText(e.getText() + value); }`);
      case 'text_prepend':
        return line(`e.setText(${this.str(p[0])} + e.getText());`);
      case 'text_flush':
        return line("e.setText('');");
      case 'text_change_effect':
        return line(`O.textEffect(e, ${this.field(p[0] ?? 'strike')}, ${this.field(p[1] ?? 'on')});`);
      case 'text_change_font':
        return line(`O.textFont(e, ${this.field(p[0])});`);
      case 'text_change_font_color':
        return line(`O.textColor(e, ${this.str(p[0])});`);
      case 'text_change_bg_color':
        return line(`O.textBgColor(e, ${this.str(p[0])});`);

      case 'sound_something':
        return line(`O.playLegacySound(e, ${this.field(p[0])});`);
      case 'sound_something_second':
        return line(`O.playLegacySound(e, ${this.field(p[0])}, ${this.num(p[1])});`);
      case 'sound_something_wait':
        return line(`yield* O.playLegacySoundWait(e, ${this.field(p[0])});`);
      case 'sound_something_second_wait':
        return line(`yield* O.playLegacySoundWait(e, ${this.field(p[0])}, function* () { return ${this.num(p[1])}; });`);
      case 'sound_something_with_block':
        return line(`O.playSound(e, ${this.str(p[0])});`);
      case 'sound_something_second_with_block':
        return line(`O.playSound(e, ${this.strOf(p[0])}, 0, ${this.numOf(p[1])});`);
      case 'sound_from_to':
        return line(`{ const sound = ${this.strOf(p[0])}; if (O.hasSound(e, sound)) O.playSoundRange(e, sound, ${this.numOf(p[1])}, ${this.numOf(p[2])}); }`);
      case 'sound_something_wait_with_block':
        return line(`yield* O.playSoundWait(e, ${this.str(p[0])});`);
      case 'sound_something_second_wait_with_block':
        return line(`yield* O.playSoundWait(e, ${this.str(p[0])}, function* () { return ${this.num(p[1])}; });`);
      case 'sound_from_to_and_wait':
        return line(
          `{ const sound = ${this.strOf(p[0])}; if (O.hasSound(e, sound)) yield* O.playSoundRangeWait(e, sound, ${this.numOf(p[1])}, ${this.numOf(p[2])}); else yield 0; }`,
        );
      case 'sound_volume_change':
        return line(`O.changeVolume(${this.num(p[0])});`);
      case 'sound_volume_set':
        return line(`O.setVolume(${this.num(p[0])});`);
      case 'sound_speed_change':
        return line(`O.changeSpeed(${this.num(p[0])});`);
      case 'sound_speed_set':
        return line(`O.setSpeed(${this.num(p[0])});`);
      case 'sound_silent_all':
        return line(`O.stopSounds(e, ${this.field(p[0])});`);
      case 'play_bgm':
        return line(`O.playBgm(e, ${this.str(p[0])});`);
      case 'stop_bgm':
        return line('O.stopBgm();');

      case 'brush_stamp':
        return line('O.stamp(e);');
      case 'start_drawing':
        return line('O.startDrawing(e);');
      case 'stop_drawing':
        return line('O.stopDrawing(e);');
      case 'start_fill':
        return line('O.startFill(e);');
      case 'stop_fill':
        return line('O.stopFill(e);');
      case 'set_color':
        return line(`O.setPenColor(e, ${this.str(p[0])});`);
      case 'set_random_color':
        return line('O.setRandomPenColor(e);');
      case 'set_fill_color':
        return line(`O.setFillColor(e, ${this.str(p[0])});`);
      case 'change_thickness':
        return line(`O.changeThickness(e, ${this.num(p[0])});`);
      case 'set_thickness':
        return line(`O.setThickness(e, ${this.num(p[0])});`);
      case 'change_brush_transparency':
        return line(`O.changePenOpacity(e, ${this.num(p[0])});`);
      case 'set_brush_tranparency':
        return line(`O.setPenOpacity(e, ${this.num(p[0])});`);
      case 'brush_erase_all':
        return line('O.eraseAll(e);');

      case 'append_row_to_table':
        return line(`yield* O.tableAppend(${this.tableRef(p[0])}, ${this.str(p[1])});`);
      case 'insert_row_to_table':
        return line(`yield* O.tableInsert(${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.str(p[2])});`);
      case 'delete_row_from_table':
        return line(`O.tableDelete(${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.str(p[2])});`);
      case 'set_value_from_table':
        return line(
          `O.tableSet(${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.raw(p[2])}, ${this.raw(p[3])});`,
        );
      case 'set_value_from_cell':
        return line(`O.tableSetCell(${this.tableRef(p[0])}, ${this.raw(p[1])}, ${this.raw(p[2])});`);
      case 'open_table':
        return line(`O.showTable(${this.tableRef(p[0])});`);
      // Closing the table later must not hold the script; Entry runs following blocks immediately.
      case 'open_table_wait':
        return line(`O.showTable(${this.tableRef(p[0])}, ${this.num(p[1])});`);
      case 'close_table_chart':
        return line('O.closeTable();');
      case 'open_table_chart':
        return line(`O.showChart(${this.tableRef(p[0])}, ${this.num(p[1])});`);
      case 'save_current_table':
        // The save dialog belongs to the editor and has no effect in the running work.
        return line(comment(block.type));

      case 'read_text':
        return line(`O.speak(e, ${this.str(p[0])});`);
      case 'read_text_wait_with_block':
        return line(`yield* O.speakWait(e, ${this.str(p[0])});`);
      case 'set_tts_property':
        return line(
          `O.setVoice(e, ${this.field(p[0] ?? 'kyuri')}, ${this.field(p[1] ?? '0')}, ${this.field(p[2] ?? '0')});`,
        );

      case 'choose_project_timer_action':
        return line(`O.timerAction(${literal(p[1] ?? 'START')});`);
      case 'set_visible_project_timer':
        return line(`O.showTimer(${literal(p[1] ?? 'HIDE')} === 'SHOW');`);

      default:
        if (block.type.startsWith('func_')) {
          return this.callFunction(block, ind, false).code;
        }
        this.note(block.type);
        // Entry reads every slot before it runs a block, so statements parked in one still run.
        return line(comment(block.type)) + p.filter((param) => !inertValue(param) || this.isParked(param))
          .map((param) => line(`${this.raw(param)};`)).join('');
    }
  }

  // The header slot drops the promise of a table block, so the script goes on without waiting for it.
  private fieldRead(block: RawBlock): string {
    const p = block.params;
    if (block.type === 'append_row_to_table') return `O.begin(O.tableAppend(${this.tableRef(p[0])}, ${this.str(p[1])}))`;
    if (block.type === 'insert_row_to_table') {
      return `O.begin(O.tableInsert(${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.str(p[2])}))`;
    }
    return this.raw(block);
  }

  private isParked(param: unknown): boolean {
    return isBlock(param) && (param.type === 'function_field_string' || param.type === 'function_field_boolean');
  }

  // The code of a statement, or null when this VM does not know the block.
  private probe(block: RawBlock, ind: string): string | null {
    const seen = this.unknown.get(block.type);
    const steps = this.statementCode(block, ind);
    let step = steps.next();
    while (!step.done) step = steps.next();
    const known = this.unknown.get(block.type) === seen;
    if (seen === undefined) this.unknown.delete(block.type); else this.unknown.set(block.type, seen);
    return known ? step.value : null;
  }

  // Entry runs a statement block found in a value slot while reading the slot, which then holds undefined.
  private parkedStatement(block: RawBlock): Value | null {
    if (block.statements?.some((stack) => stack?.length) || UNPARKABLE.has(block.type) || holdsControl(block)) return null;
    const code = this.probe(block, '');
    // A script cannot be left from inside an expression.
    if (code === null || /\b(return|break|continue)\b/.test(code.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) return null;
    return /\byield\b/.test(code)
      ? { code: `(yield* (function* () {\n${code}})())`, kind: 'any' }
      : { code: `(() => {\n${code}})()`, kind: 'any' };
  }

  // A loop control in a slot pops the call stack while the block that holds it still runs. A block that
  // finishes goes on after the block popped to; one that waits lost its place, so that block runs again at
  // once. A body runs from there once. Null when the block is not affected.
  private *carrier(block: RawBlock, ind: string): Generator<void, string | null, unknown> {
    const line = (code: string) => `${ind}${code}\n`;
    let pops = 0;
    const inputs = (of: RawBlock): RawBlock => ({
      ...of, params: (of.params ?? []).map((param, at) => isSlot(of, at) ? read(param) : param),
    });
    const read = (param: unknown): unknown => {
      if (!isBlock(param)) return param;
      const value = controlValue(param);
      if (value === undefined) return inputs(param);
      const at = this.popped(Math.max(pops, 1));
      // With nothing left to pop, both controls return the same value.
      const last = at === null || pops > 0 && (at === 'block' || at === 0 && !this.funcLabel && this.outerIf === null);
      pops += 1;
      return last ? LOOP_CONTROLS.stop_repeat : value;
    };
    const plain = inputs(block);
    const p = plain.params;
    const target = this.popped(pops);
    if (target === null) return yield* this.statementCode(plain, ind);

    const body = function* (this: Codegen, at: number): Generator<void, string, unknown> {
      const blocks = block.statements?.[at] ?? [];
      const code = yield* this.compileStack(blocks, `${ind}  `, `${block.id}:${at}`);
      // Going back to a loop costs a frame, and so does an empty body.
      return code + `${ind}  ${target === 'block' && blocks.length ? '' : 'yield 0; '}${this.unwind('again', true, pops)}\n`;
    }.bind(this);
    switch (block.type) {
      case '_if':
        return line(`if (${this.condition(p[0])}) {`) + (yield* body(0)) + line('}') + line(this.unwind('leave', false, pops));
      case 'if_else':
        return line(`if (${this.condition(p[0])}) {`) + (yield* body(0)) + line('} else {') + (yield* body(1)) + line('}');
      case 'repeat_basic':
        return line(`if (O.repeatCount(${this.num(p[0])}) > 0) {`) + (yield* body(0)) + line('}') +
          line(this.unwind('leave', false, pops));
      case 'repeat_while_true': {
        const not = text(p[1] ?? 'until') === 'until' ? '!' : '';
        return line(`if (${not}(${this.condition(p[0])})) {`) + (yield* body(0)) + line('}') +
          line(this.unwind('leave', false, pops));
      }
    }
    if (block.statements?.length) return null;

    const own = this.probe(plain, ind);
    const passes = block.type === 'wait_until_true' && controlValue(block.params[0]) !== undefined;
    const finishes = passes || own !== null && (!/\byield\b/.test(own) || block.type.startsWith('func_'));
    if (finishes) return (passes ? '' : own) + line(this.unwind('leave', false, pops));
    return p.filter((param) => !inertValue(param)).map((param) => line(`${this.raw(param)};`)).join('') +
      line(this.unwind('again', false, pops));
  }

  // Where Entry's call stack is after popping: a loop by its depth, or else the outermost block, which is
  // the definition of a function or an `if` of a script. Null when there is nothing to pop.
  private popped(pops: number): number | 'block' | null {
    if (pops <= this.loopDepth) return this.loopDepth - pops;
    if (this.funcLabel || this.outerIf !== null) return 'block';
    return this.loopDepth > 0 ? 0 : null;
  }

  // Goes to the block popped to. Empty when there is none, and the script goes on.
  private unwind(to: 'again' | 'leave', yields = false, pops = 1): string {
    const target = this.popped(pops);
    if (target === null) return '';
    if (target === 'block') {
      if (this.funcLabel) return this.endExecutor();
      this.outerIf = true;
      return this.input.liveEditing ? `R.liveCode.outer = ${this.loopDepth}; throw R.liveCode.break;` : 'break top;';
    }
    const outer = this.loopDepth - 1 - target;
    const guard = this.spinning.length - 1 - outer;
    if (to === 'again' && !yields && guard >= 0) {
      // This iteration skips yielding, so the loop needs a guard.
      this.spinning[guard] = true;
    }
    const step = to === 'leave' ? 'break' : 'continue';
    if (this.input.liveEditing) return `R.liveCode.outer = ${outer}; throw R.liveCode.${step};`;
    if (outer === 0) return `${step};`;
    this.labelled.add(target);
    return `${step} loop${target};`;
  }

  private loopLabel(depth: number): string {
    return this.labelled.delete(depth) ? `loop${depth}: ` : '';
  }

  // Compiles an `if`, which a loop control outside any loop can leave.
  private *leavable(code: () => Generator<void, string, unknown>, ind: string): Generator<void, string, unknown> {
    if (this.loopDepth > 0 || this.funcLabel || this.outerIf !== null) return yield* code();
    this.outerIf = false;
    const body = yield* code();
    const left = this.outerIf as boolean;
    this.outerIf = null;
    if (!left) return body;
    return this.input.liveEditing
      ? `${ind}try {\n${body}${ind}} catch (x) { if (x !== R.liveCode.break) throw x; }\n`
      : `${ind}top: {\n${body}${ind}}\n`;
  }

  // Put the spin guard before the body so continue cannot bypass it.
  private spinGuard(depth: number, ind: string): string {
    const spins = `s${depth}`;
    const mark = `m${depth}`;
    return (
      `${ind}  if (${mark} !== O.frame()) { ${mark} = O.frame(); ${spins} = 0; }\n` +
      `${ind}  else if ((${spins} += 1) >= ${SPIN_LIMIT}) { ${spins} = 0; yield 0; ${mark} = O.frame(); }\n`
    );
  }

  private *repeatBasic(block: RawBlock, ind: string): Generator<void, string, unknown> {
    const value = this.num(block.params[0]);
    const count = this.hasCall(block.params[0]) ? this.inputBoundary(value) : value;
    const depth = this.loopDepth;
    const varName = `i${depth}`;
    this.loopDepth += 1;
    this.spinning.push(false);
    const inner = this.loopBody((yield* this.compileStack(block.statements?.[0] ?? [], `${ind}  `, `${block.id}:0`)), ind);
    const spins = this.spinning.pop() ?? false;
    this.loopDepth -= 1;
    const head = spins ? `, s${depth} = 0, m${depth} = O.frame()` : '';
    return (
      `${ind}{ let ${varName} = O.repeatCount(${count})${head};\n` +
      `${ind}${this.loopLabel(depth)}while (${varName} !== 0 && !(${varName} < 0)) { ${varName}--;\n` +
      (spins ? this.spinGuard(depth, ind) : '') +
      inner +
      `${ind}  yield 0;\n${ind}} }\n`
    );
  }

  private *repeatWhile(block: RawBlock, ind: string): Generator<void, string, unknown> {
    const until = text(block.params[1] ?? 'until') === 'until';
    const condition = until ? `!(${this.bool(block.params[0])})` : this.bool(block.params[0]);
    const checked = this.liveCheck(block.id, condition);
    const input = this.hasCall(block.params[0]) || this.input.liveEditing ? this.inputBoundary(checked) : checked;
    return yield* this.loop(`while (${input}) {`, block.statements?.[0] ?? [], ind, false, block.id);
  }

  private liveCheck(id: string, expression: string): string {
    if (!this.input.liveEditing) return expression;
    this.liveChecks.set(id, `function* (ctx, th) { const e = ctx.entity, P = ctx.params, L = ctx.locals; return ${expression}; }`);
    return `(yield R.liveCode.check(${literal(id)}, ctx, th))`;
  }

  // Async conditions select a branch now and enter its blocks on the next executor update.
  private condition(param: unknown): string {
    const value = this.bool(param);
    return this.hasCall(param) ? this.inputBoundary(value) : value;
  }

  private inputBoundary(expression: string): string {
    return `(yield (function* () { const before = th.asyncCalls; const result = ${expression}; if (th.asyncCalls !== before) yield 2; return result; })())`;
  }

  private loopBody(body: string, ind: string): string {
    return this.input.liveEditing
      ? `${ind}  try {\n${body}${ind}  } catch (x) { if (!R.liveCode.lands(x)) throw x; if (x === R.liveCode.break) break; continue; }\n${ind}  e = ctx.entity;\n`
      : body;
  }

  // Loop iterations cost a frame unless the body skips yielding.
  // Frameless loops still need the spin guard to yield when stuck.
  private *loop(header: string, body: RawBlock[], ind: string, frameless = false, id = ''): Generator<void, string, unknown> {
    const depth = this.loopDepth;
    this.loopDepth += 1;
    this.spinning.push(false);
    const inner = this.loopBody(yield* this.compileStack(body, `${ind}  `, `${id}:0`), ind);
    const spins = (this.spinning.pop() ?? false) || frameless;
    this.loopDepth -= 1;
    const label = this.loopLabel(depth);
    const tail = frameless ? '' : `${ind}  yield 0;\n`;
    if (!spins) {
      return `${ind}${label}${header}\n${inner}${tail}${ind}}\n`;
    }
    return (
      `${ind}{ let s${depth} = 0, m${depth} = O.frame();\n` +
      `${ind}${label}${header}\n${this.spinGuard(depth, ind)}${inner}${tail}${ind}} }\n`
    );
  }

  private stopObject(target: string, ind: string): string {
    const line = (code: string) => `${ind}${code}\n`;
    switch (target) {
      case 'all':
        return line('O.stopAll(); O.die();');
      case 'thisOnly':
        return line('O.stopEntity(e); O.die();');
      case 'thisObject':
        return line('O.stopTarget(e); O.die();');
      // Stopping a function's executor leaves its caller running, matching Entry.
      case 'thisThread':
        return line(this.endExecutor());
      case 'otherThread':
        return line('O.stopOtherThreads(e, th);');
      case 'other_objects':
        return line('O.stopOtherTargets(e);');
      default:
        // An unrecognized target falls through, so Entry continues the script.
        return '';
    }
  }

  // Keep the numeric fallback because Entry converts NaN and negative zero to zero at each number slot.
  private num(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      const folded = parseFloat(text(value.constant)) || 0;
      return String(folded);
    }
    return value.kind === 'num' ? `(${value.code} || 0)` : `n(${value.code})`;
  }

  // Timed blocks use Number rather than parseFloat with a zero fallback.
  private numOf(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      return String(number(value.constant));
    }
    return value.kind === 'num' ? value.code : `Number(${value.code})`;
  }

  private str(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      return literal(text(value.constant));
    }
    return value.kind === 'str' ? value.code : `s(${value.code})`;
  }

  private strOf(param: unknown): string {
    return this.str(param);
  }

  private bool(param: unknown): string {
    const value = this.value(param);
    if (value.constant !== undefined) {
      return String(Boolean(value.constant));
    }
    return value.kind === 'bool' ? value.code : `b(${value.code})`;
  }

  private raw(param: unknown): string {
    const value = this.value(param);
    return value.code;
  }

  // Typed numbers arrive as text; parse the ones that read back unchanged once, where only their number matters.
  private numeral(param: unknown): string {
    const value = this.value(param);
    const constant = value.constant;
    return typeof constant === 'string' && isNumber(constant) && String(Number(constant)) === constant ? constant : value.code;
  }

  private field(param: unknown): string {
    if (isBlock(param)) {
      return this.value(param).code;
    }
    return literal(param ?? null);
  }

  private varRef(param: unknown): string {
    const id = text(param);
    const index = this.varIndex.get(id);
    if (index === undefined) {
      this.note(`variable:${id}`);
      return 'null';
    }
    return `${index}`;
  }

  private sharedList(param: unknown): string | null {
    const index = this.varIndex.get(text(param));
    return index !== undefined && this.input.variables[index]!.sharedList ? `V[${index}]` : null;
  }

  private realtime(param: unknown): boolean {
    const index = this.varIndex.get(text(param));
    return index !== undefined && !!this.input.variables[index]!.realtime;
  }

  private tableRef(param: unknown): string {
    const id = text(param);
    const index = this.tableIndex.get(id);
    if (index === undefined) {
      this.note(`table:${id}`);
      return literal(id);
    }
    return `${index}`;
  }

  private funcVarKey(param: unknown): string {
    return literal(text(param));
  }

  private setLocal(param: unknown, value: string): string {
    const name = this.localNames?.get(text(param));
    if (name) return `${name} = ${value}`;
    return `O.setLocalVariable(${this.localNames ? '{}' : 'L'}, ${this.funcVarKey(param)}, ${value})`;
  }

  private value(param: unknown): Value {
    if (!isBlock(param)) {
      if (param === null || param === undefined) {
        return NULL_VALUE;
      }
      return { code: literal(param), kind: typeof param === 'number' ? 'num' : 'any', constant: param as string };
    }
    const value = this.blockValue(param);
    return value.constant !== undefined ? value : { ...value, code: this.marker(param) + value.code };
  }

  private blockValue(block: RawBlock): Value {
    const p = block.params;

    const logistic = /^get_logistic_regression_probability_([1-6])$/.exec(block.type);
    if (logistic) {
      const n = Number(logistic[1]);
      const inputs = Array.from({ length: n }, (_, index) => this.num(p[index * 2 + 1]));
      return { code: `(yield* O.logisticProbability([${inputs.join(', ')}], ${literal(p[n * 2] ?? '')}))`, kind: 'num' };
    }

    const tree = /^(get_predict|is_result)_([1-6])$/.exec(block.type);
    if (tree) {
      const n = Number(tree[2]);
      const inputs = Array.from({ length: n }, (_, index) => this.num(p[index * 2 + 1]));
      const field = tree[1] === 'is_result' ? `, ${literal(p[n * 2] ?? '')}` : '';
      return { code: `(yield* O.decisionTreePredict([${inputs.join(', ')}]${field}))`, kind: tree[1] === 'is_result' ? 'bool' : 'any' };
    }

    const cluster = /^get_cluster_centriod_index_([1-6])$/.exec(block.type);
    if (cluster) {
      const inputs = Array.from({ length: Number(cluster[1]) }, (_, index) => this.num(p[index * 2 + 1]));
      return { code: `(yield* O.clusterPredict([${inputs.join(', ')}]))`, kind: 'num' };
    }

    const regression = /^get_regression_predict_([1-6])$/.exec(block.type);
    if (regression) {
      const inputs = Array.from({ length: Number(regression[1]) }, (_, index) => this.num(p[index * 2 + 1]));
      return { code: `(yield* O.regressionPrediction([${inputs.join(', ')}]))`, kind: 'num' };
    }

    const numberAi = /^(get_number_learning_predict|get_number_learning_predict_param|is_number_learning_group)_([1-6])$/.exec(block.type);
    if (numberAi) {
      const count = Number(numberAi[2]);
      const inputs = Array.from({ length: count }, (_, index) => this.num(p[index * 2 + 1]));
      const mode = numberAi[1] === 'get_number_learning_predict' ? 'class' : numberAi[1] === 'is_number_learning_group' ? 'group' : 'parameter';
      // Entry uses getField for both dropdowns: even a malformed nested block
      // is returned as an object instead of being executed.
      const numberField = (index: number) => literal(p[index] === '__proto__' ? '' : p[index]);
      const args = mode === 'class' ? '' : `, ${numberField(count * 2)}${mode === 'parameter' ? `, ${numberField(count * 2 + 1)}` : ''}`;
      return { code: `(yield* O.numberPrediction([${inputs.join(', ')}], ${literal(mode)}${args}))`, kind: mode === 'group' ? 'bool' : 'any' };
    }

    switch (block.type) {
      case 'message_cast':
        return { code: `O.castMessage(${this.field(p[0])})`, kind: 'any' };
      case 'message_cast_wait':
        // Value slots get the scope immediately after starting the receivers.
        return { code: `(O.castMessageInput(${this.field(p[0])}), {})`, kind: 'any' };
      case 'number':
      case 'text':
        return { code: literal(p[0] ?? ''), kind: 'any', constant: (p[0] ?? '') as string };
      case 'angle':
        return { code: String(number(p[0] ?? 0) || 0), kind: 'num', constant: number(p[0] ?? 0) || 0 };
      case 'True':
        return { code: 'true', kind: 'bool', constant: true };
      case 'False':
        return { code: 'false', kind: 'bool', constant: false };
      case 'get_pictures':
      case 'get_sounds':
        return { code: literal(text(p[0])), kind: 'str', constant: text(p[0]) };
      // Entry table dropdowns store one-based column numbers as text.
      case 'get_table_fields':
        return { code: literal(text(p[0])), kind: 'str', constant: text(p[0]) };
      // Both primitive color pickers hold their color in the first parameter.
      case 'color':
      case 'text_color':
        return { code: literal(text(p[0])), kind: 'str', constant: text(p[0]) };

      case 'calc_basic':
        return this.calcBasic(block);
      case 'calc_rand':
        return { code: `O.random(${this.str(p[1])}, ${this.str(p[3])})`, kind: 'any' };
      case 'calc_operation':
        return { code: `O.mathOp(${this.num(p[1])}, ${this.field(p[3])})`, kind: 'num' };
      case 'quotient_and_mod':
        return {
          code: `O.quotient(${this.num(p[1])}, ${this.num(p[3])}, ${this.field(p[5])})`,
          kind: 'num',
        };
      case 'coordinate_mouse':
        return { code: `O.mouseCoordinate(${this.field(p[1])})`, kind: 'num' };
      case 'coordinate_object':
        return { code: `O.objectProperty(e, ${this.field(p[1])}, ${this.field(p[3])})`, kind: 'any' };
      case 'get_x_coordinate':
        return { code: 'e.getX()', kind: 'num' };
      case 'get_y_coordinate':
        return { code: 'e.getY()', kind: 'num' };
      case 'calc_mod':
        return { code: `(${this.num(p[0])} % ${this.num(p[2])})`, kind: 'num' };
      case 'calc_share':
        return { code: `Math.floor(${this.num(p[0])} / ${this.num(p[2])})`, kind: 'num' };
      // Legacy arithmetic stores operands at indices 0 and 2.
      case 'calc_plus':
        return { code: `(${this.num(p[0])} + ${this.num(p[2])})`, kind: 'num' };
      case 'calc_minus':
        return { code: `(${this.num(p[0])} - ${this.num(p[2])})`, kind: 'num' };
      case 'calc_times':
        return { code: `(${this.num(p[0])} * ${this.num(p[2])})`, kind: 'num' };
      case 'calc_divide':
        return { code: `(${this.num(p[0])} / ${this.num(p[2])})`, kind: 'num' };
      // Resolve FIRST, LAST, and RANDOM only at list read slots.
      case 'options_for_list':
        return { code: this.field(p[0] ?? 'FIRST'), kind: 'any' };
      case 'distance_something':
        return { code: `O.distanceTo(e, ${this.field(p[1])})`, kind: 'num' };
      case 'get_project_timer_value':
        return { code: 'O.timerValue()', kind: 'any' };
      case 'get_date':
        return { code: `O.dateValue(${literal(p[1] ?? null)})`, kind: 'num' };
      case 'get_user_name':
        return { code: 'O.userId()', kind: 'str' };
      case 'get_nickname':
        return { code: 'O.nickname()', kind: 'str' };

      case 'length_of_string':
        return { code: `${this.str(p[1])}.length`, kind: 'num' };
      case 'reverse_of_string':
        return { code: `${this.str(p[1])}.split('').reverse().join('')`, kind: 'str' };
      case 'combine_something':
        return { code: `(${this.str(p[1])} + ${this.str(p[3])})`, kind: 'str' };
      case 'char_at':
        return { code: `O.charAt(${this.str(p[1])}, ${this.num(p[3])})`, kind: 'any' };
      case 'neo_sensor_compare':
      case 'neo_lite_sensor_compare':
        return {
          code: `O.sensorCompare(${this.num(p[0])}, ${literal(p[1] ?? '>')}, ${this.num(p[2])})`,
          kind: 'bool',
        };
      case 'neo_sensor_between':
      case 'neo_lite_sensor_between':
        return {
          code: `O.sensorBetween(${this.num(p[0])}, ${literal(p[1] ?? '<')}, ${this.num(p[2])}, ${literal(p[3] ?? '<')}, ${this.num(p[4])})`,
          kind: 'bool',
        };
      case 'neo_sensor_convert':
      case 'neo_lite_sensor_convert':
      case 'KrcGetAnalogMapping':
      case 'LineCodingGetAnalogMapping':
      case 'ssboard_nano_get_analog_mapping':
        return {
          code: `O.sensorMap(${this.num(p[0])}, ${this.num(p[1])}, ${this.num(p[2])}, ${this.num(p[3])}, ${this.num(p[4])})`,
          kind: 'num',
        };
      case 'orange_get_analog_value_map':
        return {
          code: `O.orangeSensorMap(${this.raw(p[0])}, ${this.num(p[1])}, ${this.num(p[2])}, ${this.raw(p[3])}, ${this.raw(p[4])})`,
          kind: 'num',
        };
      case 'substring':
        return {
          code: `O.substring(${this.str(p[1])}, ${this.num(p[3])}, ${this.num(p[5])})`,
          kind: 'str',
        };
      case 'count_match_string':
        return { code: `(${this.str(p[0])}.split(${this.str(p[2])}).length - 1)`, kind: 'num' };
      case 'index_of_string':
        return { code: `(${this.str(p[1])}.indexOf(${this.str(p[3])}) + 1)`, kind: 'num' };
      case 'replace_string':
        return {
          // Entry evaluates child blocks in parameter order before invoking the block.
          code: `${this.str(p[1])}.split(${this.str(p[3])}).join(${this.str(p[5])})`,
          kind: 'str',
        };
      case 'change_string_case':
        return { code: `O.changeCase(${this.str(p[1])}, ${this.field(p[3])})`, kind: 'str' };
      case 'change_rgb_to_hex':
        return {
          code: `O.rgbToHex(${this.num(p[0])}, ${this.num(p[1])}, ${this.num(p[2])})`,
          kind: 'str',
        };
      case 'change_hex_to_rgb':
        // Entry reads the channel as a field, including malformed nested values.
        return { code: `O.hexToRgb(${this.raw(p[0])}, ${literal(p[1] ?? null)})`, kind: 'any' };
      case 'get_boolean_value':
        return { code: `(${this.raw(p[0])} ? 'TRUE' : 'FALSE')`, kind: 'str' };
      case 'get_block_count':
        this.needsBlockCounts = true;
        return { code: `(yield* O.blockCount(e, ${literal(p[0])}, B))`, kind: 'num' };

      // Translation waits for Entry's service like a function call.
      case 'get_translated_string':
        return {
          // Language slots are dropdown fields, not executable value inputs.
          code: `(yield* O.translate(${literal(p[0] ?? null)}, ${this.str(p[1])}, ${literal(p[2] ?? null)}))`,
          kind: 'str',
        };
      case 'check_language':
        return { code: `(yield* O.detectLanguage(${this.str(p[0])}))`, kind: 'str' };

      case 'is_clicked':
        return { code: 'O.isClicked()', kind: 'bool' };
      case 'is_object_clicked':
        return { code: 'O.isObjectClicked(e)', kind: 'bool' };
      case 'is_press_some_key':
        // A computed key may refer to any key at runtime.
        if (isBlock(p[0])) this.keys = null;
        else this.keys?.add(Number(text(p[0])));
        return { code: `O.isKeyPressed(${this.field(p[0])})`, kind: 'bool' };
      case 'reach_something':
        return { code: `O.touching(e, ${this.field(p[1])})`, kind: 'bool' };
      case 'is_type':
        // TYPE is a dropdown: Entry reads a malformed nested block as a field.
        return { code: `O.isType(${this.str(p[0])}, ${literal(p[2] ?? null)})`, kind: 'bool' };
      case 'boolean_basic_operator':
        return this.compare(block);
      case 'boolean_and_or':
        // Entry evaluates both sides before combining them.
        return {
          code:
            text(p[1] ?? 'AND') === 'AND'
              ? `C.andOf(${this.raw(p[0])}, ${this.raw(p[2])})`
              : `C.orOf(${this.raw(p[0])}, ${this.raw(p[2])})`,
          kind: 'bool',
        };
      // Legacy blocks use getBooleanValue, retaining numeric results.
      case 'boolean_and':
        return { code: `C.legacyLogic(${this.raw(p[0])}, ${this.raw(p[2])}, true)`, kind: 'any' };
      case 'boolean_or':
        return { code: `C.legacyLogic(${this.raw(p[0])}, ${this.raw(p[2])}, false)`, kind: 'any' };
      case 'boolean_equal':
        return { code: `(${this.str(p[0])} === ${this.str(p[2])})`, kind: 'bool' };
      case 'boolean_bigger':
        return { code: `(${this.num(p[0])} > ${this.num(p[2])})`, kind: 'bool' };
      case 'boolean_smaller':
        return { code: `(${this.num(p[0])} < ${this.num(p[2])})`, kind: 'bool' };
      case 'boolean_not':
        return { code: `(!${this.bool(p[1])})`, kind: 'bool' };
      case 'is_boost_mode':
        return { code: 'O.isBoostMode()', kind: 'bool' };
      case 'is_current_device_type':
        return { code: `O.isDeviceType(${this.field(p[0])})`, kind: 'bool' };
      case 'is_touch_supported':
        return { code: 'O.isTouchSupported()', kind: 'bool' };

      case 'get_variable':
        return { code: `O.getVariable(e, ${this.varRef(p[0])})`, kind: 'any' };
      case 'value_of_index_from_list': {
        const list = this.sharedList(p[1]);
        return { code: list ? `O.listItem(${list}, ${this.numeral(p[3])})` : `O.listValue(e, ${this.varRef(p[1])}, ${this.numeral(p[3])})`, kind: 'any' };
      }
      case 'length_of_list':
        return { code: `O.listLength(e, ${this.varRef(p[1])})`, kind: 'num' };
      case 'is_included_in_list':
        return { code: `O.listIncludes(e, ${this.varRef(p[1])}, ${this.str(p[3])})`, kind: 'bool' };
      case 'get_canvas_input_value':
        return { code: 'O.answer()', kind: 'any' };
      case 'get_result_info':
        return { code: `O.decisionTreeInfo(${literal(p[0] ?? null)})`, kind: 'any' };
      case 'model_is_trained': return { code: 'O.learningTrained()', kind: 'any' };
      case 'get_cluster_centriod_count': return { code: 'O.clusterCount()', kind: 'any' };
      case 'get_cluster_centriod_value': return { code: `O.clusterCentroid(${this.num(p[0])}, ${literal(p[1] ?? null)})`, kind: 'any' };
      case 'set_func_variable':
        // Entry executes this statement in value slots, then returns undefined.
        return { code: `(${this.setLocal(p[0], this.raw(p[1]))}, undefined)`, kind: 'any' };
      case 'test_result':
        return { code: 'O.learningClass()', kind: 'str' };
      case 'get_regression_accuracy':
        return { code: 'O.regressionAccuracy()', kind: 'any' };
      case 'is_group':
        return { code: `O.learningIsGroup(${this.num(p[0])})`, kind: 'bool' };
      case 'accuracy_of_result':
        return { code: `O.learningProbability(${this.num(p[0])})`, kind: 'num' };
      case 'speech_to_text_get_value':
        return { code: 'O.sttValue()', kind: 'any' };
      case 'check_microphone':
        return { code: '(yield* O.checkMicrophone())', kind: 'bool' };
      case 'get_microphone_volume':
        return { code: '(yield* O.microphoneVolume())', kind: 'num' };
      case 'get_func_variable':
        // Entry.Func.getValue falls back to zero for absent or falsy local values.
        if (this.localNames) {
          const name = this.localNames.get(text(p[0]));
          return name ? { code: `(${name} || 0)`, kind: 'any' } : { code: '0', kind: 'any' };
        }
        return { code: `(Object.hasOwn(L, ${this.funcVarKey(p[0])}) ? L[${this.funcVarKey(p[0])}] || 0 : 0)`, kind: 'any' };

      case 'text_read':
        return { code: `O.readText(e, ${this.field(p[0])})`, kind: 'str' };

      case 'get_table_count':
        return { code: `O.tableCount(${this.tableRef(p[0])}, ${this.str(p[1])})`, kind: 'num' };
      case 'get_value_from_table':
        return {
          code: `O.tableValue(${this.tableRef(p[0])}, ${this.num(p[1])}, ${this.raw(p[2])})`,
          kind: 'any',
        };
      case 'get_value_from_last_row':
        return { code: `O.tableLastValue(${this.tableRef(p[0])}, ${this.raw(p[1])})`, kind: 'any' };
      case 'get_value_from_cell':
        return { code: `O.tableCellValue(${this.tableRef(p[0])}, ${this.raw(p[1])})`, kind: 'any' };
      case 'calc_values_from_table':
        return {
          // Entry evaluates child blocks first, then reads the original dropdown field.
          code: `O.tableCalc(${this.tableRef(p[0])}, ${this.raw(p[1])}, ${isBlock(p[2]) ? `(${this.raw(p[2])}, null)` : this.field(p[2])})`,
          kind: 'num',
        };
      case 'get_coefficient':
        return {
          code: `O.tableCoefficient(${this.tableRef(p[0])}, ${this.raw(p[1])}, ${this.raw(p[2])})`,
          kind: 'any',
        };
      case 'get_value_v_lookup':
        return {
          code: `O.tableLookup(${this.tableRef(p[0])}, ${this.raw(p[1])}, ${this.raw(p[2])}, ${this.raw(p[3])})`,
          kind: 'any',
        };

      case 'get_sound_volume':
        return { code: 'O.volume()', kind: 'num' };
      case 'get_sound_speed':
        return { code: 'O.speed()', kind: 'num' };
      case 'get_sound_duration':
        // Entry evaluates the child, but looks up the original dropdown field.
        return { code: `O.soundDuration(e, ${isBlock(p[1]) ? `(${this.raw(p[1])}, undefined)` : this.field(p[1])})`, kind: 'any' };

      // A function header's slot has no effect of its own: its two slots are read and it holds undefined.
      case 'function_field_string':
      case 'function_field_boolean': {
        const reads = [p[0], p[1]].filter(isBlock).map((param) => this.fieldRead(param));
        return reads.length ? { code: `(${reads.join(', ')}, undefined)`, kind: 'any' } : NULL_VALUE;
      }

      default: {
        const expansion = expansionBlock(block.type);
        if (expansion) {
          const args = expansion.slots.map((slot, index) => slot === 'value'
            ? this.raw(p[index])
            : this.field(p[index]));
          return {
            code: `(yield* O.expansion(${literal(block.type)}, [${args.join(', ')}]))`,
            kind: expansion.kind === 'boolean' ? 'bool' : 'any',
          };
        }
        if (block.type.startsWith('func_')) {
          return { code: this.callFunction(block, '', true).code, kind: 'any' };
        }
        const slot = this.paramSlots?.get(block.type);
        if (slot !== undefined) {
          return { code: `P[${slot}]`, kind: 'any' };
        }
        if (RESERVED_PARAM.test(block.type)) {
          return NULL_VALUE;
        }
        const parked = this.parkedStatement(block);
        if (parked) return parked;
        this.note(block.type);
        return NULL_VALUE;
      }
    }
  }

  private calcBasic(block: RawBlock): Value {
    const operator = text(block.params[1] ?? 'PLUS');
    const left = block.params[0];
    const right = block.params[2];
    if (operator === 'PLUS') {
      return { code: `C.calcPlus(${this.numeral(left)}, ${this.numeral(right)})`, kind: 'any' };
    }
    const l = this.num(left);
    const r = this.num(right);
    switch (operator) {
      case 'MINUS':
        return { code: folded(subNum, l, r) ?? `C.subNum(${l}, ${r})`, kind: 'num' };
      case 'MULTI':
        return { code: folded(mulNum, l, r) ?? `C.mulNum(${l}, ${r})`, kind: 'num' };
      default:
        return { code: `C.divNum(${l}, ${r})`, kind: 'num' };
    }
  }

  private compare(block: RawBlock): Value {
    const left = this.numeral(block.params[0]);
    const right = this.numeral(block.params[2]);
    const table: Record<string, string> = {
      EQUAL: 'cmpEqual',
      NOT_EQUAL: 'cmpNotEqual',
      GREATER: 'cmpGreater',
      LESS: 'cmpLess',
      GREATER_OR_EQUAL: 'cmpGreaterEqual',
      LESS_OR_EQUAL: 'cmpLessEqual',
    };
    const fn = pick(table, text(block.params[1] ?? 'EQUAL'));
    // Entry evaluates both inputs even when an unrecognized dropdown value
    // makes the comparison return undefined.
    return fn
      ? { code: `C.${fn}(${left}, ${right})`, kind: 'bool' }
      : { code: `(${left}, ${right}, undefined)`, kind: 'any' };
  }

  private callFunction(block: RawBlock, ind: string, asValue: boolean): { code: string } {
    const id = block.type.slice('func_'.length);
    const index = this.funcIndex.get(id);
    if (index === undefined) {
      this.note(block.type);
      return { code: asValue ? 'undefined' : `${ind}${comment(`missing ${block.type}`)}\n` };
    }
    if (!asValue && this.definition(this.input.functions[index]!)?.[0]?.type === 'function_create_value') return { code: '' };
    // Preserve empty argument slots so later arguments keep their declaration indices.
    const args = block.params.map((param) => this.raw(param));
    if (this.direct.has(index)) {
      this.callees?.add(index);
      const code = `FP[${index}](e, th, [${args.join(', ')}])`;
      return { code: asValue ? code : `${ind}${code};\n` };
    }
    // Yield calls onto the thread's stack so recursion does not grow the JS stack.
    const inputs = `[${args.join(', ')}]`;
    const frame = `${this.input.liveEditing ? 'R.liveCode.functions' : 'F'}[${index}](e, th, ${inputs})`;
    const refresh = !asValue && block.params.some(isBlock) ? this.liveCheck(`inputs:${block.id}`, inputs) : '';
    const call = `(yield ${refresh ? `th.reenter(${frame}, function* () { ${refresh}; })` : frame})`;
    return { code: asValue ? call : `${ind}${call};\n` };
  }

  private note(type: string): void {
    this.unknown.set(type, (this.unknown.get(type) ?? 0) + 1);
  }
}

export { parseScript, findFunctionDefine, functionBody, collectParams } from './blocks.ts';
