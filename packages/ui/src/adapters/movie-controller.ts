import type { Wa2Assets } from '@wa2port/engine';
import {
  selectMoviePullAction,
  type MovieWorkerCommand,
  type MovieWorkerMessage,
  type Yuv420Frame,
} from '@wa2port/movie-wasm';
import wa2MovieWasmUrl from '@wa2port/movie-wasm/dist/wa2movie.wasm?url';
import type { MainThreadIoProxyServer, WorkerIoClientHandle } from '../io/io-proxy-server.js';
import { isWorkerIoCancelRequest, isWorkerIoReadRequest, type WorkerIoMessageEndpoint } from '../io/protocol.js';
import { WebGlStageRenderer } from '../stage/stage-renderer.js';

export interface MoviePlaybackStats {
  readonly stem: string;
  readonly relPath: string;
  readonly mode: 'wasm' | 'mp4' | 'idle';
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly framesRendered: number;
  readonly audioChunksScheduled: number;
  readonly lastPtsMs: number;
  readonly lastMeanLuma: number;
  readonly eof: boolean;
  readonly error: string | null;
}

export interface MovieStartOptions {
  readonly stem: string;
  readonly quality: 'AUTO' | 'HD' | 'SD';
  readonly autoSdResolved: boolean | null;
  readonly volume: number; // 0..1
  readonly onAutoSdResolved?: (recommendSd: boolean) => void;
  readonly onEnded: () => void;
  readonly onError?: (message: string, unavailable: boolean) => void;
}

export interface ResolvedMovieSource {
  readonly kind: 'pak' | 'mp4';
  readonly relPath: string;
  readonly size: number;
  readonly hdCandidate: { readonly relPath: string; readonly size: number } | null;
  readonly sdCandidate: { readonly relPath: string; readonly size: number } | null;
}

/**
 * Resolves a WA2 movie stem (`mv00`, `mv02`, `mv10`, or explicit `mv000`/`mv020`)
 * honoring loose `mvNN.mp4` first, then `mvNN0.pak` (HD) / `mvNN1.pak` (SD).
 */
export function resolveMovieSource(
  assets: Wa2Assets,
  stem: string,
  quality: 'AUTO' | 'HD' | 'SD',
  autoSdResolved: boolean | null,
): ResolvedMovieSource | null {
  const clean = stem.trim().replace(/\.pak$/i, '').replace(/\.mp4$/i, '');
  if (!clean) return null;

  // 1. User-supplied loose MP4 takes precedence if present.
  const base4 = /^mv\d{3}$/i.test(clean) ? clean.slice(0, 4) : clean;
  const mp4 = assets.looseMovieMp4(clean) ?? (base4 !== clean ? assets.looseMovieMp4(base4) : null);
  if (mp4) {
    return { kind: 'mp4', relPath: mp4.relPath, size: mp4.size, hdCandidate: null, sdCandidate: null };
  }

  // 2. Explicit 5-char stem (e.g. `mv000` or `mv020`): check exact `.pak` file first.
  const hdTwin = assets.movie(base4, 0);
  const sdTwin = assets.movie(base4, 1);

  if (/^mv\d{3}$/i.test(clean)) {
    const exact = assets.file(`${clean}.pak`) ?? assets.icFile(`${clean}.pak`);
    if (exact && !exact.isDirectory) {
      return {
        kind: 'pak',
        relPath: exact.relPath,
        size: exact.size,
        hdCandidate: hdTwin,
        sdCandidate: sdTwin,
      };
    }
  }

  const preferSd = quality === 'SD' || (quality === 'AUTO' && autoSdResolved === true);
  const chosen = preferSd ? (sdTwin ?? hdTwin) : (hdTwin ?? sdTwin);
  if (!chosen) return null;

  return {
    kind: 'pak',
    relPath: chosen.relPath,
    size: chosen.size,
    hdCandidate: hdTwin,
    sdCandidate: sdTwin,
  };
}

let cachedMovieWasmBytes: Uint8Array | null = null;

