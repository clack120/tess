import type { ImageTensorFlow } from '../runtime/image-learning.ts';
import { hasCompressedAssets, unpackAsset } from './embedded-assets.ts';

let pending: Promise<ImageTensorFlow> | undefined;

// The host supplies a local, pinned TensorFlow bundle; no remote scripts are needed.
export function loadTensorFlow(): Promise<ImageTensorFlow> {
  if (!pending) pending = (async () => {
    const globals = window as unknown as { tf?: ImageTensorFlow; __entropyTensorFlowScript?: string; Entry?: { aiLearning?: unknown } };
    // Entry and Tess may load the same Layers model simultaneously. TensorFlow
    // shares named variables across bundles in one JS realm, so isolate Tess
    // when Entry is present instead of destroying Entry's model variables.
    const isolated = !!globals.Entry?.aiLearning;
    let target = window as unknown as Window & { tf?: ImageTensorFlow };
    let frame: HTMLIFrameElement | undefined;
    if (isolated) {
      frame = document.createElement('iframe');
      frame.hidden = true;
      frame.setAttribute('aria-hidden', 'true');
      document.body.appendChild(frame);
      if (!frame.contentWindow) { frame.remove(); throw new Error('TensorFlow 실행기를 초기화하지 못했습니다.'); }
      target = frame.contentWindow as Window & { tf?: ImageTensorFlow };
    }
    if (!target.tf) {
      if (!globals.__entropyTensorFlowScript && hasCompressedAssets()) {
        globals.__entropyTensorFlowScript = URL.createObjectURL(new Blob([await unpackAsset('tensorflow')], { type: 'text/javascript' }));
      }
      const extension = document.querySelector<HTMLScriptElement>('script[data-entropy-khaiii-root]')?.dataset.entropyKhaiiiRoot;
      const url = globals.__entropyTensorFlowScript ?? (extension
        ? new URL('../tensorflow/tf.min.js', extension).href
        : new URL('./vm/tensorflow/' + 'tf.min.js', document.baseURI).href);
      try { await new Promise<void>((resolve, reject) => {
        const script = target.document.createElement('script');
        script.src = url;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('TensorFlow 실행기를 불러오지 못했습니다.'));
        target.document.head.appendChild(script);
      }); } catch (error) { frame?.remove(); throw error; }
    }
    if (!target.tf?.loadLayersModel) { frame?.remove(); throw new Error('TensorFlow 실행기를 초기화하지 못했습니다.'); }
    return target.tf;
  })().catch(error => { pending = undefined; throw error; });
  return pending;
}

// Limit model requests to Entry upload paths, which can also be mapped to an
// archive by a host. Weight shards resolve relative to model.json in tfjs.
export function imageModelUrl(learning: Record<string, unknown>): string {
  const path = String(learning.url ?? '').replace(/^\/+|\/+$/g, '');
  if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) {
    throw new Error('AI 이미지 모델 주소가 올바르지 않습니다.');
  }
  const name = `${path}/model.json`;
  const local = learning._entropyModelUrl;
  if (typeof local === 'string' && [`/${name}`, `/uploads/${name}`, `assets/${name}`, `assets/uploads/${name}`].includes(local)) return local;
  return `https://playentry.org/uploads/${name}`;
}
