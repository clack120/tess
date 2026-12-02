import { createReadStream } from 'node:fs';
import { link, mkdtemp, open, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { entryArchiveBytes, entryArchiveProject, imageModelAssets, type EntryArchiveAsset } from '@entropy/core/entry-archive';

const ENTRY = 'https://playentry.org';
const REQUEST_LIMIT = 128 * 1024 * 1024;
const ARCHIVE_LIMIT = 16 * 1024 * 1024 * 1024;
const ATTEMPTS = 3;
const MEDIA_ATTEMPTS = 6;
const MEDIA_PARALLEL = 16;
// Entry's site loads uploads from this CDN; playentry.org/uploads answers 429 to bursts.
const MEDIA_CDN = 'https://entry-cdn.pstatic.net';
const ATTEMPT_TIMEOUT_MS = 180_000;
const ASSET_TIMEOUT_MS = 60_000;
const PROJECT_QUERY = `query SELECT_PROJECT($id: ID!, $groupId: ID) {
  project(id: $id, groupId: $groupId) {
    id name speed objects variables messages functions tables scenes interface
    expansionBlocks aiUtilizeBlocks hardwareLiteBlocks learning isPracticalCourse parent { id }
  }
}`;

export interface EntryDownloadRequest {
  name: string;
  content: { name?: string; objects: unknown[]; scenes: unknown[] };
}

class Retryable extends Error {}

async function readBody(input: string): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  const stream = input === '-' ? process.stdin : createReadStream(input);
  for await (const part of stream) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.byteLength;
    if (size > REQUEST_LIMIT) throw new Error('다운로드 요청 JSON이 너무 큽니다.');
    parts.push(chunk);
  }
  return Buffer.concat(parts, size).toString('utf-8');
}

