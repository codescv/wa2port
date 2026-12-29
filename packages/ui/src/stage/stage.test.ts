import type { BmpLayer, RichText, SpriteState, StageState } from '@wa2port/engine';
import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_TRIM_BYTES,
  balancedCap,
  BODY_ATLAS,
  ByteLruCache,
  computeLetterboxRect,
  computeMaskAlpha,
  computeShakeOffset,
  computeTintMulAdd,
  DEFAULT_TEXTURE_BUDGET_BYTES,
  fontCellOf,
  GlyphAtlasText,
  IOS_TEXTURE_BUDGET_BYTES,
  MAPPED_GLYPH_CELLS,
  MAX_SHAKE_PX,
  NEUTRAL_TINT,
  OUTLINE_ATLAS,
  resolveTextureBudgetBytes,
  selectLayers,
  selectSprites,
  SNOW_FLAKES,
  SnowField,
  spriteCenterX,
  WebGlStageRenderer,
} from './index.js';

function makeSprite(overrides: Partial<SpriteState> & { order: number; image: string }): SpriteState {
  return {
    charId: 1,
    prefix: 'kaz',
    number: 1,
    position: 1,
    scale: 256,
    bright: 128,
    ...overrides,
  };
}

function makeLayer(overrides: Partial<BmpLayer> & { slot: number; image: string }): BmpLayer {
  return {
    dir: 'grp',
    layer: 0,
    visible: true,
    alpha: 255,
    x: 0,
    y: 0,
    zoom: 1,
    params: {},
    ...overrides,
  };
}

function makeStage(overrides: Partial<StageState> = {}): StageState {
  return {
    bg: null,
    bgDir: 'bak',
    spriteLut: null,
    cg: null,
    sprites: [],
    layers: [],
    lut: null,
    spriteEffectLut: null,
    chroma: 0,
    timeMode: 0,
    weather: null,
    overlayColor: 0,
    overlayFadeMs: 0,
    tint: NEUTRAL_TINT,
    tintFadeMs: 0,
    flashSerial: 0,
    flashColor: NEUTRAL_TINT,
    flashInMs: 0,
    flashOutMs: 0,
    shake: 0,
    transition: { kind: 'CUT', durationMs: 0, mask: null, reverse: false, flipX: false, flipY: false },
    serial: 1,
    windowVisible: true,
    novelMode: false,
    calendar: null,
    ...overrides,
  };
}

interface MockGlRecord {
  readonly gl: WebGL2RenderingContext;
  readonly boundUnit0TexturesOnDraw: number[];
  readonly deletedTextures: number[];
  readonly drawModes: number[];
  readonly lastViewport: [number, number, number, number];
  readonly unpackRowLengths: number[];
}

function createMockWebGl2(): MockGlRecord {
  let nextId = 1;
  let activeUnit = 0;
  let boundUnit0 = 0;
  const boundUnit0TexturesOnDraw: number[] = [];
  const deletedTextures: number[] = [];
  const drawModes: number[] = [];
  const lastViewport: [number, number, number, number] = [0, 0, 0, 0];
  const unpackRowLengths: number[] = [];

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    R8: 0x8229,
    RED: 0x1903,
    UNSIGNED_BYTE: 0x1401,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    COLOR_BUFFER_BIT: 0x4000,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    TRIANGLE_STRIP: 0x0005,
    POINTS: 0x0000,
    BLEND: 0x0be2,
    SCISSOR_TEST: 0x0c11,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE2: 0x84c2,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_ROW_LENGTH: 0x0cf2,

    createShader: () => ({ id: nextId++ }),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({ id: nextId++ }),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
    getUniformLocation: (_p: unknown, name: string) => ({ name }),
    getAttribLocation: () => 0,
    createTexture: () => ({ id: nextId++ }),
    deleteTexture: (t: { id: number } | null) => {
      if (t) deletedTextures.push(t.id);
    },
    activeTexture: (u: number) => {
      activeUnit = u - 0x84c0;
    },
    bindTexture: (_t: number, tex: { id: number } | null) => {
      if (activeUnit === 0) boundUnit0 = tex?.id ?? 0;
    },
    texParameteri: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    pixelStorei: (pname: number, param: number) => {
      if (pname === 0x0cf2) unpackRowLengths.push(param);
    },
    createFramebuffer: () => ({ id: nextId++ }),
    deleteFramebuffer: () => {},
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    createVertexArray: () => ({ id: nextId++ }),
    deleteVertexArray: () => {},
    bindVertexArray: () => {},
    createBuffer: () => ({ id: nextId++ }),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    viewport: (x: number, y: number, w: number, h: number) => {
      lastViewport[0] = x;
      lastViewport[1] = y;
      lastViewport[2] = w;
      lastViewport[3] = h;
    },
    scissor: () => {},
    enable: () => {},
    disable: () => {},
    blendFunc: () => {},
    clearColor: () => {},
    clear: () => {},
    useProgram: () => {},
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform3f: () => {},
    uniform4f: () => {},
    drawArrays: (mode: number) => {
      drawModes.push(mode);
      if (mode === 0x0005) boundUnit0TexturesOnDraw.push(boundUnit0);
    },
    readPixels: () => {},
  } as unknown as WebGL2RenderingContext;

  return { gl, boundUnit0TexturesOnDraw, deletedTextures, drawModes, lastViewport, unpackRowLengths };
}

