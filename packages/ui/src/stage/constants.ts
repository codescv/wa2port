import type { BmpLayer, SpriteState } from '@wa2port/engine';

/** Logical WA2 stage resolution (all coordinates are in this space). */
export const STAGE_WIDTH = 1280;
export const STAGE_HEIGHT = 720;

/** Maximum number of standing sprites drawn (`StageComposer.MAX_SPRITES`). */
export const MAX_SPRITES = 8;

/** `WA2.exe` .rdata 0x4be0bc: sprite position index -> x offset (px from stage center). */
export const SPRITE_POSITION_X: readonly number[] = [
  -288, 0, 288, -384, 384, -480, 480, -480, -160, 160, 480,
];

/** `FB(..., 128, 128, 128)`: neutral stage tint (no color change). */
export const NEUTRAL_TINT = 0x808080;

/** Pattern dissolve softness (`StageView.MASK_SOFTNESS`). */
export const MASK_SOFTNESS = 0.25;

/** Maximum screen shake amplitude in stage pixels (`StageView.MAX_SHAKE_PX`). */
export const MAX_SHAKE_PX = 24;

/** Snow particle count (`StageView.SNOW_FLAKES`). */
export const SNOW_FLAKES = 160;

/** Save-slot thumbnail dimensions & JPEG quality (`SaveStore.kt:187-196`). */
export const THUMB_WIDTH = 320;
export const THUMB_HEIGHT = 180;
export const THUMB_JPEG_QUALITY = 0.8;

/** GPU texture cache ceilings (`MIGRATION_PLAN.md` §(e.2)). */
export const DEFAULT_TEXTURE_BUDGET_BYTES = 128 * 1024 * 1024; // 128 MB
export const IOS_TEXTURE_BUDGET_BYTES = 96 * 1024 * 1024; // 96 MB
export const BACKGROUND_TRIM_BYTES = 24 * 1024 * 1024; // 24 MB