async function fetchMovieWasmBytesIfCapacitor(): Promise<ArrayBuffer | null> {
  if (typeof window === 'undefined' || window.location?.protocol !== 'capacitor:') {
    return null;
  }
  if (!cachedMovieWasmBytes) {
    const url = new URL(wa2MovieWasmUrl, window.location.href).href;
    const res = await fetch(url);
    if (!res.ok) return null;
    cachedMovieWasmBytes = new Uint8Array(await res.arrayBuffer());
  }
  const copy = new Uint8Array(cachedMovieWasmBytes.byteLength);
  copy.set(cachedMovieWasmBytes);
  return copy.buffer;
}

/**
 * Main-thread WA2 movie controller:
 * - Drives `wa2-movie-worker.ts` (pure-TS ASF demuxer + `wa2movie.wasm` WMV3/WMAv2)
 *   through `MainThreadIoProxyServer` (zero direct Worker `fetch()`).
 * - Blits YUV420p frames via `WebGlStageRenderer.renderMovieFrame` (BT.709/BT.601 + SAR).
 * - Schedules decoded Float32 PCM chunks onto WebAudio (`44.1 kHz` / `48 kHz` native resampling).
 * - Supports one-time `AUTO` 30-frame mid-file HD benchmark (`movieAutoSdResolved`).
 * - Falls back to `<video>` when a user-supplied loose `mvNN.mp4` exists.
 */
export class MovieController {
  private worker: Worker | null = null;
  private ioHandle: WorkerIoClientHandle | null = null;
  private renderer: WebGlStageRenderer | null = null;
  private glCtx: WebGL2RenderingContext | null = null;
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private rafId = 0;
  private stopped = false;

  private audioOriginCtxTime: number | null = null;
  private nextAudioEndTime = 0;
  private wallStartMs = 0;
  private clockStarted = false;

  private videoQueue: Yuv420Frame[] = [];
  private pullInflight = false;
  private lastAudioPullStalled = false;
  private opened = false;
  private eof = false;
  private endSignaled = false;
  private sessionId = 0;

  private stats: MoviePlaybackStats = {
    stem: '',
    relPath: '',
    mode: 'idle',
    width: 0,
    height: 0,
    durationMs: 0,
    sampleRate: 0,
    channels: 0,
    framesRendered: 0,
    audioChunksScheduled: 0,
    lastPtsMs: 0,
    lastMeanLuma: 0,
    eof: false,
    error: null,
  };

  constructor(
    private readonly assets: Wa2Assets,
    private readonly ioServer: MainThreadIoProxyServer,
    private readonly isIos: boolean,
  ) {}

  getStats(): MoviePlaybackStats {
    return this.stats;
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    if (this.gainNode) {
      this.gainNode.gain.value = clamped;
    }
  }

  /** Resolves a loose MP4 URL (Range URL on native, Blob URL on Web) if present. */
  async resolveLooseMp4Url(stem: string): Promise<{ url: string; revoke: () => void; relPath: string } | null> {
    const resolved = resolveMovieSource(this.assets, stem, 'HD', null);
    if (!resolved || resolved.kind !== 'mp4') return null;
    const rangeUrl = this.assets.source.toRangeUrl?.(resolved.relPath) ?? null;
    if (rangeUrl) {
      return { url: rangeUrl, revoke: () => {}, relPath: resolved.relPath };
    }
    const file = (await this.assets.source.getFileObject?.(resolved.relPath)) ?? null;
    if (!file) return null;
    const blobUrl = URL.createObjectURL(file);
    return { url: blobUrl, revoke: () => URL.revokeObjectURL(blobUrl), relPath: resolved.relPath };
  }

