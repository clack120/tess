import { STORE_PREFIX } from '@entropy/core';
import { parseNumber } from '@entropy/core/entry-values';
import type { EntryBlock, EntryVariable } from './types.ts';

export function isBlock(value: unknown): value is EntryBlock {
  return value !== null && typeof value === 'object'
    && 'type' in value && typeof value.type === 'string'
    && 'id' in value && typeof value.id === 'string';
}

export function visitBlocks(value: unknown, visit: (block: EntryBlock) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) visitBlocks(item, visit);
  } else if (isBlock(value)) {
    visit(value);
    visitBlocks(value.params, visit);
    visitBlocks(value.statements, visit);
  }
}

export function visitStrings(value: unknown, visit: (text: string) => void): void {
  if (typeof value === 'string') visit(value);
  else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) visitStrings(item, visit);
  }
}

export function isOptimizableGlobal(variable: EntryVariable, keepVariables: ReadonlySet<string>): boolean {
  return variable.object === null && !variable.visible && !variable.isCloud && !variable.isRealTime
    && !variable.name.trim().startsWith(STORE_PREFIX) && !keepVariables.has(variable.name);
}

export function scalarInitialValue(value: EntryVariable['value']): EntryVariable['value'] {
  const parsed = parseNumber(value);
  return typeof parsed === 'number' ? parsed : value || 0;
}
