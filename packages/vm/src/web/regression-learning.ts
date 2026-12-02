import { loadTensorFlow, imageModelUrl } from './tensorflow.ts';
import type { Table } from '../runtime/table.ts';

interface Tensor {
  sub(other: Tensor): Tensor;
  div(other: Tensor): Tensor;
  mul(other: Tensor): Tensor;
  add(other: Tensor): Tensor;
  dataSync(): ArrayLike<number>;
  dispose(): void;
  transpose(): Tensor;
  min(axis: number): Tensor;
  max(axis: number): Tensor;
}
interface Model {
  add(layer: unknown): void;
  compile(options: unknown): void;
  fit(inputs: Tensor, outputs: Tensor, options: unknown): Promise<unknown>;
  predict(input: Tensor): Tensor;
  dispose(): void;
}
interface Tf {
  tensor1d(values: number[]): Tensor;
  tensor2d(values: number[][]): Tensor;
  tidy<T>(fn: () => T): T;
  loadLayersModel(url: string): Promise<Model>;
  sequential(): Model;
  layers: { dense(options: unknown): unknown };
  train: { adam(rate: unknown): unknown };
  losses: { meanSquaredError: unknown };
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
  private ready: Promise<Model>;
  private tfReady: Promise<Tf>;
  private table: { id?: unknown; fieldsInfo?: unknown; select?: unknown };
  private trainParam: Record<string, unknown>;
  private readonly initialTrainParam: Record<string, unknown>;
  private trained = true;
  private tf: Tf | null = null;
  private norm: Norm;
  private disposed = false;
  private readonly initialNorm: Norm;
  private readonly initialAccuracy: unknown;
  accuracy: unknown;
  constructor(learning: Record<string, unknown>, load: () => Promise<Tf> = () => loadTensorFlow() as unknown as Promise<Tf>) {
    const result = learning.result as { normResult?: Norm; rsquared?: unknown } | undefined;
    this.norm = result?.normResult as Norm;
    this.accuracy = result?.rsquared;
    this.initialNorm = this.norm;
    this.initialAccuracy = this.accuracy;
    this.table = (learning.tableData ?? learning.table ?? {}) as typeof this.table;
    this.initialTrainParam = { ...((learning.trainParam ?? {}) as Record<string, unknown>) };
    this.trainParam = this.initialTrainParam;
    const tfReady = load();
    this.tfReady = tfReady;
    this.ready = (async () => {
      const tf = await tfReady;
      this.tf = tf;
      const model = await tf.loadLayersModel(imageModelUrl(learning));
      if (this.disposed) { model.dispose(); throw new Error('회귀 모델이 종료되었습니다.'); }
      return model;
    })();
    void this.ready.catch(() => {});
  }
  isTrained(): boolean { return this.trained; }
  reset(): void {
    this.trained = true;
    this.trainParam = this.initialTrainParam;
    this.norm = this.initialNorm;
    this.accuracy = this.initialAccuracy;
  }
  setOption(name: unknown, value: unknown): void { this.trainParam = { ...this.trainParam, [String(name)]: value }; }

  // Entry's block starts this async job but immediately resumes its script.
  async train(tables: Table[]): Promise<void> {
    let model: Model | undefined;
    let tensors: Tensor[] = [];
    try {
      const table = tables.find(item => item.id === String(this.table.id));
      if (!table || !Array.isArray(this.table.fieldsInfo) || this.table.fieldsInfo.length !== table.fields.length) {
        throw new Error('회귀 AI 학습 표의 열 정보가 일치하지 않습니다.');
      }
      this.trained = false;
      // Entry passes the current option object to training before yielding.
      // Later option blocks replace it and affect the next training run.
      const trainParam = this.trainParam;
      const select = (this.table.select ?? [[0], [1]]) as number[][];
      const [attr, output] = select;
      const rows = table.rows.filter(row => !select.flat().some(index => {
        try { return Number.isNaN(Number(row[index])); } catch { return true; }
      }));
      const inputs = attr!.map(index => rows.map(row => parseFloat(String(row[index])) || 0));
      const outputs = output!.map(index => rows.map(row => parseFloat(String(row[index])) || 0));
      const tf = await this.tfReady;
      if (this.disposed) return;
      const normalized = tf.tidy(() => {
        const x = tf.tensor2d(inputs).transpose(), y = tf.tensor2d(outputs).transpose();
        const inputMin = x.min(0), inputMax = x.max(0), outputMin = y.min(0), outputMax = y.max(0);
        return { x: x.sub(inputMin).div(inputMax.sub(inputMin)), y: y.sub(outputMin).div(outputMax.sub(outputMin)),
          inputMin, inputMax, outputMin, outputMax };
      });
      tensors = Object.values(normalized);
      model = tf.sequential();
      model.add(tf.layers.dense({ inputShape: [inputs.length], units: 1, name: 'reg_dense_ws' }));
      model.compile({ optimizer: tf.train.adam(trainParam.learningRate), loss: tf.losses.meanSquaredError, metrics: ['mse', 'acc', 'ce'] });
      await model.fit(normalized.x, normalized.y, { batchSize: trainParam.batchSize, epochs: trainParam.epochs,
        shuffle: trainParam.shuffle, validationSplit: trainParam.validationRate });
      if (this.disposed) return;
      const activeModel = model;
      const [prediction, norm] = tf.tidy(() => {
        const prediction = activeModel.predict(normalized.x).mul(normalized.outputMax.sub(normalized.outputMin)).add(normalized.outputMin).dataSync();
        return [Array.from(prediction), { inputMin: Array.from(normalized.inputMin.dataSync()), inputMax: Array.from(normalized.inputMax.dataSync()),
          outputMin: Array.from(normalized.outputMin.dataSync()), outputMax: Array.from(normalized.outputMax.dataSync()) }] as const;
      });
      const ys = outputs[0]!;
      const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
      // Entry maps over Float32Array, rounding each squared residual back to float32.
      const ssr = Float32Array.from(prediction, (value, i) => (value - ys[i]!) ** 2).reduce((a, b) => a + b);
      const sst = ys.map(value => (value - mean) ** 2).reduce((a, b) => a + b);
      this.accuracy = regressionFloor(Math.max(1 - ssr / sst, 0));
      this.norm = norm;
      const previous = this.ready;
      this.ready = Promise.resolve(activeModel);
      model = undefined;
      void previous.then(old => { if (old !== activeModel) old.dispose(); }, () => {});
      this.trained = true;
    } catch (error) {
      console.warn('[entropy] AI 회귀 재학습 실패:', error);
    } finally {
      for (const tensor of tensors) tensor.dispose();
      model?.dispose();
    }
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
