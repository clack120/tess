import { parseEntryBlockData, referenceKind } from '@entropy/core';
import type { Context } from './context.ts';
import type { CompileOptions, EntryBlock, EntryProject, EntryVariable } from './types.ts';
import { isBlock, isOptimizableGlobal, scalarInitialValue, visitStrings } from './optimize-blocks.ts';
import { foldControlFlow } from './optimize-flow.ts';

const BANK_CAPACITY = 1024;
const BANK_NAME = '[Entropy] scalar bank';

const MAP_SUFFIX = ' [map]';
const MAP_PREFIX = 'Entropy:slots:2:';

// Bind the trailer to the bank and slot count. IDs may change during a round trip.
function mapHeader(bankName: string, count: number, row: string): string {
  const text = bankName + '\n' + count + '\n' + row;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return MAP_PREFIX + count + ':' + (hash >>> 0).toString(16).padStart(8, '0') + ':';
}

/** Return original Entry display names in slot order. Decode once per bank in a debugger. */
export function scalarBankNames(
  project: Pick<EntryProject, 'entropyScalarMap'> & Partial<Pick<EntryProject, 'variables'>>,
  bankName: string,
): string[] | undefined {
  let row = project.entropyScalarMap?.[bankName];
  if (row === undefined) {
    if (!bankName.startsWith(BANK_NAME + ' ') || !bankName.endsWith(MAP_SUFFIX)) return;
    const items = project.variables?.find(v => v.variableType === 'list' && v.object === null && v.name === bankName)?.array;
    const tail = items?.at(-1)?.data;
    if (!items || typeof tail !== 'string' || !tail.startsWith(MAP_PREFIX)) return;
    const count = items.length - 1;
    if (count < 1 || count > BANK_CAPACITY) return;
    const end = tail.indexOf(':', MAP_PREFIX.length + String(count).length + 1);
    if (end < 0) return;
    row = tail.slice(end + 1);
    if (tail.slice(0, end + 1) !== mapHeader(bankName, count, row) || row.split('\n').length !== count) return;
  }
  return typeof row === 'string'
    ? row.split('\n').map(name => name.replaceAll('%0A', '\n').replaceAll('%0D', '\r').replaceAll('%25', '%'))
    : undefined;
}

function observesExecution(value: EntryBlock[][]): boolean {
  return value.some(thread => thread.some(observesBlock));
}

function observesBlock(block: EntryBlock): boolean {
  return block.type === 'get_block_count' || block.type === 'check_block_execution'
    || (Array.isArray(block.params) && block.params.some(param => isBlock(param) && observesBlock(param)))
    || (Array.isArray(block.statements) && block.statements.some(stack =>
      Array.isArray(stack) && stack.some(child => isBlock(child) && observesBlock(child))));
}

