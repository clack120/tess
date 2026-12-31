import { EOF } from 'chevrotain';
import type { ILexingError, IRecognitionException, IToken } from 'chevrotain';
import { STATEMENT_KEYWORDS } from './tokens.ts';

// Says what to correct, at the place to correct it. The parser only notices a mistake at the first
// token that cannot follow, which is often on a later line than the mistake itself.

export interface Explanation {
  offset: number;
  endOffset: number;
  message: string;
  help?: string;
}

const CLOSERS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const EVENTS = ['start', 'click', 'stage click', 'key', 'signal', 'cloned', 'scene start'];
const VALUE_RULES = /Expr$|^expr$|^primaryAtom$|^signedNumber$|^pointArgs$/;
const BLOCK_ENDERS = new Set(['do', 'then', ':']);
// These start a new part, so an open block before them was meant to be closed.
const DECLARATIONS = new Set(['when', 'function', 'object', 'text', 'scene', 'use', 'useobject', 'usetext']);

const ASSIGNMENTS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=']);
const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;

const isEnd = (token: IToken | undefined): token is undefined => !token || token.tokenTypeIdx === EOF.tokenTypeIdx;
const endOf = (token: IToken) => token.startOffset + token.image.length;
const at = (token: IToken, message: string, help?: string): Explanation => ({
  offset: token.startOffset, endOffset: endOf(token), message, ...(help && { help }),
});
const after = (token: IToken, message: string, help?: string): Explanation => ({
  offset: endOf(token), endOffset: endOf(token), message, ...(help && { help }),
});

function distance(a: string, b: string): number {
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j]!, before[j - 2]! + 1);
    }
    before = row;
    row = next;
  }
  return row[b.length]!;
}

function closest(word: string, words: Iterable<string>): string | undefined {
  let best: string | undefined;
  let least = word.length > 4 ? 3 : word.length > 3 ? 2 : 1;
  for (const candidate of words) {
    const cost = distance(word, candidate);
    if (cost < least) { least = cost; best = candidate; }
  }
  return best;
}

function openBracket(tokens: IToken[]): IToken | undefined {
  const open: IToken[] = [];
  for (const token of tokens) {
    if (token.image in CLOSERS) open.push(token);
    else if (open.length && token.image === CLOSERS[open.at(-1)!.image]) open.pop();
  }
  return open.at(-1);
}

// Blocks have no closing keyword of their own, so the indentation tells which one was left open.
function openBlock(tokens: IToken[]): IToken | undefined {
  const open: IToken[] = [];
  let skipped: IToken | undefined;
  tokens.forEach((token, index) => {
    const first = index === 0 || tokens[index - 1]!.endLine! < token.startLine!;
    const last = index === tokens.length - 1 || tokens[index + 1]!.startLine! > token.endLine!;
    if (first && token.image === 'end') {
      while (open.length > 1 && open.at(-1)!.startColumn! > token.startColumn!) skipped = open.pop();
      open.pop();
    }
    if (!last || !BLOCK_ENDERS.has(token.image)) return;
    let start = index;
    while (start > 0 && tokens[start - 1]!.endLine! === token.startLine!) start -= 1;
    if (tokens[start]!.image !== 'else' && tokens[start]!.image !== 'case') open.push(tokens[start]!);
  });
  return skipped ?? open.at(-1);
}

