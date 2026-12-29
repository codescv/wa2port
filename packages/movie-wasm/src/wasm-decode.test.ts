import { existsSync } from 'node:fs';
import { open, readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AsfDemuxer,
  type AsyncRangeReader,
  findMidFileKeyframePacket,
} from './asf/index.js';
import {
  AUTO_BENCHMARK_AVG_THRESHOLD_MS,
  AUTO_BENCHMARK_P95_THRESHOLD_MS,
  percentile,
  runMovieBenchmark,
} from './movie-benchmark.js';
import {
  AUDIO_READAHEAD_MS,
  MAX_VIDEO_QUEUE_BYTES,
  MAX_VIDEO_QUEUE_SPAN_MS,
  MovieRuntime,
  VIDEO_CATCHUP_LAG_MS,
  VIDEO_DECODE_DISCARD_LAG_MS,
  VIDEO_KEYFRAME_SKIP_MIN_FRAMES,
  selectMoviePullAction,
} from './movie-runtime.js';
import {
  type Wa2MovieEmscriptenModule,
  type Wa2VorbisEmscriptenModule,
  WasmAudioDecoder,
  WasmVideoDecoder,
  loadWa2MovieModule,
  loadWa2VorbisModule,
} from './movie-wasm-module.js';
import type { MovieWorkerMessage } from './protocol.js';
import {
  VorbisStreamDecoder,
  decodeWavChunkToF32,
  parseWavHeader,
} from './vorbis-stream.js';
import { WorkerIoClient } from './worker-io-client.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = join(HERE, '..', 'dist');
const SINE_OGG_PATH = join(HERE, '__fixtures__', 'sine-440hz.ogg');

let cachedVorbisMod: Promise<Wa2VorbisEmscriptenModule> | null = null;
let cachedMovieMod: Promise<Wa2MovieEmscriptenModule> | null = null;

async function getVorbisModule(): Promise<Wa2VorbisEmscriptenModule> {
  if (!cachedVorbisMod) {
    cachedVorbisMod = (async () =>
      loadWa2VorbisModule({ wasmBinary: await readFile(join(DIST_DIR, 'wa2vorbis.wasm')) }))();
  }
  return cachedVorbisMod;
}

async function getMovieModule(): Promise<Wa2MovieEmscriptenModule> {
  if (!cachedMovieMod) {
    cachedMovieMod = (async () =>
      loadWa2MovieModule({ wasmBinary: await readFile(join(DIST_DIR, 'wa2movie.wasm')) }))();
  }
  return cachedMovieMod;
}

