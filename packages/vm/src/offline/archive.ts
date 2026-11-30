// Entry's offline files are gzip-compressed (or plain) TAR archives.
export interface ArchiveFile { name: string; data: Uint8Array }

const decoder = new TextDecoder();
const BLOCK = 512;

export async function readArchive(bytes: Uint8Array): Promise<ArchiveFile[]> {
  let tar = bytes;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 gzip 압축 해제를 지원하지 않습니다. 최신 브라우저를 사용하세요.');
    const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
    tar = new Uint8Array(await new Response(stream).arrayBuffer());
  }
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
    const sizeText = field(header, 124, 12).trim() || '0';
    if (!/^[0-7]+$/.test(sizeText)) throw new Error('TAR 파일의 크기 정보가 올바르지 않습니다.');
    const size = Number.parseInt(sizeText, 8);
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
    if (name.split('/').includes('..') || name.includes('\0')) throw new Error(`올바르지 않은 파일 경로: ${entry.name}`);
    if (files.has(name)) throw new Error(`중복된 파일 경로: ${name}`);
    files.set(name, entry.data);
  }
  return { project, files };
}
