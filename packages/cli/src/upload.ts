// `entropy upload`: put a project's pictures and sounds on Entry without
// Entry converting them, and send them to one of three places:
//
// - a new project: Entry's offline-project import (/rest/project/upload)
//   creates a private project and stores every file byte for byte under the
//   filename the .ent gives it.
// - an existing project: the same import carries the files in a throwaway
//   project that is deleted at once, then UPDATE_PROJECT replaces the
//   project's content, as the editor's save does.
// - only the files: the carrying step alone; the result lists them in the
//   form a project's pictures and sounds take.
//
// The editor's own file upload (/rest/picture/upload, /rest/sound/upload)
// is not used: it turns PNGs into 8-bit ones and MP3s into 96 kb/s ones.
// SVG pictures are the exception: the player loads the PNG that only the
// editor's upload makes, so they go through /rest/picture/upload.
// A name already on the server keeps its first file, and a different file
// under it is silently dropped, so every name is checked before uploading
// and a taken one is replaced by a name derived from the file's contents.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { audioDuration, imageSize, makeTar } from '@entropy/compiler';
import { findProjectEntry, readTar } from '@entropy/decompiler';
import { ENTRY, EntrySession, MEDIA_CDN } from './entry-session.ts';

export type UploadTarget =
  | { kind: 'new-project' }
  | { kind: 'project'; id: string }
  | { kind: 'files-only' };

type Kind = 'picture' | 'sound';
type Json = Record<string, unknown>;

/** One file, shared by every picture or sound in project.json that uses it. */
interface Media {
  kind: Kind;
  records: Json[];       // rewritten in place once the name is settled
  bytes: Buffer;
  ext: string;           // without the dot
  name: string;          // the filename Entry will know it by
}

export interface UploadOptions {
  target: UploadTarget;
  /** Turn sounds that are not MP3 into 320 kb/s MP3s first. */
  mp3?: boolean;
  out?: string;
  session?: EntrySession;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  backupDir?: string;
}

const MAX_IMPORT_BYTES = 40 * 1024 * 1024;
// Entry keeps a project as one MongoDB document, capped at 16 MiB of BSON.
// That is not the JSON length: script strings are JSON inside JSON, so their
// escapes double in the request but not in BSON. A 18.2 MB JSON shell project
// saved, while an osu! chart failed at 16,737,824 B of compact JSON, which has
// few escapes. The server adds its own fields; 72 KiB of room has held so far.
const BSON_LIMIT = 16 * 1024 * 1024;
const BSON_SERVER_ROOM = 72 * 1024;
const PROJECT_FIELDS = ['name', 'speed', 'objects', 'variables', 'messages', 'functions', 'tables', 'scenes',
  'interface', 'aiUtilizeBlocks', 'expansionBlocks', 'hardwareLiteBlocks'] as const;
const UPDATE_PROJECT = `mutation UPDATE_PROJECT(
  $id: ID!, $name: String, $speed: Int, $objects: JSON, $variables: JSON, $messages: JSON, $functions: JSON,
  $tables: JSON, $scenes: JSON, $interface: JSON, $aiUtilizeBlocks: JSON, $expansionBlocks: JSON, $hardwareLiteBlocks: JSON
) { updateProject(
  id: $id, name: $name, speed: $speed, objects: $objects, variables: $variables, messages: $messages, functions: $functions,
  tables: $tables, scenes: $scenes, interface: $interface, aiUtilizeBlocks: $aiUtilizeBlocks,
  expansionBlocks: $expansionBlocks, hardwareLiteBlocks: $hardwareLiteBlocks
) { status result } }`;

