import {
  ASF_PREFETCH_WINDOW_BYTES,
  AsfDemuxer,
  type AsfPacket,
  type AsyncRangeReader,
} from './asf/asf-demuxer.js';
import { runMovieBenchmark } from './movie-benchmark.js';
import {
  type DecodedAudioFrame,
  type DecodedYuvFrame,
  type Wa2MovieEmscriptenModule,
  WasmAudioDecoder,
  WasmVideoDecoder,
} from './movie-wasm-module.js';
import type { MovieWorkerMessage, Yuv420Frame } from './protocol.js';

/** Lag threshold (ms) above which video decodes-and-discards without copying YUV planes. */
export const VIDEO_DECODE_DISCARD_LAG_MS = 100;
/** Lag threshold (ms) above which video flushes and skips ahead to the next keyframe. */
export const VIDEO_CATCHUP_LAG_MS = 1000;
/** Minimum video frames emitted before lag-triggered skip/discard is allowed (cold-start guard). */
export const VIDEO_KEYFRAME_SKIP_MIN_FRAMES = 5;
/** Maximum frames decoded-and-discarded inside a single `pull()` call. */
export const MAX_DISCARD_PER_PULL = 6;
/** Audio read-ahead horizon (ms) kept ahead of target/emitted video PTS. */
export const AUDIO_READAHEAD_MS = 1200;
/** Hard byte cap (16 MiB) on queued compressed video packets while draining audio. */
export const MAX_VIDEO_QUEUE_BYTES = 16 * 1024 * 1024;
/** Headroom reserved below `MAX_VIDEO_QUEUE_BYTES` so the next demuxed packet stays <= cap. */
const VIDEO_QUEUE_BYTE_HEADROOM = 512 * 1024;
/** PTS-span cap (ms) on queued compressed video packets while draining audio (> 3000 ms preroll + 1200 ms readahead). */
export const MAX_VIDEO_QUEUE_SPAN_MS = 6000;
/** Audio headroom threshold (s) below which the controller prefers `pullAudio` when unstalled. */
export const AUDIO_PULL_HEADROOM_THRESHOLD_SEC = 0.8;

const MAX_EMPTY_AUDIO_PACKETS_BEFORE_ADVANCE = 8;

export interface PullAudioResult {
  /** Number of non-empty `audioChunk` frames emitted during this pull. */
  readonly produced: number;
  /** True when draining stopped early because the compressed video queue hit its bound. */
  readonly paused: boolean;
}

export interface MoviePullPolicyState {
  readonly framesRendered: number;
  readonly hasAudio: boolean;
  readonly audioClockStarted: boolean;
  readonly audioHeadroomSec: number;
  readonly lastAudioPullStalled: boolean;
  readonly videoQueueLength: number;
  readonly tailVideoPtsMs: number;
  readonly clockMs: number;
}

export type MoviePullAction =
  | { readonly type: 'pullAudio'; readonly targetPtsMs: number }
  | { readonly type: 'pullVideo'; readonly targetPtsMs: number }
  | { readonly type: 'none' };

/**
 * Shared, livelock-free scheduling policy deciding whether to issue `pullAudio`,
 * `pull` (video), or wait. Used by `MovieController.maybePullMore()` and tests.
 *
 * Livelock-freedom invariant:
 *   1. Cold start (`framesRendered < 1 || (hasAudio && !audioClockStarted)`) always
 *      pulls video (never `pullAudio`).
 *   2. Once started, `pullAudio` is chosen only when `audioHeadroomSec < 0.8` AND
 *      `!lastAudioPullStalled`.
 *   3. If `audioPulled` reports `produced === 0 || paused`, the caller sets
 *      `lastAudioPullStalled = true` and only clears it when a `videoFrame` arrives.
 *      Thus consecutive `pullAudio` calls each strictly emit `>= 1` new audio chunk
 *      (bounded by the finite stream and `AUDIO_READAHEAD_MS = 1.2 s >= 0.8 s`);
 *      as soon as no progress can be made or the queue pauses, the next action
 *      MUST be `pullVideo` (or `none` until a queued frame renders and frees space).
 */
