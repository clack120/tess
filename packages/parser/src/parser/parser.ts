import { CstParser, EOF, tokenLabel } from 'chevrotain';
import type {
  CstNode, IParserErrorMessageProvider, IToken, ParserMethod, TokenType,
} from 'chevrotain';
import {
  ALL_TOKENS, ASSIGN_OPERATORS, Assign, AtCreate, AtEntity, AtField, AtBackup, AtHeader, AtJson, AtMeta, AtNull, AtPos, AtThread,
  ColorLiteral, Colon, Comma, Eq, Ge, Gt,
  IdentLike, Identifier, IntDiv, LBrace, LParen, LSquare, Le, Lt, Minus, Ne,
  NumberLiteral, Percent, Plus, Pow, Question, RBrace, RParen, RSquare, RawBlockHead,
  RawBlockQuoted, RawString, Slash, Star,
  STANDALONE_STATEMENTS, STATEMENT_KEYWORDS, StringLiteral, kw,
} from './tokens.ts';

const idx = (tokenType: TokenType) => tokenType.tokenTypeIdx!;
const idxSet = (...tokenTypes: TokenType[]) => new Set(tokenTypes.map(idx));

const PROPERTY_NAMES = new Set([
  'scale_x', 'scale_y', 'scale_ratio_x', 'scale_ratio_y', 'size',
  'text_content', 'text_bold', 'text_italic',
  'text_underline', 'text_strikethrough', 'text_align',
  'font_color', 'font_size', 'font', 'bg_color', 'line_break',
  'draw_color', 'draw_width', 'draw_alpha', 'fill_color',
  'angle', 'way', 'x', 'y', 'text_label',
]);

// Project fields that carry Entry state outside the code: editor layout, the selected object, the stage
// monitors of the timer and the answer, and the modules that are switched on.
export const PROJECT_WORDS = new Set([
  'menu_width', 'canvas_width', 'selected', 'scalar_bank_map',
  'timer_name', 'timer_value', 'timer_visible', 'timer_x', 'timer_y',
  'answer_value', 'answer_visible', 'answer_x', 'answer_y',
  'expansion_blocks', 'ai_blocks',
]);

const ASSIGN_OPERATOR_IDS = new Set(ASSIGN_OPERATORS.map(idx));

const STATEMENT_LEADERS = idxSet(...[...STATEMENT_KEYWORDS].map((word) => kw[word]!));

// Standalone commands win over assignments, so stop = 5 must fail.
const STANDALONE_LEADERS = idxSet(...[...STANDALONE_STATEMENTS].map((word) => kw[word]));

const EXPR_STARTERS = idxSet(
  LParen, Minus, kw.not, NumberLiteral, StringLiteral, kw.true, kw.false,
  ColorLiteral, RawBlockHead, RawBlockQuoted, RawString, AtNull, AtField, AtJson,
);

// General-form statements start with these tokens.
const RAW_LEADERS = idxSet(RawBlockHead, RawBlockQuoted, AtThread, AtPos);

const found = (token: IToken | undefined) => (!token || token.tokenTypeIdx === idx(EOF)
  ? '입력이 끝났습니다'
  : `'${token.image}' 이(가) 있습니다`);

const errorMessageProvider: IParserErrorMessageProvider = {
  buildMismatchTokenMessage: ({ expected, actual }) => `${tokenLabel(expected)} 이(가) 와야 하는데 ${found(actual)}.`,
  buildNoViableAltMessage: ({ actual }) => `여기서 시작할 수 있는 문법이 없습니다 — ${found(actual[0])}.`,
  buildEarlyExitMessage: ({ actual }) => `여기서 시작할 수 있는 문법이 없습니다 — ${found(actual[0])}.`,
  buildNotAllInputParsedMessage: ({ firstRedundant }) => `입력의 끝이 와야 하는데 ${found(firstRedundant)}.`,
};

type Rule = ParserMethod<[], CstNode>;

export class EntropyParser extends CstParser {
  declare readonly addExpr: Rule;
  declare readonly andExpr: Rule;
  declare readonly askStatement: Rule;
  declare readonly assignOperator: Rule;
  declare readonly assignOrCall: Rule;
  declare readonly block: Rule;
  declare readonly blockOpen: Rule;
  declare readonly booleanLiteral: Rule;
  declare readonly bounceStatement: Rule;
  declare readonly callExpr: Rule;
  declare readonly clearStatement: Rule;
  declare readonly cloneStatement: Rule;
  declare readonly compareExpr: Rule;
  declare readonly costumeProperty: Rule;
  declare readonly costumeStepStatement: Rule;
  declare readonly deleteStatement: Rule;
  declare readonly displayName: Rule;
  declare readonly eventHandler: Rule;
  declare readonly expr: Rule;
  declare readonly flipStatement: Rule;
  declare readonly flowStatement: Rule;
  declare readonly forceId: Rule;
  declare readonly foreverStatement: Rule;
  declare readonly forStatement: Rule;
  declare readonly forwardStatement: Rule;
  declare readonly functionDecl: Rule;
  declare readonly functionParam: Rule;
  declare readonly goStatement: Rule;
  declare readonly identifier: Rule;
  declare readonly ifStatement: Rule;
  declare readonly switchStatement: Rule;
  declare readonly caseClause: Rule;
  declare readonly indexSuffix: Rule;
  declare readonly jumpStatement: Rule;
  declare readonly listAddStatement: Rule;
  declare readonly listDecl: Rule;
  declare readonly listLiteral: Rule;
  declare readonly listRemoveStatement: Rule;
  declare readonly lookStatement: Rule;
  declare readonly lvalue: Rule;
  declare readonly moveStatement: Rule;
  declare readonly mulExpr: Rule;
  declare readonly notExpr: Rule;
  declare readonly objectDecl: Rule;
  declare readonly objectFragment: Rule;
  declare readonly objectMember: Rule;
  declare readonly orExpr: Rule;
  declare readonly orderStatement: Rule;
  declare readonly penStatement: Rule;
  declare readonly pointArgs: Rule;
  declare readonly posExpr: Rule;
  declare readonly powExpr: Rule;
  declare readonly primaryExpr: Rule;
  declare readonly primaryAtom: Rule;
  declare readonly rawBlock: Rule;
  declare readonly rawList: Rule;
  declare readonly rawThread: Rule;
  declare readonly scriptPos: Rule;
  declare readonly rawField: Rule;
  declare readonly program: Rule;
  declare readonly projectDecl: Rule;
  declare readonly projectField: Rule;
  declare readonly propertyDecl: Rule;
  declare readonly propertyName: Rule;
  declare readonly readStatement: Rule;
  declare readonly repeatStatement: Rule;
  declare readonly resetStatement: Rule;
  declare readonly returnStatement: Rule;
  declare readonly rotateMethod: Rule;
  declare readonly saveStatement: Rule;
  declare readonly sayStatement: Rule;
  declare readonly sceneDecl: Rule;
  declare readonly sceneFragment: Rule;
  declare readonly sceneMember: Rule;
  declare readonly sceneNameDecl: Rule;
  declare readonly showHideStatement: Rule;
  declare readonly signalStatement: Rule;
  declare readonly signalDecl: Rule;
  declare readonly signedNumber: Rule;
  declare readonly soundProperty: Rule;
  declare readonly soundStatement: Rule;
  declare readonly startStatement: Rule;
  declare readonly statement: Rule;
  declare readonly stopStatement: Rule;
  declare readonly storageScope: Rule;
  declare readonly tableCells: Rule;
  declare readonly tableColumns: Rule;
  declare readonly tableDecl: Rule;
  declare readonly tableLine: Rule;
  declare readonly tableRow: Rule;
  declare readonly tableChart: Rule;
  declare readonly textStatement: Rule;
  declare readonly topLevelItem: Rule;
  declare readonly ttsStatement: Rule;
  declare readonly turnStatement: Rule;
  declare readonly unaryExpr: Rule;
  declare readonly untilStatement: Rule;
  declare readonly useDecl: Rule;
  declare readonly useObjectDecl: Rule;
  declare readonly varDecl: Rule;
  declare readonly waitStatement: Rule;
  declare readonly whileStatement: Rule;