function unknownCommand(token: IToken, next: IToken | undefined): Explanation {
  if (ASSIGNMENTS.has(token.image)) return at(token, `${token.image} 앞에 변수 이름이 빠졌습니다.`);
  if (/^["'\d]/.test(token.image)) return at(token, `값만 있고 명령이 없습니다: ${token.image}`, `변수에 넣으려면 이름 = ${token.image} 처럼 쓰세요.`);
  const near = closest(token.image, [...STATEMENT_KEYWORDS, 'when', 'end', 'function', 'else']);
  const alone = isEnd(next) || next.startLine! > token.endLine!;
  const help = near ? `혹시 ${near} 인가요?` : alone ? `함수를 부르려면 ${token.image}()처럼 괄호를 붙이세요.` : undefined;
  return at(token, `모르는 명령입니다: ${token.image}`, help);
}

// Recovery can stop at a line that is fine by itself. Only the first mistake is certain then.
export function startsGoodLine(tokens: IToken[], token: IToken): boolean {
  const index = tokens.indexOf(token);
  const next = tokens[index + 1];
  if (index < 1 || !next || tokens[index - 1]!.endLine! >= token.startLine! || next.startLine! > token.endLine!) return false;
  return NAME.test(token.image) && !STATEMENT_KEYWORDS.has(token.image) && (ASSIGNMENTS.has(next.image) || next.image === '(' || next.image === '[');
}

// `expected` is the label of the one token that could follow, when there is only one.
export function explainSyntax(source: string, tokens: IToken[], error: IRecognitionException, expected: string): Explanation {
  const found = isEnd(error.token) || Number.isNaN(error.token.startOffset) ? undefined : error.token;
  const index = found ? tokens.indexOf(found) : tokens.length;
  const before = tokens.slice(0, index);
  const previous = before.at(-1);
  if (!previous) {
    return found ? unknownCommand(found, tokens[index + 1])
      : { offset: source.length, endOffset: source.length, message: '코드가 비어 있습니다.' };
  }
  const rule = error.context.ruleStack.at(-1)?.replace(/_~.*$/, '') ?? '';
  const newLine = !found || found.startLine! > previous.endLine!;
  const line = before.filter((token) => token.startLine === previous.startLine);

  const bracket = openBracket(before);
  if (bracket && (newLine || (found.image !== CLOSERS[bracket.image] && Object.values(CLOSERS).includes(found.image)))) {
    return at(bracket, `괄호를 닫지 않았습니다. ${CLOSERS[bracket.image]} 가 빠졌습니다.`);
  }
  if (found && !bracket && Object.values(CLOSERS).includes(found.image)) {
    return at(found, `짝이 없는 괄호입니다: ${found.image}`, '지우거나 앞에 여는 괄호를 쓰세요.');
  }
  // `a =` without a value takes the name on the next line for it, and stops at that line's `=`.
  const beforeLine = before.at(-2);
  if (found && !newLine && beforeLine && line.length === 1 && ASSIGNMENTS.has(found.image)
    && NAME.test(previous.image) && !STATEMENT_KEYWORDS.has(previous.image)) {
    return after(beforeLine, '줄 끝에 값이 빠졌습니다.');
  }
  if (found?.image === '=' && ['if', 'while', 'until', 'else', 'wait'].includes(line[0]?.image ?? '')) {
    return at(found, '비교할 때는 = 대신 == 를 씁니다.');
  }
  if (rule === 'blockOpen') {
    const missing = ['if', 'else'].includes(line[0]?.image ?? '') ? 'then 이' : 'do 가';
    const place = newLine ? after(previous, '') : at(found, '');
    return { ...place, message: newLine ? `줄 끝에 ${missing} 빠졌습니다.` : `${found.image} 앞에 ${missing} 빠졌습니다.` };
  }
  if (expected === "'end'" && (!found || DECLARATIONS.has(found.image))) {
    const block = openBlock(before);
    return block ? at(block, '이 블록을 닫는 end 가 없습니다.') : after(previous, '블록을 닫는 end 가 없습니다.');
  }
  if (!found) {
    return after(previous, expected ? `코드가 여기서 끝났습니다. ${expected.replaceAll("'", '')} 자리입니다.` : '코드가 끝까지 쓰이지 않았습니다.');
  }
  if (found.image === 'end' && newLine && !expected && !VALUE_RULES.test(rule)) {
    return at(found, '짝이 없는 end 입니다.', '앞에서 블록이 모두 닫혔습니다. 지우거나 위의 end 를 확인하세요.');
  }
  if (rule === 'eventHandler' && previous.image === 'when') {
    return at(found, `when 뒤에 쓸 수 없는 말입니다: ${found.image}`, `${EVENTS.join(', ')} 가운데 하나를 쓰세요.`);
  }
  if (VALUE_RULES.test(rule)) {
    return newLine ? after(previous, '줄 끝에 값이 빠졌습니다.') : at(found, `${found.image} 앞에 값이 빠졌습니다.`);
  }
  if (newLine && (!expected || expected === "'end'")) {
    return STATEMENT_KEYWORDS.has(found.image) || DECLARATIONS.has(found.image)
      ? at(found, `${found.image} 뒤에 올 내용이 빠졌거나 순서가 다릅니다.`)
      : unknownCommand(found, tokens[index + 1]);
  }
  if (expected) {
    const label = expected.replaceAll("'", '');
    return newLine ? after(previous, `줄 끝에 빠진 것이 있습니다: ${label}`)
      : at(found, `${found.image} 자리에는 다른 것이 와야 합니다: ${label}`);
  }
  return at(found, `여기에 쓸 수 없는 말입니다: ${found.image}`);
}

export function explainCharacter(source: string, error: ILexingError): Explanation {
  const character = source[error.offset] ?? '';
  const place = { offset: error.offset, endOffset: error.offset + Math.max(1, error.length) };
  if (character === '"' || character === "'") return { ...place, message: '따옴표를 닫지 않았습니다.' };
  return {
    ...place,
    message: `읽을 수 없는 글자입니다: ${character}`,
    ...(character === ';' && { help: '줄 끝에 ; 를 쓰지 않습니다.' }),
  };
}
