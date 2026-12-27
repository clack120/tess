import { Context } from './context.ts';
import { EMPTY_HOST, dirname } from './host.ts';
import { loadProgram, createCompileCache } from './include.ts';
import { buildCommentMap } from './comments.ts';
import { layoutThreads } from './layout.ts';
import { makeAsset } from './assets.ts';
import { diagnoseEntryRisks } from './entry-risks.ts';
import { verifyEntryProject } from './verify.ts';
import { optimizeProject } from './optimize.ts';
import { compileStatements, compileStatement } from './statement.ts';
import { compileValue } from './expression.ts';
import { applyCreateMeta, applyEntityMeta, compileRawBlock, compileRawThread } from './raw.ts';
import { KEY_CODES, STORE_PREFIX, keyCodeOf, compactLargeProject, PROJECT_JSON_LIMIT } from '@entropy/core';
import { didYouMean } from '@entropy/core';
import { createCodeFrame, validate } from '@entropy/parser';
import type { Node } from '@entropy/parser';
import { isAutoParamName } from '@entropy/core';
import type {
  AssignNode, CostumeNode, EventNode, FunctionDeclNode, Expr, ListDeclNode, ObjectNode,
  ProgramNode, ReturnNode, SceneMember, SoundNode, Stmt, TableChartNode, TableDeclNode,
  VarDeclNode,
} from '@entropy/parser';
import type {
  CompiledFunction, CompiledObject, CompileDiagnostic, CompileOptions,
  CompileResult, EntryBlock, EntryEntity, EntryObject, EntryParam, EntryProject,
  EntryScene, EntryTable, EntryVariable, PhaseTiming,
} from './types.ts';

type AnyNode = Record<string, unknown>;

export { createCompileCache };

const DEFAULT_SCENE_NAME = '장면 1';
// Entry's font-family is Nanum Gothic; the Korean label has no matching font face.
const DEFAULT_FONT = 'Nanum Gothic';
// Share the measured save boundary with the editor.
export const ENTRY_PROJECT_JSON_LIMIT = PROJECT_JSON_LIMIT;
// Entry has no saved brush defaults, so apply them in an initial start script.
const BRUSH_DEFAULT_PROPERTIES = ['draw_color', 'fill_color', 'draw_width', 'draw_alpha'];

// Loose mode keeps valid statements; strict mode returns no project on errors.
export function compileProject(source: string, options: CompileOptions = {}): CompileResult {
  const filePath = options.path ?? '<input>';
  const timer = createTimer(options.onPhase);
  const host = options.host ?? EMPTY_HOST;
  const loaded = loadProgram({
    source, path: filePath, readFile: options.readFile, cache: options.cache, host,
  });
  const frames = new Map<string, ReturnType<typeof createCodeFrame>>();
  const withFrames = (items: CompileDiagnostic[]): CompileDiagnostic[] => items.map(item => {
    const file = item.file ?? filePath;
    let frame = frames.get(file);
    if (!frame) {
      frame = createCodeFrame(loaded.sources.get(file) ?? source);
      frames.set(file, frame);
    }
    const length = Math.max(1, (item.endOffset ?? item.offset + 1) - item.offset);
    return {
      ...item,
      detail: item.detail ?? frame(item.line, item.column, '', item.column + length),
      ...(item.related ? { related: withFrames(item.related) } : {}),
    };
  });
  timer.mark('불러오기 · 파싱');
  if (!loaded.ast) {
    return {
      ok: false,
      project: null,
      errors: withFrames(loaded.errors),
      warnings: withFrames(loaded.warnings),
      notices: [],
      assets: [],
      timings: timer.timings,
    };
  }

  const checks = options.checks !== false;
  const semantic = checks ? validate(loaded.ast, source, loaded.sources) : { errors: [], warnings: [] };
  timer.mark('의미 검증');
  const comments = options.comments ?? buildCommentMap(loaded.ast, loaded.sources);
  timer.mark('주석 모으기');
  const ctx = new Context(source, {
    ...options,
    sources: loaded.sources,
    comments,
    host,
    assetDirs: options.assetDirs ?? [dirname(host.resolve('.', filePath))],
  });
  // Include failures must be reported even when the top-level file parses successfully.
  for (const list of [loaded.errors, semantic.errors]) for (const item of list) ctx.errors.push(item);
  for (const list of [loaded.warnings, semantic.warnings]) for (const item of list) ctx.warnings.push(item);

  const program = loaded.ast;
  attachPositions(program.body);
  reserveSavedIds(program, ctx);
  collectScenes(program, ctx);
  collectGlobals(program, ctx);
  collectObjects(program, ctx);
  collectFunctions(program, ctx);
  collectMessages(program, ctx);
  if (checks) diagnoseEntryRisks(ctx);
  timer.mark('심볼 · 리소스 수집');

  compileFunctions(ctx);
  compileObjects(ctx);
  timer.mark('스크립트 컴파일');

  const assembled = assemble(program, ctx, options);
  if (options.optimize || options.scalarBanks || options.scalarBankMap) optimizeProject(assembled, ctx, options);
  const { project, afterBytes: projectBytes } = compactLargeProject(assembled, ENTRY_PROJECT_JSON_LIMIT);
  const scalarCount = project.variables.filter(variable => variable.variableType !== 'list').length;
  const listCount = project.variables.length - scalarCount;
  if (scalarCount >= 500 || listCount >= 500) {
    ctx.notice(program,
      `작품에 변수 ${scalarCount.toLocaleString('en-US')}개와 리스트 ${listCount.toLocaleString('en-US')}개가 있습니다. EntryJS는 각 종류를 ID로 선형 검색하므로 자주 쓰는 항목의 위치가 실행 비용에 영향을 줍니다.`, {
        code: 'N0002',
        help: '먼저 실제 작품을 프로파일한 뒤, 자주 조회되는 숨김 변수·리스트를 같은 종류의 선언 중 앞쪽에 두세요. 보이는 항목의 자리를 바꾸거나 정적 참조 횟수만 보고 무작정 정렬하면 다른 실행 경로가 느려질 수 있습니다.',
      });
  }
  if (projectBytes > ENTRY_PROJECT_JSON_LIMIT) {
    ctx.warn(program, `project.json 크기가 ${projectBytes.toLocaleString('en-US')}바이트라 저장 대비 기준 ${ENTRY_PROJECT_JSON_LIMIT.toLocaleString('en-US')}바이트를 넘습니다.`, {
      code: 'W0008',
      help: '큰 정적 리스트와 반복 생성된 블록부터 줄이세요. 저장 문서의 다른 필드와 저장 형식이 차지하는 용량은 작품과 계정마다 다르므로 이 기준 이하에서도 저장에 실패할 수 있습니다. .ent 압축 크기와 자산 크기는 별개입니다.',
    });
  }
  const verificationProblems = checks ? verifyEntryProject(project, { references: false, rawBlockIds: ctx.rawBlockIds, modules: !ctx.modulesDeclared }) : [];
  for (const problem of verificationProblems) {
    ctx.error(program, `엔트리에서 안전하게 열 수 없는 작품이 만들어졌습니다: ${problem}`, {
      code: 'E9001',
      help: '소스 문제가 아니라 컴파일러의 Entry 블록 스키마 검증 실패입니다. 이 진단과 소스를 함께 버그로 신고하세요.',
    });
  }
  timer.mark('작품 조립');

  const ok = ctx.errors.length === 0;
  const strict = options.strict === true;
  const warnings = strict ? [...ctx.warnings, ...ctx.notices] : ctx.warnings;
  return {
    ok,
    project: verificationProblems.length === 0 && (ok || !strict) ? project : null,
    errors: withFrames(ctx.errors),
    warnings: withFrames(withoutDuplicates(warnings, ctx.errors)),
    notices: strict ? [] : withFrames(withoutDuplicates(ctx.notices, ctx.errors)),
    assets: ctx.assetFiles,
    rawBlockIds: ctx.rawBlockIds,
    sourceMap: ctx.sourceMap,
    timings: timer.timings,
  };
}

