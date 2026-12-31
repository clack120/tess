import {
  ambiguousLocalError,
  checkFunctionArity,
  compileAnyValue,
  compileBoolean,
  compileCallArguments,
  compileValue,
  isBooleanBlock,
  resolveList,
  resolveTarget,
  unknownFunctionError,
} from "./expression.ts";
import { requireSaveFunction, requireScaleSetter } from "./runtime.ts";
import { compileRawBlock } from "./raw.ts";
import { BUILTIN_FUNCTIONS, didYouMean, orHint } from '@entropy/core';
import { caseValue } from '@entropy/parser';
import type {
  AssignNode, Expr, ExpressionStatementNode, ForNode, Identifier, IndexNode, PlaySoundNode,
  ListDeclNode, Node, ShowHideNode, Stmt, TableAddLineNode, TableRemoveLineNode,
  SwitchNode, VarDeclNode,
} from '@entropy/parser';
import type { Context } from './context.ts';
import type {
  EntryBlock, EntryParam, EntryTable, EntryVariable, ResourceRef, VariableRef,
} from './types.ts';

const STOP_TARGETS: Record<string, string> = {
  this: "thisThread", // Current thread.
  other: "otherThread", // Other threads on this entity.
  me: "thisOnly", // All threads on this entity.
  object: "thisObject", // All threads on the object, including clones.
  them: "other_objects", // All other objects.
  all: "all", // Entire project.
};

const EFFECTS: Record<string, string> = {
  effect_color: "color",
  effect_brightness: "brightness",
  effect_alpha: "transparency",
};

const TEXT_EFFECTS: Record<string, string> = {
  text_bold: "fontBold",
  text_italic: "fontItalic",
  text_underline: "underLine",
  text_strikethrough: "strike",
};

// Keep Entry's TTS codes while accepting readable aliases.
const TTS_SPEAKERS: Record<string, string> = {
  kyuri: "kyuri",
  female: "kyuri",
  jinho: "jinho",
  male: "jinho",
  hana: "hana",
  kind: "hana",
  dinna: "dinna",
  sweet: "dinna",
  brown: "brown",
  echo: "brown",
  minions: "minions",
  mischievous: "minions",
  sally: "sally",
  dainty: "sally",
  nsabina: "nsabina",
  nmammon: "nmammon",
  nmeow: "nmeow",
  kitty: "nmeow",
  nwoof: "nwoof",
  doggy: "nwoof",
};
// Entry uses positive codes for slower speech and lower pitch.
const TTS_LEVELS: Record<string, string> = {
  veryslow: "5",
  verylow: "5",
  slow: "3",
  low: "3",
  normal: "0",
  fast: "-3",
  high: "-3",
  veryfast: "-5",
  veryhigh: "-5",
  5: "5",
  3: "3",
  0: "0",
  "-3": "-3",
  "-5": "-5",
};

const READABLE_PROPERTIES: Record<string, string> = {
  x: "x",
  y: "y",
  angle: "rotation",
  way: "direction",
  size: "size",
};

const blocksOf = (items: Array<EntryBlock | null>): EntryBlock[] => (
  items.filter((item): item is EntryBlock => item !== null)
);

export function compileStatements(statements: Stmt[], ctx: Context, scoped = true): EntryBlock[] {
  const bindings = ctx.funcScope?.bindings;
  if (bindings && scoped) ctx.funcScope!.bindings = new Map(bindings);
  const locals = ctx.locals;
  const scopedLocals = !ctx.funcScope && ctx.object && locals !== ctx.object.locals;
  if (scopedLocals && scoped) ctx.locals = new Map(locals);
  const blocks: EntryBlock[] = [];
  try {
    for (const statement of statements)
      for (const block of compileStatement(statement, ctx)) blocks.push(block);
  } finally {
    if (bindings && scoped) ctx.funcScope!.bindings = bindings;
    if (scopedLocals && scoped) ctx.locals = locals;
  }
  return blocks;
}

function compileLoopBody(statements: Stmt[], ctx: Context, update: (() => EntryBlock) | null = null): EntryBlock[] {
  const previous = ctx.loopUpdate;
  ctx.loopUpdate = update;
  try { return compileStatements(statements, ctx); }
  finally { ctx.loopUpdate = previous; }
}

export function compileStatement(node: Stmt, ctx: Context): EntryBlock[] {
  // Tag nested value and condition blocks too, so runtime errors retain their source position.
  const previousNode = ctx.currentNode;
  ctx.currentNode = node;
  const blocks = compile(node, ctx) ?? [];
  ctx.currentNode = previousNode;
  ctx.applyComment(node, blocks[0] ?? null);
  return blocks;
}

