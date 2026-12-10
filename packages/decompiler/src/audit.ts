import { codeChanges } from './exact.ts';
import { named } from './naming.ts';
import type { RawEntity, TarEntry } from './types.ts';

export { functionBlocks, functionLabel, named } from './naming.ts';

export interface ProjectDifference {
  kind: 'data' | 'metadata' | 'code' | 'layout' | 'asset';
  path: string;
  before: string;
  after: string;
}

export interface ProjectAudit {
  counts: Record<ProjectDifference['kind'], number>;
  differences: ProjectDifference[];
  truncated: boolean;
  checkedAssets: number;
  unavailableAssets: number;
  excluded: string[];
}

export interface ProjectAuditOptions {
  beforeAssets?: TarEntry[];
  afterAssets?: TarEntry[];
  maxDifferences?: number;
}

function omit(value: RawEntity, keys: string[]): RawEntity {
  const result = { ...value };
  for (const key of keys) delete result[key];
  return result;
}

function snapshot(project: RawEntity) {
  const refs = new Map<string, string>();
  const index = (items: RawEntity[], kind: string, name: (item: RawEntity) => string) => {
    const list = named(items, name);
    for (const { item, label } of list) refs.set(item.id, `${kind}:${label}`);
    return list;
  };
  const scenes = index(project.scenes ?? [], 'scene', item => String(item.name));
  const objects = index(project.objects ?? [], 'object', item => `${refs.get(item.scene) ?? item.scene}/${item.name}`);
  const variables = index(project.variables ?? [], 'variable', item => `${refs.get(item.object) ?? item.object}/${item.variableType}/${item.name}`);
  const messages = index(project.messages ?? [], 'signal', item => String(item.name));
  const tables = index(project.tables ?? [], 'table', item => String(item.name));
  // Functions are matched by position: the decompiler keeps their order, and names may be missing or repeated.
  const functions = (project.functions ?? []).map((item: RawEntity, position: number) => ({ item, key: `#${position + 1}` }));
  const assets = new Map<string, RawEntity>();
  const objectRefs = new Map<RawEntity, Map<string, string>>();
  for (const { item: object, key } of objects) {
    const local = new Map<string, string>();
    for (const kind of ['pictures', 'sounds']) {
      for (const { item, key: name } of named(object.sprite?.[kind] ?? [], item => String(item.name))) {
        const identity = `objects[${key}].sprite.${kind}[${name}]`;
        local.set(item.id, identity);
        if (!refs.has(item.id)) refs.set(item.id, identity);
        assets.set(identity, item);
      }
    }
    objectRefs.set(object, local);
  }

  const remap = (id: unknown) => typeof id === 'string' ? refs.get(id) ?? id : id;
  const value = omit(project, ['objects', 'variables', 'functions', 'messages', 'tables', 'scenes']);
  if (project.interface) value.interface = { ...project.interface, object: remap(project.interface.object) };
  value.scenes = scenes.map(({ item }) => omit(item, ['id']));
  value.messages = messages.map(({ item }) => omit(item, ['id']));
  value.variableOrder = variables.filter(({ item }) => !['timer', 'answer'].includes(item.variableType)).map(({ key }) => key);
  value.variables = Object.fromEntries(variables.map(({ item, key }) => [key, { ...omit(item, ['id']), object: remap(item.object) }]));
  value.tables = Object.fromEntries(tables.map(({ item, key }) => [key, { ...omit(item, ['id']), object: remap(item.object) }]));
  value.objectOrder = Object.fromEntries(scenes.map(({ item, key }) => [key, objects.filter(({ item: obj }) => obj.scene === item.id).map(({ key }) => key)]));
  value.objects = Object.fromEntries(objects.map(({ item, key }) => {
    const own = objectRefs.get(item)!;
    const sprite = { ...item.sprite };
    for (const kind of ['pictures', 'sounds']) {
      sprite[kind] = (sprite[kind] ?? []).map((asset: RawEntity) => omit(asset, ['id', 'fileurl', 'filename', 'pngurl']));
    }
    return [key, { ...omit(item, ['id', 'script']), scene: remap(item.scene),
      selectedPictureId: own.get(item.selectedPictureId) ?? refs.get(item.selectedPictureId) ?? item.selectedPictureId,
      sprite }];
  }));
  value.functions = Object.fromEntries(functions.map(({ item, key }: { item: RawEntity; key: string }) => {
    const locals = named(item.localVariables ?? [], variable => String(variable.name));
    return [key, { ...omit(item, ['id', 'content']), localVariables: locals.map(({ item: variable }) => omit(variable, ['id'])) }];
  }));
  return { value, assets };
}