export function selectMoviePullAction(state: MoviePullPolicyState): MoviePullAction {
  const coldStart = state.framesRendered < 1 || (state.hasAudio && !state.audioClockStarted);
  const canPreferAudio =
    !coldStart &&
    state.hasAudio &&
    state.audioClockStarted &&
    !state.lastAudioPullStalled &&
    state.audioHeadroomSec < AUDIO_PULL_HEADROOM_THRESHOLD_SEC &&
    state.videoQueueLength < 32;

  if (canPreferAudio) {
    return { type: 'pullAudio', targetPtsMs: Math.max(0, state.clockMs) };
  }

  const needVideo =
    state.videoQueueLength < 4 &&
    (state.videoQueueLength === 0 || state.tailVideoPtsMs < state.clockMs + 160);
  const needVideoToUnblockAudio =
    !coldStart &&
    state.hasAudio &&
    state.audioClockStarted &&
    state.lastAudioPullStalled &&
    state.audioHeadroomSec < AUDIO_PULL_HEADROOM_THRESHOLD_SEC &&
    state.videoQueueLength < 8;

  if (needVideo || needVideoToUnblockAudio) {
    // Never report startup latency as video lag during the cold initial frames.
    const pullTargetMs = state.framesRendered < 3 ? 0 : state.clockMs;
    return { type: 'pullVideo', targetPtsMs: Math.max(0, pullTargetMs) };
  }

  return { type: 'none' };
}

export type MovieReaderFactory = (path: string, fileSize: number) => AsyncRangeReader;
export type MovieModuleLoader = () => Promise<Wa2MovieEmscriptenModule>;
export type MovieMessageEmitter = (msg: MovieWorkerMessage, transfer?: Transferable[]) => void;

interface ActiveSession {
  readonly sessionId: number;
  demuxer: AsfDemuxer;
  video: WasmVideoDecoder;
  audio: WasmAudioDecoder | null;
  videoQueue: AsfPacket[];
  videoQueueBytes: number;
  audioQueue: AsfPacket[];
  demuxEof: boolean;
  videoDrained: boolean;
  audioDrained: boolean;
  lastVideoPtsMs: number;
  lastAudioPtsMs: number;
  framesEmitted: number;
  eofEmitted: boolean;
  skippedVideoPackets: number;
  discardedVideoFrames: number;
  peakVideoQueueLength: number;
  peakVideoQueueBytes: number;
  consecutiveEmptyAudioPackets: number;
}

/**
 * Stateful movie decode runtime shared between the dedicated Web Worker
 * (`movie-worker.ts`) and headless Node/Vitest tests.
 * Reads bytes exclusively through the injected `MovieReaderFactory` (backed by
 * the main-thread I/O proxy in worker mode — zero direct worker `fetch()`).
 *
 * Audio decoding is decoupled from video decode/skip: queued audio packets are
 * emitted continuously during video discard/keyframe-skip loops and bridged up
 * to `max(targetPtsMs, emittedVideoPtsMs) + AUDIO_READAHEAD_MS` so audio never
 * starves when a controller pauses video pulls waiting for a skipped keyframe.
 */
export class MovieRuntime {
  private readonly loadModule: MovieModuleLoader;
  private readonly createReader: MovieReaderFactory;
  private readonly emit: MovieMessageEmitter;
  private readonly now: () => number;
  private readonly prefetchWindowBytes: number;
  private readonly maxVideoQueueBytes: number;
  private readonly maxVideoQueueSpanMs: number;
  private modulePromise: Promise<Wa2MovieEmscriptenModule> | null = null;
  private session: ActiveSession | null = null;
  private generation = 0;

  constructor(opts: {
    loadModule: MovieModuleLoader;
    createReader: MovieReaderFactory;
    emit: MovieMessageEmitter;
    now?: () => number;
    prefetchWindowBytes?: number;
    maxVideoQueueBytes?: number;
    maxVideoQueueSpanMs?: number;
  }) {
    this.loadModule = opts.loadModule;
    this.createReader = opts.createReader;
    this.emit = opts.emit;
    this.now = opts.now ?? (() => performance.now());
    this.prefetchWindowBytes = opts.prefetchWindowBytes ?? ASF_PREFETCH_WINDOW_BYTES;
    this.maxVideoQueueBytes = opts.maxVideoQueueBytes ?? MAX_VIDEO_QUEUE_BYTES;
    this.maxVideoQueueSpanMs = opts.maxVideoQueueSpanMs ?? MAX_VIDEO_QUEUE_SPAN_MS;
  }

