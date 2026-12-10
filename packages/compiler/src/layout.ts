import type { EntryBlock } from './types.ts';

// EntryJS 4.0.23 uses 28px statement rows, 34px event connections,
// and at least 20px inside a C-shaped block. Its “코드 정리하기” uses
// a 15px gap after the rendered SVG bounding box. The compiler has no
// browser or font metrics, so this estimates the standard block geometry;
// the extra 5px covers the bottom notch and stroke.
const ROW_HEIGHT = 28;
const EVENT_ADVANCE = 34;
const EMPTY_STATEMENT_HEIGHT = 20;
const GAP = 15;
const BOTTOM_NOTCH = 5;
// Entry wraps its tidy layout to another column at the viewport bottom. The
// compiler has no viewport or font metrics; fixed columns are cheap, and very
// wide scripts can still be rearranged with Entry's own tidy command.
const COLUMN_BOTTOM = 1200;
const COLUMN_WIDTH = 600;

function statementAdvance(block: EntryBlock): number {
  const branches = block.statements;
  if (branches.length === 0) return ROW_HEIGHT;
  let inner = 0;
  for (const branch of branches) {
    let height = 0;
    for (const child of branch ?? []) height += statementAdvance(child);
    inner += Math.max(EMPTY_STATEMENT_HEIGHT, height);
  }
  // Single and double C-shaped skeletons have different connector geometry.
  return inner + (branches.length === 1 ? ROW_HEIGHT + 15 : ROW_HEIGHT + 43 + (branches.length - 2) * ROW_HEIGHT);
}

export function estimatedThreadHeight(thread: EntryBlock[]): number {
  if (!thread.length) return 0;
  let height = EVENT_ADVANCE + BOTTOM_NOTCH;
  for (let i = 1; i < thread.length; i += 1) height += statementAdvance(thread[i]!);
  return height;
}

export function layoutThreads(threads: EntryBlock[][]): void {
  let y = 30;
  let x = 50;
  for (const thread of threads) {
    const first = thread[0];
    if (!first) continue;
    if (y > COLUMN_BOTTOM) {
      x += COLUMN_WIDTH;
      y = 30;
    }
    first.x = x;
    first.y = y;
    y += estimatedThreadHeight(thread) + GAP;
  }
}
