import { includesText, latin1, u16be, u16le, u32be, u32le } from './bytes.ts';
import { EMPTY_HOST, basename, extname } from './host.ts';
import { seedFrom } from './ids.ts';
import { audioDuration } from './audio.ts';
import type { Node } from '@entropy/parser';
import type { Context } from './context.ts';
import type { EntryAsset } from './types.ts';

interface Size {
  width: number;
  height: number;
}

interface AssetDecl {
  id: string;
  file: string;
  name?: string | null;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

const IMAGE_TYPES: Record<string, string> = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.gif': 'gif', '.svg': 'svg', '.bmp': 'bmp', '.webp': 'webp' };
const SOUND_TYPES = new Set(['.mp3', '.wav', '.ogg', '.m4a']);

const DATA_TYPES: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/gif': '.gif',
  'image/svg+xml': '.svg', 'image/bmp': '.bmp', 'image/webp': '.webp',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav',
  'audio/wave': '.wav', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a',
};

// Data URLs carry their type in the MIME header, not a file extension.
function assetExt(file: string): string {
  const data = /^data:([^;,]+)/i.exec(file);
  if (data) return DATA_TYPES[data[1]!.toLowerCase()] ?? '';
  return extname(file).toLowerCase();
}

export function assetFilename(key: string): string {
  let state = seedFrom(key) || 1;
  let name = '';
  for (let i = 0; i < 32; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    name += ALPHABET[state % ALPHABET.length];
  }
  return name;
}

export function fileUrlFor(kind: string, filename: string, ext: string): string {
  return `temp/${filename.slice(0, 2)}/${filename.slice(2, 4)}/${kind}/${filename}${ext}`;
}

export function imageSize(buffer: Uint8Array): Size | null {
  if (buffer.length >= 24 && u32be(buffer, 0) === 0x89504e47) {
    return { width: u32be(buffer, 16), height: u32be(buffer, 20) };
  }
  if (buffer.length >= 10 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
    return { width: u16le(buffer, 6), height: u16le(buffer, 8) };
  }
  if (buffer.length >= 12 && latin1(buffer, 0, 4) === 'RIFF' && latin1(buffer, 8, 12) === 'WEBP') {
    return webpSize(buffer);
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue; }
      const marker = buffer[offset + 1];
      const length = u16be(buffer, offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: u16be(buffer, offset + 5), width: u16be(buffer, offset + 7) };
      }
      offset += 2 + length;
    }
  }
  if (includesText(buffer, '<svg')) return svgSize(buffer);
  return null;
}

function webpSize(bytes: Uint8Array): Size | null {
  const limit = u32le(bytes, 4) + 8;
  if (limit > bytes.length) return null;
  for (let offset = 12; offset + 8 <= limit;) {
    const type = latin1(bytes, offset, offset + 4);
    const length = u32le(bytes, offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > limit) return null;
    if (type === 'VP8X' && length >= 10) {
      return {
        width: 1 + (u32le(bytes, start + 4) & 0xffffff),
        height: 1 + u16le(bytes, start + 7) + bytes[start + 9]! * 65536,
      };
    }
    if (type === 'VP8L' && length >= 5 && bytes[start] === 0x2f) {
      const dimensions = u32le(bytes, start + 1);
      return { width: (dimensions & 0x3fff) + 1, height: ((dimensions >>> 14) & 0x3fff) + 1 };
    }
    if (type === 'VP8 ' && length >= 10 && (bytes[start]! & 1) === 0 &&
        bytes[start + 3] === 0x9d && bytes[start + 4] === 0x01 && bytes[start + 5] === 0x2a) {
      const width = u16le(bytes, start + 6) & 0x3fff;
      const height = u16le(bytes, start + 8) & 0x3fff;
      return width && height ? { width, height } : null;
    }
    offset = end + (length & 1);
  }
  return null;
}

