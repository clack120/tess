import { loadTensorFlow, imageModelUrl } from './tensorflow.ts';

type Prediction = { className: unknown; probability: number };
type Tensor = { dataSync(): ArrayLike<number> };
type Model = { predict(input: Tensor): Tensor; dispose(): void };
type Tf = { tensor2d(values: number[][]): Tensor; tidy<T>(fn: () => T): T; loadLayersModel(url: string): Promise<Model> };

// Entry uses lodash.floor(p, 3), including for exponent notation and negatives.
function floorProbability(value: number): number {
  if (!Number.isFinite(value)) return Math.floor(value);
  const [mantissa, exponent = '0'] = String(value).split('e');
  const rounded = Math.floor(Number(`${mantissa}e${Number(exponent) + 3}`));
  const [next, nextExponent = '0'] = String(rounded).split('e');
  return Number(`${next}e${Number(nextExponent) - 3}`);
}

export class LogisticLearning {
  private ready: Promise<Model>;
  private tf: Tf | null = null;
  private disposed = false;
  result: Record<string, unknown> | undefined;
  constructor(learning: Record<string, unknown>, load: () => Promise<Tf> = () => loadTensorFlow() as unknown as Promise<Tf>) {
    this.result = learning.result as Record<string, unknown> | undefined;
    this.ready = (async () => {
      const tf = await load(); this.tf = tf;
      const model = await tf.loadLayersModel(imageModelUrl(learning));
      if (this.disposed) { model.dispose(); throw new Error('로지스틱 회귀 모델이 종료되었습니다.'); }
      return model;
    })();
    void this.ready.catch(() => {});
  }
  async predict(values: number[]): Promise<Prediction[]> {
    const model = await this.ready;
    if (this.disposed) throw new Error('로지스틱 회귀 모델이 종료되었습니다.');
    const valueMap = (this.result?.valueMap ?? {}) as Record<string, unknown>;
    return this.tf!.tidy(() => Array.from(model.predict(this.tf!.tensor2d([values])).dataSync(), (probability, index) => ({
      className: valueMap[index + 1], probability: floorProbability(probability),
    })));
  }
  dispose(): void { this.disposed = true; void this.ready.then(model => model.dispose(), () => {}); }
}
