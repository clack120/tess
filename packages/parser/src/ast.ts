// Source spans exclude the end offset.
export interface Loc {
  start: number;
  end: number;
  // Included nodes retain their source file for diagnostics.
  file?: string;
}

interface Base {
  loc: Loc;
}

export interface StringNode extends Base {
  type: 'String';
  value: string;
}

export interface NumberNode extends Base {
  type: 'Number';
  value: number;
}

export interface BooleanNode extends Base {
  type: 'Boolean';
  value: boolean;
}

export interface ColorNode extends Base {
  type: 'Color';
  value: string;
}

export interface TransparentNode extends Base {
  type: 'Transparent';
}

export interface Identifier extends Base {
  type: 'Identifier';
  name: string;
}

// Option nodes may have no source span.
export interface KeywordNode {
  type: 'Keyword';
  name: string;
  loc?: Loc;
}

export interface BinaryNode extends Base {
  type: 'Binary';
  operator: string;
  left: Expr;
  right: Expr;
}

export interface UnaryNode extends Base {
  type: 'Unary';
  operator: 'not' | '-';
  argument: Expr;
}

export interface CallNode extends Base {
  type: 'Call';
  callee: string;
  arguments: Expr[];
}

export interface IndexNode extends Base {
  type: 'Index';
  target: Expr;
  index: Expr;
  column: Expr | null;
}

export interface ListLiteralNode extends Base {
  type: 'ListLiteral';
  elements: Expr[];
}

// General block form: any Entry block in any slot, kept verbatim.
export interface RawBlockNode extends Base {
  type: 'RawBlock';
  blockType: string;
  args: Expr[];
  // Entry's `_backupParams` (the arguments before the function's signature changed), or null.
  backup: Expr[] | null;
  // JSON text of the extra block fields (flags and unknown keys), or null.
  meta: string | null;
  // One entry per statement list; null is an Entry null list.
  lists: Array<Stmt[] | null>;
}

// A raw parameter that is not a block: a string, null, a number, a boolean or any JSON.
export type RawFieldNode = Base & (
  | { type: 'RawField'; kind: 'string'; value: string }
  | { type: 'RawField'; kind: 'null' }
  | { type: 'RawField'; kind: 'number' | 'boolean'; value: number | boolean }
  | { type: 'RawField'; kind: 'json'; value: string }
);

export interface RawThreadNode extends Base {
  type: 'RawThread';
  pos?: { x: number; y: number };
  body: Stmt[];
}

export interface ScriptPosNode extends Base {
  type: 'ScriptPos';
  x: number;
  y: number;
}

export type Expr =
  | RawBlockNode
  | RawFieldNode
  | StringNode
  | NumberNode
  | BooleanNode
  | ColorNode
  | TransparentNode
  | Identifier
  | KeywordNode
  | BinaryNode
  | UnaryNode
  | CallNode
  | IndexNode
  | ListLiteralNode;

export type LValue = Identifier | IndexNode;

export interface UseNode extends Base {
  type: 'Use';
  path: string;
}

export interface UseObjectNode extends Base {
  type: 'UseObject';
  kind: 'object' | 'text';
  path: string;
}

export interface ProjectFieldNode extends Base {
  type: 'ProjectField';
  field: string;
  value: StringNode | NumberNode | BooleanNode;
}

export interface ProjectNode extends Base {
  type: 'Project';
  fields: ProjectFieldNode[];
}

export interface SceneNode extends Base {
  type: 'Scene';
  name: string;
  body: SceneMember[];
}

export interface ObjectNode extends Base {
  type: 'Object';
  kind: string;
  name: string;
  body: ObjectMember[];
}

export interface PropertyNode extends Base {
  type: 'Property';
  name: string;
  value: Expr;
}

export interface BoxSizeNode extends Base {
  type: 'BoxSize';
  width: number;
  height: number;
}

export interface CenterNode extends Base {
  type: 'Center';
  x: number;
  y: number;
}

export interface CostumeNode extends Base {
  type: 'Costume';
  id: string;
  displayName: string | null;
  file: string;
  isDefault: boolean;
  width: number | null;
  height: number | null;
  // The picture type Entry saved when it differs from the file's, and other saved fields as JSON.
  imageType: string | null;
  meta: string | null;
  forceId: string | null;
}

export interface SoundNode extends Base {
  type: 'Sound';
  id: string;
  displayName: string | null;
  file: string;
  duration: number | null;
  forceId: string | null;
}

export interface FunctionDeclNode extends Base {
  type: 'FunctionDecl';
  // Workspace position set by a preceding @at, and extra @thread stacks of the definition.
  pos?: { x: number; y: number };
  rawThreads?: RawThreadNode[];
  name: string;
  displayName?: string;
  order?: number;
  // Verbatim label/parameter fields and extra fields of the definition block.
  header?: RawBlockNode;
  create?: string;
  entity?: string;
  params: string[];
  booleanParams: string[];
  body: Stmt[];
}

