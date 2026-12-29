import { AsfDemuxer, type AsyncRangeReader } from './asf/asf-demuxer.js';
import { findMidFileKeyframePacket } from './asf/asf-header.js';
import { type Wa2MovieEmscriptenModule, WasmVideoDecoder } from './movie-wasm-module.js';

/** Default frame count for the one-time `AUTO` HD decode benchmark. */
export const AUTO_BENCHMARK_DEFAULT_FRAMES = 30;
/** Choose SD twin when `avgMs > 25 || p95Ms > 33`. */
export const AUTO_BENCHMARK_AVG_THRESHOLD_MS = 25;
export const AUTO_BENCHMARK_P95_THRESHOLD_MS = 33;

export interface MovieBenchmarkResult {
  readonly framesDecoded: number;
  readonly startPacketIndex: number;
  readonly avgMs: number;
  readonly p95Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly frameTimesMs: readonly number[];
  readonly recommendSd: boolean;
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx]!;
}

/**
 * Runs a one-time off-screen HD video decode benchmark starting at a mid-file
 * keyframe located via the ASF Simple Index Object (avoiding cheap opening
 * black/fade frames).
 */
export async function runMovieBenchmark(
  reader: AsyncRangeReader,
  mod: Wa2MovieEmscriptenModule,
  maxFrames = AUTO_BENCHMARK_DEFAULT_FRAMES,
  options?: {
    readonly includePlaneCopy?: boolean;
    readonly warmupFrames?: number;
    readonly now?: () => number;
  },
): Promise<MovieBenchmarkResult> {
  const targetFrames = Math.max(1, Math.trunc(maxFrames));
  const includeCopy = options?.includePlaneCopy ?? true;
  // Decode a small warmup window (default 8 frames when measuring >= 20) so
  // baseline-to-optimizing WASM JIT tier-up does not skew the 30-frame p95.
  const warmupTarget =
    options?.warmupFrames !== undefined ? Math.max(0, options.warmupFrames) : targetFrames >= 20 ? 8 : 0;
  const now = options?.now ?? (() => performance.now());

  const demuxer = await AsfDemuxer.open(reader);
  const video = demuxer.header.video;
  if (!video) {
    throw new Error('ASF movie contains no video stream');
  }

  const startPacketIndex = findMidFileKeyframePacket(
    demuxer.simpleIndex,
    demuxer.dataPacketCount,
  );
  demuxer.seekToPacket(startPacketIndex);

  const decoder = new WasmVideoDecoder(
    mod,
    video.codecTag,
    video.width,
    video.height,
    video.extradata,
  );

  const times: number[] = [];
  let sawKeyframe = false;
  let warmed = 0;

  try {
    while (times.length < targetFrames) {
      const pkt = await demuxer.nextPacket();
      if (!pkt) break;
      if (pkt.kind !== 'video') continue;
      if (!sawKeyframe) {
        if (!pkt.isKeyframe) continue;
        sawKeyframe = true;
      }

      const t0 = now();
      const sr = decoder.send(pkt.data, pkt.ptsMs, pkt.isKeyframe);
      if (sr < 0) continue;
      let rr = decoder.receiveRaw();
      while (rr === 1) {
        if (includeCopy) {
          decoder.copyCurrentFrame(pkt.ptsMs);
        }
        const dt = now() - t0;
        if (warmed < warmupTarget) {
          warmed++;
        } else {
          times.push(dt);
          if (times.length >= targetFrames) break;
        }
        rr = decoder.receiveRaw();
      }
    }

    // Drain any buffered frame if we hit EOF early.
    if (times.length < targetFrames) {
      const t0 = now();
      decoder.send(null, 0, false);
      let rr = decoder.receiveRaw();
      while (rr === 1 && times.length < targetFrames) {
        if (includeCopy) decoder.copyCurrentFrame(0);
        times.push(now() - t0);
        rr = decoder.receiveRaw();
      }
    }
  } finally {
    decoder.close();
  }

  if (times.length === 0) {
    return {
      framesDecoded: 0,
      startPacketIndex,
      avgMs: 0,
      p95Ms: 0,
      minMs: 0,
      maxMs: 0,
      frameTimesMs: [],
      recommendSd: true,
    };
  }

  const sorted = [...times].sort((a, b) => a - b);
  const sum = times.reduce((acc, v) => acc + v, 0);
  const avgMs = sum / times.length;
  const p95Ms = percentile(sorted, 0.95);
  return {
    framesDecoded: times.length,
    startPacketIndex,
    avgMs,
    p95Ms,
    minMs: sorted[0]!,
    maxMs: sorted[sorted.length - 1]!,
    frameTimesMs: times,
    recommendSd:
      avgMs > AUTO_BENCHMARK_AVG_THRESHOLD_MS || p95Ms > AUTO_BENCHMARK_P95_THRESHOLD_MS,
  };
}