  startWasmOnCanvas(canvas: HTMLCanvasElement, opts: MovieStartOptions): void {
    this.stop();
    this.stopped = false;
    this.endSignaled = false;
    this.opened = false;
    this.eof = false;
    this.pullInflight = false;
    this.lastAudioPullStalled = false;
    this.videoQueue = [];
    this.audioOriginCtxTime = null;
    this.nextAudioEndTime = 0;
    this.clockStarted = false;
    this.sessionId += 1;
    const mySession = this.sessionId;

    const resolved = resolveMovieSource(this.assets, opts.stem, opts.quality, opts.autoSdResolved);
    if (!resolved || resolved.kind !== 'pak') {
      const msg = `Movie archive not found for stem "${opts.stem}"`;
      this.stats = { ...this.stats, stem: opts.stem, mode: 'idle', error: msg };
      opts.onError?.(msg, true);
      return;
    }

    this.stats = {
      stem: opts.stem,
      relPath: resolved.relPath,
      mode: 'wasm',
      width: 0,
      height: 0,
      durationMs: 0,
      sampleRate: 0,
      channels: 0,
      framesRendered: 0,
      audioChunksScheduled: 0,
      lastPtsMs: 0,
      lastMeanLuma: 0,
      eof: false,
      error: null,
    };

    try {
      this.glCtx = null;
      this.renderer = new WebGlStageRenderer({
        isIos: this.isIos,
        getContext: (c) => {
          const gl = c.getContext('webgl2', {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
            powerPreference: 'high-performance',
          });
          this.glCtx = gl;
          return gl;
        },
      });
      this.renderer.attach(canvas);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.stats = { ...this.stats, error: msg };
      opts.onError?.(msg, false);
      return;
    }

    if (typeof window !== 'undefined') {
      const AudioCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtor) {
        try {
          this.audioCtx = new AudioCtor();
          this.gainNode = this.audioCtx.createGain();
          this.gainNode.gain.value = Math.max(0, Math.min(1, opts.volume));
          this.gainNode.connect(this.audioCtx.destination);
          void this.audioCtx.resume().catch(() => {});
        } catch {
          this.audioCtx = null;
          this.gainNode = null;
        }
      }
    }