describe('Stage composition math & rules', () => {
  it('selects sprites sorted by order takeLast(8) and layers filtered/sorted by (layer, slot)', () => {
    const sprites = Array.from({ length: 10 }, (_, i) =>
      makeSprite({ order: 10 - i, image: `s${10 - i}.tga` }),
    );
    const chosen = selectSprites(sprites);
    expect(chosen).toHaveLength(8);
    expect(chosen.map((s) => s.order)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);

    const layers: BmpLayer[] = [
      makeLayer({ slot: 2, layer: 1, image: 'a.tga' }),
      makeLayer({ slot: 0, layer: 1, image: 'b.tga' }),
      makeLayer({ slot: 5, layer: 0, image: 'c.tga' }),
      makeLayer({ slot: 1, layer: 0, visible: false, image: 'hidden.tga' }),
      makeLayer({ slot: 2, layer: 0, alpha: 0, image: 'zero.tga' }),
    ];
    expect(selectLayers(layers).map((l) => l.image)).toEqual(['c.tga', 'b.tga', 'a.tga']);
    expect(spriteCenterX(0)).toBe(640 - 288);
    expect(spriteCenterX(1)).toBe(640);
    expect(spriteCenterX(99)).toBe(640);
  });

  it('computes mask dissolve ramp with softness 0.25 reaching exact 0 and 1 at endpoints', () => {
    for (const reverse of [false, true]) {
      for (const grey of [0, 0.25, 0.5, 0.75, 1]) {
        expect(computeMaskAlpha(0, grey, reverse, 0.25)).toBe(0);
        expect(computeMaskAlpha(1, grey, reverse, 0.25)).toBe(1);
      }
    }
    // Normal: dark reveals before bright at p = 0.4.
    expect(computeMaskAlpha(0.4, 0.1, false)).toBeGreaterThan(computeMaskAlpha(0.4, 0.9, false));
    // Reverse: bright reveals before dark at p = 0.4.
    expect(computeMaskAlpha(0.4, 0.9, true)).toBeGreaterThan(computeMaskAlpha(0.4, 0.1, true));
  });

  it('matches StageView.kt FB/F tint formula and shake clamp', () => {
    expect(computeTintMulAdd(0x000000)).toEqual({ mul: [0, 0, 0], add: [0, 0, 0] });
    expect(computeTintMulAdd(0x808080)).toEqual({ mul: [1, 1, 1], add: [0, 0, 0] });
    const white = computeTintMulAdd(0xffffff);
    expect(white.mul).toEqual([1, 1, 1]);
    expect(white.add[0]).toBeCloseTo(254 / 255, 5);

    expect(computeShakeOffset(0, 123)).toEqual({ x: 0, y: 0 });
    for (let t = 0; t < 1000; t += 7) {
      const o = computeShakeOffset(999, t);
      expect(Math.abs(o.x)).toBeLessThanOrEqual(MAX_SHAKE_PX);
      expect(Math.abs(o.y)).toBeLessThanOrEqual(MAX_SHAKE_PX * 0.6 + 1e-6);
    }
  });

  it('runs deterministic 160-flake parallax snow field', () => {
    const a = new SnowField();
    const b = new SnowField();
    expect(a.count).toBe(SNOW_FLAKES);
    expect(Array.from(a.packed)).toEqual(Array.from(b.packed));
    const y0 = a.y[0]!;
    a.step(50);
    expect(a.y[0]!).not.toBe(y0);
    // Force respawn check.
    a.y[0] = 727;
    a.step(100);
    expect(a.y[0]!).toBe(-8);
  });

  it('enforces 128 MB default / 96 MB iOS texture LRU budget and pinning', () => {
    expect(resolveTextureBudgetBytes(false)).toBe(DEFAULT_TEXTURE_BUDGET_BYTES);
    expect(resolveTextureBudgetBytes(true)).toBe(IOS_TEXTURE_BUDGET_BYTES);
    expect(resolveTextureBudgetBytes(true, 128 * 1024 * 1024)).toBe(IOS_TEXTURE_BUDGET_BYTES);

    const evicted: string[] = [];
    const lru = new ByteLruCache<string, number>(100, (k) => evicted.push(k));
    lru.set('a', 1, 40);
    lru.set('b', 2, 40);
    lru.pin('a');
    lru.set('c', 3, 40); // 'a' is pinned so 'b' is evicted instead
    expect(evicted).toEqual(['b']);
    lru.unpin('a');
    lru.trimTo(40);
    expect(evicted).toEqual(['b', 'a']);
  });
});

