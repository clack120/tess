import { isBlock, isOptimizableGlobal, scalarInitialValue, visitBlocks, visitStrings } from './optimize-blocks.ts';
import type { EntryBlock, EntryParam, EntryProject } from './types.ts';

type Literal = Pick<EntryBlock, 'type' | 'params'>;
type Facts = Map<string, Literal & { dependsOn?: readonly string[] }>;

const ARITHMETIC = new Set(['PLUS', 'MINUS', 'MULTI', 'DIVIDE']);
const BOOLEAN_REPORTERS = new Set(['True', 'False', 'boolean_not', 'boolean_and_or', 'boolean_basic_operator']);
const PURE_REPORTERS = new Set([
  ...BOOLEAN_REPORTERS, 'number', 'text', 'get_variable', 'get_func_variable',
  'calc_basic', 'value_of_index_from_list', 'length_of_list',
]);
const IMMEDIATE_INPUTS = new Set(['set_variable', 'set_func_variable', 'dialog', 'text_write', 'text_append']);

function scalarKey(type: string, id: string): string {
  return type.endsWith('_func_variable') ? `local:${id}` : `variable:${id}`;
}

function safeInteger(value: EntryParam | undefined): number | undefined {
  if (!isBlock(value) || value.type !== 'number') return;
  const text = String(value.params?.[0]);
  if (!/^-?(0|[1-9][0-9]*)$/.test(text) || text === '-0') return;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : undefined;
}

function literalValue(block: EntryParam | undefined): Literal | undefined {
  if (!isBlock(block)) return undefined;
  if (block.type === 'True' || block.type === 'False' || safeInteger(block) !== undefined) {
    return { type: block.type, params: block.params };
  }
  return undefined;
}

function booleanLiteral(value: EntryParam | undefined): boolean | undefined {
  if (!isBlock(value)) return undefined;
  if (value.type === 'True') return true;
  if (value.type === 'False') return false;
  return undefined;
}

function boolean(value: boolean): Literal {
  return { type: value ? 'True' : 'False', params: [null] };
}

function number(value: number): Literal {
  // A number block with a string field reports text. Keep arithmetic results as numbers.
  return { type: 'number', params: [value] };
}

function comparison(left: number, operator: EntryParam | undefined, right: number): boolean | undefined {
  switch (operator) {
    case 'EQUAL': return left === right;
    case 'NOT_EQUAL': return left !== right;
    case 'LESS': return left < right;
    case 'LESS_OR_EQUAL': return left <= right;
    case 'GREATER': return left > right;
    case 'GREATER_OR_EQUAL': return left >= right;
    default: return undefined;
  }
}

function arithmetic(left: number, operator: EntryParam | undefined, right: number): number | undefined {
  let value: number;
  switch (operator) {
    case 'PLUS': value = left + right; break;
    case 'MINUS': value = left - right; break;
    case 'MULTI': value = left * right; break;
    case 'DIVIDE':
      if (!right || left % right !== 0) return undefined;
      value = left / right;
      break;
    default: return undefined;
  }
  return Number.isSafeInteger(value) && !Object.is(value, -0) ? value : undefined;
}

function immutableData(
  project: EntryProject, threads: EntryBlock[][][], raw: ReadonlySet<string>, keepVariables: ReadonlySet<string>,
) {
  const scalarWrites = new Map<string, number>();
  const singleWrites = new Set<string>();
  const constantScalars = new Map<string, Literal>();
  const lists = new Map<string, readonly { data: string | number | boolean }[]>();
  // General-form blocks can carry references outside the generated block shapes.
  if (raw.size) return { singleWrites, constantScalars, lists };

  for (const variable of project.variables) {
    if (!isOptimizableGlobal(variable, keepVariables)) continue;
    if (variable.variableType === 'variable') scalarWrites.set(variable.id, 0);
    if (variable.variableType === 'list' && variable.array) lists.set(variable.id, variable.array);
  }
  const excludeOpaqueReference = (value: string) => {
    scalarWrites.delete(value);
    lists.delete(value);
  };
  const { objects, functions, variables, ...metadata } = project;
  visitStrings(metadata, excludeOpaqueReference);
  for (const { script, ...object } of objects) visitStrings(object, excludeOpaqueReference);
  for (const { content, ...definition } of functions) visitStrings(definition, excludeOpaqueReference);
  for (const { id, ...variable } of variables) visitStrings(variable, excludeOpaqueReference);

  visitBlocks(threads, block => {
    // Computed selectors are only emitted by the general form. Generated uses have fixed IDs.
    block.params.forEach((param, index) => {
      if (typeof param !== 'string') return;
      const writes = scalarWrites.get(param);
      if (writes !== undefined) {
        if (index === 0 && block.type === 'set_variable') {
          scalarWrites.set(param, writes + 1);
        } else if (index !== 0 || block.type !== 'get_variable') {
          scalarWrites.delete(param);
        }
      }
      if (lists.has(param) && (index !== 1 || !['value_of_index_from_list', 'length_of_list'].includes(block.type))) {
        lists.delete(param);
      }
    });
  });
  for (const variable of variables) {
    const writes = scalarWrites.get(variable.id);
    if (writes === 1) singleWrites.add(variable.id);
    if (writes !== 0) continue;
    const value = scalarInitialValue(variable.value);
    if (typeof value === 'boolean') constantScalars.set(variable.id, boolean(value));
    if (typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)) {
      constantScalars.set(variable.id, number(value));
    }
  }
  return { singleWrites, constantScalars, lists };
}