const spotOf = (item: CompileDiagnostic) => `${item.file ?? ''}:${item.offset}`;

// Suppress validation warnings when compilation already reports the same source error.
function withoutDuplicates(warnings: CompileDiagnostic[], errors: CompileDiagnostic[]): CompileDiagnostic[] {
  if (errors.length === 0) return warnings;
  const spots = new Set(errors.map(spotOf));
  return warnings.filter((warning) => !spots.has(spotOf(warning)));
}

function createTimer(onPhase?: (phase: PhaseTiming) => void) {
  const timings: PhaseTiming[] = [];
  let last = performance.now();
  return {
    timings,
    mark(label: string) {
      const now = performance.now();
      const phase = { label, ms: now - last };
      timings.push(phase);
      onPhase?.(phase);
      last = now;
    },
  };
}

function collectScenes(program: ProgramNode, ctx: Context) {
  for (const item of program.body) {
    if (item.type !== 'Scene') continue;
    if (ctx.sceneByName.has(item.name)) {
      ctx.error(item, `'${item.name}' 장면이 이미 있습니다.`);
      continue;
    }
    const scene = { id: ctx.newId(), name: sceneDisplayName(item, ctx) ?? item.name };
    ctx.scenes.push(scene);
    ctx.sceneByName.set(item.name, scene);
  }

  if (ctx.scenes.length === 0) {
    const scene = { id: ctx.newId(), name: DEFAULT_SCENE_NAME };
    ctx.scenes.unshift(scene);
    ctx.sceneByName.set(scene.name, scene);
  }
}

function sceneDisplayName(item: { body: SceneMember[] }, ctx: Context): string | null {
  let value: Expr | null = null;
  for (const member of item.body) {
    if (member.type === 'Property' && member.name === 'name') value = member.value;
  }
  if (value === null) return null;
  if (value.type !== 'String') {
    ctx.error(value, `장면 이름(name)에는 문자열만 쓸 수 있습니다.`);
    return null;
  }
  return value.value;
}

function collectGlobals(program: ProgramNode, ctx: Context) {
  for (const item of program.body) {
    if (item.type === 'VarDecl' || item.type === 'ListDecl') {
      if (ctx.globals.has(item.name)) continue;
      const entry = makeVariable(item, ctx, null);
      if (entry) {
        ctx.variables.push(entry);
        ctx.globals.set(item.name, entry);
      }
    }
    if (item.type === 'TableDecl') collectTable(item, ctx);
  }
}

const CHART_KINDS = new Set(['bar', 'line', 'pie', 'scatter']);

// Entry chart columns start at zero; Entropy columns start at one.
function chartSpec(
  chart: TableChartNode,
  node: TableDeclNode,
  columns: number,
  ctx: Context,
): { type: string; title: string; xIndex: number; yIndex: number; categoryIndexes: number[] } | null {
  if (!CHART_KINDS.has(chart.kind)) {
    return ctx.error(node, `'${chart.kind}' 차트는 없습니다. ${[...CHART_KINDS].join(' · ')} 중에서 고르세요.`);
  }
  const column = (value: Expr | null): number | null => {
    if (!value) return -1;
    const constant = constantOf(value, ctx);
    if (constant === null) return null;
    const index = Number(constant);
    if (!Number.isInteger(index) || index < 1 || index > columns) {
      ctx.error(node, `테이블 '${node.name}' 에는 ${index}번째 열이 없습니다. (열은 ${columns}개입니다)`);
      return null;
    }
    return index - 1;
  };

  const xIndex = column(chart.x);
  const yIndex = column(chart.y);
  if (xIndex === null || yIndex === null) return null;
  const categoryIndexes = [];
  for (const value of chart.series) {
    const index = column(value);
    if (index === null) return null;
    categoryIndexes.push(index);
  }
  const extra = jsonObject(chart.meta, node, ctx);
  return { ...extra, type: chart.kind, title: chart.title ?? '', xIndex, yIndex, categoryIndexes };
}

