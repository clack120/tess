import { fetchModel } from '../runtime/model-fetch.ts';
import type { Table } from '../runtime/table.ts';
import { hasCompressedAssets, unpackAsset } from './embedded-assets.ts';

interface SvmModel {
  predict(values: number[][]): number[];
  train?(values: number[][], labels: number[]): void;
  free(): void;
  kernel?: number;
  cost?: number;
  degree?: number;
  gamma?: number;
}
interface SvmApi {
  load(serialized: string): SvmModel;
  SVM_TYPES?: { C_SVC: number };
  KERNEL_TYPES?: { LINEAR: number; POLYNOMIAL: number; RBF: number };
}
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
  private ready: Promise<void>;
  private apiReady: Promise<SvmApi>;
  private api: SvmApi | null = null;
  private model: SvmModel | null = null;
  private valueMap: Record<string, unknown> | undefined;
  private disposed = false;
  private trained = true;
  private readonly originalResult: Record<string, unknown> | undefined;
  private readonly originalOptions: Record<string, unknown>;
  private options: Record<string, unknown>;
  private table: { id?: unknown; fieldsInfo?: unknown; fields?: unknown; select?: unknown };
  result: Record<string, unknown> | undefined;

  constructor(learning: Record<string, unknown>, load = loadSvm, request: typeof fetch = (...args) => fetch(...args)) {
    this.result = learning.result as Record<string, unknown> | undefined;
    this.originalResult = this.result;
    this.originalOptions = { ...((learning.trainParam as Record<string, unknown>) ?? {}) };
    this.options = { ...this.originalOptions };
    this.table = (learning.tableData ?? learning.table ?? {}) as typeof this.table;
    const apiReady = load().then(api => { this.api = api; return api; });
    this.apiReady = apiReady;
    void this.apiReady.catch(() => {});
    this.ready = (async () => {
      const path = String(learning.url ?? '').replace(/^\/+|\/+$/g, '');
      if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) throw new Error('AI 학습 모델 주소가 올바르지 않습니다.');
      const [api, response] = await Promise.all([apiReady, fetchModel(learning, path, request)]);
      if (!response.ok) throw new Error(`AI 학습 모델을 불러오지 못했습니다 (${response.status}).`);
      const data = await response.json() as { serializeModel?: unknown; result?: Record<string, unknown> };
      if (typeof data.serializeModel !== 'string' || !data.result || !data.result.valueMap) throw new Error('SVM 모델 형식이 올바르지 않습니다.');
      const model = api.load(data.serializeModel);
      if (this.disposed) { model.free(); throw new Error('SVM 모델이 종료되었습니다.'); }
      this.model?.free();
      this.model = model;
      this.valueMap = data.result.valueMap as Record<string, unknown>;
      this.result = data.result;
    })();
    void this.ready.catch(() => {});
  }

  whenEngineReady(): Promise<unknown> { return this.apiReady; }
  whenLoaded(): Promise<void> { return this.ready; }
  isTrained(): boolean { return this.trained; }
  setOption(name: unknown, value: unknown): void { this.options[String(name)] = value; }
  reset(): void { this.trained = true; this.result = this.originalResult; this.options = { ...this.originalOptions }; }

  async train(tables: Table[]): Promise<void> {
    const api = this.api ?? await this.apiReady;
    if (this.disposed) throw new Error('SVM 모델이 종료되었습니다.');
    this.trained = false;
    const table = tables.find(item => item.id === String(this.table.id));
    if (!table || !Array.isArray(this.table.fieldsInfo) || this.table.fieldsInfo.length !== table.fields.length) {
      throw new Error('SVM 학습 표의 열 정보가 일치하지 않습니다.');
    }
    const { kernel, C, degree, gamma } = this.options;
    if (!kernel || !C || !degree || !gamma) throw new Error("can't train: trainOptions contain undefined");
    if ((kernel === 'linear' && (degree !== 3 || gamma !== 1)) || (kernel === 'polynomial' && gamma !== 1) || (kernel === 'rbf' && degree !== 3)) {
      throw new Error(`can't train: invalid kernelOption. kernel type ${kernel}`);
    }
    const kernelTypes = api.KERNEL_TYPES;
    const kernelType = kernel === 'linear' ? kernelTypes?.LINEAR : kernel === 'polynomial' ? kernelTypes?.POLYNOMIAL : kernel === 'rbf' ? kernelTypes?.RBF : undefined;
    const select = (this.table.select ?? [[0], [1]]) as number[][];
    const attr = select[0]!, labelColumn = select[1]![0]!;
    const labels: Record<string, number> = {};
    const rows = table.rows.filter(row => !attr.some(index => Number.isNaN(Number(row[index])))).map(row => {
      const key = String(row[labelColumn]);
      if (!labels[key]) labels[key] = Object.keys(labels).length + 1;
      return { x: attr.map(index => parseFloat(String(row[index])) || 0), y: labels[key]! - 1 };
    });
    for (let i = rows.length; i; i--) {
      const j = Math.floor(Math.random() * i);
      [rows[i - 1], rows[j]] = [rows[j]!, rows[i - 1]!];
    }
    const testRate = this.options.testRate === undefined ? 0.2 : Number(this.options.testRate);
    const testCount = Math.floor(rows.length * testRate);
    const test = rows.slice(0, testCount), train = rows.slice(testCount);
    const Constructor = api as unknown as new (options: { type: number | undefined; probabilityEstimates: boolean }) => SvmModel;
    const model = new Constructor({ type: api.SVM_TYPES?.C_SVC, probabilityEstimates: true });
    this.model?.free();
    this.model = model;
    if (kernelType === undefined) throw new Error("can't create model: unexpected kernel type");
    model.free();
    model.kernel = kernelType; model.cost = Number(C); model.degree = Number(degree); model.gamma = Number(gamma);
    model.train!(train.map(row => row.x), train.map(row => row.y));
    const predictions = model.predict(test.map(row => row.x));
    const count = Object.keys(labels).length;
    const confusion = Array.from({ length: count }, () => new Array<number>(count).fill(0));
    for (let i = 0; i < predictions.length; i++) confusion[test[i]!.y]![predictions[i]!]!++;
    let total = 0, correct = 0, precision = 0, recall = 0;
    for (let i = 0; i < count; i++) {
      const row = confusion[i]!.reduce((a, b) => a + b, 0);
      const column = confusion.reduce((sum, cells) => sum + cells[i]!, 0);
      const diagonal = confusion[i]![i]!;
      precision += diagonal / row || 0; recall += diagonal / column || 0;
      total += row; correct += diagonal;
    }
    precision /= count; recall /= count;
    const round = (n: number) => parseFloat(n.toFixed(2));
    const valueMap = Object.fromEntries(Object.entries(labels).map(([key, value]) => [String(value), key]));
    // Entry saves the trained labels in result.valueMap, but prediction uses
    // the separate map populated by the last model download.
    this.result = { select, fields: this.table.fields, confusionMatrix: confusion, accuracy: round(correct / total),
      f1: round(2 / (1 / precision + 1 / recall)), valueMap, precision: round(precision), recall: round(recall) };
    this.trained = true;
  }

  async predict(values: number[]): Promise<unknown> {
    if (this.disposed) throw new Error('SVM 모델이 종료되었습니다.');
    if (!this.model) throw new Error('SVM 모델을 아직 사용할 수 없습니다.');
    const label = this.model.predict([values])[0]! + 1;
    if (!this.valueMap) throw new Error('SVM 예측 결과의 기존 라벨 정보가 없습니다.');
    return this.valueMap[String(label)];
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.model?.free();
    this.model = null;
  }
}
