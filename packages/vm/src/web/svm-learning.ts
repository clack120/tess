import { fetchModel } from '../runtime/model-fetch.ts';
import { hasCompressedAssets, unpackAsset } from './embedded-assets.ts';

interface SvmModel { predict(values: number[][]): number[]; free(): void }
interface SvmApi { load(serialized: string): SvmModel }
let library: Promise<SvmApi> | undefined;

// This is the same asm.js libsvm build used by Entry; it does not fetch WASM.
export function loadSvm(): Promise<SvmApi> {
  if (!library) library = (async () => {
    const globals = window as unknown as { libsvm?: SvmApi; __entropySvmScript?: string };
    if (!globals.libsvm) {
      if (!globals.__entropySvmScript && hasCompressedAssets()) {
        globals.__entropySvmScript = URL.createObjectURL(new Blob([await unpackAsset('svm')], { type: 'text/javascript' }));
      }
      const extension = document.querySelector<HTMLScriptElement>('script[data-entropy-khaiii-root]')?.dataset.entropyKhaiiiRoot;
      const url = globals.__entropySvmScript ?? (extension ? new URL('../libsvm/libsvm.js', extension).href : new URL('./vm/libsvm/' + 'libsvm.js', document.baseURI).href);
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script'); script.src = url;
        script.onload = () => resolve(); script.onerror = () => reject(new Error('SVM 실행기를 불러오지 못했습니다.'));
        document.head.appendChild(script);
      });
    }
    if (!globals.libsvm?.load) throw new Error('SVM 실행기를 초기화하지 못했습니다.');
    return globals.libsvm;
  })().catch(error => { library = undefined; throw error; });
  return library;
}

export class SvmLearning {
  private ready: Promise<{ model: SvmModel; valueMap: Record<string, unknown> }>;
  private disposed = false;
  result: Record<string, unknown> | undefined;
  constructor(learning: Record<string, unknown>, load = loadSvm, request: typeof fetch = (...args) => fetch(...args)) {
    this.result = learning.result as Record<string, unknown> | undefined;
    this.ready = (async () => {
      const path = String(learning.url ?? '').replace(/^\/+|\/+$/g, '');
      if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) throw new Error('AI 학습 모델 주소가 올바르지 않습니다.');
      const [api, response] = await Promise.all([load(), fetchModel(learning, path, request)]);
      if (!response.ok) throw new Error(`AI 학습 모델을 불러오지 못했습니다 (${response.status}).`);
      const data = await response.json() as { serializeModel?: unknown; result?: Record<string, unknown> };
      if (typeof data.serializeModel !== 'string' || !data.result || !data.result.valueMap) throw new Error('SVM 모델 형식이 올바르지 않습니다.');
      const model = api.load(data.serializeModel);
      if (this.disposed) { model.free(); throw new Error('SVM 모델이 종료되었습니다.'); }
      this.result = data.result;
      return { model, valueMap: data.result.valueMap as Record<string, unknown> };
    })();
    void this.ready.catch(() => {});
  }
  async predict(values: number[]): Promise<unknown> {
    const { model, valueMap } = await this.ready;
    if (this.disposed) throw new Error('SVM 모델이 종료되었습니다.');
    return valueMap[String(model.predict([values])[0]! + 1)];
  }
  dispose(): void { if (this.disposed) return; this.disposed = true; void this.ready.then(({model}) => model.free(), () => {}); }
}