function compile(node: Stmt, ctx: Context): EntryBlock[] | null {
  const one = (block: EntryBlock | null) => (block ? [block] : []);

  switch (node.type) {
    case 'RawBlock': return one(compileRawBlock(node, ctx));
    case 'RawThread':
      return ctx.error(node, '@thread 는 오브젝트나 함수 본문의 맨 바깥에서만 쓸 수 있습니다.') && [];
    case 'ScriptPos':
      return ctx.error(node, '@at 은 이벤트, 함수, @thread 바로 앞에서만 쓸 수 있습니다.') && [];
    case 'Switch':
      return compileSwitch(node, ctx);
    case "If": {
      const test = compileBoolean(node.test, ctx);
      if (!test) return [];
      if (!node.alternate) {
        return one(
          ctx.block(
            "_if",
            [test, null],
            [compileStatements(node.consequent, ctx)],
          ),
        );
      }
      return one(
        ctx.block(
          "if_else",
          [test, null, null],
          [
            compileStatements(node.consequent, ctx),
            compileStatements(node.alternate, ctx),
          ],
        ),
      );
    }

    case "Repeat": {
      const count = compileValue(node.count, ctx);
      return (
        count &&
        one(
          ctx.block(
            "repeat_basic",
            [count, null],
            [compileLoopBody(node.body, ctx)],
          ),
        )
      );
    }

    case "Forever":
      return one(
        ctx.block(
          "repeat_inf",
          [null, null],
          [compileLoopBody(node.body, ctx)],
        ),
      );

    case "While":
    case "Until": {
      if (
        node.type === "While" &&
        node.test.type === "Boolean" &&
        node.test.value === true
      ) {
        return one(
          ctx.block(
            "repeat_inf",
            [null, null],
            [compileLoopBody(node.body, ctx)],
          ),
        );
      }
      const test = compileBoolean(node.test, ctx);
      const mode = node.type === "While" ? "while" : "until";
      return (
        test &&
        one(
          ctx.block(
            "repeat_while_true",
            [test, mode, null],
            [compileLoopBody(node.body, ctx)],
          ),
        )
      );
    }

    case "Wait": {
      // Inspect the unwrapped expression because wait selects time or condition by block type.
      const value = compileAnyValue(node.value, ctx);
      if (!value) return [];
      return one(
        node.until || isBooleanBlock(value)
          ? ctx.block("wait_until_true", [value, null])
          : ctx.block("wait_second", [value, null]),
      );
    }

    case "Break":
      return one(ctx.block("stop_repeat", [null]));
    case "Continue":
      return [...(ctx.loopUpdate ? [ctx.loopUpdate()] : []), ctx.block("continue_repeat", [null])];
    // A boolean slot lets skip restart the loop without spending a frame.
    case "Skip":
      return [...(ctx.loopUpdate ? [ctx.loopUpdate()] : []), ...one(
        ctx.block("wait_until_true", [
          ctx.block("boolean_not", [null, ctx.block("continue_repeat", [null]), null]),
          null,
        ]),
      )];
    case "For":
      return compileFor(node, ctx);
    case "Restart":
      return one(ctx.block("restart_project", [null]));
    case "Stop":
      return one(ctx.block("stop_object", [STOP_TARGETS[node.target], null]));

    // Unlike stop all, this stops the player as well as its scripts.
    case "StopProject":
      return one(ctx.block("stop_run", [null]));

    case "Return": {
      if (!ctx.funcScope) return [];
      const id = ctx.funcScope?.returnId;
      if (!id) return [ctx.block('stop_object', ['thisThread', null])];
      const value = node.value ? compileValue(node.value, ctx) : ctx.number(0);
      return value ? [ctx.block('set_variable', [id, value, null]), ctx.block('stop_object', ['thisThread', null])] : [];
    }

    case "Send": {
      if (node.signal.type !== "String") {
        return blocksOf([
          ctx.error(
            node,
            '신호 이름은 "게임 시작" 처럼 문자열로 직접 적어야 합니다.',
          ),
        ]);
      }
      const id = ctx.messageId(node.signal.value);
      if (node.now) {
        if (node.wait) {
          return blocksOf([
            ctx.error(node, "now 는 send 에만 붙일 수 있습니다 (call 은 이미 그 자리에서 보냅니다)."),
          ]);
        }
        // Entry reads a value slot through a fresh scope: the message is raised
        // on the spot and the returned scope reads as true, so nothing waits.
        return one(
          ctx.block("wait_until_true", [
            ctx.block("message_cast_wait", [id, null]),
            null,
          ]),
        );
      }
      return one(
        ctx.block(node.wait ? "message_cast_wait" : "message_cast", [id, null]),
      );
    }

    case "Clone": {
      const target =
        node.target === null
          ? "self"
          : resolveTarget(node.target, ctx, { self: true });
      return target === null ? [] : one(ctx.block("create_clone", [target, null]));
    }

    case "DeleteClone":
      return one(ctx.block("delete_clone", [null]));
    case "DeleteClones":
      return one(ctx.block("remove_all_clones", [null]));

    case "Jump": {
      if (node.target === "next")
        return one(ctx.block("start_neighbor_scene", ["next", null]));
      if (node.target === "back")
        return one(ctx.block("start_neighbor_scene", ["prev", null]));
      if (typeof node.target === "string" || node.target.type !== "String") {
        return blocksOf([
          ctx.error(node, "장면 이름은 문자열로 직접 적어야 합니다."),
        ]);
      }
      const scene = ctx.sceneByName.get(node.target.value);
      if (!scene)
        return blocksOf([
          ctx.error(node, `'${node.target.value}' 이라는 장면이 없습니다.${didYouMean(node.target.value, ctx.sceneByName.keys())}`),
        ]);
      return one(ctx.block("start_scene", [scene.id, null]));
    }

    case "Forward": {
      const distance = compileValue(node.distance, ctx);
      if (!distance) return [];
      if (!node.angle)
        return one(ctx.block("move_direction", [distance, null]));
      const angle = compileAngle(node.angle, ctx);
      return angle && one(ctx.block("move_to_angle", [angle, distance, null]));
    }

    case "Bounce":
      return one(ctx.block("bounce_wall", [null]));

    case "Move": {
      const x = compileValue(node.x, ctx);
      const y = compileValue(node.y, ctx);
      if (!x || !y) return [];
      if (node.duration) {
        const duration = compileValue(node.duration, ctx);
        return (
          duration && one(ctx.block("move_xy_time", [duration, x, y, null]))
        );
      }
      // Entry needs separate blocks for relative movement on both axes.
      return [ctx.block("move_x", [x, null]), ctx.block("move_y", [y, null])];
    }

    case "Go": {
      if (node.target) {
        const target = resolveTarget(node.target, ctx, { self: true });
        if (!target) return [];
        if (!node.duration) return one(ctx.block("locate", [target, null]));
        const duration = compileValue(node.duration, ctx);
        return (
          duration &&
          one(ctx.block("locate_object_time", [duration, target, null]))
        );
      }
      const x = compileValue(node.x, ctx);
      const y = compileValue(node.y, ctx);
      if (!x || !y) return [];
      if (!node.duration) return one(ctx.block("locate_xy", [x, y, null]));
      const duration = compileValue(node.duration, ctx);
      return (
        duration && one(ctx.block("locate_xy_time", [duration, x, y, null]))
      );
    }

    case "Turn":
    case "Steer": {
      const angle = compileAngle(node.angle, ctx);
      if (!angle) return [];
      const isShape = node.type === "Turn";
      if (!node.duration) {
        return one(
          ctx.block(isShape ? "rotate_relative" : "direction_relative", [
            angle,
            null,
          ]),
        );
      }
      const duration = compileValue(node.duration, ctx);
      if (!duration) return [];
      return one(
        isShape
          ? ctx.block("rotate_by_time", [duration, angle, null])
          : ctx.block("direction_relative_duration", [duration, angle, null]),
      );
    }

    case "Look": {
      const target = resolveTarget(node.target, ctx, {});
      return target === null ? [] : one(ctx.block("see_angle_object", [target, null]));
    }

    case "Show":
    case "Hide":
      return compileVisibility(node, ctx);

    case "CostumeStep":
      return one(ctx.block("change_to_next_shape", [node.direction, null]));

    case "Say":
    case "Think": {
      const message = compileValue(node.message, ctx);
      if (!message) return [];
      const mode = node.type === "Say" ? "speak" : "think";
      if (!node.duration)
        return one(ctx.block("dialog", [message, mode, null]));
      const duration = compileValue(node.duration, ctx);
      return (
        duration &&
        one(ctx.block("dialog_time", [message, duration, mode, null]))
      );
    }

    // Entry's flip_x flips vertically and flip_y horizontally.
    case "Flip":
      return one(ctx.block(node.axis === "x" ? "flip_y" : "flip_x", [null]));

    case "Order":
      return one(
        ctx.block("change_object_index", [
          ({ first: "FRONT", front: "FORWARD", back: "BACKWARD", last: "BACK" } as Record<string, string>)[
            node.to
          ]!,
          null,
        ]),
      );
    case "ResetSize":
      return one(ctx.block("reset_scale_size", [null]));
    case "Clear":
      return compileClear(node, ctx);

    case "TextWrite": {
      const value = compileValue(node.value, ctx);
      const types: Record<string, string> = {
        write: "text_write",
        append: "text_append",
        prepend: "text_prepend",
      };
      return value && one(ctx.block(types[node.mode]!, [value, null]));
    }

    case "StartDraw":
      return one(ctx.block("start_drawing", [null]));
    case "StopDraw":
      return one(ctx.block("stop_drawing", [null]));
    case "StartFill":
      return one(ctx.block("start_fill", [null]));
    case "StopFill":
      return one(ctx.block("stop_fill", [null]));
    case "Stamp":
      return one(ctx.block("brush_stamp", [null]));

    case "StartTimer":
      return one(timerAction("START", ctx));
    case "StopTimer":
      return one(timerAction("STOP", ctx));
    case "ResetTimer":
      return one(timerAction("RESET", ctx));

    case "PlaySound":
      return compilePlaySound(node, ctx);
    case "PlayBgm": {
      const sound = resolveSound(node.name, ctx);
      return sound === null ? [] : one(ctx.block("play_bgm", [sound, null]));
    }
    case "StopBgm":
      return one(ctx.block("stop_bgm", [null]));
    case "StopSound":
      return one(
        ctx.block("sound_silent_all", [
          node.target === "this" ? "thisOnly" : "all",
          null,
        ]),
      );

    case "Read": {
      const message = compileValue(node.value, ctx);
      if (!message) return [];
      ctx.aiUtilizeBlocks.add('tts');
      return one(
        ctx.block(node.wait ? "read_text_wait_with_block" : "read_text", [
          message,
          null,
        ]),
      );
    }

    case "TtsSetting": {
      const speaker = ttsOption(TTS_SPEAKERS, node.voice, "목소리", ctx);
      const speed = ttsOption(TTS_LEVELS, node.speed, "속도", ctx);
      const pitch = ttsOption(TTS_LEVELS, node.pitch, "음높이", ctx);
      if (speaker === null || speed === null || pitch === null) return [];
      ctx.aiUtilizeBlocks.add('tts');
      return one(ctx.block("set_tts_property", [speaker, speed, pitch, null]));
    }

    case "Ask": {
      const question = compileValue(node.question, ctx);
      return question && one(ctx.block("ask_and_wait", [question, null]));
    }

    case "ListAdd": {
      const list = requireList(node.list, ctx);
      const value = compileValue(node.value, ctx);
      return (
        list &&
        value &&
        one(ctx.block("add_value_to_list", [value, list.id, null]))
      );
    }

    case "ListInsert": {
      const list = requireList(node.list, ctx);
      const value = compileValue(node.value, ctx);
      const index = compileValue(node.index, ctx);
      return (
        list &&
        value &&
        index &&
        one(ctx.block("insert_value_to_list", [value, list.id, index, null]))
      );
    }

    case "ListRemove": {
      const list = requireList(node.list, ctx);
      const index = compileValue(node.index, ctx);
      return (
        list &&
        index &&
        one(ctx.block("remove_value_from_list", [index, list.id, null]))
      );
    }

    case "TableAddLine":
    case "TableInsertLine":
    case "TableRemoveLine":
      return compileTableLine(node, ctx);

    case "TableSave": {
      const table = requireTable(node.table as Identifier, ctx);
      return table ? one(ctx.block("save_current_table", [table.id, null])) : [];
    }

    // The save manager intercepts a call to an empty function.
    case "StoreSave": {
      const fn = requireSaveFunction(node.async, ctx);
      return one(ctx.block(`func_${fn.id}`, [null]));
    }

    case "VarDecl":
    case "ListDecl":
      return compileDeclaration(node, ctx);

    case "Assign":
      return compileAssign(node, ctx);
    case "ExpressionStatement":
      return compileCallStatement(node, ctx);

    default:
      return blocksOf([
        ctx.error(
          node,
          `'${node.type}' 문장은 아직 엔트리 블록으로 바꿀 수 없습니다.`,
        ),
      ]);
  }
}