  constructor() {
    super(ALL_TOKENS, {
      nodeLocationTracking: 'full',
      maxLookahead: 2,
      errorMessageProvider,
      recoveryEnabled: true,
    });
    const $ = this;

    $.RULE('program', () => {
      $.MANY({ GATE: () => $.startsTopLevelItem(), DEF: () => $.SUBRULE($.topLevelItem) });
    });

    // Parse included fragments using the rules of their insertion scope.
    $.RULE('sceneFragment', () => {
      $.MANY({ GATE: () => !$.atBlockEnd(), DEF: () => $.SUBRULE($.sceneMember) });
    });

    $.RULE('objectFragment', () => {
      $.MANY({ GATE: () => !$.atBlockEnd(), DEF: () => $.SUBRULE($.objectMember) });
    });

    $.RULE('topLevelItem', () => {
      $.OR([
        { ALT: () => $.SUBRULE($.projectDecl) },
        { ALT: () => $.SUBRULE($.sceneDecl) },
        { ALT: () => $.SUBRULE($.objectDecl) },
        { ALT: () => $.SUBRULE($.functionDecl) },
        { ALT: () => $.SUBRULE($.useObjectDecl) },
        { ALT: () => $.SUBRULE($.useDecl) },
        { ALT: () => $.SUBRULE($.varDecl) },
        { ALT: () => $.SUBRULE($.listDecl) },
        { ALT: () => $.SUBRULE($.tableDecl) },
        { ALT: () => $.SUBRULE($.signalDecl) },
        { ALT: () => $.SUBRULE($.scriptPos) },
      ]);
    });

    $.RULE('signalDecl', () => {
      $.CONSUME(kw.signal);
      $.CONSUME(StringLiteral, { LABEL: 'name' });
      $.OPTION(() => $.SUBRULE($.displayName, { LABEL: 'displayName' }));
    });

    $.RULE('tableDecl', () => {
      $.CONSUME(kw.table);
      $.SUBRULE($.identifier, { LABEL: 'name' });
      $.OPTION(() => $.SUBRULE($.displayName, { LABEL: 'displayName' }));
      $.CONSUME(Colon);
      $.SUBRULE($.tableColumns, { LABEL: 'columns' });
      $.MANY(() => $.SUBRULE($.tableRow, { LABEL: 'rows' }));
      $.MANY2(() => $.SUBRULE($.tableChart, { LABEL: 'charts' }));
      $.CONSUME(kw.end);
    });

    $.RULE('tableChart', () => {
      $.CONSUME(kw.chart);
      $.SUBRULE($.identifier, { LABEL: 'kind' });
      $.OPTION(() => $.CONSUME(StringLiteral, { LABEL: 'title' }));
      $.OPTION2(() => {
        $.CONSUME(kw.x);
        $.SUBRULE($.posExpr, { LABEL: 'x' });
      });
      $.OPTION3(() => {
        $.CONSUME(kw.y);
        $.SUBRULE2($.posExpr, { LABEL: 'y' });
      });
      $.OPTION4(() => {
        $.CONSUME(kw.series);
        $.SUBRULE3($.posExpr, { LABEL: 'series' });
        $.MANY(() => {
          $.CONSUME(Comma);
          $.SUBRULE4($.posExpr, { LABEL: 'series' });
        });
      });
      // Chart settings the other options do not name (bin, order, id) as a JSON object.
      $.OPTION5({
        GATE: () => $.sameLine() && $.LA(1).tokenTypeIdx === AtMeta.tokenTypeIdx,
        DEF: () => {
          $.CONSUME(AtMeta);
          $.CONSUME(RawString, { LABEL: 'meta' });
        },
      });
    });

    $.RULE('tableColumns', () => {
      $.CONSUME(kw.columns);
      $.SUBRULE($.tableCells, { LABEL: 'cells' });
    });

    $.RULE('tableRow', () => {
      $.CONSUME(kw.row);
      $.SUBRULE($.tableCells, { LABEL: 'cells' });
    });

    $.RULE('tableCells', () => {
      $.SUBRULE($.expr, { LABEL: 'cell' });
      $.MANY(() => {
        $.CONSUME(Comma);
        $.SUBRULE2($.expr, { LABEL: 'cell' });
      });
    });

    $.RULE('useDecl', () => {
      $.CONSUME(kw.use);
      $.CONSUME(StringLiteral, { LABEL: 'path' });
    });

    $.RULE('useObjectDecl', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.useobject, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.usetext, { LABEL: 'kind' }) },
      ]);
      $.CONSUME(StringLiteral, { LABEL: 'path' });
    });

    $.RULE('projectDecl', () => {
      $.CONSUME(kw.project);
      $.SUBRULE($.blockOpen);
      $.MANY({ GATE: () => !$.atBlockEnd(), DEF: () => $.SUBRULE($.projectField) });
      $.CONSUME(kw.end);
    });

    $.RULE('projectField', () => {
      $.OR([
        {
          ALT: () => {
            $.CONSUME(kw.title, { LABEL: 'field' });
            $.CONSUME(StringLiteral, { LABEL: 'text' });
          },
        },
        {
          ALT: () => {
            $.CONSUME(kw.description, { LABEL: 'field' });
            $.CONSUME2(StringLiteral, { LABEL: 'text' });
          },
        },
        {
          ALT: () => {
            $.CONSUME(kw.learning_json, { LABEL: 'field' });
            $.CONSUME3(StringLiteral, { LABEL: 'text' });
          },
        },
        {
          ALT: () => {
            $.CONSUME(kw.fps, { LABEL: 'field' });
            $.CONSUME(NumberLiteral, { LABEL: 'number' });
          },
        },
        {
          GATE: () => PROJECT_WORDS.has($.LA(1).image),
          ALT: () => {
            $.CONSUME(Identifier, { LABEL: 'field' });
            $.OR2([
              { ALT: () => $.CONSUME4(StringLiteral, { LABEL: 'text' }) },
              { ALT: () => $.SUBRULE($.signedNumber, { LABEL: 'signed' }) },
              { ALT: () => $.SUBRULE($.booleanLiteral, { LABEL: 'boolean' }) },
            ]);
          },
        },
      ]);
    });

    $.RULE('sceneDecl', () => {
      $.CONSUME(kw.scene);
      $.CONSUME(StringLiteral, { LABEL: 'name' });
      $.SUBRULE($.blockOpen);
      $.MANY({ GATE: () => !$.atBlockEnd(), DEF: () => $.SUBRULE($.sceneMember) });
      $.CONSUME(kw.end);
    });

    $.RULE('sceneMember', () => {
      $.OR([
        { ALT: () => $.SUBRULE($.objectDecl) },
        { ALT: () => $.SUBRULE($.useObjectDecl) },
        { ALT: () => $.SUBRULE($.useDecl) },
        { ALT: () => $.SUBRULE($.sceneNameDecl) },
      ]);
    });

    $.RULE('sceneNameDecl', () => {
      $.CONSUME(kw.name);
      $.CONSUME(StringLiteral, { LABEL: 'text' });
    });

    $.RULE('objectDecl', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.object, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.text, { LABEL: 'kind' }) },
      ]);
      $.CONSUME(StringLiteral, { LABEL: 'name' });
      $.SUBRULE($.blockOpen);
      $.MANY({ GATE: () => !$.atBlockEnd(), DEF: () => $.SUBRULE($.objectMember) });
      $.CONSUME(kw.end);
    });

    $.RULE('objectMember', () => {
      $.OR([
        { ALT: () => $.SUBRULE($.varDecl) },
        { ALT: () => $.SUBRULE($.listDecl) },
        { ALT: () => $.SUBRULE($.functionDecl) },
        { ALT: () => $.SUBRULE($.eventHandler) },
        { ALT: () => $.SUBRULE($.scriptPos) },
        { ALT: () => $.SUBRULE($.rawThread) },
        { ALT: () => $.SUBRULE($.useDecl) },
        { ALT: () => $.SUBRULE($.propertyDecl) },
      ]);
    });

    $.RULE('propertyDecl', () => {
      $.OR({
        IGNORE_AMBIGUITIES: true,
        DEF: [
          { ALT: () => $.SUBRULE($.costumeProperty) },
          { ALT: () => $.SUBRULE($.soundProperty) },
          {
            ALT: () => {
              $.CONSUME(kw.name, { LABEL: 'nameKeyword' });
              $.CONSUME(StringLiteral, { LABEL: 'text' });
            },
          },
          {
            ALT: () => {
              $.CONSUME(kw.visible, { LABEL: 'flag' });
              $.SUBRULE($.booleanLiteral, { LABEL: 'value' });
            },
          },
          {
            ALT: () => {
              $.CONSUME(kw.lock, { LABEL: 'flag' });
              $.SUBRULE2($.booleanLiteral, { LABEL: 'value' });
            },
          },
          {
            ALT: () => {
              $.CONSUME(kw.rotation);
              $.SUBRULE($.rotateMethod, { LABEL: 'method' });
            },
          },
          // Distinguish text bounds from scale assignment by the following number tokens.
          {
            GATE: () => $.LA(1).tokenTypeIdx === idx(kw.size)
              && $.LA(2).tokenTypeIdx === idx(NumberLiteral),
            ALT: () => {
              $.CONSUME(kw.size);
              $.CONSUME(NumberLiteral, { LABEL: 'width' });
              $.CONSUME2(NumberLiteral, { LABEL: 'height' });
            },
          },
          {
            ALT: () => {
              $.CONSUME(kw.center);
              $.SUBRULE($.signedNumber, { LABEL: 'x' });
              $.SUBRULE2($.signedNumber, { LABEL: 'y' });
            },
          },
          {
            ALT: () => {
              $.SUBRULE($.propertyName, { LABEL: 'target' });
              $.CONSUME(Assign, { LABEL: 'assign' });
              $.SUBRULE($.expr, { LABEL: 'value' });
            },
          },
        ],
      });
    });

    $.RULE('propertyName', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.size) },
        { ALT: () => $.CONSUME(kw.x) },
        { ALT: () => $.CONSUME(kw.y) },
        {
          GATE: () => PROPERTY_NAMES.has($.LA(1).image),
          ALT: () => $.CONSUME(Identifier),
        },
      ]);
    });

    $.RULE('costumeProperty', () => {
      $.OPTION(() => $.CONSUME(kw.default, { LABEL: 'isDefault' }));
      $.CONSUME(kw.costume);
      $.SUBRULE($.identifier, { LABEL: 'id' });
      $.CONSUME(StringLiteral, { LABEL: 'file' });
      // A following `size = …` line is the object's size property, not this costume's dimensions.
      $.OPTION2({
        GATE: () => $.LA(2).tokenType === NumberLiteral,
        DEF: () => {
          $.CONSUME(kw.size);
          $.CONSUME(NumberLiteral, { LABEL: 'width' });
          $.CONSUME2(NumberLiteral, { LABEL: 'height' });
        },
      });
      $.OPTION4(() => $.SUBRULE($.displayName, { LABEL: 'displayName' }));
      // `type "svg"` is the picture type Entry saved when it differs from the file's own; `@meta` carries other saved fields.
      $.OPTION5({
        GATE: () => $.sameLine() && $.LA(1).tokenTypeIdx === Identifier.tokenTypeIdx && $.LA(1).image === 'type',
        DEF: () => {
          $.CONSUME(Identifier, { LABEL: 'imageType' });
          $.CONSUME2(StringLiteral, { LABEL: 'imageTypeValue' });
        },
      });
      $.OPTION6({
        GATE: () => $.sameLine() && $.LA(1).tokenTypeIdx === AtMeta.tokenTypeIdx,
        DEF: () => {
          $.CONSUME(AtMeta);
          $.CONSUME(RawString, { LABEL: 'meta' });
        },
      });
      $.OPTION3(() => $.SUBRULE($.forceId, { LABEL: 'forceId' }));
    });

    $.RULE('soundProperty', () => {
      $.CONSUME(kw.sound);
      $.SUBRULE($.identifier, { LABEL: 'id' });
      $.CONSUME(StringLiteral, { LABEL: 'file' });
      $.OPTION(() => {
        $.CONSUME(kw.for);
        $.CONSUME(NumberLiteral, { LABEL: 'duration' });
      });
      $.OPTION3(() => $.SUBRULE($.displayName, { LABEL: 'displayName' }));
      $.OPTION2(() => $.SUBRULE($.forceId, { LABEL: 'forceId' }));
    });

    // Preserve resource display names because Entry uses them for runtime lookup.
    $.RULE('displayName', () => {
      $.CONSUME(kw.as);
      $.CONSUME(StringLiteral, { LABEL: 'text' });
    });

    // Forced IDs preserve hardcoded resource references across recompilation.
    $.RULE('forceId', () => {
      $.CONSUME(kw.force);
      $.CONSUME(kw.id);
      $.CONSUME(StringLiteral, { LABEL: 'text' });
    });

    $.RULE('rotateMethod', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.free) },
        { ALT: () => $.CONSUME(kw.vertical) },
        { ALT: () => $.CONSUME(kw.none) },
      ]);
    });

    $.RULE('functionDecl', () => {
      $.CONSUME(kw.function);
      $.SUBRULE($.identifier, { LABEL: 'name' });
      $.CONSUME(LParen);
      $.MANY_SEP({
        SEP: Comma,
        DEF: () => $.SUBRULE($.functionParam, { LABEL: 'params' }),
      });
      $.CONSUME(RParen);
      $.OPTION(() => $.SUBRULE($.displayName, { LABEL: 'displayName' }));
      $.OPTION2(() => {
        $.CONSUME(kw.order);
        $.CONSUME(NumberLiteral, { LABEL: 'order' });
      });
      // `@header <block>` writes the definition's label and parameter fields verbatim;
      // `@create '{json}'` adds fields to the definition block.
      $.OPTION3(() => {
        $.CONSUME(AtHeader);
        $.SUBRULE($.rawBlock, { LABEL: 'header' });
      });
      $.OPTION4(() => {
        $.CONSUME(AtCreate);
        $.CONSUME(RawString, { LABEL: 'create' });
      });
      // `@entity '{json}'` sets fields of the function itself (type, local variable names).
      $.OPTION5(() => {
        $.CONSUME(AtEntity);
        $.CONSUME2(RawString, { LABEL: 'entity' });
      });
      $.SUBRULE($.blockOpen);
      $.SUBRULE($.block, { LABEL: 'body' });
      $.CONSUME(kw.end);
    });

    // Keep boolean parameter slots marked with ? after compilation.
    $.RULE('functionParam', () => {
      $.SUBRULE($.identifier, { LABEL: 'name' });
      $.OPTION(() => $.CONSUME(Question, { LABEL: 'boolean' }));
    });

    $.RULE('storageScope', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.shared, { LABEL: 'shared' }) },
        { ALT: () => $.CONSUME(kw.realtime, { LABEL: 'realtime' }) },
        { ALT: () => $.CONSUME(kw.store, { LABEL: 'store' }) },
      ]);
    });

    $.RULE('varDecl', () => {
      $.OPTION(() => $.SUBRULE($.storageScope, { LABEL: 'scope' }));
      $.CONSUME(kw.var);
      $.SUBRULE($.identifier, { LABEL: 'name' });
      $.OPTION2(() => $.SUBRULE($.displayName, { LABEL: 'displayName' }));
      $.OPTION7(() => {
        $.CONSUME(kw.object);
        $.CONSUME(StringLiteral, { LABEL: 'savedObjectId' });
      });
      $.CONSUME(Assign);
      $.SUBRULE($.expr, { LABEL: 'value' });
      $.OPTION3({ GATE: () => $.leads(kw.from), DEF: () => {
        $.CONSUME(kw.from);
        $.SUBRULE2($.expr, { LABEL: 'min' });
        $.CONSUME(kw.to);
        $.SUBRULE3($.expr, { LABEL: 'max' });
      } });
      $.OPTION4({ GATE: () => $.leads(kw.visible), DEF: () => $.CONSUME(kw.visible, { LABEL: 'shown' }) });
      // Parse each box coordinate separately so the first cannot consume the second.
      $.OPTION5({ GATE: () => $.leads(kw.at), DEF: () => {
        $.CONSUME(kw.at);
        $.SUBRULE($.posExpr, { LABEL: 'atX' });
        $.SUBRULE2($.posExpr, { LABEL: 'atY' });
      } });
      $.OPTION6({ GATE: () => $.sameLine() && $.leads(kw.order), DEF: () => {
        $.CONSUME(kw.order);
        $.CONSUME(NumberLiteral, { LABEL: 'order' });
      } });
    });

    $.RULE('listDecl', () => {
      $.OPTION(() => $.SUBRULE($.storageScope, { LABEL: 'scope' }));
      $.CONSUME(kw.list);
      $.SUBRULE($.identifier, { LABEL: 'name' });
      $.OPTION2(() => $.SUBRULE($.displayName, { LABEL: 'displayName' }));
      $.OPTION7(() => {
        $.CONSUME(kw.object);
        $.CONSUME(StringLiteral, { LABEL: 'savedObjectId' });
      });
      $.CONSUME(Assign);
      $.SUBRULE($.listLiteral, { LABEL: 'value' });
      $.OPTION3({ GATE: () => $.leads(kw.visible), DEF: () => $.CONSUME(kw.visible, { LABEL: 'shown' }) });
      $.OPTION4({ GATE: () => $.leads(kw.at), DEF: () => {
        $.CONSUME(kw.at);
        $.SUBRULE($.posExpr, { LABEL: 'atX' });
        $.SUBRULE2($.posExpr, { LABEL: 'atY' });
      } });
      $.OPTION5({ GATE: () => $.leads(kw.size), DEF: () => {
        $.CONSUME(kw.size);
        $.SUBRULE3($.posExpr, { LABEL: 'sizeW' });
        $.SUBRULE4($.posExpr, { LABEL: 'sizeH' });
      } });
      $.OPTION6({ GATE: () => $.sameLine() && $.leads(kw.order), DEF: () => {
        $.CONSUME(kw.order);
        $.CONSUME(NumberLiteral, { LABEL: 'order' });
      } });
    });

    $.RULE('eventHandler', () => {
      $.CONSUME(kw.when);
      $.OR([
        {
          ALT: () => {
            $.CONSUME(kw.scene, { LABEL: 'sceneStart' });
            $.CONSUME(kw.start);
          },
        },
        { ALT: () => $.CONSUME2(kw.start, { LABEL: 'start' }) },
        {
          ALT: () => {
            $.CONSUME(kw.key, { LABEL: 'key' });
            $.CONSUME(StringLiteral, { LABEL: 'keyName' });
            $.OPTION(() => $.CONSUME(kw.up, { LABEL: 'up' }));
          },
        },
        {
          ALT: () => {
            $.CONSUME(kw.stage, { LABEL: 'stage' });
            $.CONSUME(kw.click);
            $.OPTION2(() => $.CONSUME2(kw.up, { LABEL: 'up' }));
          },
        },
        {
          ALT: () => {
            $.CONSUME2(kw.click, { LABEL: 'click' });
            $.OPTION3(() => $.CONSUME3(kw.up, { LABEL: 'up' }));
          },
        },
        {
          ALT: () => {
            $.CONSUME(kw.signal, { LABEL: 'signal' });
            $.CONSUME2(StringLiteral, { LABEL: 'signalName' });
          },
        },
        { ALT: () => $.CONSUME(kw.cloned, { LABEL: 'cloned' }) },
      ]);
      $.SUBRULE($.blockOpen);
      $.SUBRULE($.block, { LABEL: 'body' });
      $.CONSUME(kw.end);
    });

    $.RULE('blockOpen', () => {
      $.OR([
        { ALT: () => $.CONSUME(Colon) },
        { ALT: () => $.CONSUME(kw.then) },
        { ALT: () => $.CONSUME(kw.do) },
      ]);
    });

    $.RULE('block', () => {
      $.MANY({
        GATE: () => $.startsStatement(),
        DEF: () => $.SUBRULE($.statement, { LABEL: 'statements' }),
      });
    });

    // Let command keywords become assignment targets when the following syntax permits it.
    $.RULE('statement', () => {
      $.OR({
        IGNORE_AMBIGUITIES: true,
        DEF: [
          { GATE: () => $.leads(kw.if), ALT: () => $.SUBRULE($.ifStatement) },
          { GATE: () => $.leads(kw.switch), ALT: () => $.SUBRULE($.switchStatement) },
          { GATE: () => $.leads(kw.repeat), ALT: () => $.SUBRULE($.repeatStatement) },
          { GATE: () => $.leads(kw.for), ALT: () => $.SUBRULE($.forStatement) },
          { GATE: () => $.leads(kw.while), ALT: () => $.SUBRULE($.whileStatement) },
          { GATE: () => $.leads(kw.until), ALT: () => $.SUBRULE($.untilStatement) },
          { GATE: () => $.leads(kw.forever), ALT: () => $.SUBRULE($.foreverStatement) },
          { GATE: () => $.leads(kw.wait), ALT: () => $.SUBRULE($.waitStatement) },
          { GATE: () => $.leads(kw.return), ALT: () => $.SUBRULE($.returnStatement) },
          { GATE: () => $.leadsAny(kw.break, kw.continue, kw.skip, kw.restart), ALT: () => $.SUBRULE($.flowStatement) },
          { GATE: () => $.leads(kw.stop), ALT: () => $.SUBRULE($.stopStatement) },
          { GATE: () => $.leads(kw.start), ALT: () => $.SUBRULE($.startStatement) },
          { GATE: () => $.leads(kw.reset), ALT: () => $.SUBRULE($.resetStatement) },
          { GATE: () => $.leads(kw.clear), ALT: () => $.SUBRULE($.clearStatement) },
          { GATE: () => $.leadsAny(kw.send, kw.call), ALT: () => $.SUBRULE($.signalStatement) },
          { GATE: () => $.leads(kw.clone), ALT: () => $.SUBRULE($.cloneStatement) },
          { GATE: () => $.leadsAny(kw.del, kw.kill), ALT: () => $.SUBRULE($.deleteStatement) },
          { GATE: () => $.leads(kw.jump), ALT: () => $.SUBRULE($.jumpStatement) },
          { GATE: () => $.leads(kw.forward), ALT: () => $.SUBRULE($.forwardStatement) },
          { GATE: () => $.leads(kw.bounce), ALT: () => $.SUBRULE($.bounceStatement) },
          { GATE: () => $.leads(kw.move), ALT: () => $.SUBRULE($.moveStatement) },
          { GATE: () => $.leads(kw.go), ALT: () => $.SUBRULE($.goStatement) },
          { GATE: () => $.leadsAny(kw.turn, kw.steer), ALT: () => $.SUBRULE($.turnStatement) },
          { GATE: () => $.leads(kw.look), ALT: () => $.SUBRULE($.lookStatement) },
          { GATE: () => $.leadsAny(kw.show, kw.hide), ALT: () => $.SUBRULE($.showHideStatement) },
          { GATE: () => $.leadsAny(kw.next, kw.prev), ALT: () => $.SUBRULE($.costumeStepStatement) },
          { GATE: () => $.leadsAny(kw.say, kw.think), ALT: () => $.SUBRULE($.sayStatement) },
          { GATE: () => $.leads(kw.flip), ALT: () => $.SUBRULE($.flipStatement) },
          { GATE: () => $.leads(kw.order), ALT: () => $.SUBRULE($.orderStatement) },
          { GATE: () => $.leadsAny(kw.write, kw.append, kw.prepend), ALT: () => $.SUBRULE($.textStatement) },
          { GATE: () => $.leads(kw.stamp), ALT: () => $.SUBRULE($.penStatement) },
          { GATE: () => $.leads(kw.play), ALT: () => $.SUBRULE($.soundStatement) },
          { GATE: () => $.leads(kw.read), ALT: () => $.SUBRULE($.readStatement) },
          { GATE: () => $.leads(kw.tts), ALT: () => $.SUBRULE($.ttsStatement) },
          { GATE: () => $.leads(kw.in), ALT: () => $.SUBRULE($.listAddStatement) },
          { GATE: () => $.leads(kw.remove), ALT: () => $.SUBRULE($.listRemoveStatement) },
          { GATE: () => $.leads(kw.ask), ALT: () => $.SUBRULE($.askStatement) },
          { GATE: () => $.leads(kw.save), ALT: () => $.SUBRULE($.saveStatement) },
          { GATE: () => $.leadsDecl(kw.var), ALT: () => $.SUBRULE($.varDecl) },
          { GATE: () => $.leadsDecl(kw.list), ALT: () => $.SUBRULE($.listDecl) },
          { GATE: () => $.LA(1).tokenTypeIdx === idx(AtPos), ALT: () => $.SUBRULE($.scriptPos) },
          { GATE: () => $.LA(1).tokenTypeIdx === idx(AtThread), ALT: () => $.SUBRULE($.rawThread) },
          { GATE: () => $.leadsRawBlock(), ALT: () => $.SUBRULE($.rawBlock) },
          { ALT: () => $.SUBRULE($.assignOrCall) },
        ],
      });
    });

    $.RULE('ifStatement', () => {
      $.CONSUME(kw.if);
      $.SUBRULE($.expr, { LABEL: 'test' });
      $.SUBRULE($.blockOpen);
      $.SUBRULE($.block, { LABEL: 'consequent' });
      $.OPTION(() => {
        $.CONSUME(kw.else);
        $.SUBRULE2($.blockOpen);
        $.SUBRULE2($.block, { LABEL: 'alternate' });
      });
      $.CONSUME(kw.end);
    });

    const loopRule = (name: string, keyword: TokenType) => $.RULE(name, () => {
      $.CONSUME(keyword);
      $.SUBRULE($.expr, { LABEL: 'test' });
      $.SUBRULE($.blockOpen);
      $.SUBRULE($.block, { LABEL: 'body' });
      $.CONSUME(kw.end);
    });
    $.RULE('switchStatement', () => {
      $.CONSUME(kw.switch);
      $.SUBRULE($.expr, { LABEL: 'value' });
      $.SUBRULE($.blockOpen);
      $.MANY(() => $.SUBRULE($.caseClause, { LABEL: 'cases' }));
      $.OPTION(() => {
        $.CONSUME(kw.default);
        $.SUBRULE2($.blockOpen);
        $.SUBRULE($.block, { LABEL: 'alternate' });
      });
      $.CONSUME(kw.end);
    });
    $.RULE('caseClause', () => {
      $.CONSUME(kw.case);
      $.AT_LEAST_ONE_SEP({ SEP: Comma, DEF: () => $.SUBRULE($.expr, { LABEL: 'values' }) });
      $.SUBRULE($.blockOpen);
      $.SUBRULE($.block, { LABEL: 'body' });
    });
    loopRule('repeatStatement', kw.repeat);
    loopRule('whileStatement', kw.while);
    loopRule('untilStatement', kw.until);

    $.RULE('forStatement', () => {
      $.CONSUME(kw.for);
      $.SUBRULE($.identifier, { LABEL: 'name' });
      $.CONSUME(kw.from);
      $.SUBRULE($.expr, { LABEL: 'from' });
      $.CONSUME(kw.to);
      $.SUBRULE2($.expr, { LABEL: 'to' });
      $.OPTION(() => {
        $.CONSUME(kw.step);
        $.SUBRULE($.signedNumber, { LABEL: 'step' });
      });
      $.SUBRULE($.blockOpen);
      $.SUBRULE($.block, { LABEL: 'body' });
      $.CONSUME(kw.end);
    });

    $.RULE('foreverStatement', () => {
      $.CONSUME(kw.forever);
      $.SUBRULE($.blockOpen);
      $.SUBRULE($.block, { LABEL: 'body' });
      $.CONSUME(kw.end);
    });

    $.RULE('waitStatement', () => {
      $.CONSUME(kw.wait);
      $.OPTION(() => $.CONSUME(kw.until, { LABEL: 'until' }));
      $.SUBRULE($.expr, { LABEL: 'value' });
    });

    $.RULE('flowStatement', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.break, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.continue, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.skip, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.restart, { LABEL: 'kind' }) },
      ]);
    });

    $.RULE('returnStatement', () => {
      $.CONSUME(kw.return);
      $.OPTION({
        GATE: () => $.sameLine() && $.startsExpr(),
        DEF: () => $.SUBRULE($.expr, { LABEL: 'value' }),
      });
    });

    $.RULE('stopStatement', () => {
      $.CONSUME(kw.stop);
      $.OPTION(() => {
        $.OR([
          {
            ALT: () => {
              $.CONSUME(kw.sound, { LABEL: 'sound' });
              $.OR2([
                { ALT: () => $.CONSUME(kw.this, { LABEL: 'target' }) },
                { ALT: () => $.CONSUME(kw.all, { LABEL: 'target' }) },
              ]);
            },
          },
          { ALT: () => $.CONSUME(kw.draw, { LABEL: 'what' }) },
          { ALT: () => $.CONSUME(kw.fill, { LABEL: 'what' }) },
          { ALT: () => $.CONSUME(kw.bgm, { LABEL: 'what' }) },
          { ALT: () => $.CONSUME(kw.timer, { LABEL: 'what' }) },
          { ALT: () => $.CONSUME(kw.project, { LABEL: 'what' }) },
          { ALT: () => $.CONSUME(kw.other, { LABEL: 'scope' }) },
          { ALT: () => $.CONSUME(kw.me, { LABEL: 'scope' }) },
          { ALT: () => $.CONSUME(kw.object, { LABEL: 'scope' }) },
          { ALT: () => $.CONSUME(kw.them, { LABEL: 'scope' }) },
          { ALT: () => $.CONSUME2(kw.all, { LABEL: 'scope' }) },
        ]);
      });
    });

    $.RULE('startStatement', () => {
      $.CONSUME(kw.start);
      $.OR([
        { ALT: () => $.CONSUME(kw.draw, { LABEL: 'what' }) },
        { ALT: () => $.CONSUME(kw.fill, { LABEL: 'what' }) },
        { ALT: () => $.CONSUME(kw.timer, { LABEL: 'what' }) },
      ]);
    });

    $.RULE('resetStatement', () => {
      $.CONSUME(kw.reset);
      $.OR([
        { ALT: () => $.CONSUME(kw.size, { LABEL: 'what' }) },
        { ALT: () => $.CONSUME(kw.timer, { LABEL: 'what' }) },
      ]);
    });

    $.RULE('clearStatement', () => {
      $.CONSUME(kw.clear);
      $.OR([
        { ALT: () => $.CONSUME(kw.effects, { LABEL: 'what' }) },
        { ALT: () => $.CONSUME(kw.bubble, { LABEL: 'what' }) },
        { ALT: () => $.CONSUME(kw.draw, { LABEL: 'what' }) },
        { ALT: () => $.CONSUME(kw.text, { LABEL: 'what' }) },
      ]);
    });

    $.RULE('signalStatement', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.send, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.call, { LABEL: 'kind' }) },
      ]);
      $.SUBRULE($.expr, { LABEL: 'signal' });
      // `now` is a plain name everywhere else.
      $.OPTION({
        GATE: () => $.sameLine() && $.LA(1).tokenTypeIdx === Identifier.tokenTypeIdx && $.LA(1).image === 'now',
        DEF: () => $.CONSUME(Identifier, { LABEL: 'now' }),
      });
    });

    // Keep clone arguments on the same line so bare clone cannot consume the next statement.
    $.RULE('cloneStatement', () => {
      $.CONSUME(kw.clone);
      $.OPTION({
        GATE: () => $.sameLine() && $.startsExpr(),
        DEF: () => $.SUBRULE($.expr, { LABEL: 'target' }),
      });
    });

    $.RULE('deleteStatement', () => {
      $.OR([
        {
          ALT: () => {
            $.CONSUME(kw.del);
            $.OR2([
              { ALT: () => $.CONSUME(kw.clones, { LABEL: 'all' }) },
              { ALT: () => $.CONSUME(kw.clone, { LABEL: 'one' }) },
            ]);
          },
        },
        { ALT: () => $.CONSUME(kw.kill, { LABEL: 'one' }) },
      ]);
    });

    $.RULE('jumpStatement', () => {
      $.CONSUME(kw.jump);
      // Relative scene keywords take precedence over variable names.
      $.OR({
        IGNORE_AMBIGUITIES: true,
        DEF: [
          { ALT: () => $.CONSUME(kw.next, { LABEL: 'where' }) },
          { ALT: () => $.CONSUME(kw.back, { LABEL: 'where' }) },
          { ALT: () => $.SUBRULE($.expr, { LABEL: 'target' }) },
        ],
      });
    });

    $.RULE('forwardStatement', () => {
      $.CONSUME(kw.forward);
      $.SUBRULE($.expr, { LABEL: 'distance' });
      $.OPTION(() => {
        $.CONSUME(kw.at);
        $.SUBRULE2($.expr, { LABEL: 'angle' });
      });
    });

    $.RULE('bounceStatement', () => $.CONSUME(kw.bounce));

    // Unary coordinates keep move 50 -30 as two arguments; parentheses allow arithmetic.
    $.RULE('moveStatement', () => {
      $.CONSUME(kw.move);
      $.SUBRULE($.pointArgs, { LABEL: 'point' });
    });

    $.RULE('pointArgs', () => {
      $.SUBRULE($.posExpr, { LABEL: 'x' });
      $.OR([
        { GATE: () => $.sameLine(), ALT: () => $.SUBRULE2($.posExpr, { LABEL: 'y' }) },
      ]);
      // An in on the next line starts its own list statement.
      $.OPTION({
        GATE: () => $.sameLine(),
        DEF: () => {
          $.CONSUME(kw.in);
          $.SUBRULE($.expr, { LABEL: 'duration' });
        },
      });
    });

    // Try the point form first so go 1 2 is a point and go a + b is a target.
    $.RULE('goStatement', () => {
      $.CONSUME(kw.go);
      $.OR({
        IGNORE_AMBIGUITIES: true,
        DEF: [
          {
            GATE: $.BACKTRACK($.pointArgs),
            ALT: () => $.SUBRULE($.pointArgs, { LABEL: 'point' }),
          },
          {
            ALT: () => {
              $.SUBRULE($.expr, { LABEL: 'target' });
              $.OPTION({
                GATE: () => $.sameLine(),
                DEF: () => {
                  $.CONSUME(kw.in);
                  $.SUBRULE2($.expr, { LABEL: 'duration' });
                },
              });
            },
          },
        ],
      });
    });

    $.RULE('turnStatement', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.turn, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.steer, { LABEL: 'kind' }) },
      ]);
      $.SUBRULE($.expr, { LABEL: 'angle' });
      $.OPTION({
        GATE: () => $.sameLine(),
        DEF: () => {
          $.CONSUME(kw.in);
          $.SUBRULE2($.expr, { LABEL: 'duration' });
        },
      });
    });

    $.RULE('lookStatement', () => {
      $.CONSUME(kw.look);
      $.SUBRULE($.expr, { LABEL: 'target' });
    });

    $.RULE('showHideStatement', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.show, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.hide, { LABEL: 'kind' }) },
      ]);
      $.OPTION({
        GATE: () => $.sameLine() && $.isIdentLike($.LA(1)),
        DEF: () => $.SUBRULE($.identifier, { LABEL: 'target' }),
      });
      $.OPTION2({
        GATE: () => $.sameLine(),
        DEF: () => $.OR2([
          {
            ALT: () => {
              $.CONSUME(kw.for);
              $.SUBRULE($.expr, { LABEL: 'seconds' });
            },
          },
          {
            ALT: () => {
              $.CONSUME(kw.chart);
              $.SUBRULE2($.expr, { LABEL: 'chart' });
            },
          },
        ]),
      });
    });

    $.RULE('costumeStepStatement', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.next, { LABEL: 'direction' }) },
        { ALT: () => $.CONSUME(kw.prev, { LABEL: 'direction' }) },
      ]);
      $.CONSUME(kw.costume);
    });

    $.RULE('sayStatement', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.say, { LABEL: 'kind' }) },
        { ALT: () => $.CONSUME(kw.think, { LABEL: 'kind' }) },
      ]);
      $.SUBRULE($.expr, { LABEL: 'message' });
      $.OPTION(() => {
        $.CONSUME(kw.for);
        $.SUBRULE2($.expr, { LABEL: 'duration' });
      });
    });

    $.RULE('flipStatement', () => {
      $.CONSUME(kw.flip);
      $.OR([
        { ALT: () => $.CONSUME(kw.x, { LABEL: 'axis' }) },
        { ALT: () => $.CONSUME(kw.y, { LABEL: 'axis' }) },
      ]);
    });

    $.RULE('orderStatement', () => {
      $.CONSUME(kw.order);
      $.OR([
        { ALT: () => $.CONSUME(kw.front, { LABEL: 'to' }) },
        { ALT: () => $.CONSUME(kw.back, { LABEL: 'to' }) },
        { ALT: () => $.CONSUME(kw.first, { LABEL: 'to' }) },
        { ALT: () => $.CONSUME(kw.last, { LABEL: 'to' }) },
      ]);
    });

    $.RULE('textStatement', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.write, { LABEL: 'mode' }) },
        { ALT: () => $.CONSUME(kw.append, { LABEL: 'mode' }) },
        { ALT: () => $.CONSUME(kw.prepend, { LABEL: 'mode' }) },
      ]);
      $.SUBRULE($.expr, { LABEL: 'value' });
    });

    $.RULE('penStatement', () => $.CONSUME(kw.stamp));

    $.RULE('soundStatement', () => {
      $.CONSUME(kw.play);
      $.OR([
        {
          ALT: () => {
            $.CONSUME(kw.sound, { LABEL: 'sound' });
            $.SUBRULE($.expr, { LABEL: 'name' });
            $.OPTION(() => {
              $.OR2([
                {
                  ALT: () => {
                    $.CONSUME(kw.for);
                    $.SUBRULE2($.expr, { LABEL: 'duration' });
                  },
                },
                {
                  ALT: () => {
                    $.CONSUME(kw.from);
                    $.SUBRULE3($.expr, { LABEL: 'from' });
                    $.CONSUME(kw.to);
                    $.SUBRULE4($.expr, { LABEL: 'to' });
                  },
                },
              ]);
            });
            $.OPTION2(() => {
              $.CONSUME(kw.and);
              $.CONSUME(kw.wait, { LABEL: 'wait' });
            });
          },
        },
        {
          ALT: () => {
            $.CONSUME(kw.bgm, { LABEL: 'bgm' });
            $.SUBRULE5($.expr, { LABEL: 'name' });
          },
        },
      ]);
    });

    $.RULE('readStatement', () => {
      $.CONSUME(kw.read);
      $.SUBRULE($.expr, { LABEL: 'value' });
      $.OPTION(() => {
        $.CONSUME(kw.and);
        $.CONSUME(kw.wait, { LABEL: 'wait' });
      });
    });

    $.RULE('ttsStatement', () => {
      $.CONSUME(kw.tts);
      $.CONSUME(kw.voice);
      $.CONSUME(StringLiteral, { LABEL: 'voice' });
      $.CONSUME(kw.speed);
      $.CONSUME2(StringLiteral, { LABEL: 'speed' });
      $.CONSUME(kw.pitch);
      $.CONSUME3(StringLiteral, { LABEL: 'pitch' });
    });

    $.RULE('listAddStatement', () => {
      $.CONSUME(kw.in);
      $.SUBRULE($.identifier, { LABEL: 'list' });
      $.OR([
        {
          GATE: () => $.leadsAny(kw.add) && $.LA(2).tokenTypeIdx !== idx(kw.row)
            && $.LA(2).tokenTypeIdx !== idx(kw.column),
          ALT: () => {
            $.CONSUME(kw.add, { LABEL: 'add' });
            $.SUBRULE($.expr, { LABEL: 'value' });
          },
        },
        {
          GATE: () => $.LA(1).tokenTypeIdx === idx(kw.insert)
            && $.LA(2).tokenTypeIdx !== idx(kw.row) && $.LA(2).tokenTypeIdx !== idx(kw.column),
          ALT: () => {
            $.CONSUME(kw.insert, { LABEL: 'insert' });
            $.SUBRULE2($.expr, { LABEL: 'value' });
            $.CONSUME(kw.at);
            $.SUBRULE3($.expr, { LABEL: 'index' });
          },
        },
        {
          ALT: () => {
            $.OR2([
              { ALT: () => $.CONSUME2(kw.add, { LABEL: 'addLine' }) },
              { ALT: () => $.CONSUME2(kw.insert, { LABEL: 'insertLine' }) },
            ]);
            $.SUBRULE($.tableLine, { LABEL: 'line' });
            $.OPTION(() => {
              $.CONSUME2(kw.at);
              $.SUBRULE4($.expr, { LABEL: 'index' });
            });
          },
        },
      ]);
    });

    $.RULE('tableLine', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.row, { LABEL: 'row' }) },
        { ALT: () => $.CONSUME(kw.column, { LABEL: 'column' }) },
      ]);
    });

    $.RULE('listRemoveStatement', () => {
      $.CONSUME(kw.remove);
      $.SUBRULE($.identifier, { LABEL: 'list' });
      $.OR([
        {
          ALT: () => {
            $.CONSUME(LSquare);
            $.SUBRULE($.expr, { LABEL: 'index' });
            $.CONSUME(RSquare);
          },
        },
        {
          ALT: () => {
            $.SUBRULE($.tableLine, { LABEL: 'line' });
            $.SUBRULE2($.expr, { LABEL: 'index' });
          },
        },
      ]);
    });

    $.RULE('askStatement', () => {
      $.CONSUME(kw.ask);
      $.SUBRULE($.expr, { LABEL: 'question' });
    });

    // Save async takes precedence over a table named async.
    $.RULE('saveStatement', () => {
      $.CONSUME(kw.save);
      $.OPTION({
        GATE: () => $.sameLine() && $.isIdentLike($.LA(1)),
        DEF: () => $.OR({
          IGNORE_AMBIGUITIES: true,
          DEF: [
            { ALT: () => $.CONSUME(kw.async, { LABEL: 'async' }) },
            { ALT: () => $.SUBRULE($.identifier, { LABEL: 'table' }) },
          ],
        }),
      });
    });

    $.RULE('assignOrCall', () => {
      $.OR({
        IGNORE_AMBIGUITIES: true,
        DEF: [
          {
            GATE: () => $.LA(2).tokenTypeIdx === idx(LParen),
            ALT: () => $.SUBRULE($.callExpr, { LABEL: 'call' }),
          },
          {
            ALT: () => {
              $.SUBRULE($.lvalue, { LABEL: 'target' });
              $.SUBRULE($.assignOperator, { LABEL: 'operator' });
              $.SUBRULE($.expr, { LABEL: 'value' });
            },
          },
        ],
      });
    });

    $.RULE('lvalue', () => {
      $.SUBRULE($.identifier, { LABEL: 'name' });
      $.OPTION(() => {
        $.CONSUME(LSquare);
        $.SUBRULE($.expr, { LABEL: 'index' });
        $.OPTION2(() => {
          $.CONSUME(Comma);
          $.SUBRULE2($.expr, { LABEL: 'column' });
        });
        $.CONSUME(RSquare);
      });
    });

    $.RULE('assignOperator', () => {
      $.OR(ASSIGN_OPERATORS.map((token) => ({ ALT: () => $.CONSUME(token) })));
    });

    $.RULE('expr', () => $.SUBRULE($.orExpr));

    $.RULE('orExpr', () => {
      $.SUBRULE($.andExpr, { LABEL: 'operands' });
      $.MANY(() => {
        $.CONSUME(kw.or, { LABEL: 'operators' });
        $.SUBRULE2($.andExpr, { LABEL: 'operands' });
      });
    });

    $.RULE('andExpr', () => {
      $.SUBRULE($.notExpr, { LABEL: 'operands' });
      // Treat and as an operator only when an operand follows; otherwise it ends a sound command.
      $.MANY({
        GATE: () => $.LA(1).tokenTypeIdx === idx(kw.and) && $.startsExprAt(2),
        DEF: () => {
          $.CONSUME(kw.and, { LABEL: 'operators' });
          $.SUBRULE2($.notExpr, { LABEL: 'operands' });
        },
      });
    });

    $.RULE('notExpr', () => {
      $.MANY(() => $.CONSUME(kw.not, { LABEL: 'operators' }));
      $.SUBRULE($.compareExpr, { LABEL: 'operand' });
    });

    $.RULE('compareExpr', () => {
      $.SUBRULE($.addExpr, { LABEL: 'operands' });
      $.MANY(() => {
        $.OR([
          { ALT: () => $.CONSUME(Eq, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Ne, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Le, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Ge, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Lt, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Gt, { LABEL: 'operators' }) },
        ]);
        $.SUBRULE2($.addExpr, { LABEL: 'operands' });
      });
    });

    $.RULE('addExpr', () => {
      $.SUBRULE($.mulExpr, { LABEL: 'operands' });
      $.MANY(() => {
        $.OR([
          { ALT: () => $.CONSUME(Plus, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Minus, { LABEL: 'operators' }) },
        ]);
        $.SUBRULE2($.mulExpr, { LABEL: 'operands' });
      });
    });

    $.RULE('mulExpr', () => {
      $.SUBRULE($.powExpr, { LABEL: 'operands' });
      $.MANY(() => {
        $.OR([
          { ALT: () => $.CONSUME(IntDiv, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Star, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Slash, { LABEL: 'operators' }) },
          { ALT: () => $.CONSUME(Percent, { LABEL: 'operators' }) },
        ]);
        $.SUBRULE2($.powExpr, { LABEL: 'operands' });
      });
    });

    // Powers associate to the right: 2 ** 3 ** 2 means 2 ** (3 ** 2).
    $.RULE('powExpr', () => {
      $.SUBRULE($.unaryExpr, { LABEL: 'base' });
      $.OPTION(() => {
        $.CONSUME(Pow);
        $.SUBRULE($.powExpr, { LABEL: 'exponent' });
      });
    });

    $.RULE('unaryExpr', () => {
      $.MANY(() => $.CONSUME(Minus, { LABEL: 'operators' }));
      $.SUBRULE($.primaryExpr, { LABEL: 'operand' });
    });

    $.RULE('posExpr', () => $.SUBRULE($.unaryExpr));

    $.RULE('primaryExpr', () => {
      $.SUBRULE($.primaryAtom, { LABEL: 'operand' });
      $.MANY(() => $.SUBRULE($.indexSuffix, { LABEL: 'suffix' }));
    });

    $.RULE('primaryAtom', () => {
      $.OR({
        IGNORE_AMBIGUITIES: true,
        DEF: [
          {
            ALT: () => {
              $.CONSUME(LParen);
              $.SUBRULE($.expr, { LABEL: 'inner' });
              $.CONSUME(RParen);
            },
          },
          {
            GATE: () => $.LA(2).tokenTypeIdx === idx(LParen),
            ALT: () => $.SUBRULE($.callExpr, { LABEL: 'call' }),
          },
          { GATE: () => $.leadsRawBlock(), ALT: () => $.SUBRULE($.rawBlock, { LABEL: 'raw' }) },
          { ALT: () => $.SUBRULE($.rawField, { LABEL: 'rawField' }) },
          { ALT: () => $.CONSUME(NumberLiteral, { LABEL: 'number' }) },
          { ALT: () => $.CONSUME(StringLiteral, { LABEL: 'string' }) },
          { ALT: () => $.SUBRULE($.booleanLiteral, { LABEL: 'boolean' }) },
          { ALT: () => $.CONSUME(ColorLiteral, { LABEL: 'color' }) },
          { ALT: () => $.CONSUME(kw.transparent, { LABEL: 'transparent' }) },
          { ALT: () => $.SUBRULE($.identifier, { LABEL: 'name' }) },
        ],
      });
    });

    // A line break prevents an opening parenthesis from calling the preceding name.
    $.RULE('callExpr', () => {
      $.SUBRULE($.identifier, { LABEL: 'callee' });
      $.CONSUME(LParen);
      $.MANY_SEP({ SEP: Comma, DEF: () => $.SUBRULE($.expr, { LABEL: 'args' }) });
      $.CONSUME(RParen);
    });

    $.RULE('indexSuffix', () => {
      $.CONSUME(LSquare);
      $.SUBRULE($.expr, { LABEL: 'index' });
      $.OPTION(() => {
        $.CONSUME(Comma);
        $.SUBRULE2($.expr, { LABEL: 'column' });
      });
      $.CONSUME(RSquare);
    });

    $.RULE('listLiteral', () => {
      $.CONSUME(LSquare);
      $.MANY_SEP({ SEP: Comma, DEF: () => $.SUBRULE($.expr, { LABEL: 'elements' }) });
      $.CONSUME(RSquare);
    });

    // `@entry.type(args) @backup(args) @meta '{...}' {first list} {second list}`: any block in any slot.
    $.RULE('rawBlock', () => {
      $.OR([
        { ALT: () => $.CONSUME(RawBlockHead, { LABEL: 'head' }) },
        {
          ALT: () => {
            $.CONSUME(RawBlockQuoted, { LABEL: 'quotedHead' });
            $.CONSUME(StringLiteral, { LABEL: 'quotedType' });
          },
        },
      ]);
      $.CONSUME(LParen);
      $.MANY_SEP({ SEP: Comma, DEF: () => $.SUBRULE($.expr, { LABEL: 'args' }) });
      $.CONSUME(RParen);
      $.OPTION2(() => {
        $.CONSUME(AtBackup);
        $.CONSUME2(LParen);
        $.MANY_SEP2({ SEP: Comma, DEF: () => $.SUBRULE2($.expr, { LABEL: 'backup' }) });
        $.CONSUME2(RParen);
      });
      $.OPTION(() => {
        $.CONSUME(AtMeta);
        $.CONSUME(RawString, { LABEL: 'meta' });
      });
      $.MANY(() => {
        $.CONSUME(LBrace);
        $.SUBRULE($.rawList, { LABEL: 'lists' });
        $.CONSUME(RBrace);
      });
    });

    $.RULE('rawList', () => {
      $.OR([
        { GATE: () => $.LA(1).tokenTypeIdx === idx(AtNull), ALT: () => $.CONSUME(AtNull, { LABEL: 'nullList' }) },
        { ALT: () => $.SUBRULE($.block, { LABEL: 'body' }) },
      ]);
    });

    // A whole thread, headed by any block: `@thread {first second ...}`.
    $.RULE('rawThread', () => {
      $.CONSUME(AtThread);
      $.CONSUME(LBrace);
      $.SUBRULE($.block, { LABEL: 'body' });
      $.CONSUME(RBrace);
    });

    // `@at x y` places the next script at that workspace position.
    $.RULE('scriptPos', () => {
      $.CONSUME(AtPos);
      $.SUBRULE($.signedNumber, { LABEL: 'x' });
      $.SUBRULE2($.signedNumber, { LABEL: 'y' });
    });

    // Raw parameter values that are not blocks.
    $.RULE('rawField', () => {
      $.OR([
        { ALT: () => $.CONSUME(RawString, { LABEL: 'text' }) },
        { ALT: () => $.CONSUME(AtNull, { LABEL: 'null' }) },
        {
          ALT: () => {
            $.CONSUME(AtField);
            $.CONSUME(LParen);
            $.OR2([
              { ALT: () => $.SUBRULE($.signedNumber, { LABEL: 'number' }) },
              { ALT: () => $.SUBRULE($.booleanLiteral, { LABEL: 'boolean' }) },
            ]);
            $.CONSUME(RParen);
          },
        },
        {
          ALT: () => {
            $.CONSUME(AtJson);
            $.CONSUME2(LParen);
            $.CONSUME2(RawString, { LABEL: 'json' });
            $.CONSUME2(RParen);
          },
        },
      ]);
    });

    $.RULE('identifier', () => $.CONSUME(IdentLike, { LABEL: 'name' }));

    $.RULE('booleanLiteral', () => {
      $.OR([
        { ALT: () => $.CONSUME(kw.true, { LABEL: 'value' }) },
        { ALT: () => $.CONSUME(kw.false, { LABEL: 'value' }) },
      ]);
    });

    // A signed literal requires an attached sign; - 5 is subtraction.
    $.RULE('signedNumber', () => {
      $.OPTION({
        GATE: () => {
          const sign = $.LA(1);
          const number = $.LA(2);
          return sign.tokenTypeIdx === idx(Minus)
            && number.tokenTypeIdx === idx(NumberLiteral)
            && number.startOffset === sign.endOffset! + 1;
        },
        DEF: () => $.CONSUME(Minus, { LABEL: 'sign' }),
      });
      $.CONSUME(NumberLiteral, { LABEL: 'number' });
    });

    this.performSelfAnalysis();
  }

  sameLine() {
    return this.LA(1).startLine === this.LA(0).endLine;
  }

  isIdentLike(token: IToken) {
    return token.tokenType?.CATEGORIES?.includes(IdentLike) ?? false;
  }

  startsExprAt(offset: number) {
    const token = this.LA(offset);
    return EXPR_STARTERS.has(token.tokenTypeIdx) || this.isIdentLike(token);
  }

  startsExpr() {
    return this.startsExprAt(1);
  }

  // Standalone commands commit before assignment; other keywords can be variable names.
  leads(tokenType: TokenType) {
    const token = this.LA(1);
    if (token.tokenTypeIdx !== tokenType.tokenTypeIdx) return false;
    if (STANDALONE_LEADERS.has(token.tokenTypeIdx)) return true;
    const next = this.LA(2);
    return !(ASSIGN_OPERATOR_IDS.has(next.tokenTypeIdx) || next.tokenTypeIdx === idx(LSquare));
  }

  leadsAny(...tokenTypes: TokenType[]) {
    return tokenTypes.some((tokenType) => this.leads(tokenType));
  }

  // Storage prefixes remain names unless a declaration keyword follows.
  leadsDecl(tokenType: TokenType) {
    if (this.leads(tokenType)) return true;
    const token = this.LA(1);
    const scope = [kw.shared, kw.realtime, kw.store].some(
      (prefix) => token.tokenTypeIdx === idx(prefix),
    );
    if (!scope) return false;
    return this.LA(2).tokenTypeIdx === idx(tokenType);
  }

  atBlockEnd() {
    const token = this.LA(1);
    return token.tokenTypeIdx === idx(kw.end) || token.tokenTypeIdx === idx(EOF);
  }

  leadsRawBlock() {
    const type = this.LA(1).tokenTypeIdx;
    return type === idx(RawBlockHead) || type === idx(RawBlockQuoted);
  }

  startsTopLevelItem() {
    const token = this.LA(1);
    if (token.tokenTypeIdx === idx(EOF)) return false;
    if (token.tokenTypeIdx === idx(AtPos)) return true;
    return [kw.project, kw.scene, kw.object, kw.text, kw.function, kw.useobject,
      kw.usetext, kw.use, kw.var, kw.list, kw.shared, kw.realtime, kw.store, kw.table, kw.signal]
      .some((type) => token.tokenTypeIdx === idx(type));
  }

  // Require assignment, indexing, or a call after ordinary names so else can end a block.
  startsStatement() {
    const token = this.LA(1);
    if (token.tokenTypeIdx === idx(EOF)) return false;
    if (STATEMENT_LEADERS.has(token.tokenTypeIdx) || RAW_LEADERS.has(token.tokenTypeIdx)) return true;
    if (!this.isIdentLike(token)) return false;
    const next = this.LA(2);
    return ASSIGN_OPERATOR_IDS.has(next.tokenTypeIdx)
      || next.tokenTypeIdx === idx(LSquare)
      || next.tokenTypeIdx === idx(LParen);
  }
}

export const parser = new EntropyParser();