function collectTable(node: TableDeclNode, ctx: Context): EntryTable | null {
  if (ctx.tableByName.has(node.name)) {
    return ctx.error(node, `'${node.name}' 테이블이 이미 있습니다.`);
  }
  const cells = (row: Expr[], keepNumbers: boolean) => {
    const values = row.map((cell) => constantOf(cell, ctx));
    // A number written without quotes stays a number, as an imported sheet stores it.
    return values.some((value) => value === null) ? null
      : values.map((value) => (keepNumbers && typeof value === 'number' ? value : String(value)));
  };

  const fields = cells(node.columns, false) as string[] | null;
  if (!fields) return null;
  const data: Array<Array<string | number>> = [];
  for (const row of node.rows) {
    const values = cells(row, true);
    if (!values) return null;
    if (values.length !== fields.length) {
      return ctx.error(node, `테이블 '${node.name}' 의 줄은 열 개수(${fields.length})와 같아야 합니다. 이 줄은 ${values.length}개입니다.`);
    }
    data.push(values);
  }

  const charts = [];
  for (const chart of node.charts ?? []) {
    const built = chartSpec(chart, node, fields.length, ctx);
    if (!built) return null;
    charts.push(built);
  }

  const entry = {
    id: ctx.newId(),
    name: node.displayName ?? node.name,
    object: null,
    fields,
    data,
    chart: charts,
  };
  ctx.tables.push(entry);
  ctx.tableByName.set(node.name, entry);
  return entry;
}

function makeVariable(
  node: VarDeclNode | ListDeclNode,
  ctx: Context,
  objectId: string | null,
): EntryVariable | null {
  // Entry's panel offers cloud and real-time storage on global variables only, but it loads and runs a
  // real-time variable that belongs to an object (EntryJS variable.js reads isRealTime whatever the owner),
  // and older saves contain them. Shared and stored variables stay global.
  if (node.scope && node.scope !== 'realtime' && objectId) {
    ctx.error(node, `'${node.scope}' 는 오브젝트 안의 변수·리스트에는 쓸 수 없습니다. 전역 선언에만 붙일 수 있습니다.`);
  }
  // The save manager recognizes stored globals by their @ prefix.
  const entryName = node.displayName ?? node.name;
  const base: EntryVariable = {
    name: node.scope === 'store' ? `${STORE_PREFIX}${entryName}` : entryName,
    id: ctx.newId(),
    visible: node.shown,
    value: 0,
    variableType: 'variable',
    isCloud: node.scope === 'shared',
    isRealTime: node.scope === 'realtime',
    cloudDate: false,
    object: objectId ?? node.savedObjectId ?? null,
    x: node.at ? Number(constantOf(node.at.x, ctx) ?? 0) : 0,
    y: node.at ? Number(constantOf(node.at.y, ctx) ?? 0) : 0,
  };
  if (node.order !== undefined) {
    if (!Number.isSafeInteger(node.order) || node.order < 1) {
      ctx.error(node, '변수·리스트 order 는 1 이상의 정수여야 합니다.');
    } else ctx.variableOrder.set(base.id, node.order);
  }

  if (node.type === 'ListDecl') {
    const elements = node.value.type === 'ListLiteral' ? node.value.elements : [];
    if (elements.length > 5000) {
      return ctx.error(node, `리스트 '${entryName}' 의 초기 항목이 ${elements.length.toLocaleString('en-US')}개라 Entry 한도 5,000개를 넘습니다.`, {
        code: 'E0008',
        help: '데이터를 여러 리스트로 나누거나, 필요한 범위만 저장하세요. Entry는 로드할 때 초과 항목을 잘라 데이터가 사라질 수 있습니다.',
      });
    }
    if (elements.length >= 4500) {
      ctx.notice(node, `리스트 '${entryName}' 이(가) ${elements.length.toLocaleString('en-US')}개로 Entry 한도 5,000개에 가깝습니다.`, {
        code: 'N0001',
        help: '실행 중 항목을 더 넣는다면 고정 크기 슬롯을 재사용하거나, 추가 전에 길이를 검사하세요.',
      });
    }
    const items = elements.map((element) => constantOf(element, ctx));
    if (items.some((item) => item === null)) return null;
    return {
      ...base,
      value: 0,
      variableType: 'list',
      array: (items as Array<string | number>).map((data) => ({ data })),
      // Entry list boxes are at least 100 pixels wide and tall.
      width: node.size ? Math.max(100, Number(constantOf(node.size.width, ctx) ?? 100)) : 100,
      height: node.size ? Math.max(100, Number(constantOf(node.size.height, ctx) ?? 120)) : 120,
    };
  }

  const value = constantOf(node.value, ctx);
  if (value === null) return null;
  if (!node.range) {
    return { ...base, value };
  }
  // Slider bounds must be known when the project is built.
  const min = constantOf(node.range.min, ctx);
  const max = constantOf(node.range.max, ctx);
  if (min === null || max === null) return null;
  if (typeof min === 'boolean' || typeof max === 'boolean' || isNaN(Number(min)) || isNaN(Number(max))) {
    ctx.error(node, '슬라이더의 최솟값과 최댓값은 숫자여야 합니다.');
    return null;
  }
  return {
    ...base,
    value,
    variableType: 'slide',
    // Entry keeps the bounds as saved (text or number): it assigns the maximum to a value that goes past it.
    minValue: min,
    maxValue: max,
  };
}

function constantOf(node: Expr, ctx: Context): string | number | boolean | null {
  switch (node.type) {
    case 'Number': return node.value;
    case 'String': return node.value;
    case 'Boolean': return node.value;
    case 'Color': return node.value;
    case 'Transparent': return 'transparent';
    case 'Unary':
      if (node.operator === '-' && node.argument.type === 'Number') return -node.argument.value;
      break;
    default: break;
  }
  return ctx.error(node, '변수·리스트의 초기값은 상수여야 합니다. 계산이 필요하면 when start 안에서 대입하세요.');
}

