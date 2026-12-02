// Entry's image classifier uses a TensorFlow Layers model on RGB pixels.
// The host supplies TensorFlow so the VM does not require DOM or a particular
// module/bundler implementation in non-browser environments.
export interface ImageTensor {
  toFloat(): ImageTensor;
  sub(value: ImageTensor): ImageTensor;
  div(value: ImageTensor): ImageTensor;
  expandDims(axis: number): ImageTensor;
  data(): Promise<ArrayLike<number>>;
  dispose(): void;
}

export interface ImageModel {
  predict(input: ImageTensor): ImageTensor | ImageTensor[];
  dispose(): void;
}

export interface ImageTensorFlow {
  loadLayersModel(url: string): Promise<ImageModel>;
  scalar(value: number): ImageTensor;
  tidy<T>(operation: () => T): T;
  browser: { fromPixels(input: HTMLCanvasElement): ImageTensor };
}

export interface ImageLearningResult { className: string | number; probability: number }

export class ImageLearning {
  private model: ImageModel | null = null;
  readonly labels: string[];
  private tf: ImageTensorFlow;
  private results: ImageLearningResult[] = [];

  constructor(tf: ImageTensorFlow, labels: string[]) {
    this.tf = tf;
    this.labels = labels;
  }

  get isLoaded(): boolean { return this.model !== null; }

  async load(url: string): Promise<void> {
    const model = await this.tf.loadLayersModel(url);
    this.model?.dispose();
    this.model = model;
  }

  // Like Entry, logits preserve original order for tied probabilities.
  async predict(canvas: HTMLCanvasElement): Promise<ImageLearningResult[]> {
    if (!this.model) throw new Error('AI 이미지 모델을 불러오지 못했습니다.');
    const input = this.tf.tidy(() => {
      const offset = this.tf.scalar(127.5);
      return this.tf.browser.fromPixels(canvas).toFloat().sub(offset).div(offset).expandDims(0);
    });
    let output: ImageTensor | ImageTensor[] | undefined;
    try {
      output = this.model.predict(input);
      if (Array.isArray(output)) throw new Error('AI 이미지 모델이 여러 출력을 반환했습니다.');
      const values = await output.data();
      return Array.from(values, (probability, index) => ({
        className: this.labels[index] || index, probability,
      })).sort((a, b) => a.probability > b.probability ? -1 : a.probability < b.probability ? 1 : 0);
    } finally {
      input.dispose();
      if (Array.isArray(output)) output.forEach(tensor => tensor.dispose());
      else output?.dispose();
    }
  }

  setResult(result: ImageLearningResult[]): void { this.results = result; }

  getResult(index?: number): ImageLearningResult {
    return (index !== undefined && index > -1
      ? this.results.find(result => result.className === this.labels[index]) : this.results[0])
      ?? { className: '', probability: 0 };
  }

  clearResult(): void { this.results = []; }

  dispose(): void {
    this.clearResult();
    this.model?.dispose();
    this.model = null;
  }
}