function projectInput(input: string): string | undefined {
  if (/^[a-f0-9]{24}$/i.test(input)) return input;
  if (!/^https?:\/\//i.test(input)) return undefined;
  const url = new URL(input);
  const id = /^\/(?:ws|project)\/([a-f0-9]{24})\/?$/i.exec(url.pathname)?.[1];
  if (url.origin !== ENTRY || url.username || url.password || !id) {
    throw new Error('playentry.org 작품 주소를 입력하세요.');
  }
  return id;
}

async function boundedText(response: Response, limit: number): Promise<string> {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new Error('엔트리 응답을 읽을 수 없거나 크기 제한을 초과했습니다.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('엔트리 응답이 너무 큽니다.');
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return parts.join('');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function requestSavedProject(id: string, request: typeof fetch = fetch): Promise<string> {
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new Error('엔트리 작품 ID가 올바르지 않습니다.');
  const referer = `${ENTRY}/ws/${id}?type=normal&mode=block&lang=ko`;
  const page = await request(referer, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!page.ok) {
    await page.body?.cancel().catch(() => {});
    throw new Error(`엔트리 작품 페이지를 열지 못했습니다 (HTTP ${page.status}).`);
  }
  const html = await boundedText(page, 4 * 1024 * 1024);
  const csrf = /<meta\s+name=["']csrf-token["']\s+content=["']([^"']+)["']/i.exec(html)?.[1];
  const cookie = page.headers.getSetCookie().map(value => value.split(';', 1)[0]!)
    .find(value => value.startsWith('_csrf='));
  if (!csrf || !cookie) throw new Error('엔트리의 작품 조회 정보를 찾지 못했습니다.');
  const response = await request(`${ENTRY}/graphql/SELECT_PROJECT`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'csrf-token': csrf, cookie, origin: ENTRY, referer },
    body: JSON.stringify({ query: PROJECT_QUERY, variables: { id, groupId: null } }),
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`엔트리에서 작품을 읽지 못했습니다 (HTTP ${response.status}).`);
  }
  const { data, errors } = JSON.parse(await boundedText(response, REQUEST_LIMIT));
  const project = data?.project;
  if (errors?.length || project?.id !== id || typeof project?.name !== 'string') {
    throw new Error('공개 저장본을 열지 못했습니다. 편집기에서 서버 요청 JSON을 저장해 주세요.');
  }
  const { id: parent, parent: savedParent, learning, ...content } = project;
  return JSON.stringify({
    content: {
      ...content, externalModules: [], externalModulesLite: [],
      ...(learning == null ? {} : { learning }),
      likeCnt: 0, visit: 0, isopen: false,
      isPracticalCourse: content.isPracticalCourse === true, parent, origin: savedParent?.id || parent,
    },
    name: content.name,
  });
}

export function readDownloadRequest(text: string): EntryDownloadRequest {
  const data = JSON.parse(text) as Partial<EntryDownloadRequest> | null;
  if (!data || typeof data.name !== 'string' || !data.content ||
      !Array.isArray(data.content.objects) || !Array.isArray(data.content.scenes)) {
    throw new Error('엔트리 다운로드 요청의 content와 name이 필요합니다.');
  }
  return { name: data.name, content: data.content };
}

function outputName(name: string): string {
  const base = name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.ent$/i, '').trim();
  return (Array.from(base).slice(0, 75).join('') || '작품') + '.ent';
}

async function fetchArchive(body: string, signal: AbortSignal, request: typeof fetch): Promise<Response> {
  let response: Response;
  try {
    response = await request(`${ENTRY}/rest/project/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ENTRY, referer: `${ENTRY}/ws/new` },
      body,
      redirect: 'error',
      signal,
    });
  } catch (error) {
    throw new Retryable(signal.aborted ? '엔트리 서버 응답 시간이 초과됐습니다.' : '엔트리 서버에 연결하지 못했습니다.', { cause: error });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const message = `엔트리 다운로드가 실패했습니다 (HTTP ${response.status}).`;
    if (response.status === 408 || response.status === 429 || response.status >= 500) throw new Retryable(message);
    throw new Error(message);
  }
  return response;
}

async function saveResponse(response: Response, part: string, signal: AbortSignal): Promise<number> {
  if (!response.body) throw new Retryable('엔트리 서버가 파일을 보내지 않았습니다.');
  const reader = response.body.getReader();
  try {
    const expected = Number(response.headers.get('content-length')) || 0;
    if (expected > ARCHIVE_LIMIT) throw new Error('다운로드 파일이 너무 큽니다.');
    const file = await open(part, 'w', 0o600);
    try {
      const prefix = Buffer.alloc(3);
      let offset = 0;
      for (;;) {
        let item: ReadableStreamReadResult<Uint8Array>;
        try {
          item = await reader.read();
        } catch (error) {
          throw new Retryable(signal.aborted ? '엔트리 파일을 받는 시간이 초과됐습니다.' : '파일을 받는 중 연결이 끊겼습니다.', { cause: error });
        }
        if (item.done) break;
        const chunk = item.value;
        if (offset + chunk.byteLength > ARCHIVE_LIMIT) throw new Error('다운로드 파일이 너무 큽니다.');
        if (offset < prefix.length) {
          prefix.set(chunk.subarray(0, prefix.length - offset), offset);
          if (offset + chunk.byteLength >= prefix.length &&
              (prefix[0] !== 0x1f || prefix[1] !== 0x8b || prefix[2] !== 8)) {
            throw new Error('서버 응답이 .ent 압축 파일이 아닙니다.');
          }
        }
        await file.writeFile(chunk);
        offset += chunk.byteLength;
      }
      if (offset < 18 || (expected && !response.headers.has('content-encoding') && expected !== offset)) {
        throw new Retryable('엔트리 파일을 끝까지 받지 못했습니다.');
      }
      await file.sync();
      return offset;
    } finally {
      await file.close();
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function writeDownload(target: string, write: (part: string) => Promise<number>): Promise<number> {
  const exists = await stat(target).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  if (exists) throw new Error(`출력 파일이 이미 있습니다: ${target}`);
  const directory = await mkdtemp(path.join(path.dirname(path.resolve(target)), '.entry-download-'));
  const part = path.join(directory, 'archive.part');
  try {
    const size = await write(part);
    await link(part, target);
    return size;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function downloadEntryArchive(
  body: string,
  target: string,
  options: { fetch?: typeof fetch; retry?: (message: string, attempt: number) => void; retryDelayMs?: number } = {},
): Promise<number> {
  readDownloadRequest(body);
  return writeDownload(target, async part => {
    for (let attempt = 1; ; ++attempt) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
      try {
        const response = await fetchArchive(body, controller.signal, options.fetch ?? fetch);
        return await saveResponse(response, part, controller.signal);
      } catch (error) {
        if (!(error instanceof Retryable) || attempt >= ATTEMPTS) throw error;
        options.retry?.(error.message, attempt);
        await new Promise(resolve => setTimeout(resolve, options.retryDelayMs ?? attempt * 1000));
      } finally {
        clearTimeout(timeout);
      }
    }
  });
}

/** The CDN copy of a playentry.org upload, which serves the same bytes. */
function cdnUrl(url: string): string {
  return url.startsWith(`${ENTRY}/uploads/`) ? MEDIA_CDN + url.slice(ENTRY.length) : url;
}

async function downloadAsset(
  asset: EntryArchiveAsset,
  signal: AbortSignal,
  request: typeof fetch,
  missing?: string[],
): Promise<Blob | undefined> {
  const label = `${asset.label}\n파일: ${asset.name.split('/').at(-1)}`;
  const sources = [...new Set([cdnUrl(asset.url), asset.url])];
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    let status: number | undefined;
    let failure: unknown;
    let wait = Math.min(8000, 500 * 2 ** (attempt - 1));
    // The CDN first; the origin when the CDN has nothing.
    for (const url of sources) {
      try {
        const response = await request(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(ASSET_TIMEOUT_MS)]) });
        if (response.ok) return await response.blob();
        await response.body?.cancel().catch(() => {});
        status = response.status;
        const after = Number(response.headers.get('retry-after'));
        if (status === 429 && after > 0) wait = Math.min(after, 60) * 1000;
      } catch (error) {
        signal.throwIfAborted();
        failure = error;
        status = undefined;
      }
      if (status !== 404 && status !== 410) break;
    }
    // A file the server no longer has: Entry's player runs without it too.
    if (status === 404 || status === 410) {
      if (asset.optional) return;
      // Only pictures and sounds; a learning model is part of how the project runs.
      if (missing && asset.name.startsWith('temp/')) {
        missing.push(label.replace('\n', ' — '));
        return;
      }
    }
    const retry = status === undefined || status === 408 || status === 429 || status >= 500;
    if (!retry || attempt >= (missing ? MEDIA_ATTEMPTS : ATTEMPTS)) {
      const reason = status ? `파일을 받지 못했습니다 (HTTP ${status}).` : '미디어에 연결하지 못했거나 전송 시간이 초과됐습니다.';
      throw new Error(`${label}\n${reason}`, { cause: failure });
    }
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

export async function assembleEntryArchive(
  body: string,
  target: string,
  options: { fetch?: typeof fetch; progress?: (done: number, total: number) => void; missing?: string[] } = {},
): Promise<number> {
  const { name, content } = readDownloadRequest(body);
  const { project, assets } = entryArchiveProject({ ...content, name: content.name ?? name }, ENTRY);
  const learning = (content as { learning?: { type?: string; isActive?: boolean; url?: string } }).learning;
  const preload = new Map<string, Blob>();
  if ((learning?.type === 'image' || learning?.type === 'regression' || learning?.type === 'logisticRegression') && learning.isActive !== false && typeof learning.url === 'string') {
    const folder = learning.url.replace(/^\/+|\/+$/g, '');
    if (!/^learning\/models\/[\w/-]+$/.test(folder) || folder.split('/').includes('..')) throw new Error('AI 이미지 모델 주소가 올바르지 않습니다.');
    const model: EntryArchiveAsset = { name: `${folder}/model.json`, url: `${ENTRY}/uploads/${folder}/model.json`, label: 'AI 이미지 학습 모델' };
    const blob = await downloadAsset(model, AbortSignal.timeout(ASSET_TIMEOUT_MS), options.fetch ?? fetch);
    if (!blob || blob.size > 16 * 1024 * 1024) throw new Error('AI 이미지 모델 파일 크기가 올바르지 않습니다.');
    let manifest: unknown;
    try { manifest = JSON.parse(await blob.text()); } catch { throw new Error('AI 이미지 모델 파일이 올바르지 않습니다.'); }
    assets.push(...imageModelAssets({ learning }, ENTRY, manifest));
    preload.set(model.name, blob);
  }
  return writeDownload(target, async part => {
    const file = await open(part, 'wx', 0o600);
    const controller = new AbortController();
    const bytes = entryArchiveBytes(project, assets.map(asset => asset.name), id =>
      Promise.resolve(preload.get(assets[id]!.name) ?? downloadAsset(assets[id]!, controller.signal, options.fetch ?? fetch, options.missing)),
      options.progress, undefined, MEDIA_PARALLEL);
    try {
      let size = 0;
      for (;;) {
        const chunk = await bytes.next();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > ARCHIVE_LIMIT) throw new Error('다운로드 파일이 너무 큽니다.');
        await file.writeFile(chunk.value);
      }
      await file.sync();
      return size;
    } finally {
      controller.abort();
      await bytes.return(undefined).finally(() => file.close());
    }
  });
}

export async function runDownload(input: string, output?: string, mode: 'server' | 'local' = 'local'): Promise<number> {
  try {
    const id = projectInput(input);
    const body = id ? await requestSavedProject(id) : await readBody(input);
    const payload = readDownloadRequest(body);
    const target = output ?? outputName(payload.name);
    let reportedAt = 0;
    const missing: string[] = [];
    const bytes = mode === 'server'
      ? await downloadEntryArchive(body, target, {
        retry: (reason, attempt) => console.error(`${reason} 다시 시도합니다 (${attempt + 1}/${ATTEMPTS}).`),
      })
      : await assembleEntryArchive(body, target, {
        progress: (done, total) => {
          const now = Date.now();
          if (done === total || now - reportedAt >= 1500) {
            console.error(`미디어 ${done.toLocaleString()} / ${total.toLocaleString()}`);
            reportedAt = now;
          }
        },
        missing,
      });
    for (const file of missing) console.error(`서버에 없는 파일을 빼고 만들었습니다: ${file}`);
    console.log(`${target} (${bytes.toLocaleString()} B)`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