export interface SignalDeclNode extends Base {
  type: 'SignalDecl';
  name: string;
  displayName: string | null;
}

export interface TableDeclNode extends Base {
  type: 'TableDecl';
  name: string;
  displayName: string | null;
  columns: Expr[];
  rows: Expr[][];
  charts: TableChartNode[];
}

export type StorageScope = 'shared' | 'realtime' | 'store';

export interface TableChartNode {
  kind: string;
  title: string | null;
  x: Expr | null;
  y: Expr | null;
  series: Expr[];
  // JSON of chart settings the other options do not name.
  meta: string | null;
}

export interface VarDeclNode extends Base {
  type: 'VarDecl';
  name: string;
  displayName: string | null;
  savedObjectId?: string;
  scope: StorageScope | null;
  value: Expr;
  range: { min: Expr; max: Expr } | null;
  shown: boolean;
  // Null lets the runtime choose the monitor position.
  at: { x: Expr; y: Expr } | null;
  order?: number;
}

export interface ListDeclNode extends Base {
  type: 'ListDecl';
  name: string;
  displayName: string | null;
  savedObjectId?: string;
  scope: StorageScope | null;
  value: Expr;
  shown: boolean;
  // Null lets the runtime choose the monitor position.
  at: { x: Expr; y: Expr } | null;
  // Null uses Entry's default list size of 100 by 120.
  size: { width: Expr; height: Expr } | null;
  order?: number;
}

export type EventName =
  | 'start'
  | 'scene_start'
  | 'key'
  | 'key_up'
  | 'click'
  | 'click_up'
  | 'stage_click'
  | 'stage_click_up'
  | 'signal'
  | 'cloned';

export interface EventNode extends Base {
  type: 'Event';
  pos?: { x: number; y: number };
  event: EventName;
  key?: string;
  signal?: string;
  body: Stmt[];
}

export interface IfNode extends Base {
  type: 'If';
  test: Expr;
  consequent: Stmt[];
  alternate: Stmt[] | null;
}

export interface SwitchCase extends Base {
  values: Expr[];
  body: Stmt[];
}

export interface SwitchNode extends Base {
  type: 'Switch';
  value: Expr;
  cases: SwitchCase[];
  alternate: Stmt[] | null;
}

export interface RepeatNode extends Base {
  type: 'Repeat';
  count: Expr;
  body: Stmt[];
}

export interface ForNode extends Base {
  type: 'For';
  name: string;
  from: Expr;
  to: Expr;
  step: number;
  body: Stmt[];
}

export interface WhileNode extends Base {
  type: 'While';
  test: Expr;
  body: Stmt[];
}

export interface UntilNode extends Base {
  type: 'Until';
  test: Expr;
  body: Stmt[];
}

export interface ForeverNode extends Base {
  type: 'Forever';
  body: Stmt[];
}

export interface WaitNode extends Base {
  type: 'Wait';
  value: Expr;
  until?: boolean;
}

export interface ReturnNode extends Base {
  type: 'Return';
  value: Expr | null;
}

export type NullaryStatementType =
  | 'Break'
  | 'Continue'
  | 'Skip'
  | 'Restart'
  | 'StopDraw'
  | 'StopFill'
  | 'StopBgm'
  | 'StopTimer'
  | 'StopProject'
  | 'StartDraw'
  | 'StartFill'
  | 'StartTimer'
  | 'ResetSize'
  | 'ResetTimer'
  | 'DeleteClone'
  | 'DeleteClones'
  | 'Bounce'
  | 'Stamp';

export interface NullaryNode extends Base {
  type: NullaryStatementType;
}

export interface StopSoundNode extends Base {
  type: 'StopSound';
  target: string;
}

export interface StopNode extends Base {
  type: 'Stop';
  target: string;
}

export interface ClearNode extends Base {
  type: 'Clear';
  target: string;
}

export interface SendNode extends Base {
  type: 'Send';
  signal: Expr;
  wait: boolean;
  /** `send E now`: raised on the spot, without waiting. */
  now?: boolean;
}

export interface CloneNode extends Base {
  type: 'Clone';
  target: Expr | null;
}

export interface JumpNode extends Base {
  type: 'Jump';
  target: Expr | string;
}

export interface ForwardNode extends Base {
  type: 'Forward';
  distance: Expr;
  angle: Expr | null;
}

export interface MoveNode extends Base {
  type: 'Move';
  x: Expr;
  y: Expr;
  duration: Expr | null;
}

export interface GoNode extends Base {
  type: 'Go';
  x: Expr | null;
  y: Expr | null;
  target: Expr | null;
  duration: Expr | null;
}

export interface TurnNode extends Base {
  type: 'Turn' | 'Steer';
  angle: Expr;
  duration: Expr | null;
}

export interface LookNode extends Base {
  type: 'Look';
  target: Expr;
}

export interface ShowHideNode extends Base {
  type: 'Show' | 'Hide';
  target: Expr | null;
  seconds: Expr | null;
  chart: Expr | null;
}

