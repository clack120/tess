// Keep Entry's stage coordinates and apply sharpness through renderer resolution.
import {
  Application,
  Assets,
  CanvasTextGenerator,
  CanvasTextMetrics,
  Color,
  TextStyle,
  ColorMatrixFilter,
  Container,
  DOMAdapter,
  Graphics,
  Sprite,
  Text,
  Texture,
  fontStringFromTextStyle,
  type TextureSource,
  type RenderGroup,
} from 'pixi.js';
import { stage, strokeWidth, type Entity, type Picture, type Stroke, type Target } from '../runtime/model.ts';
import type { Renderer } from '../runtime/engine.ts';
import { buildMask } from '../collision/mask-image.ts';
import type { AlphaMask } from '../collision/mask.ts';
import { Overlay, type TableLike } from './overlay.ts';
import { entityBounds, type Rect } from '../collision/detect.ts';
import { fillParts } from './fill.ts';
import { fetchAsset } from '../web/fetch-retry.ts';
import { fetchPixiAsset } from '../web/local-pixi-asset.ts';
import { loadYield } from '../web/load-yield.ts';
import { isSegment, SegmentBatch, SEGMENT_FLOOR } from './segments.ts';
import { configureSwiftShaderBatching } from './batch-textures.ts';
import { CanvasEffects } from './canvas-effects.ts';
import {
  FULLSCREEN_CANVAS_WIDTH,
  MAX_SHARPNESS,
  MIN_CANVAS_WIDTH,
  MIN_TEXT_SHARPNESS,
  svgBudgetScale,
  svgSharpness,
  textSharpness,
} from './sharpness.ts';

let adapterRouted = false;

// Route Pixi's texture and SVG requests through the shared retry and asset cache path.
function routePixiFetch(): void {
  if (adapterRouted || !DOMAdapter) return;
  adapterRouted = true;
  // Worker loads bypass DOMAdapter.fetch; main-thread loads measured no slower in Chromium and Firefox.
  Assets.setPreferences?.({ preferWorkers: false });
  const base = DOMAdapter.get();
  DOMAdapter.set({ ...base, fetch: (url: RequestInfo, options?: RequestInit) =>
    typeof url === 'string' ? fetchPixiAsset(url, options?.signal ?? undefined) : base.fetch(url, options),
  createCanvas: (width?: number, height?: number) => withPageLang(base.createCanvas(width, height)) });
}

// Canvas text picks fallback fonts by the canvas's language. Entry draws on a canvas in the page and
// inherits the page's; detached canvases have none, so they get it here.
export function withPageLang<T>(canvas: T): T {
  const lang = typeof document === 'undefined' ? '' : document.documentElement?.lang;
  if (lang && typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement && !canvas.lang) {
    canvas.lang = lang;
  }
  return canvas;
}

interface Ink {
  color: number;
  // Eight-digit hex carries alpha; other supported colors are opaque.
  alpha: number;
}

// Ignore invalid colors like canvas does; keep alpha separately so eight-digit colors remain transparent.
const colorCache = new Map<string, Ink | null>();

type StampSprite = Sprite & { __baked?: string; __stampFilter?: ColorMatrixFilter; __stampFilters?: ColorMatrixFilter[] };

interface Baked {
  url: string;
  src: string;
  resolution: number;
}

// PIXI shares all loaded textures across runners on the same page.
const bakedHolds = new Map<string, number>();
const unloading = new Map<string, Promise<void>>();
// Counts unloads: a batch built before one may still bind the unloaded texture.
let bakeUnloads = 0;

function holdBaked(src: string): void {
  src = new URL(src, document.baseURI).href;
  bakedHolds.set(src, (bakedHolds.get(src) ?? 0) + 1);
}

function releaseBaked(src: string): void {
  src = new URL(src, document.baseURI).href;
  const held = bakedHolds.get(src) ?? 0;
  if (held > 1) {
    bakedHolds.set(src, held - 1);
    return;
  }
  bakedHolds.delete(src);
  bakeUnloads += 1;
  const job = Assets.unload(src).catch(() => undefined).then(() => {
    Assets.resolver.removeAlias(src);
    unloading.delete(src);
  });
  unloading.set(src, job);
}

function usableColor(value: unknown): Ink | null {
  const text = String(value ?? '');
  const known = colorCache.get(text);
  if (known !== undefined) {
    return known;
  }
  let parsed: Ink | null = null;
  try {
    const color = new Color(text);
    parsed = { color: color.toNumber(), alpha: color.alpha };
  } catch {
    parsed = null;
  }
  colorCache.set(text, parsed);
  if (colorCache.size > 1024) colorCache.delete(colorCache.keys().next().value!);
  return parsed;
}

const LOAD_CONCURRENCY = 12;
const TEXT_STYLE_LIMIT = 512;
const TEXT_HIT_MAX_SIDE = 4096;
const TEXT_HIT_MASK_LIMIT = 1024 * 1024;
const TEXT_HIT_CACHE_LIMIT = 4 * TEXT_HIT_MASK_LIMIT;
// Budget for eager uploads: 128 MiB of RGBA pixels before mipmaps.
const WARMUP_PIXELS = 32 * 1024 * 1024;
const BLACK: Ink = { color: 0, alpha: 1 };
// Match Entry's difference between text-box reposition and WebGL offsets.
const TEXT_BOX_TOP_OFFSET = 10 - 5.9;
const TEXT_BOX_REPOSITION_THRESHOLD = 10;
const TEXT_BOX_PADDED_FONTS = new Set(['Nanum Gothic Coding', 'SDMapssi']);

interface TextHitMask {
  width: number;
  height: number;
  alpha: Uint8Array;
}

interface EntityView {
  readonly entity: Entity;
  root: Container;
  sprite: Sprite | null;
  background: Graphics | null;
  text: Text | null;
  decoration: Graphics | null;
  filter: ColorMatrixFilter | null;
  effectFilters: ColorMatrixFilter[];
  effectValues?: readonly [number, number, number];
  pictureId: string | null;
  // Invalid input keeps the last readable text color.
  colour: Ink | null;
  textVersion?: number;
  textLayout?: readonly unknown[];
  textStyleInputs?: readonly [string, number, boolean, boolean, number, boolean, number, number, number, string, TextStyle];
  canvasTextY?: number;
  // Keep strokes and fills just below their source entity.
  brush: PenView | null;
  paint: PenView | null;
  stamps: StampSprite[];
}

// Composite each translucent pen group once so overlapping strokes do not darken.
interface PenView {
  root: Container;
  groups: PenGroup[];
}

interface PenGroup {
  // Cache translucent groups so their alpha applies once to all overlaps.
  node: Container;
  graphics: Graphics;
  segments: SegmentBatch | null;
  // Skip redrawing unchanged groups.
  drawn: string;
}

const PAINT_FIRST = ['paint', 'brush'] as const;
const BRUSH_FIRST = ['brush', 'paint'] as const;

// Create each pen layer in the order the entity first uses it.
function penOrderOf(entity: Entity): ReadonlyArray<'paint' | 'brush'> {
  const paint = entity.paint?.started ?? Infinity;
  const brush = entity.brush?.started ?? Infinity;
  return paint <= brush ? PAINT_FIRST : BRUSH_FIRST;
}

