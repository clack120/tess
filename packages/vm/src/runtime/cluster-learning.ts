import type { Table } from './table.ts';

// Entry stores cluster centroids in project.learning.result; no model download is needed.
export class ClusterLearning {
  private original: Record<string, unknown>;
  private originalCentroids: unknown[][];
  private options: Record<string, unknown>;
  private centroids: unknown[][];
  private table: { id?: unknown; fieldsInfo?: unknown; select?: unknown };
  private trained = true;

  constructor(learning: Record<string, unknown>) {
    this.original = { ...((learning.trainParam as Record<string, unknown>) ?? {}) };
    this.options = { ...this.original };
    const result = learning.result as { centroids?: unknown } | undefined;
    this.originalCentroids = structuredClone(Array.isArray(result?.centroids) ? result.centroids as unknown[][] : []);
    this.centroids = structuredClone(this.originalCentroids);
    this.table = (learning.tableData ?? learning.table ?? {}) as typeof this.table;
  }

  reset(): void {
    this.options = { ...this.original };
    this.centroids = structuredClone(this.originalCentroids);
    this.trained = true;
  }
  isTrained(): boolean { return this.trained; }
  setOption(name: string, value: unknown): void { this.options[name] = value; }
  count(): unknown { return this.options.k === undefined ? 0 : this.options.k; }
  centroid(index: number, attr: unknown): unknown {
    return (this.centroids[index - 1] as unknown as Record<string, unknown> | undefined)?.[String(attr)] || NaN;
  }
  predict(values: number[]): number {
    return nearest(values, Number(this.options.k), this.centroids as number[][]) + 1;
  }

  train(tables: Table[]): void {
    const table = tables.find((item) => item.id === String(this.table.id));
    if (!table || !Array.isArray(this.table.fieldsInfo) || this.table.fieldsInfo.length !== table.fields.length) {
      throw new Error('AI 군집 학습 표의 열 정보가 일치하지 않습니다.');
    }
    const select = this.table.select as number[][];
    this.trained = false;
    const filtered = table.rows.filter((row) => !select.flat().some((index) => Number.isNaN(Number(row[index]))));
    const inputs = filtered.map((row) => select[0]!.map((index) => parseFloat(String(row[index])) || 0));
    this.centroids = kmeans(inputs, this.options);
    this.trained = true;
  }
}

function distance(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    sum += d * d;
  }
  return sum;
}

function nearest(values: number[], k: number, centroids: number[][]): number {
  let best = Infinity, index = 0;
  for (let i = 0; i < k; i++) {
    const d = distance(values, centroids[i]!);
    if (d < best) { best = d; index = i; }
  }
  return index;
}

// Entry uses skmeans' k-means++ initializer and its own Lloyd iteration.
function kmeans(inputs: number[][], options: Record<string, unknown>): number[][] {
  const dim = inputs[0]!.length;
  const k = Number(options.k);
  let centroids: number[][] = [];
  if (!options.initialCentroids) {
    // Entry loops forever if it cannot select k distinct row indexes.
    if (k > inputs.length) throw new Error('AI 군집 수가 학습 행 수보다 많습니다.');
    const seen = new Set<number>();
    while (centroids.length < k) {
      const index = Math.floor(Math.random() * inputs.length);
      if (!seen.has(index)) { seen.add(index); centroids.push(inputs[index]!.slice()); }
    }
  } else if (options.initialCentroids === 'random') {
    const maxs = new Array<number>(dim).fill(-Infinity), mins = new Array<number>(dim).fill(Infinity);
    for (let i = 0; i < dim; i++) for (const row of inputs) {
      if (row[i]! < mins[i]!) mins[i] = row[i]!;
      if (row[i]! > maxs[i]!) maxs[i] = row[i]!;
    }
    for (let i = 0; i < k; i++) centroids.push(mins.map((min, j) => Math.random() * (maxs[j]! - min) + min));
  } else if (options.initialCentroids === 'kmpp') {
    const data = inputs.map((row) => row.slice());
    centroids.push(data[Math.floor(Math.random() * data.length)]!);
    while (centroids.length < k) {
      const dists = data.map((row) => {
        let min = Infinity;
        for (const centroid of centroids) {
          const d = distance(row, centroid);
          if (d <= min) min = d;
        }
        return min;
      });
      const total = dists.reduce((a, b) => a + b, 0);
      const choices = data.map((value, i) => ({ value, probability: dists[i]! / total, cumulative: 0 }));
      choices.sort((a, b) => a.probability - b.probability);
      choices[0]!.cumulative = choices[0]!.probability;
      for (let i = 1; i < choices.length; i++) choices[i]!.cumulative = choices[i - 1]!.cumulative + choices[i]!.probability;
      const random = Math.random();
      let index = 0;
      while (index < choices.length - 1 && choices[index++]!.cumulative < random) { /* Entry's post-increment selection */ }
      centroids.push(choices[index - 1]!.value);
    }
  } else {
    centroids = options.initialCentroids as number[][];
  }
  const indexes = new Array<number>(inputs.length).fill(0);
  let iter = 0, converged = false;
  const maxIter = Number(options.maxIter) || 10000;
  while (!converged && iter < maxIter) {
    const old = centroids.map((row) => row.slice());
    for (let i = 0; i < inputs.length; i++) indexes[i] = nearest(inputs[i]!, k, centroids);
    const sums = Array.from({ length: k }, () => new Array<number>(dim).fill(0));
    const counts = new Array<number>(k).fill(0);
    for (let i = 0; i < inputs.length; i++) {
      const group = indexes[i]!;
      counts[group]!++;
      for (let j = 0; j < dim; j++) sums[group]![j]! += inputs[i]![j]!;
    }
    for (let i = 0; i < k; i++) for (let j = 0; j < dim; j++) {
      // lodash floor shifts the decimal exponent before and after Math.floor.
      const value = sums[i]![j]! / counts[i]!;
      if (!Number.isFinite(value)) { centroids[i]![j] = value; continue; }
      const parts = `${value}e`.split('e');
      const shifted = Math.floor(Number(`${parts[0]}e${Number(parts[1] || 0) + 2}`));
      const back = `${shifted}e`.split('e');
      centroids[i]![j] = Number(`${back[0]}e${Number(back[1] || 0) - 2}`);
    }
    converged = centroids.reduce((sum, row, i) => sum + distance(row, old[i]!), 0) === 0;
    iter++;
  }
  return centroids;
}