function collectObjects(program: ProgramNode, ctx: Context) {
  const register = (node: ObjectNode, scene: EntryScene) => {
    if (ctx.objectByName.has(node.name)) {
      ctx.error(node, `'${node.name}' 오브젝트가 이미 있습니다.`);
      return;
    }
    const object = {
      id: ctx.newId(),
      key: node.name,
      name: node.name,
      kind: node.kind,
      scene,
      node,
      pictures: new Map(),
      sounds: new Map(),
      locals: new Map(),
      defaultPicture: null,
      properties: new Map(),
      boxSize: null,
      center: null,
      script: [],
    };
    ctx.objects.push(object);
    ctx.objectByName.set(node.name, object);
  };

  for (const item of program.body) {
    if (item.type === 'Object') register(item, ctx.scenes[0]!);
    if (item.type === 'Scene') {
      const scene = ctx.sceneByName.get(item.name);
      for (const member of item.body) {
        if (member.type === 'Object') register(member, scene!);
      }
    }
  }

  for (const object of ctx.objects) collectObjectMembers(object, ctx);
}

// `@at x y` places the next script; extra `@thread` stacks of a function move into rawThreads.
function attachPositions(items: Array<{ type: string }>) {
  let pending: { x: number; y: number } | null = null;
  for (const item of items as Array<AnyNode & { type: string }>) {
    if (item.type === 'ScriptPos') {
      pending = { x: item.x as number, y: item.y as number };
      continue;
    }
    if (pending && (item.type === 'Event' || item.type === 'RawThread' || item.type === 'FunctionDecl')) item.pos = pending;
    pending = null;
    if (item.type === 'Scene' || item.type === 'Object') attachPositions(item.body as Array<{ type: string }>);
    if (item.type === 'FunctionDecl' && (item.body as Stmt[]).some(statement => statement.type === 'RawThread' || statement.type === 'ScriptPos')) {
      const body = item.body as Stmt[];
      const threads: Array<AnyNode & { type: string }> = [];
      let at: { x: number; y: number } | null = null;
      for (const statement of body as unknown as Array<AnyNode & { type: string }>) {
        if (statement.type === 'ScriptPos') at = { x: statement.x as number, y: statement.y as number };
        else if (statement.type === 'RawThread') {
          if (at) statement.pos = at;
          at = null;
          threads.push(statement);
        } else at = null;
      }
      item.rawThreads = threads;
      item.body = body.filter(statement => statement.type !== 'RawThread' && statement.type !== 'ScriptPos');
    }
  }
}

function reserveSavedIds(program: ProgramNode, ctx: Context) {
  for (const item of program.body) {
    if ((item.type === 'VarDecl' || item.type === 'ListDecl') && item.savedObjectId) {
      ctx.newId.reserve(item.savedObjectId);
    }
  }
  const objects = program.body.flatMap(item => item.type === 'Object' ? [item]
    : item.type === 'Scene' ? item.body.filter((node): node is ObjectNode => node.type === 'Object') : []);
  for (const object of objects) for (const member of object.body) {
    if ((member.type === 'Costume' || member.type === 'Sound') && member.forceId) {
      ctx.newId.reserve(member.forceId);
      ctx.forcedResourceIds.add(member.forceId);
    }
  }
}

// Entry resources can share IDs across objects, but not within one shelf.
function resourceId(member: CostumeNode | SoundNode, ctx: Context): string | null {
  if (!member.forceId) return ctx.newId();
  const scope = JSON.stringify([ctx.object?.id, member.type, member.forceId]);
  if (ctx.forcedResourceScopes.has(scope)) {
    return ctx.error(member, `force id "${member.forceId}" 는 이미 다른 ${member.type === 'Costume' ? '모양' : '소리'}이(가) 이 오브젝트에서 쓰고 있습니다.`);
  }
  ctx.forcedResourceScopes.add(scope);
  return member.forceId;
}

// The object a `@meta '{...}'` text holds; anything else is reported.
function jsonObject(text: string | null | undefined, node: Node, ctx: Context): Record<string, any> | null {
  if (text === null || text === undefined) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, any>;
  } catch { /* reported below */ }
  return ctx.error(node, '@meta 에는 JSON 객체 문자열을 넣어야 합니다.');
}

function collectObjectMembers(object: CompiledObject, ctx: Context) {
  ctx.object = object;

  for (const member of object.node.body) {
    switch (member.type) {
      case 'Costume': {
        const asset = makeAsset('image', {
          id: resourceId(member, ctx) ?? ctx.newId(), file: member.file, name: member.displayName ?? member.id,
          width: member.width, height: member.height,
        }, ctx, member);
        // `type` and `@meta` restore what Entry saved when it differs from what the file alone says.
        if (member.imageType !== null) asset.imageType = member.imageType;
        const meta = jsonObject(member.meta, member, ctx);
        if (meta?.dimension && typeof meta.dimension === 'object') Object.assign(asset.dimension ??= { width: 100, height: 100 }, meta.dimension);
        object.pictures.set(member.id, asset);
        if (member.isDefault || !object.defaultPicture) object.defaultPicture = asset;
        break;
      }
      case 'Sound': {
        const asset = makeAsset('sound', {
          id: resourceId(member, ctx) ?? ctx.newId(),
          file: member.file,
          name: member.displayName ?? member.id,
          duration: member.duration,
        }, ctx, member);
        object.sounds.set(member.id, asset);
        break;
      }
      case 'Property':
        object.properties.set(member.name, member.value);
        break;
      case 'BoxSize':
        object.boxSize = member;
        break;
      case 'Center':
        object.center = member;
        break;
      case 'VarDecl': case 'ListDecl': {
        if (object.locals.has(member.name)) break;
        const entry = makeVariable(member, ctx, object.id);
        if (entry) {
          ctx.variables.push(entry);
          object.locals.set(member.name, entry);
        }
        break;
      }
      default: break;
    }
  }

  // Keep both resource spellings because Entry resolves the stored name at runtime.
  for (const member of object.node.body) {
    if (member.type !== 'Costume' && member.type !== 'Sound') continue;
    if (!member.displayName || member.displayName === member.id) continue;
    const shelf = member.type === 'Costume' ? object.pictures : object.sounds;
    if (!shelf.has(member.displayName)) shelf.set(member.displayName, shelf.get(member.id)!);
  }

  // Event-local declarations belong to the object.
  for (const member of object.node.body) {
    if (member.type === 'Event') collectHandlerVariables(member.body, object, ctx);
  }
  ctx.object = null;
}