  get skippedVideoPackets(): number {
    return this.session?.skippedVideoPackets ?? 0;
  }

  get discardedVideoFrames(): number {
    return this.session?.discardedVideoFrames ?? 0;
  }

  get videoQueueLength(): number {
    return this.session?.videoQueue.length ?? 0;
  }

  get peakVideoQueueLength(): number {
    return this.session?.peakVideoQueueLength ?? 0;
  }

  get videoQueueBytes(): number {
    return this.session?.videoQueueBytes ?? 0;
  }

  get peakVideoQueueBytes(): number {
    return this.session?.peakVideoQueueBytes ?? 0;
  }

  get activeSessionId(): number | null {
    return this.session?.sessionId ?? null;
  }

  private isCurrent(s: ActiveSession, gen: number): boolean {
    return this.generation === gen && this.session === s;
  }

  private getModule(): Promise<Wa2MovieEmscriptenModule> {
    if (!this.modulePromise) {
      this.modulePromise = this.loadModule();
    }
    return this.modulePromise;
  }

  async open(id: number, path: string, fileSize: number): Promise<void> {
    this.close();
    const gen = ++this.generation;
    const [mod, demuxer] = await Promise.all([
      this.getModule(),
      AsfDemuxer.open(this.createReader(path, fileSize), this.prefetchWindowBytes),
    ]);
    if (this.generation !== gen) return;

    const vs = demuxer.header.video;
    if (!vs) {
      throw new Error(`No video stream found in ${path}`);
    }
    const video = new WasmVideoDecoder(mod, vs.codecTag, vs.width, vs.height, vs.extradata);
    let audio: WasmAudioDecoder | null = null;
    const as = demuxer.header.audio;
    if (as) {
      try {
        audio = new WasmAudioDecoder(
          mod,
          as.formatTag,
          as.sampleRate,
          as.channels,
          as.blockAlign,
          as.avgBytesPerSec * 8,
          as.extradata,
        );
      } catch {
        // Play video without audio if an unexpected audio stream cannot initialize.
        audio = null;
      }
    }

    this.session = {
      sessionId: id,
      demuxer,
      video,
      audio,
      videoQueue: [],
      videoQueueBytes: 0,
      audioQueue: [],
      demuxEof: false,
      videoDrained: false,
      audioDrained: audio === null,
      lastVideoPtsMs: -Infinity,
      lastAudioPtsMs: -Infinity,
      framesEmitted: 0,
      eofEmitted: false,
      skippedVideoPackets: 0,
      discardedVideoFrames: 0,
      peakVideoQueueLength: 0,
      peakVideoQueueBytes: 0,
      consecutiveEmptyAudioPackets: 0,
    };

    this.emit({
      type: 'opened',
      id,
      width: vs.width,
      height: vs.height,
      sarNum: demuxer.sarNum,
      sarDen: demuxer.sarDen,
      durationMs: demuxer.header.durationMs,
      sampleRate: audio && as ? as.sampleRate : 0,
      channels: audio && as ? as.channels : 0,
    });
  }

  private isVideoQueueFull(s: ActiveSession): boolean {
    const reserve = Math.min(VIDEO_QUEUE_BYTE_HEADROOM, Math.floor(this.maxVideoQueueBytes / 4));
    if (s.videoQueueBytes >= this.maxVideoQueueBytes - reserve) return true;
    const len = s.videoQueue.length;
    if (len >= 2) {
      const span = s.videoQueue[len - 1]!.ptsMs - s.videoQueue[0]!.ptsMs;
      if (span >= this.maxVideoQueueSpanMs) return true;
    }
    return false;
  }

  private pushVideoPacket(s: ActiveSession, pkt: AsfPacket): void {
    if (s.videoDrained) return;
    s.videoQueue.push(pkt);
    s.videoQueueBytes += pkt.data.byteLength;
    if (s.videoQueue.length > s.peakVideoQueueLength) {
      s.peakVideoQueueLength = s.videoQueue.length;
    }
    if (s.videoQueueBytes > s.peakVideoQueueBytes) {
      s.peakVideoQueueBytes = s.videoQueueBytes;
    }
  }

  private shiftVideoPacket(s: ActiveSession): AsfPacket | null {
    const pkt = s.videoQueue.shift();
    if (!pkt) return null;
    s.videoQueueBytes = Math.max(0, s.videoQueueBytes - pkt.data.byteLength);
    return pkt;
  }