describe('WebGlStageRenderer integration (mock WebGL2)', () => {
  it('draws in exact StageComposer order: bg -> sprites -> layers -> cg, and handles transitions/snow/YUV/trim', async () => {
    const mock = createMockWebGl2();
    let now = 1000;
    const renderer = new WebGlStageRenderer({
      isIos: true,
      now: () => now,
      getContext: () => mock.gl,
    });
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    renderer.attach(canvas);

    const px = new Uint8Array([255, 255, 255, 255]);
    const mk = () => ({ width: 1, height: 1, hasAlpha: true, premultiplied: true, data: px });
    renderer.setDecodedTexture('bak', 'bg.tga', mk());
    renderer.setDecodedTexture('char', 'sp.tga', mk());
    renderer.setDecodedTexture('grp', 'layer.tga', mk());
    renderer.setDecodedTexture('grp', 'cg.tga', mk());
    renderer.setDecodedTexture('grp', 'mask.bmp', mk());

    // Capture allocated GL texture IDs (order of setDecodedTexture).
    const firstStats = renderer.getMemoryStats();
    expect(firstStats.budgetBytes).toBe(IOS_TEXTURE_BUDGET_BYTES);
    expect(firstStats.textureCount).toBe(5);

    mock.boundUnit0TexturesOnDraw.length = 0;
    await renderer.setStage(
      makeStage({
        serial: 1,
        bg: 'bg.tga',
        sprites: [makeSprite({ order: 1, image: 'sp.tga' })],
        layers: [makeLayer({ slot: 0, image: 'layer.tga' })],
        cg: 'cg.tga',
        weather: 4,
      }),
    );

    // Strictly ascending texture IDs match bg -> sp -> layer -> cg draw order.
    expect(mock.boundUnit0TexturesOnDraw).toHaveLength(4);
    expect(mock.boundUnit0TexturesOnDraw[0]!).toBeLessThan(mock.boundUnit0TexturesOnDraw[1]!);
    expect(mock.boundUnit0TexturesOnDraw[1]!).toBeLessThan(mock.boundUnit0TexturesOnDraw[2]!);
    expect(mock.boundUnit0TexturesOnDraw[2]!).toBeLessThan(mock.boundUnit0TexturesOnDraw[3]!);

    // MASK transition starts when serial changes with duration > 0.
    now = 2000;
    await renderer.setStage(
      makeStage({
        serial: 2,
        bg: 'bg.tga',
        weather: 4,
        transition: { kind: 'MASK', durationMs: 500, mask: 'mask.bmp', reverse: false, flipX: false, flipY: false },
      }),
    );
    expect(renderer.isTransitioning).toBe(true);
    renderer.renderFrame(2250);
    expect(renderer.isTransitioning).toBe(true);
    // Snow POINTS draw occurred because weather != null.
    expect(mock.drawModes).toContain(0x0000);
    renderer.renderFrame(2500);
    expect(renderer.isTransitioning).toBe(false);

    // YUV420p SD 704x480 SAR 40:33 letterbox & padded stride handling.
    renderer.renderMovieFrame({
      width: 704,
      height: 480,
      sarNum: 40,
      sarDen: 33,
      ptsMs: 0,
      yStride: 768,
      uvStride: 384,
      y: new Uint8Array(768 * 480),
      u: new Uint8Array(384 * 240),
      v: new Uint8Array(384 * 240),
    });
    expect(mock.unpackRowLengths).toContain(768);
    expect(mock.unpackRowLengths).toContain(384);
    expect(mock.unpackRowLengths.at(-1)).toBe(0);
    renderer.renderFrame(2600);
    const expectedRect = computeLetterboxRect(1280, 720, (704 * 40) / 33, 480);
    expect(mock.lastViewport[2]).toBe(Math.round(expectedRect.width));
    renderer.clearMovieFrame();

    // iOS visibility trim works without error.
    renderer.onVisibilityChange(true);
    renderer.trimMemory(0);
    expect(renderer.getMemoryStats().textureCount).toBe(0);
    expect(BACKGROUND_TRIM_BYTES).toBe(24 * 1024 * 1024);

    renderer.detach();
  });
});

