import { loadTensorFlow, imageModelUrl } from './tensorflow.ts';
import type { Table } from '../runtime/table.ts';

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
  private tfReady: Promise<Tf>;
  private model: Model | null = null;
  private models = new Set<Model>();
  private table: { id?: unknown; fieldsInfo?: unknown; select?: number[][]; fields?: unknown };
  private trainParam: Record<string, unknown>;
  private initialTrainParam: Record<string, unknown>;
  private initialResult: Record<string, unknown> | undefined;
  private trained = true;
  result: Record<string, unknown> | undefined;
  constructor(learning: Record<string, unknown>, load: () => Promise<Tf> = () => loadTensorFlow() as unknown as Promise<Tf>) {
    this.result = learning.result as Record<string, unknown> | undefined;
    this.initialResult = this.result;
    this.table = (learning.tableData ?? learning.table ?? {}) as typeof this.table;
    this.trainParam = { ...((learning.trainParam ?? {}) as Record<string, unknown>) };
    this.initialTrainParam = this.trainParam;
    const tfReady = load();
    this.tfReady = tfReady;
    this.ready = (async () => {
      const tf = await tfReady; this.tf = tf;
      const model = await tf.loadLayersModel(imageModelUrl(learning));
      if (this.disposed) { model.dispose(); throw new Error('로지스틱 회귀 모델이 종료되었습니다.'); }
      this.models.add(model);
      this.model = model;
      return model;
    })();
    void this.ready.catch(() => {});
  }
  isTrained(): boolean { return this.trained; }
  reset(): void { this.trained = true; this.trainParam = this.initialTrainParam; this.result = this.initialResult; }
  setOption(name: unknown, value: unknown): void { this.trainParam = { ...this.trainParam, [String(name)]: value }; }

  // Entry schedules this work without waiting for it in the calling script.
  async train(tables: Table[]): Promise<void> {
    try {
      const table = tables.find(item => item.id === String(this.table.id));
      if (!table || !Array.isArray(this.table.fieldsInfo) || this.table.fieldsInfo.length !== table.fields.length)
        throw new Error('로지스틱 회귀 AI 학습 표의 열 정보가 일치하지 않습니다.');
      this.trained = false;
      const trainParam = this.trainParam;
      const select = this.table.select ?? [[0], [1]];
      const attrs = select[0]!, target = select[1]![0]!;
      const labels: Record<string, number> = {};
      let count = 0;
      const data = table.rows.filter(row => !attrs.some(i => {
        try { return Number.isNaN(Number(row[i])); } catch { return true; }
      })).map(row => {
        const key = String(row[target]);
        if (!labels[key]) labels[key] = ++count;
        return { x: attrs.map(i => parseFloat(String(row[i])) || 0), label: labels[key]! };
      }).map(row => ({ x: row.x, y: Array.from({ length: count }, (_, i) => +(i === row.label - 1)) }));
      for (let i = data.length; i; i--) { const j = Math.floor(Math.random() * i); [data[i - 1], data[j]] = [data[j]!, data[i - 1]!]; }
      const testStart = data.length - Math.floor(data.length * Number(trainParam.testRate ?? 0.2));
      const validationEnd = Math.floor(testStart * Number(trainParam.validationRate ?? 0.25));
      const validation = data.slice(0, validationEnd), training = data.slice(validationEnd, testStart), test = data.slice(testStart);
      const valueMap = Object.fromEntries(Object.entries(labels).map(([key, value]) => [value, key]));
      const tf = await this.tfReady as unknown as typeof import('@tensorflow/tfjs');
      if (this.disposed) return;
      const model = tf.sequential({ layers: [tf.layers.dense({ name: 'log_dense_ws', inputShape: [attrs.length], units: count,
        activation: count === 2 ? 'sigmoid' : 'softmax', useBias: false, kernelInitializer: tf.initializers.varianceScaling({}) })] });
      this.models.add(model as unknown as Model); this.model = model as unknown as Model;
      const learningRate = Number(trainParam.learningRate ?? 0.1);
      const optimizer = (trainParam.optimizer ?? 'adm') === 'adm' ? tf.train.adam(learningRate) : tf.train.sgd(learningRate);
      model.compile({ optimizer, loss: tf.losses.meanSquaredError, metrics: ['acc', 'ce'] });
      const zip = (rows: typeof data) => tf.data.zip({ xs: tf.data.array(rows.map(row => row.x)), ys: tf.data.array(rows.map(row => row.y)) });
      const batchSize = Number(trainParam.batchSize ?? 0);
      await model.fitDataset(zip(training).batch(batchSize), { epochs: Number(trainParam.epochs ?? 0), validationData: zip(validation).batch(batchSize) });
      if (this.disposed) return;
      const matrix = tf.tidy(() => {
        const xs = tf.tensor(test.map(row => row.x));
        const ys = tf.tensor(test.map(row => row.y)).argMax(-1) as import('@tensorflow/tfjs').Tensor1D;
        const predictions = (this.model as unknown as typeof model).predict(xs) as import('@tensorflow/tfjs').Tensor;
        return Array.from(tf.math.confusionMatrix(ys, predictions.argMax(-1) as import('@tensorflow/tfjs').Tensor1D, count).dataSync());
      });
      const confusionMatrix = Array.from({ length: count }, (_, i) => matrix.slice(i * count, (i + 1) * count));
      let total = 0, correct = 0, precision = 0, recall = 0;
      for (let i = 0; i < count; i++) {
        const row = confusionMatrix[i]!, diag = row[i] || 0;
        const rowSum = row.reduce((a, b) => a + b, 0), colSum = confusionMatrix.reduce((a, r) => a + r[i]!, 0);
        total += rowSum; correct += diag; precision += diag / rowSum || 0; recall += diag / colSum || 0;
      }
      precision /= count; recall /= count;
      const fixed = (n: number) => parseFloat(n.toFixed(2));
      this.result = { select, fields: this.table.fields, confusionMatrix, accuracy: fixed(correct / total), f1: fixed(2 / (1 / precision + 1 / recall)), valueMap,
        precision: fixed(precision), recall: fixed(recall) };
      this.trained = true;
    } catch (error) { console.warn('[entropy] AI 로지스틱 회귀 재학습 실패:', error); }
  }
  async predict(values: number[]): Promise<Prediction[]> {
    const model = this.model ?? await this.ready;
    if (this.disposed) throw new Error('로지스틱 회귀 모델이 종료되었습니다.');
    const valueMap = (this.result?.valueMap ?? {}) as Record<string, unknown>;
    return this.tf!.tidy(() => Array.from(model.predict(this.tf!.tensor2d([values])).dataSync(), (probability, index) => ({
      className: valueMap[index + 1], probability: floorProbability(probability),
    })));
  }
  dispose(): void { this.disposed = true; for (const model of this.models) model.dispose(); this.models.clear(); }
}