function svgSize(buffer: Uint8Array): Size | null {
  const text = new TextDecoder('utf-8').decode(buffer);
  const tag = text.match(/<svg\b[^>]*>/i)?.[0];
  if (!tag) return null;

  const length = (attr: string): number | null => {
    const raw = tag.match(new RegExp(`\\b${attr}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1]?.trim();
    if (!raw) return null;
    const match = raw.match(/^([\d.]+)(px)?$/i); // Relative units cannot determine a pixel size.
    const value = match ? Number(match[1]) : null;
    return value !== null && Number.isFinite(value) && value > 0 ? value : null;
  };

  const width = length('width');
  const height = length('height');
  if (width && height) return { width, height };

  const viewBox = tag.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1];
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2]! > 0 && parts[3]! > 0) {
      return { width: parts[2]!, height: parts[3]! };
    }
  }
  return null;
}

export function makeAsset(
  kind: 'image' | 'sound',
  { id, file, name, width, height, duration }: AssetDecl,
  ctx: Context,
  node: Node,
): EntryAsset {
  // An empty sound is a silent placeholder with no archived file.
  const ext = kind === 'sound' && file === '' ? '.mp3' : assetExt(file);
  const isImage = kind === 'image';

  if (isImage && !IMAGE_TYPES[ext]) ctx.warn(node, `'${file}' 은(는) 엔트리가 아는 이미지 형식이 아닙니다.`);
  if (!isImage && !SOUND_TYPES.has(ext)) ctx.warn(node, `'${file}' 은(는) 엔트리가 아는 소리 형식이 아닙니다.`);

  const resolved = findAsset(file, ctx);
  if (isImage && width != null && height != null &&
      (![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 2147483647))) {
    ctx.warn(node, `그림 '${file}' 의 크기 ${width}×${height}는 엔트리 렌더러에서 그대로 쓰이지 않을 수 있습니다.`, {
      code: 'invalid-image-dimensions',
      help: '렌더러는 크기를 32비트 정수로 변환합니다. 가로와 세로에 1 이상의 정수를 지정하세요.',
    });
  }
  let size = width && height ? { width, height } : null;
  let seconds = duration ?? null;
  let byteLength = 0;

  if (resolved) {
    let metadata = ctx.assetMetadata.get(resolved);
    const needSize = isImage && !size && metadata?.size === undefined;
    const needDuration = !isImage && seconds === null && metadata?.duration === undefined;
    if (!metadata || needSize || needDuration) {
      const bytes = host(ctx).readFile(resolved);
      if (bytes) {
        metadata ??= { length: bytes.length };
        if (needSize) metadata.size = imageSize(bytes);
        if (needDuration) metadata.duration = audioDuration(bytes, ext);
        ctx.assetMetadata.set(resolved, metadata);
      }
    }
    if (metadata) {
      byteLength = metadata.length;
      const limit = isImage ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
      if (byteLength > limit) {
        ctx.warn(node, `'${file}' 크기가 ${(byteLength / 1024 / 1024).toFixed(1)}MB라 Entry의 ${isImage ? '이미지 5MB' : '오디오 10MB'} 기준을 넘습니다.`, {
          code: 'W0006',
          help: isImage
            ? '투명도가 필요하면 PNG 팔레트·해상도를 줄이고, 필요 없으면 JPEG 품질을 조정하세요.'
            : 'MP3 비트레이트를 낮추거나 소리를 나누세요. 업로드가 조용히 실패할 수 있습니다.',
        });
      }
      if (isImage && !size) size = metadata.size ?? null;
      if (!isImage && seconds === null) seconds = metadata.duration ?? null;
    }
  } else if (file && ctx.options.host) {
    ctx.warn(node, `리소스 파일 '${file}' 을(를) 찾지 못해 작품 파일에 포함하지 못합니다.`, {
      code: 'missing-asset',
      help: '파일 경로와 에셋 검색 폴더를 확인하세요. 크기나 재생 시간을 지정해도 파일은 포함되지 않습니다.',
    });
  }
  if (isImage && !size) size = { width: 100, height: 100 };

  const archiveName = basename(file, ext);
  const reusePath = ctx.options.preserveAssetPaths && /^[a-zA-Z0-9_-]{4,64}$/.test(archiveName) &&
    file === fileUrlFor(kind, archiveName, ext);
  const savedPath = reusePath || !resolved && /^temp\/[\w-]+\/[\w-]+\/(?:image|sound)\/[\w.-]+$/.test(file);
  // Entry's import paths use these suffixes while the archived media keeps its original bytes.
  const storedExt = savedPath ? ext : entryMediaExtension(ext);
  let filename = file === '' ? '' : savedPath ? basename(file, ext) : assetFilename(`${kind}:${file}:${byteLength}`);
  if (file && !savedPath) {
    const source = `${kind}:${resolved ?? file}`;
    let salt = 1;
    while (ctx.assetFilenameSources.has(filename) && ctx.assetFilenameSources.get(filename) !== source) {
      filename = assetFilename(`${kind}:${file}:${byteLength}:${salt++}`);
    }
    ctx.assetFilenameSources.set(filename, source);
  }
  const asset: EntryAsset = {
    id,
    name: name ?? basename(file),
    filename,
    // Preserve archive references when repacking or when media is unavailable.
    fileurl: savedPath || file === '' ? file : fileUrlFor(kind, filename, storedExt),
    ext: storedExt,
  };

  if (isImage) {
    asset.imageType = IMAGE_TYPES[storedExt] ?? 'png';
    asset.dimension = { width: size!.width, height: size!.height };
    delete asset.ext;
    // Entry can reuse the first decoded bitmap when saved sizes differ.
    if (filename) {
      const previous = ctx.assetImageDimensions.get(filename);
      const key = `${size!.width}x${size!.height}`;
      if (!previous) {
        ctx.assetImageDimensions.set(filename, { ...size!, node, warned: new Set() });
      } else if ((previous.width !== size!.width || previous.height !== size!.height) && !previous.warned.has(key)) {
        previous.warned.add(key);
        ctx.warn(node, `같은 그림 '${file}' 에 서로 다른 저장 크기 ${previous.width}×${previous.height} 와 ${size!.width}×${size!.height} 가 지정되었습니다.`, {
          code: 'conflicting-image-dimensions',
          help: 'EntryJS에서 같은 이미지를 다른 크기로 표시하려면 그림의 저장 크기는 같게 두고 각 오브젝트의 size 또는 scale_x/scale_y 를 조절하세요. 저장된 작품을 복원하는 경우 원본 의도도 확인하세요.',
          related: [ctx.diagnostic(previous.node, '같은 그림의 첫 번째 저장 크기입니다.')],
        });
      }
    }
  } else {
    asset.duration = seconds ?? 1;
  }

  const collect = (source: string, target: string) => {
    if (ctx.assetTargets.has(target)) return;
    ctx.assetTargets.add(target);
    ctx.assetFiles.push({ source, target });
  };
  if (resolved) collect(resolved, asset.fileurl);

  // Entry keeps vector and raster copies; the player uses the raster copy.
  if (isImage && resolved && ext === '.svg') {
    const twin = resolved.replace(/\.svg$/i, '.png');
    if (host(ctx).isFile(twin)) {
      const target = fileUrlFor(kind, filename, '.png');
      asset.pngurl = target;
      collect(twin, target);
    }
  }
  return asset;
}

export function entryMediaExtension(extension: string): string {
  if (extension === '.webp') return '.png';
  if (extension === '.ogg') return '.mp3';
  return extension;
}

function findAsset(file: string, ctx: Context): string | null {
  const files = host(ctx);
  for (const dir of ctx.options.assetDirs ?? []) {
    const candidate = files.resolve(dir, file);
    if (files.isFile(candidate)) return candidate;
  }
  return null;
}

// File access is disabled unless the caller supplies a host.
function host(ctx: Context) {
  return ctx.options.host ?? EMPTY_HOST;
}

