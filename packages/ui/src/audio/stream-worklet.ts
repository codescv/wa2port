import workletDirectUrl from './stream-worklet-processor.js?url';
import workletSourceCode from './stream-worklet-processor.js?raw';

export const WORKLET_PROCESSOR_NAME = 'wa2-pcm-ring-processor';
/** Raw JS source of `wa2-pcm-ring-processor` (for Blob URL fallback and unit tests). */
export const WORKLET_PROCESSOR_SOURCE = workletSourceCode;
/** Default ring buffer duration (`~1.5 s` ≈ `576 KB` at 48 kHz stereo Float32). */
export const DEFAULT_RING_SECONDS = 1.5;
/** Decode chunk granularity sent to each `AudioWorklet` ring buffer. */
export const STREAM_CHUNK_FRAMES = 4096;

/**
 * Pure-TS interleaved Float32 PCM ring buffer mirroring `stream-worklet-processor.js`
 * (used for unit tests and non-worklet fallback sinks).
 */
export class PcmRingBuffer {
  readonly channels: number;
  readonly capacityFrames: number;
  readonly byteLength: number;
  private readonly data: Float32Array;
  private readIdx = 0;
  private writeIdx = 0;
  private available = 0;

  constructor(channels: number, capacityFrames: number) {
    this.channels = Math.max(1, Math.floor(channels));
    this.capacityFrames = Math.max(1, Math.floor(capacityFrames));
    this.data = new Float32Array(this.capacityFrames * this.channels);
    this.byteLength = this.data.byteLength;
  }

  get availableFrames(): number {
    return this.available;
  }

  get freeFrames(): number {
    return this.capacityFrames - this.available;
  }

  write(interleaved: Float32Array): number {
    const ch = this.channels;
    const incoming = Math.floor(interleaved.length / ch);
    const toWrite = Math.min(incoming, this.freeFrames);
    if (toWrite <= 0) return 0;
    const first = Math.min(toWrite, this.capacityFrames - this.writeIdx);
    this.data.set(interleaved.subarray(0, first * ch), this.writeIdx * ch);
    const second = toWrite - first;
    if (second > 0) {
      this.data.set(interleaved.subarray(first * ch, (first + second) * ch), 0);
    }
    this.writeIdx = (this.writeIdx + toWrite) % this.capacityFrames;
    this.available += toWrite;
    return toWrite;
  }

  readPlanar(outputs: readonly Float32Array[]): number {
    if (outputs.length === 0) return 0;
    const frames = outputs[0]!.length;
    const take = Math.min(frames, this.available);
    const ch = this.channels;
    let r = this.readIdx;
    for (let f = 0; f < take; f++) {
      const base = r * ch;
      for (let c = 0; c < outputs.length; c++) {
        outputs[c]![f] = this.data[base + (c < ch ? c : ch - 1)]!;
      }
      r++;
      if (r === this.capacityFrames) r = 0;
    }
    this.readIdx = r;
    this.available -= take;
    if (take < frames) {
      for (let c = 0; c < outputs.length; c++) outputs[c]!.fill(0, take);
    }
    return take;
  }

  clear(): void {
    this.readIdx = 0;
    this.writeIdx = 0;
    this.available = 0;
  }
}

export interface AudioWorkletHostLike {
  readonly audioWorklet?: {
    addModule(moduleURL: string): Promise<void>;
  };
}

export type WorkletLoadMode = 'direct' | 'blob-fallback';

const loadedContexts = new WeakMap<object, Promise<WorkletLoadMode>>();

/**
 * Registers `wa2-pcm-ring-processor` on `ctx` once, loading the direct module URL first
 * and falling back to a `Blob` URL (matching the M0 spike pattern for custom schemes).
 */
export function loadStreamWorkletModule(
  ctx: AudioWorkletHostLike,
  options: { readonly directUrl?: string; readonly sourceCode?: string } = {},
): Promise<WorkletLoadMode> {
  const existing = loadedContexts.get(ctx);
  if (existing) return existing;

  const task = (async (): Promise<WorkletLoadMode> => {
    if (!ctx.audioWorklet) {
      throw new Error('AudioWorklet is unavailable on this AudioContext');
    }
    const rawUrl = options.directUrl ?? workletDirectUrl;
    const resolvedUrl =
      typeof window !== 'undefined' && window.location?.href
        ? new URL(rawUrl, window.location.href).href
        : rawUrl;
    try {
      await ctx.audioWorklet.addModule(resolvedUrl);
      return 'direct';
    } catch {
      const blob = new Blob([options.sourceCode ?? workletSourceCode], { type: 'text/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      try {
        await ctx.audioWorklet.addModule(blobUrl);
        return 'blob-fallback';
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }
  })();

  task.catch(() => {
    loadedContexts.delete(ctx);
  });
  loadedContexts.set(ctx, task);
  return task;
}