function compileSwitch(node: SwitchNode, ctx: Context): EntryBlock[] {
  const value = compileValue(node.value, ctx);
  if (!value) return [];
  const id = ctx.newId();
  // Branch labels are literals, so selection finishes before a body can yield or recurse.
  ctx.variables.push({ id, name: '[Entropy] switch', value: 0, visible: false,
    variableType: 'variable', isCloud: false, isRealTime: false, cloudDate: false,
    object: ctx.object?.id ?? null, x: 0, y: 0 });
  let alternate = node.alternate ? compileStatements(node.alternate, ctx) : [];
  for (let i = node.cases.length - 1; i >= 0; i--) {
    const clause = node.cases[i]!;
    const body = compileStatements(clause.body, ctx);
    let test: EntryBlock | null = null;
    for (const expression of clause.values) {
      if (caseValue(expression) === null) continue;
      const label = compileValue(expression, ctx);
      if (!label) continue;
      const equals = ctx.block('boolean_basic_operator', [ctx.block('get_variable', [id, null]), 'EQUAL', label]);
      test = test ? ctx.block('boolean_and_or', [test, 'OR', equals]) : equals;
    }
    if (test) alternate = [ctx.block('if_else', [test, null, null], [body, alternate])];
  }
  return [ctx.block('set_variable', [id, value, null]), ...alternate];
}

function compileFor(node: ForNode, ctx: Context): EntryBlock[] {
  if (!Number.isFinite(node.step) || node.step === 0) {
    return blocksOf([ctx.error(node, 'for 의 step 은 0이 아닌 유한한 숫자여야 합니다. 거꾸로 세려면 step -1 을 쓰세요.')]);
  }
  const from = compileValue(node.from, ctx);
  const to = compileValue(node.to, ctx);
  if (!from || !to) return [];
  const bindings = ctx.funcScope?.bindings;
  const locals = ctx.locals;
  if (bindings) ctx.funcScope!.bindings = new Map(bindings);
  else ctx.locals = new Map(locals);
  try {
    const allocate = (name: string, visibleName: boolean) => {
      const local = ctx.funcScope;
      const id = local ? `${local.id}_${ctx.newId()}` : ctx.newId();
      if (local) {
        const binding = { id, displayName: name };
        local.localVars.set(id, binding);
        if (visibleName) local.bindings.set(name, binding);
      } else {
        const entry: EntryVariable = { id, name, value: 0, visible: false,
          variableType: 'variable', isCloud: false, isRealTime: false, cloudDate: false,
          object: ctx.object?.id ?? null, x: 0, y: 0 };
        ctx.variables.push(entry);
        if (visibleName) ctx.locals.set(name, entry);
      }
      return {
        read: () => ctx.block(local ? 'get_func_variable' : 'get_variable', [id, null]),
        write: (value: EntryParam) => ctx.block(local ? 'set_func_variable' : 'set_variable', [id, value, null]),
      };
    };
    const counter = allocate(node.name, true);
    const bound = allocate('[Entropy] for end', false);
    const number = (value: EntryBlock) => ctx.block('calc_basic', [value, 'MULTI', ctx.number(1)]);
    const update = () => counter.write(ctx.block('calc_basic', [counter.read(), 'PLUS', ctx.number(node.step)]));
    const body = compileLoopBody(node.body, ctx, update);
    body.push(update());
    const test = ctx.block('boolean_basic_operator', [counter.read(), node.step > 0 ? 'LESS_OR_EQUAL' : 'GREATER_OR_EQUAL', bound.read()]);
    return [counter.write(number(from)), bound.write(number(to)), ctx.block('repeat_while_true', [test, 'while', null], [body])];
  } finally {
    if (bindings) ctx.funcScope!.bindings = bindings;
    ctx.locals = locals;
  }
}

function timerAction(action: string, ctx: Context): EntryBlock {
  return ctx.block("choose_project_timer_action", [null, action, null, null]);
}

// Entry rotation slots use angle blocks for numeric literals.
function compileAngle(node: Expr, ctx: Context): EntryBlock | null {
  if (node.type === "Number") return ctx.angle(node.value);
  if (
    node.type === "Unary" &&
    node.operator === "-" &&
    node.argument.type === "Number"
  ) {
    return ctx.angle(-node.argument.value);
  }
  return compileValue(node, ctx);
}

