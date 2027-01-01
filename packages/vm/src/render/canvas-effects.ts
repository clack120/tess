import { CanvasSource, Texture, type Sprite } from 'pixi.js';

// CanvasRenderer skips ColorMatrixFilter. Bake costume pixels only when the
// source or effects change, keeping the shared costume and collision mask intact.
interface EffectTexture {
  source: Texture;
  texture: Texture | null;
  key: string;
}

export class CanvasEffects {
  private readonly sprites = new WeakMap<Sprite, EffectTexture>();

  apply(sprite: Sprite, matrices: number[][]): void {
    let state = this.sprites.get(sprite);
    const source = state?.texture === sprite.texture ? state.source : sprite.texture;
    const key = matrices.map(matrix => matrix.join(',')).join('/');
    if (state && state.source === source && state.key === key) return;
    if (!state && !matrices.length) return;

    // Build the replacement first so a failed read leaves the last good texture.
    const texture = matrices.length && source !== Texture.EMPTY ? this.bake(source, matrices) : null;
    if (!state) {
      state = { source, texture: null, key: '' };
      this.sprites.set(sprite, state);
      const owned = state;
      sprite.once('destroyed', () => { owned.texture?.destroy(true); owned.texture = null; });
    }
    const previous = state.texture;
    state.source = source;
    state.texture = texture;
    state.key = key;
    sprite.texture = texture ?? source;
    previous?.destroy(true);
  }

  private bake(source: Texture, matrices: number[][]): Texture {
    const resolution = source.source.resolution;
    const frame = source.frame;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(frame.width * resolution));
    canvas.height = Math.max(1, Math.round(frame.height * resolution));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas 2D 색상 효과를 초기화하지 못했습니다.');
    context.drawImage(source.source.resource as CanvasImageSource,
      frame.x * resolution, frame.y * resolution, frame.width * resolution, frame.height * resolution,
      0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    applyColorMatrices(pixels.data, matrices);
    context.putImageData(pixels, 0, 0);
    return new Texture({ source: new CanvasSource({ resource: canvas, resolution }) });
  }
}

// Entry clamps between brightness, hue and colour filters. All three preserve
// alpha; ImageData stores straight RGB, as the shader does before applying them.
export function applyColorMatrices(pixels: Uint8ClampedArray, matrices: number[][]): void {
  for (const matrix of matrices) {
    for (let at = 0; at < pixels.length; at += 4) {
      if (pixels[at + 3] === 0) continue;
      const r = pixels[at]!, g = pixels[at + 1]!, b = pixels[at + 2]!, a = pixels[at + 3]!;
      pixels[at] = matrix[0]! * r + matrix[1]! * g + matrix[2]! * b + matrix[3]! * a + matrix[4]! * 255;
      pixels[at + 1] = matrix[5]! * r + matrix[6]! * g + matrix[7]! * b + matrix[8]! * a + matrix[9]! * 255;
      pixels[at + 2] = matrix[10]! * r + matrix[11]! * g + matrix[12]! * b + matrix[13]! * a + matrix[14]! * 255;
    }
  }
}
