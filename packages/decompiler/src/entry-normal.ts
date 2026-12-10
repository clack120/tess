import type { RawEntity } from './types.ts';

// What EntryJS 4.0.26 (src/ paths below) keeps of a project when it loads and saves it again.
// `compareEntryProjects` compares projects after this normalization, so a field is excluded only
// when Entry drops it, rebuilds it on load, or never reads it. Each rule cites the EntryJS source.

// Fields of the website's project document. Entry.exportProject (util/utils.js:167-196) writes the
// editor state only, so a project saved by Entry does not carry these.
export const SERVER_PROJECT_FIELDS = [
  'likeCnt', 'visit', 'isopen', 'parent', 'origin', 'recentLikeCnt', 'childCnt', 'comment',
];

// lodash toNumber, as dmetTable (extensions/dmet.js) reads a table cell through util/common.js:51-62.
function lodashToNumber(text: string): number {
  const value = text.replace(/^\s+|\s+$/g, '');
  if (/^0b[01]+$/i.test(value)) return parseInt(value.slice(2), 2);
  if (/^0o[0-7]+$/i.test(value)) return parseInt(value.slice(2), 8);
  if (/^[-+]0x[0-9a-f]+$/i.test(value)) return NaN;
  return +value;
}

export function entryToNumber(cell: unknown): unknown {
  if (typeof cell === 'number') return cell;
  if (Array.isArray(cell)) return cell.map(entryToNumber);
  if (typeof cell === 'string' && !Number.isNaN(parseInt(cell, 10)) && !Number.isNaN(lodashToNumber(cell))) return lodashToNumber(cell);
  return cell;
}

// The rows a table holds after Entry loads it (extensions/dmet.js:80-97): a row is an array or
// `{ key, value }`; numeric text becomes a number, and an array row is padded or cut to the number
// of fields. The row keys are generated again on load for array rows, so they are not content.
export function entryTableRows(table: RawEntity): unknown[][] {
  const width = Array.isArray(table.fields) ? table.fields.length : 0;
  const rows: unknown[][] = [];
  for (const row of Array.isArray(table.data) ? table.data : []) {
    if (Array.isArray(row)) {
      const value = row.map(entryToNumber) as unknown[];
      const start = value.length;
      value.length = width;
      value.fill(0, start, width);
      rows.push(value);
    } else if (row && typeof row === 'object' && row.key && Array.isArray(row.value)) {
      rows.push(row.value.map(entryToNumber));
    }
  }
  return rows;
}

// A monitor position: 0 and missing are kept as none, anything else is limited to +-10000
// (class/variable/variable.js:77-79 and sanitizeCoordinate at :394-400).
export function entryCoordinate(value: unknown): number | null {
  if (!value) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(-10000, Math.min(10000, number)) : 0;
}

// Entry writes list items as `{ data }` (class/variable/listVariable.js:227, 286); `key` and `_key`
// are never created or read by EntryJS.
export function entryListItems(variable: RawEntity): unknown[] {
  return (Array.isArray(variable.array) ? variable.array : []).map((item: RawEntity) => ({ data: item?.data }));
}

export const ENTRY_NORMALIZATION: string[] = [
  'generated IDs', 'asset archive paths', 'omitted defaults',
  'block coordinates other than where a script starts', 'comment coordinates',
  'a function body stored after its definition block (EntryJS moves it inside on load)',
  `website project fields ${SERVER_PROJECT_FIELDS.join(', ')} (Entry.exportProject, util/utils.js:167-196, writes none of them)`,
  'database ids and bookkeeping of scenes, messages, functions, variables, objects, pictures and sounds: _id, active, fieldNames, __v, created, user, type'
    + ' (getSceneJSON class/scene.js:529, getMessageJSON and getFunctionJSON class/variable_container.js:2255-2277, Variable.toJSON class/variable/variable.js:524-537,'
    + ' Object.toJSON class/object.js:593-618; picture and sound _id are copied by util/utils.js:1537-1567 but never read)',
  'picture scale, thumbUrl, pngurl and dimension scaleX, scaleY, type (never read; scaleX and scaleY are assigned on load by class/entity.js:1092-1095)',
  'picture imageType png when missing (util/utils.js:1548)',
  'array on a variable that is not a list, value of a list, list item key and _key (class/variable/variable.js:524-537, listVariable.js:523-531 and :227)',
  'the answer variable name (rebuilt in the editor language by class/variable_container.js:2817)',
  'font of an object that is not a text box (class/entity.js:688-690 ignores it and :665-676 rebuilds it)',
  'null expansionBlocks, aiUtilizeBlocks and hardwareLiteBlocks equal [] (util/utils.js:57, 69, 81)',
  'table row keys, numeric text in table cells and rows padded to the field count (extensions/dmet.js:80-97, util/common.js:51-62);'
    + ' table _id, project, user, type, created, updated, __v (class/source/DataTableSource.js:300-314 rebuilds project and updated)',
  'a missing interface (Entry loads the project without it, util/utils.js:130)',
  'monitor visibility, position and slider bounds are compared as Entry holds them after loading (class/variable/variable.js:71-79, 564-590); a saved 0 and "0" of the timer and answer are one state',
];
