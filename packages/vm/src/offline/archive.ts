// Entry's offline files are gzip-compressed (or plain) TAR archives.
export interface ArchiveFile { name: string; data: Uint8Array }

// Archive creation and runtime both accept a leading slash on Entry model paths.
export function offlineModel(project: Record<string, unknown>, files: Map<string, Uint8Array>): { url: string; data: Uint8Array } | undefined {
  const learning = project.learning as { type?: unknown; url?: unknown; isActive?: unknown } | undefined;
  if ((learning?.type !== 'text' && learning?.type !== 'number' && learning?.type !== 'decisionTree' && learning?.type !== 'svm') || learning.isActive === false || typeof learning.url !== 'string') return;
  const path = learning.url.replace(/^\/+|\/+$/g, '');
  if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) return;
  const name = `${path}/model.json`;
  const data = files.get(name) ?? files.get(`uploads/${name}`);
  return data ? { url: `https://playentry.org/uploads/${name}`, data } : undefined;
}

// A TensorFlow Layers model needs every weight shard referenced by its manifest.
export function offlineImageModel(project: Record<string, unknown>, files: Map<string, Uint8Array>): Map<string, Uint8Array> | undefined {
  const learning = project.learning as { type?: unknown; url?: unknown; isActive?: unknown } | undefined;
  if ((learning?.type !== 'image' && learning?.type !== 'regression' && learning?.type !== 'logisticRegression') || learning.isActive === false || typeof learning.url !== 'string') return;
  const path = learning.url.replace(/^\/+|\/+$/g, '');
  if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) return;
  const find = (name: string) => files.get(name) ?? files.get(`uploads/${name}`);
  const data = find(`${path}/model.json`);
  if (!data) return;
  try {
    const manifest = JSON.parse(new TextDecoder().decode(data)) as { weightsManifest?: Array<{ paths?: unknown }> };
    if (!Array.isArray(manifest.weightsManifest)) return;
    const result = new Map<string, Uint8Array>([[`https://playentry.org/uploads/${path}/model.json`, data]]);
    for (const group of manifest.weightsManifest) {
      if (!Array.isArray(group.paths)) return;
      for (const entry of group.paths) {
        if (typeof entry !== 'string' || !/^(?:\.\/)?[\w.-]+$/.test(entry) || entry.includes('..')) return;
        const name = `${path}/${entry.replace(/^\.\//, '')}`;
        const shard = find(name);
        if (!shard) return;
        result.set(`https://playentry.org/uploads/${name}`, shard);
      }
    }
    return result;
  } catch { return; }
}

const decoder = new TextDecoder();
const BLOCK = 512;

// Most TAR size fields are ASCII octal. Avoid decoding and allocating a
// string for every file, but retain the old decoder path for unusual input.
function tarSize(header: Uint8Array): number {
  let value = 0;
  let digit = false;
  let trailing = false;
  for (let index = 124; index < 136; index += 1) {
    const byte = header[index]!;
    if (byte === 0) break;
    if (byte >= 48 && byte <= 55 && !trailing) {
      digit = true;
      value = value * 8 + byte - 48;
    } else if (byte === 32 || (byte >= 9 && byte <= 13)) {
      if (digit) trailing = true;
    } else {
      const bytes = header.subarray(124, 136);
      const zero = bytes.indexOf(0);
      const text = decoder.decode(zero < 0 ? bytes : bytes.subarray(0, zero)).trim() || '0';
      if (!/^[0-7]+$/.test(text)) throw new Error('TAR 파일의 크기 정보가 올바르지 않습니다.');
      return Number.parseInt(text, 8);
    }
  }
  return value;
}

export async function readArchive(bytes: Uint8Array): Promise<ArchiveFile[]> {
  let tar = bytes;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 gzip 압축 해제를 지원하지 않습니다. 최신 브라우저를 사용하세요.');
    const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
    tar = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return parseTar(tar);
}

// Read a selected gzip file directly, avoiding an additional full-size copy of
// the compressed archive. Plain files and browsers without Blob.stream retain
// the existing byte-array path.
export async function readArchiveBlob(file: Blob, signal?: AbortSignal): Promise<ArchiveFile[]> {
  signal?.throwIfAborted();
  const header = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  signal?.throwIfAborted();
  if (header[0] === 0x1f && header[1] === 0x8b && typeof file.stream === 'function') {
    if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 gzip 압축 해제를 지원하지 않습니다. 최신 브라우저를 사용하세요.');
    let tar: Uint8Array | undefined;
    try {
      const stream = file.stream().pipeThrough(new DecompressionStream('gzip'), { signal });
      tar = new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      // Some older browsers expose Blob.stream but cannot consume it reliably.
      // Retry through the original path unless a newer open cancelled this one.
      signal?.throwIfAborted();
    }
    if (tar) { signal?.throwIfAborted(); return parseTar(tar); }
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  const entries = await readArchive(bytes);
  signal?.throwIfAborted();
  return entries;
}

function parseTar(tar: Uint8Array): ArchiveFile[] {
  const field = (block: Uint8Array, start: number, length: number) => {
    const slice = block.subarray(start, start + length);
    const zero = slice.indexOf(0);
    return decoder.decode(zero < 0 ? slice : slice.subarray(0, zero));
  };
  const entries: ArchiveFile[] = [];
  let longName: string | null = null;
  let offset = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every(byte => byte === 0)) break;
    const size = tarSize(header);
    if (!Number.isSafeInteger(size) || offset + BLOCK + size > tar.length) throw new Error('TAR 파일이 중간에 끊겼습니다.');
    const data = tar.subarray(offset + BLOCK, offset + BLOCK + size);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    const type = String.fromCharCode(header[156] || 48);
    if (type === 'L') { longName = decoder.decode(data).replace(/\0+$/, ''); continue; }
    if (type === 'x') { longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(decoder.decode(data))?.[1] ?? longName; continue; }
    const prefix = field(header, 345, 155);
    const name = longName ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
    longName = null;
    if (type === '0' || type === '7') entries.push({ name, data });
  }
  return entries;
}

export function projectFromArchive(entries: ArchiveFile[]): { project: Record<string, unknown>; files: Map<string, Uint8Array> } {
  const item = entries.find(entry => entry.name === 'temp/project.json')
    ?? entries.find(entry => entry.name.replaceAll('\\', '/').split('/').at(-1) === 'project.json');
  if (!item) throw new Error('project.json을 찾지 못했습니다. .ent 파일을 확인하세요.');
  const project = JSON.parse(decoder.decode(item.data));
  if (!project || !Array.isArray(project.objects)) throw new Error('project.json에 objects 배열이 없습니다.');
  const files = new Map<string, Uint8Array>();
  for (const entry of entries) {
    const name = entry.name.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
    // Check complete path segments without allocating an array for every asset.
    if (name === '..' || name.startsWith('../') || name.endsWith('/..') || name.includes('/../') || name.includes('\0')) throw new Error(`올바르지 않은 파일 경로: ${entry.name}`);
    if (files.has(name)) throw new Error(`중복된 파일 경로: ${name}`);
    files.set(name, entry.data);
  }
  return { project, files };
}
