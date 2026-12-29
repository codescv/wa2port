import { MemoryResourceSource, type ResourceSlice } from '@wa2port/engine';
import { describe, expect, it, vi } from 'vitest';
import { MainThreadIoProxyServer } from '../io/io-proxy-server.js';
import type { WorkerIoMessageEndpoint } from '../io/protocol.js';
import {
  AUDIO_TOTAL_BUDGET_BYTES,
  AudioDecodeWorkerCore,
  createStubVorbisFactory,
  createWasmVorbisFactory,
  DecodeWorkerBridge,
  decodeWavPcmSlice,
  loadStreamWorkletModule,
  parseOggVorbisHeaderInfo,
  parseWavHeader,
  PCM_LRU_BUDGET_BYTES,
  PcmLruCache,
  PcmRingBuffer,
  SE_ONESHOT_CHANNEL,
  SHORT_CLIP_MAX_SEC,
  WavNeedMoreDataError,
  WebAudioEngine,
  WORKLET_PROCESSOR_SOURCE,
  type AudioContextLike,
  type BufferSourceNodeLike,
  type WasmVorbisModuleLike,
  type WorkletNodeLike,
} from './index.js';

function makePcm16Wav(sampleRate: number, channels: number, frames: number, junkBytes = 0): Uint8Array {
  const dataLen = frames * channels * 2;
  const junkChunk = junkBytes > 0 ? 8 + junkBytes + (junkBytes & 1) : 0;
  const total = 12 + junkChunk + 24 + 8 + dataLen;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, total - 8, true);
  writeStr(8, 'WAVE');
  let p = 12;
  if (junkBytes > 0) {
    writeStr(p, 'JUNK');
    view.setUint32(p + 4, junkBytes, true);
    p += junkChunk;
  }
  writeStr(p, 'fmt ');
  view.setUint32(p + 4, 16, true);
  view.setUint16(p + 8, 1, true); // PCM
  view.setUint16(p + 10, channels, true);
  view.setUint32(p + 12, sampleRate, true);
  view.setUint32(p + 16, sampleRate * channels * 2, true);
  view.setUint16(p + 20, channels * 2, true);
  view.setUint16(p + 22, 16, true);
  p += 24;
  writeStr(p, 'data');
  view.setUint32(p + 4, dataLen, true);
  p += 8;
  for (let i = 0; i < frames * channels; i++) {
    view.setInt16(p + i * 2, (i % 16) * 1000 - 8000, true);
  }
  return out;
}

function makeFakeOggVorbis(sampleRate: number, channels: number, totalFrames: number): Uint8Array {
  // Page 0: BOS with 30-byte "\x01vorbis" identification header (27 + 1 + 30 = 58 B).
  // Page 1: EOS with granule position = totalFrames (27 B).
  const out = new Uint8Array(58 + 27);
  const view = new DataView(out.buffer);
  const writeOgg = (off: number) => {
    out[off] = 0x4f;
    out[off + 1] = 0x67;
    out[off + 2] = 0x67;
    out[off + 3] = 0x53;
  };
  writeOgg(0);
  out[26] = 1;
  out[27] = 30;
  out[28] = 0x01;
  const tag = 'vorbis';
  for (let i = 0; i < tag.length; i++) out[29 + i] = tag.charCodeAt(i);
  view.setUint32(35, 0, true); // version
  out[39] = channels;
  view.setUint32(40, sampleRate, true);

  writeOgg(58);
  out[63] = 0x04; // EOS
  view.setUint32(64, totalFrames >>> 0, true);
  view.setInt32(68, Math.floor(totalFrames / 0x1_0000_0000), true);
  return out;
}

function createMockAudioContext() {
  const sources: BufferSourceNodeLike[] = [];
  const worklets: Array<{ node: WorkletNodeLike; pushed: Array<{ len: number; eof: boolean }> }> = [];
  let state: AudioContextState = 'suspended';

  const ctx: AudioContextLike = {
    get state() {
      return state;
    },
    currentTime: 0,
    sampleRate: 48_000,
    destination: {},
    audioWorklet: {
      async addModule() {},
    },
    createGain() {
      const gain = { value: 1, setValueAtTime(v: number) { gain.value = v; }, linearRampToValueAtTime() {}, cancelScheduledValues() {} };
      return { gain, connect() {}, disconnect() {} };
    },
    createBuffer(channels, length, sampleRate) {
      return { numberOfChannels: channels, length, sampleRate, copyToChannel() {} };
    },
    createBufferSource() {
      const src: BufferSourceNodeLike = {
        buffer: null,
        loop: false,
        onended: null,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      };
      sources.push(src);
      return src;
    },
    async resume() {
      state = 'running';
    },
    async suspend() {
      state = 'suspended';
    },
    async close() {
      state = 'closed';
    },
  };

  const createWorkletNode = () => {
    const pushed: Array<{ len: number; eof: boolean }> = [];
    const node: WorkletNodeLike = {
      port: {
        onmessage: null,
        postMessage(msg: unknown) {
          const m = msg as { type?: string; pcm?: Float32Array; eof?: boolean };
          if (m?.type === 'push') {
            pushed.push({ len: m.pcm?.length ?? 0, eof: Boolean(m.eof) });
          }
        },
      },
      connect() {},
      disconnect() {},
    };
    worklets.push({ node, pushed });
    return node;
  };

  return { ctx, sources, worklets, createWorkletNode };
}