function describe(value: unknown): string {
  if (value === undefined) return '(missing)';
  if (Array.isArray(value)) return `array(${value.length})`;
  if (value && typeof value === 'object') return `object(${Object.keys(value).slice(0, 8).join(', ')})`;
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

// Compare saved data directly; source convergence alone cannot detect first-round loss.
export function compareEntryProjects(before: RawEntity, after: RawEntity, options: ProjectAuditOptions = {}): ProjectAudit {
  const left = snapshot(before), right = snapshot(after);
  const report: ProjectAudit = {
    counts: { data: 0, metadata: 0, code: 0, layout: 0, asset: 0 }, differences: [], truncated: false,
    checkedAssets: 0, unavailableAssets: 0,
    excluded: [
      'generated IDs', 'asset archive paths', 'omitted defaults',
      'block coordinates other than where a script starts', 'comment coordinates',
      'a function body stored after its definition block (EntryJS moves it inside on load)',
    ],
  };
  const limit = Math.max(0, options.maxDifferences ?? 100);
  const add = (kind: ProjectDifference['kind'], path: string, before: unknown, after: unknown) => {
    report.counts[kind]++;
    if (report.differences.length < limit) report.differences.push({ kind, path, before: describe(before), after: describe(after) });
    else report.truncated = true;
  };
  const pending = [{ a: left.value, b: right.value, path: '', kind: 'metadata' as ProjectDifference['kind'] }];
  while (pending.length) {
    const { a, b, path, kind } = pending.pop()!;
    if (Object.is(a, b)) continue;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) {
      add(kind, path, a, b); continue;
    }
    if (Array.isArray(a) && a.length !== b.length) add(kind, `${path}.length`, a.length, b.length);
    // Added defaults are harmless; missing or changed original fields must be visible.
    for (const key of Object.keys(a)) {
      const childPath = path ? `${path}${Array.isArray(a) ? `[${key}]` : `.${key}`}` : key;
      const childKind = ['variables', 'tables', 'messages', 'variableOrder', 'objectOrder', 'scenes'].includes(key) && !path ? 'data'
        : key === 'interface' && !path ? 'layout' : kind;
      pending.push({ a: (a as RawEntity)[key], b: b[key], path: childPath, kind: childKind });
    }
  }
  // Code is compared in the canonical form the decompiler's own check uses (exact.ts), so the two agree.
  for (const change of codeChanges(before, after)) {
    report.counts.code++;
    if (report.differences.length < limit) report.differences.push({ kind: 'code', ...change });
    else report.truncated = true;
  }
  const originalAssets = new Map(options.beforeAssets?.map(asset => [asset.name, asset.data]));
  const rebuiltAssets = new Map(options.afterAssets?.map(asset => [asset.name, asset.data]));
  const checked = new Set<string>();
  for (const [path, asset] of left.assets) {
    const other = right.assets.get(path);
    if (!other) continue;
    const pair = JSON.stringify([asset.fileurl, other.fileurl]);
    if (checked.has(pair)) continue;
    checked.add(pair);
    if (!asset.fileurl && !other.fileurl) continue;
    const a = originalAssets.get(asset.fileurl), b = rebuiltAssets.get(other.fileurl);
    if (a && !b) { add('asset', path, `${a.length} bytes`, undefined); continue; }
    if (!a || !b) { report.unavailableAssets++; continue; }
    report.checkedAssets++;
    if (a.length !== b.length || a.some((byte, i) => byte !== b[i])) add('asset', path, `${a.length} bytes`, `${b.length} bytes (different content)`);
  }
  return report;
}