describe('GlyphAtlasText', () => {
  it('maps 7655 cells including 0x??7F and computes balancedCap', () => {
    expect(MAPPED_GLYPH_CELLS).toBe(7655);
    expect(fontCellOf(0x20)).toBe(0);
    expect(fontCellOf(0x41)).toBe(0x41 - 0x20);
    expect(fontCellOf(0x889f)).toBe(748);
    expect(fontCellOf(0x817f)).toBeGreaterThanOrEqual(0); // 0x??7F supported
    expect(fontCellOf(0xb1)).toBeGreaterThan(0); // half-width kana
    expect(fontCellOf(0x01)).toBe(-1);
    expect(balancedCap(51, 12)).toBe(11);
  });

  it('lays out kinsoku backoff, hanging punctuation, ruby collision packing, and outline-before-body quads', async () => {
    const renderer = new GlyphAtlasText({
      mapCnCell: (c) => c + 1,
    });
    const rich: RichText = {
      items: [
        { kind: 'run', codes: new Int32Array([0x82a0, 0x82a2, 0x8142]), size: 0, style: '' }, // あい。
        { kind: 'pageBreak' },
        { kind: 'newline' },
        {
          kind: 'ruby',
          base: new Int32Array([0x889f]),
          reading: new Int32Array([0x82a0, 0x82a2, 0x82a4]),
          size: 0,
          auto: true,
        },
      ],
      isEmpty: false,
      baseCodes: () => new Int32Array([0x82a0, 0x82a2, 0x8142, 0x889f]),
    };

    // Max width = 40 fits 2 full-width glyphs (size 20); `。` hangs on line 0.
    const layout = renderer.layout(rich, 'JP', 40, 20);
    expect(layout.lineCount).toBe(2);
    expect(layout.glyphs[0]!.top).toBe(layout.glyphs[2]!.top); // `。` hung on first line
    expect(layout.pageBreaks).toEqual([3]);
    expect(layout.autoRubyGroupForGlyph(3)).toBe(3);
    expect(layout.autoRubyGroupForGlyph(0)).toBe(-1);
    // Rubies stay clamped within [0, maxWidth].
    const lastRuby = layout.rubies.at(-1)!;
    expect(lastRuby.x + lastRuby.size).toBeLessThanOrEqual(40 + 1e-3);

    // Load synthetic 80x1 cell atlas (80*4 x 4 = 320x4) with body + outline.
    const mkIndexedTga = (alpha: number) => {
      const w = 320;
      const h = 4;
      const pal = new Uint8Array([255, 255, 255, alpha]);
      const out = new Uint8Array(18 + 4 + w * h);
      out[1] = 1;
      out[2] = 1;
      out[5] = 1;
      out[7] = 32;
      out[12] = w & 0xff;
      out[13] = (w >> 8) & 0xff;
      out[14] = h;
      out[16] = 8;
      out[17] = 0x20;
      out.set(pal, 18);
      return out;
    };
    const loader = new GlyphAtlasText({
      loadAtlasFile: async (_dir, name) => {
        if (name === BODY_ATLAS) return mkIndexedTga(255);
        if (name === OUTLINE_ATLAS) return mkIndexedTga(200);
        return null;
      },
    });
    await loader.preload('JP');
    expect(loader.isAtlasAvailable('JP')).toBe(true);
    const asciiRich: RichText = {
      items: [{ kind: 'run', codes: new Int32Array([0x41, 0x20, 0x42]), size: 0, style: '' }],
      isEmpty: false,
      baseCodes: () => new Int32Array([0x41, 0x20, 0x42]),
    };
    const asciiLayout = loader.layout(asciiRich, 'JP', 200, 20);
    const plan = loader.buildDrawPlan(asciiLayout, 'JP', 10, 20, { color: '#ffffff' });
    // Space is skipped; 2 outline quads and 2 body quads.
    expect(plan.outlineQuads).toHaveLength(2);
    expect(plan.bodyQuads).toHaveLength(2);
    expect(plan.fallbackDraws).toHaveLength(0);
    loader.dispose();
  });

  it('does not cache transient texture/LUT errors in missingAssets/missingLuts, resets transition on context restore, and pins during Promise.all', async () => {
    const mock = createMockWebGl2();
    const mkTga1x1 = () => {
      const out = new Uint8Array(18 + 4);
      out[2] = 2;
      out[12] = 1;
      out[14] = 1;
      out[16] = 32;
      out[17] = 0x20;
      out.set([255, 255, 255, 255], 18);
      return out;
    };
    const mkLut256 = () => new Uint8Array(256).map((_, i) => i);

    let flakyTexCalls = 0;
    let flakyLutCalls = 0;
    let missingCalls = 0;
    const listeners = new Map<string, (ev: Event) => void>();
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const origAdd = canvas.addEventListener.bind(canvas);
    canvas.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject) => {
      if (typeof fn === 'function') listeners.set(type, fn);
      origAdd(type, fn);
    }) as typeof canvas.addEventListener;

    // Tiny budget = 4 bytes (only 1 1x1 texture fits unpinned!) to verify pinning during Promise.all.
    const renderer = new WebGlStageRenderer({
      budgetBytes: 4,
      getContext: () => mock.gl,
      assets: {
        async read(_dir, name) {
          if (name === 'absent.tga') {
            missingCalls++;
            return null;
          }
          if (name === 'flaky.tga') {
            flakyTexCalls++;
            if (flakyTexCalls === 1) throw new Error('transient IO error');
            return mkTga1x1();
          }
          if (name === 'flaky.amp') {
            flakyLutCalls++;
            if (flakyLutCalls === 1) throw new Error('transient LUT error');
            return mkLut256();
          }
          return mkTga1x1();
        },
      },
    });
    renderer.attach(canvas);

    // 1) Transient errors are NOT cached; raw === null IS cached.
    await renderer.setStage(makeStage({ serial: 1, bg: 'flaky.tga', lut: 'flaky.amp', cg: 'absent.tga' }));
    expect(flakyTexCalls).toBe(1);
    expect(flakyLutCalls).toBe(1);
    expect(missingCalls).toBe(1);

    await renderer.setStage(makeStage({ serial: 2, bg: 'flaky.tga', lut: 'flaky.amp', cg: 'absent.tga' }));
    expect(flakyTexCalls).toBe(2); // retried!
    expect(flakyLutCalls).toBe(2); // retried!
    expect(missingCalls).toBe(1); // stayed cached as missing!

    // 2) Concurrent load of bg + sp under 4-byte budget pins both before Promise.all so neither is deleted mid-draw.
    mock.deletedTextures.length = 0;
    mock.boundUnit0TexturesOnDraw.length = 0;
    await renderer.setStage(
      makeStage({
        serial: 3,
        bg: 'a.tga',
        sprites: [makeSprite({ order: 1, image: 'b.tga' })],
      }),
    );
    expect(mock.boundUnit0TexturesOnDraw).toHaveLength(2);
    for (const drawnId of mock.boundUnit0TexturesOnDraw) {
      expect(mock.deletedTextures).not.toContain(drawnId);
    }

    // 3) Context restore clears running MASK transition & stale mask pin.
    await renderer.setStage(
      makeStage({
        serial: 4,
        bg: 'a.tga',
        transition: { kind: 'MASK', durationMs: 500, mask: 'm.tga', reverse: false, flipX: false, flipY: false },
      }),
    );
    expect(renderer.isTransitioning).toBe(true);
    listeners.get('webglcontextlost')?.({ preventDefault() {} } as Event);
    listeners.get('webglcontextrestored')?.({} as Event);
    expect(renderer.isTransitioning).toBe(false);

    renderer.detach();
  });
});