function svgSize(head: string): { width: number; height: number } | null {
  const width = /\swidth\s*=\s*["']([\d.]+)/.exec(head);
  const height = /\sheight\s*=\s*["']([\d.]+)/.exec(head);
  if (width && height) {
    return { width: Number(width[1]), height: Number(height[1]) };
  }
  const box = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(head);
  return box ? { width: Number(box[1]), height: Number(box[2]) } : null;
}

// Enable mipmaps for oversized vector textures so scaled and rotated drawings stay smooth.
function vectorTextureData(
  width: number,
  height: number,
  resolution: number,
): Record<string, unknown> {
  // Match the explicit SVG dimensions so PIXI allocates a canvas of the intended size.
  return { width, height, resolution, autoGenerateMipmaps: true };
}

// Set SVG pixel dimensions before loading so the browser rasterizes sharply instead of enlarging pixels.
function overlayTextResolution(displayScale: number): number {
  return Math.min(MAX_SHARPNESS, Math.max(MIN_TEXT_SHARPNESS, Math.ceil(displayScale * 2) / 2));
}

export function isVectorUrl(url: string): boolean {
  return /\.svg(?:[?#]|$)/i.test(url) || /^data:image\/svg\+xml[;,]/i.test(url);
}

export function sizedVector(text: string, width: number, height: number): string {
  const open = /<svg\b[^>]*>/i.exec(text);
  if (!open) return '';
  const head = open[0]
    .replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\/?>$/, '');
  // Without a viewBox, increasing the viewport leaves path coordinates small.
  // Preserve that coordinate system before choosing a sharper raster size.
  const original = /\sviewBox\s*=/.test(open[0]) ? null : svgSize(open[0]);
  const box = original && Number.isFinite(original.width) && Number.isFinite(original.height) &&
    original.width > 0 && original.height > 0 ? ` viewBox="0 0 ${original.width} ${original.height}"` : '';
  const close = /\/>$/.test(open[0]) ? '/>' : '>';
  const sized = `${head}${box} width="${Math.round(width)}" height="${Math.round(height)}"${close}`;
  const body = text.slice(open.index + open[0].length);
  const whole = `${text.slice(0, open.index)}${sized}${body}`;
  // Use an SVG data URL because PIXI cannot choose the SVG loader from a blob URL.
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(whole)}`;
}

const sameStyle = (a: Stroke, b: Stroke) =>
  a.color === b.color &&
  a.thickness === b.thickness &&
  a.opacity === b.opacity &&
  a.fill === b.fill;

interface OwnedContainer extends Container {
  __entity?: Entity;
}

export interface RendererOptions {
  lazyAssets?: boolean;
  canvas?: HTMLCanvasElement;
  parent?: HTMLElement;
  /** Extra sharpness on top of the device pixel ratio. */
  quality?: number;
  background?: string;
  antialias?: boolean;
  /** Take the vector costume where one exists. On unless turned off. */
  svg?: boolean;
  /**
   * 부스트 모드 — 엔트리에서 이것은 **WebGL 렌더러를 고르는 스위치**입니다
   * (`Entry.setBasicPaint` 의 `GEHelper.isWebGL`). 켜면 채우기가 PIXI 로 가고,
   * 끄면 캔버스로 가는데 둘은 자기교차 경로를 다르게 칠합니다. VM 과 같이 기본은 켬입니다.
   */
  boost?: boolean;
}

// Oversized Entry vectors may lose saved framing; use their raster copy instead.
export const PAINT_CANVAS = { width: 960, height: 540 };

// Rasterize again only after sharpness grows by this amount.
const SVG_REBAKE_RATIO = 1.25;
const BUDGET_PASSES = 8;
const SVG_PEEK = 4096;
// Allow one pixel of size mismatch for rounding during Entry saves.
const SIZE_SLACK = 1;

export class PixiRenderer implements Renderer {
  renderCount = 0;
  readonly app = new Application();
  readonly world = new Container();
  private videoSprite: Sprite | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private readonly sceneLayers = new Map<string, Container>();
  private readonly sceneTargets = new Map<string, Target[]>();
  private readonly views = new Map<Entity, EntityView>();
  // Immutable raster sources are classified once, and only for a full-stage
  // background candidate. Null records an unsafe or non-uniform source.
  private readonly solidSources = new WeakMap<ImageBitmap, number | null>();
  private solidClear: { sprite: Sprite; color: number; previous: number } | null = null;
  private inspection: { entity: Entity | null; bounds: Graphics; clones: Graphics; rotated: Graphics; highlight: Graphics; all: boolean; at: number;
    rectangles: Float64Array; count: number } | null = null;
  private readonly inspectionRect: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private readonly inspectionMatrix = new Float64Array(6);
  private readonly inspectionCorners = new Float64Array(8);
  private readonly penDirty = new Set<Entity>();
  private readonly textures = new Map<string, Texture>();
  private readonly images = new Map<string, CanvasImageSource>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly svgBaked = new Map<string, Baked>();
  private readonly rasterSources = new Map<string, string>();
  private readonly rebaking = new Map<string, object>();
  private readonly retiredBakes: Baked[] = [];
  private seenUnloads = 0;
  private preloadVersion = 0;
  private readonly warmedSources = new WeakSet<TextureSource>();
  private warmedPixels = 0;
  // Cache SVG markup so resized copies do not fetch it again.
  private readonly svgTexts = new Map<string, string>();
  private readonly svgTextLoads = new Map<string, Promise<string>>();
  private readonly pictures = new Map<string, Picture>();
  private overlay: Overlay | null = null;
  private canvasEffects: CanvasEffects | null = null;
  private quality: number;
  private ready = false;
  private redraw = true;
  // Render groups are pooled by Pixi; key by their actual root so a returned
  // group cannot retain a destroyed entity tree through this cache.
  private readonly drawnRoots = new WeakMap<Container, { transform: number; view: number }>();
  private readonly contextRestored = () => { this.redraw = true; this.flush(); };
  private destroyed = false;
  private readonly controller = new AbortController();
  private lastResolution = 0;
  private svgBudget = 1;
  private svgSizes: Array<{ id: string; width: number; height: number }> = [];
  private readonly syncFailed = new WeakSet<Entity>();
  private fontsWait: Promise<void> | null = null;
  private readonly svgPicks = new Map<string, Map<string, boolean>>();
  // Track the largest drawn scale without shrinking it again.
  private readonly svgScales = new Map<string, number>();
  // Recheck growing vectors once at the end of flush.
  private svgScaleGrew = false;
  private readonly measureStyle = new TextStyle();
  private readonly textStyles = new Map<string, TextStyle>();
  private readonly textBaselines = new Map<string, { shift: number; canvasLineHeight: number }>();
  private readonly textHitMasks = new Map<string, TextHitMask>();
  private textHitBytes = 0;
  private readonly textHitPoint = { x: 0, y: 0 };
  // Cache finished strokes because they never change; measure only the active stroke again.
  private fillCache = new WeakMap<Stroke, { boost: boolean; parts: number[][] | null }>();

  private measureCanvas: CanvasRenderingContext2D | null | undefined;

  constructor(options: RendererOptions = {}) {
    this.quality = options.quality ?? 1;
    this.options = options;
  }

  private options: RendererOptions;

  async init(): Promise<void> {
    routePixiFetch();
    const options = this.options;
    await this.app.init({
      width: stage.worldWidth,
      height: stage.worldHeight,
      background: options.background ?? '#ffffff',
      antialias: options.antialias ?? true,
      autoDensity: false,
      resolution: this.pixelRatio(),
      canvas: options.canvas,
      preference: ['webgl', 'canvas'],
    });
    const renderer = this.app.renderer;
    if (renderer.name === 'canvas') this.canvasEffects = new CanvasEffects();
    if ('gl' in renderer) {
      configureSwiftShaderBatching(renderer);
      // Pixi refreshes its hardware limits after a lost WebGL context returns.
      renderer.runners.contextChange.add({ contextChange: () => configureSwiftShaderBatching(renderer) });
    }
    this.app.ticker.autoStart = false;
    this.app.ticker.stop();
    this.applyStageSize();
    this.app.stage.addChild(this.world);
    this.overlay = new Overlay(this.app.stage);
    // Clear to the stage color before loading costumes.
    this.app.canvas.style.background = options.background ?? '#ffffff';
    this.draw();
    if (options.parent && !options.canvas) {
      options.parent.appendChild(this.app.canvas);
    }
    this.ready = true;
    this.app.canvas.addEventListener('webglcontextrestored', this.contextRestored);
  }

  private pixelRatio(): number {
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    return Math.max(1, Math.min(MAX_SHARPNESS, dpr * this.quality));
  }

  // Texture sharpness includes Entry's 4/3 stage scale and renderer resolution.
  private displayScale(): number {
    const resolution = this.ready ? this.app.renderer.resolution : this.pixelRatio();
    return stage.scale * resolution;
  }

  private svgResolution(picture: Picture): number {
    return svgSharpness(
      this.displayScale(),
      picture.dimension.width,
      picture.dimension.height,
      this.svgBudget,
      this.svgScales.get(picture.id) ?? 1,
    );
  }

  // Round drawn scale upward in half steps to avoid rasterizing again every frame.
  private noteSvgScale(entity: Entity): void {
    const id = entity.picture?.id;
    if (!id || !this.svgBaked.has(id)) {
      return;
    }
    const drawn = Math.ceil(Math.max(Math.abs(entity.scaleX), Math.abs(entity.scaleY)) * 2) / 2;
    if (drawn <= (this.svgScales.get(id) ?? 1)) {
      return;
    }
    this.svgScales.set(id, drawn);
    this.svgScaleGrew = true;
  }

  // Share the vector texture budget so hundreds of costumes cannot exhaust GPU memory.
  private setSvgBudget(targets: Target[]): void {
    const counted = new Set<string>();
    this.svgSizes = [];
    for (const target of targets) {
      for (const picture of target.pictures) {
        if (picture.imageType === 'svg' && !counted.has(picture.id)) {
          counted.add(picture.id);
          this.svgSizes.push({ id: picture.id, ...picture.dimension });
        }
      }
    }
    this.fitSvgBudget();
  }

  // Recompute after scaling because pixel caps and half-step rounding change the final budget.
  private fitSvgBudget(): void {
    const display = this.displayScale();
    let budget = 1;
    for (let pass = 0; pass < BUDGET_PASSES; pass += 1) {
      let pixels = 0;
      for (const { id, width, height } of this.svgSizes) {
        const one = svgSharpness(display, width, height, budget, this.svgScales.get(id) ?? 1);
        pixels += width * height * one * one;
      }
      const tighter = svgBudgetScale(pixels);
      if (tighter === 1) {
        break;
      }
      budget *= tighter;
    }
    this.svgBudget = budget;
  }

  applyStageSize(): void {
    this.world.position.set(stage.worldWidth / 2, stage.worldHeight / 2);
    this.world.scale.set(stage.scale);
    this.overlay?.applyStageSize();
    if (this.ready) {
      this.lastResolution = 0;
      this.app.renderer.resize(stage.worldWidth, stage.worldHeight);
      this.redraw = true;
    }
  }

  // Entry puts webcam output behind the object container, mirrored by default.
  setVideo(video: HTMLVideoElement | null, horizontal: boolean, vertical: boolean, transparency: number): void {
    if (video !== this.videoElement) {
      if (this.videoSprite) { this.world.removeChild(this.videoSprite); this.videoSprite.destroy(); this.videoSprite = null; }
      this.videoElement = video;
      if (video) {
        this.videoSprite = new Sprite(Texture.from(video));
        this.videoSprite.anchor.set(0.5);
        this.world.addChildAt(this.videoSprite, 0);
      }
    }
    if (this.videoSprite) {
      this.videoSprite.width = stage.width;
      this.videoSprite.height = stage.height;
      this.videoSprite.scale.x = Math.abs(this.videoSprite.scale.x) * (horizontal ? -1 : 1);
      this.videoSprite.scale.y = Math.abs(this.videoSprite.scale.y) * (vertical ? -1 : 1);
      this.videoSprite.alpha = (100 - transparency) / 100;
    }
    this.redraw = true;
  }

  layout(width: number, height: number): { width: number; height: number } | null {
    if (!this.ready) {
      return null;
    }
    const fit = Math.min(width / stage.worldWidth, height / stage.worldHeight);
    const cssWidth = Math.max(1, Math.floor(stage.worldWidth * fit));
    const cssHeight = Math.max(1, Math.floor(stage.worldHeight * fit));
    // Keep at least HD buffer width, or full HD when displayed that wide.
    const floorWidth = cssWidth >= MIN_CANVAS_WIDTH ? FULLSCREEN_CANVAS_WIDTH : MIN_CANVAS_WIDTH;
    const resolution = Math.min(
      MAX_SHARPNESS,
      Math.max(floorWidth / stage.worldWidth, (cssWidth / stage.worldWidth) * this.pixelRatio()),
    );
    if (this.lastResolution !== resolution) {
      this.lastResolution = resolution;
      this.app.renderer.resolution = resolution;
      this.app.renderer.resize(stage.worldWidth, stage.worldHeight);
      // Rebuild text and vector textures when a larger canvas changes sharpness and budget.
      this.markTextDirty();
      this.fitSvgBudget();
      void this.rebakeVectors();
      this.overlay?.setTextResolution(overlayTextResolution(stage.scale * resolution));
      // Draw immediately after resize so paused or idle stages do not stay black.
      this.draw();
    }
    const canvas = this.app.canvas;
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    return { width: cssWidth, height: cssHeight };
  }

  setQuality(quality: number): void {
    this.quality = quality;
  }

  private markTextDirty(): void {
    for (const [entity, view] of this.views) {
      if (view.text) {
        entity.dirty = true;
      }
    }
  }

  // Keep old vector textures valid until their replacements are ready.
  private async rebakeVectors(): Promise<void> {
    if (this.destroyed) return;
    const jobs: Array<{ id: string; url: string; resolution: number; baked: Baked }> = [];
    for (const [id, baked] of this.svgBaked) {
      const picture = this.pictures.get(id);
      if (!picture) {
        continue;
      }
      const wanted = this.svgResolution(picture);
      if (wanted > baked.resolution * SVG_REBAKE_RATIO) {
        jobs.push({ id, url: baked.url, resolution: wanted, baked });
      }
    }
    // Limit parallel rasterization so loading many vectors cannot stall every frame.
    await pool(jobs, LOAD_CONCURRENCY, (job) => this.bakeVector(job.id, job.url, job.resolution, job.baked));
  }

  private async bakeVector(id: string, url: string, resolution: number, expected = this.svgBaked.get(id)): Promise<void> {
    const previous = this.svgBaked.get(id);
    const picture = this.pictures.get(id);
    if (!picture || !previous || previous !== expected || this.destroyed || this.rebaking.has(id)) {
      return;
    }
    const request = {};
    this.rebaking.set(id, request);
    const current = () => !this.destroyed && this.rebaking.get(id) === request;
    let src = url;
    try {
      const loaded = await this.loadVector(picture, url, resolution);
      src = loaded.src;
      if (!current()) { releaseBaked(src); return; }
      this.keepBaked(id, { url, src, resolution });
      const texture = loaded.texture;
      this.textures.set(id, texture);
      // Keep collision masks at their original scale so resizing cannot change collision results.
      for (const [entity, view] of this.views) {
        if (view.sprite && view.pictureId === id) {
          view.pictureId = null;
          entity.dirty = true;
        }
      }
      // Sprites hold the old texture until the next flush, and a resize draws before that,
      // so it is released after the frame that drew its successor.
      this.retiredBakes.push(previous);
    } catch (error) {
      if (!current()) return;
      console.warn('[entropy] 벡터 모양을 새 해상도로 다시 그리지 못했습니다', id, error);
      // Keep the currently visible texture if replacing it fails.
      const failed = this.svgBaked.get(id);
      if (failed && failed !== previous) {
        this.svgBaked.delete(id);
        this.dropBaked(failed);
      }
      this.svgBaked.set(id, previous);
    } finally {
      if (this.rebaking.get(id) === request) this.rebaking.delete(id);
    }
  }

  private keepBaked(id: string, baked: Baked): void {
    this.svgBaked.set(id, baked);
  }

  private dropBaked(baked: Baked | undefined): void {
    if (baked) {
      releaseBaked(baked.src);
    }
  }

  canvasRect(): DOMRect {
    return this.app.canvas.getBoundingClientRect();
  }

  setCursor(cursor: string): void {
    const canvas = this.app.canvas;
    if (canvas.style.cursor !== cursor) {
      canvas.style.cursor = cursor;
    }
  }

  setInspection(entity: Entity | null, all = false): void {
    if (this.inspection?.entity === entity && this.inspection.all === all) return;
    if (!entity && !all) {
      this.inspection?.bounds.destroy();
      this.inspection?.clones.destroy();
      this.inspection?.rotated.destroy();
      this.inspection?.highlight.destroy();
      this.inspection = null;
      return;
    }
    if (!this.inspection) {
      const bounds = new Graphics();
      const clones = new Graphics();
      const rotated = new Graphics();
      const highlight = new Graphics();
      bounds.eventMode = clones.eventMode = rotated.eventMode = highlight.eventMode = 'none';
      this.app.stage.addChild(bounds, clones, rotated, highlight);
      this.inspection = { entity, bounds, clones, rotated, highlight, all, at: -Infinity, rectangles: new Float64Array(0), count: 0 };
    } else {
      this.inspection.entity = entity;
      this.inspection.all = all;
      this.inspection.at = -Infinity;
    }
  }

  private inspectionQuad(entity: Entity): Float64Array {
    const matrix = entity.worldMatrix(this.inspectionMatrix);
    const corners = this.inspectionCorners;
    const text = entity.type === 'textBox';
    const offset = text && !entity.lineBreak ? (entity.textAlign === 1 ? entity.width / 2 : entity.textAlign === 2 ? -entity.width / 2 : 0) : 0;
    const left = text ? offset - entity.width / 2 : 0;
    const top = text ? -entity.height / 2 : 0;
    const right = left + entity.width, bottom = top + entity.height;
    corners[0] = matrix[0]! * left + matrix[2]! * top + matrix[4]!;
    corners[1] = matrix[1]! * left + matrix[3]! * top + matrix[5]!;
    corners[2] = matrix[0]! * right + matrix[2]! * top + matrix[4]!;
    corners[3] = matrix[1]! * right + matrix[3]! * top + matrix[5]!;
    corners[4] = matrix[0]! * right + matrix[2]! * bottom + matrix[4]!;
    corners[5] = matrix[1]! * right + matrix[3]! * bottom + matrix[5]!;
    corners[6] = matrix[0]! * left + matrix[2]! * bottom + matrix[4]!;
    corners[7] = matrix[1]! * left + matrix[3]! * bottom + matrix[5]!;
    return corners;
  }

  private drawInspection(): void {
    const inspect = this.inspection;
    if (!inspect) return;
    const boundsOf = (entity: Entity): Rect | null => {
      if (entity.removed || !this.sceneLayers.get(entity.target.sceneId)?.visible) return null;
      const rect = entityBounds(entity, this.inspectionRect);
      if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y)
        || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return null;
      if (rect.x > stage.worldWidth || rect.y > stage.worldHeight
        || rect.x + rect.width < 0 || rect.y + rect.height < 0) return null;
      return rect;
    };
    const traceQuad = (graphics: Graphics, coordinates: Float64Array, at = 0) => {
      graphics.moveTo(coordinates[at]!, coordinates[at + 1]!);
      for (let point = at + 2; point < at + 8; point += 2) graphics.lineTo(coordinates[point]!, coordinates[point + 1]!);
      graphics.closePath();
    };
    const now = performance.now();
    // Whole-scene boxes update at up to 30 Hz; one hovered target follows each rendered frame.
    if (now - inspect.at >= 1000 / 30) {
      inspect.at = now;
      let count = 0;
      let changed = false;
      let rotatedCount = 0;
      let originalCount = 0, cloneCount = 0;
      const drawBounds = (x: number, y: number, width: number, height: number, clone: boolean) => {
        (clone ? inspect.clones : inspect.bounds).rect(x, y, width, height);
        if (clone) cloneCount++; else originalCount++;
      };
      const drawRotated = (values: Float64Array, at: number) => {
        traceQuad(inspect.rotated, values, at);
        rotatedCount++;
      };
      const redraw = () => {
        inspect.bounds.clear();
        inspect.clones.clear();
        inspect.rotated.clear();
        for (let at = 0; at < count * 13; at += 13) {
          const flags = inspect.rectangles[at + 4]!;
          drawBounds(inspect.rectangles[at]!, inspect.rectangles[at + 1]!, inspect.rectangles[at + 2]!, inspect.rectangles[at + 3]!, !!(flags & 2));
          if (flags & 1) drawRotated(inspect.rectangles, at + 5);
        }
      };
      if (inspect.all) {
        for (const entity of this.views.keys()) {
          const rect = boundsOf(entity);
          if (!rect) continue;
          const at = count * 13;
          if (at + 13 > inspect.rectangles.length) {
            const larger = new Float64Array(Math.max(64, inspect.rectangles.length * 2));
            larger.set(inspect.rectangles); inspect.rectangles = larger;
          }
          const width = Math.max(1, rect.width), height = Math.max(1, rect.height);
          const rotated = Number.isFinite(entity.rotation) && Math.abs(Math.sin(entity.rotation * Math.PI / 90)) > 1e-10;
          const flags = Number(rotated) | (entity.isClone ? 2 : 0);
          const corners = rotated ? this.inspectionQuad(entity) : this.inspectionCorners;
          if (!changed && (count >= inspect.count || inspect.rectangles[at] !== rect.x || inspect.rectangles[at + 1] !== rect.y
            || inspect.rectangles[at + 2] !== width || inspect.rectangles[at + 3] !== height
            || inspect.rectangles[at + 4] !== flags
            || (rotated && corners.some((value, i) => inspect.rectangles[at + 5 + i] !== value)))) {
            changed = true;
            redraw();
          }
          inspect.rectangles[at] = rect.x; inspect.rectangles[at + 1] = rect.y;
          inspect.rectangles[at + 2] = width; inspect.rectangles[at + 3] = height;
          inspect.rectangles[at + 4] = flags;
          if (rotated) inspect.rectangles.set(corners, at + 5);
          if (changed) {
            drawBounds(rect.x, rect.y, width, height, !!entity.isClone);
            if (rotated) drawRotated(corners, 0);
          }
          count++;
        }
      }
      if (!changed && count !== inspect.count) { changed = true; redraw(); }
      if (changed && originalCount) inspect.bounds.stroke({ color: 0x3488cf, width: 1, alpha: 0.7 });
      if (changed && cloneCount) inspect.clones.stroke({ color: 0x45b96b, width: 1, alpha: 0.7 });
      if (changed && rotatedCount) inspect.rotated.stroke({ color: 0xffa43a, width: 1, alpha: 0.9 });
      inspect.count = count;
    }
    inspect.highlight.clear();
    const entity = inspect.entity;
    if (entity && this.views.has(entity) && boundsOf(entity)) {
      const outline = inspect.highlight;
      const color = 0xff4fa3;
      const alpha = entity.visible ? 0.95 : 0.45;
      traceQuad(outline, this.inspectionQuad(entity));
      outline.stroke({ color, width: 1.5, alpha });
      const x = entity.x * stage.scale + stage.worldWidth / 2;
      const y = -entity.y * stage.scale + stage.worldHeight / 2;
      outline.moveTo(x - 3, y).lineTo(x + 3, y).moveTo(x, y - 3).lineTo(x, y + 3);
      outline.stroke({ color, width: 1, alpha });
    }
  }

  // Keep a flat display list because clones, strokes, and stamps can sit between other objects.
  attach(targets: Target[], scenes: Array<{ id: string }>): void {
    this.reset();
    for (const scene of scenes) {
      const layer = new Container();
      layer.visible = false;
      layer.sortableChildren = false;
      this.sceneLayers.set(scene.id, layer);
      this.world.addChild(layer);
    }
    for (const scene of scenes) {
      const layer = this.sceneLayers.get(scene.id)!;
      const own = targets.filter((target) => target.sceneId === scene.id);
      this.sceneTargets.set(scene.id, own);
      // The last display object is furthest back.
      for (let i = own.length - 1; i >= 0; i -= 1) {
        const view = this.makeView(own[i]!.entity);
        this.views.set(own[i]!.entity, view);
        layer.addChild(view.root);
      }
    }
  }

  // Reset scene layers on entry so order changes from a previous visit do not persist.
  private sortScene(sceneId: string): void {
    const layer = this.sceneLayers.get(sceneId);
    const targets = this.sceneTargets.get(sceneId);
    if (!layer || !targets) {
      return;
    }
    for (const target of targets) {
      const view = this.views.get(target.entity);
      if (!view) {
        continue;
      }
      for (const stamp of view.stamps) {
        this.dropStamp(stamp);
      }
      view.stamps = [];
      view.brush?.root.destroy({ children: true, context: true });
      view.paint?.root.destroy({ children: true, context: true });
      view.brush = null;
      view.paint = null;
    }
    for (const child of [...layer.children] as OwnedContainer[]) {
      if (!child.__entity || child.__entity.isClone) {
        layer.removeChild(child);
        child.destroy();
      }
    }
    let index = 0;
    for (let i = targets.length - 1; i >= 0; i -= 1) {
      const view = this.views.get(targets[i]!.entity);
      if (view && layer.getChildIndex(view.root) >= 0) {
        layer.setChildIndex(view.root, index);
        index += 1;
      }
    }
  }

  // Exclude strokes and stamps when reporting an entity's object index.
  drawOrder(sceneId: string): Entity[] {
    const layer = this.sceneLayers.get(sceneId);
    if (!layer) {
      return [];
    }
    const children = layer.children as OwnedContainer[];
    const order: Entity[] = [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const entity = children[i]?.__entity;
      if (entity) {
        order.push(entity);
      }
    }
    return order;
  }

  private layerOf(entity: Entity): Container | null {
    return this.sceneLayers.get(entity.target.sceneId) ?? null;
  }

  private indexUnder(entity: Entity): number {
    const layer = this.layerOf(entity);
    const view = this.views.get(entity);
    if (!layer || !view) {
      return -1;
    }
    const index = layer.getChildIndex(view.root);
    return index < 0 ? -1 : index;
  }

  reset(): void {
    this.restoreSolidClear();
    this.redraw = true;
    this.penDirty.clear();
    this.setInspection(null);
    for (const view of this.views.values()) {
      // Release stamp texture references separately because other runners may still use them.
      for (const stamp of view.stamps) {
        this.dropStamp(stamp);
      }
      view.stamps = [];
      view.root.filters = [];
      for (const filter of view.effectFilters ?? []) filter.destroy();
      view.effectFilters = [];
      view.root.destroy({ children: true, context: true });
    }
    this.views.clear();
    this.textStyles.clear();
    this.clearTextHitMasks();
    for (const layer of this.sceneLayers.values()) {
      layer.destroy({ children: true, context: true });
    }
    this.sceneLayers.clear();
    this.sceneTargets.clear();
    this.overlay?.clear();
  }

  destroy(): void {
    this.destroyed = true;
    this.controller.abort();
    if (!this.ready) {
      return;
    }
    this.ready = false;
    this.app.canvas.removeEventListener('webglcontextrestored', this.contextRestored);
    this.reset();
    this.textures.clear();
    this.images.clear();
    this.loading.clear();
    this.rebaking.clear();
    // Unload shared textures only after the last runner releases them.
    for (const baked of [...this.svgBaked.values(), ...this.retiredBakes.splice(0)]) {
      this.dropBaked(baked);
    }
    this.svgBaked.clear();
    for (const src of this.rasterSources.values()) releaseBaked(src);
    this.rasterSources.clear();
    this.svgTexts.clear();
    this.svgTextLoads.clear();
    this.svgPicks.clear();
    this.svgSizes = [];
    this.svgScales.clear();
    this.pictures.clear();
    this.app.destroy({ removeView: true }, { children: true, context: true });
  }

  // Redraw fills and text when boost changes because Entry uses different rendering rules.
  setBoost(on: boolean): void {
    if (this.options.boost === on) {
      return;
    }
    this.options.boost = on;
    // Clear cached splits because the fill rule changed.
    this.fillCache = new WeakMap();
    for (const [entity, view] of this.views) {
      for (const which of PAINT_FIRST) {
        for (const group of view[which]?.groups ?? []) {
          group.drawn = "";
        }
      }
      if (entity.paint || entity.brush) {
        this.penDirty.add(entity);
      }
      if (entity.type === "textBox") {
        view.canvasTextY = 0;
        entity.measure(false);
        entity.dirty = true;
      }
    }
    this.flush();
  }

  setScene(sceneId: string): void {
    this.sortScene(sceneId);
    for (const [id, layer] of this.sceneLayers) {
      layer.visible = id === sceneId;
    }
    if (this.inspection) this.inspection.at = -Infinity;
    // Inactive scenes may never have loaded their first costume in an editor.
    // Refresh even static backgrounds when their layer becomes visible.
    for (const [entity] of this.views) if (entity.target.sceneId === sceneId) entity.dirty = true;
  }

  // Insert clones directly below their source entity, after skipping its strokes and stamps.
  addEntity(entity: Entity, source?: Entity): void {
    if (this.views.has(entity)) {
      return;
    }
    const layer = this.layerOf(entity);
    if (!layer) {
      return;
    }
    const view = this.makeView(entity);
    this.views.set(entity, view);
    if (source) {
      const sourceView = this.views.get(source);
      const base = this.indexUnder(source);
      const offset =
        (sourceView?.brush ? 1 : 0) + (sourceView?.paint ? 1 : 0) + (sourceView?.stamps.length ?? 0);
      const index = base < 0 ? -1 : Math.max(0, base - offset);
      if (index >= 0) {
        layer.addChildAt(view.root, Math.min(index, layer.children.length));
      } else {
        layer.addChild(view.root);
      }
    } else {
      layer.addChild(view.root);
    }
    entity.dirty = true;
  }

  removeEntity(entity: Entity): void {
    const view = this.views.get(entity);
    this.penDirty.delete(entity);
    // Remove the overlay bubble even if its entity view has already gone.
    this.overlay?.forget(entity);
    if (!view) {
      return;
    }
    if (view.sprite && this.solidClear?.sprite === view.sprite) this.restoreSolidClear();
    for (const stamp of view.stamps) {
      this.dropStamp(stamp);
    }
    view.brush?.root.destroy({ children: true, context: true });
    view.paint?.root.destroy({ children: true, context: true });
    view.root.filters = [];
    for (const filter of view.effectFilters ?? []) filter.destroy();
    view.effectFilters = [];
    view.root.destroy({ children: true, context: true });
    this.views.delete(entity);
  }

  private makeView(entity: Entity): EntityView {
    const root: OwnedContainer = new Container();
    root.__entity = entity;
    if (entity.type === 'textBox') {
      const background = new Graphics();
      const colour = usableColor(entity.colour) ?? BLACK;
      const text = new Text({
        text: entity.text,
        style: this.textStyle(entity, colour),
        resolution: this.textResolution(entity),
      });
      text.anchor.set(0.5, 0.5);
      const decoration = new Graphics();
      root.addChild(background, text, decoration);
      return {
        entity,
        root,
        sprite: null,
        background,
        text,
        decoration,
        filter: null,
        effectFilters: [],
        pictureId: null,
        colour,
        brush: null,
        paint: null,
        stamps: [],
      };
    }
    const sprite = new Sprite(Texture.EMPTY);
    root.addChild(sprite);
    return {
      entity,
      root,
      sprite,
      background: null,
      text: null,
      decoration: null,
      filter: null,
      effectFilters: [],
      pictureId: null,
      colour: null,
      brush: null,
      paint: null,
      stamps: [],
    };
  }

  // Load the first scene first and limit parallel costume requests to keep the page responsive.
  async preload(
    targets: Target[],
    sceneId?: string,
    onLoaded?: (ok: boolean) => void,
    onlyCurrent = false,
    warmTextures = false,
  ): Promise<void> {
    const version = ++this.preloadVersion;
    const current = () => !this.destroyed && this.preloadVersion === version;
    const wanted = new Map(targets.flatMap(target => target.pictures).map(picture => [picture.id, picture]));
    const release: Array<() => void> = [];
    for (const [id, old] of this.pictures) {
      const next = wanted.get(id);
      if (next && old.fileurl === next.fileurl && old.pngurl === next.pngurl && old.imageType === next.imageType &&
        old.dimension.width === next.dimension.width && old.dimension.height === next.dimension.height &&
        this.textures.get(id) !== Texture.EMPTY) continue;
      // Invalidate old jobs before starting replacements with the same ID.
      this.loading.delete(id);
      this.rebaking.delete(id);
      const vector = this.svgBaked.get(id);
      const raster = this.rasterSources.get(id);
      if (vector) release.push(() => this.dropBaked(vector));
      if (raster) release.push(() => releaseBaked(raster));
      this.svgBaked.delete(id);
      this.rasterSources.delete(id);
      this.textures.delete(id);
      this.images.delete(id);
      this.pictures.delete(id);
      this.svgScales.delete(id);
    }
    const inScene: Picture[] = [];
    const rest: Picture[] = [];
    for (const target of targets) {
      if (onlyCurrent) {
        if ((!sceneId || target.sceneId === sceneId) && target.entity.visible && target.entity.picture) inScene.push(target.entity.picture);
        continue;
      }
      const bucket = !sceneId || target.sceneId === sceneId ? inScene : rest;
      bucket.push(...target.pictures);
    }
    this.setSvgBudget(targets);
    const one = async (picture: Picture) => {
      if (!current()) return;
      await this.loadPicture(picture);
      if (!current()) return;
      const texture = this.textures.get(picture.id);
      if (warmTextures && texture) {
        try {
          this.warmTexture(texture);
        } catch (error) {
          warmTextures = false;
          console.warn('[entropy] GPU에 모양을 미리 올리지 못했습니다', error);
        }
      }
      onLoaded?.(!!texture && texture !== Texture.EMPTY);
    };
    try {
      await pool(inScene, LOAD_CONCURRENCY, one);
      await pool(rest, LOAD_CONCURRENCY, one);
    } finally {
      // Acquire replacements before releasing old URLs shared by renamed costumes.
      for (const drop of release) drop();
      const urls = new Set([...this.pictures.values()].map(picture => picture.fileurl));
      for (const url of this.svgTexts.keys()) if (!urls.has(url)) this.svgTexts.delete(url);
      for (const url of this.svgTextLoads.keys()) if (!urls.has(url)) this.svgTextLoads.delete(url);
      for (const url of this.svgPicks.keys()) if (!urls.has(url)) this.svgPicks.delete(url);
    }
  }

  private warmTexture(texture: Texture): void {
    if (!this.ready || texture === Texture.EMPTY) return;
    const source = texture.source;
    const pixels = source.pixelWidth * source.pixelHeight;
    if (this.warmedSources.has(source) || !Number.isFinite(pixels) || pixels <= 0 ||
        this.warmedPixels + pixels > WARMUP_PIXELS) return;
    this.app.renderer.texture.initSource(source);
    this.warmedSources.add(source);
    this.warmedPixels += pixels;
  }

  static costumeCount(targets: Target[]): number {
    return targets.reduce((total, target) => total + target.pictures.length, 0);
  }

  private async pickUrl(picture: Picture): Promise<string> {
    if (picture.imageType !== 'svg' || !picture.fileurl.endsWith('.svg')) {
      return picture.fileurl;
    }
    if (!picture.pngurl) {
      await this.fontsReady();
      return picture.fileurl;
    }
    if (this.options.svg === false) {
      return picture.pngurl;
    }
    await this.fontsReady();
    return (await this.vectorIsBetter(picture)) ? picture.fileurl : picture.pngurl;
  }

  // Prefer the raster when SVG framing differs or embedded images and text would render differently.
  private async vectorIsBetter(picture: Picture): Promise<boolean> {
    const url = picture.fileurl;
    // The same SVG may be saved with different costume dimensions.
    const dimensions = `${picture.dimension.width},${picture.dimension.height}`;
    const known = this.svgPicks.get(url)?.get(dimensions);
    if (known !== undefined) {
      return known;
    }
    let better = false;
    let cacheable = false;
    try {
      const svg = await this.svgText(url);
      // A superseded request may still finish after this URL is reloaded.
      cacheable = this.svgTexts.get(url) === svg;
      // Scan the whole SVG because image and text tags can appear far beyond the header.
      const size = svgSize(svg.slice(0, SVG_PEEK));
      better =
        size !== null &&
        Math.abs(size.width - picture.dimension.width) <= SIZE_SLACK &&
        Math.abs(size.height - picture.dimension.height) <= SIZE_SLACK &&
        size.width <= PAINT_CANVAS.width &&
        size.height <= PAINT_CANVAS.height &&
        !/<image[\s>]/i.test(svg) &&
        !/<text[\s>]/i.test(svg);
    } catch (error) {
      // Keep the raster copy when the SVG cannot be read.
      if (!this.destroyed) console.warn('[entropy] SVG 원본을 읽지 못해 그림 사본을 씁니다', url, error);
    }
    if (!this.destroyed && cacheable) {
      let choices = this.svgPicks.get(url);
      if (!choices) this.svgPicks.set(url, choices = new Map());
      choices.set(dimensions, better);
    }
    return better;
  }

  private async svgText(url: string): Promise<string> {
    const known = this.svgTexts.get(url);
    if (known !== undefined) {
      return known;
    }
    const pending = this.svgTextLoads.get(url);
    if (pending) return pending;
    let job!: Promise<string>;
    job = (async () => {
      const text = await (await fetchAsset(url, this.controller.signal)).text();
      if (!this.destroyed && this.svgTextLoads.get(url) === job) this.svgTexts.set(url, text);
      return text;
    })();
    this.svgTextLoads.set(url, job);
    try { return await job; }
    finally { if (this.svgTextLoads.get(url) === job) this.svgTextLoads.delete(url); }
  }

  // Retry the original URL if loading the resized SVG copy fails.
  private async loadVector(
    picture: Picture,
    url: string,
    resolution: number,
  ): Promise<{ texture: Texture; src: string }> {
    const sized = await this.vectorSource(url, picture, resolution);
    const data = vectorTextureData(picture.dimension.width, picture.dimension.height, resolution);
    if (sized !== url) {
      try {
        return { texture: await this.loadTexture(sized, data), src: sized };
      } catch (error) {
        if (this.destroyed) throw error;
        console.warn('[entropy] 크기를 맞춘 SVG 를 불러오지 못해 원본을 씁니다', url, error);
      }
    }
    return { texture: await this.loadTexture(url, data), src: url };
  }

  private async loadTexture(src: string, data: Record<string, unknown>): Promise<Texture> {
    if (this.destroyed) throw new Error('Renderer disposed');
    const url = new URL(src, document.baseURI).href;
    holdBaked(url);
    try {
      // A new runner must wait until an older runner finishes unloading the same URL.
      await unloading.get(url);
      if (this.destroyed) throw new Error('Renderer disposed');
      // Resized SVG data URLs can be very large. Tell Pixi their format so its
      // other asset parsers do not repeatedly scan the entire encoded image.
      const texture = await Assets.load({ src: url, data, ...(url.startsWith('data:image/svg+xml') ? { parser: 'loadSVG' } : {}) }) as Texture;
      if (this.destroyed) throw new Error('Renderer disposed');
      return texture;
    } catch (error) {
      releaseBaked(url);
      throw error;
    }
  }

  private async vectorSource(
    url: string,
    picture: Picture,
    resolution: number,
  ): Promise<string> {
    try {
      const sized = sizedVector(
        await this.svgText(url),
        picture.dimension.width * resolution,
        picture.dimension.height * resolution,
      );
      return sized || url;
    } catch (error) {
      console.warn('[entropy] SVG 크기를 맞추지 못해 원본을 씁니다', url, error);
      return url;
    }
  }

  // Wait for fonts before rasterizing SVG text; raster images and sounds do not need them.
  private fontsReady(): Promise<void> {
    if (!this.fontsWait) {
      const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
      this.fontsWait = fonts ? fonts.ready.then(() => undefined).catch(() => undefined) : Promise.resolve();
    }
    return this.fontsWait;
  }

  async loadPicture(picture: Picture): Promise<void> {
    if (this.destroyed) return;
    if (this.textures.has(picture.id)) {
      return;
    }
    const inFlight = this.loading.get(picture.id);
    if (inFlight) {
      await inFlight;
      return;
    }
    this.pictures.set(picture.id, picture);
    const current = () => !this.destroyed && this.loading.get(picture.id) === job;
    const job: Promise<void> = Promise.resolve().then(async () => {
      try {
        const url = await this.pickUrl(picture);
        if (!current()) return;
        const resolution = this.svgResolution(picture);
        const vector = isVectorUrl(url);
        // Mipmaps keep raster costumes smooth when drawn much smaller than their source.
        const loaded = vector
          ? await this.loadVector(picture, url, resolution)
          : { texture: await this.loadTexture(url, { autoGenerateMipmaps: true }), src: url };
        const texture = loaded.texture;
        if (!current()) { releaseBaked(loaded.src); return; }
        if (vector) {
          this.keepBaked(picture.id, { url, src: loaded.src, resolution });
        } else this.rasterSources.set(picture.id, loaded.src);
        this.textures.set(picture.id, texture);
        const resource = texture.source?.resource as CanvasImageSource | undefined;
        if (resource) {
          this.images.set(picture.id, resource);
        }
      } catch (error) {
        if (!current()) return;
        console.warn('[entropy] 모양을 불러오지 못했습니다', picture.name, picture.fileurl, error);
        this.textures.set(picture.id, Texture.EMPTY);
      } finally {
        if (this.loading.get(picture.id) === job) this.loading.delete(picture.id);
      }
    });
    this.loading.set(picture.id, job);
    await job;
  }

  maskFor(pictureId: string, width: number, height: number): AlphaMask | null {
    const source = this.images.get(pictureId);
    return source ? buildMask(source, width, height) : null;
  }

  flush(): void {
    if (!this.ready) {
      return;
    }
    if (this.solidClear && (this.app.renderer.background.alpha !== 1
      || this.app.renderer.background.color.toNumber() !== this.solidClear.color)) this.redraw = true;
    if (this.videoSprite) { this.videoSprite.texture.source.update(); this.redraw = true; }
    for (const view of this.views.values()) {
      const entity = view.entity;
      if (entity.dirty) {
        const layer = this.sceneLayers.get(entity.target.sceneId);
        // Keep hidden views dirty until they become visible: syncing them queues
        // Pixi work that cannot affect the current framebuffer. Text hit tests
        // still see dirty and refresh their local geometry on demand.
        if (layer?.visible === false || (!entity.visible && !view.root.visible)) continue;
        // Filter uniforms can change without a Pixi geometry/transform queue.
        this.redraw = true;
        // Keep an object's last good frame if drawing it fails, and let the rest of the work continue.
        try {
          this.sync(entity, view);
        } catch (error) {
          this.reportSyncFailure(entity, error);
        }
        entity.dirty = false;
      }
    }
    if (this.penDirty.size) {
      this.redraw = true;
      for (const entity of this.penDirty) {
        this.redrawPen(entity);
      }
      this.penDirty.clear();
    }
    if (this.svgScaleGrew) {
      this.svgScaleGrew = false;
      this.fitSvgBudget();
      void this.rebakeVectors();
    }
    this.overlay?.flush();
    this.drawInspection();
    if (this.redraw || this.groupChanged(this.app.stage.renderGroup)) this.draw();
    for (const baked of this.retiredBakes.splice(0)) this.dropBaked(baked);
  }

  // Pixi queues changes made by entities, overlays, textures and nested cached
  // pen groups. Read those queues after syncing; do not replace them with an
  // entity-only dirty flag or a frame-rate limit.
  private groupChanged(group: RenderGroup | null): boolean {
    if (!group) return true;
    // Render callbacks can animate without touching VM entities. This private
    // Pixi list is checked conservatively: an unknown layout keeps rendering.
    const callbacks = (group as unknown as { _onRenderContainers?: unknown[] })._onRenderContainers;
    if (!callbacks || callbacks.length > 0) return true;
    const root = group.root, previous = this.drawnRoots.get(root);
    if (!previous ||
      previous.transform !== root._didContainerChangeTick || previous.view !== root._didViewChangeTick ||
      group.structureDidChange || group.childrenRenderablesToUpdate.index > 0 ||
      (group.isCachedAsTexture && group.textureNeedsUpdate)) return true;
    for (const depth in group.childrenToUpdate) if (group.childrenToUpdate[depth]!.index > 0) return true;
    for (const child of group.renderGroupChildren) if (this.groupChanged(child)) return true;
    return false;
  }

  private noteDrawn(group: RenderGroup | null): void {
    if (!group) return;
    const root = group.root;
    const previous = this.drawnRoots.get(root);
    if (previous) {
      previous.transform = root._didContainerChangeTick; previous.view = root._didViewChangeTick;
    } else this.drawnRoots.set(root, { transform: root._didContainerChangeTick, view: root._didViewChangeTick });
    for (const child of group.renderGroupChildren) this.noteDrawn(child);
  }

  private draw(): void {
    // A failed submission must remain pending even if Pixi consumed its queues.
    this.redraw = true;
    if (this.ready) this.updateSolidClear();
    if (this.seenUnloads !== bakeUnloads) {
      this.seenUnloads = bakeUnloads;
      this.rebuildBatches(this.app.stage);
    }
    this.app.renderer.render(this.app.stage);
    this.renderCount++;
    this.noteDrawn(this.app.stage.renderGroup);
    this.redraw = false;
  }

  // Pixi keeps binding every texture a batch was built with, even after its sprites moved to
  // another one, so batches are rebuilt once a texture was unloaded.
  private rebuildBatches(node: Container): void {
    if (node.renderGroup) node.renderGroup.structureDidChange = true;
    for (const child of node.children) this.rebuildBatches(child);
  }

  private restoreSolidClear(): void {
    const old = this.solidClear;
    if (!old) return;
    old.sprite.renderable = true;
    const alpha = this.app.renderer.background.alpha;
    if (this.app.renderer.background.color.toNumber() !== old.color) {
      old.previous = this.app.renderer.background.color.toNumber();
    }
    this.app.renderer.background.color = old.previous;
    this.app.renderer.background.alpha = alpha;
    this.solidClear = null;
  }

  // A full-stage, opaque, single-colour bottom sprite is equivalent to the
  // WebGL clear colour. All other cases retain the ordinary Sprite path.
  private updateSolidClear(): void {
    const renderer = this.app.renderer;
    const old = this.solidClear;
    if (old && renderer.background.color.toNumber() !== old.color) {
      // A host may change the canvas background while this optimization is active.
      old.previous = renderer.background.color.toNumber();
      const alpha = renderer.background.alpha;
      renderer.background.color = old.color;
      renderer.background.alpha = alpha;
    }
    let candidate: { sprite: Sprite; color: number } | null = null;
    const clean = (container: Container) => container.visible && container.renderable && container.alpha === 1
      && !container.mask && !container.filters?.length && container.rotation === 0
      && container.skew.x === 0 && container.skew.y === 0
      && !container.cullable && !container.sortableChildren
      && (container.blendMode === 'normal' || container.blendMode === 'inherit')
      && !container.renderGroup?.isCachedAsTexture;
    if ('gl' in renderer && renderer.background?.alpha === 1 && !this.videoSprite
      && this.app.stage.children[0] === this.world && clean(this.app.stage) && clean(this.world)
      && renderer.screen.width === stage.worldWidth && renderer.screen.height === stage.worldHeight
      && this.app.stage.position.x === 0 && this.app.stage.position.y === 0
      && this.app.stage.scale.x === 1 && this.app.stage.scale.y === 1
      && this.app.stage.pivot.x === 0 && this.app.stage.pivot.y === 0
      && this.world.position.x === stage.worldWidth / 2 && this.world.position.y === stage.worldHeight / 2
      && this.world.scale.x === stage.scale && this.world.scale.y === stage.scale
      && this.world.pivot.x === 0 && this.world.pivot.y === 0) {
      const layers = this.world.children.filter(child => child.visible);
      const layer = layers.length === 1 ? layers[0] as Container : null;
      const root = layer?.children[0] as OwnedContainer | undefined;
      const entity = root?.__entity;
      const view = entity && this.views.get(entity);
      const sprite = view?.sprite;
      if (layer && clean(layer) && layer.position.x === 0 && layer.position.y === 0
        && layer.scale.x === 1 && layer.scale.y === 1 && layer.pivot.x === 0 && layer.pivot.y === 0
        && root && clean(root) && sprite && root.children.length === 1 && root.children[0] === sprite
        && entity?.visible && entity.picture?.imageType === 'png'
        && entity.x === 0 && entity.y === 0 && entity.rotation === 0
        && entity.scaleX === 1 && entity.scaleY === 1
        && entity.width === stage.width && entity.height === stage.height
        && entity.regX === stage.halfWidth && entity.regY === stage.halfHeight
        && root.position.x === 0 && root.position.y === 0 && root.scale.x === 1 && root.scale.y === 1
        && root.pivot.x === stage.halfWidth && root.pivot.y === stage.halfHeight
        && sprite.visible && (sprite.renderable || old?.sprite === sprite)
        && !sprite.cullable
        && sprite.alpha === 1 && sprite.tint === 0xffffff && (sprite.blendMode === 'normal' || sprite.blendMode === 'inherit')
        && !sprite.mask && !sprite.filters?.length && sprite.rotation === 0
        && sprite.skew.x === 0 && sprite.skew.y === 0 && sprite.pivot.x === 0 && sprite.pivot.y === 0
        && sprite.position.x === 0 && sprite.position.y === 0 && sprite.scale.x > 0 && sprite.scale.y > 0
        && sprite.anchor.x === 0 && sprite.anchor.y === 0
        && sprite.width === stage.width && sprite.height === stage.height) {
        const texture = sprite.texture;
        const source = texture.source;
        const image = source.resource;
        if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap && !texture.dynamic
          && !texture.trim && texture.rotate === 0
          && texture.orig.width === image.width && texture.orig.height === image.height
          && texture.frame.x === 0 && texture.frame.y === 0
          && texture.frame.width === image.width && texture.frame.height === image.height) {
          const color = this.solidImageColor(image);
          if (color !== null) candidate = { sprite, color };
        }
      }
    }
    if (old?.sprite === candidate?.sprite && old?.color === candidate?.color) return;
    this.restoreSolidClear();
    if (candidate) {
      const previous = renderer.background.color.toNumber();
      candidate.sprite.renderable = false;
      renderer.background.color = candidate.color;
      this.solidClear = { ...candidate, previous };
    }
  }

  private solidImageColor(image: ImageBitmap): number | null {
    const cached = this.solidSources.get(image);
    if (cached !== undefined) return cached;
    let color: number | null = null;
    try {
      const { width, height } = image;
      // Avoid allocating a large readback for unusual backgrounds.
      if (width > 0 && height > 0 && width * height <= 2_000_000) {
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (context) {
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, width, height).data;
          if (pixels[3] === 255) {
            const r = pixels[0]!, g = pixels[1]!, b = pixels[2]!;
            let solid = true;
            for (let i = 4; i < pixels.length; i += 4) {
              if (pixels[i] !== r || pixels[i + 1] !== g || pixels[i + 2] !== b || pixels[i + 3] !== 255) { solid = false; break; }
            }
            if (solid) color = (r << 16) | (g << 8) | b;
          }
        }
      }
    } catch { /* Tainted, unavailable, or failed allocations keep the sprite. */ }
    this.solidSources.set(image, color);
    return color;
  }

  // Report drawing failures once per object to avoid flooding the console.
  private reportSyncFailure(entity: Entity, error: unknown): void {
    if (this.syncFailed.has(entity)) {
      return;
    }
    this.syncFailed.add(entity);
    console.warn(`[entropy] '${entity.target.name}' 을(를) 그리지 못했습니다`, error);
  }

  private sync(entity: Entity, view: EntityView): void {
    const root = view.root;
    root.visible = entity.visible;
    root.position.set(entity.x, -entity.y);
    root.rotation = (entity.rotation * Math.PI) / 180;
    root.scale.set(entity.scaleX, entity.scaleY);
    root.alpha = entity.effect.alpha;

    if (view.sprite) {
      const picture = entity.picture;
      if (this.options.lazyAssets && (!entity.visible || !this.sceneLayers.get(entity.target.sceneId)?.visible)) return;
      if (picture) {
        const texture = this.textures.get(picture.id);
        view.sprite.visible = !!texture;
        if (texture) {
          if (view.pictureId !== picture.id) {
            view.sprite.texture = texture;
            view.pictureId = picture.id;
          }
        } else {
          void this.loadPicture(picture).then(() => {
            entity.dirty = true;
          });
        }
      }
      this.noteSvgScale(entity);
      view.sprite.width = entity.width;
      view.sprite.height = entity.height;
      root.pivot.set(entity.regX, entity.regY);
      this.applyEffects(entity, view);
    } else {
      this.syncTextBox(entity, view);
    }
  }

  private applyEffects(entity: Entity, view: EntityView): void {
    const { brightness, hsv, hue } = entity.effect;
    if (this.canvasEffects) {
      this.canvasEffects.apply(view.sprite!, effectMatrices(brightness, hsv, hue));
      return;
    }
    const old = view.effectValues;
    // Position and costume changes also sync the entity. Retain the existing
    // Pixi filters when their inputs have not changed.
    if (old && Object.is(old[0], brightness) && Object.is(old[1], hsv) && Object.is(old[2], hue)) return;
    const matrices = effectMatrices(brightness, hsv, hue);
    const filters = view.effectFilters;
    while (filters.length > matrices.length) filters.pop()!.destroy();
    while (filters.length < matrices.length) {
      filters.push(new ColorMatrixFilter({ resolution: 'inherit', antialias: 'inherit' }));
    }
    for (let i = 0; i < matrices.length; i++) filters[i]!.matrix = matrices[i] as never;
    view.filter = filters[0] ?? null;
    view.root.filters = filters.length ? [...filters] : [];
    view.effectValues = [brightness, hsv, hue];
  }

  // Update entity text bounds because collision and speech-bubble placement read them immediately.
  private syncTextBox(entity: Entity, view: EntityView): void {
    const text = view.text!;
    const background = view.background!;
    const decoration = view.decoration!;
    const ink = usableColor(entity.colour);
    view.colour = ink ?? view.colour ?? BLACK;
    const style = this.textStyle(entity, view.colour, view);
    // Movement and rotation mark the entity dirty too, but do not change any
    // local text geometry. Avoid clearing Pixi Graphics for those updates.
    // The style identity also changes when fonts finish loading.
    const layout = [style, entity.text, entity.width, entity.height, entity.lineBreak,
      entity.underLine, entity.strike, entity.bgColor, !!ink, entity.scaleX, entity.scaleY,
      this.displayScale(), this.options.boost];
    const previous = view.textLayout;
    if (previous && layout.every((value, index) => Object.is(value, previous[index]))) {
      view.textVersion = entity.version;
      return;
    }
    if (text.style !== style) text.style = style;
    const align = style.align;
    let content = entity.text;
    if (this.options.boost !== false && entity.lineBreak && entity.height >= 0 && style.lineHeight > 0) {
      // Entry's WebGL path draws only whole lines that fit in the saved height.
      const lines = CanvasTextMetrics.measureText(content, style).lines;
      const visible = Math.floor(entity.height / style.lineHeight);
      if (visible < lines.length) content = lines.slice(0, visible).join('\n');
    }
    if (text.text !== content) text.text = content;
    const resolution = this.textResolution(entity, text);
    if (text.resolution !== resolution) {
      text.resolution = resolution;
    }

    const anchorX = align === 'left' ? 0 : align === 'right' ? 1 : 0.5;
    const baseline = this.textBaseline(style);
    text.anchor.set(anchorX, 0);
    text.position.set(
      entity.lineBreak ? (anchorX - 0.5) * entity.width : 0,
      this.firstLineMiddle(entity, view, style, baseline.canvasLineHeight) + baseline.shift,
    );

    background.clear();
    const bg = entity.bgColor?.startsWith('#') ? usableColor(entity.bgColor) : null;
    if (bg && bg.alpha >= 0.001) {
      const offset = entity.lineBreak
        ? 0
        : align === 'left'
          ? entity.width / 2
          : align === 'right'
            ? -entity.width / 2
            : 0;
      background
        .rect(offset - entity.width / 2, -entity.height / 2, entity.width, entity.height)
        .fill({ color: bg.color, alpha: bg.alpha });
    }

    decoration.clear();
    // Entry's Canvas/EaselJS text renderer ignores underline and strike.
    if (this.options.boost !== false && content && (entity.underLine || entity.strike) && ink && ink.alpha >= 0.001) {
      const metrics = CanvasTextMetrics.measureText(content, style);
      const left = text.x - metrics.maxLineWidth * anchorX;
      const firstMiddle = this.firstLineMiddle(entity, view, style, baseline.canvasLineHeight);
      for (let i = 0; i < metrics.lines.length; i++) {
        const width = metrics.lineWidths[i] ?? 0;
        const x = left + (metrics.maxLineWidth - width) * anchorX;
        const y = firstMiddle + i * style.lineHeight;
        if (entity.strike) decoration.rect(x, y, width, 1).fill({ color: ink.color, alpha: ink.alpha });
        if (entity.underLine) decoration.rect(x, y + style.lineHeight * 0.4, width, 1).fill({ color: ink.color, alpha: ink.alpha });
      }
    }
    view.textVersion = entity.version;
    view.textLayout = layout;
  }

  private firstLineMiddle(entity: Entity, view: EntityView, style: TextStyle, canvasLineHeight: number): number {
    if (this.options.boost === false) {
      if (!entity.lineBreak) {
        view.canvasTextY = 0;
        return 0;
      }
      const desired = canvasLineHeight / 2 - entity.height / 2 + 5;
      const previous = view.canvasTextY ?? 0;
      if (Math.abs(desired - previous) <= TEXT_BOX_REPOSITION_THRESHOLD) return previous;
      view.canvasTextY = desired + (TEXT_BOX_PADDED_FONTS.has(entity.fontFamily) ? 10 : 0);
      return view.canvasTextY;
    }
    if (entity.lineBreak) return -entity.height / 2 + TEXT_BOX_TOP_OFFSET + style.lineHeight / 2;
    const lines = CanvasTextMetrics.measureText(entity.text, style).lines.length;
    return -(lines - 1) * style.lineHeight / 2;
  }

  // Position Pixi's alphabetic baseline where Entry draws the middle baseline.
  private textBaseline(style: TextStyle): { shift: number; canvasLineHeight: number } {
    const font = fontStringFromTextStyle(style);
    const key = `${font}\n${style.lineHeight}`;
    const cached = this.textBaselines.get(key);
    if (cached) return cached;
    const props = CanvasTextMetrics.measureFont(font);
    const context = this.measureContext();
    let middleToAlphabetic = style.fontSize / 4;
    let canvasLineHeight = style.fontSize * 1.2;
    if (context) {
      context.font = font;
      context.textBaseline = 'middle';
      const metrics = context.measureText('M');
      context.textBaseline = 'alphabetic';
      if (Number.isFinite(metrics.alphabeticBaseline)) middleToAlphabetic = -metrics.alphabeticBaseline;
      canvasLineHeight = metrics.width * 1.2;
    }
    const fromTop = props.ascent + Math.max(0, (style.lineHeight - props.fontSize) / 2);
    const baseline = { shift: middleToAlphabetic - fromTop, canvasLineHeight };
    this.textBaselines.set(key, baseline);
    if (this.textBaselines.size > TEXT_STYLE_LIMIT) this.textBaselines.delete(this.textBaselines.keys().next().value!);
    return baseline;
  }

  textHitAt(entity: Entity, x: number, y: number): boolean | null {
    const view = this.views.get(entity);
    if (!view?.text) return null;
    try {
      if (entity.dirty) this.syncTextBox(entity, view);
      const point = this.textHitPoint;
      point.x = x;
      point.y = y;
      if (view.background?.containsPoint(point) || view.decoration?.containsPoint(point)) return true;
      const text = view.text;
      if (!text.text || (view.colour?.alpha ?? 0) < 0.001) return false;
      const bounds = text.bounds;
      const px = Math.floor(x - text.x - bounds.minX);
      const py = Math.floor(y - text.y - bounds.minY);
      const width = Math.ceil(bounds.maxX - bounds.minX);
      const height = Math.ceil(bounds.maxY - bounds.minY);
      if (px < 0 || py < 0 || px >= width || py >= height) return false;
      if (!Number.isFinite(width * height) || width > TEXT_HIT_MAX_SIDE || height > TEXT_HIT_MAX_SIDE ||
          width * height > TEXT_HIT_MASK_LIMIT) return null;
      const mask = this.textHitMask(text, width, height);
      return px < mask.width && py < mask.height && mask.alpha[py * mask.width + px]! > 1;
    } catch (error) {
      this.reportSyncFailure(entity, error);
      return null;
    }
  }

  // Share the 1× hit mask between clones with the same text and style.
  private textHitMask(text: Text, width: number, height: number): TextHitMask {
    const key = `${text.style.styleKey}\n${text.text}`;
    const cached = this.textHitMasks.get(key);
    if (cached) {
      this.textHitMasks.delete(key);
      this.textHitMasks.set(key, cached);
      return cached;
    }
    const { canvasAndContext } = CanvasTextGenerator.getCanvasAndContext({ text: text.text, style: text.style });
    let alpha: Uint8Array;
    try {
      const pixels = canvasAndContext.context.getImageData(0, 0, width, height).data;
      alpha = new Uint8Array(width * height);
      for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3]!;
    } finally {
      CanvasTextGenerator.returnCanvasAndContext(canvasAndContext);
    }
    while (this.textHitBytes + alpha.length > TEXT_HIT_CACHE_LIMIT || this.textHitMasks.size >= TEXT_STYLE_LIMIT) {
      const oldest = this.textHitMasks.entries().next().value!;
      this.textHitMasks.delete(oldest[0]);
      this.textHitBytes -= oldest[1].alpha.length;
    }
    const mask = { width, height, alpha };
    this.textHitMasks.set(key, mask);
    this.textHitBytes += alpha.length;
    return mask;
  }

  private clearTextHitMasks(): void {
    this.textHitMasks.clear();
    this.textHitBytes = 0;
  }

  // Pixi shares text textures when the content, style, and resolution match.
  private textStyle(entity: Entity, fill: Ink, view?: EntityView): TextStyle {
    const { fontFamily, fontSize, fontBold, fontItalic, textAlign, lineBreak, width } = entity;
    const align = textAlign === 1 ? 'left' : textAlign === 2 ? 'right' : 'center';
    const wrapWidth = lineBreak ? width : 0;
    const old = view?.textStyleInputs;
    if (old && old[0] === fontFamily && Object.is(old[1], fontSize) && old[2] === fontBold &&
        old[3] === fontItalic && Object.is(old[4], textAlign) && old[5] === lineBreak &&
        Object.is(old[6], wrapWidth) && Object.is(old[7], fill.color) && Object.is(old[8], fill.alpha) &&
        this.textStyles.get(old[9]) === old[10]) return old[10];
    const key = JSON.stringify([fontFamily, fontSize, fontBold, fontItalic, align, lineBreak, wrapWidth, fill.color, fill.alpha]);
    let style = this.textStyles.get(key);
    if (!style) {
      style = new TextStyle({
        fontFamily, fontSize, fill: { ...fill }, align, lineHeight: fontSize + 2,
        fontWeight: fontBold ? 'bold' : 'normal',
        fontStyle: fontItalic ? 'italic' : 'normal',
        wordWrap: lineBreak, wordWrapWidth: wrapWidth, breakWords: lineBreak,
      });
      this.textStyles.set(key, style);
      if (this.textStyles.size > TEXT_STYLE_LIMIT) {
        this.textStyles.delete(this.textStyles.keys().next().value!);
      }
    }
    if (view) view.textStyleInputs = [fontFamily, fontSize, fontBold, fontItalic, textAlign, lineBreak,
      wrapWidth, fill.color, fill.alpha, key, style];
    return style;
  }

  // Include object scale and use half steps so text stays sharp without rebaking every frame.
  private textResolution(entity: Entity, drawn?: Text): number {
    const scale = Math.max(Math.abs(entity.scaleX), Math.abs(entity.scaleY));
    const longest = Math.max(drawn?.width ?? entity.width, drawn?.height ?? entity.height);
    return textSharpness(this.displayScale(), scale, longest);
  }

  private styleFor(entity: Entity, style: TextStyle): TextStyle {
    style.fontFamily = entity.fontFamily;
    style.fontSize = entity.fontSize;
    // Validate colors even during measurement because PIXI still parses the style.
    style.fill = usableColor(entity.colour)?.color ?? 0x000000;
    style.fontWeight = entity.fontBold ? 'bold' : 'normal';
    style.fontStyle = entity.fontItalic ? 'italic' : 'normal';
    style.align = entity.textAlign === 1 ? 'left' : entity.textAlign === 2 ? 'right' : 'center';
    style.lineHeight = entity.fontSize + 2;
    if (entity.lineBreak) {
      style.wordWrap = true;
      style.wordWrapWidth = entity.width;
      style.breakWords = true;
    } else {
      style.wordWrap = false;
    }
    return style;
  }

  // Measure text immediately so a following size block sees the change in the same frame.
  measureTextBox(entity: Entity, withHeight = true): { width: number; height: number } | null {
    if (entity.type !== 'textBox') {
      return null;
    }
    // Entry's canvas path needs only the whole-string width for text updates.
    // Prepare Pixi's font metrics first: this preserves font loading and text
    // layout timing even when the more expensive line measurement is skipped.
    if (!withHeight && this.options.boost === false && !entity.lineBreak) {
      const style = this.styleFor(entity, this.measureStyle);
      const font = CanvasTextMetrics.measureFont(fontStringFromTextStyle(style));
      if (font.fontSize === 0) {
        font.fontSize = style.fontSize;
        font.ascent = style.fontSize;
        font.descent = 0;
      }
      const width = this.measureWhole(entity);
      if (width !== null) return { width, height: entity.height };
    }
    const metrics = CanvasTextMetrics.measureText(
      entity.text,
      this.styleFor(entity, this.measureStyle),
    );
    // Canvas Entry measures all text together; boost measures the longest individual line.
    const whole =
      this.options.boost === false && !entity.lineBreak ? this.measureWhole(entity) : null;
    return { width: whole ?? metrics.width, height: metrics.height };
  }

  private measureContext(): CanvasRenderingContext2D | null {
    if (this.measureCanvas === undefined) this.measureCanvas = document.createElement('canvas').getContext('2d');
    return this.measureCanvas;
  }

  // Fall back to PIXI measurement when no canvas context is available.
  private measureWhole(entity: Entity): number | null {
    const context = this.measureContext();
    if (!context) {
      return null;
    }
    context.font = [
      entity.fontBold && 'bold',
      entity.fontItalic && 'italic',
      `${entity.fontSize}px`,
      entity.fontFamily,
    ]
      .filter(Boolean)
      .join(' ');
    return context.measureText(entity.text).width;
  }

  // Clear PIXI's cached font metrics and remeasure after web fonts finish loading.
  async waitForFonts(): Promise<void> {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (!fonts) {
      return;
    }
    try {
      await fonts.ready;
    } catch {
      return;
    }
    if (this.destroyed) return;
    CanvasTextMetrics.clearMetrics();
    this.textBaselines.clear();
    this.clearTextHitMasks();
    // Fresh styles invalidate textures drawn with fallback fonts.
    this.textStyles.clear();
    for (const [entity, view] of this.views) {
      if (entity.type === 'textBox' && view.text) {
        // Refresh only width because loading the font does not change the saved height.
        entity.measure(false);
        entity.dirty = true;
      }
    }
    this.flush();
  }

  private penLayer(view: EntityView, which: 'brush' | 'paint'): PenView | null {
    const existing = view[which];
    if (existing) {
      return existing;
    }
    const layer = this.layerOf(view.entity);
    if (!layer) {
      return null;
    }
    const root = new Container();
    const index = this.indexUnder(view.entity);
    layer.addChildAt(root, index < 0 ? layer.children.length : index);
    const pen: PenView = { root, groups: [] };
    view[which] = pen;
    return pen;
  }

  private penGroup(pen: PenView, index: number): PenGroup {
    const existing = pen.groups[index];
    if (existing) {
      return existing;
    }
    const graphics = new Graphics();
    const node = new Container();
    node.addChild(graphics);
    pen.root.addChild(node);
    const group: PenGroup = { node, graphics, segments: null, drawn: '' };
    pen.groups[index] = group;
    return group;
  }

  private clearGroup(group: PenGroup): void {
    group.graphics.clear();
    group.segments?.hide();
    group.drawn = '';
    if (group.node.isCachedAsTexture) {
      group.node.cacheAsTexture(false);
    }
    group.node.alpha = 1;
  }

  // Redraw pen layers once per frame to avoid quadratic work while adding points.
  penChanged(entity: Entity): void {
    this.penDirty.add(entity);
  }

  private redrawPen(entity: Entity): void {
    const view = this.views.get(entity);
    if (!view) {
      return;
    }
    // Keep pen creation order because the later layer must sit in front.
    for (const which of penOrderOf(entity)) {
      const state = entity[which];
      if (!state) {
        continue;
      }
      const pen = this.penLayer(view, which);
      if (!pen) {
        continue;
      }
      const pieces =
        state.path.length >= 4 && (which === 'brush' || state.fill)
          ? [
              ...state.strokes,
              {
                color: state.color,
                thickness: strokeWidth(state),
                opacity: state.opacity,
                points: state.path,
                fill: which === 'paint',
              },
            ]
          : state.strokes;

      // Composite translucent groups separately; opaque groups can share a node without changing blending.
      let count = 0;
      let runFrom = -1;
      const closeRun = (to: number): void => {
        if (runFrom >= 0) {
          this.drawPenRun(this.penGroup(pen, count), pieces, runFrom, to);
          count += 1;
          runFrom = -1;
        }
      };
      for (let i = 0; i < pieces.length; ) {
        const style = pieces[i]!;
        let end = i;
        while (end < pieces.length && sameStyle(style, pieces[end]!)) {
          end += 1;
        }
        const from = i;
        i = end;
        // A single-point stroke draws nothing.
        let drawable = 0;
        let straight = 0;
        for (let at = from; at < end; at += 1) {
          if (pieces[at]!.points.length >= 4) {
            drawable += 1;
            if (isSegment(pieces[at]!)) {
              straight += 1;
            }
          }
        }
        if (drawable === 0) {
          continue;
        }
        // Give plain lines and translucent groups their own nodes; batch the remaining opaque paths.
        const alone = style.opacity !== 0 ||
          (!style.fill && straight === drawable && straight >= SEGMENT_FLOOR);
        if (alone) {
          closeRun(from);
          this.drawPenGroup(this.penGroup(pen, count), style, pieces, from, end, drawable);
          count += 1;
        } else if (runFrom < 0) {
          runFrom = from;
        }
      }
      closeRun(pieces.length);
      // Empty unused groups for reuse so clear-and-redraw works do not rebuild GPU buffers every frame.
      for (let at = count; at < pen.groups.length; at += 1) {
        this.clearGroup(pen.groups[at]!);
      }
    }
  }

  // Batch opaque groups in draw order because no alpha blending separates them.
  private drawPenRun(group: PenGroup, pieces: Stroke[], from: number, to: number): void {
    const drawn = `run/${from}/${to}/${pieces[to - 1]!.points.length}/${pieces[from]!.color}`;
    if (group.drawn === drawn) {
      return;
    }
    group.drawn = drawn;
    group.segments?.hide();
    const graphics = group.graphics;
    graphics.clear();
    const boost = this.options.boost !== false;
    for (let at = from; at < to; ) {
      const style = pieces[at]!;
      let end = at;
      while (end < to && sameStyle(style, pieces[end]!)) {
        end += 1;
      }
      this.tracePenGroup(graphics, style, pieces, at, end, boost);
      at = end;
    }
    this.finishPenGroup(group, 1);
  }

  private tracePenGroup(
    graphics: Graphics,
    style: Stroke,
    pieces: Stroke[],
    from: number,
    to: number,
    boost: boolean,
  ): void {
    const trace = (points: number[]): void => {
      graphics.moveTo(points[0]!, points[1]!);
      for (let at = 2; at < points.length; at += 2) {
        graphics.lineTo(points[at]!, points[at + 1]!);
      }
    };
    const traceFlipped = (points: number[]): void => {
      graphics.moveTo(points[0]!, -points[1]!);
      for (let at = 2; at < points.length; at += 2) {
        graphics.lineTo(points[at]!, -points[at + 1]!);
      }
    };
    let drew = false;
    for (let at = from; at < to; at += 1) {
      const piece = pieces[at]!;
      if (piece.points.length < 4) {
        continue;
      }
      drew = true;
      if (!style.fill) {
        traceFlipped(piece.points);
        continue;
      }
      const known = this.fillCache.get(piece);
      let parts: number[][] | null;
      if (known && known.boost === boost) {
        parts = known.parts;
      } else {
        const points = piece.points.map((value, at2) => (at2 % 2 === 1 ? -value : value));
        parts = fillParts(points, boost);
        this.fillCache.set(piece, { boost, parts });
      }
      if (parts) {
        for (const part of parts) trace(part);
      } else {
        traceFlipped(piece.points);
      }
    }
    if (!drew) {
      return;
    }
    const ink = usableColor(style.color) ?? { color: 0x000000, alpha: 1 };
    if (style.fill) {
      graphics.fill({ color: ink.color, alpha: ink.alpha });
    } else {
      graphics.stroke({
        width: style.thickness,
        color: ink.color,
        alpha: ink.alpha,
        cap: 'butt',
        join: 'miter',
      });
    }
  }

  private drawPenGroup(
    group: PenGroup,
    style: Stroke,
    pieces: Stroke[],
    from: number,
    to: number,
    drawable: number,
  ): void {
    const alpha = 1 - style.opacity / 100;
    // Keep unchanged cached groups to avoid allocating fresh textures.
    const drawn = `${style.color}/${style.thickness}/${style.opacity}/${style.fill}/${
      to - from
    }/${pieces[to - 1]!.points.length}`;
    if (group.drawn === drawn) {
      return;
    }
    group.drawn = drawn;

    // Use rectangles only for plain segments; joined corners and fills still need paths.
    let straight = 0;
    if (!style.fill) {
      for (let at = from; at < to; at += 1) {
        if (isSegment(pieces[at]!)) {
          straight += 1;
        }
      }
    }
    const ink = usableColor(style.color) ?? { color: 0x000000, alpha: 1 };
    // CanvasRenderer has no Mesh pipe; keep its strokes on the Graphics path.
    const batched = !this.canvasEffects && straight === drawable && straight >= SEGMENT_FLOOR;
    if (batched) {
      if (!group.segments) {
        group.segments = new SegmentBatch(group.node);
      }
      group.segments.set(pieces, from, to, style.thickness, ink.color, ink.alpha);
    } else {
      group.segments?.hide();
    }

    const graphics = group.graphics;
    graphics.clear();
    if (batched) {
      this.finishPenGroup(group, alpha);
      return;
    }
    this.tracePenGroup(graphics, style, pieces, from, to, this.options.boost !== false);
    this.finishPenGroup(group, alpha);
  }

  // Cache each translucent group as one shape so overlaps do not darken; recache growing bounds.
  private finishPenGroup(group: PenGroup, alpha: number): void {
    group.node.alpha = alpha;
    if (group.node.isCachedAsTexture) {
      group.node.cacheAsTexture(false);
    }
    if (alpha < 1) {
      group.node.cacheAsTexture(true);
    }
  }

  stamp(entity: Entity): void {
    const view = this.views.get(entity);
    const layer = this.layerOf(entity);
    const mark = entity.stamps[entity.stamps.length - 1];
    if (!view || !layer || !mark || !mark.picture) {
      return;
    }
    const texture = this.textures.get(mark.picture.id);
    if (!texture) {
      return;
    }
    const sprite = new Sprite(texture) as StampSprite;
    // Retain stamp textures even after a costume is rasterized again at a larger scale.
    const baked = this.svgBaked.get(mark.picture.id);
    if (baked) {
      holdBaked(baked.src);
      sprite.__baked = baked.src;
    }
    // Combine texture scale with entity scale so vector stamps keep their displayed size.
    const perPixelX = mark.picture.dimension.width / (texture.width || 1);
    const perPixelY = mark.picture.dimension.height / (texture.height || 1);
    sprite.scale.set(perPixelX * mark.scaleX, perPixelY * mark.scaleY);
    // Sprite pivots use texture pixels rather than costume units.
    sprite.pivot.set(mark.regX / (perPixelX || 1), mark.regY / (perPixelY || 1));
    sprite.position.set(mark.x, -mark.y);
    sprite.rotation = (mark.rotation * Math.PI) / 180;
    sprite.alpha = mark.alpha;
    sprite.visible = mark.visible;
    const matrices = effectMatrices(mark.brightness, mark.hsv, mark.hue);
    if (this.canvasEffects) {
      this.canvasEffects.apply(sprite, matrices);
    } else if (matrices.length) {
      const filters = matrices.map(matrix => {
        const filter = new ColorMatrixFilter({ resolution: 'inherit', antialias: 'inherit' });
        filter.matrix = matrix as never;
        return filter;
      });
      sprite.filters = filters;
      sprite.__stampFilters = filters;
      sprite.__stampFilter = filters[0];
    }
    const index = this.indexUnder(entity);
    layer.addChildAt(sprite, index < 0 ? layer.children.length : index);
    view.stamps.push(sprite);
  }

  private dropStamp(sprite: StampSprite): void {
    sprite.filters = [];
    for (const filter of sprite.__stampFilters ?? []) filter.destroy();
    sprite.__stampFilters = undefined;
    sprite.__stampFilter = undefined;
    if (sprite.__baked) {
      releaseBaked(sprite.__baked);
      sprite.__baked = undefined;
    }
    sprite.destroy();
  }

  eraseAll(entity: Entity): void {
    const view = this.views.get(entity);
    this.penDirty.delete(entity);
    if (!view) {
      return;
    }
    // Reuse cleared pen nodes and GPU buffers for works that redraw every frame.
    for (const pen of [view.brush, view.paint]) {
      for (const group of pen?.groups ?? []) {
        this.clearGroup(group);
      }
    }
    for (const stamp of view.stamps) {
      this.dropStamp(stamp);
    }
    view.stamps = [];
  }

  // Move past neighboring strokes and stamps so one layer step means one object.
  moveEntity(entity: Entity, location: string): void {
    const layer = this.layerOf(entity);
    const view = this.views.get(entity);
    if (!layer || !view) {
      return;
    }
    const children = layer.children as OwnedContainer[];
    const current = layer.getChildIndex(view.root);
    if (current < 0) {
      return;
    }
    const max = children.length - 1;
    const own = 1 + (view.brush ? 1 : 0) + (view.paint ? 1 : 0);
    let target = current;
    switch (location) {
      case 'FRONT':
        target = max;
        break;
      case 'BACK':
        target = 0;
        break;
      case 'FORWARD': {
        if (current === max) {
          return;
        }
        const front = this.views.get(children[current + 1]?.__entity as Entity);
        target += own + (front?.stamps.length ?? 0);
        break;
      }
      case 'BACKWARD': {
        const backIndex = current - own + view.stamps.length;
        const back = this.views.get(children[backIndex]?.__entity as Entity);
        target = back ? current - own - back.stamps.length : 0;
        break;
      }
      default:
        return;
    }
    target = Math.max(0, Math.min(max, target));
    if (target !== current) {
      layer.setChildIndex(view.root, target);
    }
  }

  syncDialog(entity: Entity): void {
    this.overlay?.setDialog(entity);
  }

  showTable(table: TableLike | null, chart: number | null = null): void {
    this.overlay?.showTable(table, chart);
  }

  // Ask inputs use HTML, so the page owns their display hooks.
  showQuestion(_text: string): void {}

  hideQuestion(): void {}

  get overlayView(): Overlay | null {
    return this.overlay;
  }
}

async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const yieldToPage = loadYield();
  const runners = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) {
        await work(item);
        const pause = yieldToPage();
        if (pause) await pause;
      }
    }
  });
  await Promise.all(runners);
}

// Entry applies each filter in this order, with a color clamp between filters.
function effectMatrices(brightness: number, hsv: number, hue: number): number[][] {
  const matrices: number[][] = [];
  if (brightness !== 0) matrices.push(colorMatrix(brightness, 0, 0));
  if (hue !== 0) matrices.push(colorMatrix(0, 0, hue));
  if (hsv !== 0) matrices.push(colorMatrix(0, hsv, 0));
  return matrices;
}

// Match Entry's brightness offset and color-channel rotation.
export function colorMatrix(brightness: number, hsv: number, hue: number): number[] {
  let matrix = identityMatrix();
  if (brightness !== 0) {
    const offset = Math.max(-100, Math.min(100, brightness)) / 255;
    matrix = multiply(matrix, [
      1, 0, 0, 0, offset,
      0, 1, 0, 0, offset,
      0, 0, 1, 0, offset,
      0, 0, 0, 1, 0,
    ]);
  }
  if (hue !== 0) {
    matrix = multiply(hueMatrix(((hue % 360) + 360) % 360), matrix);
  }
  if (hsv !== 0) {
    matrix = multiply(hsvMatrix(hsv), matrix);
  }
  return matrix;
}

function identityMatrix(): number[] {
  return [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
}

function hsvMatrix(hsv: number): number[] {
  const radians = ((hsv * 3.6 * 3) / 180) * Math.PI;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  let v = Math.abs(hsv / 100);
  if (v > 1) {
    v -= Math.floor(v);
  }
  if (v > 0 && v <= 0.33) {
    return [1, 0, 0, 0, 0, 0, cos, sin, 0, 0, 0, -sin, cos, 0, 0, 0, 0, 0, 1, 0];
  }
  if (v <= 0.66) {
    return [cos, 0, sin, 0, 0, 0, 1, 0, 0, 0, sin, 0, cos, 0, 0, 0, 0, 0, 1, 0];
  }
  if (v <= 0.99) {
    return [cos, sin, 0, 0, 0, -sin, cos, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
  }
  return identityMatrix();
}

function hueMatrix(degrees: number): number[] {
  const rotation = (degrees / 180) * Math.PI;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const w = 1 / 3;
  const sqrtW = Math.sqrt(w);
  const a00 = cos + (1 - cos) * w;
  const a01 = w * (1 - cos) - sqrtW * sin;
  const a02 = w * (1 - cos) + sqrtW * sin;
  const a10 = w * (1 - cos) + sqrtW * sin;
  const a11 = cos + w * (1 - cos);
  const a12 = w * (1 - cos) - sqrtW * sin;
  const a20 = w * (1 - cos) - sqrtW * sin;
  const a21 = w * (1 - cos) + sqrtW * sin;
  const a22 = cos + w * (1 - cos);
  return [a00, a01, a02, 0, 0, a10, a11, a12, 0, 0, a20, a21, a22, 0, 0, 0, 0, 0, 1, 0];
}

function multiply(a: number[], b: number[]): number[] {
  const out = new Array<number>(20);
  for (let row = 0; row < 4; row += 1) {
    const base = row * 5;
    for (let column = 0; column < 4; column += 1) {
      out[base + column] =
        a[base]! * b[column]! +
        a[base + 1]! * b[column + 5]! +
        a[base + 2]! * b[column + 10]! +
        a[base + 3]! * b[column + 15]!;
    }
    out[base + 4] =
      a[base]! * b[4]! +
      a[base + 1]! * b[9]! +
      a[base + 2]! * b[14]! +
      a[base + 3]! * b[19]! +
      a[base + 4]!;
  }
  return out;
}
