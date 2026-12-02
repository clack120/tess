import type { ImageLearning } from '../runtime/image-learning.ts';

// Entry obtains an already opened video from its video subsystem; this class
// does not request a camera just because an image prediction block runs.
export class ImageLearningCamera {
  private classifier: ImageLearning;
  private video: () => CanvasImageSource | null;
  private isRunning: () => boolean;
  private canvas: HTMLCanvasElement | null = null;
  private frame: number | null = null;
  private predicting = false;

  constructor(classifier: ImageLearning, video: () => CanvasImageSource | null, isRunning: () => boolean) {
    this.classifier = classifier;
    this.video = video;
    this.isRunning = isRunning;
  }

  get labels(): string[] { return this.classifier.labels; }

  getResult(index?: number) { return this.classifier.getResult(index); }

  start(): boolean {
    if (!this.classifier.isLoaded || this.predicting) return false;
    this.predicting = true;
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.width = 224;
      this.canvas.height = 224;
    }
    const frame = () => {
      if (!this.isRunning()) return;
      const video = this.video();
      if (video) {
        const context = this.canvas!.getContext('2d');
        if (context) {
          context.drawImage(video, 0, 0, 224, 224);
          // Entry schedules the next animation frame immediately, without
          // waiting for this asynchronous inference to finish.
          void this.classifier.predict(this.canvas!).then(result => this.classifier.setResult(result));
        }
      }
      this.frame = requestAnimationFrame(frame);
    };
    this.frame = requestAnimationFrame(frame);
    return true;
  }

  stop(): void {
    this.classifier.clearResult();
    this.predicting = false;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}