  private async demuxNextVideo(s: ActiveSession, gen: number): Promise<AsfPacket | null> {
    while (s.videoQueue.length === 0) {
      if (s.demuxEof || !this.isCurrent(s, gen)) return null;
      const pkt = await s.demuxer.nextPacket();
      if (!this.isCurrent(s, gen)) return null;
      if (!pkt) {
        s.demuxEof = true;
        return null;
      }
      if (pkt.kind === 'video') {
        this.pushVideoPacket(s, pkt);
      } else if (pkt.kind === 'audio' && s.audio && !s.audioDrained) {
        s.audioQueue.push(pkt);
      }
    }
    return this.shiftVideoPacket(s);
  }

  /**
   * Returns the next audio packet, `'eof'` when demuxer is exhausted, or
   * `'paused'` when `videoQueue` reached its safety bound (so audio is NOT
   * falsely marked drained while video still has queued frames to consume).
   */
  private async demuxNextAudio(
    s: ActiveSession,
    gen: number,
  ): Promise<AsfPacket | 'eof' | 'paused'> {
    if (s.audioQueue.length > 0) {
      return s.audioQueue.shift()!;
    }
    while (s.audioQueue.length === 0) {
      if (s.demuxEof || !this.isCurrent(s, gen)) return 'eof';
      if (!s.videoDrained && this.isVideoQueueFull(s)) return 'paused';
      const pkt = await s.demuxer.nextPacket();
      if (!this.isCurrent(s, gen)) return 'eof';
      if (!pkt) {
        s.demuxEof = true;
        return 'eof';
      }
      if (pkt.kind === 'audio' && s.audio && !s.audioDrained) {
        s.audioQueue.push(pkt);
      } else if (pkt.kind === 'video') {
        this.pushVideoPacket(s, pkt);
      }
    }
    return s.audioQueue.shift()!;
  }

  private emitAudioFrame(s: ActiveSession, gen: number, frame: DecodedAudioFrame): boolean {
    if (frame.nbSamples <= 0 || !this.isCurrent(s, gen)) return false;
    const durationMs = frame.sampleRate > 0 ? (frame.nbSamples * 1000) / frame.sampleRate : 0;
    s.lastAudioPtsMs = Math.max(s.lastAudioPtsMs, frame.ptsMs + durationMs);
    this.emit(
      {
        type: 'audioChunk',
        ptsMs: frame.ptsMs,
        sampleRate: frame.sampleRate,
        channels: frame.channels,
        pcmInterleavedF32: frame.interleavedF32,
        sessionId: s.sessionId,
      },
      [frame.interleavedF32.buffer],
    );
    return true;
  }

  private decodeAudioPacket(s: ActiveSession, gen: number, pkt: AsfPacket): number {
    if (!s.audio || s.audioDrained || !this.isCurrent(s, gen)) return 0;
    const sr = s.audio.send(pkt.data, pkt.ptsMs);
    if (sr < 0) {
      // Advance audio clock past failed packet so drainAudioAhead never loops indefinitely.
      s.lastAudioPtsMs = Math.max(s.lastAudioPtsMs, pkt.ptsMs);
      s.consecutiveEmptyAudioPackets = 0;
      return 0;
    }
    let produced = 0;
    let chunkPts = pkt.ptsMs;
    let decoded = s.audio.receiveInterleaved(chunkPts);
    while (decoded !== null) {
      if (this.emitAudioFrame(s, gen, decoded)) produced++;
      if (decoded.sampleRate > 0) {
        chunkPts = decoded.ptsMs + (decoded.nbSamples * 1000) / decoded.sampleRate;
      }
      decoded = s.audio.receiveInterleaved(chunkPts);
    }
    if (produced > 0) {
      s.consecutiveEmptyAudioPackets = 0;
    } else {
      s.consecutiveEmptyAudioPackets++;
      if (s.consecutiveEmptyAudioPackets >= MAX_EMPTY_AUDIO_PACKETS_BEFORE_ADVANCE) {
        s.lastAudioPtsMs = Math.max(s.lastAudioPtsMs, pkt.ptsMs);
        s.consecutiveEmptyAudioPackets = 0;
      }
    }
    return produced;
  }