export interface StageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TintMulAdd {
  readonly mul: readonly [number, number, number];
  readonly add: readonly [number, number, number];
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Center x on the 1280-wide stage (`SpriteState.centerX`). */
export function spriteCenterX(position: number): number {
  const offset = position >= 0 && position < SPRITE_POSITION_X.length ? SPRITE_POSITION_X[position]! : 0;
  return STAGE_WIDTH / 2 + offset;
}

/** Exact `StageComposer.kt:39` sprite selection: `sortedBy { it.order }.takeLast(8)`. */
export function selectSprites(sprites: readonly SpriteState[]): SpriteState[] {
  if (sprites.length === 0) return [];
  const sorted = [...sprites].sort((a, b) => a.order - b.order);
  return sorted.length > MAX_SPRITES ? sorted.slice(sorted.length - MAX_SPRITES) : sorted;
}

/** Exact `StageComposer.kt:40` layer selection: `filter { visible && alpha > 0 }.sortedWith(layer, slot)`. */
export function selectLayers(layers: readonly BmpLayer[]): BmpLayer[] {
  return layers
    .filter((l) => l.visible && l.alpha > 0)
    .sort((a, b) => (a.layer !== b.layer ? a.layer - b.layer : a.slot - b.slot));
}

/** Exact `StageComposer.drawFull`: native size at origin, centered when smaller than the stage. */
export function computeFullDrawRect(imgWidth: number, imgHeight: number): StageRect {
  return {
    x: imgWidth < STAGE_WIDTH ? (STAGE_WIDTH - imgWidth) / 2 : 0,
    y: imgHeight < STAGE_HEIGHT ? (STAGE_HEIGHT - imgHeight) / 2 : 0,
    width: imgWidth,
    height: imgHeight,
  };
}

/** Exact `StageComposer.kt:59-64` sprite rect: bottom-aligned, centered at `centerX`, scale in 1/256. */
export function computeSpriteDrawRect(sprite: SpriteState, imgWidth: number, imgHeight: number): StageRect {
  const s = Math.max(1, sprite.scale) / 256;
  const width = imgWidth * s;
  const height = imgHeight * s;
  return {
    x: spriteCenterX(sprite.position) - width / 2,
    y: STAGE_HEIGHT - height,
    width,
    height,
  };
}

/**
 * Exact `StageView.kt:320-324` `FB`/`F` brightness formula per channel `v ∈ [0..255]`:
 * `mul = min(1, 2*v/255)`, `add = clamp((2*v - 256)/255, 0, 1)`.
 */
export function computeTintMulAdd(tint: number): TintMulAdd {
  const r = (tint >>> 16) & 0xff;
  const g = (tint >>> 8) & 0xff;
  const b = tint & 0xff;
  return {
    mul: [Math.min(1, (2 * r) / 255), Math.min(1, (2 * g) / 255), Math.min(1, (2 * b) / 255)],
    add: [
      clamp((2 * r - 256) / 255, 0, 1),
      clamp((2 * g - 256) / 255, 0, 1),
      clamp((2 * b - 256) / 255, 0, 1),
    ],
  };
}

/** Per-channel RGB lerp matching `StageView.lerpRgb`. */
export function lerpRgb(a: number, b: number, p: number): number {
  const t = clamp(p, 0, 1);
  let out = 0;
  for (const shift of [16, 8, 0] as const) {
    const x = (a >>> shift) & 0xff;
    const y = (b >>> shift) & 0xff;
    out |= (Math.trunc(x + (y - x) * t) & 0xff) << shift;
  }
  return out >>> 0;
}

/**
 * Exact `StageView.maskAlphaMatrix` (`StageView.kt:341-347, 448`) dissolve ramp:
 * - normal (dark-first): `clamp((p * (1 + s) - grey) / s, 0, 1)`
 * - reverse (bright-first): `clamp((grey - 1 + p * (1 + s)) / s, 0, 1)`
 */
export function computeMaskAlpha(
  progress: number,
  grey: number,
  reverse: boolean,
  softness = MASK_SOFTNESS,
): number {
  const p = clamp(progress, 0, 1);
  const g = clamp(grey, 0, 1);
  const raw = reverse
    ? (g - 1 + p * (1 + softness)) / softness
    : (p * (1 + softness) - g) / softness;
  return clamp(raw, 0, 1);
}

/** Deterministic screen shake offset in stage pixels (`StageView.kt:234-239`). */
export function computeShakeOffset(shake: number, nowMs: number): { x: number; y: number } {
  if (shake === 0) return { x: 0, y: 0 };
  const amp = Math.min(Math.abs(shake), MAX_SHAKE_PX);
  const t = nowMs / 1000;
  return {
    x: Math.sin(t * 2 * Math.PI * 23) * amp,
    y: Math.sin(t * 2 * Math.PI * 17 + 1.3) * amp * 0.6,
  };
}

/** Computes centered aspect-preserving letterbox rect inside `(viewW, viewH)`. */
export function computeLetterboxRect(
  viewW: number,
  viewH: number,
  srcW = STAGE_WIDTH,
  srcH = STAGE_HEIGHT,
): StageRect {
  if (viewW <= 0 || viewH <= 0 || srcW <= 0 || srcH <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const scale = Math.min(viewW / srcW, viewH / srcH);
  const width = srcW * scale;
  const height = srcH * scale;
  return {
    x: (viewW - width) / 2,
    y: (viewH - height) / 2,
    width,
    height,
  };
}

/** Normalizes asset lookup keys matching `AssetImageCache.kt:153-155`. */
export function normalizeAssetName(name: string): string {
  return name.includes('.') ? name : `${name}.tga`;
}

export function assetCacheKey(dir: string, name: string): string {
  return `${dir.toLowerCase()}/${normalizeAssetName(name).toLowerCase()}`;
}
