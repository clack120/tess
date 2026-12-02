import { entryArchiveProject, imageModelAssets } from '@entropy/core/entry-archive';
import { fetchAsset, beginAssetBulk, endAssetBulk } from '../../../vm/src/web/fetch-retry.ts';
import type { EntryWork } from './entry-project.ts';
import { localArchiveWorkerSource } from './local-archive-worker.ts';

export function localArchiveProject(work: EntryWork) {
  return entryArchiveProject(work, location.origin);
}

export async function createLocalArchive(work: EntryWork, signal: AbortSignal,
  progress: (done: number, total: number) => void = () => {}): Promise<Blob> {
  signal.throwIfAborted();
  const { project, assets } = localArchiveProject(work);
  const preload = new Map<string, Blob>();
  const learning = work.learning;
  if ((learning?.type === 'image' || learning?.type === 'regression' || learning?.type === 'logisticRegression') && learning.isActive !== false && typeof learning.url === 'string') {
    const folder = learning.url.replace(/^\/+|\/+$/g, '');
    if (!/^learning\/models\/[\w/-]+$/.test(folder) || folder.split('/').includes('..')) throw new Error('AI 이미지 모델 주소가 올바르지 않습니다.');
    const name = `${folder}/model.json`;
    const blob = await (await fetchAsset(`${location.origin}/uploads/${name}`, signal)).blob();
    if (blob.size > 16 * 1024 * 1024) throw new Error('AI 이미지 모델 파일이 너무 큽니다.');
    let manifest: unknown;
    try { manifest = JSON.parse(await blob.text()); } catch { throw new Error('AI 이미지 모델 파일이 올바르지 않습니다.'); }
    assets.push(...imageModelAssets({ learning }, location.origin, manifest));
    preload.set(name, blob);
  }
  const url = URL.createObjectURL(new Blob([localArchiveWorkerSource()], { type: 'text/javascript' }));
  let worker: Worker;
  try { worker = new Worker(url); } finally { URL.revokeObjectURL(url); }
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const chunks: ArrayBuffer[] = [];
    let finished = false;
    beginAssetBulk();
    const finish = (error?: unknown) => {
      if (finished) return;
      finished = true; controller.abort(); signal.removeEventListener('abort', abort);
      worker.terminate(); endAssetBulk();
      if (error !== undefined) reject(error); else resolve(new Blob(chunks, { type: 'application/octet-stream' }));
    };
    const abort = () => finish(signal.reason ?? new DOMException('취소했습니다', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = event => { event.preventDefault(); finish(new Error(event.message || '파일 압축기를 실행하지 못했습니다.')); };
    worker.onmessage = event => {
      if (finished) return;
      const data = event.data;
      if (data.type === 'chunk') chunks.push(data.bytes);
      else if (data.type === 'done') finish();
      else if (data.type === 'error') finish(new Error(data.message));
      else if (data.type === 'progress') progress(data.done, data.total);
      else if (data.type === 'asset') {
        const asset = assets[data.id];
        if (!asset) { finish(new Error('저장할 파일을 찾지 못했습니다.')); return; }
        const saved = preload.get(asset.name);
        if (saved) { worker.postMessage({ type: 'asset', id: data.id, blob: saved }); return; }
        void fetchAsset(asset.url, controller.signal).then(response => response.blob()).then(blob => {
          if (!finished) worker.postMessage({ type: 'asset', id: data.id, blob });
        }).catch(error => {
          if (!finished) {
            const message = error instanceof Error ? error.message : String(error);
            const status = /\bHTTP (\d{3})\b/.exec(message)?.[1];
            if (asset.optional && (status === '404' || status === '410')) {
              worker.postMessage({ type: 'asset', id: data.id });
              return;
            }
            const reason = status ? `파일을 받지 못했습니다 (HTTP ${status}).` : `파일을 받지 못했습니다: ${message}`;
            finish(new Error(`${asset.label}\n파일: ${asset.name.split('/').at(-1)}\n${reason}`));
          }
        });
      }
    };
    try { signal.throwIfAborted(); worker.postMessage({ type: 'start', project, names: assets.map(asset => asset.name) }); }
    catch (error) { finish(error); }
  });
}