function collectHandlerVariables(statements: Stmt[], object: CompiledObject, ctx: Context) {
  for (const statement of statements) {
    if (statement.type === 'Switch') for (const clause of statement.cases) collectHandlerVariables(clause.body, object, ctx);
    if (statement.type === 'VarDecl' || statement.type === 'ListDecl') {
      if (!object.locals.has(statement.name) && !ctx.globals.has(statement.name)) {
        const entry = makeVariable(
          statement.type === 'VarDecl'
            ? { ...statement, value: { type: 'Number', value: 0, loc: statement.loc } }
            : statement,
          ctx,
          object.id,
        );
        if (entry) {
          ctx.variables.push(entry);
          object.locals.set(statement.name, entry);
        }
      }
    }
    const fields = statement as unknown as AnyNode;
    for (const key of ['consequent', 'alternate', 'body']) {
      const block = fields[key];
      if (Array.isArray(block)) collectHandlerVariables(block as Stmt[], object, ctx);
    }
  }
}

function collectFunctions(program: ProgramNode, ctx: Context) {
  const register = (node: FunctionDeclNode, owner: string | null) => {
    if (node.order !== undefined && (!Number.isSafeInteger(node.order) || node.order < 1)) {
      ctx.error(node, '함수 order 는 1 이상의 정수여야 합니다.');
    }
    if (ctx.functionByName.has(node.name)) {
      ctx.error(node, `'${node.name}' 함수가 이미 있습니다. 엔트리 함수는 작품 전체에서 이름이 하나여야 합니다.`);
      return;
    }
    const returns = findReturns(node.body);

    const booleanParams = new Set(node.booleanParams ?? []);
    const fn = {
      id: ctx.newId(),
      name: node.name,
      node,
      owner,
      params: node.params,
      booleanParams,
      paramTypes: new Map(node.params.map((param) => [
        param,
        `${booleanParams.has(param) ? 'booleanParam' : 'stringParam'}_${ctx.newId()}`,
      ])),
      isValue: returns.some(node => node.value !== null),
      localVariables: [],
    };
    ctx.functions.push(fn);
    ctx.functionByName.set(node.name, fn);
  };

  for (const item of program.body) {
    if (item.type === 'FunctionDecl') register(item, null);
    if (item.type === 'Object') {
      for (const member of item.body) if (member.type === 'FunctionDecl') register(member, item.name);
    }
    if (item.type === 'Scene') {
      for (const object of item.body) {
        if (object.type !== 'Object') continue;
        for (const member of object.body) if (member.type === 'FunctionDecl') register(member, object.name);
      }
    }
  }
  ctx.functions.sort((a, b) => (a.node?.order ?? Infinity) - (b.node?.order ?? Infinity));
}

function findReturns(statements: Stmt[], found: ReturnNode[] = []): ReturnNode[] {
  for (const statement of statements) {
    if (statement.type === 'Switch') for (const clause of statement.cases) findReturns(clause.body, found);
    if (statement.type === 'Return') found.push(statement);
    const fields = statement as unknown as AnyNode;
    for (const key of ['consequent', 'alternate', 'body']) {
      const block = fields[key];
      if (Array.isArray(block)) findReturns(block as Stmt[], found);
    }
  }
  return found;
}

function collectMessages(program: ProgramNode, ctx: Context) {
  const signalDeclarations = new Map<string, import('@entropy/parser').SignalDeclNode>();
  for (const item of program.body) {
    if (item.type !== 'SignalDecl') continue;
    const previous = signalDeclarations.get(item.name);
    if (previous) {
      ctx.error(item, `신호 '${item.name}' 이(가) 이미 선언되어 있습니다.`, {
        code: 'E0001', help: '다른 신호라면 별도의 이름을 쓰고 as로 표시 이름을 지정하세요.',
        related: [ctx.diagnostic(previous, '처음 선언한 위치입니다.')],
      });
      continue;
    }
    signalDeclarations.set(item.name, item);
    ctx.messageId(item.name);
    ctx.messageByName.get(item.name)!.name = item.displayName ?? item.name;
  }
  collectReferencedMessages(program, ctx);
}

function collectReferencedMessages(node: unknown, ctx: Context) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((child) => collectReferencedMessages(child, ctx));
    return;
  }
  const item = node as AnyNode;
  if (item.type === 'Send' && (item.signal as AnyNode | undefined)?.type === 'String') {
    ctx.messageId((item.signal as { value: string }).value);
  }
  if (item.type === 'Event' && item.event === 'signal') ctx.messageId(item.signal as string);
  for (const [key, value] of Object.entries(item)) {
    if (key !== 'loc') collectReferencedMessages(value, ctx);
  }
}