async function flushMicrotasks(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((r) => queueMicrotask(r));
  }
}

describe('WAV parser, Vorbis adapter, RingBuffer & PcmLru', () => {
  it('parses RIFF WAV headers across odd-padded JUNK chunks and requests more data when truncated', () => {
    const wav = makePcm16Wav(48_000, 2, 100, 5);
    expect(() => parseWavHeader(wav.subarray(0, 20), wav.byteLength)).toThrow(WavNeedMoreDataError);
    const hdr = parseWavHeader(wav, wav.byteLength);
    expect(hdr.sampleRate).toBe(48_000);
    expect(hdr.channels).toBe(2);
    expect(hdr.bitsPerSample).toBe(16);
    expect(hdr.totalFrames).toBe(100);
    const pcm = decodeWavPcmSlice(hdr, wav.subarray(hdr.dataOffset, hdr.dataOffset + 8));
    expect(pcm.length).toBe(4); // 2 stereo frames
  });

  it('parses OggS headers and wraps wa2vorbis.wasm Emscripten module with proper malloc/free', async () => {
    const ogg = makeFakeOggVorbis(44_100, 2, 88_200);
    expect(parseOggVorbisHeaderInfo(ogg)).toEqual({
      sampleRate: 44_100,
      channels: 2,
      totalFrames: 88_200,
    });

    const heap = new ArrayBuffer(4096);
    const freed: number[] = [];
    let nextPtr = 16;
    let decodedOnce = false;
    const mod: WasmVorbisModuleLike = {
      HEAPU8: new Uint8Array(heap),
      HEAP16: new Int16Array(heap),
      _malloc(size) {
        const p = nextPtr;
        nextPtr += (size + 7) & ~7;
        return p;
      },
      _free(ptr) {
        freed.push(ptr);
      },
      _vorbis_open() {
        return 1;
      },
      _vorbis_sample_rate() {
        return 44_100;
      },
      _vorbis_channels() {
        return 2;
      },
      _vorbis_total_frames() {
        return 4n;
      },
      _vorbis_decode_s16(_h, outPtr, maxFrames) {
        if (decodedOnce) return 0;
        decodedOnce = true;
        const n = Math.min(2, maxFrames);
        const view = new Int16Array(heap, outPtr, n * 2);
        view.set([16384, -16384, 8192, -8192]);
        return n;
      },
      _vorbis_rewind() {
        decodedOnce = false;
        return 1;
      },
      _vorbis_close() {},
    };

    const factory = createWasmVorbisFactory(async () => mod);
    const dec = await factory.open(ogg);
    expect(dec.sampleRate).toBe(44_100);
    const out = new Int16Array(8);
    expect(dec.decode(out, 4)).toBe(2);
    expect(Array.from(out.subarray(0, 4))).toEqual([16384, -16384, 8192, -8192]);
    expect(dec.decode(out, 4)).toBe(0);
    expect(dec.rewind()).toBe(true);
    expect(dec.decode(out, 4)).toBe(2);
    dec.close();
    expect(freed.length).toBe(2); // input buffer + output buffer
  });

  it('wraps PcmRingBuffer cleanly across boundary and zero-fills underrun', () => {
    const rb = new PcmRingBuffer(2, 4);
    expect(rb.write(new Float32Array([1, -1, 2, -2, 3, -3]))).toBe(3);
    const l = new Float32Array(2);
    const r = new Float32Array(2);
    expect(rb.readPlanar([l, r])).toBe(2);
    expect(Array.from(l)).toEqual([1, 2]);
    expect(Array.from(r)).toEqual([-1, -2]);
    expect(rb.write(new Float32Array([4, -4, 5, -5, 6, -6]))).toBe(3); // wraps
    const l2 = new Float32Array(5);
    const r2 = new Float32Array(5);
    expect(rb.readPlanar([l2, r2])).toBe(4);
    expect(Array.from(l2)).toEqual([3, 4, 5, 6, 0]);
  });

  it('caps PcmLruCache at 32 MB and skips clips > 10 s', () => {
    expect(PCM_LRU_BUDGET_BYTES).toBe(32 * 1024 * 1024);
    expect(SHORT_CLIP_MAX_SEC).toBe(10);
    const lru = new PcmLruCache(100);
    expect(
      lru.set('long', {
        sampleRate: 1,
        channels: 1,
        lengthFrames: 11,
        durationSec: 11,
        pcmInterleavedF32: new Float32Array(11),
        byteLength: 44,
      }),
    ).toBe(false);
    expect(
      lru.set('a', {
        sampleRate: 100,
        channels: 1,
        lengthFrames: 15,
        durationSec: 0.15,
        pcmInterleavedF32: new Float32Array(15),
        byteLength: 60,
      }),
    ).toBe(true);
    expect(
      lru.set('b', {
        sampleRate: 100,
        channels: 1,
        lengthFrames: 15,
        durationSec: 0.15,
        pcmInterleavedF32: new Float32Array(15),
        byteLength: 60,
      }),
    ).toBe(true);
    expect(lru.get('a')).toBeUndefined();
    expect(lru.bytes).toBe(60);
  });

  it('falls back to Blob URL when direct AudioWorklet addModule fails', async () => {
    const urls: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const revoked: string[] = [];
    URL.createObjectURL = () => 'blob:wa2-test-worklet';
    URL.revokeObjectURL = (u: string) => revoked.push(u);
    try {
      const ctx = {
        audioWorklet: {
          async addModule(url: string) {
            urls.push(url);
            if (!url.startsWith('blob:')) throw new Error('custom scheme rejected');
          },
        },
      };
      const mode = await loadStreamWorkletModule(ctx, {
        directUrl: 'https://localhost/assets/stream-worklet-processor.js',
        sourceCode: 'registerProcessor("wa2-pcm-ring-processor", class {});',
      });
      expect(mode).toBe('blob-fallback');
      expect(urls).toEqual([
        'https://localhost/assets/stream-worklet-processor.js',
        'blob:wa2-test-worklet',
      ]);
      expect(revoked).toEqual(['blob:wa2-test-worklet']);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});

describe('WebAudioEngine (AudioEngine.kt semantics)', () => {
  it('handles BGM same-key fade-only, intro->loop seamless chain, SE channel 8 vs replace, voice & budgets', async () => {
    vi.useFakeTimers();
    try {
      const introOgg = makeFakeOggVorbis(48_000, 2, 1000); // fits in 1 chunk -> immediate promotion!
      const loopOgg = makeFakeOggVorbis(48_000, 2, 48_000 * 60);
      const shortWav = makePcm16Wav(48_000, 1, 1000); // ~0.02 s -> PCM LRU buffer
      const longWav = makePcm16Wav(100, 1, 1500); // 15 s -> streamed via worklet
      const voiceOgg = makeFakeOggVorbis(48_000, 1, 2000);

      const source = new MemoryResourceSource({
        'BGM.PAK': new Uint8Array([...introOgg, ...loopOgg]),
        'SE.PAK': new Uint8Array([...shortWav, ...longWav]),
        'VOICE.PAK': voiceOgg,
      });
      const ioServer = new MainThreadIoProxyServer(source);
      const slices: Record<string, ResourceSlice> = {
        'BGM:bgm_a': { relPath: 'BGM.PAK', offset: 0, length: introOgg.byteLength, name: 'bgm_a.ogg' },
        'BGM:bgm_b': { relPath: 'BGM.PAK', offset: introOgg.byteLength, length: loopOgg.byteLength, name: 'bgm_b.ogg' },
        'SE:short': { relPath: 'SE.PAK', offset: 0, length: shortWav.byteLength, name: 'short.wav' },
        'SE:long': { relPath: 'SE.PAK', offset: shortWav.byteLength, length: longWav.byteLength, name: 'long.wav' },
        'VOICE:v1': { relPath: 'VOICE.PAK', offset: 0, length: voiceOgg.byteLength, name: 'v1.ogg' },
        'VOICE:v2': { relPath: 'VOICE.PAK', offset: 0, length: voiceOgg.byteLength, name: 'v2.ogg' },
      };

      const mockAudio = createMockAudioContext();
      const engine = new WebAudioEngine({
        assets: { audio: (g, n) => slices[`${g}:${n}`] ?? null },
        ioServer,
        createAudioContext: () => mockAudio.ctx,
        createWorkletNode: mockAudio.createWorkletNode,
        inProcessWorker: true,
        vorbisFactory: createStubVorbisFactory(),
      });

      await engine.unlock();
      engine.setVolumes(70, 80, 100);
      expect(engine.getDebugState().busVolumes).toEqual({ bgm: 0.7, se: 0.8, voice: 1 });
      expect(engine.getMemoryStats().budgetBytes).toBe(AUDIO_TOTAL_BUDGET_BYTES);

      // Play BGM with intro -> loop; wait for promotion.
      engine.handle({ kind: 'PlayBgm', track: 1, intro: 'bgm_a', loop: 'bgm_b', fadeMs: 0, volume: 255 });
      await flushMicrotasks(20);
      const st1 = engine.getDebugState();
      expect(st1.bgm?.key).toBe('bgm_b');
      expect(st1.bgm?.mode).toBe('stream');
      expect(st1.bgm?.loopPromotions).toBe(1);
      expect(st1.bgm?.hasQueuedLoop).toBe(false);
      // Verify intro samples (1000*2) were pushed with eof=false followed immediately by loop samples.
      expect(mockAudio.worklets[0]?.pushed[0]).toEqual({ len: 2000, eof: false });
      expect(mockAudio.worklets[0]?.pushed[1]?.len).toBeGreaterThan(0);

      // Same-key PlayBgm fades volume ONLY (same track id!).
      const bgmId = st1.bgm!.id;
      engine.handle({ kind: 'PlayBgm', track: 1, intro: 'bgm_a', loop: 'bgm_b', fadeMs: 200, volume: 128 });
      expect(engine.getDebugState().bgm?.id).toBe(bgmId);
      expect(engine.getDebugState().bgm?.fadeTarget).toBeCloseTo(128 / 255, 4);
      vi.advanceTimersByTime(200);
      expect(engine.getDebugState().bgm?.level).toBeCloseTo(128 / 255, 4);

      // StopBgm fades out and releases after duration.
      engine.handle({ kind: 'StopBgm', fadeMs: 100 });
      expect(engine.getDebugState().bgm).toBeNull();
      expect(engine.getDebugState().fadingOutCount).toBe(1);
      vi.advanceTimersByTime(100);
      expect(engine.getDebugState().fadingOutCount).toBe(0);

      // SE channel 8 one-shots overlap; short WAV lands in PCM LRU as buffer mode.
      engine.handle({ kind: 'PlaySe', channel: SE_ONESHOT_CHANNEL, name: 'short', loop: false, volume: 255, fadeMs: 0 });
      engine.handle({ kind: 'PlaySe', channel: SE_ONESHOT_CHANNEL, name: 'short', loop: false, volume: 255, fadeMs: 0 });
      await flushMicrotasks(20);
      expect(engine.getDebugState().oneShotCount).toBe(2);
      expect(engine.getMemoryStats().pcmLruBytes).toBe(1000 * 4);

      // SE channel 1 replaces previous sound; long (>10 s) WAV streams via AudioWorklet.
      engine.handle({ kind: 'PlaySe', channel: 1, name: 'long', loop: false, volume: 200, fadeMs: 0 });
      await flushMicrotasks(20);
      expect(engine.getDebugState().seChannels[1]?.mode).toBe('stream');
      expect(engine.getMemoryStats().streamRingBytes).toBeGreaterThan(0);
      const ch1FirstId = engine.getDebugState().seChannels[1]!.id;
      engine.handle({ kind: 'PlaySe', channel: 1, name: 'short', loop: false, volume: 255, fadeMs: 0 });
      expect(engine.getDebugState().seChannels[1]?.id).not.toBe(ch1FirstId);

      // Voice: single active, synchronous isVoicePlaying, StopVoice clears it.
      engine.handle({ kind: 'PlayVoice', voice: { file: 'v1', charId: 1 } });
      expect(engine.isVoicePlaying).toBe(true);
      await flushMicrotasks(20);
      const v1Src = mockAudio.sources.at(-1)!;
      engine.handle({ kind: 'PlayVoice', voice: { file: 'v2', charId: 2 } });
      expect(engine.getDebugState().voice?.key).toBe('v2');
      // Old voice's stale onended was cleared so it cannot reset isVoicePlaying.
      v1Src.onended?.();
      expect(engine.isVoicePlaying).toBe(true);
      engine.handle({ kind: 'StopVoice' });
      expect(engine.isVoicePlaying).toBe(false);

      engine.stopAll();
      expect(engine.getMemoryStats().streamRingBytes).toBe(0);
      engine.dispose();
      ioServer.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('streams looping WAV gaplessly across chunks in AudioDecodeWorkerCore', async () => {
    const wav = makePcm16Wav(48_000, 1, 6);
    const source = new MemoryResourceSource({ 'SE.PAK': wav });
    const ioServer = new MainThreadIoProxyServer(source);

    const mainListeners = new Set<(ev: MessageEvent<unknown>) => void>();
    const workerListeners = new Set<(ev: MessageEvent<unknown>) => void>();
    const mainSide: WorkerIoMessageEndpoint = {
      postMessage(m) {
        queueMicrotask(() => {
          for (const l of workerListeners) l({ data: m } as MessageEvent<unknown>);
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
      postMessage(m) {
        queueMicrotask(() => {
          for (const l of mainListeners) l({ data: m } as MessageEvent<unknown>);
        });
      },
      addEventListener(_t, l) {
        workerListeners.add(l);
      },
      removeEventListener(_t, l) {
        workerListeners.delete(l);
      },
    };

    ioServer.attach(mainSide);
    const core = new AudioDecodeWorkerCore(workerSide);
    const received: unknown[] = [];
    mainSide.addEventListener('message', (ev) => received.push(ev.data));

    mainSide.postMessage({
      type: 'openStream',
      streamId: 1,
      codec: 'wav',
      path: 'SE.PAK',
      offset: 0,
      length: wav.byteLength,
      loop: true,
    });
    await flushMicrotasks(20);
    mainSide.postMessage({ type: 'pullChunk', streamId: 1, frames: 10 });
    await flushMicrotasks(20);

    const chunkMsg = received.find((m) => (m as { type?: string }).type === 'pcmChunk') as {
      pcmInterleavedF32: Float32Array;
      eof: boolean;
    };
    expect(chunkMsg).toBeDefined();
    expect(chunkMsg.eof).toBe(false);
    expect(chunkMsg.pcmInterleavedF32.length).toBe(10); // looped 6 + 4 gaplessly!
    expect(chunkMsg.pcmInterleavedF32[6]).toBeCloseTo(chunkMsg.pcmInterleavedF32[0]!, 5);

    core.dispose();
    ioServer.dispose();
  });

  it('resamples streaming audio accurately in Wa2PcmRingProcessor (48k->44.1k, 44.1k->48k, 22.05k->48k)', () => {
    interface ProcessorInstance {
      port: { onmessage: ((ev: { data: unknown }) => void) | null; postMessage(m: unknown): void };
      process(inputs: unknown[], outputs: Float32Array[][]): boolean;
    }
    const instantiate = (srcRate: number, dstRate: number, channels = 1) => {
      const posted: unknown[] = [];
      let Ctor: (new (opts: unknown) => ProcessorInstance) | null = null;
      class FakeAudioWorkletProcessor {
        port = {
          onmessage: null as ((ev: { data: unknown }) => void) | null,
          postMessage(m: unknown) {
            posted.push(m);
          },
        };
      }
      const registerProcessor = (_name: string, cls: new (opts: unknown) => ProcessorInstance) => {
        Ctor = cls;
      };
      const fn = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', WORKLET_PROCESSOR_SOURCE);
      fn(FakeAudioWorkletProcessor, registerProcessor, dstRate);
      expect(Ctor).not.toBeNull();
      const proc = new Ctor!({
        processorOptions: { channels, srcRate, capacityFrames: srcRate * 2, lowWaterFrames: srcRate },
      });
      return { proc, posted };
    };

    const cases: Array<[number, number]> = [
      [48_000, 44_100],
      [44_100, 48_000],
      [22_050, 48_000],
    ];
    for (const [srcRate, dstRate] of cases) {
      const { proc, posted } = instantiate(srcRate, dstRate, 1);
      const durationSec = 0.25;
      const freqHz = 440;
      const srcFrames = Math.round(srcRate * durationSec);
      const src = new Float32Array(srcFrames);
      for (let i = 0; i < srcFrames; i++) {
        src[i] = Math.sin((2 * Math.PI * freqHz * i) / srcRate);
      }
      // Push in two separate chunks to verify phase continuity across chunk boundaries.
      const split = Math.floor(srcFrames / 2);
      proc.port.onmessage?.({ data: { type: 'push', pcm: src.slice(0, split), eof: false } });
      const rendered: number[] = [];
      const block = new Float32Array(128);
      for (let b = 0; b < 40; b++) {
        proc.process([], [[block]]);
        for (let i = 0; i < 128; i++) rendered.push(block[i]!);
      }
      proc.port.onmessage?.({ data: { type: 'push', pcm: src.slice(split), eof: true } });
      let alive = true;
      let guard = 0;
      while (alive && guard++ < 500) {
        alive = proc.process([], [[block]]);
        for (let i = 0; i < 128; i++) rendered.push(block[i]!);
      }
      expect(alive).toBe(false);
      expect(posted.some((m) => (m as { type?: string }).type === 'ended')).toBe(true);

      // Estimate frequency via positive-going zero crossings inside the steady-state interior.
      let crossings = 0;
      const startIdx = Math.floor(dstRate * 0.02);
      const endIdx = Math.floor(dstRate * 0.22);
      for (let i = startIdx + 1; i < endIdx; i++) {
        if (rendered[i - 1]! <= 0 && rendered[i]! > 0) crossings++;
      }
      const measuredHz = crossings / ((endIdx - startIdx) / dstRate);
      expect(Math.abs(measuredHz - freqHz)).toBeLessThan(12);
    }
  });

  it('closes rapid intro/loop BGM opens without unhandled rejections and awaits slow loop on promotion', async () => {
    const unhandled: unknown[] = [];
    const onWinUnhandled = (ev: PromiseRejectionEvent) => unhandled.push(ev.reason);
    const onProcUnhandled = (reason: unknown) => unhandled.push(reason);
    const nodeProc = (globalThis as { process?: { on(e: string, fn: (r: unknown) => void): void; off(e: string, fn: (r: unknown) => void): void } }).process;
    window.addEventListener('unhandledrejection', onWinUnhandled);
    nodeProc?.on('unhandledRejection', onProcUnhandled);
    try {
      const introOgg = makeFakeOggVorbis(48_000, 2, 100);
      const loopOgg = makeFakeOggVorbis(48_000, 2, 4000);
      const listeners = new Map<string, Set<(ev: unknown) => void>>();
      const sent: Array<Record<string, unknown>> = [];
      const endpoint: WorkerIoMessageEndpoint = {
        postMessage(msg) {
          sent.push(msg as Record<string, unknown>);
        },
        addEventListener(t, l) {
          const set = listeners.get(t) ?? new Set();
          set.add(l as (ev: unknown) => void);
          listeners.set(t, set);
        },
        removeEventListener(t, l) {
          listeners.get(t)?.delete(l as (ev: unknown) => void);
        },
      };
      const emit = (type: string, ev: unknown) => {
        for (const l of listeners.get(type) ?? []) l(ev);
      };
      const slices: Record<string, ResourceSlice> = {
        'BGM:a1': { relPath: 'BGM.PAK', offset: 0, length: introOgg.byteLength, name: 'a1.ogg' },
        'BGM:b1': { relPath: 'BGM.PAK', offset: 100, length: loopOgg.byteLength, name: 'b1.ogg' },
        'BGM:a2': { relPath: 'BGM.PAK', offset: 200, length: introOgg.byteLength, name: 'a2.ogg' },
        'BGM:b2': { relPath: 'BGM.PAK', offset: 300, length: loopOgg.byteLength, name: 'b2.ogg' },
      };
      const mockAudio = createMockAudioContext();
      const engine = new WebAudioEngine({
        assets: { audio: (g, n) => slices[`${g}:${n}`] ?? null },
        createAudioContext: () => mockAudio.ctx,
        createWorkletNode: mockAudio.createWorkletNode,
        workerEndpoint: endpoint,
      });

      // Rapidly start BGM 1 (intro+loop), immediately replace with BGM 2 before opens settle.
      engine.handle({ kind: 'PlayBgm', track: 1, intro: 'a1', loop: 'b1', fadeMs: 0, volume: 255 });
      engine.handle({ kind: 'StopBgm', fadeMs: 0 });
      engine.handle({ kind: 'PlayBgm', track: 2, intro: 'a2', loop: 'b2', fadeMs: 0, volume: 255 });
      await flushMicrotasks(20);
      expect(unhandled).toHaveLength(0);

      // Open intro (streamId 3) BEFORE loop (streamId 4); ensure pull on loop waits for streamOpened(4).
      const opens = sent.filter((m) => m.type === 'openStream');
      const a2Id = opens[2]!.streamId as number;
      const b2Id = opens[3]!.streamId as number;
      emit('message', {
        type: 'message',
        data: { type: 'streamOpened', streamId: a2Id, sampleRate: 48_000, channels: 2, totalFrames: 100, durationSec: 100 / 48_000, compressedBytes: 512 },
      });
      await flushMicrotasks(10);
      // Respond to intro pull with EOF before loop has finished opening.
      emit('message', {
        type: 'message',
        data: { type: 'pcmChunk', streamId: a2Id, pcmInterleavedF32: new Float32Array(200), eof: true },
      });
      await flushMicrotasks(10);
      // Loop must NOT be pulled yet!
      expect(sent.some((m) => m.type === 'pullChunk' && m.streamId === b2Id)).toBe(false);
      // Now loop finishes opening -> pull is dispatched immediately.
      emit('message', {
        type: 'message',
        data: { type: 'streamOpened', streamId: b2Id, sampleRate: 48_000, channels: 2, totalFrames: 4000, durationSec: 4000 / 48_000, compressedBytes: 1024 },
      });
      await flushMicrotasks(10);
      const loopPull = sent.find((m) => m.type === 'pullChunk' && m.streamId === b2Id);
      expect(loopPull).toBeDefined();
      expect(engine.getMemoryStats().streamRingBytes).toBeGreaterThanOrEqual(1024);

      // Verify `needData` clamps pull size to `min(STREAM_CHUNK_FRAMES, freeFrames)` so ring never drops frames.
      emit('message', {
        type: 'message',
        data: { type: 'pcmChunk', streamId: b2Id, pcmInterleavedF32: new Float32Array(0), eof: false },
      });
      await flushMicrotasks(5);
      mockAudio.worklets.at(-1)!.node.port.onmessage?.({
        data: { type: 'needData', freeFrames: 333, bufferedFrames: 100 },
      } as MessageEvent<unknown>);
      await flushMicrotasks(5);
      expect(sent.filter((m) => m.type === 'pullChunk' && m.streamId === b2Id).at(-1)?.frames).toBe(333);

      // Also verify unknown streamId on AudioDecodeWorkerCore replies with streamError instead of hanging.
      const coreMsgs: unknown[] = [];
      const coreEp: WorkerIoMessageEndpoint = {
        postMessage(m) {
          coreMsgs.push(m);
        },
        addEventListener(t, l) {
          if (t === 'message') this._l = l;
        },
        removeEventListener() {},
        _l: undefined as unknown as (ev: MessageEvent<unknown>) => void,
      } as WorkerIoMessageEndpoint & { _l: (ev: MessageEvent<unknown>) => void };
      const core = new AudioDecodeWorkerCore(coreEp);
      (coreEp as WorkerIoMessageEndpoint & { _l: (ev: MessageEvent<unknown>) => void })._l({
        data: { type: 'pullChunk', streamId: 999, frames: 64 },
      } as MessageEvent<unknown>);
      await flushMicrotasks(5);
      expect(coreMsgs.some((m) => (m as { type?: string; streamId?: number }).type === 'streamError' && (m as { streamId?: number }).streamId === 999)).toBe(true);
      core.dispose();

      engine.dispose();
    } finally {
      window.removeEventListener('unhandledrejection', onWinUnhandled);
      nodeProc?.off('unhandledRejection', onProcUnhandled);
    }
  });

  it('recovers DecodeWorkerBridge & WebAudioEngine after worker error/messageerror', async () => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const crashingEndpoint: WorkerIoMessageEndpoint = {
      postMessage() {},
      addEventListener(t, l) {
        const set = listeners.get(t) ?? new Set();
        set.add(l as (ev: unknown) => void);
        listeners.set(t, set);
      },
      removeEventListener(t, l) {
        listeners.get(t)?.delete(l as (ev: unknown) => void);
      },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const onErr = vi.fn();
      const bridge = new DecodeWorkerBridge(crashingEndpoint, { onError: onErr });
      const { promise } = bridge.openStream({ relPath: 'x', offset: 0, length: 10, name: 'x.wav' }, false);
      for (const l of listeners.get('error') ?? []) l({ type: 'error', message: 'worker boom' });
      await expect(promise).rejects.toThrow('worker boom');
      expect(onErr).toHaveBeenCalledTimes(1);
      bridge.dispose();

      // WebAudioEngine resets worker via createWorkerEndpoint on crash and plays subsequent clip.
      const wav = makePcm16Wav(48_000, 1, 200);
      const source = new MemoryResourceSource({ 'SE.PAK': wav });
      const ioServer = new MainThreadIoProxyServer(source);
      let spawns = 0;
      const firstListeners = new Map<string, Set<(ev: unknown) => void>>();
      const mockAudio = createMockAudioContext();
      const engine = new WebAudioEngine({
        assets: { audio: () => ({ relPath: 'SE.PAK', offset: 0, length: wav.byteLength, name: 's.wav' }) },
        ioServer,
        createAudioContext: () => mockAudio.ctx,
        createWorkletNode: mockAudio.createWorkletNode,
        createWorkerEndpoint: () => {
          spawns++;
          if (spawns === 1) {
            const ep: WorkerIoMessageEndpoint = {
              postMessage() {},
              addEventListener(t, l) {
                const set = firstListeners.get(t) ?? new Set();
                set.add(l as (ev: unknown) => void);
                firstListeners.set(t, set);
              },
              removeEventListener(t, l) {
                firstListeners.get(t)?.delete(l as (ev: unknown) => void);
              },
            };
            return { endpoint: ep, dispose() {} };
          }
          // Second spawn: healthy in-process worker.
          const mSet = new Set<(ev: MessageEvent<unknown>) => void>();
          const wSet = new Set<(ev: MessageEvent<unknown>) => void>();
          const mainSide: WorkerIoMessageEndpoint = {
            postMessage(m) { queueMicrotask(() => { for (const l of wSet) l({ type: 'message', data: m } as MessageEvent<unknown>); }); },
            addEventListener(t, l) { if (t === 'message') mSet.add(l); },
            removeEventListener(t, l) { if (t === 'message') mSet.delete(l); },
          };
          const workerSide: WorkerIoMessageEndpoint = {
            postMessage(m) { queueMicrotask(() => { for (const l of mSet) l({ type: 'message', data: m } as MessageEvent<unknown>); }); },
            addEventListener(t, l) { if (t === 'message') wSet.add(l); },
            removeEventListener(t, l) { if (t === 'message') wSet.delete(l); },
          };
          const core = new AudioDecodeWorkerCore(workerSide);
          return { endpoint: mainSide, dispose: () => core.dispose() };
        },
      });
      await engine.unlock();
      engine.handle({ kind: 'PlaySe', channel: 1, name: 's', loop: false, volume: 255, fadeMs: 0 });
      for (const l of firstListeners.get('messageerror') ?? []) l({ type: 'messageerror' });
      await flushMicrotasks(10);
      expect(spawns).toBe(2);

      // Next play succeeds on the recreated worker.
      engine.handle({ kind: 'PlaySe', channel: 1, name: 's', loop: false, volume: 255, fadeMs: 0 });
      await flushMicrotasks(20);
      expect(engine.getDebugState().seChannels[1]?.mode).toBe('buffer');
      engine.dispose();
      ioServer.dispose();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('caches AudioBuffer directly in LRU and falls back to AudioBufferSource when AudioWorklet fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const shortWav = makePcm16Wav(48_000, 1, 200);
      const longWav = makePcm16Wav(100, 1, 1500); // 15 s
      const source = new MemoryResourceSource({ 'SE.PAK': new Uint8Array([...shortWav, ...longWav]) });
      const ioServer = new MainThreadIoProxyServer(source);
      const mockAudio = createMockAudioContext();
      let createBufferCalls = 0;
      const origCreate = mockAudio.ctx.createBuffer.bind(mockAudio.ctx);
      mockAudio.ctx.createBuffer = (c, l, sr) => {
        createBufferCalls++;
        return origCreate(c, l, sr);
      };
      // Force AudioWorklet load failure.
      (mockAudio.ctx as { audioWorklet?: { addModule(u: string): Promise<void> } }).audioWorklet = {
        async addModule() {
          throw new Error('worklet unavailable');
        },
      };

      const origCreateUrl = URL.createObjectURL;
      const origRevokeUrl = URL.revokeObjectURL;
      URL.createObjectURL = () => 'blob:fail';
      URL.revokeObjectURL = () => {};
      try {
        const engine = new WebAudioEngine({
          assets: {
            audio: (_g, n) =>
              n === 'short'
                ? { relPath: 'SE.PAK', offset: 0, length: shortWav.byteLength, name: 'short.wav' }
                : { relPath: 'SE.PAK', offset: shortWav.byteLength, length: longWav.byteLength, name: 'long.wav' },
          },
          ioServer,
          createAudioContext: () => mockAudio.ctx,
          inProcessWorker: true,
        });
        await engine.unlock();
        expect(warnSpy).toHaveBeenCalled();

        // Play short clip twice -> createBuffer called only once (cached AudioBuffer reused).
        engine.handle({ kind: 'PlaySe', channel: SE_ONESHOT_CHANNEL, name: 'short', loop: false, volume: 255, fadeMs: 0 });
        await flushMicrotasks(20);
        expect(createBufferCalls).toBe(1);
        engine.handle({ kind: 'PlaySe', channel: SE_ONESHOT_CHANNEL, name: 'short', loop: false, volume: 255, fadeMs: 0 });
        await flushMicrotasks(10);
        expect(createBufferCalls).toBe(1);

        // Long clip uses AudioBufferSource chunk fallback when worklet failed.
        const beforeSources = mockAudio.sources.length;
        engine.handle({ kind: 'PlaySe', channel: 1, name: 'long', loop: false, volume: 255, fadeMs: 0 });
        await flushMicrotasks(20);
        expect(mockAudio.sources.length).toBeGreaterThan(beforeSources);
        engine.dispose();
      } finally {
        URL.createObjectURL = origCreateUrl;
        URL.revokeObjectURL = origRevokeUrl;
      }
      ioServer.dispose();
    } finally {
      warnSpy.mockRestore();
    }
  });
});
