import type { ProjectReader } from './reader.ts';

export interface RawBlock {
  type?: string;
  params?: any[];
  statements?: RawBlock[][];
  [key: string]: any;
}

export type RawEntity = Record<string, any>;

export interface TarEntry {
  name: string;
  data: Uint8Array;
}

export interface OutputFile {
  path: string;
  data: Uint8Array;
}

export type CollectedAsset = OutputFile;

export interface VarInfo {
  identifier: string;
  isList: boolean;
  objectId: string | null;
  savedObjectId?: string;
  source: RawEntity;
  store?: boolean;
  order?: number;
}

export interface ResourceInfo {
  identifier: string;
  source: RawEntity;
  owner: RawEntity;
  relativePath?: string | null;
  blankImage?: boolean;
}

export interface SceneInfo {
  identifier: string;
  displayName: string;
}

export interface ObjectInfo {
  identifier: string;
  displayName: string;
  kind: string;
  sceneId: string;
}

export interface TableInfo {
  identifier: string;
  source: RawEntity;
}

export interface FunctionLocal {
  name: string;
  // Preserve display names with as when they differ from Entropy identifiers.
  entryName: string;
  value: string | number | boolean;
}

export interface FunctionInfo {
  // Function IDs scope parameter block types.
  id: string;
  name: string;
  params: string[];
  locals: FunctionLocal[];
  displayLabel: string;
  order?: number;
  saveKind?: 'save' | 'async';
  // The project's function entry, for fields the declaration cannot carry.
  entity?: RawEntity;
}

export type FunctionField =
  | { kind: 'label'; text: string }
  | { kind: 'param'; blockType: string | null; boolean: boolean };

export interface OwnedFunction {
  id: string;
  entry: FunctionInfo;
  createBlock: RawBlock;
  content: RawBlock[][];
}

export interface DecompileOptions {
  // Filled with the files the `exact: true` check parses, for a caller that compiles the text next.
  cache?: import('../../compiler/src/types.ts').CompileCache;
  sizes?: boolean;
  keepSvg?: boolean;
  // Preserve saved monitor positions by default; false lets Entry lay them out.
  positions?: boolean;
  // Keep declarations, scenes, functions and objects in one source string.
  inline?: boolean;
  // Keep original URLs when no bundled-asset reader is available.
  builtinAssets?(fileurl: string): Uint8Array | null;
  strict?: boolean;
  // How blocks the normal syntax cannot reproduce are found and written in the general form.
  // 'predict' (default) decides from the blocks alone, without compiling; 'verify' compiles the result again
  // and corrects it until the code comes back exactly (what `check` relies on); false trusts the normal syntax.
  exact?: 'predict' | 'verify' | boolean;
  // Internal: state shared by the passes of the exact check.
  passState?: PassState;
  // Omit large row data from text and restore it with restoreTableRows.
  tableRows?: boolean;
}

export interface PassState {
  reader: ProjectReader;
  rawBlocks: Set<RawBlock>;
  rawThreads: Set<RawBlock[]>;
  threadPositions: Map<RawBlock[], { x: number; y: number }>;
  // Variables and lists declared only to stand in for deleted ones, and those no longer needed.
  synthetic: Map<string, string>;
  dropSynthetic: Set<string>;
  // Function entries whose own fields (type, local variables) must be written out.
  rawEntities: Set<RawEntity>;
  // The original project's canonical code, built once for all passes.
  original?: import('./exact.ts').ExactOwner[];
  // Owners (by label) that differed in the last pass; later passes compare only these. Undefined means all.
  dirty?: Set<string>;
  // Decide the general form by rules (see predict.ts) instead of by compiling.
  predict?: boolean;
  // Where each block sits, filled once for the rules that depend on the parent.
  parents?: WeakMap<object, BlockSlot>;
  // Parsed files of the check's compiles, reused for text that did not change.
  cache?: import('../../compiler/src/types.ts').CompileCache;
}

