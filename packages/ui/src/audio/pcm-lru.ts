import { ByteLruCache } from '../stage/texture-lru.js';

/** Clips `<= 10 s` decode to `AudioBufferSourceNode` and live in `PcmLruCache`. */
export const SHORT_CLIP_MAX_SEC = 10;

/** Short-clip decoded PCM cache ceiling (`32 MB`, `MIGRATION_PLAN.md` §(e.2)/(e.3)). */
export const PCM_LRU_BUDGET_BYTES = 32 * 1024 * 1024;

/** Combined audio memory ceiling (`48 MB` = `32 MB` PCM LRU + `16 MB` stream rings/scratch). */
export const AUDIO_TOTAL_BUDGET_BYTES = 48 * 1024 * 1024;

/** Stream ring-buffer + decode-scratch budget (`16 MB`). */
export const STREAM_RING_BUDGET_BYTES = AUDIO_TOTAL_BUDGET_BYTES - PCM_LRU_BUDGET_BYTES;

/** Per-channel SE ID for overlapping one-shots (`StageState.kt:169`). */
export const SE_ONESHOT_CHANNEL = 8;

export interface CachedPcmClip<TBuffer = unknown> {
  readonly sampleRate: number;
  readonly channels: number;
  readonly lengthFrames: number;
  readonly durationSec: number;
  /** Pre-built decoded `AudioBuffer` cached directly to avoid per-play de-interleaving. */
  readonly audioBuffer?: TBuffer;
  /** Optional interleaved PCM fallback when constructed without an `AudioContext`. */
  readonly pcmInterleavedF32?: Float32Array;
  readonly byteLength: number;
}

/**
 * Byte-bounded LRU cache for short (`<= 10 s`) decoded PCM clips, strictly capped at `<= 32 MB`.
 */
export class PcmLruCache {
  private readonly lru: ByteLruCache<string, CachedPcmClip>;

  constructor(budgetBytes = PCM_LRU_BUDGET_BYTES) {
    const capped = Math.max(0, Math.min(PCM_LRU_BUDGET_BYTES, Math.floor(budgetBytes)));
    this.lru = new ByteLruCache<string, CachedPcmClip>(capped);
  }

  get bytes(): number {
    return this.lru.bytes;
  }

  get budgetBytes(): number {
    return this.lru.budgetBytes;
  }

  get size(): number {
    return this.lru.size;
  }

  get(key: string): CachedPcmClip | undefined {
    return this.lru.get(key);
  }

  /**
   * Stores a decoded clip if its duration is `<= 10 s` and its byte size fits in `budgetBytes`.
   * Returns `true` if cached, `false` if skipped.
   */
  set(key: string, clip: CachedPcmClip): boolean {
    if (clip.durationSec > SHORT_CLIP_MAX_SEC) return false;
    if (clip.byteLength > this.lru.budgetBytes) return false;
    this.lru.set(key, clip, clip.byteLength);
    return true;
  }

  delete(key: string): boolean {
    return this.lru.delete(key);
  }

  clear(): void {
    this.lru.clear();
  }
}
