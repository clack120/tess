import { fetchModel } from './model-fetch.ts';

interface TreeNode { splitColumn?: number; splitValue?: number; left?: TreeNode; right?: TreeNode; distribution?: number[][] }
interface TreeData { model: { name?: string; root: TreeNode }; result: { valueMap: Record<string, unknown>; [key: string]: unknown } }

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
  constructor(learning: Record<string, unknown>, fetcher: typeof fetch = (...args) => fetch(...args)) {
    this.learning = learning; this.fetcher = fetcher;
    this.result = learning.result as Record<string, unknown> | undefined;
  }
  private load(): Promise<TreeData> {
    if (!this.pending) {
      const path = String(this.learning.url ?? '').replace(/^\/+|\/+$/g, '');
      if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) return Promise.reject(new Error('AI 학습 모델 주소가 올바르지 않습니다.'));
      this.pending = fetchModel(this.learning, path, this.fetcher).then(async response => {
        if (!response.ok) throw new Error(`AI 학습 모델을 불러오지 못했습니다 (${response.status}).`);
        const data = await response.json() as TreeData;
        if (!data?.model?.root || !data.result?.valueMap) throw new Error('AI 결정 트리 모델 형식이 올바르지 않습니다.');
        this.result = data.result;
        return data;
      }).catch(error => { this.pending = null; throw error; });
    }
    return this.pending;
  }
  async predict(values: number[]): Promise<unknown> {
    const data = await this.load();
    return data.result.valueMap[String(classifyTree(data.model.root, values) + 1)];
  }
}
