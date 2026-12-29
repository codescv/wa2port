import type { StageState } from '@wa2port/engine';
import type { Yuv420Frame } from '@wa2port/movie-wasm';
import type { StageRenderer } from '@wa2port/platform';
import {
  decodeBmp,
  decodeTga,
  parseAmpLut,
  type DecodedRgbaImage,
} from '../workers/codecs.js';
import type { ImageDecodeClient } from '../workers/image-decode-client.js';
import {
  assetCacheKey,
  BACKGROUND_TRIM_BYTES,
  clamp,
  computeFullDrawRect,
  computeLetterboxRect,
  computeShakeOffset,
  computeSpriteDrawRect,
  computeTintMulAdd,
  lerpRgb,
  MASK_SOFTNESS,
  NEUTRAL_TINT,
  normalizeAssetName,
  selectLayers,
  selectSprites,
  SNOW_FLAKES,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  THUMB_HEIGHT,
  THUMB_JPEG_QUALITY,
  THUMB_WIDTH,
  type StageRect,
} from './constants.js';
import {
  SNOW_FRAG,
  SNOW_VERT,
  STAGE_BLIT_FRAG,
  STAGE_BLIT_VERT,
  STAGE_PRESENT_FRAG,
  STAGE_PRESENT_VERT,
  YUV420_FRAG,
  YUV420_VERT,
} from './shaders.js';
import { SnowField } from './snow-field.js';
import {
  ByteLruCache,
  createTextureLru,
  type GpuTextureRecord,
} from './texture-lru.js';

/** Minimal async asset reader (structurally compatible with `Wa2AssetsApi`). */
export interface StageAssetLoader {
  read(dir: string, name: string): Promise<Uint8Array | null>;
}

export interface WebGlStageRendererOptions {
  readonly assets?: StageAssetLoader;
  readonly decoder?: ImageDecodeClient;
  /** Enables the stricter `96 MB` iOS WKWebView active GPU texture ceiling. */
  readonly isIos?: boolean;
  /** Optional custom GPU texture budget (clamped to `<= 128 MB`, or `<= 96 MB` on iOS). */
  readonly budgetBytes?: number;
  /** Optional monotonic clock in ms (defaults to `performance.now`). */
  readonly now?: () => number;
  /** Optional explicit WebGL2 context factory (useful for testing). */
  readonly getContext?: (canvas: HTMLCanvasElement) => WebGL2RenderingContext | null;
}

interface CompiledProgram {
  readonly program: WebGLProgram;
  readonly vs: WebGLShader;
  readonly fs: WebGLShader;
}

interface BlitProgram extends CompiledProgram {
  readonly uRect: WebGLUniformLocation | null;
  readonly uStageSize: WebGLUniformLocation | null;
  readonly uTex: WebGLUniformLocation | null;
  readonly uLutA: WebGLUniformLocation | null;
  readonly uLutB: WebGLUniformLocation | null;
  readonly uUseLutA: WebGLUniformLocation | null;
  readonly uUseLutB: WebGLUniformLocation | null;
  readonly uBright: WebGLUniformLocation | null;
  readonly uAlpha: WebGLUniformLocation | null;
}

interface PresentProgram extends CompiledProgram {
  readonly uPrev: WebGLUniformLocation | null;
  readonly uCurr: WebGLUniformLocation | null;
  readonly uMask: WebGLUniformLocation | null;
  readonly uMode: WebGLUniformLocation | null;
  readonly uProgress: WebGLUniformLocation | null;
  readonly uSoftness: WebGLUniformLocation | null;
  readonly uReverse: WebGLUniformLocation | null;
  readonly uFlipX: WebGLUniformLocation | null;
  readonly uFlipY: WebGLUniformLocation | null;
  readonly uTintMul: WebGLUniformLocation | null;
  readonly uTintAdd: WebGLUniformLocation | null;
  readonly uShakeNdc: WebGLUniformLocation | null;
}

interface SnowProgram extends CompiledProgram {
  readonly uStageSize: WebGLUniformLocation | null;
  readonly uShakePx: WebGLUniformLocation | null;
  readonly uPointScale: WebGLUniformLocation | null;
}

interface YuvProgram extends CompiledProgram {
  readonly uTexY: WebGLUniformLocation | null;
  readonly uTexU: WebGLUniformLocation | null;
  readonly uTexV: WebGLUniformLocation | null;
  readonly uUseBt709: WebGLUniformLocation | null;
}

interface StageFbo {
  readonly fbo: WebGLFramebuffer;
  readonly tex: WebGLTexture;
  readonly width: number;
  readonly height: number;
}

interface MovieState {
  width: number;
  height: number;
  sarNum: number;
  sarDen: number;
  texY: WebGLTexture;
  texU: WebGLTexture;
  texV: WebGLTexture;
  bytes: number;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('gl.createShader returned null');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): CompiledProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error('gl.createProgram returned null');
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'unknown program link error';
    gl.deleteProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`Program link failed: ${log}`);
  }
  return { program, vs, fs };
}

function deleteProgram(gl: WebGL2RenderingContext, p: CompiledProgram): void {
  gl.deleteProgram(p.program);
  gl.deleteShader(p.vs);
  gl.deleteShader(p.fs);
}

function createRgbaFbo(gl: WebGL2RenderingContext, width: number, height: number): StageFbo {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) throw new Error('Failed to create stage FBO');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { fbo, tex, width, height };
}