function concatF32(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function openFileReader(path: string, size: number): { reader: AsyncRangeReader; close: () => Promise<void> } {
  let fhPromise: ReturnType<typeof open> | null = null;
  const getFh = () => {
    if (!fhPromise) fhPromise = open(path, 'r');
    return fhPromise;
  };
  return {
    reader: {
      size,
      async read(offset: number, length: number): Promise<Uint8Array> {
        const fh = await getFh();
        const buf = new Uint8Array(length);
        const { bytesRead } = await fh.read(buf, 0, length, offset);
        return bytesRead === length ? buf : buf.subarray(0, bytesRead);
      },
    },
    async close(): Promise<void> {
      if (fhPromise) await (await fhPromise).close();
    },
  };
}

describe('wa2vorbis.wasm streaming decoder', () => {
  it('streams Open / Decode / Rewind / Close identically across passes via WorkerIoClient', async () => {
    const mod = await getVorbisModule();
    const oggBytes = new Uint8Array(await readFile(SINE_OGG_PATH));
    const decoder = new VorbisStreamDecoder(mod);

    // Feed through WorkerIoClient with tiny 1024-byte chunks to verify proxy chunking.
    let requestCount = 0;
    const io = new WorkerIoClient((req) => {
      requestCount++;
      const slice = oggBytes.slice(req.offset, req.offset + req.length);
      queueMicrotask(() =>
        io.handleReply({ type: 'readResult', id: req.id, buffer: slice.buffer }),
      );
    });

    const info = await decoder.openFromReader(io.readerFor('sine.ogg', oggBytes.length), 0, oggBytes.length, 1024);
    expect(info.sampleRate).toBe(44100);
    expect(info.channels).toBe(2);
    expect(info.totalFrames).toBeGreaterThanOrEqual(8000);
    expect(requestCount).toBeGreaterThan(1);

    const drain = (): Float32Array => {
      const parts: Float32Array[] = [];
      for (;;) {
        const chunk = decoder.decode(512);
        if (chunk.length === 0) break;
        parts.push(chunk);
      }
      return concatF32(parts);
    };

    const pass1 = drain();
    expect(pass1.length).toBeGreaterThan(8000 * 2);
    // Verify non-silent PCM with sensible RMS (440 Hz sine wave).
    let energy = 0;
    for (let i = 0; i < pass1.length; i++) {
      energy += pass1[i]! * pass1[i]!;
    }
    const rms = Math.sqrt(energy / pass1.length);
    // ffmpeg lavfi sine defaults to -18 dBFS (amplitude 0.125, RMS ~0.0625 in stereo).
    expect(rms).toBeGreaterThan(0.04);
    expect(rms).toBeLessThan(0.2);

    // Rewind and verify bit-identical output on the second pass.
    expect(decoder.rewind()).toBe(true);
    const pass2 = drain();
    expect(pass2.length).toBe(pass1.length);
    expect(pass2).toEqual(pass1);

    // Also test decodeS16 after rewind.
    expect(decoder.rewind()).toBe(true);
    const s16 = decoder.decodeS16(256);
    expect(s16.length).toBe(256 * 2);

    decoder.close();
    expect(decoder.isOpen).toBe(false);
    expect(decoder.rewind()).toBe(false);

    // Invalid input raises a descriptive error without leaking memory.
    expect(() => decoder.open(new Uint8Array([1, 2, 3, 4]))).toThrow();
    expect(() => decoder.open(new Uint8Array(0))).toThrow();
  });
});

describe('RIFF WAV streaming parser', () => {
  it('parses PCM 16-bit and float32 WAV headers and converts to float32', () => {
    const buildWav = (fmtTag: number, bits: number, payload: Uint8Array): Uint8Array => {
      const out = new Uint8Array(44 + payload.length);
      const dv = new DataView(out.buffer);
      out.set([0x52, 0x49, 0x46, 0x46], 0);
      dv.setUint32(4, 36 + payload.length, true);
      out.set([0x57, 0x41, 0x56, 0x45], 8);
      out.set([0x66, 0x6d, 0x74, 0x20], 12);
      dv.setUint32(16, 16, true);
      dv.setUint16(20, fmtTag, true);
      dv.setUint16(22, 2, true);
      dv.setUint32(24, 48000, true);
      const ba = 2 * (bits >> 3);
      dv.setUint32(28, 48000 * ba, true);
      dv.setUint16(32, ba, true);
      dv.setUint16(34, bits, true);
      out.set([0x64, 0x61, 0x74, 0x61], 36);
      dv.setUint32(40, payload.length, true);
      out.set(payload, 44);
      return out;
    };

    const s16 = new Int16Array([0, 16384, -32768, 32767]);
    const wav16 = buildWav(1, 16, new Uint8Array(s16.buffer));
    const h16 = parseWavHeader(wav16);
    expect(h16.format).toBe('pcm');
    expect(h16.totalFrames).toBe(2);
    const f16 = decodeWavChunkToF32(wav16.subarray(h16.dataOffset), h16);
    expect(f16[0]).toBeCloseTo(0);
    expect(f16[1]).toBeCloseTo(0.5);
    expect(f16[2]).toBeCloseTo(-1.0);
    expect(f16[3]).toBeCloseTo(32767 / 32768);

    const f32In = new Float32Array([-0.25, 0.75]);
    const wav32 = buildWav(3, 32, new Uint8Array(f32In.buffer));
    const h32 = parseWavHeader(wav32);
    expect(h32.format).toBe('float');
    expect(Array.from(decodeWavChunkToF32(wav32.subarray(h32.dataOffset), h32))).toEqual([-0.25, 0.75]);
  });
});

describe('wa2movie.wasm & benchmark helpers (unit)', () => {
  it('computes p95 percentiles and threshold constants', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(sorted, 0.95)).toBe(95);
    expect(percentile([], 0.95)).toBe(0);
    expect(AUTO_BENCHMARK_AVG_THRESHOLD_MS).toBe(25);
    expect(AUTO_BENCHMARK_P95_THRESHOLD_MS).toBe(33);
  });

  it('rejects unsupported codec tags cleanly', async () => {
    const mod = await getMovieModule();
    expect(() => new WasmVideoDecoder(mod, 0x12345678, 128, 128, new Uint8Array(0))).toThrow();
    expect(() => new WasmAudioDecoder(mod, 0x9999, 48000, 2, 1024, 128000, new Uint8Array(0))).toThrow();
  });

  it('decouples audio from video lag/skip, guards cold start, discards 100-1000ms, skips >1000ms, and bounds videoQueue', async () => {
    expect(VIDEO_DECODE_DISCARD_LAG_MS).toBe(100);
    expect(VIDEO_CATCHUP_LAG_MS).toBe(1000);
    expect(VIDEO_KEYFRAME_SKIP_MIN_FRAMES).toBeGreaterThanOrEqual(3);

    const {
      ASF_AUDIO_MEDIA_GUID,
      ASF_DATA_GUID,
      ASF_FILE_PROPERTIES_GUID,
      ASF_HEADER_GUID,
      ASF_STREAM_PROPERTIES_GUID,
      ASF_VIDEO_MEDIA_GUID,
    } = await import('./asf/index.js');

    const cat = (...parts: Uint8Array[]) => {
      const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
      return out;
    };
    const u16 = (v: number) => {
      const b = new Uint8Array(2);
      new DataView(b.buffer).setUint16(0, v, true);
      return b;
    };
    const u32 = (v: number) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, v >>> 0, true);
      return b;
    };
    const u64 = (v: number) => {
      const b = new Uint8Array(8);
      const dv = new DataView(b.buffer);
      dv.setUint32(0, v >>> 0, true);
      dv.setUint32(4, Math.floor(v / 0x100000000) >>> 0, true);
      return b;
    };
    const wrap = (g: Uint8Array, body: Uint8Array) => cat(g, u64(24 + body.length), body);

    const PKT_SIZE = 64;
    const PREROLL = 3000;
    const buildAvAsf = (
      specs: Array<{ kind: 'v' | 'a'; pts: number; key: boolean }>,
    ): Uint8Array => {
      const dataPkts = specs.map((sp, idx) => {
        const streamNum = sp.kind === 'a' ? 1 : 2;
        const payload = Uint8Array.of((idx + 1) & 0xff);
        const hdrLen = 3 + 2 + 1 + 6 + 1 + 1 + 4 + 1 + 8;
        const pad = PKT_SIZE - hdrLen - payload.length;
        const out = new Uint8Array(PKT_SIZE);
        out.set(
          cat(
            Uint8Array.of(0x82, 0, 0, 0x08, 0x5d, pad),
            u32(sp.pts),
            u16(33),
            Uint8Array.of((sp.key ? 0x80 : 0) | streamNum, (idx + 1) & 0xff),
            u32(0),
            Uint8Array.of(8),
            u32(payload.length),
            u32(PREROLL + sp.pts),
            payload,
          ),
        );
        return out;
      });
      const audioTs = cat(u16(0x0161), u16(2), u32(48000), u32(24000), u16(8192), u16(16), u16(0));
      const bih = new Uint8Array(40);
      const dv = new DataView(bih.buffer);
      dv.setUint32(0, 40, true);
      dv.setInt32(4, 4, true);
      dv.setInt32(8, 2, true);
      bih.set([0x57, 0x4d, 0x56, 0x33], 16);
      const videoTs = cat(u32(4), u32(2), Uint8Array.of(2), u16(40), bih);
      const fp = wrap(
        ASF_FILE_PROPERTIES_GUID,
        cat(new Uint8Array(32), u64(dataPkts.length), u64(30_000 * 10000), u64(30_000 * 10000), u64(PREROLL), u32(2), u32(PKT_SIZE), u32(PKT_SIZE), u32(1000)),
      );
      const spa = wrap(
        ASF_STREAM_PROPERTIES_GUID,
        cat(ASF_AUDIO_MEDIA_GUID, new Uint8Array(16), u64(0), u32(audioTs.length), u32(0), u16(1), u32(0), audioTs),
      );
      const spv = wrap(
        ASF_STREAM_PROPERTIES_GUID,
        cat(ASF_VIDEO_MEDIA_GUID, new Uint8Array(16), u64(0), u32(videoTs.length), u32(0), u16(2), u32(0), videoTs),
      );
      const hdr = wrap(ASF_HEADER_GUID, cat(u32(3), Uint8Array.of(1, 2), fp, spa, spv));
      const data = wrap(ASF_DATA_GUID, cat(new Uint8Array(16), u64(dataPkts.length), u16(0), ...dataPkts));
      return cat(hdr, data);
    };

    const makeMockMod = (opts?: { failAudio?: boolean }) => {
      const heap = new Uint8Array(8192);
      let allocPtr = 64;
      const state = { flushes: 0, vPts: null as number | null, vKey: 0, aPts: null as number | null };
      const mod = {
        HEAPU8: heap,
        HEAPF32: new Float32Array(heap.buffer),
        _malloc: (n: number) => {
          const p = allocPtr;
          allocPtr += (n + 7) & ~7;
          if (allocPtr > heap.length - 256) allocPtr = 64;
          return p;
        },
        _free: () => {},
        _video_init: () => 1,
        _video_send: (_h: number, dataPtr: number, _len: number, pts: number, key: number) => {
          if (dataPtr === 0) return 0;
          state.vPts = pts;
          state.vKey = key;
          return 0;
        },
        _video_receive: () => (state.vPts === null ? 0 : 1),
        _video_decode: () => 0,
        _video_flush: () => {
          state.flushes++;
          state.vPts = null;
        },
        _video_close: () => {},
        _video_width: () => 4,
        _video_height: () => 2,
        _video_pix_fmt: () => 0,
        _video_is_yuv420p: () => 1,
        _video_y_ptr: () => 0,
        _video_u_ptr: () => 0,
        _video_v_ptr: () => 0,
        _video_y_stride: () => 4,
        _video_u_stride: () => 2,
        _video_v_stride: () => 2,
        _video_pts_ms: () => state.vPts ?? 0,
        _video_is_keyframe: () => state.vKey,
        _video_sar_num: () => 1,
        _video_sar_den: () => 1,
        _video_copy_yuv420p: () => 1,
        _audio_init: () => 1,
        _audio_send: (_h: number, dataPtr: number, _len: number, pts: number) => {
          if (dataPtr === 0) return 0;
          if (opts?.failAudio) return -1;
          state.aPts = pts;
          return 0;
        },
        _audio_receive: () => (state.aPts === null ? 0 : 1),
        _audio_decode: () => 0,
        _audio_flush: () => {
          state.aPts = null;
        },
        _audio_close: () => {},
        _audio_nb_samples: () => 48, // 1 ms @ 48 kHz
        _audio_channels: () => 2,
        _audio_sample_rate: () => 48000,
        _audio_sample_fmt: () => 8,
        _audio_plane_f32: () => 0,
        _audio_pts_ms: () => {
          const p = state.aPts ?? 0;
          state.aPts = null;
          return p;
        },
        _audio_copy_interleaved_f32: () => 48,
      } as unknown as Wa2MovieEmscriptenModule;
      return { mod, state };
    };

    // Build interleaved A/V stream: 0..3000 ms (keyframes at 0 and 3000 ms).
    const specs: Array<{ kind: 'v' | 'a'; pts: number; key: boolean }> = [];
    const videoTimes = [0, 33, 66, 99, 132, 165, 198, 231, 400, 600, 900, 1200, 1500, 2000, 2500, 3000, 3033];
    const audioTimes = [0, 200, 500, 1000, 1500, 2000, 2500, 3000, 3400];
    let vi = 0;
    let ai = 0;
    while (vi < videoTimes.length || ai < audioTimes.length) {
      const vt = vi < videoTimes.length ? videoTimes[vi]! : Infinity;
      const at = ai < audioTimes.length ? audioTimes[ai]! : Infinity;
      if (at <= vt) {
        specs.push({ kind: 'a', pts: at, key: true });
        ai++;
      } else {
        specs.push({ kind: 'v', pts: vt, key: vt === 0 || vt === 3000 });
        vi++;
      }
    }
    const file = buildAvAsf(specs);
    const reader: AsyncRangeReader = { size: file.length, read: async (off, len) => file.slice(off, off + len) };
    const { mod, state } = makeMockMod();
    const msgs: MovieWorkerMessage[] = [];
    const runtime = new MovieRuntime({
      loadModule: async () => mod,
      createReader: () => reader,
      emit: (m) => msgs.push(m),
    });

    // 1a. Cold start on a fresh runtime: huge targetPts=5000 on frame 1..4 NEVER skips video.
    const coldMock = makeMockMod();
    const coldRt = new MovieRuntime({
      loadModule: async () => coldMock.mod,
      createReader: () => reader,
      emit: () => {},
    });
    await coldRt.open(1, 'cold.pak', file.length);
    for (let i = 0; i < VIDEO_KEYFRAME_SKIP_MIN_FRAMES; i++) {
      await coldRt.pull(i === 1 ? 5000 : i * 33, false);
    }
    expect(coldMock.state.flushes).toBe(0);
    expect(coldRt.skippedVideoPackets).toBe(0);
    coldRt.close();

    // 1b. Warm up main runtime cleanly at normal cadence.
    await runtime.open(42, 'av.pak', file.length);
    for (let i = 0; i < VIDEO_KEYFRAME_SKIP_MIN_FRAMES; i++) {
      await runtime.pull(i * 33, false);
    }
    expect(state.flushes).toBe(0);
    expect(runtime.skippedVideoPackets).toBe(0);

    // 2. Moderate lag (100..1000 ms): decode-and-discard, zero flush/keyframe-skip, audio advances.
    // lastVideoPtsMs is 132; pull at 550 (lag 418 ms) -> discards 165, 198, 231, 400, emits 600.
    const audioBeforeMod = msgs.filter((m) => m.type === 'audioChunk').length;
    await runtime.pull(550, false);
    expect(state.flushes).toBe(0);
    expect(runtime.skippedVideoPackets).toBe(0);
    expect(runtime.discardedVideoFrames).toBeGreaterThanOrEqual(3);
    const audioAfterMod = msgs
      .filter((m): m is Extract<MovieWorkerMessage, { type: 'audioChunk' }> => m.type === 'audioChunk')
      .map((m) => m.ptsMs);
    expect(audioAfterMod.length).toBeGreaterThan(audioBeforeMod);
    expect(audioAfterMod.at(-1)!).toBeGreaterThanOrEqual(550 + AUDIO_READAHEAD_MS - 100);

    // 3. Severe lag (>1000 ms): flushes & skips to keyframe 3000 AND bridges audio up to >=3400!
    // lastVideoPtsMs is 600; pull at 1700 (lag 1100 ms > 1000 ms).
    await runtime.pull(1700, false);
    expect(state.flushes).toBe(1);
    expect(runtime.skippedVideoPackets).toBeGreaterThan(0);
    const vFrames = msgs.filter(
      (m): m is Extract<MovieWorkerMessage, { type: 'videoFrame' }> => m.type === 'videoFrame',
    );
    expect(vFrames.at(-1)!.frame.ptsMs).toBe(3000);
    expect(vFrames.at(-1)!.sessionId).toBe(42);
    const aFrames = msgs.filter(
      (m): m is Extract<MovieWorkerMessage, { type: 'audioChunk' }> => m.type === 'audioChunk',
    );
    expect(aFrames.every((a) => a.sessionId === 42)).toBe(true);
    // Every interleaved audio packet across the skip gap + bridge was emitted!
    expect(aFrames.map((a) => a.ptsMs)).toContain(2000);
    expect(aFrames.map((a) => a.ptsMs)).toContain(2500);
    expect(aFrames.map((a) => a.ptsMs)).toContain(3000);
    expect(aFrames.map((a) => a.ptsMs)).toContain(3400);

    // 4. Deterministic benchmark threshold check (30 ms/frame -> SD).
    let tick = 0;
    const slowBench = await runMovieBenchmark(reader, mod, 2, {
      now: () => {
        tick += 30;
        return tick;
      },
    });
    expect(slowBench.recommendSd).toBe(true);
    runtime.close();

    // 5. M6: bounded videoQueue (byte cap + span cap) when audio fails (sr < 0) or ends early.
    const manyVideo: Array<{ kind: 'v' | 'a'; pts: number; key: boolean }> = [
      { kind: 'a', pts: 0, key: true },
    ];
    for (let i = 0; i < 400; i++) {
      manyVideo.push({ kind: 'v', pts: i * 33, key: i === 0 });
    }
    const manyFile = buildAvAsf(manyVideo);
    const failMock = makeMockMod({ failAudio: true });
    const boundedRt = new MovieRuntime({
      loadModule: async () => failMock.mod,
      createReader: () => ({ size: manyFile.length, read: async (o, l) => manyFile.slice(o, o + l) }),
      emit: () => {},
    });
    await boundedRt.open(99, 'many.pak', manyFile.length);
    const pauseRes = await boundedRt.pullAudio(20_000);
    expect(pauseRes).toEqual({ produced: 0, paused: true });
    // Span cap (6000 ms) stopped demuxing well before all 400 packets (13.2 s).
    expect(boundedRt.peakVideoQueueLength).toBeLessThan(200);
    expect(boundedRt.peakVideoQueueBytes).toBeLessThanOrEqual(MAX_VIDEO_QUEUE_BYTES);
    expect(boundedRt.videoQueueBytes).toBe(boundedRt.videoQueueLength); // 1-byte synthetic payloads
    expect(MAX_VIDEO_QUEUE_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_VIDEO_QUEUE_SPAN_MS).toBe(6000);
    boundedRt.close();
    expect(boundedRt.videoQueueBytes).toBe(0);

    // 5b. Explicit byte-cap enforcement and stalled->video recovery on pullAudio.
    const tinyCapRt = new MovieRuntime({
      loadModule: async () => makeMockMod().mod,
      createReader: () => ({ size: file.length, read: async (o, l) => file.slice(o, o + l) }),
      emit: () => {},
      maxVideoQueueBytes: 4,
      maxVideoQueueSpanMs: 60_000,
    });
    await tinyCapRt.open(100, 'tinycap.pak', file.length);
    const r1 = await tinyCapRt.pullAudio(10_000);
    expect(r1.paused).toBe(true);
    expect(tinyCapRt.peakVideoQueueBytes).toBeLessThanOrEqual(4);
    const r2 = await tinyCapRt.pullAudio(10_000);
    expect(r2).toEqual({ produced: 0, paused: true });
    tinyCapRt.close();

    // 6. m3: closing mid-pull suppresses stale videoFrame/audioChunk/eof emissions.
    const waiters: Array<() => void> = [];
    const delayedMsgs: MovieWorkerMessage[] = [];
    const delayedMock = makeMockMod();
    const bigSpecs = Array.from({ length: 120 }, (_, i) => ({
      kind: (i % 5 === 0 ? 'a' : 'v') as 'a' | 'v',
      pts: i * 10,
      key: i === 0,
    }));
    const bigFile = buildAvAsf(bigSpecs);
    let openDone = false;
    const delayedRt = new MovieRuntime({
      loadModule: async () => delayedMock.mod,
      createReader: () => ({
        size: bigFile.length,
        async read(off, len) {
          if (openDone && off >= 4096) {
            await new Promise<void>((r) => waiters.push(r));
          }
          return bigFile.slice(off, off + len);
        },
      }),
      emit: (m) => delayedMsgs.push(m),
      prefetchWindowBytes: 4096,
    });
    await delayedRt.open(78, 'delayed.pak', bigFile.length);
    expect(delayedMsgs.length).toBe(1);
    openDone = true;
    const pullPromise = delayedRt.pull(5000, false);
    for (let i = 0; i < 10 && waiters.length === 0; i++) {
      await Promise.resolve();
    }
    delayedRt.close();
    const afterClose = delayedMsgs.length;
    while (waiters.length > 0) waiters.shift()!();
    await pullPromise;
    expect(delayedMsgs.length).toBe(afterClose);

    // 7. Round 3 regression: audio packets lag video by 2.5 s in file order; drive with the
    //    exact controller scheduling policy (`selectMoviePullAction`) against a simulated clock.
    const interleaveSpecs: Array<{ kind: 'v' | 'a'; pts: number; key: boolean }> = [];
    const totalDurMs = 8000;
    const interleaveLagMs = 2500;
    let nextAudioEmitMs = 0;
    for (let vt = 0; vt <= totalDurMs; vt += 33) {
      interleaveSpecs.push({ kind: 'v', pts: vt, key: vt % 1000 < 33 });
      while (nextAudioEmitMs <= vt - interleaveLagMs && nextAudioEmitMs <= totalDurMs) {
        interleaveSpecs.push({ kind: 'a', pts: nextAudioEmitMs, key: true });
        nextAudioEmitMs += 200;
      }
    }
    while (nextAudioEmitMs <= totalDurMs - 1000) {
      // End audio 1 s before video to also verify no pullAudio livelock after audioDrained!
      interleaveSpecs.push({ kind: 'a', pts: nextAudioEmitMs, key: true });
      nextAudioEmitMs += 200;
    }
    const interleaveFile = buildAvAsf(interleaveSpecs);
    const interleaveMock = makeMockMod();
    // Each audio packet yields 200 ms of PCM (9600 samples @ 48 kHz).
    const ilMod = interleaveMock.mod as unknown as {
      _audio_nb_samples: () => number;
      _audio_copy_interleaved_f32: (_h: number, _d: number, max: number) => number;
      _malloc: (n: number) => number;
      HEAPU8: Uint8Array;
      HEAPF32: Float32Array;
    };
    const bigHeap = new Uint8Array(256 * 1024);
    ilMod.HEAPU8 = bigHeap;
    ilMod.HEAPF32 = new Float32Array(bigHeap.buffer);
    let ilPtr = 64;
    ilMod._malloc = (n: number) => {
      const p = ilPtr;
      ilPtr += (n + 7) & ~7;
      if (ilPtr > bigHeap.length - 81920) ilPtr = 64;
      return p;
    };
    ilMod._audio_nb_samples = () => 9600;
    ilMod._audio_copy_interleaved_f32 = () => 9600;

    let ilFramesRendered = 0;
    let ilLastPtsMs = 0;
    let ilAudioOriginSec: number | null = null;
    let ilNextAudioEndSec = 0;
    let ilLastAudioEndPtsMs = -Infinity;
    let ilClockStarted = false;
    let ilClockMs = 0;
    let ilEof = false;
    let ilStalled = false;
    let ilMinAudioLeadMs = Infinity;
    let ilConsecutivePullAudio = 0;
    const ilVideoQueue: Array<{ ptsMs: number }> = [];

    const ilRt = new MovieRuntime({
      loadModule: async () => interleaveMock.mod,
      createReader: () => ({
        size: interleaveFile.length,
        read: async (o, l) => interleaveFile.slice(o, o + l),
      }),
      emit: (m) => {
        if (m.type === 'audioChunk') {
          const durSec = m.pcmInterleavedF32.length / (m.channels * m.sampleRate);
          const nowSec = ilClockMs / 1000;
          if (ilAudioOriginSec === null) {
            ilAudioOriginSec = nowSec - m.ptsMs / 1000;
            ilNextAudioEndSec = nowSec + durSec;
          } else {
            ilNextAudioEndSec = Math.max(nowSec, ilNextAudioEndSec) + durSec;
          }
          ilLastAudioEndPtsMs = Math.max(ilLastAudioEndPtsMs, m.ptsMs + durSec * 1000);
        } else if (m.type === 'videoFrame') {
          ilStalled = false;
          if (!ilClockStarted) {
            ilClockStarted = true;
            ilFramesRendered++;
            ilLastPtsMs = m.frame.ptsMs;
          } else {
            ilVideoQueue.push({ ptsMs: m.frame.ptsMs });
          }
        } else if (m.type === 'eof') {
          ilEof = true;
        }
      },
    });
    await ilRt.open(101, 'interleave.pak', interleaveFile.length);
    await ilRt.pull(0, false);
    for (let step = 0; step < 5000 && !ilEof; step++) {
      while (ilVideoQueue.length > 0 && ilVideoQueue[0]!.ptsMs <= ilClockMs + 16) {
        ilLastPtsMs = ilVideoQueue.shift()!.ptsMs;
        ilFramesRendered++;
      }
      if (ilAudioOriginSec !== null && ilClockMs <= totalDurMs - 1500) {
        const leadMs = ilLastAudioEndPtsMs - ilClockMs;
        if (leadMs < ilMinAudioLeadMs) ilMinAudioLeadMs = leadMs;
      }
      const tailPts = ilVideoQueue.length > 0 ? ilVideoQueue.at(-1)!.ptsMs : ilLastPtsMs;
      const action = selectMoviePullAction({
        framesRendered: ilFramesRendered,
        hasAudio: true,
        audioClockStarted: ilAudioOriginSec !== null,
        audioHeadroomSec: ilAudioOriginSec !== null ? ilNextAudioEndSec - ilClockMs / 1000 : 0,
        lastAudioPullStalled: ilStalled,
        videoQueueLength: ilVideoQueue.length,
        tailVideoPtsMs: tailPts,
        clockMs: ilClockMs,
      });
      if (action.type === 'pullAudio') {
        ilConsecutivePullAudio++;
        expect(ilConsecutivePullAudio).toBeLessThanOrEqual(4);
        const res = await ilRt.pullAudio(action.targetPtsMs);
        if (res.produced === 0 || res.paused) ilStalled = true;
        ilClockMs += 1;
      } else if (action.type === 'pullVideo') {
        ilConsecutivePullAudio = 0;
        await ilRt.pull(action.targetPtsMs, false);
        ilClockMs += 10;
      } else {
        ilClockMs += 16;
      }
    }
    expect(ilEof).toBe(true);
    expect(ilFramesRendered).toBeGreaterThan(200);
    expect(ilMinAudioLeadMs).toBeGreaterThanOrEqual(500);
    ilRt.close();
  });
});

