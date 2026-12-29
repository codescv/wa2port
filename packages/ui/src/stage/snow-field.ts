import { SNOW_FLAKES, STAGE_HEIGHT, STAGE_WIDTH } from './constants.js';

/** Deterministic Mulberry32 PRNG (seeded with 2012 matching `StageView.SnowField`). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 160-flake parallax snow particle system in `1280x720` stage coordinates (`StageView.SnowField`).
 * Active whenever `StageState.weather !== null`.
 */
export class SnowField {
  readonly count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly radius: Float32Array;
  readonly vy: Float32Array;
  readonly phase: Float32Array;
  /** Packed interleaved vertex attributes `[x, y, radius, alpha]` for a single `gl.POINTS` draw. */
  readonly packed: Float32Array;

  private readonly rand: () => number;
  private timeSec = 0;

  constructor(count = SNOW_FLAKES, seed = 2012) {
    this.count = Math.max(0, Math.floor(count));
    this.x = new Float32Array(this.count);
    this.y = new Float32Array(this.count);
    this.radius = new Float32Array(this.count);
    this.vy = new Float32Array(this.count);
    this.phase = new Float32Array(this.count);
    this.packed = new Float32Array(this.count * 4);
    this.rand = mulberry32(seed);
    for (let i = 0; i < this.count; i++) {
      this.spawn(i, this.rand() * STAGE_HEIGHT);
    }
    this.syncPacked();
  }

  step(dtMs: number): void {
    const dt = Math.max(0, Math.min(100, dtMs)) / 1000;
    this.timeSec += dt;
    for (let i = 0; i < this.count; i++) {
      const nextY = this.y[i]! + this.vy[i]! * dt;
      this.y[i] = nextY;
      this.x[i] = this.x[i]! + Math.sin(this.timeSec * 0.9 + this.phase[i]!) * 12 * dt;
      if (nextY > STAGE_HEIGHT + 8) {
        this.spawn(i, -8);
      }
    }
    this.syncPacked();
  }

  private spawn(i: number, startY: number): void {
    this.x[i] = this.rand() * STAGE_WIDTH;
    this.y[i] = startY;
    const r = 1.5 + this.rand() * 3.5;
    this.radius[i] = r;
    this.vy[i] = 30 + r * 18 + this.rand() * 20; // larger flakes fall faster (parallax)
    this.phase[i] = this.rand() * 6.28;
  }

  private syncPacked(): void {
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      const r = this.radius[i]!;
      this.packed[o] = this.x[i]!;
      this.packed[o + 1] = this.y[i]!;
      this.packed[o + 2] = r;
      this.packed[o + 3] = Math.min(235, Math.trunc(110 + r * 25)) / 255;
    }
  }
}