function compileClear(node: Stmt & { target: string }, ctx: Context): EntryBlock[] {
  const types: Record<string, string> = {
    effects: "erase_all_effects",
    bubble: "remove_dialog",
    draw: "brush_erase_all",
    text: "text_flush",
  };
  return [ctx.block(types[node.target]!, [null])];
}

function compileVisibility(node: ShowHideNode, ctx: Context): EntryBlock[] {
  const showing = node.type === "Show";
  // Hide chart closes whichever table or chart window is open.
  if ((node.target as Identifier | null)?.name === "chart" && !ctx.lookupVariable("chart")) {
    if (showing) {
      return blocksOf([ctx.error(node, "show chart 는 없습니다. 'show 테이블 chart 1' 처럼 어떤 테이블의 차트인지 적으세요.")]);
    }
    return [ctx.block("close_table_chart", [null])];
  }

  const target = node.target as Identifier | null;
  const table = target && ctx.tableByName.get(target.name);
  if (table) return compileTableWindow(node, table, showing, ctx);

  if (!target) return [ctx.block(showing ? "show" : "hide", [null])];

  const { name } = target;
  if (name === "timer") {
    return [
      ctx.block("set_visible_project_timer", [
        null,
        showing ? "SHOW" : "HIDE",
        null,
        null,
      ]),
    ];
  }
  if (name === "answer") {
    return [ctx.block("set_visible_answer", [showing ? "SHOW" : "HIDE", null])];
  }
  if (name === "voice_text" && !ctx.lookupVariable("voice_text")) {
    ctx.aiUtilizeBlocks.add("audio");
    return [ctx.block("set_visible_speech_to_text", [showing ? "SHOW" : "HIDE", null])];
  }

  const found = ctx.lookupVariable(name);
  if (found?.kind === "ambiguousLocal") {
    return blocksOf([ambiguousLocalError(node, found, ctx)]);
  }
  if (found?.kind !== "variable") {
    if (!found && ctx.reportOtherLocal(node, name)) return [];
    return blocksOf([
      ctx.error(
        node,
        `'${name}' 은(는) 무대에 표시할 수 있는 변수나 리스트가 아닙니다.`,
      ),
    ]);
  }
  const isList = found.entry.variableType === "list";
  const type = isList
    ? showing
      ? "show_list"
      : "hide_list"
    : showing
      ? "show_variable"
      : "hide_variable";
  return [ctx.block(type, [found.entry.id, null])];
}

function compileTableWindow(
  node: ShowHideNode,
  table: EntryTable,
  showing: boolean,
  ctx: Context,
): EntryBlock[] {
  if (!showing) return [ctx.block("close_table_chart", [null])];
  if (node.seconds) {
    const seconds = compileValue(node.seconds, ctx);
    return seconds ? [ctx.block("open_table_wait", [table.id, seconds, null])] : [];
  }
  if (node.chart) {
    const chart = literalIndex(node.chart, ctx);
    return chart === null ? [] : [ctx.block("open_table_chart", [table.id, chart, null])];
  }
  return [ctx.block("open_table", [table.id, "0", null])];
}

// Chart numbers are dropdown fields, so they must be compile-time constants.
function literalIndex(node: Expr, ctx: Context): string | null {
  if (node.type === "Number") return String(node.value - 1);
  if (node.type === "String") return node.value;
  return ctx.error(node, "차트 번호는 숫자로 직접 적어야 합니다.");
}

function requireTable(node: Identifier, ctx: Context): EntryTable | null {
  const table = ctx.tableByName.get(node.name);
  if (table) return table;
  return ctx.error(
    node,
    `'${node.name}' 은(는) 테이블이 아닙니다.${didYouMean(node.name, ctx.tableByName.keys())}`,
  );
}

function compileTableLine(node: TableAddLineNode | TableRemoveLineNode, ctx: Context): EntryBlock[] {
  const table = requireTable(node.table as Identifier, ctx);
  if (!table) return [];
  const property = node.line === "row" ? "ROW" : "COL";

  if (node.type === "TableAddLine") {
    return [ctx.block("append_row_to_table", [table.id, property, null])];
  }
  const index = compileValue(node.index, ctx);
  if (!index) return [];
  const type = node.type === "TableInsertLine" ? "insert_row_to_table" : "delete_row_from_table";
  return [ctx.block(type, [table.id, index, property, null])];
}

function compileTableAssign(node: AssignNode, table: EntryTable, ctx: Context): EntryBlock[] {
  const target = node.target as IndexNode;
  const value = compileValue(node.value, ctx);
  if (!value) return [];
  if (!target.column) {
    const cell = compileValue(target.index, ctx);
    return cell ? [ctx.block("set_value_from_cell", [table.id, cell, value, null])] : [];
  }
  const row = compileValue(target.index, ctx);
  const column = compileValue(target.column, ctx);
  if (!row || !column) return [];
  return [ctx.block("set_value_from_table", [table.id, row, column, value, null])];
}

function compilePlaySound(node: PlaySoundNode, ctx: Context): EntryBlock[] {
  const sound = resolveSound(node.name, ctx);
  if (!sound) return [];
  const { wait } = node;

  if (node.from) {
    const from = compileValue(node.from, ctx);
    const to = compileValue(node.to, ctx);
    if (!from || !to) return [];
    return [
      ctx.block(wait ? "sound_from_to_and_wait" : "sound_from_to", [
        sound,
        from,
        to,
        null,
      ]),
    ];
  }
  if (node.duration) {
    const duration = compileValue(node.duration, ctx);
    if (!duration) return [];
    const type = wait
      ? "sound_something_second_wait_with_block"
      : "sound_something_second_with_block";
    return [ctx.block(type, [sound, duration, null])];
  }
  const type = wait
    ? "sound_something_wait_with_block"
    : "sound_something_with_block";
  return [ctx.block(type, [sound, null])];
}

// Resolve sound literals early; computed names are matched by ID, name, then index at runtime.
// Keep ambiguous or missing resource names for Entry to resolve on the calling object.
function byNameAtRuntime(
  node: Expr & { value: string },
  ctx: Context,
  found: ResourceRef | null,
  kind: 'pictures' | 'sounds',
): EntryBlock | null {
  if (found) return compileValue(node, ctx);
  const isPicture = kind === 'pictures';
  const shelf = isPicture ? ctx.object?.pictures : ctx.object?.sounds;
  const label = isPicture ? '모양을' : '소리를';
  const declare = isPicture ? 'costume' : 'sound';
  ctx.notice(
    node,
    `'${node.value}' ${label} ${ctx.object ? '이 오브젝트에서' : '어느 오브젝트에서도'} 찾지 못했습니다. `
    + `실행할 때 이름으로 찾습니다.${orHint(node.value, shelf?.keys() ?? [], `${declare} ${node.value} "파일명" 으로 먼저 등록하세요.`)}`,
  );
  return compileValue(node, ctx);
}

function resolveSound(node: Expr, ctx: Context): EntryParam {
  if (node.type === "String") {
    const sound = ctx.object?.sounds.get(node.value);
    if (sound) return ctx.block("get_sounds", [sound.id]);
    // Forced resource IDs remain valid even when the current object does not own them.
    if (ctx.forcedResourceIds.has(node.value)) return node.value;
    // A global function can name a sound directly when exactly one object owns it.
    const found = ctx.object ? null : ctx.lookupObjectResource('sounds', node.value);
    if (found?.kind === 'found') return ctx.block("get_sounds", [found.asset.id]);
    return byNameAtRuntime(node, ctx, found, 'sounds');
  }
  return compileValue(node, ctx);
}