// ---------------------------------------------------------------------------
// Real-asset-gated end-to-end WASM decode tests (WA2_RESOURCE_DIR)
// ---------------------------------------------------------------------------

const RESOURCE_DIR = process.env.WA2_RESOURCE_DIR;

async function listMoviePaks(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const dir of [root, join(root, 'IC')]) {
    if (!existsSync(dir)) continue;
    for (const name of await readdir(dir)) {
      if (/^mv.*\.pak$/i.test(name)) out.push(join(dir, name));
    }
  }
  return out.sort((a, b) => relative(root, a).localeCompare(relative(root, b)));
}

describe.skipIf(!RESOURCE_DIR || !existsSync(RESOURCE_DIR))(
  'wa2movie.wasm end-to-end decode (WA2_RESOURCE_DIR)',
  () => {
    it(
      'decodes video (YUV420p) and audio (float-planar PCM) across all 32 mv*.pak files',
      async () => {
        const root = RESOURCE_DIR!;
        const mod = await getMovieModule();
        const files = await listMoviePaks(root);
        expect(files.length).toBe(32);

        for (const absPath of files) {
          const rel = relative(root, absPath);
          const st = await stat(absPath);
          const handle = openFileReader(absPath, st.size);
          try {
            const demuxer = await AsfDemuxer.open(handle.reader);
            const vs = demuxer.header.video!;
            const as = demuxer.header.audio!;
            expect(vs).not.toBeNull();
            expect(as).not.toBeNull();

            const vdec = new WasmVideoDecoder(mod, vs.codecTag, vs.width, vs.height, vs.extradata);
            const adec = new WasmAudioDecoder(
              mod,
              as.formatTag,
              as.sampleRate,
              as.channels,
              as.blockAlign,
              as.avgBytesPerSec * 8,
              as.extradata,
            );

            try {
              // Decode start of file (first 5 video frames + first planar audio frame).
              let vFrames = 0;
              let aSamples = 0;
              while (vFrames < 5 || aSamples === 0) {
                const pkt = await demuxer.nextPacket();
                if (!pkt) break;
                if (pkt.kind === 'video' && vFrames < 5) {
                  vdec.send(pkt.data, pkt.ptsMs, pkt.isKeyframe);
                  const f = vdec.receive(pkt.ptsMs);
                  if (f) {
                    expect(f.width).toBe(vs.width);
                    expect(f.height).toBe(vs.height);
                    expect(f.y.length).toBe(vs.width * vs.height);
                    expect(f.u.length).toBe((vs.width >> 1) * (vs.height >> 1));
                    expect(f.v.length).toBe((vs.width >> 1) * (vs.height >> 1));
                    vFrames++;
                  }
                } else if (pkt.kind === 'audio' && aSamples === 0) {
                  adec.send(pkt.data, pkt.ptsMs);
                  let af = adec.receivePlanar(pkt.ptsMs);
                  while (af) {
                    expect(af.sampleRate).toBe(as.sampleRate);
                    expect(af.channels).toBe(as.channels);
                    expect(af.planes.length).toBe(as.channels);
                    expect(af.planes[0]!.length).toBe(af.nbSamples);
                    aSamples += af.nbSamples;
                    af = adec.receivePlanar(pkt.ptsMs);
                  }
                }
              }
              expect(vFrames, `${rel} initial video frames`).toBe(5);
              expect(aSamples, `${rel} initial audio samples`).toBeGreaterThan(0);

              // Verify mid-file Simple Index keyframe seek + flush + decode.
              const midPkt = findMidFileKeyframePacket(demuxer.simpleIndex, demuxer.dataPacketCount);
              demuxer.seekToPacket(midPkt);
              vdec.flush();
              let midFrames = 0;
              let sawKey = false;
              while (midFrames < 2) {
                const pkt = await demuxer.nextPacket();
                if (!pkt) break;
                if (pkt.kind !== 'video') continue;
                if (!sawKey) {
                  if (!pkt.isKeyframe) continue;
                  sawKey = true;
                }
                vdec.send(pkt.data, pkt.ptsMs, pkt.isKeyframe);
                const f = vdec.receive(pkt.ptsMs);
                if (f) {
                  expect(f.width).toBe(vs.width);
                  midFrames++;
                }
              }
              expect(midFrames, `${rel} mid-file video frames`).toBeGreaterThanOrEqual(1);
            } finally {
              vdec.close();
              adec.close();
            }
          } finally {
            await handle.close();
          }
        }
      },
      180_000,
    );

    it(
      'plays mv000.pak (44.1 kHz, compressed payloads) & mv001.pak (SD SAR 40:33) via MovieRuntime with catch-up skip and AUTO benchmark',
      async () => {
        const root = RESOURCE_DIR!;
        const mod = await getMovieModule();

        for (const rel of ['mv000.pak', 'mv001.pak']) {
          const abs = join(root, rel);
          const st = await stat(abs);
          const handle = openFileReader(abs, st.size);
          const msgs: MovieWorkerMessage[] = [];
          const runtime = new MovieRuntime({
            loadModule: async () => mod,
            createReader: () => handle.reader,
            emit: (m) => msgs.push(m),
          });
          try {
            await runtime.open(1, rel, st.size);
            const opened = msgs.find((m) => m.type === 'opened');
            expect(opened?.type).toBe('opened');
            if (opened?.type === 'opened') {
              if (rel === 'mv000.pak') {
                expect(opened.sampleRate).toBe(44100);
                expect(opened.width).toBe(1280);
                expect(opened.sarNum).toBe(1);
                expect(opened.sarDen).toBe(1);
              } else {
                expect(opened.sampleRate).toBe(48000);
                expect(opened.width).toBe(704);
                expect(opened.sarNum).toBe(40);
                expect(opened.sarDen).toBe(33);
              }
            }

            // Pull 5 frames normally, then trigger catch-up skip (>100 ms lag).
            let videoCount = 0;
            let audioCount = 0;
            let eof = false;
            for (let i = 0; i < 60 && !eof; i++) {
              const targetPts = i === 5 ? 2500 : i * 33;
              const prevLen = msgs.length;
              await runtime.pull(targetPts, false);
              for (let j = prevLen; j < msgs.length; j++) {
                const m = msgs[j]!;
                if (m.type === 'videoFrame') videoCount++;
                else if (m.type === 'audioChunk') audioCount++;
                else if (m.type === 'eof') eof = true;
              }
            }
            expect(videoCount).toBeGreaterThan(5);
            expect(audioCount).toBeGreaterThan(0);
            expect(runtime.skippedVideoPackets).toBeGreaterThan(0);

            // Mid-file 30-frame benchmark via Simple Index.
            const bench = await runMovieBenchmark(handle.reader, mod, 30);
            expect(bench.framesDecoded).toBe(30);
            expect(bench.avgMs).toBeGreaterThan(0);
            expect(bench.p95Ms).toBeGreaterThanOrEqual(bench.minMs);
          } finally {
            runtime.close();
            await handle.close();
          }
        }
      },
      60_000,
    );

    it(
      'streams entire IC/mv020.pak with controller policy at simulated 30 ms/frame decode cost without audio gaps > 250 ms',
      async () => {
        const root = RESOURCE_DIR!;
        const abs = join(root, 'IC/mv020.pak');
        const st = await stat(abs);
        const mod = await getMovieModule();
        const handle = openFileReader(abs, st.size);

        let framesRendered = 0;
        let lastPtsMs = 0;
        let audioOriginSec: number | null = null;
        let nextAudioEndSec = 0;
        let audioChunks = 0;
        let clockStarted = false;
        let simCtxTimeSec = 0;
        let eof = false;
        let lastAudioPullStalled = false;
        let maxAudioGapMs = 0;
        let minAudioHeadroomMs = Infinity;
        let pullAudioCalls = 0;
        let pullAudioStalls = 0;
        let pullVideoCalls = 0;
        let videoFrameEmittedInPull = false;
        const videoQueue: Array<{ ptsMs: number }> = [];

        const recordAudioGap = () => {
          if (audioOriginSec !== null && nextAudioEndSec > 0) {
            const clockMs = (simCtxTimeSec - audioOriginSec) * 1000;
            if (clockMs < 127_500) {
              const headroomMs = (nextAudioEndSec - simCtxTimeSec) * 1000;
              if (headroomMs < minAudioHeadroomMs) minAudioHeadroomMs = headroomMs;
              if (headroomMs < 0 && -headroomMs > maxAudioGapMs) {
                maxAudioGapMs = -headroomMs;
              }
            }
          }
        };

        const runtime = new MovieRuntime({
          loadModule: async () => mod,
          createReader: () => handle.reader,
          emit: (m) => {
            if (m.type === 'audioChunk') {
              const frames = Math.floor(m.pcmInterleavedF32.length / m.channels);
              if (frames <= 0 || m.sampleRate <= 0) return;
              audioChunks++;
              const ptsSec = Math.max(0, m.ptsMs / 1000);
              let startAt: number;
              if (audioOriginSec === null) {
                const lead = 0.06;
                audioOriginSec = simCtxTimeSec + lead - ptsSec;
                startAt = simCtxTimeSec + lead;
              } else {
                const expected = audioOriginSec + ptsSec;
                if (
                  Math.abs(expected - nextAudioEndSec) < 0.05 &&
                  nextAudioEndSec >= simCtxTimeSec - 0.02
                ) {
                  startAt = Math.max(simCtxTimeSec + 0.005, nextAudioEndSec);
                } else {
                  startAt = Math.max(simCtxTimeSec + 0.01, expected);
                }
              }
              if (nextAudioEndSec > 0 && startAt > nextAudioEndSec + 0.05) {
                const gapMs = (startAt - nextAudioEndSec) * 1000;
                if (gapMs > maxAudioGapMs) maxAudioGapMs = gapMs;
              }
              nextAudioEndSec = startAt + frames / m.sampleRate;
            } else if (m.type === 'videoFrame') {
              lastAudioPullStalled = false;
              videoFrameEmittedInPull = true;
              if (!clockStarted) {
                clockStarted = true;
                framesRendered++;
                lastPtsMs = m.frame.ptsMs;
              } else {
                videoQueue.push({ ptsMs: m.frame.ptsMs });
              }
            } else if (m.type === 'eof') {
              eof = true;
            }
          },
        });

        try {
          await runtime.open(1, 'IC/mv020.pak', st.size);
          await runtime.pull(0, false);
          simCtxTimeSec += 0.03;

          const maxSteps = 30_000;
          let steps = 0;
          while (!eof && steps < maxSteps) {
            steps++;
            recordAudioGap();
            const clockMs =
              audioOriginSec !== null
                ? Math.max(0, (simCtxTimeSec - audioOriginSec) * 1000)
                : simCtxTimeSec * 1000;

            while (videoQueue.length > 0 && videoQueue[0]!.ptsMs <= clockMs + 16) {
              lastPtsMs = videoQueue.shift()!.ptsMs;
              framesRendered++;
            }

            const tailPts = videoQueue.length > 0 ? videoQueue.at(-1)!.ptsMs : lastPtsMs;
            const action = selectMoviePullAction({
              framesRendered,
              hasAudio: true,
              audioClockStarted: audioOriginSec !== null,
              audioHeadroomSec: audioOriginSec !== null ? nextAudioEndSec - simCtxTimeSec : 0,
              lastAudioPullStalled,
              videoQueueLength: videoQueue.length,
              tailVideoPtsMs: tailPts,
              clockMs,
            });

            if (action.type === 'pullAudio') {
              pullAudioCalls++;
              const res = await runtime.pullAudio(action.targetPtsMs);
              if (res.produced === 0 || res.paused) {
                lastAudioPullStalled = true;
                pullAudioStalls++;
              }
              simCtxTimeSec += 0.002; // ~2 ms WMAv2/demux cost
            } else if (action.type === 'pullVideo') {
              pullVideoCalls++;
              const discardedBefore = runtime.discardedVideoFrames;
              videoFrameEmittedInPull = false;
              await runtime.pull(action.targetPtsMs, false);
              const decodedCount =
                (runtime.discardedVideoFrames - discardedBefore) + (videoFrameEmittedInPull ? 1 : 0);
              simCtxTimeSec += Math.max(1, decodedCount) * 0.03; // simulated 30 ms/frame decode cost
            } else {
              simCtxTimeSec += 0.016; // wait one RAF tick
            }
          }

          const peakBytes = runtime.peakVideoQueueBytes;
          console.info(
            `[mv020-sim] eof=${eof} framesRendered=${framesRendered} audioChunks=${audioChunks} ` +
              `pullVideo=${pullVideoCalls} pullAudio=${pullAudioCalls} stalls=${pullAudioStalls} ` +
              `discarded=${runtime.discardedVideoFrames} skipped=${runtime.skippedVideoPackets} ` +
              `peakQueueBytes=${peakBytes} (${(peakBytes / (1024 * 1024)).toFixed(2)} MiB) ` +
              `minAudioHeadroomMs=${minAudioHeadroomMs.toFixed(1)} ` +
              `maxAudioGapMs=${maxAudioGapMs.toFixed(1)}`,
          );

          expect(eof).toBe(true);
          expect(framesRendered).toBeGreaterThan(3000);
          expect(audioChunks).toBeGreaterThan(300);
          expect(peakBytes).toBeLessThanOrEqual(MAX_VIDEO_QUEUE_BYTES);
          expect(maxAudioGapMs).toBeLessThanOrEqual(250);
        } finally {
          runtime.close();
          await handle.close();
        }
      },
      180_000,
    );
  },
);