    const worker = new Worker(new URL('./wa2-movie-worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    const endpoint = worker as unknown as WorkerIoMessageEndpoint;
    this.ioHandle = this.ioServer.attach(endpoint);

    const openTarget = (relPath: string, fileSize: number) => {
      if (this.stopped || this.sessionId !== mySession) return;
      this.stats = { ...this.stats, relPath };
      worker.postMessage({ type: 'open', id: mySession, path: relPath, fileSize } satisfies MovieWorkerCommand);
    };

    worker.addEventListener('message', (ev: MessageEvent<unknown>) => {
      if (this.stopped || this.sessionId !== mySession) return;
      const raw = ev.data;
      if (isWorkerIoReadRequest(raw) || isWorkerIoCancelRequest(raw)) return;
      if (
        typeof raw === 'object' &&
        raw !== null &&
        'sessionId' in raw &&
        typeof (raw as { sessionId?: unknown }).sessionId === 'number' &&
        (raw as { sessionId: number }).sessionId !== mySession
      ) {
        return;
      }
      const msg = raw as MovieWorkerMessage;

      switch (msg.type) {
        case 'benchmarkResult': {
          opts.onAutoSdResolved?.(msg.recommendSd);
          const chosen =
            msg.recommendSd && resolved.sdCandidate
              ? resolved.sdCandidate
              : (resolved.hdCandidate ?? { relPath: resolved.relPath, size: resolved.size });
          openTarget(chosen.relPath, chosen.size);
          return;
        }
        case 'opened': {
          if (msg.id !== mySession) return;
          this.opened = true;
          this.wallStartMs = performance.now();
          this.stats = {
            ...this.stats,
            width: msg.width,
            height: msg.height,
            durationMs: msg.durationMs,
            sampleRate: msg.sampleRate,
            channels: msg.channels,
          };
          this.requestNextPull(0);
          this.startRenderLoop(opts.onEnded);
          return;
        }
        case 'audioChunk': {
          this.scheduleAudioChunk(msg.ptsMs, msg.sampleRate, msg.channels, msg.pcmInterleavedF32);
          return;
        }
        case 'audioPulled': {
          this.pullInflight = false;
          // Mark stalled whenever pullAudio made no progress (paused, audioDrained, or horizon
          // already reached) or hit the video queue bound, so we pull video next instead of spinning.
          if (msg.produced === 0 || msg.paused) {
            this.lastAudioPullStalled = true;
          }
          this.maybePullMore();
          return;
        }
        case 'videoFrame': {
          this.pullInflight = false;
          this.lastAudioPullStalled = false;
          if (!this.clockStarted) {
            this.clockStarted = true;
            this.wallStartMs = performance.now() - Math.max(0, msg.frame.ptsMs);
            // Blit the very first frame immediately so screen is never blank while waiting.
            this.renderYuvFrame(msg.frame);
          } else {
            this.videoQueue.push(msg.frame);
          }
          this.maybePullMore();
          return;
        }
        case 'eof': {
          this.pullInflight = false;
          this.eof = true;
          this.stats = { ...this.stats, eof: true };
          return;
        }
        case 'error': {
          this.pullInflight = false;
          this.stats = { ...this.stats, error: msg.message };
          opts.onError?.(msg.message, false);
          return;
        }
        default:
          return;
      }
    });

    worker.addEventListener('error', (err) => {
      if (this.stopped || this.sessionId !== mySession) return;
      const msg = err.message || 'Movie worker error';
      this.stats = { ...this.stats, error: msg };
      opts.onError?.(msg, false);
    });

    const beginPipeline = () => {
      if (this.stopped || this.sessionId !== mySession) return;
      const shouldBenchmark =
        opts.quality === 'AUTO' &&
        opts.autoSdResolved === null &&
        resolved.hdCandidate !== null &&
        resolved.sdCandidate !== null &&
        resolved.hdCandidate.size > 4 * 1024 * 1024;

      if (shouldBenchmark && resolved.hdCandidate) {
        worker.postMessage({
          type: 'benchmark',
          path: resolved.hdCandidate.relPath,
          fileSize: resolved.hdCandidate.size,
          maxFrames: 30,
        } satisfies MovieWorkerCommand);
      } else {
        openTarget(resolved.relPath, resolved.size);
      }
    };

    if (typeof window !== 'undefined' && window.location?.protocol === 'capacitor:') {
      worker.postMessage({ type: 'wasmInitPending' });
      void fetchMovieWasmBytesIfCapacitor()
        .then((buf) => {
          if (this.stopped || this.sessionId !== mySession) return;
          if (buf) {
            worker.postMessage({ type: 'wasmBinary', buffer: buf }, [buf]);
          }
          beginPipeline();
        })
        .catch(() => beginPipeline());
    } else {
      beginPipeline();
    }
  }

  private getClockMs(): number {
    if (this.audioCtx && this.audioCtx.state === 'running' && this.audioOriginCtxTime !== null) {
      return Math.max(0, (this.audioCtx.currentTime - this.audioOriginCtxTime) * 1000);
    }
    if (!this.clockStarted) return 0;
    return Math.max(0, performance.now() - this.wallStartMs);
  }

  private scheduleAudioChunk(
    ptsMs: number,
    sampleRate: number,
    channels: number,
    pcmInterleavedF32: Float32Array,
  ): void {
    const ch = Math.max(1, channels);
    const frames = Math.floor(pcmInterleavedF32.length / ch);
    if (frames <= 0 || sampleRate <= 0) return;

    this.stats = {
      ...this.stats,
      audioChunksScheduled: this.stats.audioChunksScheduled + 1,
    };

    const ctx = this.audioCtx;
    const gain = this.gainNode;
    if (!ctx || !gain) return;

    try {
      const buf = ctx.createBuffer(ch, frames, sampleRate);
      for (let c = 0; c < ch; c++) {
        const dst = buf.getChannelData(c);
        for (let f = 0; f < frames; f++) {
          dst[f] = pcmInterleavedF32[f * ch + c]!;
        }
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(gain);

      const now = ctx.currentTime;
      const ptsSec = Math.max(0, ptsMs / 1000);
      let startAt: number;
      if (this.audioOriginCtxTime === null) {
        const lead = 0.06;
        this.audioOriginCtxTime = now + lead - ptsSec;
        startAt = now + lead;
      } else {
        const expected = this.audioOriginCtxTime + ptsSec;
        if (Math.abs(expected - this.nextAudioEndTime) < 0.05 && this.nextAudioEndTime >= now - 0.02) {
          startAt = Math.max(now + 0.005, this.nextAudioEndTime);
        } else {
          startAt = Math.max(now + 0.01, expected);
        }
      }

      this.nextAudioEndTime = startAt + frames / sampleRate;
      this.activeSources.add(src);
      src.onended = () => {
        this.activeSources.delete(src);
        try {
          src.disconnect();
        } catch {
          // Ignore.
        }
      };
      src.start(startAt);
    } catch {
      // Non-fatal in headless contexts with restricted audio output.
    }
  }

  private renderYuvFrame(frame: Yuv420Frame): void {
    if (!this.renderer) return;
    this.renderer.renderMovieFrame(frame);
    this.renderer.renderFrame(performance.now());
    let lumaSum = 0;
    let lumaCount = 0;
    const step = Math.max(1, Math.floor(frame.y.length / 512));
    for (let i = 0; i < frame.y.length; i += step) {
      lumaSum += frame.y[i]!;
      lumaCount += 1;
    }
    this.stats = {
      ...this.stats,
      framesRendered: this.stats.framesRendered + 1,
      lastPtsMs: frame.ptsMs,
      lastMeanLuma: lumaCount > 0 ? Math.round(lumaSum / lumaCount) : 0,
    };
  }

  private requestNextPull(targetPtsMs: number): void {
    if (this.stopped || !this.worker || !this.opened || this.eof || this.pullInflight) return;
    this.pullInflight = true;
    this.worker.postMessage({
      type: 'pull',
      targetPtsMs,
      skipToNextKeyframe: false,
    } satisfies MovieWorkerCommand);
  }

  private requestAudioPull(targetPtsMs: number): void {
    if (this.stopped || !this.worker || !this.opened || this.eof || this.pullInflight) return;
    this.pullInflight = true;
    this.worker.postMessage({
      type: 'pullAudio',
      targetPtsMs,
    });
  }

  private maybePullMore(): void {
    if (this.stopped || !this.opened || this.eof || this.pullInflight) return;
    const clockMs = this.getClockMs();
    const hasAudio = this.stats.sampleRate > 0 && this.stats.channels > 0;
    const audioClockStarted = hasAudio && this.audioCtx !== null && this.audioOriginCtxTime !== null;
    const audioHeadroomSec = audioClockStarted
      ? this.nextAudioEndTime - this.audioCtx!.currentTime
      : hasAudio
        ? 0
        : Infinity;
    const tailPts =
      this.videoQueue.length > 0 ? this.videoQueue[this.videoQueue.length - 1]!.ptsMs : this.stats.lastPtsMs;

    const action = selectMoviePullAction({
      framesRendered: this.stats.framesRendered,
      hasAudio,
      audioClockStarted,
      audioHeadroomSec,
      lastAudioPullStalled: this.lastAudioPullStalled,
      videoQueueLength: this.videoQueue.length,
      tailVideoPtsMs: tailPts,
      clockMs,
    });
    if (action.type === 'pullAudio') {
      this.requestAudioPull(action.targetPtsMs);
    } else if (action.type === 'pullVideo') {
      this.requestNextPull(action.targetPtsMs);
    }
  }

  private startRenderLoop(onEnded: () => void): void {
    const step = () => {
      if (this.stopped) return;
      const clockMs = this.getClockMs();

      let latestDue: Yuv420Frame | null = null;
      while (this.videoQueue.length > 0 && this.videoQueue[0]!.ptsMs <= clockMs + 16) {
        latestDue = this.videoQueue.shift()!;
      }
      if (latestDue) {
        this.renderYuvFrame(latestDue);
      } else if (this.renderer && this.stats.framesRendered > 0) {
        // Re-blit current YUV textures every RAF since WebGL2 uses preserveDrawingBuffer: false.
        this.renderer.renderFrame(performance.now());
      }

      this.maybePullMore();

      if (this.eof && this.videoQueue.length === 0 && !this.endSignaled) {
        const audioDone =
          !this.audioCtx ||
          this.audioCtx.state !== 'running' ||
          this.nextAudioEndTime === 0 ||
          this.audioCtx.currentTime >= this.nextAudioEndTime - 0.04;
        if (audioDone) {
          this.endSignaled = true;
          onEnded();
          return;
        }
      }

      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  stop(): void {
    this.stopped = true;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    for (const src of Array.from(this.activeSources)) {
      try {
        src.onended = null;
        src.stop(0);
        src.disconnect();
      } catch {
        // Ignore.
      }
    }
    this.activeSources.clear();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.gainNode = null;
    }
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'close' } satisfies MovieWorkerCommand);
      } catch {
        // Ignore.
      }
    }
    this.ioHandle?.detach();
    this.ioHandle = null;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.renderer) {
      this.renderer.clearMovieFrame();
      this.renderer.detach();
      this.renderer = null;
    }
    if (this.glCtx) {
      try {
        this.glCtx.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        // Ignore if context already lost or extension unavailable.
      }
      this.glCtx = null;
    }
    this.videoQueue = [];
    this.pullInflight = false;
    this.lastAudioPullStalled = false;
  }
}
