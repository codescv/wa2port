import type { EngineEvent, ResourceSlice, VoiceRef } from '@wa2port/engine';
import type { Wa2AudioEngine } from '@wa2port/platform';
import type { MainThreadIoProxyServer, WorkerIoClientHandle } from '../io/io-proxy-server.js';
import { isWorkerIoCancelRequest, isWorkerIoReadRequest, type WorkerIoMessageEndpoint } from '../io/protocol.js';
import { AudioDecodeWorkerCore } from './audio-decode-core.js';
import {
  AUDIO_TOTAL_BUDGET_BYTES,
  PCM_LRU_BUDGET_BYTES,
  PcmLruCache,
  SE_ONESHOT_CHANNEL,
  SHORT_CLIP_MAX_SEC,
  STREAM_RING_BUDGET_BYTES,
  type CachedPcmClip,
} from './pcm-lru.js';
import type { AudioCodec, AudioWorkerCommand, AudioWorkerMessage } from './protocol.js';
import {
  DEFAULT_RING_SECONDS,
  loadStreamWorkletModule,
  STREAM_CHUNK_FRAMES,
  WORKLET_PROCESSOR_NAME,
  type AudioWorkletHostLike,
} from './stream-worklet.js';
import type { VorbisDecoderFactory } from './vorbis-adapter.js';

/** Minimal asset lookup interface (structurally compatible with `Wa2AssetsApi`). */
export interface AudioAssetResolver {
  audio(group: string, name: string): ResourceSlice | null;
}

export interface GainParamLike {
  value: number;
  setValueAtTime?(value: number, startTime: number): void;
  linearRampToValueAtTime?(value: number, endTime: number): void;
  cancelScheduledValues?(startTime: number): void;
}

export interface GainNodeLike {
  readonly gain: GainParamLike;
  connect(dest: unknown): void;
  disconnect(): void;
}

export interface AudioBufferLike {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  copyToChannel(source: Float32Array, channelNumber: number): void;
}