export interface CostumeStepNode extends Base {
  type: 'CostumeStep';
  direction: string;
}

export interface SayNode extends Base {
  type: 'Say' | 'Think';
  message: Expr;
  duration: Expr | null;
}

export interface FlipNode extends Base {
  type: 'Flip';
  axis: string;
}

export interface OrderNode extends Base {
  type: 'Order';
  to: string;
}

export interface TextWriteNode extends Base {
  type: 'TextWrite';
  mode: string;
  value: Expr;
}

export interface PlayBgmNode extends Base {
  type: 'PlayBgm';
  name: Expr;
}

export interface PlaySoundNode extends Base {
  type: 'PlaySound';
  name: Expr;
  duration: Expr | null;
  from: Expr | null;
  to: Expr | null;
  wait: boolean;
}

export interface ReadNode extends Base {
  type: 'Read';
  value: Expr;
  wait: boolean;
}

export interface TtsSettingNode extends Base {
  type: 'TtsSetting';
  voice: StringNode;
  speed: StringNode;
  pitch: StringNode;
}

export interface ListAddNode extends Base {
  type: 'ListAdd';
  list: LValue;
  value: Expr;
}

export interface ListInsertNode extends Base {
  type: 'ListInsert';
  list: LValue;
  value: Expr;
  index: Expr;
}

export interface ListRemoveNode extends Base {
  type: 'ListRemove';
  list: LValue;
  index: Expr;
}

export type TableLine = 'row' | 'column';

export interface TableAddLineNode extends Base {
  type: 'TableAddLine' | 'TableInsertLine';
  table: LValue;
  line: TableLine;
  index: Expr | null;
}

export interface TableRemoveLineNode extends Base {
  type: 'TableRemoveLine';
  table: LValue;
  line: TableLine;
  index: Expr;
}

export interface TableSaveNode extends Base {
  type: 'TableSave';
  table: Expr;
}

export interface StoreSaveNode extends Base {
  type: 'StoreSave';
  // Continue without waiting for storage when asynchronous.
  async: boolean;
}

export interface AskNode extends Base {
  type: 'Ask';
  question: Expr;
}

export interface ExpressionStatementNode extends Base {
  type: 'ExpressionStatement';
  expression: CallNode;
}

export interface AssignNode extends Base {
  type: 'Assign';
  operator: string;
  target: LValue;
  value: Expr;
}

export type Stmt =
  | RawBlockNode
  | RawThreadNode
  | ScriptPosNode
  | SwitchNode
  | ForNode
  | IfNode
  | RepeatNode
  | WhileNode
  | UntilNode
  | ForeverNode
  | WaitNode
  | ReturnNode
  | NullaryNode
  | StopSoundNode
  | StopNode
  | ClearNode
  | SendNode
  | CloneNode
  | JumpNode
  | ForwardNode
  | MoveNode
  | GoNode
  | TurnNode
  | LookNode
  | ShowHideNode
  | CostumeStepNode
  | SayNode
  | FlipNode
  | OrderNode
  | TextWriteNode
  | PlayBgmNode
  | PlaySoundNode
  | ReadNode
  | TtsSettingNode
  | ListAddNode
  | ListInsertNode
  | ListRemoveNode
  | TableAddLineNode
  | TableRemoveLineNode
  | TableSaveNode
  | StoreSaveNode
  | AskNode
  | ExpressionStatementNode
  | AssignNode
  | VarDeclNode
  | ListDeclNode
  | FunctionDeclNode;

export type ObjectMember =
  | RawThreadNode
  | ScriptPosNode
  | VarDeclNode
  | ListDeclNode
  | FunctionDeclNode
  | EventNode
  | UseNode
  | PropertyNode
  | BoxSizeNode
  | CenterNode
  | CostumeNode
  | SoundNode;

export type SceneMember = ObjectNode | UseObjectNode | UseNode | PropertyNode;

export type TopLevelItem =
  | ScriptPosNode
  | ProjectNode
  | SignalDeclNode
  | SceneNode
  | ObjectNode
  | FunctionDeclNode
  | UseObjectNode
  | UseNode
  | VarDeclNode
  | ListDeclNode
  | TableDeclNode;

export interface ProgramNode extends Base {
  type: 'Program';
  body: TopLevelItem[];
}

export type Node =
  | ProgramNode
  | TopLevelItem
  | SceneMember
  | ObjectMember
  | Stmt
  | Expr
  | ProjectFieldNode
  | EventNode;

export type ParseRoot = ProgramNode | SceneMember[] | ObjectMember[] | Stmt | Expr;

export interface Diagnostic {
  line: number;
  column: number;
  offset: number;
  endOffset?: number;
  message: string;
  file?: string;
  detail?: string | null;
  code?: string;
  help?: string;
  related?: Diagnostic[];
}

export interface ValidationResult {
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

export interface ParseResult<T = ParseRoot> {
  ok: boolean;
  ast: T | null;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}