  /** Synchronously decodes and emits all audio packets already sitting in `s.audioQueue`. */
  private drainQueuedAudio(s: ActiveSession, gen: number): number {
    if (!s.audio || s.audioDrained || !this.isCurrent(s, gen)) return 0;
    let produced = 0;
    let decoded = s.audio.receiveInterleaved(
      Number.isFinite(s.lastAudioPtsMs) ? s.lastAudioPtsMs : 0,
    );
    while (decoded !== null) {
      if (this.emitAudioFrame(s, gen, decoded)) produced++;
      decoded = s.audio.receiveInterleaved(
        Number.isFinite(s.lastAudioPtsMs) ? s.lastAudioPtsMs : 0,
      );
    }
    while (s.audioQueue.length > 0 && this.isCurrent(s, gen) && !s.audioDrained) {
      const pkt = s.audioQueue.shift()!;
      produced += this.decodeAudioPacket(s, gen, pkt);
    }
    return produced;
  }

  private async drainAudioAhead(
    s: ActiveSession,
    gen: number,
    horizonMs: number,
  ): Promise<PullAudioResult> {
    if (!s.audio || s.audioDrained || !this.isCurrent(s, gen)) {
      return { produced: 0, paused: false };
    }
    let produced = 0;
    while (s.lastAudioPtsMs < horizonMs && this.isCurrent(s, gen)) {
      // Drain any already-buffered WMAv2 superframes first.
      let decoded = s.audio.receiveInterleaved(
        Number.isFinite(s.lastAudioPtsMs) ? s.lastAudioPtsMs : 0,
      );
      if (decoded) {
        if (this.emitAudioFrame(s, gen, decoded)) produced++;
        continue;
      }
      const next = await this.demuxNextAudio(s, gen);
      if (!this.isCurrent(s, gen)) return { produced, paused: false };
      if (next === 'paused') {
        // Video queue is full; wait for video consumption to advance before demuxing more.
        return { produced, paused: true };
      }
      if (next === 'eof') {
        s.audio.send(null, 0);
        while (
          (decoded = s.audio.receiveInterleaved(
            Number.isFinite(s.lastAudioPtsMs) ? s.lastAudioPtsMs : 0,
          )) !== null
        ) {
          if (this.emitAudioFrame(s, gen, decoded)) produced++;
        }
        s.audioDrained = true;
        s.lastAudioPtsMs = Infinity;
        return { produced, paused: false };
      }
      produced += this.decodeAudioPacket(s, gen, next);
    }
    return { produced, paused: false };
  }

  /**
   * Pumps audio independently of video decoding up to `targetPtsMs + AUDIO_READAHEAD_MS`.
   * Safe to invoke while the caller is waiting on a future video frame PTS.
   * Returns `{ produced, paused }` so callers can detect stalled drains and pull video.
   */
  async pullAudio(targetPtsMs: number): Promise<PullAudioResult> {
    const s = this.session;
    const gen = this.generation;
    if (!s || s.eofEmitted) return { produced: 0, paused: false };
    return this.drainAudioAhead(s, gen, targetPtsMs + AUDIO_READAHEAD_MS);
  }

  private emitVideoFrame(
    s: ActiveSession,
    gen: number,
    frame: DecodedYuvFrame,
    decodeMs: number,
  ): void {
    if (!this.isCurrent(s, gen)) return;
    const sarNum = frame.sarNum > 0 ? frame.sarNum : s.demuxer.sarNum;
    const sarDen = frame.sarDen > 0 ? frame.sarDen : s.demuxer.sarDen;
    const yuv: Yuv420Frame = {
      width: frame.width,
      height: frame.height,
      sarNum,
      sarDen,
      ptsMs: frame.ptsMs,
      yStride: frame.width,
      uvStride: (frame.width + 1) >> 1,
      y: frame.y,
      u: frame.u,
      v: frame.v,
    };
    s.lastVideoPtsMs = frame.ptsMs;
    s.framesEmitted++;
    this.emit(
      {
        type: 'videoFrame',
        frame: yuv,
        decodeMs,
        isKeyframe: frame.isKeyframe,
        sessionId: s.sessionId,
      },
      [frame.y.buffer, frame.u.buffer, frame.v.buffer],
    );
  }

