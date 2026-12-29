import { DEFAULT_TEXTURE_BUDGET_BYTES, IOS_TEXTURE_BUDGET_BYTES } from './constants.js';

export interface ByteLruEntry<V> {
  readonly value: V;
  readonly bytes: number;
}

export type ByteLruEvictCallback<K, V> = (key: K, value: V, bytes: number) => void;

export interface ByteLruStats {
  readonly bytes: number;
  readonly budgetBytes: number;
  readonly count: number;
  readonly pinnedCount: number;
}

/**
 * Byte-budgeted LRU cache supporting pinned keys (so active textures are never evicted
 * mid-frame). Shared by the WebGL2 GPU texture cache and the WebAudio PCM cache.
 */
export class ByteLruCache<K, V> {
  private readonly map = new Map<K, ByteLruEntry<V>>();
  private readonly pinned = new Map<K, number>();
  private usedBytes = 0;
  private maxBytes: number;

  constructor(
    budgetBytes: number,
    private readonly onEvict?: ByteLruEvictCallback<K, V>,
  ) {
    this.maxBytes = Math.max(0, Math.floor(budgetBytes));
  }

  get budgetBytes(): number {
    return this.maxBytes;
  }

  set budgetBytes(next: number) {
    this.maxBytes = Math.max(0, Math.floor(next));
    this.evictToBudget(this.maxBytes);
  }

  get bytes(): number {
    return this.usedBytes;
  }

  get size(): number {
    return this.map.size;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  peek(key: K): V | undefined {
    return this.map.get(key)?.value;
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, bytes: number): void {
    const size = Math.max(0, Math.floor(bytes));
    const existing = this.map.get(key);
    if (existing) {
      this.usedBytes -= existing.bytes;
      this.map.delete(key);
      if (existing.value !== value) {
        this.onEvict?.(key, existing.value, existing.bytes);
      }
    }
    this.map.set(key, { value, bytes: size });
    this.usedBytes += size;
    this.evictToBudget(this.maxBytes);
  }

  delete(key: K): boolean {
    const existing = this.map.get(key);
    if (!existing) return false;
    this.map.delete(key);
    this.usedBytes -= existing.bytes;
    this.onEvict?.(key, existing.value, existing.bytes);
    return true;
  }

  pin(key: K): void {
    this.pinned.set(key, (this.pinned.get(key) ?? 0) + 1);
  }

  unpin(key: K): void {
    const count = this.pinned.get(key);
    if (!count) return;
    if (count <= 1) {
      this.pinned.delete(key);
    } else {
      this.pinned.set(key, count - 1);
    }
  }

  isPinned(key: K): boolean {
    return (this.pinned.get(key) ?? 0) > 0;
  }

  /** Evicts unpinned least-recently-used entries until `bytes <= targetBytes`. */
  trimTo(targetBytes: number): number {
    return this.evictToBudget(Math.max(0, Math.floor(targetBytes)));
  }

  /** Drops all entries (including pinned) and invokes `onEvict` for each. */
  clear(): void {
    for (const [key, entry] of this.map.entries()) {
      this.onEvict?.(key, entry.value, entry.bytes);
    }
    this.map.clear();
    this.pinned.clear();
    this.usedBytes = 0;
  }

  getStats(): ByteLruStats {
    return {
      bytes: this.usedBytes,
      budgetBytes: this.maxBytes,
      count: this.map.size,
      pinnedCount: this.pinned.size,
    };
  }

  private evictToBudget(limit: number): number {
    let evicted = 0;
    if (this.usedBytes <= limit) return 0;
    for (const [key, entry] of Array.from(this.map.entries())) {
      if (this.usedBytes <= limit) break;
      if (this.isPinned(key)) continue;
      this.map.delete(key);
      this.usedBytes -= entry.bytes;
      evicted++;
      this.onEvict?.(key, entry.value, entry.bytes);
    }
    return evicted;
  }
}

export interface GpuTextureRecord {
  readonly texture: WebGLTexture;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

/**
 * Resolves the effective GPU texture LRU budget (`<= 128 MB` default, `<= 96 MB` iOS cap).
 */
export function resolveTextureBudgetBytes(isIos: boolean, requestedBytes?: number): number {
  const hardCap = isIos ? IOS_TEXTURE_BUDGET_BYTES : DEFAULT_TEXTURE_BUDGET_BYTES;
  if (requestedBytes === undefined) return hardCap;
  return Math.max(0, Math.min(hardCap, Math.floor(requestedBytes)));
}

export function createTextureLru(
  isIos: boolean,
  onEvict: ByteLruEvictCallback<string, GpuTextureRecord>,
  requestedBytes?: number,
): ByteLruCache<string, GpuTextureRecord> {
  return new ByteLruCache<string, GpuTextureRecord>(
    resolveTextureBudgetBytes(isIos, requestedBytes),
    onEvict,
  );
}