export interface BlockSlot {
  parent: RawBlock;
  // Index in the parent's params, or 100 + index in its backup params, or -1 in a statement list.
  slot: number;
}

export interface DecompileContext {
  // Set when the rules in predict.ts decide the general form.
  predict: boolean;
  // The block being written in the normal syntax, which the rules send to the general form when it reads a value
  // that is not a block (see `lossy` in expr.ts).
  guard: RawBlock | null;
  parents: WeakMap<object, BlockSlot> | null;
  reader: ProjectReader;
  // Blocks and threads written in the general form, found by checking the result.
  rawBlocks: Set<RawBlock>;
  rawThreads: Set<RawBlock[]>;
  // Workspace positions to keep, by thread.
  threadPositions: Map<RawBlock[], { x: number; y: number }>;
  synthetic: Map<string, string>;
  dropSynthetic: Set<string>;
  rawEntities: Set<RawEntity>;
  diagnostics: DecompileDiagnostic[];
  currentBlock: RawBlock | null;
  warn(message: string, details?: Partial<DecompileDiagnostic>): void;
  notice(message: string, details?: Partial<DecompileDiagnostic>): void;
  warnings: Set<string>;
  // Entry resolves these names at runtime without losing source code.
  notices: Set<string>;
  allSizes: boolean;
  positions: boolean;
  keepSvg: boolean;
  varsById: Map<string, VarInfo>;
  globalVars: VarInfo[];
  localVarsByObject: Map<string, VarInfo[]>;
  messagesById: Map<string, string>;
  tablesById: Map<string, TableInfo>;
  objectsById: Map<string, ObjectInfo>;
  scenesById: Map<string, SceneInfo>;
  functionsById: Map<string, FunctionInfo>;
  picturesById: Map<string, ResourceInfo>;
  soundsById: Map<string, ResourceInfo>;
  resourcesByObject: Map<string, { pictures: Map<string, ResourceInfo>; sounds: Map<string, ResourceInfo> }>;
  resourceOwnersById: Map<string, Set<string>>;
  objectId: string | null;
  collectedAssets: CollectedAsset[];
  sourceFiles: OutputFile[];
  assetDataByPath: Map<string, Uint8Array>;
  multiScene: boolean;
  forcedIds: Set<string>;
  functionOwnerById: Map<string, string>;
  functionsByOwner: Map<string, OwnedFunction[]>;
  inFunction: boolean;
  functionOwnerId: string | null;
  // Legacy size blocks need the object's saved scale, expressed as a percentage.
  objectScale: { x: number; y: number } | null;
  // A block that the compiler lists an expansion or AI module for was written in the normal syntax.
  usesModules: boolean;
  // Drop sprite text-box operations because Entry ignores them.
  spriteScripts: boolean;
  scaleById: Map<string, { x: number; y: number }>;
  loopDepth: number;
  inline: boolean;
  // Scope local IDs per function because merged projects can reuse them across functions.
  funcLocalsById: Map<string, Map<string, string>>;
  // Scope parameter block types per function for the same reason.
  funcParamsByBlockType: Map<string, Map<string, string>>;
  functionId: string | null;
  varName(id: string): string;
  funcLocalName(id: string): string | null;
  funcParamName(blockType: string): string | null;
  pictureName(id: string): string;
  soundName(id: string): string;
  messageName(id: string): string;
  tableName(id: string): string;
}

export interface DecompileResult {
  diagnostics: DecompileDiagnostic[];
  // The entry.etp entry point. Other .etp files are separate from media assets.
  source: string;
  files: OutputFile[];
  warnings: string[];
  // Strict mode merges these notices into warnings.
  notices: string[];
  assets: CollectedAsset[];
  name: string;
  // Omitted rows follow table order in the source.
  tableRows?: string[][][];
}

export interface DecompileDiagnostic {
  code: string;
  severity: 'warning' | 'notice';
  message: string;
  path?: string;
  blockId?: string;
  blockType?: string;
  help?: string;
}