function resolvePicture(node: Expr, ctx: Context): EntryParam {
  if (node.type === "String") {
    const picture = ctx.object?.pictures.get(node.value);
    if (picture) return ctx.block("get_pictures", [picture.id]);
    if (ctx.forcedResourceIds.has(node.value)) return node.value;
    const found = ctx.object ? null : ctx.lookupObjectResource('pictures', node.value);
    if (found?.kind === 'found') return ctx.block("get_pictures", [found.asset.id]);
    return byNameAtRuntime(node, ctx, found, 'pictures');
  }
  return compileValue(node, ctx);
}

function requireList(node: Expr, ctx: Context): EntryVariable | null {
  const list = resolveList(node, ctx);
  if (!list && node.type === 'Identifier' && ctx.reportOtherLocal(node, node.name)) return null;
  const label = node.type === 'Identifier' ? node.name : '';
  return list ?? ctx.error(node, `'${label}' 은(는) 리스트가 아닙니다.`);
}

function compileDeclaration(node: VarDeclNode | ListDeclNode, ctx: Context): EntryBlock[] {
  if (ctx.funcScope) {
    if (node.type === 'ListDecl') {
      return blocksOf([ctx.error(node, '함수 안에서는 리스트를 선언할 수 없습니다. 전역 리스트를 쓰세요.')]);
    }
    const declared = ctx.funcScope.declarations.get(node);
    // Resolve non-literal initializers before this declaration shadows an outer binding.
    const value = declared ? null : compileValue(node.value, ctx);
    const local = declared ?? {
      id: `${ctx.funcScope.id}_${ctx.newId()}`,
      displayName: node.displayName ?? node.name,
    };
    ctx.funcScope.localVars.set(local.id, local);
    ctx.funcScope.bindings.set(node.name, local);
    if (declared) return [];
    return value ? [ctx.block('set_func_variable', [local.id, value, null])] : [];
  }
  // Event declarations still belong to the object when a loop counter shadows their name.
  if (ctx.object && ctx.locals !== ctx.object.locals) {
    const entry = ctx.object.locals.get(node.name) ?? ctx.globals.get(node.name);
    const value = node.type === 'VarDecl' ? compileValue(node.value, ctx) : null;
    if (entry) ctx.locals.set(node.name, entry);
    return entry && value ? [ctx.block('set_variable', [entry.id, value, null])] : [];
  }
  // Declarations were collected earlier; emit only their initial assignments here.
  if (node.type === "ListDecl") {
    const found = ctx.lookupVariable(node.name);
    if (found?.kind !== "variable") return [];
    return [];
  }
  return compileAssign(
    {
      type: "Assign",
      operator: "=",
      target: { type: "Identifier", name: node.name, loc: node.loc },
      value: node.value,
      loc: node.loc,
    },
    ctx,
  );
}

function compileAssign(node: AssignNode, ctx: Context): EntryBlock[] {
  if (node.target.type === "Index") return compileListElementAssign(node, ctx);

  const name = node.target.name;
  const found = ctx.lookupVariable(name);
  if (found) return compileVariableAssign(node, found, ctx);
  return compilePropertyAssign(node, name, ctx);
}

function compileVariableAssign(node: AssignNode, found: VariableRef, ctx: Context): EntryBlock[] {
  const { operator } = node;

  if (found.kind === "ambiguousLocal") {
    return blocksOf([ambiguousLocalError(node, found, ctx)]);
  }

  if (found.kind === "param") {
    return blocksOf([
      ctx.error(
        node,
        `함수 매개변수 '${found.name}' 에는 값을 대입할 수 없습니다.`,
      ),
    ]);
  }

  const read = () =>
    found.kind === "funcLocal"
      ? ctx.block("get_func_variable", [found.id, null])
      : ctx.block("get_variable", [found.entry.id, null]);
  const write = (value: EntryParam) =>
    found.kind === "funcLocal"
      ? ctx.block("set_func_variable", [found.id, value, null])
      : ctx.block("set_variable", [found.entry.id, value, null]);

  if (operator === "=") {
    const value = compileValue(node.value, ctx);
    return value ? [write(value)] : [];
  }

  if (operator === "+=" && found.kind === "variable") {
    const value = compileValue(node.value, ctx);
    return value
      ? [ctx.block("change_variable", [found.entry.id, value, null])]
      : [];
  }

  const combined = combine(read(), operator, node.value, ctx);
  return combined ? [write(combined)] : [];
}

function compileListElementAssign(node: AssignNode, ctx: Context): EntryBlock[] {
  const target = node.target as IndexNode;
  const table = target.target.type === "Identifier"
    && ctx.tableByName.get(target.target.name);
  if (table) {
    if (node.operator !== "=") {
      return blocksOf([ctx.error(node, `테이블 칸에는 '=' 로만 값을 넣을 수 있습니다.`)]);
    }
    return compileTableAssign(node, table, ctx);
  }
  if (target.column) {
    const label = target.target.type === "Identifier" ? target.target.name : "";
    return blocksOf([ctx.error(node, `'${label}' 은(는) 테이블이 아니라서 [행, 열] 로 쓸 수 없습니다.`)]);
  }
  const list = requireList(target.target, ctx);
  const index = compileValue(target.index, ctx);
  if (!list || !index) return [];

  if (node.operator === "=") {
    const value = compileValue(node.value, ctx);
    return value
      ? [ctx.block("change_value_list_index", [list.id, index, value, null])]
      : [];
  }

  if (target.index.type === 'String' && !Number.isFinite(Number(target.index.value))) {
    return blocksOf([ctx.error(target.index, '리스트 복합 대입에는 숫자 위치를 쓰세요.', {
      code: 'E0010', help: 'FIRST는 1, LAST는 length(리스트), RANDOM은 random(1, length(리스트))으로 위치를 한 번 정하세요.',
    })]);
  }
  // Freeze the position before reading the old value or evaluating the right side.
  const literal = target.index.type === 'Number' || target.index.type === 'String';
  const local = ctx.funcScope;
  const id = literal ? null : local ? `${local.id}_${ctx.newId()}` : ctx.newId();
  const prefix: EntryBlock[] = [];
  const position = () => id ? ctx.block(local ? 'get_func_variable' : 'get_variable', [id, null])
    : compileValue(target.index, ctx)!;
  if (id) {
    const name = '[Entropy] list index';
    if (local) local.localVars.set(id, { id, displayName: name, value: 0 });
    else ctx.variables.push({ id, name, value: 0, visible: false, variableType: 'variable',
      isCloud: false, isRealTime: false, cloudDate: false, object: ctx.object?.id ?? null, x: 0, y: 0 });
    const numeric = ctx.block('calc_basic', [index, 'MULTI', ctx.number(1)]);
    prefix.push(ctx.block(local ? 'set_func_variable' : 'set_variable', [id, numeric, null]));
  }
  const current = ctx.block("value_of_index_from_list", [
    null,
    list.id,
    null,
    position(),
    null,
  ]);
  const combined = combine(current, node.operator, node.value, ctx);
  return combined
    ? [...prefix, ctx.block("change_value_list_index", [list.id, position(), combined, null])]
    : [];
}