  async pull(targetPtsMs: number, skipToNextKeyframe: boolean): Promise<void> {
    const s = this.session;
    const gen = this.generation;
    if (!s || s.eofEmitted) return;

    await this.drainAudioAhead(s, gen, targetPtsMs + AUDIO_READAHEAD_MS);
    if (!this.isCurrent(s, gen) || s.eofEmitted) return;

    const lagMs = Number.isFinite(s.lastVideoPtsMs) ? targetPtsMs - s.lastVideoPtsMs : 0;
    const warmedUp = s.framesEmitted >= VIDEO_KEYFRAME_SKIP_MIN_FRAMES;
    let skipping = skipToNextKeyframe || (warmedUp && lagMs > VIDEO_CATCHUP_LAG_MS);
    const allowDecodeDiscard = warmedUp && !skipping && lagMs > VIDEO_DECODE_DISCARD_LAG_MS;
    let discarded = 0;

    if (!s.videoDrained) {
      if (skipping) {
        s.video.flush();
      }
      for (;;) {
        const pkt = await this.demuxNextVideo(s, gen);
        if (!this.isCurrent(s, gen)) return;
        // Emit any interleaved audio encountered while demuxing/skipping immediately.
        this.drainQueuedAudio(s, gen);

        if (!pkt) {
          const t0 = this.now();
          s.video.send(null, 0, false);
          const drained = s.video.receive(
            Number.isFinite(s.lastVideoPtsMs) ? s.lastVideoPtsMs : 0,
          );
          if (drained) {
            this.emitVideoFrame(s, gen, drained, this.now() - t0);
            break;
          }
          s.videoDrained = true;
          break;
        }
        if (skipping) {
          if (!pkt.isKeyframe) {
            s.skippedVideoPackets++;
            continue;
          }
          skipping = false;
        }
        const t0 = this.now();
        const sr = s.video.send(pkt.data, pkt.ptsMs, pkt.isKeyframe);
        if (sr < 0) continue;
        if (s.video.receiveRaw() !== 1) continue;

        const framePts = s.video.currentPtsMs(pkt.ptsMs);
        if (
          allowDecodeDiscard &&
          discarded < MAX_DISCARD_PER_PULL &&
          framePts < targetPtsMs - VIDEO_DECODE_DISCARD_LAG_MS
        ) {
          // Moderate lag (100..1000 ms): keep reference state updated without copying YUV planes.
          s.lastVideoPtsMs = framePts;
          s.discardedVideoFrames++;
          discarded++;
          // Top up audio during slow discard bursts so audio never starves in high-motion scenes.
          await this.drainAudioAhead(s, gen, targetPtsMs + AUDIO_READAHEAD_MS);
          if (!this.isCurrent(s, gen)) return;
          continue;
        }

        const frame = s.video.copyCurrentFrame(framePts);
        const decodeMs = this.now() - t0;

        // Always top up audio to max(targetPtsMs, frame.ptsMs) + readahead before emitting the
        // frame so slow video decoding never leaves audio headroom depleted.
        await this.drainAudioAhead(s, gen, Math.max(targetPtsMs, frame.ptsMs) + AUDIO_READAHEAD_MS);
        if (!this.isCurrent(s, gen)) return;

        this.emitVideoFrame(s, gen, frame, decodeMs);
        break;
      }
    }

    if (s.videoDrained && !s.eofEmitted && this.isCurrent(s, gen)) {
      // Flush any trailing audio packets before declaring EOF.
      await this.drainAudioAhead(s, gen, Infinity);
      if (this.isCurrent(s, gen) && !s.eofEmitted) {
        s.eofEmitted = true;
        this.emit({ type: 'eof', sessionId: s.sessionId });
      }
    }
  }

  async benchmark(path: string, fileSize: number, maxFrames: number): Promise<void> {
    const mod = await this.getModule();
    const res = await runMovieBenchmark(this.createReader(path, fileSize), mod, maxFrames);
    this.emit({
      type: 'benchmarkResult',
      framesDecoded: res.framesDecoded,
      avgMs: res.avgMs,
      p95Ms: res.p95Ms,
      recommendSd: res.recommendSd,
    });
  }

  close(): void {
    this.generation++;
    if (!this.session) return;
    this.session.videoQueue.length = 0;
    this.session.videoQueueBytes = 0;
    this.session.audioQueue.length = 0;
    this.session.video.close();
    this.session.audio?.close();
    this.session = null;
  }
}
