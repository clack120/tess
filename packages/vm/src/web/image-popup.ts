import type { ImageLearningResult } from '../runtime/image-learning.ts';

export interface ImagePopupOptions {
  parent: HTMLElement;
  // The host owns the video stream and stops it at the appropriate lifecycle boundary.
  getVideo(): CanvasImageSource | null;
  predict(image: HTMLCanvasElement): Promise<ImageLearningResult[]>;
  signal?: AbortSignal;
}

// This popup asks for one frame; the caller pauses/resumes the project and owns
// the camera. Cancellation does not replace the previous prediction with a guess.
export function openImagePopup(options: ImagePopupOptions): Promise<ImageLearningResult[] | null> {
  options.signal?.throwIfAborted();
  const doc = options.parent.ownerDocument;
  const overlay = doc.createElement('div');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '이미지 입력');
  Object.assign(overlay.style, { position: 'absolute', inset: '0', display: 'grid', placeItems: 'center', background: '#0008', zIndex: '1000' });
  const panel = doc.createElement('div');
  Object.assign(panel.style, { background: '#fff', color: '#222', borderRadius: '8px', padding: '16px', display: 'grid', gap: '8px', maxWidth: '95%', boxSizing: 'border-box' });
  const title = doc.createElement('strong'); title.textContent = '이미지 입력';
  const canvas = doc.createElement('canvas'); canvas.width = 224; canvas.height = 224;
  canvas.setAttribute('aria-label', '카메라 미리보기');
  Object.assign(canvas.style, { maxWidth: '100%', background: '#eee' });
  const status = doc.createElement('div'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const buttons = doc.createElement('div'); Object.assign(buttons.style, { display: 'flex', gap: '8px', justifyContent: 'end' });
  const capture = doc.createElement('button'); capture.type = 'button'; capture.textContent = '입력';
  const close = doc.createElement('button'); close.type = 'button'; close.textContent = '닫기';
  buttons.append(capture, close); panel.append(title, canvas, status, buttons); overlay.append(panel); options.parent.append(overlay);
  const view = doc.defaultView;
  let frame: number | undefined;
  let finished = false;
  let busy = false;
  return new Promise((resolve, reject) => {
    const finish = (result: ImageLearningResult[] | null, failure?: unknown) => {
      if (finished) return;
      finished = true;
      if (frame !== undefined) view?.cancelAnimationFrame(frame);
      options.signal?.removeEventListener('abort', abort);
      overlay.remove();
      if (failure !== undefined) reject(failure); else resolve(result);
    };
    const abort = () => finish(null, options.signal?.reason ?? new DOMException('취소했습니다', 'AbortError'));
    const paint = () => {
      if (finished) return;
      const video = options.getVideo();
      const context = canvas.getContext('2d');
      if (video && context) {
        try { context.drawImage(video, 0, 0, 224, 224); if (!busy) { status.textContent = ''; capture.disabled = false; } }
        catch { status.textContent = '카메라를 준비하는 중입니다.'; capture.disabled = true; }
      } else { status.textContent = '카메라를 준비하는 중입니다.'; capture.disabled = true; }
      if (view) frame = view.requestAnimationFrame(paint);
    };
    close.addEventListener('click', () => finish(null));
    overlay.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); finish(null); } });
    capture.addEventListener('click', () => {
      if (busy) return;
      busy = true; capture.disabled = true; status.textContent = '이미지를 분석하는 중입니다.';
      void options.predict(canvas).then(result => finish(result), error => {
        if (finished) return;
        busy = false; status.textContent = error instanceof Error ? error.message : String(error);
      });
    });
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) { abort(); return; }
    paint(); close.focus();
  });
}
