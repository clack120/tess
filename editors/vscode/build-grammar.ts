// Reuse lexer keywords so syntax highlighting stays in sync.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAMED_COLORS } from '@entropy/core';
import {
  BUILTIN_FUNCTIONS, STATE_VALUES, commandWords, constantWords, controlWords, declarationWords,
  decreaseIndent, eventWords, identifierPart, identifierPattern, increaseIndent,
  modifierWords, operatorWords, propertyWords, storageWords,
} from '../syntax.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const word = (list: Iterable<string>) =>
  `(?<!${identifierPart})(?:${[...list].sort((a, b) => b.length - a.length).join('|')})(?!${identifierPart})`;

const colorNames = Object.keys(NAMED_COLORS).sort((a, b) => b.length - a.length).join('|');
const colorBody = `(?:[0-9a-fA-F]+|(?i:${colorNames}))(?!${identifierPart})`;

const grammar = {
  $schema: 'https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json',
  name: 'Entropy',
  scopeName: 'source.etp',
  patterns: [{ include: '#send-now' }, { include: '#comment' }, { include: '#string' }, { include: '#color' },
    { include: '#number' }, { include: '#declaration' }, { include: '#function-call' },
    { include: '#keyword' }, { include: '#operator' }, { include: '#punctuation' },
    { include: '#identifier' }],
  repository: {
    // `now` is a keyword only after a same-line send command.
    'send-now': {
      match: `(${word(['send'])})[ \\t]+("(?:[^"\\\\]|\\\\.)*")[ \\t]+(${word(['now'])})`,
      captures: {
        1: { name: 'keyword.other.command.etp' },
        2: { name: 'string.quoted.double.etp' },
        3: { name: 'keyword.other.command.etp' },
      },
    },
    // A hex color starts with # but is not a comment.
    comment: {
      name: 'comment.line.number-sign.etp',
      match: `#(?!${colorBody}).*$`,
    },
    string: {
      name: 'string.quoted.double.etp',
      begin: '"',
      end: '"',
      patterns: [{ name: 'constant.character.escape.etp', match: '\\\\(u[0-9a-fA-F]{4}|.)' }],
    },
    color: {
      name: 'constant.other.color.etp',
      match: `#${colorBody}`,
    },
    number: {
      name: 'constant.numeric.etp',
      match: `(?<!${identifierPart})[0-9]+(?:\\.[0-9]+)?`,
    },
    declaration: {
      patterns: [
        {
          match: `(${word(['function'])})\\s+(${identifierPattern})`,
          captures: { 1: { name: 'keyword.declaration.etp' }, 2: { name: 'entity.name.function.etp' } },
        },
        {
          match: `(${word(['table'])})\\s+(${identifierPattern})`,
          captures: { 1: { name: 'keyword.declaration.etp' }, 2: { name: 'entity.name.type.etp' } },
        },
        {
          match: `(${word(['var', 'list'])})\\s+(${identifierPattern})`,
          captures: { 1: { name: 'keyword.declaration.etp' }, 2: { name: 'variable.other.etp' } },
        },
        { name: 'keyword.declaration.etp', match: word(declarationWords) },
      ],
    },
    'function-call': {
      patterns: [
        {
          name: 'support.function.builtin.etp',
          match: `${word(BUILTIN_FUNCTIONS)}(?=\\s*\\()`,
        },
        {
          match: `(${identifierPattern})(?=\\s*\\()`,
          captures: { 1: { name: 'entity.name.function.etp' } },
        },
      ],
    },
    keyword: {
      patterns: [
        { name: 'constant.language.etp', match: word(constantWords) },
        { name: 'variable.language.etp', match: word(STATE_VALUES) },
        { name: 'storage.modifier.etp', match: `${word(storageWords)}(?=\\s+(?:var|list)\\b)` },
        { name: 'storage.modifier.etp', match: `${word(['default'])}(?=\\s+costume\\b)` },
        { name: 'keyword.control.etp', match: `${word(['default'])}(?=\\s*(?::|then\\b|do\\b))` },
        { name: 'storage.modifier.etp', match: word(modifierWords.filter(word => word !== 'default')) },
        { name: 'keyword.other.command.etp', match: word(['store']) },
        { name: 'keyword.control.etp', match: word(controlWords) },
        { name: 'keyword.control.event.etp', match: word(eventWords) },
        { name: 'support.variable.property.etp', match: word(propertyWords) },
        { name: 'keyword.other.command.etp', match: word(commandWords) },
      ],
    },
    operator: {
      patterns: [
        { name: 'keyword.operator.assignment.etp', match: '\\*\\*=|[+\\-*/%]=|=(?!=)' },
        { name: 'keyword.operator.comparison.etp', match: '==|!=|>=|<=|>|<' },
        { name: 'keyword.operator.arithmetic.etp', match: '\\*\\*|//|[+\\-*/%]' },
        { name: 'keyword.operator.word.etp', match: word(operatorWords) },
        { name: 'keyword.operator.optional.etp', match: '\\?' },
      ],
    },
    punctuation: {
      patterns: [
        { name: 'punctuation.section.block.begin.etp', match: ':' },
        { name: 'punctuation.separator.comma.etp', match: ',' },
        { name: 'meta.brace.round.etp', match: '[()]' },
        { name: 'meta.brace.square.etp', match: '[\\[\\]]' },
      ],
    },
    identifier: {
      name: 'variable.other.etp',
      match: identifierPattern,
    },
  },
};

const out = path.join(here, 'syntaxes', 'entropy.tmLanguage.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(grammar, null, 2)}\n`);
const bracketPairs = [['[', ']'], ['(', ')']];
const unicode = (pattern: string) => ({ pattern, flags: 'u' });
const configuration = {
  comments: { lineComment: '#' },
  brackets: bracketPairs,
  autoClosingPairs: [
    ...bracketPairs.map(([open, close]) => ({ open, close })),
    { open: '"', close: '"', notIn: ['string', 'comment'] },
  ],
  surroundingPairs: [...bracketPairs, ['"', '"']],
  indentationRules: {
    increaseIndentPattern: unicode(increaseIndent),
    decreaseIndentPattern: unicode(decreaseIndent),
  },
  onEnterRules: [{ beforeText: unicode(increaseIndent), action: { indent: 'indent' } }],
  wordPattern: unicode(identifierPattern),
};
fs.writeFileSync(path.join(here, 'language-configuration.json'), `${JSON.stringify(configuration, null, 2)}\n`);
console.log(`Updated ${path.relative(process.cwd(), out)} and language configuration.`);
