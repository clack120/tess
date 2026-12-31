import { EOF } from 'chevrotain';
import type { CstNode, IRecognitionException, IToken } from 'chevrotain';
import { explainCharacter, explainSyntax, startsGoodLine } from './explain.ts';
import type { Explanation } from './explain.ts';
import { codeFrame } from './frame.ts';
import { tokenize } from './tokens.ts';
import { parser } from './parser.ts';
import { toAst } from './visitor.ts';
import type { ParseRoot } from '../ast.ts';

export type StartRule = 'Program' | 'SceneFragment' | 'ObjectFragment' | 'Statement' | 'Expr';

export interface ParseFailure extends Explanation {
  detail: string | null;
}

const START_RULES: Record<string, string> = {
  Program: 'program',
  SceneFragment: 'sceneFragment',
  ObjectFragment: 'objectFragment',
  Statement: 'statement',
  Expr: 'expr',
};

function ruleFor(startRule: StartRule | undefined): string {
  const rule = START_RULES[startRule ?? 'Program'];
  if (!rule) throw new Error(`알 수 없는 시작 규칙입니다: ${startRule}`);
  return rule;
}

function frame(source: string, offset: number, message: string): string {
  const upto = source.slice(0, offset);
  const line = upto.split('\n').length;
  const column = offset - (upto.lastIndexOf('\n') + 1) + 1;
  return codeFrame(source, line, column, message);
}

// Recovery reports what follows from one mistake again; the first report of each line is the useful one.
function failures(source: string, found: Explanation[]): ParseFailure[] {
  const lines = new Set<number>();
  return found.sort((a, b) => a.offset - b.offset).filter(({ offset }) => {
    const line = source.lastIndexOf('\n', offset - 1);
    return !lines.has(line) && lines.add(line);
  }).map((item) => ({ ...item, detail: frame(source, item.offset, item.message) }));
}

export function parseSource(
  source: string,
  options: { startRule?: StartRule } = {},
): { ok: boolean; ast: ParseRoot | null; errors: ParseFailure[] } {
  const rule = ruleFor(options.startRule);
  const { tokens, errors: lexErrors } = tokenize(source);

  if (lexErrors.length > 0) {
    return { ok: false, ast: null, errors: failures(source, lexErrors.map((error) => explainCharacter(source, error))) };
  }

  parser.input = tokens;
  const cst = (parser as unknown as Record<string, () => CstNode>)[rule]!();

  if (parser.errors.length > 0) {
    return { ok: false, ast: null, errors: failures(source, parser.errors
      .filter((error, index) => index === 0 || !startsGoodLine(tokens, error.token))
      .map((error) => explainSyntax(source, tokens, error, error.message))) };
  }

  // Reject leftover tokens even if the selected rule matched a prefix.
  const next = (parser as unknown as { LA(n: number): IToken }).LA(1);
  if (next.tokenTypeIdx !== EOF.tokenTypeIdx) {
    const error = { token: next, context: { ruleStack: [] } } as unknown as IRecognitionException;
    return { ok: false, ast: null, errors: failures(source, [explainSyntax(source, tokens, error, '')]) };
  }

  return { ok: true, ast: toAst(cst, source.length), errors: [] };
}

export function checkSource(source: string, startRule?: StartRule): boolean {
  return parseSource(source, { startRule }).ok;
}