function combine(
  current: EntryParam,
  operator: string,
  valueNode: Expr,
  ctx: Context,
): EntryBlock | null {
  const value = compileValue(valueNode, ctx);
  if (!value) return null;
  const arithmetic: Record<string, string> = {
    "+=": "PLUS",
    "-=": "MINUS",
    "*=": "MULTI",
    "/=": "DIVIDE",
  };
  if (arithmetic[operator])
    return ctx.block("calc_basic", [current, arithmetic[operator]!, value]);
  if (operator === "%=")
    return ctx.block("quotient_and_mod", [
      null,
      current,
      null,
      value,
      null,
      "MOD",
    ]);
  if (operator === "**=") {
    if (valueNode.type === "Number" && valueNode.value === 2) {
      return ctx.block("calc_operation", [null, current, null, "square"]);
    }
    if (valueNode.type === "Number" && valueNode.value === 0.5) {
      return ctx.block("calc_operation", [null, current, null, "root"]);
    }
    return ctx.error(
      valueNode,
      "엔트리에서 **= 은 2(제곱) 또는 0.5(제곱근)만 쓸 수 있습니다.",
    );
  }
  return ctx.error(
    valueNode,
    `연산자 '${operator}' 를 엔트리 블록으로 바꿀 수 없습니다.`,
  );
}

function compilePropertyAssign(node: AssignNode, name: string, ctx: Context): EntryBlock[] {
  const { operator } = node;
  const relative = operator === "+=" || operator === "-=";
  const negate = operator === "-=";

  const value = () => {
    const compiled = compileValue(node.value, ctx);
    if (!compiled || !negate) return compiled;
    if (node.value.type === "Number") return ctx.number(-node.value.value);
    return ctx.block("calc_basic", [ctx.number(0), "MINUS", compiled]);
  };
  const angleValue = () => {
    if (!negate) return compileAngle(node.value, ctx);
    if (node.value.type === "Number") return ctx.angle(-node.value.value);
    const compiled = compileValue(node.value, ctx);
    return (
      compiled && ctx.block("calc_basic", [ctx.number(0), "MINUS", compiled])
    );
  };
  const simple = (setType: string, addType: string, make = value) => {
    if (operator === "=") {
      const compiled = make();
      return compiled ? [ctx.block(setType, [compiled, null])] : [];
    }
    if (relative && addType) {
      const compiled = make();
      return compiled ? [ctx.block(addType, [compiled, null])] : [];
    }
    return readModifyWrite(name, setType, node, ctx);
  };

  switch (name) {
    case "x":
      return simple("locate_x", "move_x");
    case "y":
      return simple("locate_y", "move_y");
    case "size":
      return simple("set_scale_size", "change_scale_size");
    case "angle":
      return simple("rotate_absolute", "rotate_relative", angleValue);
    case "way":
      return simple("direction_absolute", "direction_relative", angleValue);

    case "scale_x":
    case "scale_y": {
      if (relative) {
        const compiled = value();
        const dimension = name === "scale_x" ? "WIDTH" : "HEIGHT";
        return compiled
          ? [ctx.block("stretch_scale_size", [dimension, compiled, null])]
          : [];
      }
      if (operator !== "=") {
        return blocksOf([
          ctx.error(node, `${name} 에는 = 과 +=, -= 만 쓸 수 있습니다.`),
        ]);
      }
      // Entry cannot set one axis directly, so measure its current size in a helper.
      if (ctx.funcScope) {
        return blocksOf([
          ctx.error(
            node,
            `${name} 을(를) 정하는 일은 함수 안에서 할 수 없습니다. 오브젝트마다 시작 배율이 다르기 때문입니다.`,
          ),
        ]);
      }
      const compiled = compileValue(node.value, ctx);
      if (!compiled) return [];
      const setter = requireScaleSetter(name, ctx);
      return [
        ctx.block(`func_${setter.id}`, [
          compiled,
          ctx.number(originScale(name, ctx)),
          null,
        ]),
      ];
    }

    case "costume": {
      if (operator !== "=")
        return blocksOf([ctx.error(node, "costume 은 = 로만 바꿀 수 있습니다.")]);
      const picture = resolvePicture(node.value, ctx);
      return picture
        ? [ctx.block("change_to_some_shape", [picture, null])]
        : [];
    }

    case "effect_color":
    case "effect_brightness":
    case "effect_alpha": {
      const effect = EFFECTS[name];
      const compiled = value();
      if (!compiled) return [];
      if (operator === "=")
        return [ctx.block("change_effect_amount", [effect, compiled, null])];
      if (relative)
        return [ctx.block("add_effect_amount", [effect, compiled, null])];
      return blocksOf([
        ctx.error(node, `효과 값에는 = 과 +=, -= 만 쓸 수 있습니다.`),
      ]);
    }

    case "draw_color":
    case "fill_color": {
      if (operator !== "=")
        return blocksOf([
          ctx.error(node, `${name} 은(는) = 로만 정할 수 있습니다.`),
        ]);
      if (node.value.type === "Call" && node.value.callee === "random_color") {
        if (name === "fill_color") {
          return blocksOf([
            ctx.error(node, "엔트리에는 무작위 채우기 색 블록이 없습니다."),
          ]);
        }
        return [ctx.block("set_random_color", [null])];
      }
      const compiled = compileColor(node.value, ctx);
      if (compiled === "transparent")
        return blocksOf([rejectRuntimeTransparent(name, node, ctx)]);
      const type = name === "draw_color" ? "set_color" : "set_fill_color";
      return compiled ? [ctx.block(type, [compiled, null])] : [];
    }

    case "draw_width":
      return simple("set_thickness", "change_thickness");
    case "draw_alpha":
      return simple("set_brush_tranparency", "change_brush_transparency");
    case "sound_volume":
      return simple("sound_volume_set", "sound_volume_change");
    case "sound_speed":
      return simple("sound_speed_set", "sound_speed_change");

    case "text_content": {
      if (operator !== "=")
        return blocksOf([
          ctx.error(
            node,
            "text_content 는 = 로만 바꿀 수 있습니다. 이어 붙이려면 append 를 쓰세요.",
          ),
        ]);
      const compiled = value();
      return compiled ? [ctx.block("text_write", [compiled, null])] : [];
    }

    case "font": {
      if (node.value.type !== "String")
        return blocksOf([ctx.error(node, "글씨체는 문자열로 적어야 합니다.")]);
      return [ctx.block("text_change_font", [node.value.value, null])];
    }

    case "font_color":
    case "bg_color": {
      const compiled = compileColor(node.value, ctx);
      if (compiled === "transparent")
        return blocksOf([rejectRuntimeTransparent(name, node, ctx)]);
      const type =
        name === "font_color"
          ? "text_change_font_color"
          : "text_change_bg_color";
      return compiled ? [ctx.block(type, [compiled, null])] : [];
    }

    case "text_bold":
    case "text_italic":
    case "text_underline":
    case "text_strikethrough": {
      if (node.value.type !== "Boolean") {
        return blocksOf([
          ctx.error(node, `${name} 에는 true 또는 false 만 쓸 수 있습니다.`),
        ]);
      }
      const mode = node.value.value ? "on" : "off";
      return [
        ctx.block("text_change_effect", [TEXT_EFFECTS[name], mode, null]),
      ];
    }

    default:
      return blocksOf([ctx.unresolvedName(node.target, name, true)]);
  }
}

