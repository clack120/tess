import { fetchModel } from './model-fetch.ts';

// Entry's text model uses Khaiii's V/N/S morphemes and a multinomial Bayes model.
export interface MorphAnalyzer {
  analyze(text: string): Array<{ morphs: Array<{ lex: string; tag: string }> }>;
}

interface BayesModel {
  categories: Record<string, boolean>;
  docCount: Record<string, number>;
  totalDocuments: number;
  vocabularySize: number;
  wordCount: Record<string, number>;
  wordFrequencyCount: Record<string, Record<string, number>>;
}

export interface LearningResult { className: string; probability: number }

export class TextLearning {
  readonly labels: string[];
  private learning: Record<string, unknown>;
  private analyzer: () => Promise<MorphAnalyzer>;
  private fetcher: typeof fetch;
  private model: Promise<BayesModel> | null = null;
  private result: LearningResult[] = [];

  constructor(learning: Record<string, unknown>, analyzer: () => Promise<MorphAnalyzer>, fetcher: typeof fetch = (...args) => fetch(...args)) {
    this.learning = learning;
    this.analyzer = analyzer;
    this.fetcher = fetcher;
    // Entry accepts labels directly and also saves legacy classes as one JSON string.
    let classes = Array.isArray(learning.classes) ? learning.classes : [];
    if (classes.length === 1 && typeof classes[0] === 'string') {
      try {
        const decoded: unknown = JSON.parse(classes[0]);
        if (Array.isArray(decoded)) classes = decoded;
      } catch { /* malformed legacy metadata leaves no usable labels */ }
    }
    this.labels = Array.isArray(learning.labels)
      ? learning.labels.map(item => String(item))
      : classes.map(item => String((item as { name?: unknown })?.name ?? ''));
  }

  private load(): Promise<BayesModel> {
    if (!this.model) {
      const path = String(this.learning.url ?? '').replace(/^\/+|\/+$/g, '');
      // Match Entry's uploaded model path; do not allow a project to select arbitrary hosts.
      if (!/^learning\/models\/[\w/-]+$/.test(path) || path.split('/').includes('..')) {
        return Promise.reject(new Error('AI 학습 모델 주소가 올바르지 않습니다.'));
      }
      this.model = fetchModel(this.learning, path, this.fetcher)
        .then(async response => {
          if (!response.ok) throw new Error(`AI 학습 모델을 불러오지 못했습니다 (${response.status}).`);
          const model = await response.json() as BayesModel;
          if (!model.categories || !model.docCount || typeof model.totalDocuments !== 'number' || typeof model.vocabularySize !== 'number' || !model.wordCount || !model.wordFrequencyCount) {
            throw new Error('AI 학습 모델 형식이 올바르지 않습니다.');
          }
          return model;
        }).catch(error => { this.model = null; throw error; });
    }
    return this.model;
  }

  async predict(text: string): Promise<void> {
    if (this.learning.type !== 'text') throw new Error('지원하지 않는 AI 학습 모델입니다.');
    const [model, analyzer] = await Promise.all([this.load(), this.analyzer()]);
    const words = text ? analyzer.analyze(text).flatMap(word => word.morphs.filter(m => /^[VNS]/.test(m.tag)).map(m => m.lex)) : [];
    const frequencies = new Map<string, number>();
    for (const word of words) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
    let total = 0;
    const result = Object.keys(model.categories).map(className => {
      let score = Math.log(model.docCount[className]! / model.totalDocuments);
      for (const [word, count] of frequencies) {
        const probability = ((model.wordFrequencyCount[className]?.[word] ?? 0) + 1) / (model.wordCount[className]! + model.vocabularySize);
        score += count * Math.log(probability);
      }
      const probability = Math.exp(score);
      total += probability;
      return { className, probability };
    });
    // Entry sorts ascending then reverses, including for ties.
    this.result = result.map(item => ({ ...item, probability: item.probability / total }))
      .sort((a, b) => a.probability - b.probability).reverse();
  }

  getResult(index?: number): LearningResult {
    return (index !== undefined && index > -1
      ? this.result.find(item => item.className === this.labels[index]) : this.result[0])
      ?? { className: '', probability: 0 };
  }
}