export function foldControlFlow(
  project: EntryProject, threads: EntryBlock[][][], raw: ReadonlySet<string>, keepVariables: ReadonlySet<string>,
): EntryBlock[][][] {
  const { singleWrites, constantScalars, lists } = immutableData(project, threads, raw, keepVariables);
  const numericLists = new Set([...lists].filter(([, rows]) => rows.every(({ data }) =>
    typeof data === 'number' && Number.isFinite(data) && !Object.is(data, -0))).map(([id]) => id));
  const realtime = new Set(project.variables.filter(variable => variable.isRealTime).map(variable => variable.id));

  function indexedRead(value: EntryParam | undefined) {
    if (!isBlock(value) || value.type !== 'value_of_index_from_list' || raw.has(value.id)) return undefined;
    const list = value.params[1], index = value.params[3];
    if (typeof list !== 'string' || !numericLists.has(list)
        || !isBlock(index) || index.type !== 'get_func_variable' || raw.has(index.id)) return undefined;
    const id = index.params[0];
    return typeof id === 'string' ? { key: `list:${JSON.stringify([list, id])}`, index: id } : undefined;
  }

  function pure(value: EntryParam): boolean {
    if (!isBlock(value)) return true;
    if (raw.has(value.id) || !PURE_REPORTERS.has(value.type) || value.statements.length) return false;
    if (value.type === 'get_variable' && realtime.has(String(value.params[0]))) return false;
    if ((value.type === 'value_of_index_from_list' || value.type === 'length_of_list')
        && realtime.has(String(value.params[1]))) return false;
    if (value.type === 'calc_basic' && !ARITHMETIC.has(String(value.params[1]))) return false;
    return value.params.every(pure);
  }

  function fold(block: EntryBlock): Literal | undefined {
    const [left, operator, right] = block.params;
    if (block.type === 'boolean_not') {
      const value = booleanLiteral(operator);
      return value === undefined ? undefined : boolean(!value);
    }
    if (block.type === 'boolean_and_or') {
      const a = booleanLiteral(left), b = booleanLiteral(right);
      if (a !== undefined && b !== undefined) {
        if (operator === 'AND') return boolean(a && b);
        if (operator === 'OR') return boolean(a || b);
      }
    }
    if (block.type === 'calc_basic' || block.type === 'boolean_basic_operator') {
      const a = safeInteger(left), b = safeInteger(right);
      if (a === undefined || b === undefined) return undefined;
      const value = block.type === 'calc_basic' ? arithmetic(a, operator, b) : comparison(a, operator, b);
      if (typeof value === 'boolean') return boolean(value);
      if (typeof value === 'number') return number(value);
    }
    if ((block.type === 'length_of_list' || block.type === 'value_of_index_from_list') && typeof operator === 'string') {
      const list = lists.get(operator);
      if (!list) return undefined;
      if (block.type === 'length_of_list') return number(list.length);
      const index = safeInteger(block.params[3]);
      const item = index === undefined ? undefined : list[index - 1];
      if (typeof item?.data === 'number' && Number.isFinite(item.data) && !Object.is(item.data, -0)) return number(item.data);
      if (typeof item?.data === 'boolean') return boolean(item.data);
    }
    return undefined;
  }

  function expression(block: EntryBlock, facts: Facts): EntryBlock {
    if (raw.has(block.id)) return block;
    if (block.type === 'get_variable' || block.type === 'get_func_variable') {
      const id = block.params[0];
      if (typeof id === 'string') {
        const value = facts.get(scalarKey(block.type, id))
          ?? (block.type === 'get_variable' ? constantScalars.get(id) : undefined);
        if (value) return { ...block, ...value };
      }
    }
    const params = block.params.map(param => isBlock(param) ? expression(param, facts) : param);
    const statements = block.statements.map(stack => stack ? body(stack, new Map()) : stack);
    if ((block.type === 'function_create_value' || block.type === 'function_create')
        && block.statements[0]?.length && !statements[0]?.length) {
      // Empty function bodies can use a different scheduling path in Entry.
      statements[0] = block.statements[0];
    }
    const result = { ...block, params, statements };
    if (params.some(param => isBlock(param) && raw.has(param.id))) return result;
    if (block.type === 'boolean_and_or') {
      const [left, operator, right] = params;
      const neutral = operator === 'AND' ? true : operator === 'OR' ? false : undefined;
      if (neutral !== undefined) {
        const operand = booleanLiteral(left) === neutral ? right : booleanLiteral(right) === neutral ? left : undefined;
        if (isBlock(operand) && BOOLEAN_REPORTERS.has(operand.type) && !operand.comment) {
          return { ...result, type: operand.type, params: operand.params, statements: operand.statements };
        }
      }
    }
    const value = fold(result);
    if (value) return { ...result, ...value };
    const read = indexedRead(result);
    const cached = read && facts.get(read.key);
    return cached ? { ...result, type: cached.type, params: cached.params } : result;
  }

  function branch(block: EntryBlock, facts: Facts): EntryBlock[] {
    const predicate = block.params[0];
    if (predicate !== undefined && !pure(predicate)) facts.clear();
    // Non-boolean reporters are subject to the condition slot's own coercion.
    const candidate = isBlock(predicate) ? expression(predicate, facts) : predicate;
    const condition = isBlock(candidate) && BOOLEAN_REPORTERS.has(candidate.type) ? candidate : predicate;
    const constant = isBlock(condition) && !raw.has(condition.id) ? booleanLiteral(condition) : undefined;
    if (!block.comment && constant !== undefined) {
      const chosen = body(block.statements[constant ? 0 : 1] ?? [], facts);
      if (chosen.length && (block.x || block.y)) {
        return [{ ...chosen[0]!, x: block.x, y: block.y }, ...chosen.slice(1)];
      }
      return chosen;
    }

    const consequent = new Map(facts);
    const alternate = new Map(facts);
    const statements = [body(block.statements[0] ?? [], consequent)];
    if (block.type === 'if_else') statements.push(body(block.statements[1] ?? [], alternate));
    facts.clear();
    for (const [key, value] of consequent) {
      const other = alternate.get(key);
      if (value.type === other?.type && Object.is(value.params[0], other.params[0])) facts.set(key, value);
    }
    return [{ ...block, params: [condition ?? null, ...block.params.slice(1)], statements }];
  }

  function body(stack: EntryBlock[], facts: Facts): EntryBlock[] {
    const output: EntryBlock[] = [];
    for (const original of stack) {
      if (raw.has(original.id)) {
        facts.clear();
        output.push(original);
        continue;
      }
      if (original.type === '_if' || original.type === 'if_else') {
        const optimized = branch(original, facts);
        output.push(...optimized);
        if (terminates(optimized.at(-1))) break;
        continue;
      }
      // Calls can evaluate their arguments later. Keep facts out of calls, waits and loop headers.
      const waits = original.type === 'set_variable' && realtime.has(String(original.params[0]));
      const immediate = !waits && IMMEDIATE_INPUTS.has(original.type) && original.params.every(pure);
      if (!immediate) facts.clear();
      const block = expression(original, facts);
      output.push(block);
      if (terminates(block)) break;

      const id = block.params[0];
      const local = block.type === 'set_func_variable';
      if (typeof id !== 'string' || (!local && block.type !== 'set_variable')) continue;
      const key = scalarKey(block.type, id);
      const input = block.params[1];
      if (local) {
        for (const [readKey, fact] of facts) if (fact.dependsOn?.includes(id)) facts.delete(readKey);
        const read = indexedRead(input);
        // Function-local reads coerce false/empty values. Only reuse an indexed read from a numeric list.
        if (read && read.index !== id) {
          facts.set(read.key, { type: 'get_func_variable', params: [id, null], dependsOn: [id, read.index] });
        }
      }
      const value = isBlock(input) && !raw.has(input.id) ? literalValue(input) : undefined;
      // Reads of a false function local return zero in Entry.
      if (value && (local ? value.type !== 'False' : singleWrites.has(id))) {
        const previous = facts.get(key);
        if (local && !block.comment && previous?.type === value.type && Object.is(previous.params[0], value.params[0])) {
          output.pop();
        }
        facts.set(key, value);
      } else facts.delete(key);
    }
    return output;
  }

  function terminates(block: EntryBlock | undefined): boolean {
    return !!block && !raw.has(block.id) && (
      (block.type === 'stop_object' && ['thisThread', 'thisOnly', 'thisObject', 'all'].includes(String(block.params[0])))
      || (block.type === 'if_else' && terminates(block.statements[0]?.at(-1)) && terminates(block.statements[1]?.at(-1)))
    );
  }

  return threads.map(stacks => stacks.map(stack => body(stack, new Map())));
}
