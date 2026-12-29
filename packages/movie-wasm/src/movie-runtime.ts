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

/** Lag threshold (ms) above which video skips to the next keyframe. */
export const VIDEO_CATCHUP_LAG_MS = 100;
/** Audio read-ahead horizon (ms) when pulling at `targetPtsMs`. */
export const AUDIO_READAHEAD_MS = 200;

export type MovieReaderFactory = (path: string, fileSize: number) => AsyncRangeReader;
export type MovieModuleLoader = () => Promise<Wa2MovieEmscriptenModule>;
export type MovieMessageEmitter = (msg: MovieWorkerMessage, transfer?: Transferable[]) => void;

interface ActiveSession {
  demuxer: AsfDemuxer;
  video: WasmVideoDecoder;
  audio: WasmAudioDecoder | null;
  videoQueue: AsfPacket[];
  audioQueue: AsfPacket[];
  demuxEof: boolean;
  videoDrained: boolean;
  audioDrained: boolean;
  lastVideoPtsMs: number;
  lastAudioPtsMs: number;
  eofEmitted: boolean;
  skippedVideoPackets: number;
}

/**
 * Stateful movie decode runtime shared between the dedicated Web Worker
 * (`movie-worker.ts`) and headless Node/Vitest tests.
 * Reads bytes exclusively through the injected `MovieReaderFactory` (backed by
 * the main-thread I/O proxy in worker mode — zero direct worker `fetch()`).
 */
export class MovieRuntime {
  private readonly loadModule: MovieModuleLoader;
  private readonly createReader: MovieReaderFactory;
  private readonly emit: MovieMessageEmitter;
  private readonly now: () => number;
  private readonly prefetchWindowBytes: number;
  private modulePromise: Promise<Wa2MovieEmscriptenModule> | null = null;
  private session: ActiveSession | null = null;

  constructor(opts: {
    loadModule: MovieModuleLoader;
    createReader: MovieReaderFactory;
    emit: MovieMessageEmitter;
    now?: () => number;
    prefetchWindowBytes?: number;
  }) {
    this.loadModule = opts.loadModule;
    this.createReader = opts.createReader;
    this.emit = opts.emit;
    this.now = opts.now ?? (() => performance.now());
    this.prefetchWindowBytes = opts.prefetchWindowBytes ?? ASF_PREFETCH_WINDOW_BYTES;
  }

  get skippedVideoPackets(): number {
    return this.session?.skippedVideoPackets ?? 0;
  }

  private getModule(): Promise<Wa2MovieEmscriptenModule> {
    if (!this.modulePromise) {
      this.modulePromise = this.loadModule();
    }
    return this.modulePromise;
  }

  async open(id: number, path: string, fileSize: number): Promise<void> {
    this.close();
    const [mod, demuxer] = await Promise.all([
      this.getModule(),
      AsfDemuxer.open(this.createReader(path, fileSize), this.prefetchWindowBytes),
    ]);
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
      demuxer,
      video,
      audio,
      videoQueue: [],
      audioQueue: [],
      demuxEof: false,
      videoDrained: false,
      audioDrained: audio === null,
      lastVideoPtsMs: -Infinity,
      lastAudioPtsMs: -Infinity,
      eofEmitted: false,
      skippedVideoPackets: 0,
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

  private async demuxUntil(
    s: ActiveSession,
    want: 'video' | 'audio',
  ): Promise<AsfPacket | null> {
    const q = want === 'video' ? s.videoQueue : s.audioQueue;
    while (q.length === 0) {
      if (s.demuxEof) return null;
      const pkt = await s.demuxer.nextPacket();
      if (!pkt) {
        s.demuxEof = true;
        return null;
      }
      if (pkt.kind === 'video') {
        s.videoQueue.push(pkt);
      } else if (pkt.kind === 'audio' && s.audio) {
        s.audioQueue.push(pkt);
      }
    }
    return q.shift()!;
  }

  private emitAudioFrame(s: ActiveSession, frame: DecodedAudioFrame): void {
    if (frame.nbSamples <= 0) return;
    s.lastAudioPtsMs = frame.ptsMs;
    this.emit(
      {
        type: 'audioChunk',
        ptsMs: frame.ptsMs,
        sampleRate: frame.sampleRate,
        channels: frame.channels,
        pcmInterleavedF32: frame.interleavedF32,
      },
      [frame.interleavedF32.buffer],
    );
  }

  private async drainAudioAhead(s: ActiveSession, horizonMs: number): Promise<void> {
    if (!s.audio || s.audioDrained) return;
    while (s.lastAudioPtsMs < horizonMs) {
      // Drain any already-buffered WMAv2 superframes first.
      let decoded = s.audio.receiveInterleaved(
        Number.isFinite(s.lastAudioPtsMs) ? s.lastAudioPtsMs : 0,
      );
      if (decoded) {
        this.emitAudioFrame(s, decoded);
        continue;
      }
      const pkt = await this.demuxUntil(s, 'audio');
      if (!pkt) {
        s.audio.send(null, 0);
        while (
          (decoded = s.audio.receiveInterleaved(
            Number.isFinite(s.lastAudioPtsMs) ? s.lastAudioPtsMs : 0,
          )) !== null
        ) {
          this.emitAudioFrame(s, decoded);
        }
        s.audioDrained = true;
        return;
      }
      const sr = s.audio.send(pkt.data, pkt.ptsMs);
      if (sr < 0) continue;
      let chunkPts = pkt.ptsMs;
      while ((decoded = s.audio.receiveInterleaved(chunkPts)) !== null) {
        this.emitAudioFrame(s, decoded);
        if (decoded.sampleRate > 0) {
          chunkPts = decoded.ptsMs + (decoded.nbSamples * 1000) / decoded.sampleRate;
        }
      }
    }
  }

  private emitVideoFrame(s: ActiveSession, frame: DecodedYuvFrame, decodeMs: number): void {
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
    this.emit(
      {
        type: 'videoFrame',
        frame: yuv,
        decodeMs,
        isKeyframe: frame.isKeyframe,
      },
      [frame.y.buffer, frame.u.buffer, frame.v.buffer],
    );
  }

  async pull(targetPtsMs: number, skipToNextKeyframe: boolean): Promise<void> {
    const s = this.session;
    if (!s || s.eofEmitted) return;

    await this.drainAudioAhead(s, targetPtsMs + AUDIO_READAHEAD_MS);

    let skipping =
      skipToNextKeyframe ||
      (Number.isFinite(s.lastVideoPtsMs) && targetPtsMs - s.lastVideoPtsMs > VIDEO_CATCHUP_LAG_MS);

    if (!s.videoDrained) {
      if (skipping) {
        s.video.flush();
      }
      for (;;) {
        const pkt = await this.demuxUntil(s, 'video');
        if (!pkt) {
          const t0 = this.now();
          s.video.send(null, 0, false);
          const drained = s.video.receive(
            Number.isFinite(s.lastVideoPtsMs) ? s.lastVideoPtsMs : 0,
          );
          if (drained) {
            this.emitVideoFrame(s, drained, this.now() - t0);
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
        const frame = s.video.receive(pkt.ptsMs);
        if (frame) {
          this.emitVideoFrame(s, frame, this.now() - t0);
          break;
        }
      }
    }

    if (s.videoDrained && !s.eofEmitted) {
      // Flush any trailing audio packets before declaring EOF.
      await this.drainAudioAhead(s, Infinity);
      s.eofEmitted = true;
      this.emit({ type: 'eof' });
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
    if (!this.session) return;
    this.session.video.close();
    this.session.audio?.close();
    this.session = null;
  }
}
