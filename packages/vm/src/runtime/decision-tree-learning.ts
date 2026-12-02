import { fetchModel } from './model-fetch.ts';
import type { Table } from './table.ts';
// The exact Entry dependency, bundled for browser, extension and offline use.
// @ts-expect-error The generated upstream bundle has no declaration file.
import cart from './ml-cart-bundle.mjs';

interface TreeNode { splitColumn?: number; splitValue?: number; left?: TreeNode; right?: TreeNode; distribution?: number[][] }
interface TreeData { model: { name?: string; root: TreeNode }; result: { valueMap: Record<string, unknown>; [key: string]: unknown } }

// Entry's bundled matrix serializes its row buffers as keyed objects. Newer
// ml-matrix adds toJSON(), so retain Entry's graph metadata representation.
function entryGraph(node: Record<string, unknown>): Record<string, unknown> {
  const graph = { ...node };
  if (node.left) graph.left = entryGraph(node.left as Record<string, unknown>);
  if (node.right) graph.right = entryGraph(node.right as Record<string, unknown>);
  if (node.distribution) {
    const matrix = node.distribution as { data: unknown; rows: number; columns: number };
    graph.distribution = { data: matrix.data, rows: matrix.rows, columns: matrix.columns };
  }
  return graph;
}

// Entry uses ml-cart's classifier: left is strictly below the split and ties
// in a leaf distribution select the first class.
export function classifyTree(root: TreeNode, values: number[]): number {
  let node = root;
  const seen = new Set<TreeNode>();
  while (node.left && node.right) {
    if (seen.has(node)) throw new Error('AI 결정 트리 모델이 순환합니다.');
    seen.add(node);
    node = values[node.splitColumn!]! < node.splitValue! ? node.left : node.right;
  }
  const row = node.distribution?.[0];
  if (!Array.isArray(row) || row.length === 0) throw new Error('AI 결정 트리 모델의 분류 정보가 없습니다.');
  let best = 0;
  for (let index = 1; index < row.length; index++) if (row[index]! > row[best]!) best = index;
  return best;
}

export class DecisionTreeLearning {
  private pending: Promise<TreeData> | null = null;
  private learning: Record<string, unknown>;
  private fetcher: typeof fetch;
  result: Record<string, unknown> | undefined;
  private readonly originalResult: Record<string, unknown> | undefined;
  private readonly originalOptions: Record<string, unknown>;
  private options: Record<string, unknown>;
  private table: { id?: unknown; fieldsInfo?: unknown; fields?: unknown; select?: unknown };
  private trained = true;
  private eager = false;
  private ready = false;
  constructor(learning: Record<string, unknown>, fetcher: typeof fetch = (...args) => fetch(...args)) {
    this.learning = learning; this.fetcher = fetcher;
    this.result = learning.result as Record<string, unknown> | undefined;
    this.originalResult = this.result;
    this.originalOptions = { ...((learning.trainParam as Record<string, unknown>) ?? {}) };
    this.options = { ...this.originalOptions };
    this.table = (learning.tableData ?? learning.table ?? {}) as typeof this.table;
  }

  isTrained(): boolean { return this.trained; }
  preload(): void {
    this.eager = true;
    void this.load().catch(error => console.warn('[entropy] AI 결정 트리 모델을 불러오지 못했습니다:', error));
  }
  setOption(name: unknown, value: number): void { this.options[String(name)] = value; }
  // Entry resets metadata and options on stop, but retains the current tree.
  reset(): void { this.trained = true; this.result = this.originalResult; this.options = { ...this.originalOptions }; }

  async train(tables: Table[]): Promise<void> {
    const table = tables.find(item => item.id === String(this.table.id));
    if (!table || !Array.isArray(this.table.fieldsInfo) || this.table.fieldsInfo.length !== table.fields.length) {
      throw new Error('AI 결정 트리 학습 표의 열 정보가 일치하지 않습니다.');
    }
    this.trained = false;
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
    const classifier = new cart.DecisionTreeClassifier({ gainFunction: 'gini',
      maxDepth: this.options.maxDepth === undefined ? 3 : this.options.maxDepth,
      minNumSamples: this.options.minNumSamples === undefined ? 3 : this.options.minNumSamples });
    classifier.train(train.map(row => row.x), train.map(row => row.y));
    const predictions = classifier.predict(test.map(row => row.x)) as number[];
    const count = Object.keys(labels).length || 1;
    const confusion = Array.from({ length: count }, () => new Array<number>(count).fill(0));
    for (let i = 0; i < predictions.length; i++) confusion[test[i]!.y]![predictions[i]!]!++;
    let total = 0, correct = 0, precision = 0, recall = 0;
    for (let i = 0; i < count; i++) {
      const row = confusion[i]!.reduce((a, b) => a + b, 0);
      const column = confusion.reduce((sum, cells) => sum + cells[i]!, 0);
      const diagonal = confusion[i]![i]!;
      precision += diagonal / row || 0;
      recall += diagonal / column || 0;
      total += row; correct += diagonal;
    }
    precision /= count; recall /= count;
    const round = (n: number) => parseFloat(n.toFixed(2));
    const valueMap = Object.fromEntries(Object.entries(labels).map(([key, value]) => [String(value), key]));
    const rawRoot = classifier.toJSON().root;
    const graphData = entryGraph(rawRoot);
    const root = JSON.parse(JSON.stringify(rawRoot)) as TreeNode;
    const result = { graphData, select, fields: this.table.fields, confusionMatrix: confusion,
      accuracy: round(correct / total), f1: round(2 / (1 / precision + 1 / recall)), valueMap,
      precision: round(precision), recall: round(recall) };
    this.pending = Promise.resolve({ model: { root }, result });
    this.ready = true;
    this.result = result;
    this.trained = true;
  }
  private load(): Promise<TreeData> {
    if (!this.pending) {
      const path = String(this.learning.url ?? '').replace(/^\/+|\/+$/g, '');
      if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) return Promise.reject(new Error('AI 학습 모델 주소가 올바르지 않습니다.'));
      let loading: Promise<TreeData>;
      loading = fetchModel(this.learning, path, this.fetcher).then(async response => {
        if (!response.ok) throw new Error(`AI 학습 모델을 불러오지 못했습니다 (${response.status}).`);
        const data = await response.json() as TreeData;
        if (!data?.model?.root || !data.result?.valueMap) throw new Error('AI 결정 트리 모델 형식이 올바르지 않습니다.');
        this.result = { ...data.result, graphData: data.model.root };
        this.pending = Promise.resolve(data);
        this.ready = true;
        return data;
      }).catch(error => { if (this.pending === loading) this.pending = null; throw error; });
      this.pending = loading;
    }
    return this.pending;
  }
  async predict(values: number[]): Promise<unknown> {
    if (this.eager && !this.ready) throw new Error('AI 결정 트리 모델을 아직 사용할 수 없습니다.');
    const data = await this.load();
    return data.result.valueMap[String(classifyTree(data.model.root, values) + 1)];
  }
}