function compileFunctions(ctx: Context) {
  for (const fn of ctx.functions) {
    if (fn.generated) continue;
    ctx.object = (fn.owner ? ctx.objectByName.get(fn.owner) : null) ?? null;
    ctx.locals = ctx.object?.locals ?? new Map();
    ctx.funcScope = {
      id: fn.id,
      name: fn.name,
      params: fn.paramTypes,
      localVars: new Map(),
      bindings: new Map(),
      declarations: new Map(),
    };

    const declared = fn.node!;
    // Store constant initializers in Entry’s per-call locals.
    for (const statement of declared.body) {
      if (statement.type !== 'VarDecl') continue;
      const value = functionLocalInitialValue(statement.value);
      if (value === null) continue;
      ctx.funcScope.declarations.set(statement, {
        id: `${ctx.funcScope.id}_${ctx.newId()}`,
        displayName: statement.displayName ?? statement.name,
        value,
      });
    }
    const tail = declared.body[declared.body.length - 1] as ReturnNode | undefined;
    const simpleReturn = tail?.type === 'Return' && tail.value !== null && findReturns(declared.body).length === 1;
    if (fn.isValue && !simpleReturn) {
      const id = ctx.newId();
      ctx.funcScope.returnId = id;
      // Entry's function-local reads turn empty strings and false into 0.
      ctx.variables.push({ id, name: `[Entropy] ${fn.name} return`, value: 0, visible: false,
        variableType: 'variable', isCloud: false, isRealTime: false, cloudDate: false,
        object: null, x: 0, y: 0 });
    }
    const body = simpleReturn ? declared.body.slice(0, -1) : declared.body;
    const statements = compileStatements(body, ctx, false);
    const returnId = ctx.funcScope.returnId;
    if (returnId) statements.push(ctx.block('set_variable', [returnId, ctx.number(0), null]));
    const returnValue = returnId ? ctx.block('get_variable', [returnId, null])
      : fn.isValue && tail ? compileValue(tail.value, ctx) : null;
    if (fn.isValue && statements.length === 0) {
      ctx.warn(tail ?? declared, `값 함수 '${fn.name}' 의 실행 본문이 비어 있습니다. EntryJS는 반환 식을 반복 평가하고 실행을 양보할 수 있습니다.`, {
        code: 'W0009',
        help: 'EntryJS 4.0.23에서 동기 반환 식은 3번 평가되며, 대기하는 반환 식은 경로에 따라 횟수가 달라집니다. 한 번 평가하려면 return 앞에 stop을 적어 실행 본문을 명시하세요.',
        related: [ctx.diagnostic(declared, '상수 초기값의 지역 변수 선언은 실행 블록을 만들지 않습니다.')],
      });
    }

    const field = (declared.header ? compileRawBlock(declared.header, ctx) : null) ?? buildFunctionFields(fn, ctx);
    const params = fn.isValue ? [field, null, null, returnValue] : [field, null];
    const create = ctx.block(fn.isValue ? 'function_create_value' : 'function_create', params, [statements]);
    ctx.applyComment(declared, create);
    const threadIndex = declared.create !== undefined ? applyCreateMeta(create, declared.create, declared, ctx) : undefined;
    create.x = declared.pos?.x ?? 50;
    create.y = declared.pos?.y ?? 30;
    const detached = (declared.rawThreads ?? []).map(thread => {
      const blocks = compileRawThread(thread, ctx);
      if (blocks[0] && thread.pos) { blocks[0].x = thread.pos.x; blocks[0].y = thread.pos.y; }
      return blocks;
    });

    fn.localVariables = [...ctx.funcScope.localVars].map(
      ([, local]) => ({ id: local.id, name: local.displayName, value: local.value ?? 0 }),
    );
    fn.content = detached;
    fn.content.splice(Math.min(threadIndex ?? 0, detached.length), 0, [create]);
    fn.type = fn.isValue ? 'value' : 'normal';
    if (declared.entity !== undefined) applyEntityMeta(fn, declared.entity, declared, ctx);

    ctx.funcScope = null;
    ctx.locals = new Map();
    ctx.object = null;
  }
}

function functionLocalInitialValue(value: Expr): string | number | boolean | null {
  switch (value.type) {
    case 'Number': case 'String': case 'Color': case 'Boolean': return value.value;
    case 'Transparent': return 'transparent';
    case 'Unary': return value.operator === '-' && value.argument.type === 'Number'
      ? -value.argument.value
      : null;
    default: return null;
  }
}

// Omit labels for automatic parameter names to match Entry's function header.
function buildFunctionFields(fn: CompiledFunction, ctx: Context): EntryBlock {
  let next: EntryParam = null;
  for (let i = fn.params.length - 1; i >= 0; i -= 1) {
    const name = fn.params[i]!;
    next = fn.booleanParams?.has(name)
      ? ctx.block('function_field_boolean', [ctx.block(fn.paramTypes.get(name)!, [null]), next])
      : ctx.block('function_field_string', [ctx.block(fn.paramTypes.get(name)!, []), next]);
    if (!isAutoParamName(name, i)) next = ctx.block('function_field_label', [name, next]);
  }
  return ctx.block('function_field_label', [fn.node?.displayName ?? fn.name, next]);
}

function compileObjects(ctx: Context) {
  for (const object of ctx.objects) {
    ctx.object = object;
    ctx.locals = object.locals;
    ctx.funcScope = null;

    const defaults = compileBrushDefaults(object, ctx);
    if (defaults) {
      object.script.push(defaults);
    }
    const placed = new Map<EntryBlock[], { x: number; y: number }>();
    for (const member of object.node.body) {
      if (member.type !== 'Event' && member.type !== 'RawThread') continue;
      const thread = member.type === 'Event' ? compileEvent(member, ctx) : compileRawThread(member, ctx);
      if (!thread) continue;
      if (!thread[0]) {
        // The decompiler emits @thread { } for an explicitly saved empty stack.
        if (member.type === 'RawThread') object.script.push(thread);
        continue;
      }
      ctx.applyComment(member, thread[0]);
      object.script.push(thread);
      if (member.pos) placed.set(thread, member.pos);
    }
    layoutThreads(object.script);
    for (const [thread, pos] of placed) { thread[0]!.x = pos.x; thread[0]!.y = pos.y; }
    ctx.object = null;
    ctx.locals = new Map();
  }
}

