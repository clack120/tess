import { ProjectReader } from './reader.ts';
import { metaString, positionLine, threadLines } from './raw.ts';
import { normalizeCreate } from './exact.ts';
import { predictRaw } from './predict.ts';
import { compileResult, describeRemaining, locateDifferences, seedPrediction } from './check.ts';
import { createCompileCache } from '../../compiler/src/index.ts';
import { imageSize } from '../../compiler/src/assets.ts';
import { append, safeIdentifier, entropyString, entropyNumber, entropyLiteral, displayNamePart, resourceInfo } from './ident.ts';
import {
  autoParamName, KEY_CODES, STORE_PREFIX, STORE_SAVE_ASYNC_FUNCTION,
  STORE_SAVE_FUNCTION, tableRowCells, tableRows,
} from '@entropy/core';
import { blocksToLines, commentLines, indent, functionDeclarationLines, colorExpr } from './stmt.ts';
import type {
  BlockSlot, DecompileContext, DecompileOptions, DecompileResult, PassState,
  FunctionField, FunctionLocal, RawBlock, RawEntity,
  ResourceInfo, TableInfo, TarEntry, VarInfo,
} from './types.ts';

const REVERSE_KEY_NAME: Record<string, string> = {};
for (const [name, code] of Object.entries(KEY_CODES)) {
  if (!(String(code) in REVERSE_KEY_NAME)) REVERSE_KEY_NAME[String(code)] = name;
}

// Preserve unnamed key codes as numbers so key scripts survive decompilation.
function keyName(code: unknown): string | null {
  const text = String(code ?? '').trim();
  return REVERSE_KEY_NAME[text] ?? (/^[0-9]{1,3}$/.test(text) ? text : null);
}

// The blank 1x1 image takes its actual size from project.json dimensions.
const BLANK_IMAGE = /(?:^|\/)images\/_1x1\.png$/;

// Entry's saved PNG preserves framing that its recentered SVG may lose.
function capturedPngFor(fileurl: string | undefined, entriesByPath: Map<string, Uint8Array>): string | null {
  if (!fileurl || !/\.svg$/i.test(fileurl)) return null;
  const png = `${fileurl.slice(0, -4)}.png`;
  return entriesByPath.has(png) ? png : null;
}

// Prefer SVG only when its size, canvas bounds, and content preserve the saved drawing.
function vectorIsBetter(
  svg: Uint8Array | undefined,
  dimension: { width?: number; height?: number } | undefined,
): boolean {
  const size = svgSize(svg);
  if (!size || !svg) return false;
  if (size.width > PAINT_CANVAS.width || size.height > PAINT_CANVAS.height) return false;
  // Allow one pixel of difference for rounding during save.
  if (!(Math.abs(size.width - (dimension?.width ?? NaN)) <= SIZE_SLACK)) return false;
  if (!(Math.abs(size.height - (dimension?.height ?? NaN)) <= SIZE_SLACK)) return false;
  // Scan the whole SVG because embedded raster images can appear far beyond its header.
  return !hasTag(svg, "image") && !hasTag(svg, "text");
}

