import { fetchModel } from './model-fetch.ts';
import type { Table } from './table.ts';

// Entry's number classifier stores its training points as JSON and predicts
// with normalized, squared Euclidean distance and a nearest-neighbor vote.
export interface NumberModel {
  data: Array<Array<number | string>>;
  labels: Array<string | number>;
  minVector: number[];
  maxVector: number[];
  neighbors: number;
  numLabels: number;
}

export interface NumberLearningResult {
  className: string;
  count: number;
  probability: number;
}

export function classifyNumbers(model: NumberModel, data: number[]): NumberLearningResult[] {
  const normalize = (row: Array<number | string>) => row.map((value, i) =>
    (Number(value) - model.minVector[i]!) / (model.maxVector[i]! - model.minVector[i]!));
  const sample = normalize(data);
  const distances = model.data.map((row, index) => {
    const train = normalize(row);
    let dist = 0;
    for (let i = 0; i < sample.length; i++) {
      // Entry's `|| 0` deliberately turns NaN into zero but retains Infinity.
      const difference = (sample[i] || 0) - (train[i] || 0);
      dist += difference * difference;
    }
    return { dist, label: model.labels[index]! };
  }).sort((a, b) => a.dist - b.dist);
  // Entry's neighbors greater than available data throws while reading label.
  const counts: Record<string, number[]> = {};
  for (let i = 0; i < model.neighbors; i++) {
    const { label, dist } = distances[i]!;
    const key = String(label);
    (counts[key] ||= []).push(dist);
  }
  const total = Object.values(counts).flat().reduce((sum, n) => sum + n, 0);
  return Object.keys(counts).map(className => {
    const values = counts[className]!;
    const distance = values.reduce((sum, value) => sum + value, 0) / values.length;
    const distProbability = total === 0 ? 1 : (total - distance) / total;
    return { className, count: values.length, probability: values.length / model.neighbors * 99 + distProbability };
  }).sort((a, b) => b.probability - a.probability);
}

export class NumberLearning {
  private model: Promise<NumberModel> | null = null;
  result: NumberLearningResult[] | null = null;
  private learning: Record<string, unknown>;
  private fetcher: typeof fetch;
  private neighbors: number;
  private table: { id?: unknown; fieldsInfo?: unknown; select?: unknown };
  private trained = true;
  private eager = false;
  private ready = false;

  constructor(learning: Record<string, unknown>, fetcher: typeof fetch = (...args) => fetch(...args)) {
    this.learning = learning;
    this.fetcher = fetcher;
    this.neighbors = Number((learning.trainParam as Record<string, unknown> | undefined)?.neighbors);
    this.table = (learning.tableData ?? learning.table ?? {}) as typeof this.table;
  }

  isTrained(): boolean { return this.trained; }
  preload(): void {
    this.eager = true;
    void this.load().catch(error => console.warn('[entropy] 숫자 AI 모델을 불러오지 못했습니다:', error));
  }
  // Entry reinitializes the status on stop, but keeps the current model and
  // options when the model URL and ID have not changed.
  reset(): void { this.trained = true; }
  // Entry writes this option to a public property while prediction and training
  // read a separate private trainParam, so the block does not change neighbors.
  setNeighbors(_value: number): void {}

  train(tables: Table[]): void {
    const table = tables.find(item => item.id === String(this.table.id));
    if (!table || !Array.isArray(this.table.fieldsInfo) || this.table.fieldsInfo.length !== table.fields.length) {
      throw new Error('숫자 AI 학습 표의 열 정보가 일치하지 않습니다.');
    }
    this.trained = false;
    const select = (this.table.select ?? [[0], [1]]) as number[][];
    const attr = select[0]!;
    const predict = select[1]!;
    const rows = table.rows.filter(row => !attr.some(index => Number.isNaN(Number(row[index]))));
    const data = rows.map(row => row.filter((_, index) => attr.includes(index)) as Array<number | string>);
    const labels = rows.map(row => row[predict[0]!] as string | number);
    const length = data[0]!.length;
    const minVector = new Array<number>(length).fill(Infinity);
    const maxVector = new Array<number>(length).fill(-Infinity);
    for (const row of data) for (let i = 0; i < length; i++) {
      const value = row[i] as number;
      maxVector[i] = maxVector[i]! > value ? maxVector[i]! : value;
      minVector[i] = minVector[i]! < value ? minVector[i]! : value;
    }
    this.model = Promise.resolve({ data, labels, minVector, maxVector, neighbors: this.neighbors,
      numLabels: new Set(labels).size });
    this.ready = true;
    this.trained = true;
  }

  private load(): Promise<NumberModel> {
    if (!this.model) {
      const path = String(this.learning.url ?? '').replace(/^\/+|\/+$/g, '');
      if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) {
        return Promise.reject(new Error('AI 학습 모델 주소가 올바르지 않습니다.'));
      }
      let loading: Promise<NumberModel>;
      loading = fetchModel(this.learning, path, this.fetcher)
        .then(async response => {
          if (!response.ok) throw new Error(`AI 학습 모델을 불러오지 못했습니다 (${response.status}).`);
          const model = await response.json() as NumberModel;
          if (!Array.isArray(model.data) || !Array.isArray(model.labels) || !Array.isArray(model.minVector) || !Array.isArray(model.maxVector) || typeof model.neighbors !== 'number') {
            throw new Error('AI 학습 모델 형식이 올바르지 않습니다.');
          }
          this.neighbors = model.neighbors;
          // Entry's initial model download can finish after retraining and
          // replace the newly trained points and options.
          this.model = Promise.resolve(model);
          this.ready = true;
          return model;
        }).catch(error => { if (this.model === loading) this.model = null; throw error; });
      this.model = loading;
    }
    return this.model;
  }

  async predict(data: number[]): Promise<NumberLearningResult[]> {
    if (this.learning.type !== 'number') throw new Error('지원하지 않는 AI 학습 모델입니다.');
    if (this.eager && !this.ready) throw new Error('숫자 AI 학습 모델을 아직 사용할 수 없습니다.');
    const model = await this.load();
    this.result = classifyNumbers({ ...model, neighbors: this.neighbors }, data);
    return this.result;
  }
}
