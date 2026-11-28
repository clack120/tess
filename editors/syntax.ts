import { KEYWORDS } from '@entropy/parser';
import { BUILTIN_FUNCTIONS, OBJECT_PROPERTIES, OPTION_KEYWORDS, STATE_VALUES, TEXT_ONLY_PROPERTIES } from '@entropy/core/builtins';

export { BUILTIN_FUNCTIONS, STATE_VALUES };

export const declarationWords = ['project', 'scene', 'object', 'text', 'table', 'function', 'use', 'useobject', 'usetext', 'var', 'list'];
export const storageWords = ['shared', 'realtime', 'store'];
export const modifierWords = ['as', 'force', 'id', 'default'];
export const controlWords = ['if', 'else', 'switch', 'case', 'end', 'then', 'do', 'repeat', 'for', 'while', 'until', 'forever',
  'wait', 'break', 'continue', 'skip', 'restart', 'stop', 'return'];
export const eventWords = ['when', 'cloned', 'signal', 'click', 'stage', 'key', 'start'];
export const operatorWords = ['and', 'or', 'not', 'in', 'at', 'to', 'from', 'up'];
export const constantWords = [...new Set(['true', 'false', 'transparent', 'next', 'prev', 'back', 'front', 'first', 'last',
  'all', 'this', 'me', 'them', 'other', 'free', 'vertical', 'none', ...OPTION_KEYWORDS])];
export const propertyWords = [...new Set([...OBJECT_PROPERTIES, ...TEXT_ONLY_PROPERTIES])];

const claimed = new Set([...declarationWords, ...storageWords, ...modifierWords, ...controlWords, ...eventWords,
  ...operatorWords, ...constantWords, ...propertyWords, ...STATE_VALUES]);
export const commandWords = KEYWORDS.filter(word => !claimed.has(word));

export const identifierStart = '[\\p{L}_]';
export const identifierPart = '[\\p{L}0-9_]';
export const identifierPattern = `${identifierStart}${identifierPart}*`;

// Quoted strings and color literals can precede a block opener on the same line.
const blockHeads = 'project|scene|object|text|table|function|when|if|else|case|default|repeat|for|while|until|forever';
const lineToken = '"(?:[^"\\\\]|\\\\.)*"|#[\\p{L}0-9_]+|[^"#]';
export const increaseIndent = `^\\s*(?:${blockHeads})\\b(?:${lineToken})*(?::|\\bthen\\b|\\bdo\\b)\\s*(?:#.*)?$`;
export const decreaseIndent = '^\\s*(?:end\\b|(?:else|case|default)\\b.*(?::|\\bthen\\b|\\bdo\\b)\\s*(?:#.*)?$)';
