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
import { MovieRuntime } from './movie-runtime.js';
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

  it('skips non-keyframe video packets and flushes when lagging >100 ms (mock WASM)', async () => {
    const {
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
    const makePkt = (obj: number, pts: number, key: boolean): Uint8Array => {
      const payload = Uint8Array.of(obj);
      const hdrLen = 3 + 2 + 1 + 6 + 1 + 1 + 4 + 1 + 8;
      const pad = PKT_SIZE - hdrLen - payload.length;
      const out = new Uint8Array(PKT_SIZE);
      out.set(
        cat(
          Uint8Array.of(0x82, 0, 0, 0x08, 0x5d, pad),
          u32(pts),
          u16(33),
          Uint8Array.of((key ? 0x80 : 0) | 1, obj),
          u32(0),
          Uint8Array.of(8),
          u32(payload.length),
          u32(PREROLL + pts),
          payload,
        ),
      );
      return out;
    };

    const framesSpec: Array<[number, boolean]> = [
      [0, true],
      [33, false],
      [66, false],
      [99, false],
      [500, true],
      [533, false],
    ];
    const dataPkts = framesSpec.map(([pts, key], idx) => makePkt(idx + 1, pts, key));
    const bih = new Uint8Array(40);
    const dv = new DataView(bih.buffer);
    dv.setUint32(0, 40, true);
    dv.setInt32(4, 4, true);
    dv.setInt32(8, 2, true);
    bih.set([0x57, 0x4d, 0x56, 0x33], 16);
    const ts = cat(u32(4), u32(2), Uint8Array.of(2), u16(40), bih);
    const fp = wrap(
      ASF_FILE_PROPERTIES_GUID,
      cat(new Uint8Array(32), u64(dataPkts.length), u64(4000 * 10000), u64(4000 * 10000), u64(PREROLL), u32(2), u32(PKT_SIZE), u32(PKT_SIZE), u32(1000)),
    );
    const sp = wrap(
      ASF_STREAM_PROPERTIES_GUID,
      cat(ASF_VIDEO_MEDIA_GUID, new Uint8Array(16), u64(0), u32(ts.length), u32(0), u16(1), u32(0), ts),
    );
    const hdr = wrap(ASF_HEADER_GUID, cat(u32(2), Uint8Array.of(1, 2), fp, sp));
    const data = wrap(ASF_DATA_GUID, cat(new Uint8Array(16), u64(dataPkts.length), u16(0), ...dataPkts));
    const file = cat(hdr, data);

    const heap = new Uint8Array(4096);
    let allocPtr = 64;
    let flushes = 0;
    let pendingPts: number | null = null;
    let pendingKey = 0;
    const mockMod = {
      HEAPU8: heap,
      HEAPF32: new Float32Array(heap.buffer),
      _malloc: (n: number) => {
        const p = allocPtr;
        allocPtr += (n + 7) & ~7;
        return p;
      },
      _free: () => {},
      _video_init: () => 1,
      _video_send: (_h: number, dataPtr: number, _len: number, pts: number, key: number) => {
        if (dataPtr === 0) return 0;
        pendingPts = pts;
        pendingKey = key;
        return 0;
      },
      _video_receive: () => (pendingPts === null ? 0 : 1),
      _video_decode: () => 0,
      _video_flush: () => {
        flushes++;
        pendingPts = null;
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
      _video_pts_ms: () => {
        const p = pendingPts ?? 0;
        pendingPts = null;
        return p;
      },
      _video_is_keyframe: () => pendingKey,
      _video_sar_num: () => 1,
      _video_sar_den: () => 1,
      _video_copy_yuv420p: () => 1,
    } as unknown as Wa2MovieEmscriptenModule;

    const msgs: MovieWorkerMessage[] = [];
    const reader: AsyncRangeReader = {
      size: file.length,
      read: async (off, len) => file.slice(off, off + len),
    };
    const runtime = new MovieRuntime({
      loadModule: async () => mockMod,
      createReader: () => reader,
      emit: (m) => msgs.push(m),
    });
    await runtime.open(7, 'synth.pak', file.length);
    await runtime.pull(0, false); // decodes pts=0 keyframe
    await runtime.pull(250, false); // lags by 250 ms > 100 ms -> skips 33, 66, 99, lands on 500 keyframe
    const videoPts = msgs
      .filter((m): m is Extract<MovieWorkerMessage, { type: 'videoFrame' }> => m.type === 'videoFrame')
      .map((m) => [m.frame.ptsMs, m.isKeyframe]);
    expect(videoPts).toEqual([
      [0, true],
      [500, true],
    ]);
    expect(flushes).toBe(1);
    expect(runtime.skippedVideoPackets).toBe(3);

    // Also test benchmark recommendSd toggle using deterministic mock clock (30 ms/frame -> SD).
    let tick = 0;
    const slowBench = await runMovieBenchmark(reader, mockMod, 2, {
      now: () => {
        tick += 30;
        return tick;
      },
    });
    expect(slowBench.recommendSd).toBe(true);
    expect(slowBench.avgMs).toBe(30);
    runtime.close();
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
  },
);
