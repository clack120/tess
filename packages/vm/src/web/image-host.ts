import { ImageLearning } from '../runtime/image-learning.ts';
import type { ImageLearningHost } from '../runtime/engine.ts';
import { ImageLearningCamera } from './image-learning.ts';
import { openImagePopup } from './image-popup.ts';
import { loadTensorFlow, imageModelUrl } from './tensorflow.ts';
import type { BrowserVideoInput } from './video-input.ts';

// The model loads independently, as it does in Entry. Starting continuous
// capture before loading finishes has no effect; the popup waits for loading.
export function createImageHost(learning: Record<string, unknown>, video: BrowserVideoInput,
  parent: HTMLElement, running: () => boolean, pause: () => void, resume: () => void): ImageLearningHost & { dispose(): void } {
  let classes = Array.isArray(learning.classes) ? learning.classes : [];
  if (classes.length === 1 && typeof classes[0] === 'string') {
    try { const parsed: unknown = JSON.parse(classes[0]); if (Array.isArray(parsed)) classes = parsed; } catch { /* invalid metadata */ }
  }
  const labels = Array.isArray(learning.labels) ? learning.labels.map(String)
    : classes.map(item => String((item as { name?: unknown })?.name ?? ''));
  let classifier: ImageLearning | null = null;
  let camera: ImageLearningCamera | null = null;
  let disposed = false;
  const ready = (async () => {
    const tf = await loadTensorFlow();
    const model = new ImageLearning(tf, labels);
    await model.load(imageModelUrl(learning));
    if (disposed) { model.dispose(); throw new Error('이미지 학습 모델이 종료되었습니다.'); }
    classifier = model;
    camera = new ImageLearningCamera(model, () => video.isOpen ? video.video : null, running);
    return model;
  })();
  // Keep loading failures observable when the popup is opened, without an unhandled rejection.
  void ready.catch(error => console.warn('[entropy] AI 이미지 모델을 불러오지 못했습니다', error));
  return {
    labels,
    start: () => camera?.start() ?? false,
    stop: () => camera?.stop(),
    getResult: index => classifier?.getResult(index) ?? { className: '', probability: 0 },
    async openInput(signal: AbortSignal) {
      signal.throwIfAborted();
      const wasRunning = running();
      if (wasRunning) pause();
      let openedHere = false;
      let openedVersion = 0;
      try {
        const model = await ready;
        signal.throwIfAborted();
        model.clearResult();
        if (!video.isOpen) {
          const opening = video.open();
          openedHere = true;
          openedVersion = video.version;
          await opening;
        }
        signal.throwIfAborted();
        const result = await openImagePopup({ parent, getVideo: () => video.isOpen ? video.video : null,
          predict: canvas => model.predict(canvas), signal });
        if (result) model.setResult(result);
      } finally {
        if (openedHere) video.closeIfVersion(openedVersion);
        if (wasRunning && !signal.aborted) resume();
      }
    },
    dispose() { disposed = true; camera?.stop(); classifier?.dispose(); },
  };
}