function configurePlaneTexture(gl: WebGL2RenderingContext, tex: WebGLTexture, filter: number): void {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/**
 * WebGL2 `1280x720` premultiplied-alpha stage renderer implementing `StageRenderer`
 * (`MIGRATION_PLAN.md` §(c.5), §(e.2)) and matching `StageComposer.kt` / `StageView.kt`.
 */
export class WebGlStageRenderer implements StageRenderer {
  private readonly assets: StageAssetLoader | null;
  private readonly decoder: ImageDecodeClient | null;
  private readonly isIos: boolean;
  private readonly nowFn: () => number;
  private readonly getContextFn: ((canvas: HTMLCanvasElement) => WebGL2RenderingContext | null) | null;
  private readonly textures: ByteLruCache<string, GpuTextureRecord>;

  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private blitProg: BlitProgram | null = null;
  private presentProg: PresentProgram | null = null;
  private snowProg: SnowProgram | null = null;
  private yuvProg: YuvProgram | null = null;
  private quadVao: WebGLVertexArrayObject | null = null;
  private quadVbo: WebGLBuffer | null = null;
  private snowVao: WebGLVertexArrayObject | null = null;
  private snowVbo: WebGLBuffer | null = null;
  private fboCurrent: StageFbo | null = null;
  private fboPrevious: StageFbo | null = null;
  private fboThumb: StageFbo | null = null;
  private fallbackTex: WebGLTexture | null = null;

  private readonly lutTextures = new Map<string, WebGLTexture>();
  private readonly pendingTextures = new Map<string, DecodedRgbaImage>();
  private readonly pendingLuts = new Map<string, Uint8Array>();
  private readonly inflightLoads = new Map<string, Promise<GpuTextureRecord | null>>();
  private readonly inflightLuts = new Map<string, Promise<WebGLTexture | null>>();
  private readonly missingAssets = new Set<string>();
  private readonly missingLuts = new Set<string>();
  private cpuBytes = 0;

  private stageRect: StageRect = { x: 0, y: 0, width: STAGE_WIDTH, height: STAGE_HEIGHT };
  private requestedState: StageState | null = null;
  private currentState: StageState | null = null;
  private hasComposed = false;
  private composeSeq = 0;

  // Transition state (`StageView.kt:78-85`).
  private hasPrevious = false;
  private transitionKind: StageState['transition']['kind'] = 'CUT';
  private transitionStartMs = 0;
  private transitionDurationMs = 0;
  private maskReverse = false;
  private maskFlipX = false;
  private maskFlipY = false;
  private maskKey: string | null = null;
  private maskTex: WebGLTexture | null = null;

  // Tint & flash state (`StageView.kt:99-107`).
  private tintFrom = NEUTRAL_TINT;
  private tintTo = NEUTRAL_TINT;
  private tintStartMs = 0;
  private tintDurationMs = 0;
  private flashSerial = 0;
  private flashColor = NEUTRAL_TINT;
  private flashInMs = 0;
  private flashOutMs = 0;
  private flashStartMs = 0;

  // Snow & frame timing.
  private readonly snow = new SnowField(SNOW_FLAKES, 2012);
  private lastFrameMs = 0;

  // Movie overlay state.
  private movie: MovieState | null = null;

  // Context loss listeners.
  private onContextLost: ((ev: Event) => void) | null = null;
  private onContextRestored: (() => void) | null = null;
  private contextLost = false;

  constructor(options: WebGlStageRendererOptions = {}) {
    this.assets = options.assets ?? null;
    this.decoder = options.decoder ?? null;
    this.isIos = options.isIos ?? false;
    this.nowFn = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.getContextFn = options.getContext ?? null;
    this.textures = createTextureLru(
      this.isIos,
      (_key, rec) => {
        if (this.gl && !this.contextLost) {
          this.gl.deleteTexture(rec.texture);
        }
      },
      options.budgetBytes,
    );
  }

  get isTransitioning(): boolean {
    return this.hasPrevious;
  }

  attach(canvas: HTMLCanvasElement): void {
    if (this.canvas === canvas && this.gl) return;
    this.detach();
    const gl = this.getContextFn
      ? this.getContextFn(canvas)
      : canvas.getContext('webgl2', {
          alpha: false,
          antialias: false,
          depth: false,
          stencil: false,
          premultipliedAlpha: true,
          preserveDrawingBuffer: false,
          powerPreference: 'high-performance',
        });
    if (!gl) {
      throw new Error('WebGL2 context unavailable');
    }
    this.canvas = canvas;
    this.gl = gl;
    this.contextLost = false;
    this.lastFrameMs = 0;
    this.initGlResources(gl);

    this.onContextLost = (ev: Event) => {
      ev.preventDefault();
      this.contextLost = true;
    };
    this.onContextRestored = () => {
      if (!this.gl) return;
      this.contextLost = false;
      // Clear active transition & mask pin BEFORE clearing textures so no stale mask is bound.
      this.finishTransitionInternal();
      this.clearMaskPin();
      this.textures.clear();
      this.lutTextures.clear();
      this.inflightLoads.clear();
      this.inflightLuts.clear();
      this.movie = null;
      this.initGlResources(this.gl);
      if (this.requestedState) {
        const s = this.requestedState;
        this.currentState = null;
        this.hasComposed = false;
        void this.setStage(s);
      }
    };
    canvas.addEventListener?.('webglcontextlost', this.onContextLost);
    canvas.addEventListener?.('webglcontextrestored', this.onContextRestored);

    this.flushPendingUploads();
    if (this.requestedState && !this.hasComposed) {
      void this.setStage(this.requestedState);
    }
  }

  detach(): void {
    if (this.canvas && this.onContextLost && this.onContextRestored) {
      this.canvas.removeEventListener?.('webglcontextlost', this.onContextLost);
      this.canvas.removeEventListener?.('webglcontextrestored', this.onContextRestored);
    }
    this.onContextLost = null;
    this.onContextRestored = null;

    const gl = this.gl;
    if (gl && !this.contextLost) {
      this.clearMaskPin();
      this.textures.clear();
      for (const tex of this.lutTextures.values()) gl.deleteTexture(tex);
      if (this.movie) {
        gl.deleteTexture(this.movie.texY);
        gl.deleteTexture(this.movie.texU);
        gl.deleteTexture(this.movie.texV);
      }
      if (this.fboCurrent) {
        gl.deleteFramebuffer(this.fboCurrent.fbo);
        gl.deleteTexture(this.fboCurrent.tex);
      }
      if (this.fboPrevious) {
        gl.deleteFramebuffer(this.fboPrevious.fbo);
        gl.deleteTexture(this.fboPrevious.tex);
      }
      if (this.fboThumb) {
        gl.deleteFramebuffer(this.fboThumb.fbo);
        gl.deleteTexture(this.fboThumb.tex);
      }
      if (this.fallbackTex) gl.deleteTexture(this.fallbackTex);
      if (this.quadVbo) gl.deleteBuffer(this.quadVbo);
      if (this.quadVao) gl.deleteVertexArray(this.quadVao);
      if (this.snowVbo) gl.deleteBuffer(this.snowVbo);
      if (this.snowVao) gl.deleteVertexArray(this.snowVao);
      if (this.blitProg) deleteProgram(gl, this.blitProg);
      if (this.presentProg) deleteProgram(gl, this.presentProg);
      if (this.snowProg) deleteProgram(gl, this.snowProg);
      if (this.yuvProg) deleteProgram(gl, this.yuvProg);
    } else {
      this.textures.clear();
    }

    this.lutTextures.clear();
    this.inflightLoads.clear();
    this.inflightLuts.clear();
    this.missingAssets.clear();
    this.missingLuts.clear();
    this.movie = null;
    this.fboCurrent = null;
    this.fboPrevious = null;
    this.fboThumb = null;
    this.fallbackTex = null;
    this.quadVbo = null;
    this.quadVao = null;
    this.snowVbo = null;
    this.snowVao = null;
    this.blitProg = null;
    this.presentProg = null;
    this.snowProg = null;
    this.yuvProg = null;
    this.gl = null;
    this.canvas = null;
    this.hasComposed = false;
    this.hasPrevious = false;
    this.contextLost = false;
  }

  /**
   * Injects an already-decoded RGBA8 image directly into the GPU texture cache
   * (useful for pre-decoded worker outputs or synthetic verification textures).
   */
  setDecodedTexture(dir: string, name: string, image: DecodedRgbaImage): void {
    const key = assetCacheKey(dir, name);
    this.missingAssets.delete(key);
    if (this.gl && !this.contextLost) {
      this.uploadTexture(key, image);
    } else {
      const prev = this.pendingTextures.get(key);
      if (prev) this.cpuBytes -= prev.data.byteLength;
      this.pendingTextures.set(key, image);
      this.cpuBytes += image.data.byteLength;
    }
  }

  /** Injects a `256x1` RGBA8 AMP LUT strip directly into the renderer. */
  setLutStrip(name: string, rgbaStrip: Uint8Array): void {
    if (rgbaStrip.byteLength !== 256 * 4) {
      throw new Error(`LUT strip must be 1024 bytes, got ${rgbaStrip.byteLength}`);
    }
    const key = name.toLowerCase();
    this.missingLuts.delete(key);
    if (this.gl && !this.contextLost) {
      this.uploadLutTexture(key, rgbaStrip);
    } else {
      if (!this.pendingLuts.has(key)) this.cpuBytes += rgbaStrip.byteLength;
      this.pendingLuts.set(key, rgbaStrip);
    }
  }

  async setStage(stage: StageState): Promise<void> {
    this.requestedState = stage;
    if (!this.gl || this.contextLost) return;

    if (this.hasComposed && this.currentState && this.currentState.serial === stage.serial) {
      this.applyMetadataChanges(stage);
      return;
    }

    const token = ++this.composeSeq;
    const sprites = selectSprites(stage.sprites);
    const layers = selectLayers(stage.layers);

    // Pin all keys referenced by this compose BEFORE `Promise.all` so concurrent uploads
    // (or a background memory trim) cannot evict an earlier texture from this same frame.
    const pinnedKeys: string[] = [];
    const pinIf = (dir: string, name: string | null) => {
      if (!name) return;
      const k = assetCacheKey(dir, name);
      this.textures.pin(k);
      pinnedKeys.push(k);
    };
    pinIf(stage.bgDir, stage.bg);
    for (const sp of sprites) pinIf('char', sp.image);
    for (const l of layers) pinIf(l.dir, l.image);
    pinIf('grp', stage.cg);
    const requestedMaskKey =
      stage.transition.kind === 'MASK' && stage.transition.mask
        ? assetCacheKey('grp', stage.transition.mask)
        : null;
    if (requestedMaskKey) {
      this.textures.pin(requestedMaskKey);
      pinnedKeys.push(requestedMaskKey);
    }

    try {
      // Load all referenced textures & LUTs concurrently while keys are pinned.
      const [
        rawBgRec,
        rawSpriteRecs,
        rawLayerRecs,
        rawCgRec,
        rawMaskRec,
        bgLut,
        spriteLut,
        spriteEffectLut,
      ] = await Promise.all([
        stage.bg ? this.loadTexture(stage.bgDir, stage.bg) : Promise.resolve(null),
        Promise.all(sprites.map((sp) => this.loadTexture('char', sp.image))),
        Promise.all(layers.map((l) => this.loadTexture(l.dir, l.image))),
        stage.cg ? this.loadTexture('grp', stage.cg) : Promise.resolve(null),
        stage.transition.kind === 'MASK' && stage.transition.mask
          ? this.loadTexture('grp', stage.transition.mask)
          : Promise.resolve(null),
        stage.lut ? this.loadLut(stage.lut) : Promise.resolve(null),
        stage.spriteLut ? this.loadLut(stage.spriteLut) : Promise.resolve(null),
        stage.spriteEffectLut ? this.loadLut(stage.spriteEffectLut) : Promise.resolve(null),
      ]);

      // Conflate: discard stale compose if a newer setStage arrived or renderer detached.
      if (token !== this.composeSeq || !this.gl || this.contextLost) return;

      // Re-verify each record is still resident in the LRU (guards against context-loss clear).
      const verify = (dir: string, name: string | null, rec: GpuTextureRecord | null): GpuTextureRecord | null => {
        if (!name || !rec) return null;
        return this.textures.peek(assetCacheKey(dir, name)) === rec ? rec : null;
      };
      const bgRec = verify(stage.bgDir, stage.bg, rawBgRec);
      const spriteRecs = sprites.map((sp, i) => verify('char', sp.image, rawSpriteRecs[i] ?? null));
      const layerRecs = layers.map((l, i) => verify(l.dir, l.image, rawLayerRecs[i] ?? null));
      const cgRec = verify('grp', stage.cg, rawCgRec);
      const maskRec = requestedMaskKey ? verify('grp', stage.transition.mask, rawMaskRec) : null;
      const maskKey = maskRec ? requestedMaskKey : null;

      const old = this.currentState;
      const tr = stage.transition;
      const animate =
        old !== null &&
        this.hasComposed &&
        tr.kind !== 'CUT' &&
        tr.durationMs > 0 &&
        (tr.kind !== 'MASK' || maskRec !== null);

      if (animate && this.fboCurrent && this.fboPrevious) {
        // O(1) swap so the previous picture stays intact in `fboPrevious`.
        const tmp = this.fboPrevious;
        this.fboPrevious = this.fboCurrent;
        this.fboCurrent = tmp;
        this.hasPrevious = true;
        this.transitionKind = tr.kind;
        this.transitionDurationMs = tr.durationMs;
        this.transitionStartMs = this.nowFn();
        this.maskReverse = tr.reverse;
        this.maskFlipX = tr.flipX;
        this.maskFlipY = tr.flipY;
        this.clearMaskPin();
        if (maskKey && maskRec) {
          this.textures.pin(maskKey);
          this.maskKey = maskKey;
          this.maskTex = maskRec.texture;
        }
      } else {
        this.finishTransitionInternal();
      }

      this.composeIntoCurrentFbo(
        bgRec,
        sprites,
        spriteRecs,
        layers,
        layerRecs,
        cgRec,
        bgLut,
        spriteLut,
        spriteEffectLut,
      );
      this.hasComposed = true;
      this.applyMetadataChanges(stage);
    } finally {
      for (const k of pinnedKeys) this.textures.unpin(k);
    }
  }

  finishTransition(): void {
    this.finishTransitionInternal();
  }

  renderFrame(nowMs: number): void {
    const gl = this.gl;
    const canvas = this.canvas;
    if (!gl || !canvas || this.contextLost) return;

    const viewW = canvas.width || STAGE_WIDTH;
    const viewH = canvas.height || STAGE_HEIGHT;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, viewW, viewH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.movie && this.yuvProg && this.quadVao) {
      this.drawMovie(gl, this.movie, viewW, viewH);
      return;
    }

    this.stageRect = computeLetterboxRect(viewW, viewH, STAGE_WIDTH, STAGE_HEIGHT);
    if (this.stageRect.width <= 0 || this.stageRect.height <= 0) return;

    const dtMs = this.lastFrameMs === 0 ? 16 : clamp(nowMs - this.lastFrameMs, 0, 100);
    this.lastFrameMs = nowMs;

    const vx = Math.round(this.stageRect.x);
    const vy = Math.round(viewH - (this.stageRect.y + this.stageRect.height));
    const vw = Math.max(1, Math.round(this.stageRect.width));
    const vh = Math.max(1, Math.round(this.stageRect.height));

    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(vx, vy, vw, vh);
    gl.viewport(vx, vy, vw, vh);

    const state = this.currentState;
    const shake = computeShakeOffset(state?.shake ?? 0, nowMs);
    const baseTint = this.tintAt(nowMs);
    const activeTint = this.flashAt(nowMs, baseTint) ?? baseTint;
    const { mul, add } = computeTintMulAdd(activeTint);

    if (this.hasComposed && this.fboCurrent && this.presentProg && this.quadVao) {
      let mode = 0;
      let progress = 1;
      if (this.hasPrevious && this.fboPrevious) {
        progress = clamp((nowMs - this.transitionStartMs) / Math.max(1, this.transitionDurationMs), 0, 1);
        mode = this.transitionKind === 'MASK' && this.maskTex ? 2 : 1;
        if (progress >= 1) {
          this.finishTransitionInternal();
        }
      }

      const p = this.presentProg;
      gl.useProgram(p.program);
      gl.bindVertexArray(this.quadVao);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fboPrevious?.tex ?? this.fallbackTex);
      gl.uniform1i(p.uPrev, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.fboCurrent.tex);
      gl.uniform1i(p.uCurr, 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTex ?? this.fallbackTex);
      gl.uniform1i(p.uMask, 2);

      gl.uniform1i(p.uMode, mode);
      gl.uniform1f(p.uProgress, progress);
      gl.uniform1f(p.uSoftness, MASK_SOFTNESS);
      gl.uniform1i(p.uReverse, this.maskReverse ? 1 : 0);
      gl.uniform1i(p.uFlipX, this.maskFlipX ? 1 : 0);
      gl.uniform1i(p.uFlipY, this.maskFlipY ? 1 : 0);
      gl.uniform3f(p.uTintMul, mul[0], mul[1], mul[2]);
      gl.uniform3f(p.uTintAdd, add[0], add[1], add[2]);
      gl.uniform2f(p.uShakeNdc, (shake.x / STAGE_WIDTH) * 2, (-shake.y / STAGE_HEIGHT) * 2);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    if (state && state.weather !== null && this.snowProg && this.snowVao && this.snowVbo) {
      this.snow.step(dtMs);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const sp = this.snowProg;
      gl.useProgram(sp.program);
      gl.uniform2f(sp.uStageSize, STAGE_WIDTH, STAGE_HEIGHT);
      gl.uniform2f(sp.uShakePx, shake.x, shake.y);
      gl.uniform1f(sp.uPointScale, vw / STAGE_WIDTH);
      gl.bindVertexArray(this.snowVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.snowVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.snow.packed);
      gl.drawArrays(gl.POINTS, 0, this.snow.count);
      gl.disable(gl.BLEND);
    }

    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
  }

  renderMovieFrame(frame: Yuv420Frame): void {
    const gl = this.gl;
    if (!gl || this.contextLost) return;
    if (frame.width <= 0 || frame.height <= 0) return;

    const uvW = Math.ceil(frame.width / 2);
    const uvH = Math.ceil(frame.height / 2);
    const bytes = frame.width * frame.height + 2 * uvW * uvH;

    const isNew = !this.movie;
    if (!this.movie) {
      const texY = gl.createTexture();
      const texU = gl.createTexture();
      const texV = gl.createTexture();
      if (!texY || !texU || !texV) throw new Error('Failed to create YUV textures');
      configurePlaneTexture(gl, texY, gl.LINEAR);
      configurePlaneTexture(gl, texU, gl.LINEAR);
      configurePlaneTexture(gl, texV, gl.LINEAR);
      this.movie = {
        width: frame.width,
        height: frame.height,
        sarNum: frame.sarNum || 1,
        sarDen: frame.sarDen || 1,
        texY,
        texU,
        texV,
        bytes,
      };
    }

    const resized = isNew || this.movie.width !== frame.width || this.movie.height !== frame.height;
    this.movie.width = frame.width;
    this.movie.height = frame.height;
    this.movie.sarNum = frame.sarNum || 1;
    this.movie.sarDen = frame.sarDen || 1;
    this.movie.bytes = bytes;

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

    const uploadPlane = (
      tex: WebGLTexture,
      data: Uint8Array,
      w: number,
      h: number,
      stride: number,
    ) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, stride > w ? stride : 0);
      if (resized) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, data);
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.UNSIGNED_BYTE, data);
      }
    };

    uploadPlane(this.movie.texY, frame.y, frame.width, frame.height, frame.yStride);
    uploadPlane(this.movie.texU, frame.u, uvW, uvH, frame.uvStride);
    uploadPlane(this.movie.texV, frame.v, uvW, uvH, frame.uvStride);

    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  clearMovieFrame(): void {
    if (!this.movie) return;
    if (this.gl && !this.contextLost) {
      this.gl.deleteTexture(this.movie.texY);
      this.gl.deleteTexture(this.movie.texU);
      this.gl.deleteTexture(this.movie.texV);
    }
    this.movie = null;
  }

  /**
   * Captures the current stage picture (with target `tintTo`, matching `StageView.kt:381`)
   * as `320x180` JPEG q80 Base64 without `data:` URI prefix (`SaveStore.kt:187-196`).
   */
  captureThumbnail(): string | null {
    const gl = this.gl;
    if (!gl || this.contextLost || !this.hasComposed || !this.fboCurrent || !this.fboThumb || !this.presentProg || !this.quadVao) {
      return null;
    }
    if (typeof document === 'undefined') return null;

    const { mul, add } = computeTintMulAdd(this.tintTo);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboThumb.fbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
    const p = this.presentProg;
    gl.useProgram(p.program);
    gl.bindVertexArray(this.quadVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fallbackTex);
    gl.uniform1i(p.uPrev, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.fboCurrent.tex);
    gl.uniform1i(p.uCurr, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.fallbackTex);
    gl.uniform1i(p.uMask, 2);
    gl.uniform1i(p.uMode, 0);
    gl.uniform1f(p.uProgress, 1);
    gl.uniform1f(p.uSoftness, MASK_SOFTNESS);
    gl.uniform1i(p.uReverse, 0);
    gl.uniform1i(p.uFlipX, 0);
    gl.uniform1i(p.uFlipY, 0);
    gl.uniform3f(p.uTintMul, mul[0], mul[1], mul[2]);
    gl.uniform3f(p.uTintAdd, add[0], add[1], add[2]);
    gl.uniform2f(p.uShakeNdc, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const pixels = new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT * 4);
    gl.readPixels(0, 0, THUMB_WIDTH, THUMB_HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = THUMB_WIDTH;
    outCanvas.height = THUMB_HEIGHT;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return null;
    const imgData = ctx.createImageData(THUMB_WIDTH, THUMB_HEIGHT);
    const rowBytes = THUMB_WIDTH * 4;
    for (let y = 0; y < THUMB_HEIGHT; y++) {
      const srcOff = (THUMB_HEIGHT - 1 - y) * rowBytes;
      imgData.data.set(pixels.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
    }
    ctx.putImageData(imgData, 0, 0);
    const dataUrl = outCanvas.toDataURL('image/jpeg', THUMB_JPEG_QUALITY);
    const comma = dataUrl.indexOf(',');
    return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  }

  trimMemory(targetBytes: number): void {
    this.textures.trimTo(targetBytes);
  }

  /** Trims active texture cache to `24 MB` on iOS when backgrounded (`MIGRATION_PLAN.md` §(e.2)). */
  onVisibilityChange(hidden: boolean): void {
    if (hidden && this.isIos) {
      this.trimMemory(BACKGROUND_TRIM_BYTES);
    }
  }

  getMemoryStats(): { gpuBytes: number; cpuBytes: number; budgetBytes: number; textureCount: number } {
    const lru = this.textures.getStats();
    const fboBytes =
      (this.fboCurrent ? STAGE_WIDTH * STAGE_HEIGHT * 4 : 0) +
      (this.fboPrevious ? STAGE_WIDTH * STAGE_HEIGHT * 4 : 0) +
      (this.fboThumb ? THUMB_WIDTH * THUMB_HEIGHT * 4 : 0);
    const lutBytes = this.lutTextures.size * 256 * 4;
    const movieBytes = this.movie ? this.movie.bytes : 0;
    return {
      gpuBytes: lru.bytes + fboBytes + lutBytes + movieBytes,
      cpuBytes: this.cpuBytes,
      budgetBytes: lru.budgetBytes,
      textureCount: lru.count + this.lutTextures.size,
    };
  }

  screenToStage(x: number, y: number): { x: number; y: number } | null {
    const r = this.stageRect;
    if (r.width <= 0 || r.height <= 0) return null;
    if (x < r.x || y < r.y || x > r.x + r.width || y > r.y + r.height) return null;
    const s = STAGE_WIDTH / r.width;
    return { x: (x - r.x) * s, y: (y - r.y) * s };
  }

  stageToScreen(x: number, y: number): { x: number; y: number } {
    const r = this.stageRect;
    const s = r.width / STAGE_WIDTH;
    return { x: r.x + x * s, y: r.y + y * s };
  }

  private initGlResources(gl: WebGL2RenderingContext): void {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    const bp = linkProgram(gl, STAGE_BLIT_VERT, STAGE_BLIT_FRAG);
    this.blitProg = {
      ...bp,
      uRect: gl.getUniformLocation(bp.program, 'uRect'),
      uStageSize: gl.getUniformLocation(bp.program, 'uStageSize'),
      uTex: gl.getUniformLocation(bp.program, 'uTex'),
      uLutA: gl.getUniformLocation(bp.program, 'uLutA'),
      uLutB: gl.getUniformLocation(bp.program, 'uLutB'),
      uUseLutA: gl.getUniformLocation(bp.program, 'uUseLutA'),
      uUseLutB: gl.getUniformLocation(bp.program, 'uUseLutB'),
      uBright: gl.getUniformLocation(bp.program, 'uBright'),
      uAlpha: gl.getUniformLocation(bp.program, 'uAlpha'),
    };

    const pp = linkProgram(gl, STAGE_PRESENT_VERT, STAGE_PRESENT_FRAG);
    this.presentProg = {
      ...pp,
      uPrev: gl.getUniformLocation(pp.program, 'uPrev'),
      uCurr: gl.getUniformLocation(pp.program, 'uCurr'),
      uMask: gl.getUniformLocation(pp.program, 'uMask'),
      uMode: gl.getUniformLocation(pp.program, 'uMode'),
      uProgress: gl.getUniformLocation(pp.program, 'uProgress'),
      uSoftness: gl.getUniformLocation(pp.program, 'uSoftness'),
      uReverse: gl.getUniformLocation(pp.program, 'uReverse'),
      uFlipX: gl.getUniformLocation(pp.program, 'uFlipX'),
      uFlipY: gl.getUniformLocation(pp.program, 'uFlipY'),
      uTintMul: gl.getUniformLocation(pp.program, 'uTintMul'),
      uTintAdd: gl.getUniformLocation(pp.program, 'uTintAdd'),
      uShakeNdc: gl.getUniformLocation(pp.program, 'uShakeNdc'),
    };

    const sp = linkProgram(gl, SNOW_VERT, SNOW_FRAG);
    this.snowProg = {
      ...sp,
      uStageSize: gl.getUniformLocation(sp.program, 'uStageSize'),
      uShakePx: gl.getUniformLocation(sp.program, 'uShakePx'),
      uPointScale: gl.getUniformLocation(sp.program, 'uPointScale'),
    };

    const yp = linkProgram(gl, YUV420_VERT, YUV420_FRAG);
    this.yuvProg = {
      ...yp,
      uTexY: gl.getUniformLocation(yp.program, 'uTexY'),
      uTexU: gl.getUniformLocation(yp.program, 'uTexU'),
      uTexV: gl.getUniformLocation(yp.program, 'uTexV'),
      uUseBt709: gl.getUniformLocation(yp.program, 'uUseBt709'),
    };

    this.quadVao = gl.createVertexArray();
    this.quadVbo = gl.createBuffer();
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Ensure attribute location 0 is used across all quad shaders.
    const bindQuadAttr = (prog: WebGLProgram) => {
      const loc = gl.getAttribLocation(prog, 'aUnitPos');
      if (loc >= 0 && loc !== 0) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      }
    };
    bindQuadAttr(bp.program);
    bindQuadAttr(pp.program);
    bindQuadAttr(yp.program);

    this.snowVao = gl.createVertexArray();
    this.snowVbo = gl.createBuffer();
    gl.bindVertexArray(this.snowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.snowVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.snow.packed, gl.DYNAMIC_DRAW);
    const flakeLoc = Math.max(0, gl.getAttribLocation(sp.program, 'aFlake'));
    gl.enableVertexAttribArray(flakeLoc);
    gl.vertexAttribPointer(flakeLoc, 4, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.fboCurrent = createRgbaFbo(gl, STAGE_WIDTH, STAGE_HEIGHT);
    this.fboPrevious = createRgbaFbo(gl, STAGE_WIDTH, STAGE_HEIGHT);
    this.fboThumb = createRgbaFbo(gl, THUMB_WIDTH, THUMB_HEIGHT);

    this.fallbackTex = gl.createTexture();
    if (this.fallbackTex) {
      configurePlaneTexture(gl, this.fallbackTex, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }

  private flushPendingUploads(): void {
    for (const [key, img] of this.pendingTextures.entries()) {
      this.uploadTexture(key, img);
    }
    this.pendingTextures.clear();
    for (const [key, strip] of this.pendingLuts.entries()) {
      this.uploadLutTexture(key, strip);
    }
    this.pendingLuts.clear();
    this.cpuBytes = 0;
  }

  private uploadTexture(key: string, img: DecodedRgbaImage): GpuTextureRecord {
    const gl = this.gl!;
    const tex = gl.createTexture();
    if (!tex) throw new Error('gl.createTexture returned null');
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    configurePlaneTexture(gl, tex, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, img.width, img.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, img.data);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const bytes = img.width * img.height * 4;
    const rec: GpuTextureRecord = { texture: tex, width: img.width, height: img.height, bytes };
    this.textures.set(key, rec, bytes);
    return rec;
  }

  private uploadLutTexture(key: string, rgbaStrip: Uint8Array): WebGLTexture {
    const gl = this.gl!;
    const existing = this.lutTextures.get(key);
    const tex = existing ?? gl.createTexture();
    if (!tex) throw new Error('gl.createTexture returned null');
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    configurePlaneTexture(gl, tex, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgbaStrip);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.lutTextures.set(key, tex);
    return tex;
  }

  private loadTexture(dir: string, name: string): Promise<GpuTextureRecord | null> {
    const key = assetCacheKey(dir, name);
    const cached = this.textures.get(key);
    if (cached) return Promise.resolve(cached);
    if (this.missingAssets.has(key)) return Promise.resolve(null);
    const inflight = this.inflightLoads.get(key);
    if (inflight) return inflight;
    if (!this.assets) return Promise.resolve(null);

    const normalized = normalizeAssetName(name);
    const format: 'tga' | 'bmp' = normalized.toLowerCase().endsWith('.bmp') ? 'bmp' : 'tga';
    let promise: Promise<GpuTextureRecord | null> | undefined;
    promise = (async (): Promise<GpuTextureRecord | null> => {
      try {
        const raw = await this.assets!.read(dir, normalized);
        if (!raw) {
          this.missingAssets.add(key);
          return null;
        }
        const img = this.decoder
          ? await this.decoder.decodeBytes(format, raw, { premultiply: true })
          : format === 'bmp'
            ? decodeBmp(raw)
            : decodeTga(raw, { premultiply: true });
        if (!this.gl || this.contextLost) return null;
        return this.uploadTexture(key, img);
      } catch (err) {
        // Do NOT cache transient I/O/worker/decode errors as permanently missing; allow retry.
        console.warn(`[WA2Stage] transient error loading texture ${key}:`, err);
        return null;
      } finally {
        if (this.inflightLoads.get(key) === promise) this.inflightLoads.delete(key);
      }
    })();
    this.inflightLoads.set(key, promise);
    return promise;
  }

  private loadLut(name: string): Promise<WebGLTexture | null> {
    if (!name.trim()) return Promise.resolve(null);
    const key = name.toLowerCase();
    const cached = this.lutTextures.get(key);
    if (cached) return Promise.resolve(cached);
    if (this.missingLuts.has(key)) return Promise.resolve(null);
    const inflight = this.inflightLuts.get(key);
    if (inflight) return inflight;
    if (!this.assets) return Promise.resolve(null);

    let promise: Promise<WebGLTexture | null> | undefined;
    promise = (async (): Promise<WebGLTexture | null> => {
      try {
        const raw = await this.assets!.read('grp', name);
        if (!raw) {
          this.missingLuts.add(key);
          return null;
        }
        const strip = this.decoder
          ? await this.decoder.parseLut(name, raw)
          : parseAmpLut(name, raw).rgbaStrip;
        if (!this.gl || this.contextLost) return null;
        return this.uploadLutTexture(key, strip);
      } catch (err) {
        // Do NOT cache transient I/O/worker/decode errors as permanently missing; allow retry.
        console.warn(`[WA2Stage] transient error loading LUT ${key}:`, err);
        return null;
      } finally {
        if (this.inflightLuts.get(key) === promise) this.inflightLuts.delete(key);
      }
    })();
    this.inflightLuts.set(key, promise);
    return promise;
  }

  /**
   * Exact `StageComposer.kt:53-84` draw order inside `fboCurrent`:
   * `clear(0,0,0,1) -> bg -> sprites (sorted by order, takeLast(8)) -> layers (visible && alpha>0, sort (layer,slot)) -> cg`.
   */
  private composeIntoCurrentFbo(
    bg: GpuTextureRecord | null,
    sprites: readonly StageState['sprites'][number][],
    spriteRecs: readonly (GpuTextureRecord | null)[],
    layers: readonly StageState['layers'][number][],
    layerRecs: readonly (GpuTextureRecord | null)[],
    cg: GpuTextureRecord | null,
    bgLut: WebGLTexture | null,
    spriteLut: WebGLTexture | null,
    spriteEffectLut: WebGLTexture | null,
  ): void {
    const gl = this.gl!;
    const fbo = this.fboCurrent!;
    const bp = this.blitProg!;

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.fbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(bp.program);
    gl.bindVertexArray(this.quadVao);
    gl.uniform2f(bp.uStageSize, STAGE_WIDTH, STAGE_HEIGHT);

    const drawQuad = (
      rec: GpuTextureRecord,
      rect: StageRect,
      lutA: WebGLTexture | null,
      lutB: WebGLTexture | null,
      bright: number,
      alpha: number,
    ) => {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, rec.texture);
      gl.uniform1i(bp.uTex, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, lutA ?? this.fallbackTex);
      gl.uniform1i(bp.uLutA, 1);
      gl.uniform1i(bp.uUseLutA, lutA ? 1 : 0);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, lutB ?? this.fallbackTex);
      gl.uniform1i(bp.uLutB, 2);
      gl.uniform1i(bp.uUseLutB, lutB ? 1 : 0);

      gl.uniform4f(bp.uRect, rect.x, rect.y, rect.width, rect.height);
      gl.uniform1f(bp.uBright, bright);
      gl.uniform1f(bp.uAlpha, alpha);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    // 1. Background
    if (bg) {
      drawQuad(bg, computeFullDrawRect(bg.width, bg.height), bgLut, null, 1, 1);
    }
    // 2. Standing sprites (sorted by order, takeLast(8))
    for (let i = 0; i < sprites.length; i++) {
      const sp = sprites[i]!;
      const rec = spriteRecs[i];
      if (!rec) continue;
      const rect = computeSpriteDrawRect(sp, rec.width, rec.height);
      const bright = clamp(sp.bright, 0, 255) / 128;
      drawQuad(rec, rect, spriteLut, spriteEffectLut, bright, 1);
    }
    // 3. Script bitmap layers (BEFORE CG — StageComposer.kt:74-82)
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i]!;
      const rec = layerRecs[i];
      if (!rec) continue;
      const rect: StageRect = {
        x: l.x,
        y: l.y,
        width: rec.width * l.zoom,
        height: rec.height * l.zoom,
      };
      drawQuad(rec, rect, bgLut, null, 1, clamp(l.alpha, 0, 255) / 255);
    }
    // 4. Event CG (AFTER layers — StageComposer.kt:83)
    if (cg) {
      drawQuad(cg, computeFullDrawRect(cg.width, cg.height), bgLut, null, 1, 1);
    }

    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private applyMetadataChanges(stage: StageState): void {
    const old = this.currentState;
    const now = this.nowFn();
    if (old === null || old.tint !== stage.tint) {
      this.tintFrom = old === null ? stage.tint : this.tintAt(now);
      this.tintTo = stage.tint;
      this.tintStartMs = now;
      this.tintDurationMs = stage.tintFadeMs;
    }
    if (old !== null && stage.flashSerial !== this.flashSerial && stage.flashSerial !== old.flashSerial) {
      this.flashColor = stage.flashColor;
      this.flashInMs = stage.flashInMs;
      this.flashOutMs = stage.flashOutMs;
      this.flashStartMs = now;
    }
    this.flashSerial = stage.flashSerial;
    this.currentState = stage;
  }

  private tintAt(nowMs: number): number {
    if (this.tintDurationMs <= 0 || nowMs - this.tintStartMs >= this.tintDurationMs) {
      return this.tintTo;
    }
    const p = clamp((nowMs - this.tintStartMs) / this.tintDurationMs, 0, 1);
    return lerpRgb(this.tintFrom, this.tintTo, p);
  }

  private flashAt(nowMs: number, base: number): number | null {
    if (this.flashStartMs === 0) return null;
    const t = nowMs - this.flashStartMs;
    if (t < this.flashInMs) {
      return lerpRgb(base, this.flashColor, t / Math.max(1, this.flashInMs));
    }
    if (t < this.flashInMs + this.flashOutMs) {
      return lerpRgb(this.flashColor, base, (t - this.flashInMs) / Math.max(1, this.flashOutMs));
    }
    this.flashStartMs = 0;
    return null;
  }

  private drawMovie(gl: WebGL2RenderingContext, movie: MovieState, viewW: number, viewH: number): void {
    const displayW = (movie.width * movie.sarNum) / Math.max(1, movie.sarDen);
    const displayH = movie.height;
    const rect = computeLetterboxRect(viewW, viewH, displayW, displayH);
    const vx = Math.round(rect.x);
    const vy = Math.round(viewH - (rect.y + rect.height));
    const vw = Math.max(1, Math.round(rect.width));
    const vh = Math.max(1, Math.round(rect.height));
    gl.viewport(vx, vy, vw, vh);

    const yp = this.yuvProg!;
    gl.useProgram(yp.program);
    gl.bindVertexArray(this.quadVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, movie.texY);
    gl.uniform1i(yp.uTexY, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, movie.texU);
    gl.uniform1i(yp.uTexU, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, movie.texV);
    gl.uniform1i(yp.uTexV, 2);

    gl.uniform1i(yp.uUseBt709, movie.height >= 720 ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  private clearMaskPin(): void {
    if (this.maskKey) {
      this.textures.unpin(this.maskKey);
      this.maskKey = null;
    }
    this.maskTex = null;
  }

  private finishTransitionInternal(): void {
    this.hasPrevious = false;
    this.clearMaskPin();
  }
}
