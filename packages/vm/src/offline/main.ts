import { loadTextures } from 'pixi.js';
import { boot, type BootOptions, type EntropyHandle } from '../web/boot.ts';
import { mountInspector } from '../web/inspector.ts';
import { readArchive, projectFromArchive, offlineModel, offlineImageModel } from './archive.ts';

declare const OFFLINE_BUILTINS: Record<string, string>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $<HTMLDivElement>('stage');
const status = $<HTMLParagraphElement>('status');
const dropLabel = $<HTMLParagraphElement>('drop-label');
const input = $<HTMLInputElement>('file');
const menu = $<HTMLElement>('menu');
const start = $<HTMLButtonElement>('start');
const stop = $<HTMLButtonElement>('stop');
const pause = $<HTMLButtonElement>('pause');
const debug = $<HTMLButtonElement>('debug');
let handle: EntropyHandle | undefined;
let inspector: ReturnType<typeof mountInspector> | undefined;
let controller: AbortController | undefined;
let generation = 0;
let media = new Map<string, { data: Uint8Array; type: string }>();
let model = new Map<string, Uint8Array>();

const decode = (encoded: string) => Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
// Khaiii resolves its WASM from the script URL, so use a blob for the embedded script
// and serve its resource requests from the offline bundle's in-memory files.
(window as unknown as { __entropyKhaiiiScript: string }).__entropyKhaiiiScript = URL.createObjectURL(
  new Blob([decode(OFFLINE_BUILTINS['khaiii/khaiii.js']!) as Uint8Array<ArrayBuffer>], { type: 'text/javascript' }),
);
(window as unknown as { __entropyTensorFlowScript: string }).__entropyTensorFlowScript = URL.createObjectURL(
  new Blob([decode(OFFLINE_BUILTINS['tensorflow/tf.min.js']!) as Uint8Array<ArrayBuffer>], { type: 'text/javascript' }),
);
(window as unknown as { __entropySvmScript: string }).__entropySvmScript = URL.createObjectURL(
  new Blob([decode(OFFLINE_BUILTINS['libsvm/libsvm.js']!) as Uint8Array<ArrayBuffer>], { type: 'text/javascript' }),
);