// Entry resets size to the object's initial axis scales.
function originScale(name: string, ctx: Context): number {
  const properties = ctx.object?.properties;
  const read = (key: string) => {
    const value = properties?.get(key);
    return value?.type === "Number" ? value.value : null;
  };
  return (read(name) ?? read("size") ?? 100) / 100;
}

function readModifyWrite(name: string, setType: string, node: AssignNode, ctx: Context): EntryBlock[] {
  const coordinate = READABLE_PROPERTIES[name];
  if (!coordinate) {
    return blocksOf([
      ctx.error(
        node,
        `'${name}' 은(는) ${node.operator} 연산을 지원하지 않습니다.`,
      ),
    ]);
  }
  const current = ctx.block("coordinate_object", [
    null,
    "self",
    null,
    coordinate,
  ]);
  const combined = combine(current, node.operator, node.value, ctx);
  return combined ? [ctx.block(setType, [combined, null])] : [];
}

function ttsOption(
  table: Record<string, string>,
  node: Expr,
  label: string,
  ctx: Context,
): string | null {
  if (node.type !== "String")
    return ctx.error(node, `tts ${label}은(는) 문자열로 적어야 합니다.`);
  const key = node.value.trim().toLowerCase();
  const value = Object.hasOwn(table, key) ? table[key] : undefined;
  if (value === undefined) {
    const known = [...new Set(Object.values(table))].join(", ");
    return ctx.error(
      node,
      `tts ${label} '${node.value}' 을(를) 모릅니다. 쓸 수 있는 값: ${known}`,
    );
  }
  return value;
}

function compileColor(node: Expr, ctx: Context): EntryParam {
  if (node.type === "Color") return node.value;
  if (node.type === "Transparent") return "transparent";
  if (node.type === "String") return node.value;
  // Entry color slots accept value blocks as well as picked colors.
  return compileValue(node, ctx);
}

// Entry prepends # in runtime color blocks, so transparent only works as a saved property.
function rejectRuntimeTransparent(name: string, node: Node, ctx: Context): null {
  return ctx.error(
    node,
    `실행 중에는 ${name} 을(를) transparent 로 정할 수 없습니다. 엔트리의 색 블록은 '#' 로 시작하지 ` +
      `않는 값을 받으면 강제로 '#' 를 붙이는데, 그러면 transparent 가 잘못된 색이 되어 오히려 검은색으로 ` +
      `보입니다(엔트리 자체의 한계로, 이 프로젝트가 만들 수 있는 블록으로는 피할 방법이 없습니다). ` +
      `오브젝트/글상자 선언 맨 위에서 ${name} = transparent 로 정적으로만 쓸 수 있습니다.`,
  );
}