function bankScalars(
  project: EntryProject, scripts: EntryBlock[][][], functions: EntryBlock[][][],
  ctx: Context, keepVariables: ReadonlySet<string>, mapMode: CompileOptions['scalarBankMap'],
) {
  const candidates = new Map<string, EntryVariable['value']>();
  for (const variable of project.variables) {
    if (variable.variableType !== 'variable' || !isOptimizableGlobal(variable, keepVariables)) continue;
    // Apply the scalar constructor's initial coercion before storing a raw list item.
    const value = scalarInitialValue(variable.value);
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    candidates.set(variable.id, value);
  }

  function inspect(value: unknown, rewrite: boolean): void {
    if (candidates.size === 0) return;
    if (typeof value === 'string') {
      candidates.delete(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) inspect(item, rewrite);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (isBlock(value)) {
      rewrite &&= !ctx.rawBlockIds.has(value.id);
      if (referenceKind(value.type, 0) === 'variable' && typeof value.params?.[0] !== 'string') {
        // An unresolved selector can address any variable.
        candidates.clear();
        return;
      }
      const rewritableAccess = rewrite && (value.type === 'get_variable' || value.type === 'set_variable');
      for (const [field, child] of Object.entries(value)) {
        if (field === 'id') continue;
        if (field === 'params' && rewritableAccess) inspect(value.params.slice(1), true);
        else inspect(child, rewrite && (field === 'params' || field === 'statements'));
      }
    } else {
      for (const child of Object.values(value)) inspect(child, false);
    }
  }

  inspect(scripts, true);
  inspect(functions, true);
  const { objects, functions: definitions, variables, ...metadata } = project;
  inspect(metadata, false);
  for (const { script, ...object } of objects) inspect(object, false);
  for (const { content, ...definition } of definitions) inspect(definition, false);
  for (const { id, ...variable } of variables) inspect(variable, false);
  if (!candidates.size) return;

  const slots = new Map<string, { bank: EntryVariable; index: number }>();
  const banks: EntryVariable[] = [];
  const names = new Set(variables.map(variable => variable.name));
  const originalNames = mapMode ? new Map(variables.map(v => [v.id, v.name])) : undefined;
  const members = [...candidates];
  let serial = 1;
  for (let start = 0; start < members.length; start += BANK_CAPACITY) {
    const suffix = mapMode === 'embedded' ? MAP_SUFFIX : '';
    let name = `${BANK_NAME} ${serial++}${suffix}`;
    while (names.has(name)) name = `${BANK_NAME} ${serial++}${suffix}`;
    const chunk = members.slice(start, start + BANK_CAPACITY);
    const bank: EntryVariable = {
      id: ctx.newId(), name, variableType: 'list', object: null,
      value: 0, visible: false, isCloud: false, isRealTime: false, cloudDate: false,
      x: 0, y: 0, width: 100, height: 120,
      array: chunk.map(([, data]) => ({ data })),
    };
    banks.push(bank);
    if (originalNames) {
      const row = chunk.map(([id]) => originalNames.get(id)!
        .replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')).join('\n');
      // Generated accesses use fixed 1-based slots. The trailer is never read by game code.
      if (mapMode === 'embedded') bank.array!.push({ data: mapHeader(name, chunk.length, row) + row });
      else (project.entropyScalarMap ??= {})[name] = row;
    }
    chunk.forEach(([id], index) => slots.set(id, { bank, index: index + 1 }));
  }

  function rewrite(block: EntryBlock): EntryBlock {
    if (ctx.rawBlockIds.has(block.id)) return block;
    const params = block.params?.map(param => isBlock(param) ? rewrite(param) : param);
    const statements = block.statements?.map(stack => stack?.map(rewrite) ?? stack);
    const current = { ...block, params, statements };
    const target = typeof params?.[0] === 'string' ? slots.get(params[0]) : undefined;
    if (!target || (block.type !== 'get_variable' && block.type !== 'set_variable')) return current;
    const index = ctx.number(target.index);
    if (ctx.sourceMap[block.id]) ctx.sourceMap[index.id] = ctx.sourceMap[block.id]!;
    return block.type === 'get_variable'
      ? { ...current, type: 'value_of_index_from_list', params: [null, target.bank.id, null, index, null] }
      : { ...current, type: 'change_value_list_index', params: [target.bank.id, index, params![1]!, null] };
  }

  // Native Entry looks up lists by a linear scan. Keep existing list positions,
  // including the lookup order explicitly selected by an `order` declaration.
  project.variables = [...variables.filter(variable => !slots.has(variable.id)), ...banks];
  return rewrite;
}

function pruneUnreachable(
  project: EntryProject, scripts: EntryBlock[][][], contents: EntryBlock[][][],
  ctx: Context, keepVariables: ReadonlySet<string>,
): EntryBlock[][][] {
  if (ctx.rawBlockIds.size) return contents;
  const indices = new Map(project.functions.map((fn, index) => [fn.id, index]));
  const reachable = new Set<number>();
  const pending: number[] = [];
  const unusedData = new Set(project.variables.filter(variable =>
    (variable.variableType === 'variable' || variable.variableType === 'list')
    && isOptimizableGlobal(variable, keepVariables),
  ).map(variable => variable.id));

  function scan(value: unknown): void {
    visitStrings(value, (value) => {
      const id = value.startsWith('func_') ? value.slice(5) : value;
      const index = indices.get(id);
      if (index !== undefined && !reachable.has(index)) {
        reachable.add(index);
        pending.push(index);
      }
      unusedData.delete(value);
    });
  }

  const { objects, functions, variables, ...metadata } = project;
  scan(scripts);
  scan(metadata);
  for (const { script, ...object } of objects) scan(object);
  for (const { id, ...variable } of variables) scan(variable);
  for (let i = 0; i < pending.length; i++) {
    const index = pending[i]!;
    const { content, id, ...definition } = functions[index]!;
    scan(definition);
    scan(contents[index]);
  }
  project.functions = functions.filter((_, index) => reachable.has(index));
  project.variables = variables.filter(variable => !unusedData.has(variable.id));
  return contents.filter((_, index) => reachable.has(index));
}

export function optimizeProject(project: EntryProject, ctx: Context, options: CompileOptions): void {
  let scripts = project.objects.map(object => parseEntryBlockData<EntryBlock>(object.script));
  let functions = project.functions.map(fn => parseEntryBlockData<EntryBlock>(fn.content));
  if (scripts.some(observesExecution) || functions.some(observesExecution)) return;

  const keepVariables = new Set(options.keepVariables);
  if (options.optimize) {
    functions = pruneUnreachable(project, scripts, functions, ctx, keepVariables);
    const optimized = foldControlFlow(project, [...scripts, ...functions], ctx.rawBlockIds, keepVariables);
    scripts = optimized.slice(0, scripts.length);
    functions = pruneUnreachable(project, scripts, optimized.slice(scripts.length), ctx, keepVariables);
  }
  const bankAccess = options.scalarBanks || options.scalarBankMap
    ? bankScalars(project, scripts, functions, ctx, keepVariables, options.scalarBankMap) : undefined;
  const serialize = (threads: EntryBlock[][]) =>
    JSON.stringify(bankAccess ? threads.map(thread => thread.map(bankAccess)) : threads);
  if (options.optimize || bankAccess) {
    project.objects.forEach((object, index) => { object.script = serialize(scripts[index]!); });
    project.functions.forEach((fn, index) => { fn.content = serialize(functions[index]!); });
  }
}