// The synthetic URLs keep file extensions for Pixi and remain unique across works.
const originalFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const found = media.get(new URL(url, document.baseURI).href);
  if (found) return Promise.resolve(new Response(found.data as Uint8Array<ArrayBuffer>, { headers: { 'content-type': found.type } }));
  const pathname = new URL(url, document.baseURI).pathname;
  const resource = /(?:^|\/)vm\/khaiii\/(resources\/[^/]+)$/.exec(pathname)?.[1];
  const key = resource ? `khaiii/${resource}` : pathname.endsWith('/libkhaiii.wasm') ? 'khaiii/libkhaiii.wasm' : '';
  if (key && OFFLINE_BUILTINS[key]) return Promise.resolve(new Response(decode(OFFLINE_BUILTINS[key]) as Uint8Array<ArrayBuffer>, {
    headers: { 'content-type': key.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' },
  }));
  const cachedModel = model.get(new URL(url, document.baseURI).href);
  if (cachedModel) return Promise.resolve(new Response(cachedModel as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/json' } }));
  if (/^(?:blob:|data:)/i.test(url)) return originalFetch(input, init);
  return Promise.resolve(new Response('Offline', { status: 404 }));
};
if (loadTextures.config) loadTextures.config.preferWorkers = false;

const mime = (name: string) => {
  const ext = name.split('.').at(-1)?.toLowerCase();
  return ({ svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4' } as Record<string, string>)[ext ?? ''] ?? 'application/octet-stream';
};

function builtin(name: string): Uint8Array | undefined {
  const match = /(?:^|\/)bower_components\/[^/]+\/(images\/(?:media\/[^/]+|_1x1\.png))$/.exec(name);
  const encoded = match && OFFLINE_BUILTINS[match[1]];
  return encoded ? Uint8Array.from(atob(encoded), char => char.charCodeAt(0)) : undefined;
}

function prepare(project: Record<string, unknown>, files: Map<string, Uint8Array>, id: number): string[] {
  const missing = new Set<string>();
  const rewritten = new Map<string, string>();
  let index = 0;
  const mediaUrl = (url: string) => {
    if (!url || /^(?:data:|blob:)/i.test(url)) return url;
    const old = rewritten.get(url);
    if (old) return old;
    let clean = url.split(/[?#]/, 1)[0].replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
    try { clean = decodeURIComponent(clean); } catch { /* Preserve malformed escapes for an exact lookup. */ }
    const exact = files.get(clean);
    const matches = exact ? [] : [...files.keys()].filter(name => clean.endsWith('/' + name));
    const data = exact ?? (matches.length === 1 ? files.get(matches[0]) : undefined) ?? builtin(clean);
    const suffix = clean.split('/').at(-1) || 'asset';
    const next = new URL(`__entropy_media__/${id}/${index++}/${encodeURIComponent(suffix)}`, document.baseURI).href;
    if (data) media.set(next, { data, type: mime(suffix) });
    else missing.add(url);
    rewritten.set(url, next);
    return next;
  };
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if ((key === 'fileurl' || key === 'pngurl') && typeof item === 'string') (value as Record<string, unknown>)[key] = mediaUrl(item);
      else visit(item);
    }
  };
  visit(project);
  return [...missing];
}

async function open(file: File): Promise<void> {
  const id = ++generation;
  inspector?.dispose();
  inspector = undefined;
  controller?.abort();
  handle?.dispose();
  handle = undefined;
  media = new Map();
  model = new Map();
  controller = new AbortController();
  const signal = controller.signal;
  menu.hidden = true;
  status.hidden = false;
  status.textContent = '작품 파일을 읽는 중…';
  try {
    const entries = await readArchive(new Uint8Array(await file.arrayBuffer()));
    signal.throwIfAborted();
    const { project, files } = projectFromArchive(entries);
    const learning = project.learning as { type?: unknown; isActive?: unknown } | undefined;
    const savedModel = offlineModel(project, files);
    if (savedModel) model.set(savedModel.url, savedModel.data);
    const savedImage = offlineImageModel(project, files);
    if (savedImage) for (const [url, data] of savedImage) model.set(url, data);
    const missing = prepare(project, files, id);
    // Pixi draws text on canvas, so load the families used by the work before its first frame.
    const content = JSON.stringify(project).toLowerCase();
    const fonts = [...document.fonts].filter(face => face.family === 'Nanum Gothic' || content.includes(face.family.toLowerCase()));
    await Promise.all(fonts.map(face => face.load()));
    signal.throwIfAborted();
    status.textContent = '실행기를 준비하는 중…';
    const loaded = await boot({
      project: project as unknown as NonNullable<BootOptions['project']>,
      container: stage, signal, autoStart: false,
      onProgress: (done, total) => { if (id === generation) status.textContent = `모양과 소리 불러오는 중 ${done}/${total}`; },
    });
    signal.throwIfAborted();
    handle = loaded;
    inspector = mountInspector(stage, loaded);
    dropLabel.hidden = true;
    const warnings: string[] = [];
    if (missing.length) warnings.push(`파일에 없는 모양·소리 ${missing.length}개: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ' …' : ''}`);
    if ((learning?.type === 'text' || learning?.type === 'number' || learning?.type === 'image' || learning?.type === 'regression' || learning?.type === 'logisticRegression' || learning?.type === 'decisionTree' || learning?.type === 'svm') && learning.isActive !== false && model.size === 0) warnings.push('작품 파일에 AI 학습 모델이 없어 오프라인에서 예측을 실행할 수 없습니다.');
    status.textContent = warnings.join(' ');
    status.hidden = warnings.length === 0;
    loaded.start();
  } catch (error) {
    if (signal.aborted) return;
    dropLabel.hidden = false;
    status.textContent = `열지 못했습니다: ${error instanceof Error ? error.message : String(error)}`;
  }
}

input.addEventListener('change', () => { const file = input.files?.[0]; input.value = ''; if (file) void open(file); });
document.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
document.addEventListener('drop', event => {
  event.preventDefault();
  const file = event.dataTransfer?.files[0];
  if (file) void open(file);
});
start.addEventListener('click', () => handle?.start());
stop.addEventListener('click', () => handle?.stop());
pause.addEventListener('click', () => handle?.pause());
debug.addEventListener('click', () => inspector?.toggle());
document.addEventListener('pointerdown', event => {
  if (event.button === 2 && event.target instanceof Element && !event.target.closest('input,textarea,select,dialog,.entropy-inspector')) {
    event.preventDefault(); event.stopPropagation();
  } else if (!menu.contains(event.target as Node)) menu.hidden = true;
}, true);
document.addEventListener('contextmenu', event => {
  if (event.target instanceof Element && event.target.closest('input,textarea,select,dialog,.entropy-inspector')) return;
  event.preventDefault();
  start.disabled = !handle || handle.vm.state === 'run';
  stop.disabled = !handle || handle.vm.state === 'stop';
  pause.disabled = !handle || handle.vm.state !== 'run';
  debug.disabled = !handle;
  menu.hidden = false;
  menu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - menu.offsetWidth))}px`;
  menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - menu.offsetHeight))}px`;
});
menu.addEventListener('click', () => { menu.hidden = true; });
document.addEventListener('keydown', event => { if (event.key === 'Escape') menu.hidden = true; });
