import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAMED_COLORS } from '@entropy/core';
import {
  BUILTIN_FUNCTIONS, STATE_VALUES, commandWords, constantWords, declarationWords,
  controlWords, eventWords, modifierWords, operatorWords, propertyWords, storageWords,
} from '../syntax.ts';

const root = fileURLToPath(new URL('.', import.meta.url));
const grammar = join(root, 'tree-sitter-entropy');
const output = join(root, 'dist');
const configured = process.env.TREE_SITTER;
const cli = configured && /[/\\]/.test(configured) ? resolve(configured) : configured ?? 'tree-sitter';
const work = mkdtempSync(join(tmpdir(), 'entropy-zed-'));

const group = (words: Iterable<string>, capture: string) =>
  `((identifier) @${capture}\n  (#any-of? @${capture} ${Array.from(words, word => JSON.stringify(word)).join(' ')}))`;

function highlights(): string {
  return [
    '(comment) @comment',
    '(string) @string',
    '(number) @number',
    '(color) @constant',
    '(operator) @operator',
    '["(" ")" "[" "]"] @punctuation.bracket',
    '["," "?"] @punctuation.delimiter',
    '[":" "then" "do" "end"] @keyword',
    '["if" "else" "switch" "case" "default" "for" "while" "until" "repeat" "forever"] @keyword',
    '["project" "scene" "object" "text" "table" "function" "var" "list"] @keyword',
    '"when" @keyword',
    '(event) @keyword',
    '(storage_modifier) @keyword',
    '(declaration_block "function" name: (identifier) @function)',
    '(declaration_block "table" name: (identifier) @type)',
    '(parameter name: (identifier) @variable.parameter)',
    '(variable_declaration name: (identifier) @variable)',
    `((call function: (identifier) @function.builtin)\n  (#any-of? @function.builtin ${Array.from(BUILTIN_FUNCTIONS, word => JSON.stringify(word)).join(' ')}))`,
    '(call function: (identifier) @function)',
    group(STATE_VALUES, 'variable.special'),
    group(propertyWords, 'property'),
    group(constantWords, 'constant'),
    group(operatorWords, 'operator'),
    group([...declarationWords, ...controlWords, ...eventWords, ...storageWords, ...modifierWords, ...commandWords], 'keyword'),
    '',
  ].join('\n');
}

function colorData(): string {
  const letters: Array<[number, number]> = [];
  // The ETP color lexer scans one UTF-16 code unit at a time.
  for (let cp = 0; cp <= 0xffff; cp++) {
    if (!/\p{L}/u.test(String.fromCharCode(cp))) continue;
    const last = letters.at(-1);
    if (last && last[1] === cp - 1) last[1] = cp;
    else letters.push([cp, cp]);
  }
  const names = Object.keys(NAMED_COLORS).map(name => Array.from(name, char => char.codePointAt(0)!));
  const max = Math.max(...names.map(name => name.length));
  return [
    `#define MAX_COLOR_NAME ${max}`,
    'static const int32_t color_names[][MAX_COLOR_NAME + 1] = {',
    ...names.map(name => `  {${name.join(', ')}},`),
    '};',
    'static const int32_t letter_ranges[][2] = {',
    ...letters.map(([start, end]) => `  {${start}, ${end}},`),
    '};',
    '',
  ].join('\n');
}

try {
  cpSync(grammar, work, { recursive: true });
  writeFileSync(join(work, 'src', 'color_data.h'), colorData());
  execFileSync(cli, ['generate', '--abi', '14'], { cwd: work, stdio: 'inherit' });
  const wasm = join(work, 'entropy.wasm');
  const sdk = process.env.WASI_SDK_PATH ?? process.env.TREE_SITTER_WASI_SDK_PATH
    ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'tree-sitter', 'wasi-sdk');
  const clang = join(sdk, 'bin', process.platform === 'win32' ? 'clang.exe' : 'clang');
  if (existsSync(clang)) {
    execFileSync(clang, ['-fPIC', '-shared', '-Os', '-Wl,--export=tree_sitter_entropy', '-Isrc',
      'src/parser.c', 'src/scanner.c', '-o', wasm], { cwd: work, stdio: 'inherit' });
  } else {
    execFileSync(cli, ['build', '--wasm', '--output', wasm], { cwd: work, stdio: 'inherit' });
  }
  const queryPath = join(work, 'highlights.scm');
  writeFileSync(queryPath, highlights());
  const sample = fileURLToPath(new URL('../../examples/all_blocks.etp', import.meta.url));
  const samples = process.argv.slice(2).map(file => resolve(file));
  execFileSync(cli, ['parse', '--quiet', sample, ...samples], { cwd: work, stdio: 'inherit' });
  execFileSync(cli, ['query', queryPath, sample], { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
  for (const name of ['brackets', 'indents', 'outline']) {
    execFileSync(cli, ['query', join(root, 'languages', 'entropy', `${name}.scm`), sample],
      { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
  }

  mkdirSync(join(output, 'grammars'), { recursive: true });
  cpSync(wasm, join(output, 'grammars', 'entropy.wasm'));
  cpSync(join(root, 'languages'), join(output, 'languages'), { recursive: true });
  cpSync(queryPath, join(output, 'languages', 'entropy', 'highlights.scm'));
  const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  const manifest = readFileSync(join(root, 'extension.toml'), 'utf8').replace('version = "0.0.0"', `version = "${version}"`);
  writeFileSync(join(output, 'extension.toml'), manifest);
  console.log(`Zed extension: ${output}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