function compileEvent(event: EventNode, ctx: Context): EntryBlock[] | null {
  const body = () => compileStatements(event.body, ctx);

  switch (event.event) {
    case 'start': return [ctx.block('when_run_button_click', [null]), ...body()];
    case 'scene_start': return [ctx.block('when_scene_start', [null]), ...body()];
    case 'click': return [ctx.block('when_object_click', [null]), ...body()];
    case 'click_up': return [ctx.block('when_object_click_canceled', [null]), ...body()];
    case 'stage_click': return [ctx.block('mouse_clicked', [null]), ...body()];
    case 'stage_click_up': return [ctx.block('mouse_click_cancled', [null]), ...body()];
    case 'cloned': return [ctx.block('when_clone_start', [null]), ...body()];

    case 'signal':
      return [ctx.block('when_message_cast', [null, ctx.messageId(event.signal!)]), ...body()];

    case 'key': {
      const code = keyCodeOf(event.key);
      if (!code) return ctx.error(event, `알 수 없는 키 이름 "${event.key}" 입니다.${didYouMean(event.key!, Object.keys(KEY_CODES))}`);
      return [ctx.block('when_some_key_pressed', [null, code]), ...body()];
    }

    case 'key_up': {
      // Entry has no key-release event, so poll for a press followed by a release.
      const code = keyCodeOf(event.key);
      if (!code) return ctx.error(event, `알 수 없는 키 이름 "${event.key}" 입니다.${didYouMean(event.key!, Object.keys(KEY_CODES))}`);
      const pressed = () => ctx.block('is_press_some_key', [code, null]);
      const loop = ctx.block('repeat_inf', [null, null], [[
        ctx.block('wait_until_true', [pressed(), null]),
        ctx.block('wait_until_true', [ctx.block('boolean_not', [null, pressed(), null]), null]),
        ...body(),
      ]]);
      return [ctx.block('when_run_button_click', [null]), loop];
    }

    default:
      ctx.error(event, `'${event.event}' 이벤트는 엔트리 블록으로 바꿀 수 없습니다.`);
      return null;
  }
}

// Apply declared brush defaults before the object's other start scripts.
function compileBrushDefaults(object: CompiledObject, ctx: Context): EntryBlock[] | null {
  const present = BRUSH_DEFAULT_PROPERTIES.filter((name) => object.properties.has(name));
  if (present.length === 0) return null;

  const blocks = [ctx.block('when_run_button_click', [null])];
  for (const name of present) {
    const value = object.properties.get(name)!;
    const assign: AssignNode = {
      type: 'Assign',
      operator: '=',
      target: { type: 'Identifier', name, loc: value.loc! },
      value,
      loc: value.loc!,
    };
    for (const block of compileStatement(assign, ctx)) blocks.push(block);
  }
  return blocks;
}

function assemble(program: ProgramNode, ctx: Context, options: CompileOptions): EntryProject {
  const projectDecl = program.body.find((item) => item.type === 'Project');
  const fields = new Map((projectDecl?.fields ?? []).map((field) => [field.field, field.value]));

  const textField = (name: string) => {
    const value = fields.get(name);
    return value?.type === 'String' ? value.value : undefined;
  };
  const numberField = (name: string) => {
    const value = fields.get(name);
    return value?.type === 'Number' ? value.value : undefined;
  };

  const objects = ctx.objects.map((object) => buildObject(object, ctx));
  ctx.variables.sort((a, b) => (ctx.variableOrder.get(a.id) ?? Infinity) - (ctx.variableOrder.get(b.id) ?? Infinity));

  // Project fields that restore Entry state outside the code (see PROJECT_WORDS in the parser).
  const typed = <T extends string | number | boolean>(name: string, kind: 'string' | 'number' | 'boolean'): T | undefined => {
    const value = fields.get(name);
    if (!value) return undefined;
    const given = value.type === 'String' ? 'string' : value.type === 'Number' ? 'number' : 'boolean';
    if (given === kind) return value.value as T;
    ctx.error(value, `${name} 에는 ${kind === 'string' ? '문자열' : kind === 'number' ? '숫자' : 'true 또는 false'}를 써야 합니다.`);
    return undefined;
  };
  const monitor = (kind: 'timer' | 'answer'): EntryVariable => {
    const value = fields.get(`${kind}_value`);
    return {
      name: kind === 'timer' ? typed<string>('timer_name', 'string') ?? '초시계' : '대답',
      id: ctx.newId(),
      visible: typed<boolean>(`${kind}_visible`, 'boolean') ?? false,
      value: value && value.type !== 'Boolean' ? value.value : 0,
      variableType: kind,
      isCloud: false, isRealTime: false, cloudDate: false, object: null,
      x: typed<number>(`${kind}_x`, 'number') ?? (kind === 'timer' ? 134 : 150),
      y: typed<number>(`${kind}_y`, 'number') ?? (kind === 'timer' ? -70 : -100),
    };
  };
  ctx.variables.push(monitor('timer'), monitor('answer'));

  // A project that names its modules gets exactly those, as Entry saved them; otherwise they follow from the blocks used.
  const moduleList = (name: string, inferred: Set<string>): string[] => {
    const text = typed<string>(name, 'string');
    if (text === undefined) return [...inferred];
    ctx.modulesDeclared = true;
    return text.split(',').map((item) => item.trim()).filter(Boolean);
  };
  const selected = typed<string>('selected', 'string');
  // `=id` is the saved id of an object that is no longer there.
  const selectedId = selected === undefined ? objects[0]?.id
    : selected.startsWith('=') ? selected.slice(1) : ctx.objectByName.get(selected)?.id;
  if (selected !== undefined && !selectedId) ctx.error(fields.get('selected')!, `선택된 오브젝트 '${selected}' 를 찾을 수 없습니다.`);

  const project: EntryProject = {
    objects,
    scenes: ctx.scenes.map(({ id, name }) => ({ id, name })),
    variables: ctx.variables,
    messages: ctx.messages,
    functions: ctx.functions.map((fn) => ({
      ...fn.extra,
      id: fn.id,
      type: fn.type ?? 'normal',
      localVariables: fn.localVariables ?? [],
      useLocalVariables: typeof fn.extra?.useLocalVariables === 'boolean' ? fn.extra.useLocalVariables : (fn.localVariables ?? []).length > 0,
      content: JSON.stringify(fn.content ?? []),
    })),
    tables: ctx.tables,
    speed: numberField('fps') ?? 60,
    interface: {
      menuWidth: typed<number>('menu_width', 'number') ?? 280,
      canvasWidth: typed<number>('canvas_width', 'number') ?? 480,
      object: selectedId ?? null,
    },
    expansionBlocks: moduleList('expansion_blocks', ctx.expansionBlocks),
    // Entry initializes AI modules only when project.aiUtilizeBlocks lists them.
    aiUtilizeBlocks: moduleList('ai_blocks', ctx.aiUtilizeBlocks),
    hardwareLiteBlocks: [],
    externalModules: [],
    externalModulesLite: [],
    name: options.name ?? textField('title') ?? 'Entropy 작품',
    isPracticalCourse: false,
  };

  const description = textField('description');
  if (description !== undefined) project.description = description;
  const mapField = fields.get('scalar_bank_map');
  if (mapField) {
    try {
      const map = JSON.parse(textField('scalar_bank_map') ?? '');
      if (!map || typeof map !== 'object' || Array.isArray(map) ||
          !Object.values(map).every(names => typeof names === 'string')) {
        throw new Error();
      }
      project.entropyScalarMap = map;
    } catch {
      ctx.error(mapField, 'scalar_bank_map에는 뱅크 이름별 슬롯 이름을 줄바꿈으로 구분한 문자열을 담은 JSON 객체 문자열을 넣어야 합니다.');
    }
  }
  const learningField = fields.get('learning_json');
  if (learningField?.type === 'String') {
    try {
      const learning: unknown = JSON.parse(learningField.value);
      if (!learning || typeof learning !== 'object' || Array.isArray(learning)) throw new Error();
      project.learning = learning as Record<string, unknown>;
    } catch {
      ctx.error(learningField, 'learning_json에는 JSON 객체 문자열을 넣어야 합니다.');
    }
  }
  return project;
}

