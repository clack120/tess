import { parseEntryBlockData } from '@entropy/core';
import type { RawBlock, RawEntity } from './types.ts';

export function named(items: RawEntity[], name: (item: RawEntity) => string) {
  const seen = new Map<string, number>();
  return items.map(item => {
    const label = name(item);
    const occurrence = (seen.get(label) ?? 0) + 1;
    seen.set(label, occurrence);
    return { item, label: `${label} (${occurrence})`, key: JSON.stringify([label, occurrence]) };
  });
}

export function functionBlocks(fn: RawEntity): RawBlock[][] {
  try { return parseEntryBlockData<RawBlock>(fn.content ?? []); }
  catch { return []; }
}

export function functionLabel(blocks: RawBlock[][], fallback: string): string {
  const create = blocks.find(thread => thread[0]?.type?.startsWith('function_create'))?.[0];
  const field = create?.params?.[0];
  return field?.type === 'function_field_label' ? String(field.params?.[0] ?? '') : fallback;
}