function compileCallStatement(node: ExpressionStatementNode, ctx: Context): EntryBlock[] {
  const call = node.expression;
  if (call.callee === 'entry_layer') {
    const [target] = call.arguments;
    if (call.arguments.length === 1 && target?.type === 'Unary' && target.operator === '-' && target.argument.type === 'Number') {
      return [ctx.block('change_object_index', [-target.argument.value, null])];
    }
    if (call.arguments.length !== 1 || !target || (target.type !== 'String' && target.type !== 'Number' && target.type !== 'Boolean')) {
      return blocksOf([ctx.error(call, 'entry_layer() 에는 저장된 선택값 하나를 지정하세요.')]);
    }
    return [ctx.block('change_object_index', [target.value, null])];
  }
  if (call.callee === 'entry_stop') {
    const [target] = call.arguments;
    if (call.arguments.length === 1 && target?.type === 'Unary' && target.operator === '-' && target.argument.type === 'Number') {
      return [ctx.block('stop_object', [-target.argument.value, null])];
    }
    if (call.arguments.length !== 1 || !target || !['String', 'Number', 'Boolean'].includes(target.type)) {
      return blocksOf([ctx.error(call, 'entry_stop() 에는 저장된 선택값 하나를 지정하세요.')]);
    }
    if (target.type !== 'String' && target.type !== 'Number' && target.type !== 'Boolean') return [];
    return [ctx.block('stop_object', [target.value, null])];
  }
  if (call.callee === 'entry_local_write') {
    const [id, next, third] = call.arguments;
    if (id?.type !== 'String' || !next || (call.arguments.length !== 2 && call.arguments.length !== 3)) {
      return blocksOf([ctx.error(call, 'entry_local_write() 에는 지역변수 ID와 값을 지정하세요.')]);
    }
    const local = call.arguments.length === 3 && next.type === 'Number'
      ? ctx.functionByName.get(id.value)?.localVariables[next.value] : undefined;
    if (call.arguments.length === 3 && (!local || !third)) {
      return blocksOf([ctx.error(call, '함수 지역변수를 찾지 못했습니다.')]);
    }
    const value = third ?? next;
    const compiled = compileValue(value, ctx);
    return compiled ? [ctx.block('set_func_variable', [local?.id ?? id.value, compiled, null])] : [];
  }
  if (call.callee === 'entry_table_edit') {
    const [kind, target, ...args] = call.arguments;
    if (kind?.type !== 'String' || !['append_row_to_table', 'insert_row_to_table', 'delete_row_from_table'].includes(kind.value)) {
      return blocksOf([ctx.error(call, 'entry_table_edit() 에 지원되는 표 수정 블록 이름을 지정하세요.')]);
    }
    const table = target?.type === 'Identifier' ? ctx.tableByName.get(target.name) : undefined;
    if (!table) return blocksOf([ctx.error(call, 'entry_table_edit() 의 두 번째 인자는 테이블이어야 합니다.')]);
    const append = kind.value === 'append_row_to_table';
    if (args.length < (append ? 0 : 1) || args.length > (append ? 1 : 2)) {
      return blocksOf([ctx.error(call, 'entry_table_edit() 의 인자 수가 올바르지 않습니다.')]);
    }
    const position = append ? null : compileValue(args[0]!, ctx);
    if (!append && !position) return [];
    const field = args[append ? 0 : 1];
    let property: EntryParam = null;
    if (field?.type === 'String' || field?.type === 'Boolean' || field?.type === 'Number') property = field.value;
    else if (field?.type === 'Unary' && field.operator === '-' && field.argument.type === 'Number') property = -field.argument.value;
    else if (field) {
      property = compileValue(field, ctx);
      if (!property) return [];
    }
    return [ctx.block(kind.value, append ? [table.id, property] : [table.id, position, property])];
  }
  if (call.callee === 'ai_cluster_set_k') {
    if (call.arguments.length !== 1) return blocksOf([ctx.error(call, 'ai_cluster_set_k()에는 값 하나가 필요합니다.')]);
    const value = compileValue(call.arguments[0], ctx);
    return value ? [ctx.block('set_cluster_option_k', [value, null])] : [];
  }
  if (call.callee === 'ai_number_set_k') {
    if (call.arguments.length !== 1) return blocksOf([ctx.error(call, 'ai_number_set_k()에는 값 하나가 필요합니다.')]);
    const value = compileValue(call.arguments[0], ctx);
    return value ? [ctx.block('set_number_learning_option_k', [value, null])] : [];
  }
  if (call.callee === 'ai_decision_tree_set_option') {
    const field = call.arguments[0];
    if (call.arguments.length !== 2 || field?.type !== 'String') return blocksOf([ctx.error(call, 'ai_decision_tree_set_option()에는 옵션 문자열과 값이 필요합니다.')]);
    const value = compileValue(call.arguments[1], ctx);
    return value ? [ctx.block('set_decisiontree_option', [field.value, value, null])] : [];
  }
  if (call.callee === 'ai_regression_set_option') {
    const field = call.arguments[0];
    if (call.arguments.length !== 2 || field?.type !== 'String') return blocksOf([ctx.error(call, 'ai_regression_set_option()에는 옵션 문자열과 값이 필요합니다.')]);
    const value = compileValue(call.arguments[1], ctx);
    return value ? [ctx.block('set_regression_option', [field.value, value, null])] : [];
  }
  if (call.callee === 'ai_logistic_set_option') {
    const field = call.arguments[0];
    if (call.arguments.length !== 2 || field?.type !== 'String') return blocksOf([ctx.error(call, 'ai_logistic_set_option()에는 옵션 문자열과 값이 필요합니다.')]);
    const value = compileValue(call.arguments[1], ctx);
    return value ? [ctx.block('set_logistic_regression_option', [field.value, value, null])] : [];
  }
  if (call.callee === 'ai_logistic_set_optimizer') {
    const value = call.arguments[0];
    if (call.arguments.length !== 1 || value?.type !== 'String') return blocksOf([ctx.error(call, 'ai_logistic_set_optimizer()에는 문자열이 필요합니다.')]);
    return [ctx.block('set_logistic_regression_optimizer', [value.value, null])];
  }
  if (call.callee === 'ai_svm_set_option') {
    const field = call.arguments[0];
    if (call.arguments.length !== 2 || field?.type !== 'String') return blocksOf([ctx.error(call, 'ai_svm_set_option()에는 옵션 문자열과 값이 필요합니다.')]);
    const value = compileValue(call.arguments[1], ctx);
    return value ? [ctx.block('set_svm_option', [field.value, value, null])] : [];
  }
  if (call.callee === 'ai_svm_kernel_linear') {
    if (call.arguments.length !== 0) return blocksOf([ctx.error(call, 'ai_svm_kernel_linear()에는 인자를 넣지 않습니다.')]);
    return [ctx.block('set_kernel_linear', [null])];
  }
  if (call.callee === 'ai_svm_set_kernel') {
    const kernel = call.arguments[0], field = call.arguments[1];
    if (call.arguments.length !== 3 || kernel?.type !== 'String' || field?.type !== 'String') return blocksOf([ctx.error(call, 'ai_svm_set_kernel()에는 커널, 옵션 문자열과 값이 필요합니다.')]);
    const value = compileValue(call.arguments[2], ctx);
    return value ? [ctx.block('set_kernel_option', [kernel.value, field.value, value, null])] : [];
  }
  if (call.callee === 'ai_retrain') {
    if (call.arguments.length !== 0) return blocksOf([ctx.error(call, 'ai_retrain()에는 인자를 넣지 않습니다.')]);
    return [ctx.block('retrain_model', [null])];
  }
  if (call.callee === 'ai_cluster_set_initial') {
    const value = call.arguments[0];
    if (call.arguments.length !== 1 || value?.type !== 'String') return blocksOf([ctx.error(call, 'ai_cluster_set_initial()에는 문자열이 필요합니다.')]);
    return [ctx.block('set_cluster_option_centroids', [value.value, null])];
  }
  if (call.callee === 'camera_screen' || call.callee === 'camera_flip') {
    const field = call.arguments[0];
    const valid = call.callee === 'camera_screen' ? ['on', 'off'] : ['hflip', 'vflip'];
    if (call.arguments.length !== 1 || field?.type !== 'String' || !valid.includes(field.value)) {
      return blocksOf([ctx.error(call, `${call.callee}()에는 ${valid.map(v => `"${v}"`).join(' 또는 ')}을 지정하세요.`)]);
    }
    return [ctx.block(call.callee === 'camera_screen' ? 'media_pipe_video_screen' : 'media_pipe_flip_camera', [field.value, null])];
  }
  if (call.callee === 'camera_opacity') {
    if (call.arguments.length !== 1) return blocksOf([ctx.error(call, 'camera_opacity()에는 투명도 하나를 지정하세요.')]);
    const value = compileValue(call.arguments[0], ctx);
    return value ? [ctx.block('media_pipe_set_opacity_camera', [value, null])] : [];
  }
  if (call.callee === 'ai_image_input') {
    if (call.arguments.length !== 0) return blocksOf([ctx.error(call, 'ai_image_input()에는 인자를 넣지 않습니다.')]);
    return [ctx.block('insert_data_for_test', [null])];
  }
  if (call.callee === 'ai_image_camera') {
    const mode = call.arguments[0];
    if (call.arguments.length !== 1 || mode?.type !== 'String' || !['start', 'stop'].includes(mode.value)) {
      return blocksOf([ctx.error(call, 'ai_image_camera()에는 "start" 또는 "stop"을 지정하세요.')]);
    }
    return [ctx.block('video_capture_for_image_test', [mode.value, null])];
  }
  if (call.callee === 'ai_predict') {
    if (call.arguments.length !== 1) return blocksOf([ctx.error(call, 'ai_predict() 에는 문자열 하나가 필요합니다.')]);
    const text = compileValue(call.arguments[0], ctx);
    return text ? [ctx.block('insert_text_block_for_test', [text, null])] : [];
  }
  if (call.callee === 'voice_record') {
    const language = call.arguments[0];
    if ((call.arguments.length !== 1 && call.arguments.length !== 2) || language?.type !== 'String' || !['Kor', 'Eng', 'Jpn'].includes(language.value)) {
      return blocksOf([ctx.error(call, 'voice_record() 에는 언어와 선택적인 녹음 시간을 지정하세요. 언어는 "Kor", "Eng", "Jpn" 중 하나입니다.')]);
    }
    ctx.aiUtilizeBlocks.add('audio');
    if (call.arguments.length === 2) {
      const duration = compileValue(call.arguments[1], ctx);
      return duration ? [ctx.block('timed_speech_to_text_convert', [duration, language.value, null])] : [];
    }
    return [ctx.block('speech_to_text_convert', [language.value, null])];
  }
  const fn = ctx.functionByName.get(call.callee);
  if (!fn) {
    return blocksOf([BUILTIN_FUNCTIONS.has(call.callee)
      ? ctx.error(call, `'${call.callee}' 내장 함수는 문장으로 쓸 수 없습니다.`, {
        help: `결과를 쓸 자리에 호출하세요. 예: var 결과 = ${call.callee}(...)`,
      })
      : unknownFunctionError(call, ctx)]);
  }
  if (fn.isValue) {
    // Run value functions as an empty if condition because Entry has no statement form.
    const value = compileValue(call, ctx);
    if (!value) return [];
    return [ctx.block('_if', [ctx.block('boolean_basic_operator', [value, 'EQUAL', ctx.text('')]), null], [[]])];
  }
  if (!checkFunctionArity(call, fn, ctx)) return [];
  const params = compileCallArguments(fn, call.arguments, ctx);
  if (params.some((param) => param === null)) return [];
  // Void function calls include an extra null icon slot.
  return [ctx.block(`func_${fn.id}`, [...params, null])];
}