export async function runUpload(inputs: string[] | UploadSource, options: UploadOptions): Promise<number> {
  const log = options.log ?? (line => console.error(line));
  try {
    const source = Array.isArray(inputs) ? await readInputs(inputs, options.target) : inputs;
    const result = await upload(source, options);
    if (options.out) await writeFile(options.out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    else if (options.target.kind === 'files-only') process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    for (const warning of result.warnings) log(`주의: ${warning}`);
    for (const failure of result.failed) log(`실패: ${failure}`);
    if (result.backup) log(`덮어쓰기 전 작품 내용: ${result.backup}`);
    if (result.project) log(`작품: ${ENTRY}/ws/${result.project}`);
    return result.failed.length ? 1 : 0;
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export interface UploadResult {
  project?: string;
  backup?: string;
  pictures: Json[];
  sounds: Json[];
  reused: string[];
  failed: string[];
  warnings: string[];
}

export interface UploadSource {
  project: Json;
  files: Map<string, Buffer>;
}

/** A .ent, or loose picture and sound files for `files-only`. */
export async function readInputs(inputs: string[], target: UploadTarget): Promise<UploadSource> {
  const project = inputs.filter(input => /\.(ent|json)$/i.test(input));
  if (project.length > 1 || (project.length && inputs.length > 1)) throw new Error('작품 파일(.ent, .json, .etp)은 하나만, 다른 파일 없이 올릴 수 있습니다.');
  if (project.length) {
    const input = project[0]!;
    return input.toLowerCase().endsWith('.ent') ? readEnt(await readFile(input)) : readJson(input);
  }
  if (target.kind !== 'files-only') throw new Error('그림·소리 파일만 올릴 때는 --only-raw-assets를 쓰세요. 작품을 만들거나 덮어쓰려면 .ent를 주세요.');
  const files = new Map<string, Buffer>();
  const pictures: Json[] = [];
  const sounds: Json[] = [];
  for (const input of inputs) {
    const bytes = await readFile(input);
    const ext = path.extname(input).slice(1).toLowerCase();
    const name = path.basename(input, path.extname(input));
    const filename = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const id = randomBytes(2).toString('hex');
    if (['png', 'jpg', 'jpeg', 'svg', 'webp', 'gif', 'bmp'].includes(ext)) {
      const size = imageSize(bytes);
      if (!size) throw new Error(`${input}: 그림 크기를 읽지 못했습니다.`);
      const member = `temp/${filename.slice(0, 2)}/${filename.slice(2, 4)}/image/${filename}.${ext}`;
      files.set(member, bytes);
      pictures.push({ id, name, filename, fileurl: member, imageType: ext === 'jpeg' ? 'jpg' : ext,
        dimension: { width: size.width, height: size.height, scaleX: 1, scaleY: 1 } });
    } else if (['mp3', 'flac', 'ogg', 'wav', 'm4a', 'opus'].includes(ext)) {
      const member = `temp/${filename.slice(0, 2)}/${filename.slice(2, 4)}/sound/${filename}.${ext}`;
      files.set(member, bytes);
      const duration = audioDuration(bytes, '.' + ext);
      sounds.push({ id, name, filename, fileurl: member, ext: '.' + ext, duration: duration == null ? 1 : Math.round(duration * 10) / 10 });
    } else {
      throw new Error(`${input}: 그림(png, jpg, svg …)이나 소리(mp3, flac, ogg, wav) 파일이 아닙니다.`);
    }
  }
  return { project: { objects: [{ id: 'files', name: '파일', sprite: { pictures, sounds } }] }, files };
}

/**
 * A project.json, or the `{ name, content }` request the extension saves.
 * Pictures and sounds are read from files next to it when they are there
 * (an unpacked .ent keeps them under temp/); the rest must be on Entry.
 */
async function readJson(input: string): Promise<UploadSource> {
  let parsed: Json;
  try { parsed = JSON.parse(await readFile(input, 'utf-8')); } catch (error) {
    throw new Error(`${input}: 작품 JSON을 읽지 못했습니다. ${error instanceof Error ? error.message : ''}`);
  }
  const content = parsed.content && typeof parsed.content === 'object' && !Array.isArray(parsed.objects) ? parsed.content as Json : parsed;
  if (!Array.isArray(content.objects)) throw new Error(`${input}: objects가 있는 엔트리 작품 JSON이 아닙니다.`);
  const project: Json = { ...content, name: content.name ?? parsed.name };
  const folder = path.dirname(path.resolve(input));
  const roots = [folder, path.dirname(folder)];
  const files = new Map<string, Buffer>();
  for (const object of project.objects as Json[]) {
    const sprite = object?.sprite as Json | undefined;
    for (const record of [...(sprite?.pictures as Json[] ?? []), ...(sprite?.sounds as Json[] ?? [])]) {
      const fileurl = typeof record?.fileurl === 'string' ? record.fileurl : '';
      if (!fileurl || fileurl.startsWith('/') || /^[a-z]+:/i.test(fileurl) || fileurl.split(/[\\/]/).includes('..')) continue;
      for (const root of roots) {
        const bytes = await readFile(path.join(root, fileurl)).catch(() => undefined);
        if (bytes) {
          files.set(fileurl.replace(/^\.\//, ''), bytes);
          break;
        }
      }
    }
  }
  return { project, files };
}

export async function sourceFromEnt(archive: Buffer): Promise<UploadSource> {
  return readEnt(archive);
}

async function readEnt(archive: Buffer): Promise<UploadSource> {
  // Record the same format that readTar sees before yielding to the caller.
  const owned = archive[0] === 0x1f && archive[1] === 0x8b;
  const entries = await readTar(archive);
  const projectEntry = findProjectEntry(entries);
  if (!projectEntry) throw new Error('.ent 안에 project.json이 없습니다.');
  const project = JSON.parse(new TextDecoder().decode(projectEntry.data)) as Json;
  // A gzip archive was inflated into an owned buffer, so its entries can
  // share that buffer without copying every asset. Plain TAR entries still
  // need copies: their backing storage belongs to the caller of sourceFromEnt.
  const files = new Map(entries.map(entry => {
    const bytes = entry.data;
    const data = owned ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : Buffer.from(bytes);
    return [entry.name.replaceAll('\\', '/').replace(/^\.\//, ''), data] as const;
  }));
  return { project, files };
}

export async function upload({ project, files }: UploadSource, options: UploadOptions): Promise<UploadResult> {
  const request = options.fetch ?? fetch;
  const log = options.log ?? (line => console.error(line));
  const { target } = options;
  const warnings: string[] = [];
  if (target.kind !== 'files-only') checkSize(project);
  const remote: Remote[] = [];
  const media = await collectMedia(project, files, options.mp3 ? 'mp3' : 'raw', warnings, remote);
  const result: UploadResult = { pictures: [], sounds: [], reused: [], failed: [], warnings };
  const session = options.session ?? await EntrySession.fromEnvironment(request);
  log(`${session.user?.nickname ?? '계정'}(으)로 로그인했습니다. 그림·소리 ${media.length}개`);

  // A picture or sound given without its file has to be on Entry already,
  // or the project would lose it.
  for (const { kind, record, where } of remote) {
    if (target.kind === 'files-only') {
      warnings.push(`${where}: 파일이 없어 건너뜁니다.`);
      continue;
    }
    const name = String(record.filename);
    const ext = kind === 'picture' ? String(record.imageType ?? 'png') : String(record.ext ?? '.mp3').replace(/^\./, '');
    const probe: Media = { kind, records: [record], bytes: Buffer.alloc(0), ext, name };
    const response = /^[a-z0-9]{4,64}$/i.test(name) && /^[a-z0-9]{1,8}$/i.test(ext) ? await fetchMedia(probe, request, 'HEAD') : undefined;
    await response?.body?.cancel().catch(() => {});
    if (response?.status !== 200) result.failed.push(`${where}: 파일이 없고 엔트리에도 없습니다 (${name}.${ext}).`);
  }
  if (result.failed.length && target.kind !== 'files-only') {
    throw new Error(`작품에 쓰인 그림·소리를 찾지 못해 올리지 않았습니다.\n${result.failed.join('\n')}`);
  }

  // Overwriting someone's project needs to be theirs, and leaves a copy of
  // what was there.
  if (target.kind === 'project') {
    const current = await readProject(session, target.id);
    if (current.user !== session.user?.id) throw new Error('로그인한 계정의 작품이 아닙니다. 내 작품의 ID를 주세요.');
    result.backup = await backup(target.id, current.content, options.backupDir);
  }

  // Name every file so that the name either is free on the server or already
  // holds these exact bytes.
  const pending: Media[] = [];
  const claimed = new Set<string>();
  for (const item of media) {
    if (needsEditorUpload(item)) continue;
    const state = await claimName(item, request, claimed);
    if (state === 'stored') result.reused.push(item.name); else pending.push(item);
  }
  // Entry's player asks for the PNG of every SVG picture. Only the editor's
  // own upload makes that PNG, so SVGs go there and the server names them.
  const editor = media.filter(needsEditorUpload);
  for (const item of editor) await uploadSvg(session, item, request, result);
  for (const item of media) applyName(item);
  log(`엔트리에 이미 있는 파일 ${result.reused.length}개, 올릴 파일 ${pending.length + editor.length}개`);

  if (target.kind === 'new-project') {
    const name = typeof project.name === 'string' ? project.name : '작품';
    // Files already on the server stay out of the .ent: the import keeps
    // every picture and sound record whether or not the file comes with it.
    const response = await session.upload('/rest/project/upload', importForm(project, pending, `${name}.ent`)) as Json;
    if (typeof response._id !== 'string') throw new Error('엔트리가 새 작품 번호를 돌려주지 않았습니다.');
    result.project = response._id;
    checkNames(response, media, result);
  } else {
    await carry(session, pending, result);
  }

  // The server answers before the CDN serves the files; confirm the bytes.
  for (const item of pending) {
    if (result.failed.some(line => line.startsWith(label(item)))) continue;
    if (!await storedSame(item, request, 5)) result.failed.push(`${label(item)}: 서버에 원본과 같은 파일이 보이지 않습니다.`);
  }

  if (target.kind === 'project') {
    if (result.failed.length) throw new Error(`올리지 못한 파일이 있어 작품을 덮어쓰지 않았습니다.\n${result.failed.join('\n')}`);
    // Saved projects name files by filename alone, like the editor's save.
    for (const item of media) for (const record of item.records) record.fileurl = null;
    const variables: Json = { id: target.id };
    for (const field of PROJECT_FIELDS) if (project[field] !== undefined) variables[field] = project[field];
    const data = await session.graphql<{ updateProject?: { status?: number; result?: { id?: string } } }>(
      'UPDATE_PROJECT', UPDATE_PROJECT, variables);
    if (data.updateProject?.result?.id !== target.id) throw new Error('엔트리가 작품 저장을 확인해 주지 않았습니다.');
    result.project = target.id;
  }
  for (const item of media) {
    (item.kind === 'picture' ? result.pictures : result.sounds).push({ ...item.records[0], fileurl: storedPath(item) });
  }
  return result;
}

/** An upper bound of the BSON size MongoDB gives a JSON value. */
export function bsonSize(value: unknown): number {
  const text = (string: string) => Buffer.byteLength(string, 'utf8');
  const element = (key: string, item: unknown): number => {
    if (item === undefined || typeof item === 'function') return 0;
    return 1 + text(key) + 1 + body(item);
  };
  const body = (item: unknown): number => {
    if (item === null || item === undefined) return 0;
    if (typeof item === 'string') return 4 + text(item) + 1;
    // An integer may be stored as int32 or int64, anything else as a double: 8 at most.
    if (typeof item === 'number') return 8;
    if (typeof item === 'boolean') return 1;
    let size = 5;
    if (Array.isArray(item)) item.forEach((entry, index) => { size += element(String(index), entry ?? null); });
    else for (const [key, entry] of Object.entries(item as Json)) size += element(key, entry);
    return size;
  };
  return body(value);
}

function checkSize(project: Json): void {
  const fields: Json = {};
  for (const field of PROJECT_FIELDS) if (project[field] !== undefined) fields[field] = project[field];
  const size = bsonSize(fields);
  if (size + BSON_SERVER_ROOM > BSON_LIMIT) {
    const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(2);
    throw new Error(`작품이 엔트리가 저장할 수 있는 크기를 넘습니다: 저장 형식(BSON)으로 ${mb(size)}MiB, 한도는 서버 여유분을 뺀 ${mb(BSON_LIMIT - BSON_SERVER_ROOM)}MiB입니다. 리스트나 블록을 줄이세요.`);
  }
}

/** Uploads `media` inside throwaway projects that are deleted at once. */
async function carry(session: EntrySession, media: Media[], result: UploadResult): Promise<void> {
  for (const batch of batches(media)) {
    const response = await session.upload('/rest/project/upload', importForm(carrierProject(batch), batch, 'assets.ent')) as Json;
    const id = response._id;
    try {
      checkNames(response, batch, result);
    } finally {
      if (typeof id === 'string') await deleteProject(session, id).catch(error => {
        result.warnings.push(`파일을 나르는 데 쓴 작품 ${id}을(를) 지우지 못했습니다: ${error instanceof Error ? error.message : error}`);
      });
    }
  }
}

async function readProject(session: EntrySession, id: string): Promise<{ user?: string; content: Json }> {
  const data = await session.graphql<{ project?: Json & { user?: { id?: string } } }>('SELECT_PROJECT',
    `query SELECT_PROJECT($id: ID!) { project(id: $id) { id user { id } ${PROJECT_FIELDS.join(' ')} } }`, { id });
  if (!data.project || data.project.id !== id) throw new Error(`작품 ${id}을(를) 찾지 못했습니다.`);
  const { user, ...content } = data.project;
  return { user: user?.id, content };
}

async function backup(id: string, content: Json, directory?: string): Promise<string> {
  const base = directory ?? path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'entropy', 'backups');
  await mkdir(base, { recursive: true, mode: 0o700 });
  const file = path.join(base, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await writeFile(file, JSON.stringify(content), { flag: 'wx', mode: 0o600 });
  return file;
}

/** A picture or sound with no file here, which must already be on Entry. */
interface Remote { kind: Kind; record: Json; where: string }

async function collectMedia(project: Json, files: Map<string, Buffer>, sounds: 'raw' | 'mp3', warnings: string[], remote: Remote[] = []): Promise<Media[]> {
  const media: Media[] = [];
  const byContent = new Map<string, Media>();
  const objects = Array.isArray(project.objects) ? project.objects as Json[] : [];
  for (const object of objects) {
    const sprite = object?.sprite as Json | undefined;
    for (const kind of ['picture', 'sound'] as const) {
      const list = sprite?.[kind === 'picture' ? 'pictures' : 'sounds'];
      if (!Array.isArray(list)) continue;
      for (const record of list as Json[]) {
        if (!record || typeof record.filename !== 'string') continue;
        const found = memberFor(record, kind, files);
        const where = `오브젝트 '${object.name ?? object.id}'의 ${kind === 'picture' ? '모양' : '소리'} '${record.name ?? record.id}'`;
        if (!found) {
          // Built-in Entry media (/lib/...) needs no upload.
          if (typeof record.fileurl === 'string' && record.fileurl.startsWith('/lib/')) continue;
          remote.push({ kind, record, where });
          continue;
        }
        const key = kind + createHash('sha256').update(found.bytes).digest('hex') + found.ext;
        const shared = byContent.get(key);
        if (shared) {
          shared.records.push(record);
          continue;
        }
        let { bytes, ext } = found;
        if (kind === 'sound') {
          const format = soundFormat(bytes);
          if (format !== 'mp3') {
            if (sounds === 'mp3') {
              bytes = await toMp3(bytes);
            } else {
              warnings.push(`${where}: ${format} 소리를 그대로 .mp3 이름으로 올립니다. 크롬과 파이어폭스는 재생하지만 사파리는 확인하지 않았습니다.`);
            }
          }
          // Entry's server stores only sounds named .mp3.
          ext = 'mp3';
        } else if (ext === 'jpeg') {
          ext = 'jpg';
        }
        const item: Media = { kind, records: [record], bytes, ext, name: String(record.filename) };
        if (!/^[a-z0-9]{4,64}$/i.test(item.name)) item.name = contentName(item.bytes, 0);
        byContent.set(key, item);
        media.push(item);
      }
    }
  }
  return media;
}

function memberFor(record: Json, kind: Kind, files: Map<string, Buffer>): { bytes: Buffer; ext: string } | undefined {
  const filename = String(record.filename);
  const fileurl = typeof record.fileurl === 'string' ? record.fileurl.replace(/^\.\//, '').replace(/^\/+/, '') : '';
  const extOf = (path: string) => /\.([a-z0-9]{1,8})$/i.exec(path)?.[1]?.toLowerCase();
  if (fileurl && files.has(fileurl)) return { bytes: files.get(fileurl)!, ext: extOf(fileurl) ?? defaultExt(record, kind) };
  const folder = kind === 'picture' ? 'image' : 'sound';
  for (const [path, bytes] of files) {
    const base = path.split('/').at(-1) ?? '';
    if (path.includes(`/${folder}/`) && base.startsWith(filename + '.')) return { bytes, ext: extOf(base) ?? defaultExt(record, kind) };
  }
  return undefined;
}

function defaultExt(record: Json, kind: Kind): string {
  if (kind === 'sound') return String(record.ext ?? '.mp3').replace(/^\./, '');
  return record.imageType === 'svg' ? 'svg' : 'png';
}

function soundFormat(bytes: Buffer): string {
  if (bytes.subarray(0, 4).toString('latin1') === 'fLaC') return 'FLAC';
  if (bytes.subarray(0, 4).toString('latin1') === 'OggS') return 'OGG';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF') return 'WAV';
  if (bytes.subarray(0, 3).toString('latin1') === 'ID3' || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return 'mp3';
  return '알 수 없는 형식의';
}

function toMp3(bytes: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-loglevel', 'error', '-i', 'pipe:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '320k', '-f', 'mp3', 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', () => reject(new Error('소리를 MP3로 바꾸려면 ffmpeg가 필요합니다. --mp3를 빼면 원본을 그대로 올립니다.')));
    child.on('close', code => code === 0 && out.length ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg가 소리를 바꾸지 못했습니다. ${Buffer.concat(err).toString().trim()}`)));
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}

function contentName(bytes: Buffer, attempt: number): string {
  const digest = createHash('sha256').update(bytes).digest('hex');
  return attempt === 0 ? digest.slice(0, 32) : digest.slice(32, 64);
}

function storedPath(item: Media): string {
  const { name } = item;
  return item.kind === 'picture'
    ? `/uploads/${name.slice(0, 2)}/${name.slice(2, 4)}/image/${name}.${item.ext}`
    : `/uploads/${name.slice(0, 2)}/${name.slice(2, 4)}/${name}.${item.ext}`;
}

function needsEditorUpload(item: Media): boolean {
  return item.kind === 'picture' && item.ext === 'svg';
}

/** The filename in the reply of /rest/picture/upload, whichever shape it has. */
export function uploadedFilename(response: unknown): string | undefined {
  const rows = Array.isArray(response) ? response : (response as { uploads?: unknown })?.uploads ?? [response];
  const row = (Array.isArray(rows) ? rows[0] : undefined) as { filename?: unknown } | undefined;
  const name = row?.filename;
  return typeof name === 'string' && /^[a-z0-9]{4,64}$/i.test(name) ? name : undefined;
}

/** Uploads an SVG through the editor and waits until both .svg and .png are served. */
async function uploadSvg(session: EntrySession, item: Media, request: typeof fetch, result: UploadResult): Promise<void> {
  const form = new FormData();
  form.set('type', 'user');
  form.set('uploadFile0', new File([new Uint8Array(item.bytes)], `${String(item.records[0]!.name ?? 'image').replace(/[\\/]/g, '_')}.svg`, { type: 'image/svg+xml' }));
  let filename: string | undefined;
  try {
    filename = uploadedFilename(await session.upload('/rest/picture/upload', form));
  } catch (error) {
    result.failed.push(`${label(item)}: ${error instanceof Error ? error.message : error}`);
    return;
  }
  if (!filename) {
    result.failed.push(`${label(item)}: 엔트리가 올린 파일의 이름을 돌려주지 않았습니다.`);
    return;
  }
  item.name = filename;
  if (!await storedSame(item, request, 5)) result.failed.push(`${label(item)}: 서버에 올린 SVG가 보이지 않습니다.`);
  if (!await mediaServed({ ...item, ext: 'png' }, request, 5)) result.failed.push(`${label(item)}: 엔트리가 PNG를 만들지 않았습니다.`);
}

async function mediaServed(item: Media, request: typeof fetch, attempts: number): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetchMedia(item, request, 'HEAD');
    await response.body?.cancel().catch(() => {});
    if (response.ok) return true;
    if (attempt >= attempts) return false;
    await new Promise(resolve => setTimeout(resolve, attempt * 1000));
  }
}

/** Leaves `item.name` free or holding these bytes; returns which. */
async function claimName(item: Media, request: typeof fetch, claimed: Set<string>): Promise<'free' | 'stored'> {
  const candidates = [item.name, contentName(item.bytes, 0), contentName(item.bytes, 1)];
  for (const name of [...new Set(candidates)]) {
    // Two different files of this .ent may share a name; only one can have it.
    if (claimed.has(name)) continue;
    item.name = name;
    const state = await serverState(item, request);
    if (state !== 'taken') {
      claimed.add(name);
      return state;
    }
  }
  throw new Error(`${label(item)}: 쓸 수 있는 파일 이름을 찾지 못했습니다.`);
}

async function serverState(item: Media, request: typeof fetch): Promise<'free' | 'stored' | 'taken'> {
  const response = await fetchMedia(item, request, 'HEAD');
  if (response.status === 404) return 'free';
  if (!response.ok) throw new Error(`${label(item)}: 서버의 파일을 확인하지 못했습니다 (HTTP ${response.status}).`);
  if (item.ext !== 'svg' && Number(response.headers.get('content-length')) !== item.bytes.length) return 'taken';
  return await storedSame(item, request, 1) ? 'stored' : 'taken';
}

async function storedSame(item: Media, request: typeof fetch, attempts: number): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetchMedia(item, request, 'GET');
    if (response.ok) {
      const bytes = Buffer.from(await response.arrayBuffer());
      if (sameMedia(item, bytes)) return true;
    } else {
      await response.body?.cancel().catch(() => {});
    }
    if (attempt >= attempts) return false;
    await new Promise(resolve => setTimeout(resolve, attempt * 1000));
  }
}

/**
 * The CDN serves SVGs after Entry re-serialized them: `<path/>` becomes
 * `<path></path>` and the final newline goes. Such a file is the same picture,
 * so an SVG is compared by its normalized text; every other file byte for byte.
 */
export function sameMedia(item: Pick<Media, 'ext' | 'bytes'>, stored: Buffer): boolean {
  if (stored.equals(item.bytes)) return true;
  if (item.ext !== 'svg') return false;
  return normalizeSvg(stored) === normalizeSvg(item.bytes);
}

function normalizeSvg(bytes: Buffer): string {
  return bytes.toString('utf-8').trim().replace(/<([A-Za-z][\w:.-]*)((?:\s[^<>]*?)?)\s*\/>/g, '<$1$2></$1>');
}

async function fetchMedia(item: Media, request: typeof fetch, method: 'GET' | 'HEAD'): Promise<Response> {
  // A query string keeps a cached "not found" from an earlier check out of the way.
  const fresh = `?v=${randomBytes(6).toString('hex')}`;
  for (let attempt = 1; ; attempt++) {
    const response = await request(MEDIA_CDN + storedPath(item) + fresh, { method, redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (response.status !== 429 && response.status < 500) return response;
    if (attempt >= 5) return response;
    await response.body?.cancel().catch(() => {});
    const after = Number(response.headers.get('retry-after'));
    await new Promise(resolve => setTimeout(resolve, after > 0 ? Math.min(after, 30) * 1000 : 500 * 2 ** attempt));
  }
}

function archivePath(item: Media): string {
  return `temp/${item.name.slice(0, 2)}/${item.name.slice(2, 4)}/${item.kind === 'picture' ? 'image' : 'sound'}/${item.name}.${item.ext}`;
}

function applyName(item: Media): void {
  for (const record of item.records) {
    record.filename = item.name;
    record.fileurl = archivePath(item);
    if (item.kind === 'sound') record.ext = '.' + item.ext;
    else record.imageType = item.ext;
    delete record.thumbUrl;
  }
}

function importForm(project: Json, media: Media[], name: string): FormData {
  const files = media.map(item => ({ name: archivePath(item), data: item.bytes }));
  const tar = makeTar([{ name: 'temp/project.json', data: Buffer.from(JSON.stringify(project)) }, ...files]);
  const form = new FormData();
  form.append('projects', new File([new Uint8Array(gzipSync(tar))], name, { type: 'application/octet-stream' }));
  return form;
}

function carrierProject(media: Media[]): Json {
  const id = () => randomBytes(3).toString('hex').slice(0, 4);
  const scene = id();
  const pictures = media.filter(item => item.kind === 'picture').map(item => ({ ...item.records[0], id: id() }));
  const sounds = media.filter(item => item.kind === 'sound').map(item => ({ ...item.records[0], id: id() }));
  return {
    name: 'entropy assets', speed: 60, scenes: [{ id: scene, name: '장면 1' }], variables: [], messages: [], functions: [], tables: [],
    interface: {}, expansionBlocks: [], aiUtilizeBlocks: [], hardwareLiteBlocks: [], externalModules: [], externalModulesLite: [],
    objects: [{
      id: id(), name: 'assets', objectType: 'sprite', rotateMethod: 'free', scene, script: '[]', lock: false,
      selectedPictureId: pictures[0]?.id ?? null,
      entity: { x: 0, y: 0, regX: 0, regY: 0, scaleX: 1, scaleY: 1, rotation: 0, direction: 90, width: 1, height: 1, visible: true },
      sprite: { pictures, sounds },
    }],
  };
}

function* batches(media: Media[]): Generator<Media[]> {
  let batch: Media[] = [];
  let size = 0;
  for (const item of media) {
    if (batch.length && size + item.bytes.length > MAX_IMPORT_BYTES) { yield batch; batch = []; size = 0; }
    batch.push(item);
    size += item.bytes.length;
  }
  if (batch.length) yield batch;
}

/** The import must keep every name it was given; anything else is reported. */
function checkNames(response: Json, media: Media[], result: UploadResult): void {
  const objects = Array.isArray(response.objects) ? response.objects as Json[] : [];
  const names = new Set<string>();
  for (const object of objects) {
    const sprite = object.sprite as Json | undefined;
    for (const list of [sprite?.pictures, sprite?.sounds]) {
      if (Array.isArray(list)) for (const record of list as Json[]) names.add(String(record.filename));
    }
  }
  for (const item of media) if (!names.has(item.name)) result.failed.push(`${label(item)}: 엔트리가 이 파일을 받지 않았습니다.`);
}

async function deleteProject(session: EntrySession, id: string): Promise<void> {
  const data = await session.graphql<{ deleteProject?: { status?: number } }>('DELETE_PROJECT',
    'mutation DELETE_PROJECT($id: ID!) { deleteProject(id: $id) { status result } }', { id });
  if (data.deleteProject?.status !== 0) throw new Error('삭제 응답이 올바르지 않습니다.');
}

function label(item: Media): string {
  return `${item.kind === 'picture' ? '모양' : '소리'} '${item.records[0]!.name ?? item.name}'`;
}