function buildObject(object: CompiledObject, ctx: Context): EntryObject {
  const properties = object.properties;
  const number = <T extends number | null>(name: string, fallback: T): number | T => {
    const value = properties.get(name);
    if (value === undefined) return fallback;
    if (value.type === 'Number') return value.value;
    if (value.type === 'Unary' && value.operator === '-' && value.argument.type === 'Number') {
      return -value.argument.value;
    }
    ctx.error(value, `속성 '${name}' 에는 숫자만 쓸 수 있습니다.`);
    return fallback;
  };
  const string = (name: string, fallback: string) => {
    const value = properties.get(name);
    if (value === undefined) return fallback;
    if (value.type === 'String') return value.value;
    if (value.type === 'Color') return value.value;
    if (value.type === 'Transparent') return 'transparent';
    if (value.type === 'Keyword' || value.type === 'Identifier') return value.name;
    ctx.error(value, `속성 '${name}' 에는 문자열만 쓸 수 있습니다.`);
    return fallback;
  };
  const boolean = (name: string, fallback: boolean) => {
    const value = properties.get(name);
    if (value === undefined) return fallback;
    if (value.type === 'Boolean') return value.value;
    ctx.error(value, `속성 '${name}' 에는 true 또는 false 만 쓸 수 있습니다.`);
    return fallback;
  };

  const isText = object.kind === 'text';
  const picture = object.defaultPicture;
  const size = number('size', null);
  // A percentage divided by 100 cannot give every saved scale (1/3, for one), so the ratio can be given as it was saved.
  const scaleX = number('scale_ratio_x', null) ?? number('scale_x', size ?? 100) / 100;
  const scaleY = number('scale_ratio_y', null) ?? number('scale_y', size ?? 100) / 100;

  const entity: EntryEntity = {
    x: number('x', 0),
    y: number('y', 0),
    regX: 0,
    regY: 0,
    scaleX,
    scaleY,
    rotation: number('angle', 0),
    direction: number('way', 90),
    width: 100,
    height: 100,
    font: 'undefinedpx ',
    visible: boolean('visible', true),
  };

  if (!isText) {
    const width = picture?.dimension?.width ?? 100;
    const height = picture?.dimension?.height ?? 100;
    // Keep costume registration points because they determine the object's stage position.
    Object.assign(entity, {
      regX: object.center?.x ?? width / 2,
      regY: object.center?.y ?? height / 2,
      width: object.boxSize?.width ?? width,
      height: object.boxSize?.height ?? height,
    });
  }

  const result: EntryObject = {
    id: object.id,
    name: string('name', object.key),
    script: JSON.stringify(object.script),
    objectType: isText ? 'textBox' : 'sprite',
    rotateMethod: string('rotation', 'free'),
    scene: object.scene.id,
    sprite: {
      pictures: [...new Set(object.pictures.values())],
      sounds: [...new Set(object.sounds.values())],
    },
    lock: boolean('lock', false),
    entity,
  };

  if (isText) {
    const text = string('text_content', '');
    const fontSize = number('font_size', 20);
    const family = string('font', DEFAULT_FONT);
    const bold = boolean('text_bold', false);
    const italic = boolean('text_italic', false);
    const aligns: Record<string, number> = { center: 0, left: 1, right: 2 };
    const align = aligns[string('text_align', 'center')] ?? 0;

    Object.assign(entity, {
      font: [bold && 'bold', italic && 'italic', `${fontSize}px`, family].filter(Boolean).join(' '),
      colour: string('font_color', '#000000'),
      text,
      textAlign: align,
      lineBreak: boolean('line_break', false),
      // Entry text boxes start with a white background.
      bgColor: string('bg_color', '#ffffff'),
      underLine: boolean('text_underline', false),
      strike: boolean('text_strikethrough', false),
      fontSize,
      // Text bounds are an estimate without font layout; explicit size overrides them.
      width: object.boxSize?.width ?? Math.max(text.length * fontSize * 0.85, fontSize),
      height: object.boxSize?.height ?? Math.round(fontSize * 1.1),
    });
    // The object's own text, which Entry keeps apart from the entity's; it follows the displayed text unless named.
    result.text = string('text_label', text);
  } else {
    result.selectedPictureId = picture?.id ?? null;
    if (!picture) ctx.warn(object.node, `오브젝트 '${object.key}' 에 모양(costume)이 없습니다.`);
  }

  return result;
}

