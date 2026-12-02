import { loadTensorFlow, imageModelUrl } from './tensorflow.ts';

interface Tensor {
  sub(other: Tensor): Tensor;
  div(other: Tensor): Tensor;
  mul(other: Tensor): Tensor;
  add(other: Tensor): Tensor;
  dataSync(): ArrayLike<number>;
  dispose(): void;
}
interface Tf {
  tensor1d(values: number[]): Tensor;
  tensor2d(values: number[][]): Tensor;
  tidy<T>(fn: () => T): T;
  loadLayersModel(url: string): Promise<{ predict(input: Tensor): Tensor; dispose(): void }>;
}
interface Norm { inputMin: number[]; inputMax: number[]; outputMin: number[]; outputMax: number[] }

// Entry uses lodash.floor(value, 2), which shifts decimal exponents before
// flooring; multiplying by 100 directly can round across the boundary.
export function regressionFloor(value: number): number {
  if (!Number.isFinite(value)) return Math.floor(value);
  const [mantissa, exponent = '0'] = String(value).split('e');
  const rounded = Math.floor(Number(`${mantissa}e${Number(exponent) + 2}`));
  const [next, nextExponent = '0'] = String(rounded).split('e');
  return Number(`${next}e${Number(nextExponent) - 2}`);
}

// The Entry regression model operates on normalized tensors and returns the
// first output, floored to two decimal places (including negative values).
export class RegressionLearning {
  private ready: Promise<{ predict(input: Tensor): Tensor; dispose(): void }>;
  private tf: Tf | null = null;
  private norm: Norm;
  private disposed = false;
  readonly accuracy: unknown;
  constructor(learning: Record<string, unknown>, load: () => Promise<Tf> = () => loadTensorFlow() as unknown as Promise<Tf>) {
    const result = learning.result as { normResult?: Norm; rsquared?: unknown } | undefined;
    this.norm = result?.normResult as Norm;
    this.accuracy = result?.rsquared;
    this.ready = (async () => {
      const tf = await load();
      this.tf = tf;
      const model = await tf.loadLayersModel(imageModelUrl(learning));
      if (this.disposed) { model.dispose(); throw new Error('회귀 모델이 종료되었습니다.'); }
      return model;
    })();
    void this.ready.catch(() => {});
  }
  async predict(values: number[]): Promise<number> {
    const model = await this.ready;
    if (this.disposed) throw new Error('회귀 모델이 종료되었습니다.');
    const tf = this.tf!;
    const norm = this.norm;
    if (!norm || !Array.isArray(norm.inputMin) || !Array.isArray(norm.inputMax) || !Array.isArray(norm.outputMin) || !Array.isArray(norm.outputMax)) {
      throw new Error('회귀 모델의 정규화 정보가 없습니다.');
    }
    return tf.tidy(() => {
      const inputMin = tf.tensor1d(norm.inputMin), inputMax = tf.tensor1d(norm.inputMax);
      const outputMin = tf.tensor1d(norm.outputMin), outputMax = tf.tensor1d(norm.outputMax);
      const input = values.length === 1 ? tf.tensor1d(values) : tf.tensor2d([values]);
      const normalized = input.sub(inputMin).div(inputMax.sub(inputMin));
      const output = model.predict(normalized).mul(outputMax.sub(outputMin)).add(outputMin);
      const n = output.dataSync()[0]!;
      return regressionFloor(n);
    });
  }
  dispose(): void { this.disposed = true; void this.ready.then(model => model.dispose(), () => {}); }
}