// Match tag boundaries so textPath does not count as text.
function hasTag(bytes: Uint8Array, name: string): boolean {
  const lower = name.toLowerCase();
  const upper = name.toUpperCase();
  for (let at = 0; at < bytes.length; at += 1) {
    if (bytes[at] !== 0x3c) continue;
    let match = true;
    for (let i = 0; i < lower.length; i += 1) {
      const byte = bytes[at + 1 + i];
      if (byte !== lower.charCodeAt(i) && byte !== upper.charCodeAt(i)) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    const after = bytes[at + 1 + lower.length];
    if (after === undefined) continue;
    if (after === 0x3e || after <= 0x20) return true;
  }
  return false;
}

// The picture type the compiler gives a file by its extension (assets.ts), and the dimension fields that are not carried as extras.
const IMAGE_TYPES: Record<string, string> = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.gif': 'gif', '.svg': 'svg', '.bmp': 'bmp' };
const DIMENSION_KEYS = new Set(['width', 'height', 'scaleX', 'scaleY', 'type']);

const PAINT_CANVAS = { width: 960, height: 540 };
// Allow this size difference when comparing vectors with saved dimensions.
const SIZE_SLACK = 1;

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

// Keep long static declarations out of the code people edit most often.
const DECLARATION_FILE_LINES = 20;

function headText(bytes: Uint8Array, limit: number): string {
  return decoder.decode(bytes.subarray(0, limit));
}

function encodeText(text: string): Uint8Array {
  return encoder.encode(text);
}

function extnameOf(file: string): string {
  const name = file.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

function svgSize(svg: Uint8Array | undefined): { width: number; height: number } | null {
  if (!svg) return null;
  const head = headText(svg, 2048);
  const width = /\swidth\s*=\s*["']([\d.]+)/.exec(head);
  const height = /\sheight\s*=\s*["']([\d.]+)/.exec(head);
  if (width && height) return { width: Number(width[1]), height: Number(height[1]) };
  const box = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(head);
  return box ? { width: Number(box[1]), height: Number(box[2]) } : null;
}

function mapOf(
  outer: Map<string, Map<string, string>>,
  functionId: string,
): Map<string, string> {
  let inner = outer.get(functionId);
  if (!inner) {
    inner = new Map();
    outer.set(functionId, inner);
  }
  return inner;
}

function declaresLocal(ctx: DecompileContext, id: string): boolean {
  for (const locals of ctx.funcLocalsById.values()) {
    if (locals.has(id)) return true;
  }
  return false;
}

const EXACT_PASSES = 20;

// Record where every block sits, for the rules that need the parent, and switch the rules on.
function indexParents(project: RawEntity, state: PassState): void {
  const parents = new WeakMap<object, BlockSlot>();
  const pending: RawBlock[] = [];
  for (const [key] of [['objects'], ['functions']] as const) {
    for (const owner of project[key] ?? []) {
      let threads: RawBlock[][];
      try { threads = state.reader.read(owner); } catch { continue; }
      for (const thread of threads) pending.push(...thread);
    }
  }
  while (pending.length) {
    const block = pending.pop()!;
    if (!block || typeof block !== 'object') continue;
    const visit = (child: unknown, slot: number) => {
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        parents.set(child, { parent: block, slot });
        pending.push(child as RawBlock);
      }
    };
    (Array.isArray(block.params) ? block.params : []).forEach((param: unknown, index: number) => visit(param, index));
    (Array.isArray(block._backupParams) ? block._backupParams : []).forEach((param: unknown, index: number) => visit(param, 100 + index));
    for (const list of Array.isArray(block.statements) ? block.statements : []) {
      if (Array.isArray(list)) for (const child of list) visit(child, -1);
    }
  }
  state.parents = parents;
  state.predict = true;
}

// Decompile, compile the result again, and write what would come back different in the
// general form, until the rebuilt scripts and functions equal the original exactly.
function decompileExact(project: RawEntity, entries: TarEntry[], options: DecompileOptions): DecompileResult {
  const state: PassState = options.passState ?? {
    reader: new ProjectReader(project), rawBlocks: new Set(), rawThreads: new Set(), threadPositions: new Map(),
    synthetic: new Map(), dropSynthetic: new Set(), rawEntities: new Set(),
  };
  const run = () => decompileProjectUnchecked(project, entries, { ...options, passState: state });
  const clock = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
  const debug = typeof process !== 'undefined' && process.env?.ENTROPY_DEBUG_EXACT;
  let t0 = clock();
  const mode = options.exact === false ? 'none' : options.exact === 'predict' || options.exact === undefined ? 'predict' : 'verify';
  // Verification starts with the predicted text as well, then independently compiles
  // and compares it. This avoids making readable parents raw just because an initial
  // unpredicted child was lossy, while retaining the correction loop as a safety net.
  if (mode !== 'none') {
    seedPrediction(project, state);
    indexParents(project, state);
  }
  let result = run();
  if (debug) console.error(`first decompile ${(clock() - t0).toFixed(0)} ms`);
  if (mode !== 'verify') return result;
  for (let pass = 0; pass < EXACT_PASSES; pass += 1) {
    t0 = clock();
    state.cache ??= options.cache ?? createCompileCache();
    const rebuilt = compileResult(result, state.cache);
    const t1 = clock();
    if (!rebuilt) break;
    let { changed, remaining } = locateDifferences(project, rebuilt, state);
    if (debug) console.error(`  compile ${(t1 - t0).toFixed(0)} ms, locate ${(clock() - t1).toFixed(0)} ms`);
    if (debug === '2') for (const line of describeRemaining(project, rebuilt, state).slice(0, 4)) console.error(`  left: ${line}`);
    // A stand-in declaration nothing refers to any more would add a variable the project never had.
    const text = [result.source, ...result.files.map(file => new TextDecoder().decode(file.data))].join('\n');
    for (const [id, identifier] of state.synthetic) {
      if (state.dropSynthetic.has(id)) continue;
      if (text.split(identifier).length <= 2) { state.dropSynthetic.add(id); changed = true; }
    }
    if (typeof process !== 'undefined' && process.env?.ENTROPY_DEBUG_EXACT) console.error(`pass ${pass}: remaining ${remaining}, raw ${state.rawBlocks.size}, threads ${state.rawThreads.size}`);
    if (!changed) {
      if (typeof process !== 'undefined' && process.env?.ENTROPY_DEBUG_EXACT) for (const line of describeRemaining(project, rebuilt, state).slice(0, 8)) console.error(`  left: ${line}`);
      break;
    }
    t0 = clock();
    result = run();
    if (debug) console.error(`  decompile ${(clock() - t0).toFixed(0)} ms`);
  }
  return result;
}

export function decompileProject(
  project: RawEntity,
  entries: TarEntry[],
  options: DecompileOptions = {},
): DecompileResult {
  try {
    return decompileExact(project, entries, options);
  } catch (error) {
    if (error instanceof RangeError && /call stack/i.test(error.message)) {
      throw new Error(
        'Entry 블록 구조가 너무 깊게 중첩되어 안전하게 .etp로 되돌릴 수 없습니다. '
        + '중첩된 값·조건·제어 블록을 함수나 여러 스크립트로 나눈 뒤 다시 시도하세요.',
      );
    }
    throw error;
  }
}

function decompileProjectUnchecked(
  project: RawEntity,
  entries: TarEntry[],
  options: DecompileOptions,
): DecompileResult {
  const ctx = buildContext(project, entries, options);

  // Model data can refer to resources outside the .ent; preserving this metadata
  // alone does not guarantee that the trained model can be used.
  if (project.learning && typeof project.learning === 'object' && !Array.isArray(project.learning)
      && Object.keys(project.learning).length > 0) {
    ctx.warn('AI 학습 정보는 보존하지만 학습된 모델의 사용 가능 여부는 확인하지 못했습니다.', {
      code: 'D1005', path: 'learning',
      help: '외부 모델 파일과 예측 블록의 동작은 별도로 확인하고 원본 .ent를 보관하세요.',
    });
  } else if (Object.hasOwn(project, 'learning') && (project.learning === null || typeof project.learning !== 'object' || Array.isArray(project.learning))) {
    ctx.warn('AI 학습 정보가 객체가 아니어서 .etp에 포함되지 않습니다.', {
      code: 'D1005', path: 'learning',
      help: '원본 .ent의 learning 값을 확인하고 원본 .ent를 보관하세요.',
    });
  }

  const lines: string[] = [];
  const section = (file: string, content: string[]) => {
    if (!content.length) return;
    if (ctx.inline) append(lines, content);
    else {
      sourceFile(ctx, file, content);
      lines.push(`use ${entropyString(file)}`);
    }
    lines.push('');
  };
  const variables: string[] = [];
  for (const info of ctx.globalVars) {
    const declaration = declarationLine(info, 0, ctx.positions);
    if (!ctx.inline && info.isList && declaration.length > DECLARATION_FILE_LINES) {
      const file = `data/${info.identifier}.etp`;
      sourceFile(ctx, file, declaration);
      // Keep each declaration in place: Entry's variable/list order affects lookup cost.
      variables.push(`use ${entropyString(file)}`);
    } else append(variables, declaration);
  }
  section('var.etp', variables);

  section('signal.etp', (project.messages ?? []).map((message: RawEntity) => {
    const name = ctx.messagesById.get(message.id)!;
    return `signal ${entropyString(name)}${displayNamePart(name, message.name)}`;
  }));

  const withRows = options.tableRows !== false;
  const heldRows: string[][][] = [];
  const tables: string[] = [];
  for (const [, info] of ctx.tablesById) {
    append(tables, tableLines(info, withRows));
    tables.push('');
    if (!withRows) heldRows.push(tableRows(info.source).map((row) => row.map((cell) => String(cell ?? ''))));
  }
  section('table.etp', tables);

  lines.push('project:');
  lines.push(`  title ${entropyString(project.name ?? 'Entropy 작품')}`);
  if (project.description !== undefined) lines.push(`  description ${entropyString(project.description)}`);
  if (project.entropyScalarMap !== undefined) {
    lines.push(`  scalar_bank_map ${entropyString(JSON.stringify(project.entropyScalarMap))}`);
  }
  if (project.learning && typeof project.learning === 'object' && !Array.isArray(project.learning)) {
    lines.push(`  learning_json ${entropyString(JSON.stringify(project.learning))}`);
  }
  lines.push(`  fps ${entropyNumber(project.speed ?? 60)}`);
  append(lines, entryStateLines(project, ctx));
  // The modules Entry switched on, written after the code is known: a project that uses a module block without
  // listing it would otherwise get the module from the compiler.
  const moduleLinesAt = lines.length;
  lines.push('end');
  lines.push('');

  for (const scene of project.scenes) {
    const info = ctx.scenesById.get(scene.id)!;
    section(`scene/${info.identifier}.etp`, sceneLines(scene, project, ctx));
  }

  const functions: string[] = [];
  for (const fn of project.functions ?? []) {
    const entry = ctx.functionsById.get(fn.id);
    if (!entry) continue;
    if (ctx.functionOwnerById.has(fn.id)) continue;
    // Save manager stubs become save statements and need no declarations.
    if (entry.saveKind) continue;
    try {
      const content = ctx.reader.read(fn);
      const createBlock = functionCreateBlock(content);
      if (!createBlock) {
        ctx.warn(`함수 '${entry.name}' 의 정의 블록이 없어 함수를 옮기지 못했습니다.`, {
          code: 'D1004', path: ctx.reader.location(fn), help: '원본 Entry에서 함수 정의를 복구한 뒤 다시 디컴파일하세요.',
        });
        continue;
      }
      append(functions, functionDeclarationLines(entry, createBlock, ctx, null, content));
      functions.push('');
    } catch (error) {
      ctx.warn(`함수 '${entry.name}' 을(를) 읽지 못했습니다: ${(error as Error).message}`);
    }
  }
  section('func.etp', functions);

  const modules = (items: unknown) => (Array.isArray(items) ? items : []).map(String).join(',');
  if (modules(project.expansionBlocks) || modules(project.aiUtilizeBlocks) || ctx.usesModules) {
    lines.splice(moduleLinesAt, 0,
      `  expansion_blocks ${entropyString(modules(project.expansionBlocks))}`,
      `  ai_blocks ${entropyString(modules(project.aiUtilizeBlocks))}`);
  }

  const strict = options.strict === true;
  return {
    diagnostics: ctx.diagnostics.map(item => strict && item.severity === 'notice' ? { ...item, severity: 'warning' as const } : item),
    source: `${lines.join('\n').trimEnd()}\n`,
    files: ctx.sourceFiles,
    warnings: strict ? [...ctx.warnings, ...ctx.notices] : [...ctx.warnings],
    notices: strict ? [] : [...ctx.notices],
    assets: ctx.collectedAssets,
    name: project.name ?? 'project',
    ...(withRows ? {} : { tableRows: heldRows }),
  };
}

// Entry state the code does not hold: editor layout, the selected object, the stage monitors of the
// timer and the answer (the compiler gives both the defaults below), and the modules that are switched on.
function entryStateLines(project: RawEntity, ctx: DecompileContext): string[] {
  const lines: string[] = [];
  const state = project.interface && typeof project.interface === 'object' ? project.interface : {};
  if (Number.isFinite(state.menuWidth) && state.menuWidth !== 280) lines.push(`  menu_width ${entropyNumber(state.menuWidth)}`);
  if (Number.isFinite(state.canvasWidth) && state.canvasWidth !== 480) lines.push(`  canvas_width ${entropyNumber(state.canvasWidth)}`);
  // The compiler emits scenes in declaration order, even if the archive's
  // object array started with a different scene.
  const first = (project.objects ?? []).find((o: RawEntity) => o.scene === project.scenes?.[0]?.id) ?? project.objects?.[0];
  if (typeof state.object === 'string' && state.object !== first?.id) {
    const info = ctx.objectsById.get(state.object);
    // An id of an object that is gone stays as saved: Entry selects nothing for it.
    lines.push(`  selected ${entropyString(info ? info.identifier : `=${state.object}`)}`);
  }
  for (const kind of ['timer', 'answer']) {
    const monitor = (project.variables ?? []).find((variable: RawEntity) => variable.variableType === kind);
    if (!monitor) continue;
    const place = kind === 'timer' ? { x: 134, y: -70 } : { x: 150, y: -100 };
    // Entry shows a monitor unless `visible` is false, and keeps a position of 0 as none (class/variable/variable.js:71-79).
    const visible = typeof monitor.visible === 'boolean' || monitor.visible ? Boolean(monitor.visible) : true;
    if (kind === 'timer' && monitor.name !== '초시계') lines.push(`  timer_name ${entropyString(monitor.name ?? '')}`);
    // A saved 0 and "0" are the same state: the engine rewrites both when it runs.
    if (monitor.value !== undefined && monitor.value !== null && Number(monitor.value) !== 0) {
      lines.push(`  ${kind}_value ${entropyLiteral(monitor.value)}`);
    }
    if (visible) lines.push(`  ${kind}_visible true`);
    const x = Number(monitor.x) || 0, y = Number(monitor.y) || 0;
    if (x !== place.x) lines.push(`  ${kind}_x ${entropyNumber(x)}`);
    if (y !== place.y) lines.push(`  ${kind}_y ${entropyNumber(y)}`);
  }
  return lines;
}

function sourceFile(ctx: DecompileContext, path: string, lines: string[]): void {
  ctx.sourceFiles.push({ path, data: encodeText(`${lines.join('\n').trimEnd()}\n`) });
}

// Restore omitted table rows in their original order.
export function restoreTableRows(project: { tables?: Array<{ data?: unknown }> }, rows: string[][][] | undefined): void {
  if (!rows) return;
  (project.tables ?? []).forEach((table, index) => {
    if (rows[index]) table.data = rows[index];
  });
}

function collectHardcodedIds(node: unknown, ctx: DecompileContext) {
  for (const id of resourceIdsIn(node, ctx)) ctx.forcedIds.add(id);
}

function resourceIdsIn(node: unknown, ctx: DecompileContext): Set<string> {
  const values = ctx.reader.references(node).resourceValues;
  return new Set([...values].filter(id => ctx.picturesById.has(id) || ctx.soundsById.has(id)));
}

function touchedVariableNames(content: unknown, ctx: DecompileContext): Set<string> {
  const found = ctx.reader.references(content);
  const names = new Set<string>();
  for (const id of [...found.variables, ...found.lists]) {
    const info = ctx.varsById.get(id);
    if (info) names.add(info.identifier);
  }
  return names;
}

// Declare placeholders for deleted variables so their remaining references still compile.
function reviveDanglingVariables(project: RawEntity, ctx: DecompileContext, usedNames: Set<string>) {
  const found = { variables: new Set<string>(), lists: new Set<string>() };
  const scan = (owner: RawEntity) => {
    try {
      const refs = ctx.reader.references(ctx.reader.read(owner));
      for (const id of refs.variables) found.variables.add(id);
      for (const id of refs.lists) found.lists.add(id);
    } catch { }
  };
  for (const object of project.objects ?? []) scan(object);
  for (const fn of project.functions ?? []) scan(fn);

  const kinds: Array<[Set<string>, boolean]> = [[found.variables, false], [found.lists, true]];
  for (const [ids, isList] of kinds) {
    for (const id of ids) {
      if (ctx.varsById.has(id) || declaresLocal(ctx, id)) continue;
      // The rules write every reference to a deleted variable as a literal id, so no stand-in is needed.
      if (ctx.dropSynthetic.has(id) || ctx.predict) continue;
      const identifier = safeIdentifier(`_missing_${isList ? 'list' : 'var'}_${id}`, usedNames, 'missing');
      const source = isList ? { name: identifier, array: [] } : { name: identifier, value: 0 };
      const info = { identifier, isList, objectId: null, source };
      ctx.varsById.set(id, info);
      ctx.globalVars.push(info);
      ctx.synthetic.set(id, identifier);
      ctx.warn(`변수/리스트 id '${id}' 가 작품에 없어 '${identifier}' 로 새로 선언했습니다.`);
    }
  }
}

// Keep a function with the one object whose locals or resources it uses.
function soleFunctionOwner(content: unknown, ctx: DecompileContext): string | null {
  const owners = new Set<string>();
  for (const id of resourceIdsIn(content, ctx)) {
    for (const owner of ctx.resourceOwnersById.get(id) ?? []) owners.add(owner);
    if (owners.size > 1) return null;
  }
  const variables = ctx.reader.references(content);
  for (const id of [...variables.variables, ...variables.lists]) {
    const owner = ctx.varsById.get(id)?.objectId;
    if (owner) owners.add(owner);
    if (owners.size > 1) return null;
  }
  return owners.size === 1 ? [...owners][0]! : null;
}

// Find the definition stack and normalize both inline and nested function bodies.
function functionCreateBlock(content: unknown): RawBlock | null {
  for (const thread of (content ?? []) as unknown[]) {
    if (!Array.isArray(thread)) continue;
    const block: RawBlock | null = thread[0] ?? null;
    if (block?.type !== 'function_create' && block?.type !== 'function_create_value') continue;
    return normalizeCreate(block, thread);
  }
  return null;
}

// Function headers chain labels and value or boolean slots through params[1].
function readFunctionFields(create: RawBlock | null): FunctionField[] {
  const fields: FunctionField[] = [];
  let node = create?.params?.[0] as RawBlock | undefined;
  const seen = new Set<RawBlock>();
  while (node && typeof node === 'object') {
    if (seen.has(node)) throw new Error('함수 머리말 블록이 자기 자신을 가리킵니다.');
    seen.add(node);
    if (node.type === 'function_field_label') {
      fields.push({ kind: 'label', text: String(node.params?.[0] ?? '') });
    } else if (node.type === 'function_field_string' || node.type === 'function_field_boolean') {
      fields.push({
        kind: 'param',
        blockType: (node.params?.[0] as RawBlock | undefined)?.type ?? null,
        boolean: node.type === 'function_field_boolean',
      });
    } else {
      break;
    }
    node = node.params?.[1] as RawBlock | undefined;
  }
  return fields;
}

function buildContext(
  project: RawEntity,
  entries: TarEntry[],
  options: DecompileOptions = {},
): DecompileContext {
  const usedNames = new Set<string>(); // Share one namespace for variables and functions to prevent collisions.
  const entriesByPath = new Map(entries.map((e) => [e.name, e.data]));

  const ctx: DecompileContext = {
    reader: options.passState?.reader ?? new ProjectReader(project),
    rawBlocks: options.passState?.rawBlocks ?? new Set(),
    rawThreads: options.passState?.rawThreads ?? new Set(),
    threadPositions: options.passState?.threadPositions ?? new Map(),
    synthetic: options.passState?.synthetic ?? new Map(),
    dropSynthetic: options.passState?.dropSynthetic ?? new Set(),
    rawEntities: options.passState?.rawEntities ?? new Set(),
    predict: options.passState?.predict === true,
    guard: null,
    parents: options.passState?.parents ?? null,
    diagnostics: [],
    currentBlock: null,
    warn(message, details = {}) { report('warning', message, details); },
    notice(message, details = {}) { report('notice', message, details); },
    warnings: new Set(),
    notices: new Set(),
    allSizes: options.sizes === true,
    positions: options.positions !== false,
    keepSvg: options.keepSvg === true,
    varsById: new Map(),
    globalVars: [],
    localVarsByObject: new Map(),
    messagesById: new Map(),
    tablesById: new Map(),
    objectsById: new Map(),
    scenesById: new Map(),
    functionsById: new Map(),
    objectScale: null,
    usesModules: false,
    spriteScripts: false,
    scaleById: new Map(),
    picturesById: new Map(),
    soundsById: new Map(),
    resourcesByObject: new Map(),
    resourceOwnersById: new Map(),
    objectId: null,
    collectedAssets: [],
    sourceFiles: [],
    assetDataByPath: new Map(),
    // Use scene subfolders only when the project has several scenes.
    multiScene: (project.scenes ?? []).length > 1,
    // Mark hardcoded resource IDs with force id so recompilation preserves them.
    forcedIds: new Set(),
    // Move functions into their resource-owning object so resources can be named.
    functionOwnerById: new Map(),
    functionsByOwner: new Map(),
    inFunction: false,
    functionOwnerId: null,
    loopDepth: 0,
    inline: options.inline === true,
    varName(id: string) {
      const info = ctx.varsById.get(id);
      if (info) return info.identifier;
      // A block or other non-string where an ID belongs cannot be named; the exact check sends that block to the general form.
      if (typeof id !== 'string') return '_missing_var_unnamed';
      ctx.warn(`변수/리스트 id '${id}' 를 찾지 못했습니다.`);
      return `_missing_var_${id}`;
    },
    // Only locals declared by the running function exist in Entry's executor.
    funcLocalName(id: string) {
      const name = ctx.funcLocalsById.get(ctx.functionId ?? '')?.get(id);
      if (name !== undefined) return name;
      if (!declaresLocal(ctx, id)) {
        ctx.warn(`함수 지역변수 id '${id}' 를 찾지 못했습니다.`);
      }
      return null;
    },
    funcParamsByBlockType: new Map(),
    functionId: null,
    // Scope parameter lookup to the running function, matching Entry's paramMap.
    funcParamName(blockType: string) {
      return ctx.funcParamsByBlockType.get(ctx.functionId ?? '')?.get(blockType) ?? null;
    },
    pictureName(id: string) {
      const info = resourceInfo(ctx, id, ctx.picturesById);
      if (info) return info.identifier;
      // Entry resolves resource IDs, names, then positions at runtime.
      ctx.notice(`모양 id '${id}' 가 작품에 없어 그대로 남겼습니다. 실행할 때 이름으로 찾습니다.`);
      return String(id);
    },
    soundName(id: string) {
      const info = resourceInfo(ctx, id, ctx.soundsById);
      if (info) return info.identifier;
      ctx.notice(`소리 id '${id}' 가 작품에 없어 그대로 남겼습니다. 실행할 때 이름으로 찾습니다.`);
      return String(id);
    },
    messageName(id: string) {
      return ctx.messagesById.get(id) ?? String(id);
    },
    tableName(id: string) {
      return ctx.tablesById.get(id)?.identifier ?? String(id);
    },
    funcLocalsById: new Map(),
  };

  function report(severity: 'warning' | 'notice', message: string, details: Partial<import('./types.ts').DecompileDiagnostic>) {
    const owner = ctx.inFunction
      ? (project.functions ?? []).find((fn: RawEntity) => fn.id === ctx.functionId)
      : (project.objects ?? []).find((object: RawEntity) => object.id === ctx.objectId);
    const block = ctx.currentBlock;
    const path = details.path ?? ctx.reader.location(owner, block);
    const diagnostic = {
      code: severity === 'warning' ? 'D0001' : 'D0002', severity, message, path,
      ...(block?.id ? { blockId: String(block.id) } : {}),
      ...(block?.type ? { blockType: block.type } : {}),
      ...details,
    };
    const bucket = severity === 'warning' ? ctx.warnings : ctx.notices;
    const formatted = `${path ? `${path}${block?.id ? ` (block ${block.id})` : ''}: ` : ''}${message}`;
    if (bucket.has(formatted)) return;
    bucket.add(formatted);
    ctx.diagnostics.push(diagnostic);
  }

  for (const kind of ['scenes', 'objects', 'variables', 'messages', 'functions', 'tables']) {
    const ids = new Set<string>();
    (project[kind] ?? []).forEach((item: RawEntity, index: number) => {
      if (ids.has(item.id)) ctx.warn(`중복 ID '${item.id}' 때문에 참조 대상을 구분할 수 없습니다.`, {
        code: 'D1004', path: `${kind}[${index}].id`, help: '원본의 같은 ID를 가진 선언과 참조 블록을 확인하세요. 재컴파일하면 참조 의미가 달라질 수 있습니다.',
      });
      ids.add(item.id);
    });
  }

  const messageNames = new Set<string>((project.messages ?? []).map((message: RawEntity) => String(message.name)));
  const declaredMessages = new Set<string>();
  for (const message of project.messages ?? []) {
    let name = String(message.name);
    if (declaredMessages.has(name)) {
      let suffix = 2;
      while (messageNames.has(`${name}_${suffix}`)) suffix++;
      name = `${name}_${suffix}`;
      messageNames.add(name);
    }
    declaredMessages.add(name);
    ctx.messagesById.set(message.id, name);
  }

  for (const table of project.tables ?? []) {
    const identifier = safeIdentifier(table.name, usedNames, 'table');
    ctx.tablesById.set(table.id, { identifier, source: table });
  }

  for (const scene of project.scenes ?? []) {
    const identifier = safeIdentifier(scene.name, usedNames, 'scene');
    ctx.scenesById.set(scene.id, { identifier, displayName: scene.name });
  }

  for (const object of project.objects ?? []) {
    if (!ctx.scenesById.has(object.scene)) ctx.warn(`오브젝트 '${object.name}' 의 장면 '${object.scene}' 이(가) 없어 소스에 넣지 못했습니다.`, {
      code: 'D1004', path: ctx.reader.location(object), help: 'Entry에서 이 오브젝트를 유효한 장면에 배치한 뒤 다시 디컴파일하세요.',
    });
    const identifier = safeIdentifier(object.name, usedNames, 'object');
    ctx.objectsById.set(object.id, {
      identifier, displayName: object.name, kind: object.objectType, sceneId: object.scene,
    });

    // Resource names are local to each object, so retain the owner when naming asset files.
    const localUsed = new Set<string>();
    const pictures = new Map<string, ResourceInfo>();
    const sounds = new Map<string, ResourceInfo>();
    ctx.resourcesByObject.set(object.id, { pictures, sounds });
    const register = (id: string, info: ResourceInfo, local: Map<string, ResourceInfo>, global: Map<string, ResourceInfo>) => {
      local.set(id, info);
      if (!global.has(id)) global.set(id, info);
      if (!ctx.resourceOwnersById.has(id)) ctx.resourceOwnersById.set(id, new Set());
      ctx.resourceOwnersById.get(id)!.add(object.id);
    };
    for (const picture of object.sprite?.pictures ?? []) {
      const picId = safeIdentifier(picture.name, localUsed, 'costume');
      register(picture.id, { identifier: picId, source: picture, owner: object }, pictures, ctx.picturesById);
    }
    for (const sound of object.sprite?.sounds ?? []) {
      const sndId = safeIdentifier(sound.name?.replace(/\.[a-z0-9]+$/i, ''), localUsed, 'sound');
      register(sound.id, { identifier: sndId, source: sound, owner: object }, sounds, ctx.soundsById);
    }
  }

  for (const object of project.objects ?? []) {
    ctx.scaleById.set(String(object.id), savedScale(object));
  }

  for (const entry of project.variables ?? []) {
    if (entry.variableType === 'timer' || entry.variableType === 'answer') continue;
    const isList = entry.variableType === 'list';
    // Store restores the @ prefix when recompiling the stripped Entropy name.
    const store = !entry.object && String(entry.name ?? '').startsWith(STORE_PREFIX);
    const label = store ? String(entry.name).slice(STORE_PREFIX.length) : entry.name;
    const identifier = safeIdentifier(label, usedNames, isList ? 'list' : 'var');
    const owned = entry.object && ctx.objectsById.has(entry.object);
    const savedObjectId = !owned && typeof entry.object === 'string' && entry.object ? entry.object : undefined;
    const info = { identifier, isList, objectId: owned ? entry.object : null, savedObjectId, source: entry, store };
    ctx.varsById.set(entry.id, info);
    if (owned) {
      if (!ctx.localVarsByObject.has(entry.object)) ctx.localVarsByObject.set(entry.object, []);
      ctx.localVarsByObject.get(entry.object)!.push(info);
    } else {
      ctx.globalVars.push(info);
    }
  }

  for (const [position, fn] of (project.functions ?? []).entries()) {
    let fields: FunctionField[] = [];
    let content: unknown = [];
    try {
      content = ctx.reader.read(fn);
      fields = readFunctionFields(functionCreateBlock(content));
    } catch { /* Fall back to the function ID if its header cannot be read. */ }

    // Only the first label becomes the function name.
    const first = fields[0];
    // A header without a label gets a name from its place in the list; IDs change every build.
    const label = first?.kind === 'label' ? first.text : `function_${position + 1}`;
    const identifier = safeIdentifier(label, usedNames, 'func');

    const params: string[] = [];
    // Reserve referenced variable names so parameters cannot silently hide ID-based reads.
    const paramNames = touchedVariableNames(content, ctx);
    fields.forEach((field, index) => {
      if (field.kind !== 'param') return;
      const previous = index > 0 ? fields[index - 1] : null;
      const name = previous?.kind === 'label' && index > 1
        ? safeIdentifier(previous.text, paramNames, 'p')
        : safeIdentifier(autoParamName(params.length), paramNames, 'p');
      // Keep the ? suffix so boolean parameters compile back to boolean slots.
      params.push(field.boolean ? `${name}?` : name);
      if (field.blockType) {
        mapOf(ctx.funcParamsByBlockType, String(fn.id)).set(field.blockType, name);
      }
    });

    // Function locals must not hide parameters or variables used by the body.
    const localUsed = new Set(paramNames);
    for (const info of ctx.globalVars) localUsed.add(info.identifier);
    const locals: FunctionLocal[] = [];
    for (const local of (fn.localVariables ?? []) as RawEntity[]) {
      const name = safeIdentifier(local.name, localUsed, 'local');
      mapOf(ctx.funcLocalsById, String(fn.id)).set(local.id, name);
      locals.push({ name, entryName: String(local.name ?? ''), value: local.value });
    }

    // The save manager intercepts calls to this named function.
    const emptySave = !functionCreateBlock(content)?.statements?.[0]?.length && fields.length === 1 && locals.length === 0;
    const saveKind = emptySave && label === STORE_SAVE_FUNCTION
      ? 'save'
      : emptySave && label === STORE_SAVE_ASYNC_FUNCTION ? 'async' : undefined;
    ctx.functionsById.set(fn.id, {
      id: String(fn.id), name: identifier, params, locals, displayLabel: label, saveKind, entity: fn,
    });
  }

  reviveDanglingVariables(project, ctx, usedNames);

  const originalVars = (project.variables ?? []).filter((entry: RawEntity) => ctx.varsById.has(entry.id));
  const objectsInOrder = (project.scenes ?? []).flatMap((scene: RawEntity) =>
    (project.objects ?? []).filter((object: RawEntity) => object.scene === scene.id));
  const groupedVars = [...ctx.globalVars, ...objectsInOrder.flatMap((object: RawEntity) => ctx.localVarsByObject.get(object.id) ?? [])];
  if (originalVars.some((entry: RawEntity, index: number) => groupedVars[index]?.source !== entry)) {
    originalVars.forEach((entry: RawEntity, index: number) => { ctx.varsById.get(entry.id)!.order = index + 1; });
  }

  // Keep global resource IDs; functions owned by one object can use resource names instead.
  for (const fn of project.functions ?? []) {
    let content = null;
    try { content = ctx.reader.read(fn); } catch { }
    if (!content) continue;

    const ownerId = soleFunctionOwner(content, ctx);
    const entry = ctx.functionsById.get(fn.id);
    const createBlock = functionCreateBlock(content);
    if (ownerId && entry && createBlock) {
      ctx.functionOwnerById.set(fn.id, ownerId);
      if (!ctx.functionsByOwner.has(ownerId)) ctx.functionsByOwner.set(ownerId, []);
      ctx.functionsByOwner.get(ownerId)!.push({ id: fn.id, entry, createBlock, content });
      continue;
    }
    collectHardcodedIds(content, ctx);
  }

  const emittedFunctions = [
    ...objectsInOrder.flatMap((object: RawEntity) => (ctx.functionsByOwner.get(object.id) ?? []).map(fn => fn.id)),
    ...(project.functions ?? []).filter((fn: RawEntity) => !ctx.functionOwnerById.has(fn.id)).map((fn: RawEntity) => fn.id),
  ];
  if ((project.functions ?? []).some((fn: RawEntity, index: number) => fn.id !== emittedFunctions[index])) {
    (project.functions ?? []).forEach((fn: RawEntity, index: number) => { ctx.functionsById.get(fn.id)!.order = index + 1; });
  }

  preserveDataIds(project, ctx);

  // Include object and scene names in asset paths to avoid collisions between resources.
  const assetTargets = new Map<string, string | null>();
  const usedAssetPaths = new Set<string>();
  const nextAssetSuffix = new Map<string, number>();

  // Asset extensions come from project data; allow only letters and digits to prevent path escapes.
  const safeExt = (value: unknown, fallback: string): string => {
    const cleaned = String(value ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase();
    return cleaned ? `.${cleaned}` : fallback;
  };

  const uniqueAssetPath = (dir: string, name: string, ext: string) => {
    const base = `${dir}/${name}`;
    let candidate = `${base}${ext}`;
    let suffix = nextAssetSuffix.get(candidate) ?? 2;
    while (usedAssetPaths.has(candidate)) candidate = `${base}_${suffix++}${ext}`;
    nextAssetSuffix.set(`${base}${ext}`, suffix);
    usedAssetPaths.add(candidate);
    return candidate;
  };

  const registerAsset = (
    info: ResourceInfo,
    kind: string,
    ext: string,
    fileurl: string | undefined = info.source.fileurl,
  ): string | null => {
    if (!fileurl) return null;
    if (assetTargets.has(fileurl)) return assetTargets.get(fileurl)!;
    const data = entriesByPath.get(fileurl) ?? options.builtinAssets?.(fileurl) ?? null;
    if (!data) return null;

    const scene = ctx.scenesById.get(info.owner?.scene);
    const dir = ctx.multiScene && scene ? `assets/${kind}/${scene.identifier}` : `assets/${kind}`;
    const owner = ctx.objectsById.get(info.owner?.id);
    const name = owner ? `${owner.identifier}_${info.identifier}` : info.identifier;

    const relative = uniqueAssetPath(dir, name, ext);
    assetTargets.set(fileurl, relative);
    ctx.collectedAssets.push({ path: relative, data });
    ctx.assetDataByPath.set(relative, data);
    return relative;
  };

  const resourcesInOrder = objectsInOrder.map((object: RawEntity) => ctx.resourcesByObject.get(object.id)!);
  for (const info of resourcesInOrder.flatMap((resources: { pictures: Map<string, ResourceInfo> }) => [...resources.pictures.values()])) {
    const pic = info.source;
    const png = capturedPngFor(pic.fileurl, entriesByPath);
    // Keep both formats when the vector preserves framing; otherwise keep the saved raster.
    const vector =
      ctx.keepSvg ||
      (pic.imageType === 'svg' &&
        vectorIsBetter(entriesByPath.get(pic.fileurl ?? ''), pic.dimension));
    const useRaster = png !== null && !vector;
    // The compiler files .jpeg pictures as imageType jpg, so the text names them .jpg from the start.
    const savedExt = safeExt(extnameOf(pic.fileurl || '').slice(1) || pic.imageType, '.png');
    const ext = useRaster ? '.png' : savedExt === '.jpeg' ? '.jpg' : savedExt;
    info.relativePath = registerAsset(info, 'image', ext, useRaster ? png : pic.fileurl);
    // Keep only SVG when explicitly requested; otherwise include its raster copy too.
    if (!useRaster && !ctx.keepSvg && png && info.relativePath?.endsWith('.svg')) {
      const twin = `${info.relativePath.slice(0, -4)}.png`;
      const data = entriesByPath.get(png);
      if (data && !usedAssetPaths.has(twin)) {
        usedAssetPaths.add(twin);
        ctx.collectedAssets.push({ path: twin, data });
        ctx.assetDataByPath.set(twin, data);
      }
    }
    info.blankImage = BLANK_IMAGE.test(pic.fileurl ?? '');
  }
  for (const info of resourcesInOrder.flatMap((resources: { sounds: Map<string, ResourceInfo> }) => [...resources.sounds.values()])) {
    const snd = info.source;
    const ext = safeExt(snd.ext || extnameOf(snd.fileurl || '').slice(1), '.mp3');
    info.relativePath = registerAsset(info, 'sound', ext);
  }

  return ctx;
}

function preserveDataIds(project: RawEntity, ctx: DecompileContext): void {
  const otherIds = new Set<string>(['scenes', 'objects', 'variables', 'messages', 'functions', 'tables']
    .flatMap(kind => (project[kind] ?? []).map((item: RawEntity) => item.id)));
  const inspect = (value: unknown, path: string, block?: RawBlock) => {
    if (typeof value !== 'string' && typeof value !== 'number') return;
    const id = String(value);
    if (ctx.picturesById.has(id) || ctx.soundsById.has(id)) ctx.forcedIds.add(id);
    else if (typeof value === 'string' && otherIds.has(value)) ctx.notice(`문자열 '${value}' 이(가) 선언의 ID와 같습니다. ID가 재생성되면 동적 참조가 달라질 수 있습니다.`, {
      code: 'D2002', path, blockId: block?.id, blockType: block?.type,
      help: '이 값이 일반 글자인지 실제 ID 참조인지 확인하세요. 변수·신호·장면·오브젝트·함수 ID를 데이터로 사용하는 경로는 네이티브 실행으로 확인해야 합니다.',
    });
  };
  (project.variables ?? []).forEach((variable: RawEntity, index: number) => {
    inspect(variable.value, `variables[${index}].value`);
    (variable.array ?? []).forEach((item: RawEntity, row: number) => inspect(item.data, `variables[${index}].array[${row}].data`));
  });
  (project.tables ?? []).forEach((table: RawEntity, index: number) => {
    tableRows(table).forEach((row, r) => row.forEach((cell, c) => inspect(cell, `tables[${index}].data[${r}][${c}]`)));
  });
  for (const [kind, field] of [['objects', 'script'], ['functions', 'content']] as const) {
    (project[kind] ?? []).forEach((owner: RawEntity, index: number) => {
      if (kind === 'functions') (owner.localVariables ?? []).forEach((local: RawEntity, at: number) => inspect(local.value, `functions[${index}].localVariables[${at}].value`));
      try {
        for (const [value, block] of ctx.reader.references(ctx.reader.read(owner)).dataValues) {
          if (ctx.picturesById.has(value) || ctx.soundsById.has(value)) ctx.forcedIds.add(value);
          else if (otherIds.has(value)) inspect(value, ctx.reader.location(owner, block) ?? `${kind}[${index}].${field}`, block);
        }
      } catch { /* Malformed scripts are reported when rendered. */ }
    });
  }
}

const CHART_KEYS = new Set(['type', 'title', 'xIndex', 'yIndex', 'categoryIndexes']);

// Convert zero-based Entry chart columns to one-based Entropy columns.
function chartLine(chart: RawEntity): string {
  const column = (value: unknown) => Number(value ?? -1) + 1;
  const parts = [`chart ${String(chart.type ?? 'bar')}`];
  if (chart.title) parts.push(entropyString(chart.title));
  if (column(chart.xIndex) > 0) parts.push(`x ${column(chart.xIndex)}`);
  if (column(chart.yIndex) > 0) parts.push(`y ${column(chart.yIndex)}`);
  const series = (chart.categoryIndexes ?? [])
    .map((index: unknown) => column(index))
    .filter((index: number) => index > 0);
  if (series.length) parts.push(`series ${series.join(', ')}`);
  const extras = Object.fromEntries(Object.entries(chart).filter(([key]) => !CHART_KEYS.has(key)));
  if (Object.keys(extras).length) parts.push(`@meta ${metaString(extras)}`);
  return `  ${parts.join(' ')}`;
}

function tableLines(info: TableInfo, withRows = true): string[] {
  const table = info.source;
  const cells = (row: unknown[]) => row.map((cell) => entropyLiteral(cell)).join(', ');
  const lines = [`table ${info.identifier}${displayNamePart(info.identifier, table.name)}:`];
  lines.push(`  columns ${cells(tableRowCells(table.fields))}`);
  if (withRows) {
    for (const row of tableRows(table)) {
      lines.push(`  row ${cells(row)}`);
    }
  } else {
    lines.push(`  # [decompile] 행 ${tableRows(table).length}개는 소스 밖에서 실행기로 바로 넘깁니다`);
  }
  for (const chart of (table.chart ?? []) as RawEntity[]) {
    lines.push(chartLine(chart));
  }
  lines.push('end');
  return lines;
}

function declarationLine(info: VarInfo, indentLevel = 0, positions = false): string[] {
  const pad = '  '.repeat(indentLevel);
  const source = info.source;
  let scope = '';
  if (info.store) scope = 'store ';
  else if (source.isCloud) scope = 'shared ';
  else if (source.isRealTime) scope = 'realtime ';
  // Check the stripped name because store restores the @ prefix.
  const entryName = info.store ? String(source.name).slice(STORE_PREFIX.length) : source.name;
  const named = displayNamePart(info.identifier, entryName);
  const owner = info.savedObjectId === undefined ? '' : ` object ${entropyString(info.savedObjectId)}`;
  const shown = source.visible ? ' visible' : '';
  const order = info.order === undefined ? '' : ` order ${info.order}`;
  const at = positions && (source.x || source.y)
    ? ` at ${entropyNumber(Number(source.x) || 0)} ${entropyNumber(Number(source.y) || 0)}`
    : '';
  if (info.isList) {
    const items = (source.array ?? []).map((item: { data: unknown }) => entropyLiteral(item.data));
    // Preserve resized boxes and omit the default 100 by 120 size.
    const width = Number(source.width ?? 100);
    const height = Number(source.height ?? 120);
    const size = width !== 100 || height !== 120 ? ` size ${entropyNumber(width)} ${entropyNumber(height)}` : '';
    const head = `${pad}${scope}list ${info.identifier}${named}${owner} = [`;
    const tail = `]${shown}${at}${size}${order}`;
    const itemWidth = items.reduce((width: number, item: string) => width + item.length, 0) + Math.max(0, items.length - 1) * 2;
    if (head.length + itemWidth + tail.length <= 100) {
      return [`${head}${items.join(', ')}${tail}`];
    }
    // Wrap at item boundaries; splitting packed strings would change their data.
    const lines = [head];
    let row = `${pad}  `;
    for (let i = 0; i < items.length; i += 1) {
      const item = `${items[i]}${i < items.length - 1 ? ',' : ''}`;
      if (row.trim() && row.length + item.length + 1 > 100) {
        lines.push(row);
        row = `${pad}  `;
      }
      row += `${row.trim() ? ' ' : ''}${item}`;
    }
    if (row.trim()) lines.push(row);
    lines.push(`${pad}${tail}`);
    return lines;
  }
  const range = source.variableType === 'slide'
    // Entry keeps the bounds as saved, text or number, and fills in 0 and 100 when they are empty (class/variable/variable.js:564-590).
    ? ` from ${entropyLiteral(source.minValue || 0)} to ${entropyLiteral(source.maxValue || 100)}`
    : '';
  return [`${pad}${scope}var ${info.identifier}${named}${owner} = ${entropyLiteral(source.value)}${range}${shown}${at}${order}`];
}

function sceneLines(scene: RawEntity, project: RawEntity, ctx: DecompileContext): string[] {
  const info = ctx.scenesById.get(scene.id)!;
  const lines = [`scene ${entropyString(info.identifier)}:`];
  if (info.identifier !== info.displayName) lines.push(`  name ${entropyString(info.displayName)}`);

  for (const object of project.objects ?? []) {
    if (object.scene !== scene.id) continue;
    append(lines, useObjectLine(object, ctx, info.identifier));
  }
  lines.push('end');
  lines.push('');
  return lines;
}

// Write editable object fragments without wrappers; useobject supplies the wrapper.
function useObjectLine(object: RawEntity, ctx: DecompileContext, sceneIdentifier: string): string[] {
  const info = ctx.objectsById.get(object.id)!;
  const isText = object.objectType === 'textBox';
  const fragment = objectFragmentLines(object, ctx, isText);
  // Inline output has no fragment files, so write each object inside its scene.
  if (ctx.inline) {
    const head = `  ${isText ? 'text' : 'object'} ${entropyString(info.identifier)}:`;
    return [head, ...indent(indent(fragment)), '  end'];
  }
  const dir = ctx.multiScene ? `objects/${sceneIdentifier}` : 'objects';
  const relativePath = `${dir}/${info.identifier}.etp`;
  sourceFile(ctx, relativePath, fragment);
  // Scene files live one directory below the entry point.
  return [`  ${isText ? 'usetext' : 'useobject'} ${entropyString(`../${relativePath}`)}`];
}

function sameSize(ctx: DecompileContext, path: string, dimension: { width?: number; height?: number } | undefined): boolean {
  const data = ctx.assetDataByPath.get(path);
  const size = data ? imageSize(data) : null;
  return !!size && !!dimension && size.width === dimension.width && size.height === dimension.height;
}

function objectFragmentLines(object: RawEntity, ctx: DecompileContext, isText: boolean): string[] {
  const info = ctx.objectsById.get(object.id)!;
  const lines: string[] = [];
  const previousObject = ctx.objectId;
  ctx.objectId = object.id;

  if (info.identifier !== info.displayName) lines.push(`name ${entropyString(info.displayName)}`);

  const resources: string[] = [];
  for (const picture of object.sprite?.pictures ?? []) {
    const picInfo = ctx.resourcesByObject.get(object.id)!.pictures.get(picture.id);
    if (!picInfo) continue;
    const isDefault = object.selectedPictureId === picture.id;
    // Write size when the file cannot reproduce the project's saved dimensions.
    const measurable = picInfo.relativePath && !picInfo.blankImage && !ctx.allSizes &&
      sameSize(ctx, picInfo.relativePath, picture.dimension);
    const sizePart = measurable
      ? ''
      : ` size ${entropyNumber(picture.dimension?.width ?? 100)} ${entropyNumber(picture.dimension?.height ?? 100)}`;
    const filePart = picInfo.relativePath ?? (picture.fileurl ?? `${picInfo.identifier}.png`);
    const namePart = displayNamePart(picInfo.identifier, picture.name);
    const forcePart = ctx.forcedIds.has(picture.id) ? ` force id ${entropyString(picture.id)}` : '';
    // The picture type Entry saved, when the file's own would give another; other fields of the saved dimension.
    const fileType = IMAGE_TYPES[extnameOf(filePart).toLowerCase()] ?? 'png';
    const typePart = String(picture.imageType || 'png') !== fileType ? ` type ${entropyString(String(picture.imageType || 'png'))}` : '';
    const dimensionExtras = Object.fromEntries(Object.entries(picture.dimension ?? {}).filter(([key]) => !DIMENSION_KEYS.has(key)));
    const metaPart = Object.keys(dimensionExtras).length ? ` @meta ${metaString({ dimension: dimensionExtras })}` : '';
    resources.push(`${isDefault ? 'default costume' : 'costume'} ${picInfo.identifier} ${entropyString(filePart)}${sizePart}${namePart}${typePart}${metaPart}${forcePart}`);
  }
  for (const sound of object.sprite?.sounds ?? []) {
    const sndInfo = ctx.resourcesByObject.get(object.id)!.sounds.get(sound.id);
    if (!sndInfo) continue;
    // Preserve Entry's sound duration because it controls loading and play-and-wait timing.
    const durationPart = ` for ${entropyNumber(Number.isFinite(sound.duration) ? sound.duration : 1)}`;
    const filePart = sndInfo.relativePath ?? (sound.fileurl ?? `${sndInfo.identifier}.mp3`);
    const namePart = displayNamePart(sndInfo.identifier, sound.name);
    const forcePart = ctx.forcedIds.has(sound.id) ? ` force id ${entropyString(sound.id)}` : '';
    resources.push(`sound ${sndInfo.identifier} ${entropyString(filePart)}${durationPart}${namePart}${forcePart}`);
  }

  if (!ctx.inline && resources.length > DECLARATION_FILE_LINES) {
    const scene = ctx.scenesById.get(info.sceneId)!;
    const dir = ctx.multiScene ? `objects/${scene.identifier}` : 'objects';
    const name = `${info.identifier}.assets.etp`;
    sourceFile(ctx, `${dir}/${name}`, resources);
    lines.push(`use ${entropyString(name)}`);
  } else append(lines, resources);

  append(lines, objectPropertyLines(object, isText, 0));

  if (object.rotateMethod && object.rotateMethod !== 'free') {
    lines.push(`rotation ${object.rotateMethod}`);
  }
  if (object.lock) lines.push('lock true');
  if (object.entity?.visible === false) lines.push('visible false');

  for (const varInfo of ctx.localVarsByObject.get(object.id) ?? []) {
    append(lines, declarationLine(varInfo, 0, ctx.positions));
  }
  if (lines.length) lines.push('', '');

  let threads: RawBlock[][] = [];
  try {
    threads = ctx.reader.read(object);
  } catch (error) {
    ctx.warn(`오브젝트 '${info.displayName}' 의 스크립트를 읽지 못했습니다: ${(error as Error).message}`);
  }
  // Legacy size blocks use the object's saved scale.
  ctx.objectScale = ctx.scaleById.get(String(object.id)) ?? savedScale(object);
  ctx.spriteScripts = !isText;
  for (const thread of threads) append(lines, eventLines(thread, ctx, 0));
  ctx.spriteScripts = false;

  // Keep object-owned functions with their resources so force id is unnecessary.
  for (const owned of ctx.functionsByOwner.get(object.id) ?? []) {
    lines.push('');
    append(lines, functionDeclarationLines(owned.entry, owned.createBlock, ctx, object.id, owned.content));
  }
  ctx.objectScale = null;
  ctx.objectId = previousObject;

  return lines;
}

function savedScale(object: RawEntity): { x: number; y: number } {
  const entity = (object.entity ?? {}) as { scaleX?: unknown; scaleY?: unknown };
  const percent = (value: unknown) => {
    const scale = Number(value);
    return Number.isFinite(scale) ? scale * 100 : 100;
  };
  return { x: percent(entity.scaleX), y: percent(entity.scaleY) };
}

// Preserve moved registration points because they change the object's stage position.
function centerLine(object: RawEntity, pad: string): string[] {
  const entity = object.entity ?? {};
  if (!Number.isFinite(entity.regX) || !Number.isFinite(entity.regY)) return [];

  const pictures = (object.sprite?.pictures ?? []) as RawEntity[];
  const picture = pictures.find((p) => p.id === object.selectedPictureId) ?? pictures[0];
  const width = picture?.dimension?.width ?? 100;
  const height = picture?.dimension?.height ?? 100;
  if (entity.regX === width / 2 && entity.regY === height / 2) return [];

  return [`${pad}center ${entropyNumber(entity.regX)} ${entropyNumber(entity.regY)}`];
}

// Round percentages only when dividing by 100 restores the exact saved scale.
function scalePercent(ratio: number): number {
  const exact = ratio * 100;
  for (let digits = 0; digits <= 6; digits += 1) {
    const candidate = Number(exact.toFixed(digits));
    if (candidate / 100 === ratio) return candidate;
  }
  return exact;
}

function objectPropertyLines(object: RawEntity, isText: boolean, indentLevel: number): string[] {
  const pad = '  '.repeat(indentLevel);
  const lines: string[] = [];
  const entity = object.entity ?? {};
  if (entity.x) lines.push(`${pad}x = ${entropyNumber(entity.x)}`);
  if (entity.y) lines.push(`${pad}y = ${entropyNumber(entity.y)}`);
  if (entity.rotation) lines.push(`${pad}angle = ${entropyNumber(entity.rotation)}`);
  if (entity.direction !== undefined && entity.direction !== 90) lines.push(`${pad}way = ${entropyNumber(entity.direction)}`);
  for (const axis of ['X', 'Y']) {
    const ratio = entity[`scale${axis}`];
    if (ratio === undefined || ratio === 1) continue;
    const percent = scalePercent(ratio);
    // Some saved scales (1/3) are not any percentage divided by 100; those are written as the ratio itself.
    lines.push(percent / 100 === ratio
      ? `${pad}scale_${axis.toLowerCase()} = ${entropyNumber(percent)}`
      : `${pad}scale_ratio_${axis.toLowerCase()} = ${entropyNumber(ratio)}`);
  }
  if (!isText) {
    append(lines, centerLine(object, pad));
    const pictures = (object.sprite?.pictures ?? []) as RawEntity[];
    const selected = pictures.find((picture) => picture.id === object.selectedPictureId) ?? pictures[0];
    if (Number.isFinite(entity.width) && Number.isFinite(entity.height) &&
        (entity.width !== (selected?.dimension?.width ?? 100) || entity.height !== (selected?.dimension?.height ?? 100))) {
      lines.push(`${pad}size ${entropyNumber(entity.width)} ${entropyNumber(entity.height)}`);
    }
  }

  if (isText) {
    // Match Entry's initial text selection even when the two saved fields differ.
    const text = entity.text || object.text || object.name;
    if (text) lines.push(`${pad}text_content = ${entropyString(text)}`);
    // Entry keeps the object's own text apart from the entity's (class/object.js:21, 606).
    if (typeof object.text === 'string' && object.text !== (text || '')) lines.push(`${pad}text_label = ${entropyString(object.text)}`);
    const font = parseFont(entity.font);
    // If Entry could not read fontSize, recover the canvas fallback from the font string.
    const fontSize = entity.fontSize || font.size;
    if (fontSize) lines.push(`${pad}font_size = ${entropyNumber(fontSize)}`);
    // Preserve saved text bounds because estimating from character count loses wrapping.
    if (Number.isFinite(entity.width) && Number.isFinite(entity.height)) {
      lines.push(`${pad}size ${entropyNumber(entity.width)} ${entropyNumber(entity.height)}`);
    }

    if (font.family && font.family !== 'Nanum Gothic') lines.push(`${pad}font = ${entropyString(font.family)}`);
    if (font.bold) lines.push(`${pad}text_bold = true`);
    if (font.italic) lines.push(`${pad}text_italic = true`);
    if (entity.colour && entity.colour !== '#000000') lines.push(`${pad}font_color = ${entityColor(entity.colour)}`);
    if (entity.bgColor && entity.bgColor !== '#ffffff') lines.push(`${pad}bg_color = ${entityColor(entity.bgColor)}`);
    if (entity.underLine) lines.push(`${pad}text_underline = true`);
    if (entity.strike) lines.push(`${pad}text_strikethrough = true`);
    if (entity.lineBreak) lines.push(`${pad}line_break = true`);
    const aligns: Record<string, string> = { 0: 'center', 1: 'left', 2: 'right' };
    if (entity.textAlign && aligns[entity.textAlign] && entity.textAlign !== 0) {
      lines.push(`${pad}text_align = ${aligns[entity.textAlign]}`);
    }
  }
  return lines;
}

const CANVAS_DEFAULT_FONT = { size: 10, family: 'sans-serif' };

// Preserve the canvas fallback when an invalid font string cannot be rendered.
function parseFont(font: unknown) {
  const tokens = String(font ?? '').trim().split(/\s+/).filter(Boolean);
  let bold = false;
  let italic = false;
  while (tokens[0] === 'bold' || tokens[0] === 'italic') {
    if (tokens.shift() === 'bold') bold = true; else italic = true;
  }
  if (!tokens.length) return { bold, italic, family: '', size: null };
  const size = parseFloat(tokens.shift()!);
  if (Number.isNaN(size)) {
    return { bold: false, italic: false, ...CANVAS_DEFAULT_FONT };
  }
  return { bold, italic, family: tokens.join(' '), size };
}

// Color literals are written in lower case when compiled, so a color with capitals is quoted to keep its spelling.
function entityColor(value: string): string {
  return /[A-F]/.test(value) ? entropyString(value) : colorExpr(value);
}

function eventLines(thread: RawBlock[] | undefined, ctx: DecompileContext, indentLevel: number): string[] {
  if (!thread) return [];
  const pad = '  '.repeat(indentLevel);
  const at = positionLine(thread, ctx).map(line => `${pad}${line}`);
  // Indent event bodies one level below their header, including in fragments.
  const indentBody = (lines: string[]) => Array.from({ length: indentLevel + 1 })
    .reduce<string[]>((acc) => indent(acc), lines);
  // A thread the event syntax cannot hold is written block by block.
  const written = () => [...threadLines(thread, ctx).map(line => (line === '' ? line : `${pad}${line}`)), ''];
  if (!thread.length || ctx.rawThreads.has(thread) || ctx.rawBlocks.has(thread[0]!) || (ctx.predict && predictRaw(thread[0]!, ctx))) return written();
  const [hat, ...rest] = thread;

  // Event notes belong to the hat block.
  const note = commentLines(hat).map((line) => `${pad}${line}`);

  const keyUp = matchKeyUpPattern(hat, rest);
  if (keyUp) {
    const body = indentBody(blocksToLines(keyUp.body, ctx));
    return [...at, ...note, `${pad}when key ${entropyString(keyUp.key)} up do`, ...body, `${pad}end`, ''];
  }

  const header = eventHeader(hat, ctx);
  if (header) {
    const body = indentBody(blocksToLines(rest, ctx));
    return [...at, ...note, `${pad}${header} do`, ...body, `${pad}end`, ''];
  }
  return written();
}

function eventHeader(hat: RawBlock | undefined, ctx: DecompileContext): string | null {
  const p = (hat?.params ?? []) as any[];
  switch (hat?.type) {
    case 'when_run_button_click': return 'when start';
    case 'when_scene_start': return 'when scene start';
    case 'when_object_click': return 'when click';
    case 'when_object_click_canceled': return 'when click up';
    case 'mouse_clicked': return 'when stage click';
    case 'mouse_click_cancled': return 'when stage click up';
    case 'when_clone_start': return 'when cloned';
    case 'when_message_cast': return `when signal ${entropyString(ctx.messageName(p[1]))}`;
    case 'when_some_key_pressed': {
      // Entry compares the delivered key string against every raw parameter.
      // A numeric key or another string in a different slot cannot be faithfully
      // represented by one Entropy key event; keep that stack as a warning.
      if (typeof p[1] !== 'string' || p.some((value, index) => index !== 1 && typeof value === 'string' && value !== p[1])) return null;
      const name = keyName(p[1]);
      return name ? `when key ${entropyString(name)}` : null;
    }
    default: return null;
  }
}

function matchKeyUpPattern(hat: RawBlock | undefined, rest: RawBlock[]) {
  if (hat?.type !== 'when_run_button_click') return null;
  if (rest.length !== 1 || rest[0]?.type !== 'repeat_inf') return null;
  const body = rest[0]!.statements?.[0] ?? [];
  if (body.length < 2) return null;
  const [first, second, ...tail] = body as RawBlock[];
  if (first?.type !== 'wait_until_true' || second?.type !== 'wait_until_true') return null;
  const pressed = first.params?.[0] as RawBlock | undefined;
  const pressedCode = pressed?.type === 'is_press_some_key' ? pressed.params?.[0] : null;
  const notPressed = second.params?.[0] as RawBlock | undefined;
  const negated = notPressed?.params?.[1] as RawBlock | undefined;
  const releasedCode = notPressed?.type === 'boolean_not' && negated?.type === 'is_press_some_key'
    ? negated.params?.[0]
    : null;
  if (!pressedCode || pressedCode !== releasedCode) return null;
  const key = keyName(pressedCode);
  return key ? { key, body: tail } : null;
}