export interface BufferSourceNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  onended: (() => void) | null;
  connect(dest: unknown): void;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface WorkletPortLike {
  onmessage: ((ev: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

export interface WorkletNodeLike {
  readonly port: WorkletPortLike;
  connect(dest: unknown): void;
  disconnect(): void;
}

export interface AudioContextLike extends AudioWorkletHostLike {
  readonly state: AudioContextState;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: unknown;
  createGain(): GainNodeLike;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): BufferSourceNodeLike;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
}

export interface WebAudioEngineOptions {
  readonly assets: AudioAssetResolver;
  /** Main-thread I/O proxy server attached to the audio decode worker. */
  readonly ioServer?: MainThreadIoProxyServer;
  /** Optional custom `AudioContext` factory (defaults to browser `AudioContext`). */
  readonly createAudioContext?: () => AudioContextLike;
  /** Optional custom `AudioWorkletNode` factory (for tests). */
  readonly createWorkletNode?: (
    ctx: AudioContextLike,
    name: string,
    options: { numberOfInputs: number; numberOfOutputs: number; outputChannelCount: number[]; processorOptions: Record<string, unknown> },
  ) => WorkletNodeLike;
  /** Optional injected worker endpoint. */
  readonly workerEndpoint?: WorkerIoMessageEndpoint;
  readonly onDisposeWorker?: () => void;
  /** Run decode worker in-process (defaults to `true` when `Worker` is undefined). */
  readonly inProcessWorker?: boolean;
  /** Optional Vorbis factory when running in-process (e.g. `wa2vorbis.wasm` adapter or test stub). */
  readonly vorbisFactory?: VorbisDecoderFactory;
  /** Short-clip PCM LRU budget (clamped to `<= 32 MB`). */
  readonly pcmLruBudgetBytes?: number;
}

type BusKind = 'BGM' | 'SE' | 'VOICE';

interface OpenedStreamInfo {
  readonly sampleRate: number;
  readonly channels: number;
  readonly totalFrames: number;
  readonly durationSec: number;
}

interface PendingChunk {
  readonly pcm: Float32Array;
  readonly eof: boolean;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function codecFromName(name: string): AudioCodec {
  return name.toLowerCase().endsWith('.wav') ? 'wav' : 'ogg';
}

function sliceCacheKey(group: string, slice: ResourceSlice): string {
  return `${group.toUpperCase()}:${slice.relPath}:${slice.offset}:${slice.length}`;
}

function createInProcessAudioWorker(vorbisFactory?: VorbisDecoderFactory): {
  endpoint: WorkerIoMessageEndpoint;
  dispose: () => void;
} {
  const mainListeners = new Set<(ev: MessageEvent<unknown>) => void>();
  const workerListeners = new Set<(ev: MessageEvent<unknown>) => void>();
  const mainSide: WorkerIoMessageEndpoint = {
    postMessage(message: unknown) {
      queueMicrotask(() => {
        for (const l of workerListeners) l({ data: message } as MessageEvent<unknown>);
      });
    },
    addEventListener(_t, l) {
      mainListeners.add(l);
    },
    removeEventListener(_t, l) {
      mainListeners.delete(l);
    },
  };
  const workerSide: WorkerIoMessageEndpoint = {
    postMessage(message: unknown) {
      queueMicrotask(() => {
        for (const l of mainListeners) l({ data: message } as MessageEvent<unknown>);
      });
    },
    addEventListener(_t, l) {
      workerListeners.add(l);
    },
    removeEventListener(_t, l) {
      workerListeners.delete(l);
    },
  };
  const core = new AudioDecodeWorkerCore(
    workerSide,
    vorbisFactory ? { vorbisFactory } : {},
  );
  return { endpoint: mainSide, dispose: () => core.dispose() };
}

class DecodeWorkerBridge {
  private nextStreamId = 1;
  private readonly pendingOpen = new Map<
    number,
    { resolve: (info: OpenedStreamInfo) => void; reject: (err: Error) => void }
  >();
  private readonly pendingPull = new Map<
    number,
    Array<{ resolve: (chunk: PendingChunk) => void; reject: (err: Error) => void }>
  >();
  private readonly listener: (ev: MessageEvent<unknown>) => void;
  private disposed = false;

  constructor(private readonly endpoint: WorkerIoMessageEndpoint) {
    this.listener = (ev: MessageEvent<unknown>) => this.onMessage(ev.data);
    this.endpoint.addEventListener('message', this.listener);
  }

  openStream(slice: ResourceSlice, loop: boolean): { streamId: number; promise: Promise<OpenedStreamInfo> } {
    const streamId = this.nextStreamId++;
    const promise = new Promise<OpenedStreamInfo>((resolve, reject) => {
      if (this.disposed) {
        reject(new Error('Audio decode worker disposed'));
        return;
      }
      this.pendingOpen.set(streamId, { resolve, reject });
      const cmd: AudioWorkerCommand = {
        type: 'openStream',
        streamId,
        codec: codecFromName(slice.name),
        path: slice.relPath,
        offset: slice.offset,
        length: slice.length,
        loop,
      };
      this.endpoint.postMessage(cmd);
    });
    return { streamId, promise };
  }

  pullChunk(streamId: number, frames = STREAM_CHUNK_FRAMES): Promise<PendingChunk> {
    if (this.disposed) return Promise.reject(new Error('Audio decode worker disposed'));
    return new Promise<PendingChunk>((resolve, reject) => {
      const q = this.pendingPull.get(streamId) ?? [];
      q.push({ resolve, reject });
      this.pendingPull.set(streamId, q);
      this.endpoint.postMessage({ type: 'pullChunk', streamId, frames } satisfies AudioWorkerCommand);
    });
  }

  closeStream(streamId: number): void {
    const open = this.pendingOpen.get(streamId);
    if (open) {
      this.pendingOpen.delete(streamId);
      open.reject(new Error('Stream closed'));
    }
    const pulls = this.pendingPull.get(streamId);
    if (pulls) {
      this.pendingPull.delete(streamId);
      for (const p of pulls) p.reject(new Error('Stream closed'));
    }
    if (!this.disposed) {
      try {
        this.endpoint.postMessage({ type: 'closeStream', streamId } satisfies AudioWorkerCommand);
      } catch {
        // Ignore terminated worker.
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endpoint.removeEventListener('message', this.listener);
    for (const p of this.pendingOpen.values()) p.reject(new Error('Audio decode worker disposed'));
    this.pendingOpen.clear();
    for (const list of this.pendingPull.values()) {
      for (const p of list) p.reject(new Error('Audio decode worker disposed'));
    }
    this.pendingPull.clear();
  }

  private onMessage(raw: unknown): void {
    if (this.disposed) return;
    if (isWorkerIoReadRequest(raw) || isWorkerIoCancelRequest(raw)) return;
    if (typeof raw !== 'object' || raw === null) return;
    const msg = raw as AudioWorkerMessage;
    if (msg.type === 'streamOpened') {
      const p = this.pendingOpen.get(msg.streamId);
      if (p) {
        this.pendingOpen.delete(msg.streamId);
        p.resolve({
          sampleRate: msg.sampleRate,
          channels: msg.channels,
          totalFrames: msg.totalFrames ?? -1,
          durationSec: msg.durationSec ?? -1,
        });
      }
    } else if (msg.type === 'pcmChunk') {
      const q = this.pendingPull.get(msg.streamId);
      const p = q?.shift();
      if (q && q.length === 0) this.pendingPull.delete(msg.streamId);
      if (p) p.resolve({ pcm: msg.pcmInterleavedF32, eof: msg.eof });
    } else if (msg.type === 'streamError') {
      const err = new Error(msg.message);
      const open = this.pendingOpen.get(msg.streamId);
      if (open) {
        this.pendingOpen.delete(msg.streamId);
        open.reject(err);
      }
      const q = this.pendingPull.get(msg.streamId);
      if (q) {
        this.pendingPull.delete(msg.streamId);
        for (const p of q) p.reject(err);
      }
    }
  }
}

interface ActiveTrack {
  readonly id: number;
  readonly key: string;
  readonly kind: BusKind;
  readonly loop: boolean;
  readonly gainNode: GainNodeLike | null;
  readonly mode: 'pending' | 'buffer' | 'stream';
  level: number;
  ringBytes: number;
  activeStreamId: number | null;
  queuedLoopStreamId: number | null;
  workletNode: WorkletNodeLike | null;
  bufferSource: BufferSourceNodeLike | null;
  fadeTimer: ReturnType<typeof setTimeout> | null;
  fadeDone: (() => void) | null;
  pulling: boolean;
  dead: boolean;
  /** Debug/test counter of how many times `intro` promoted seamlessly into `loop`. */
  loopPromotions: number;
  /** Debug/test history of fade targets. */
  fadeTarget: number;
}

/**
 * Streaming WebAudio 3-bus engine implementing `Wa2AudioEngine` (`MIGRATION_PLAN.md` §(c.5), §(e.3))
 * and matching `AudioEngine.kt` semantics verbatim.
 */
export class WebAudioEngine implements Wa2AudioEngine {
  private readonly assets: AudioAssetResolver;
  private readonly createCtxFn: (() => AudioContextLike) | null;
  private readonly createWorkletFn: WebAudioEngineOptions['createWorkletNode'] | null;
  private readonly workerEndpoint: WorkerIoMessageEndpoint;
  private readonly disposeWorkerFn: (() => void) | null;
  private readonly ioHandle: WorkerIoClientHandle | null;
  private readonly bridge: DecodeWorkerBridge;
  private readonly pcmLru: PcmLruCache;

  private ctx: AudioContextLike | null = null;
  private workletReady = false;
  private workletLoadPromise: Promise<void> | null = null;
  private bgmBus: GainNodeLike | null = null;
  private seBus: GainNodeLike | null = null;
  private voiceBus: GainNodeLike | null = null;

  private bgmMaster = 1;
  private seMaster = 1;
  private voiceMaster = 1;

  private unlocked = false;
  private paused = false;
  private disposed = false;
  private voicePlaying = false;

  private nextTrackId = 1;
  private bgm: ActiveTrack | null = null;
  private readonly fadingOut = new Set<ActiveTrack>();
  private voice: ActiveTrack | null = null;
  private readonly seChannels = new Map<number, ActiveTrack>();
  private readonly oneShots = new Set<ActiveTrack>();
  private streamRingBytes = 0;

  constructor(options: WebAudioEngineOptions) {
    this.assets = options.assets;
    this.createCtxFn = options.createAudioContext ?? null;
    this.createWorkletFn = options.createWorkletNode ?? null;
    this.pcmLru = new PcmLruCache(options.pcmLruBudgetBytes ?? PCM_LRU_BUDGET_BYTES);

    if (options.workerEndpoint) {
      this.workerEndpoint = options.workerEndpoint;
      this.disposeWorkerFn = options.onDisposeWorker ?? null;
    } else if (options.inProcessWorker || typeof Worker === 'undefined') {
      const local = createInProcessAudioWorker(options.vorbisFactory);
      this.workerEndpoint = local.endpoint;
      this.disposeWorkerFn = local.dispose;
    } else {
      const worker = new Worker(new URL('./audio-decode-worker.ts', import.meta.url), {
        type: 'module',
      });
      this.workerEndpoint = worker as unknown as WorkerIoMessageEndpoint;
      this.disposeWorkerFn = () => worker.terminate();
    }

    this.ioHandle = options.ioServer ? options.ioServer.attach(this.workerEndpoint) : null;
    this.bridge = new DecodeWorkerBridge(this.workerEndpoint);
  }

  get isVoicePlaying(): boolean {
    return this.voicePlaying;
  }

  async unlock(): Promise<void> {
    if (this.disposed) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Browser may still require a user gesture; keep unlocked false.
        return;
      }
    }
    this.unlocked = true;
    await this.ensureWorklet(ctx);
    if (!this.paused) {
      for (const track of this.allTracks()) {
        track.workletNode?.port.postMessage({ type: 'pause', paused: false });
      }
    }
  }

  /** Volumes are `0..100` Ints matching `SettingsV2`. */
  setVolumes(bgm: number, se: number, voice: number): void {
    this.bgmMaster = clamp01(bgm / 100);
    this.seMaster = clamp01(se / 100);
    this.voiceMaster = clamp01(voice / 100);
    this.applyBusVolumes();
  }

  handle(event: EngineEvent): void {
    if (this.disposed) return;
    switch (event.kind) {
      case 'PlayBgm':
        this.playBgm(event);
        return;
      case 'StopBgm':
        if (this.bgm) {
          this.fadeOutAndRelease(this.bgm, event.fadeMs);
          this.bgm = null;
        }
        return;
      case 'PlaySe':
        this.playSe(event);
        return;
      case 'StopSe': {
        const existing = this.seChannels.get(event.channel);
        if (existing) {
          this.seChannels.delete(event.channel);
          this.fadeOutAndRelease(existing, event.fadeMs);
        }
        return;
      }
      case 'SeVolume': {
        const existing = this.seChannels.get(event.channel);
        if (existing) {
          this.fadeTrackTo(existing, clamp01(event.volume / 255), event.fadeMs);
        }
        return;
      }
      case 'PlayVoice':
        this.playVoice(event.voice);
        return;
      case 'StopVoice':
        this.stopVoice();
        return;
      default:
        return;
    }
  }

  replayVoice(ref: VoiceRef): void {
    if (this.disposed) return;
    this.playVoice(ref);
  }

  pause(): void {
    if (this.disposed) return;
    this.paused = true;
    for (const track of this.allTracks()) {
      track.workletNode?.port.postMessage({ type: 'pause', paused: true });
    }
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  }

  resume(): void {
    if (this.disposed) return;
    this.paused = false;
    for (const track of this.allTracks()) {
      track.workletNode?.port.postMessage({ type: 'pause', paused: false });
    }
    if (this.ctx && this.unlocked && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  stopAll(): void {
    for (const track of this.allTracks()) {
      this.releaseTrack(track);
    }
    this.bgm = null;
    this.voice = null;
    this.fadingOut.clear();
    this.seChannels.clear();
    this.oneShots.clear();
    this.voicePlaying = false;
  }

  getMemoryStats(): { pcmLruBytes: number; streamRingBytes: number; budgetBytes: number } {
    return {
      pcmLruBytes: this.pcmLru.bytes,
      streamRingBytes: this.streamRingBytes,
      budgetBytes: AUDIO_TOTAL_BUDGET_BYTES,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopAll();
    this.pcmLru.clear();
    this.bridge.dispose();
    this.ioHandle?.detach();
    this.disposeWorkerFn?.();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.bgmBus = null;
    this.seBus = null;
    this.voiceBus = null;
  }

  /** Read-only snapshot of active track state for deterministic diagnostics & tests. */
  getDebugState(): {
    bgm: { id: number; key: string; level: number; fadeTarget: number; mode: string; loopPromotions: number; hasQueuedLoop: boolean } | null;
    fadingOutCount: number;
    seChannels: Readonly<Record<number, { id: number; key: string; level: number; fadeTarget: number; mode: string }>>;
    oneShotCount: number;
    voice: { id: number; key: string; mode: string } | null;
    busVolumes: { bgm: number; se: number; voice: number };
    paused: boolean;
    unlocked: boolean;
  } {
    const seObj: Record<number, { id: number; key: string; level: number; fadeTarget: number; mode: string }> = {};
    for (const [ch, t] of this.seChannels.entries()) {
      seObj[ch] = { id: t.id, key: t.key, level: t.level, fadeTarget: t.fadeTarget, mode: t.mode };
    }
    return {
      bgm: this.bgm
        ? {
            id: this.bgm.id,
            key: this.bgm.key,
            level: this.bgm.level,
            fadeTarget: this.bgm.fadeTarget,
            mode: this.bgm.mode,
            loopPromotions: this.bgm.loopPromotions,
            hasQueuedLoop: this.bgm.queuedLoopStreamId !== null,
          }
        : null,
      fadingOutCount: this.fadingOut.size,
      seChannels: seObj,
      oneShotCount: this.oneShots.size,
      voice: this.voice ? { id: this.voice.id, key: this.voice.key, mode: this.voice.mode } : null,
      busVolumes: { bgm: this.bgmMaster, se: this.seMaster, voice: this.voiceMaster },
      paused: this.paused,
      unlocked: this.unlocked,
    };
  }

  private ensureContext(): AudioContextLike | null {
    if (this.ctx) return this.ctx;
    if (this.createCtxFn) {
      this.ctx = this.createCtxFn();
    } else if (typeof window !== 'undefined') {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      this.ctx = new Ctor() as unknown as AudioContextLike;
    } else {
      return null;
    }
    this.bgmBus = this.ctx.createGain();
    this.seBus = this.ctx.createGain();
    this.voiceBus = this.ctx.createGain();
    this.bgmBus.connect(this.ctx.destination);
    this.seBus.connect(this.ctx.destination);
    this.voiceBus.connect(this.ctx.destination);
    this.applyBusVolumes();
    if (this.ctx.state === 'running') {
      this.unlocked = true;
    }
    return this.ctx;
  }

  private ensureWorklet(ctx: AudioContextLike): Promise<void> {
    if (this.workletReady) return Promise.resolve();
    if (this.workletLoadPromise) return this.workletLoadPromise;
    if (!ctx.audioWorklet) return Promise.resolve();
    this.workletLoadPromise = loadStreamWorkletModule(ctx)
      .then(() => {
        this.workletReady = true;
      })
      .catch(() => {
        // Leave `workletReady = false`; streams degrade gracefully without throwing.
      });
    return this.workletLoadPromise;
  }

  private busFor(kind: BusKind): GainNodeLike | null {
    switch (kind) {
      case 'BGM':
        return this.bgmBus;
      case 'SE':
        return this.seBus;
      case 'VOICE':
        return this.voiceBus;
    }
  }

  private applyBusVolumes(): void {
    const now = this.ctx?.currentTime ?? 0;
    const setGain = (node: GainNodeLike | null, v: number) => {
      if (!node) return;
      if (node.gain.setValueAtTime) node.gain.setValueAtTime(v, now);
      else node.gain.value = v;
    };
    setGain(this.bgmBus, this.bgmMaster);
    setGain(this.seBus, this.seMaster);
    setGain(this.voiceBus, this.voiceMaster);
  }

  private allTracks(): ActiveTrack[] {
    const out: ActiveTrack[] = [];
    if (this.bgm) out.push(this.bgm);
    if (this.voice) out.push(this.voice);
    for (const t of this.fadingOut) out.push(t);
    for (const t of this.seChannels.values()) out.push(t);
    for (const t of this.oneShots) out.push(t);
    return out;
  }

  private createTrack(key: string, kind: BusKind, loop: boolean, initialLevel: number): ActiveTrack {
    const ctx = this.ensureContext();
    let gainNode: GainNodeLike | null = null;
    if (ctx) {
      gainNode = ctx.createGain();
      const bus = this.busFor(kind);
      if (bus) gainNode.connect(bus);
      if (gainNode.gain.setValueAtTime) gainNode.gain.setValueAtTime(initialLevel, ctx.currentTime);
      else gainNode.gain.value = initialLevel;
    }
    return {
      id: this.nextTrackId++,
      key,
      kind,
      loop,
      gainNode,
      mode: 'pending',
      level: initialLevel,
      ringBytes: 0,
      activeStreamId: null,
      queuedLoopStreamId: null,
      workletNode: null,
      bufferSource: null,
      fadeTimer: null,
      fadeDone: null,
      pulling: false,
      dead: false,
      loopPromotions: 0,
      fadeTarget: initialLevel,
    };
  }

  private fadeTrackTo(track: ActiveTrack, target: number, fadeMs: number, done?: () => void): void {
    if (track.dead) return;
    if (track.fadeTimer !== null) {
      clearTimeout(track.fadeTimer);
      track.fadeTimer = null;
    }
    track.fadeDone = null;
    const clamped = clamp01(target);
    track.fadeTarget = clamped;
    const ms = Math.max(0, fadeMs);

    if (ms === 0) {
      track.level = clamped;
      if (track.gainNode) {
        const now = this.ctx?.currentTime ?? 0;
        track.gainNode.gain.cancelScheduledValues?.(now);
        if (track.gainNode.gain.setValueAtTime) track.gainNode.gain.setValueAtTime(clamped, now);
        else track.gainNode.gain.value = clamped;
      }
      done?.();
      return;
    }

    if (track.gainNode && this.ctx) {
      const now = this.ctx.currentTime;
      track.gainNode.gain.cancelScheduledValues?.(now);
      track.gainNode.gain.setValueAtTime?.(track.level, now);
      track.gainNode.gain.linearRampToValueAtTime?.(clamped, now + ms / 1000);
    }
    track.fadeDone = done ?? null;
    track.fadeTimer = setTimeout(() => {
      track.fadeTimer = null;
      if (track.dead) return;
      track.level = clamped;
      const cb = track.fadeDone;
      track.fadeDone = null;
      cb?.();
    }, ms);
  }

  private fadeOutAndRelease(track: ActiveTrack, fadeMs: number): void {
    if (track.dead) return;
    if (fadeMs <= 0) {
      this.releaseTrack(track);
      return;
    }
    this.fadingOut.add(track);
    this.fadeTrackTo(track, 0, fadeMs, () => {
      this.fadingOut.delete(track);
      this.releaseTrack(track);
    });
  }

  private playBgm(e: Extract<EngineEvent, { kind: 'PlayBgm' }>): void {
    const volume = clamp01(e.volume / 255);
    const cur = this.bgm;
    // Exact `AudioEngine.kt:138-142`: same loop key adjusts volume only.
    if (cur && cur.key === e.loop) {
      this.fadeTrackTo(cur, volume, e.fadeMs);
      return;
    }
    if (cur) {
      this.fadeOutAndRelease(cur, e.fadeMs);
      this.bgm = null;
    }
    const loopSlice = this.assets.audio('BGM', e.loop);
    if (!loopSlice) return;
    const introSlice = e.intro ? this.assets.audio('BGM', e.intro) : null;

    const initial = e.fadeMs > 0 ? 0 : volume;
    const track = this.createTrack(e.loop, 'BGM', true, initial);
    this.bgm = track;
    if (e.fadeMs > 0) this.fadeTrackTo(track, volume, e.fadeMs);

    void this.startStreamingTrack(track, introSlice ?? loopSlice, introSlice ? loopSlice : null, () => {
      if (this.bgm === track) this.bgm = null;
      this.releaseTrack(track);
    });
  }

  private playSe(e: Extract<EngineEvent, { kind: 'PlaySe' }>): void {
    const slice = this.assets.audio('SE', e.name);
    if (!slice) return;
    const volume = clamp01(e.volume / 255);
    const initial = e.fadeMs > 0 ? 0 : volume;
    const track = this.createTrack(e.name, 'SE', e.loop, initial);

    const isOneShot = e.channel === SE_ONESHOT_CHANNEL && !e.loop;
    if (isOneShot) {
      this.oneShots.add(track);
    } else {
      const prev = this.seChannels.get(e.channel);
      if (prev) this.releaseTrack(prev);
      this.seChannels.set(e.channel, track);
    }
    if (e.fadeMs > 0) this.fadeTrackTo(track, volume, e.fadeMs);

    const onEnded = () => {
      if (isOneShot) {
        this.oneShots.delete(track);
      } else if (this.seChannels.get(e.channel) === track) {
        this.seChannels.delete(e.channel);
      }
      this.releaseTrack(track);
    };

    if (e.loop) {
      void this.startStreamingTrack(track, slice, null, onEnded);
    } else {
      void this.startTieredClip(track, 'SE', slice, onEnded);
    }
  }

  private playVoice(ref: VoiceRef): void {
    this.stopVoice();
    const slice = this.assets.audio('VOICE', ref.file);
    if (!slice) return;
    const track = this.createTrack(ref.file, 'VOICE', false, 1);
    this.voice = track;
    this.voicePlaying = true;

    const onEnded = () => {
      if (this.voice === track) {
        this.voice = null;
        this.voicePlaying = false;
      }
      this.releaseTrack(track);
    };
    void this.startTieredClip(track, 'VOICE', slice, onEnded);
  }

  private stopVoice(): void {
    if (this.voice) {
      this.releaseTrack(this.voice);
      this.voice = null;
    }
    this.voicePlaying = false;
  }

  private async startTieredClip(
    track: ActiveTrack,
    group: 'SE' | 'VOICE',
    slice: ResourceSlice,
    onEnded: () => void,
  ): Promise<void> {
    const cacheKey = sliceCacheKey(group, slice);
    const cached = this.pcmLru.get(cacheKey);
    if (cached) {
      this.playCachedBuffer(track, cached, onEnded);
      return;
    }

    const opened = this.bridge.openStream(slice, false);
    track.activeStreamId = opened.streamId;
    try {
      const info = await opened.promise;
      if (track.dead) {
        this.bridge.closeStream(opened.streamId);
        return;
      }
      const isShort =
        info.durationSec >= 0 &&
        info.durationSec <= SHORT_CLIP_MAX_SEC &&
        info.totalFrames >= 0 &&
        info.totalFrames * info.channels * 4 <= this.pcmLru.budgetBytes;

      if (isShort) {
        const clip = await this.drainStreamToClip(opened.streamId, info);
        this.bridge.closeStream(opened.streamId);
        track.activeStreamId = null;
        if (track.dead) return;
        this.pcmLru.set(cacheKey, clip);
        this.playCachedBuffer(track, clip, onEnded);
        return;
      }

      await this.attachWorkletStream(track, info, null, onEnded);
    } catch {
      if (!track.dead) onEnded();
    }
  }

  private async startStreamingTrack(
    track: ActiveTrack,
    primarySlice: ResourceSlice,
    queuedLoopSlice: ResourceSlice | null,
    onEnded: () => void,
  ): Promise<void> {
    const primaryLoops = queuedLoopSlice === null && track.loop;
    const primary = this.bridge.openStream(primarySlice, primaryLoops);
    track.activeStreamId = primary.streamId;

    const queued = queuedLoopSlice ? this.bridge.openStream(queuedLoopSlice, true) : null;
    if (queued) track.queuedLoopStreamId = queued.streamId;

    try {
      const info = await primary.promise;
      if (queued) {
        // Ensure loop stream opens cleanly before intro completes (ignore errors until promotion).
        queued.promise.catch(() => {
          if (track.queuedLoopStreamId === queued.streamId) {
            track.queuedLoopStreamId = null;
          }
        });
      }
      if (track.dead) return;
      await this.attachWorkletStream(track, info, track.queuedLoopStreamId, onEnded);
    } catch {
      if (!track.dead) onEnded();
    }
  }

  private async drainStreamToClip(
    streamId: number,
    info: OpenedStreamInfo,
  ): Promise<CachedPcmClip> {
    const chunks: Float32Array[] = [];
    let totalSamples = 0;
    while (true) {
      const res = await this.bridge.pullChunk(streamId, STREAM_CHUNK_FRAMES);
      if (res.pcm.length > 0) {
        chunks.push(res.pcm);
        totalSamples += res.pcm.length;
      }
      if (res.eof || res.pcm.length === 0) break;
    }
    const merged = new Float32Array(totalSamples);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.length;
    }
    const lengthFrames = info.channels > 0 ? Math.floor(totalSamples / info.channels) : 0;
    return {
      sampleRate: info.sampleRate,
      channels: info.channels,
      lengthFrames,
      durationSec: info.sampleRate > 0 ? lengthFrames / info.sampleRate : 0,
      pcmInterleavedF32: merged,
      byteLength: merged.byteLength,
    };
  }

  private playCachedBuffer(track: ActiveTrack, clip: CachedPcmClip, onEnded: () => void): void {
    if (track.dead) return;
    (track as { mode: ActiveTrack['mode'] }).mode = 'buffer';
    const ctx = this.ctx;
    if (!ctx || !track.gainNode || clip.lengthFrames === 0) {
      onEnded();
      return;
    }
    const buf = ctx.createBuffer(clip.channels, clip.lengthFrames, clip.sampleRate);
    const chData = new Float32Array(clip.lengthFrames);
    for (let c = 0; c < clip.channels; c++) {
      for (let f = 0; f < clip.lengthFrames; f++) {
        chData[f] = clip.pcmInterleavedF32[f * clip.channels + c]!;
      }
      buf.copyToChannel(chData, c);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = track.loop;
    src.connect(track.gainNode);
    src.onended = () => {
      if (!track.dead && !track.loop) onEnded();
    };
    track.bufferSource = src;
    src.start(0);
  }

  private async attachWorkletStream(
    track: ActiveTrack,
    info: OpenedStreamInfo,
    queuedLoopId: number | null,
    onEnded: () => void,
  ): Promise<void> {
    if (track.dead) return;
    (track as { mode: ActiveTrack['mode'] }).mode = 'stream';
    track.queuedLoopStreamId = queuedLoopId;

    const channels = Math.max(1, info.channels);
    const desiredFrames = Math.max(STREAM_CHUNK_FRAMES * 2, Math.round(info.sampleRate * DEFAULT_RING_SECONDS));
    let ringBytes = desiredFrames * channels * 4;
    this.reserveRingBudget(ringBytes);
    if (this.streamRingBytes + ringBytes > STREAM_RING_BUDGET_BYTES) {
      const avail = Math.max(STREAM_CHUNK_FRAMES * channels * 4, STREAM_RING_BUDGET_BYTES - this.streamRingBytes);
      ringBytes = Math.min(ringBytes, avail);
    }
    const capacityFrames = Math.max(1024, Math.floor(ringBytes / (channels * 4)));
    track.ringBytes = capacityFrames * channels * 4;
    this.streamRingBytes += track.ringBytes;

    const ctx = this.ctx;
    if (ctx && track.gainNode) {
      await this.ensureWorklet(ctx);
      if (track.dead) return;
      if (this.createWorkletFn || (this.workletReady && typeof AudioWorkletNode !== 'undefined')) {
        const opts = {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [channels],
          processorOptions: {
            channels,
            capacityFrames,
            lowWaterFrames: Math.floor(capacityFrames * 0.5),
            paused: this.paused,
          },
        };
        const node: WorkletNodeLike = this.createWorkletFn
          ? this.createWorkletFn(ctx, WORKLET_PROCESSOR_NAME, opts)
          : (new AudioWorkletNode(ctx as unknown as BaseAudioContext, WORKLET_PROCESSOR_NAME, opts) as unknown as WorkletNodeLike);
        node.connect(track.gainNode);
        node.port.onmessage = (ev: MessageEvent<unknown>) => {
          if (track.dead) return;
          const m = ev.data as { type?: string };
          if (m?.type === 'needData') {
            void this.pumpStream(track, onEnded);
          } else if (m?.type === 'ended') {
            onEnded();
          }
        };
        track.workletNode = node;
      }
    }

    // Prime the ring buffer with the initial chunk(s) immediately.
    void this.pumpStream(track, onEnded);
  }

  private async pumpStream(track: ActiveTrack, onEnded: () => void): Promise<void> {
    if (track.dead || track.pulling || track.activeStreamId === null) return;
    track.pulling = true;
    try {
      const sid = track.activeStreamId;
      const chunk = await this.bridge.pullChunk(sid, STREAM_CHUNK_FRAMES);
      if (track.dead || track.activeStreamId !== sid) return;

      if (chunk.eof && track.queuedLoopStreamId !== null) {
        // Exact sample-boundary intro -> loop transition: push remaining intro samples with eof=false,
        // promote the already-opened loop stream, and immediately pull the next loop chunk.
        if (chunk.pcm.length > 0 && track.workletNode) {
          const buf = chunk.pcm.buffer;
          track.workletNode.port.postMessage({ type: 'push', pcm: chunk.pcm, eof: false }, [buf]);
        }
        this.bridge.closeStream(sid);
        const loopSid = track.queuedLoopStreamId;
        track.activeStreamId = loopSid;
        track.queuedLoopStreamId = null;
        track.loopPromotions++;

        const next = await this.bridge.pullChunk(loopSid, STREAM_CHUNK_FRAMES);
        if (track.dead || track.activeStreamId !== loopSid) return;
        if (track.workletNode) {
          track.workletNode.port.postMessage(
            { type: 'push', pcm: next.pcm, eof: next.eof },
            [next.pcm.buffer],
          );
        }
        return;
      }

      if (track.workletNode) {
        track.workletNode.port.postMessage(
          { type: 'push', pcm: chunk.pcm, eof: chunk.eof },
          [chunk.pcm.buffer],
        );
      } else if (chunk.eof) {
        onEnded();
      }
    } catch {
      if (!track.dead) onEnded();
    } finally {
      track.pulling = false;
    }
  }

  private reserveRingBudget(neededBytes: number): void {
    if (this.streamRingBytes + neededBytes <= STREAM_RING_BUDGET_BYTES) return;
    for (const old of Array.from(this.fadingOut)) {
      this.fadingOut.delete(old);
      this.releaseTrack(old);
      if (this.streamRingBytes + neededBytes <= STREAM_RING_BUDGET_BYTES) return;
    }
  }

  private releaseTrack(track: ActiveTrack): void {
    if (track.dead) return;
    track.dead = true;
    if (track.fadeTimer !== null) {
      clearTimeout(track.fadeTimer);
      track.fadeTimer = null;
    }
    track.fadeDone = null;
    if (track.activeStreamId !== null) {
      this.bridge.closeStream(track.activeStreamId);
      track.activeStreamId = null;
    }
    if (track.queuedLoopStreamId !== null) {
      this.bridge.closeStream(track.queuedLoopStreamId);
      track.queuedLoopStreamId = null;
    }
    if (track.workletNode) {
      try {
        track.workletNode.port.postMessage({ type: 'stop' });
        track.workletNode.disconnect();
      } catch {
        // Ignore.
      }
      track.workletNode = null;
    }
    if (track.bufferSource) {
      try {
        track.bufferSource.onended = null;
        track.bufferSource.stop(0);
        track.bufferSource.disconnect();
      } catch {
        // Ignore already-stopped source.
      }
      track.bufferSource = null;
    }
    if (track.gainNode) {
      try {
        track.gainNode.disconnect();
      } catch {
        // Ignore.
      }
    }
    if (track.ringBytes > 0) {
      this.streamRingBytes = Math.max(0, this.streamRingBytes - track.ringBytes);
      track.ringBytes = 0;
    }
  }
}
