import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  ASF_AUDIO_MEDIA_GUID,
  ASF_DATA_GUID,
  ASF_EXTENDED_STREAM_PROPERTIES_GUID,
  ASF_EXT_SYS_PIXEL_ASPECT_RATIO_GUID,
  ASF_FILE_PROPERTIES_GUID,
  ASF_HEADER_EXTENSION_GUID,
  ASF_HEADER_GUID,
  ASF_MAX_MEDIA_OBJECT_BYTES,
  ASF_PREFETCH_WINDOW_BYTES,
  ASF_SIMPLE_INDEX_GUID,
  ASF_STREAM_PROPERTIES_GUID,
  ASF_VIDEO_MEDIA_GUID,
  AsfDemuxer,
  type AsfPacket,
  type AsyncRangeReader,
  PrefetchRangeReader,
  findMidFileKeyframePacket,
  parseAsfHeader,
  parseSimpleIndex,
  resolveMoviePath,
} from './index.js';
import { WorkerIoClient, WorkerIoError } from '../worker-io-client.js';
import { WORKER_IO_MAX_INFLIGHT, WORKER_IO_MAX_READ_BYTES } from '../protocol.js';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Synthetic ASF builder (zero game assets)
// ---------------------------------------------------------------------------

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function u8(...vals: number[]): Uint8Array {
  return Uint8Array.from(vals);
}

function u16(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, true);
  return b;
}

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, true);
  return b;
}

function u64(v: number): Uint8Array {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, v >>> 0, true);
  dv.setUint32(4, Math.floor(v / 0x100000000) >>> 0, true);
  return b;
}

function wrapObject(guid: Uint8Array, body: Uint8Array): Uint8Array {
  return concat(guid, u64(24 + body.length), body);
}

function buildFileProperties(
  packetSize: number,
  packetCount: number,
  prerollMs: number,
  playDurationMs: number,
): Uint8Array {
  return wrapObject(
    ASF_FILE_PROPERTIES_GUID,
    concat(
      new Uint8Array(16), // File ID
      u64(0), // File size (unused when source.size is provided)
      u64(0), // Creation date
      u64(packetCount),
      u64(playDurationMs * 10000),
      u64(playDurationMs * 10000),
      u64(prerollMs),
      u32(2), // Seekable
      u32(packetSize),
      u32(packetSize),
      u32(1_000_000),
    ),
  );
}

function buildVideoStreamProperties(
  streamNum: number,
  width: number,
  height: number,
  extradata: Uint8Array,
): Uint8Array {
  const bih = new Uint8Array(40);
  const dv = new DataView(bih.buffer);
  // Match real WMV3 encoders where biSize includes the trailing extradata.
  dv.setUint32(0, 40 + extradata.length, true);
  dv.setInt32(4, width, true);
  dv.setInt32(8, height, true);
  dv.setUint16(12, 1, true);
  dv.setUint16(14, 24, true);
  bih.set(u8(0x57, 0x4d, 0x56, 0x33), 16); // 'WMV3'
  const fmt = concat(bih, extradata);
  const ts = concat(u32(width), u32(height), u8(2), u16(fmt.length), fmt);
  return wrapObject(
    ASF_STREAM_PROPERTIES_GUID,
    concat(
      ASF_VIDEO_MEDIA_GUID,
      new Uint8Array(16), // No EC
      u64(0),
      u32(ts.length),
      u32(0),
      u16(streamNum),
      u32(0),
      ts,
    ),
  );
}

function buildAudioStreamProperties(
  streamNum: number,
  sampleRate: number,
  channels: number,
  extradata: Uint8Array,
): Uint8Array {
  const ts = concat(
    u16(0x0161), // WMAv2
    u16(channels),
    u32(sampleRate),
    u32(24000),
    u16(8192),
    u16(16),
    u16(extradata.length),
    extradata,
  );
  return wrapObject(
    ASF_STREAM_PROPERTIES_GUID,
    concat(
      ASF_AUDIO_MEDIA_GUID,
      new Uint8Array(16),
      u64(0),
      u32(ts.length),
      u32(0),
      u16(streamNum),
      u32(0),
      ts,
    ),
  );
}

function buildHeaderExtensionWithPar(videoStreamNum: number): Uint8Array {
  const extStreamBody = concat(
    new Uint8Array(48), // start..bufferFullness
    u16(videoStreamNum),
    u16(0), // langIdx
    u64(0), // avgTimePerFrame
    u16(0), // nameCount
    u16(1), // extCount
    ASF_EXT_SYS_PIXEL_ASPECT_RATIO_GUID,
    u16(2), // dataSize = 2 bytes (sarNum, sarDen)
    u32(0), // infoLen
  );
  const extStreamObj = wrapObject(ASF_EXTENDED_STREAM_PROPERTIES_GUID, extStreamBody);
  return wrapObject(
    ASF_HEADER_EXTENSION_GUID,
    concat(new Uint8Array(16), u16(6), u32(extStreamObj.length), extStreamObj),
  );
}

function padPacket(body: Uint8Array, packetSize: number): Uint8Array {
  expect(body.length).toBeLessThanOrEqual(packetSize);
  const out = new Uint8Array(packetSize);
  out.set(body, 0);
  out.fill(0xee, body.length); // Non-zero padding sentinel
  return out;
}

function buildSimpleIndex(entries: Array<[pktNum: number, pktCount: number]>): Uint8Array {
  const rawEntries = concat(...entries.map(([n, c]) => concat(u32(n), u16(c))));
  return wrapObject(
    ASF_SIMPLE_INDEX_GUID,
    concat(
      new Uint8Array(16),
      u64(1000 * 10000), // 1000 ms
      u32(4),
      u32(entries.length),
      rawEntries,
    ),
  );
}

function memoryReader(buf: Uint8Array, stats?: { reads: number }): AsyncRangeReader {
  return {
    size: buf.length,
    async read(offset: number, length: number): Promise<Uint8Array> {
      if (stats) stats.reads++;
      return buf.slice(offset, offset + length);
    },
  };
}

function fileRangeReader(path: string, size: number): { reader: AsyncRangeReader; close: () => Promise<void> } {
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
      if (fhPromise) {
        const fh = await fhPromise;
        await fh.close();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Synthetic unit tests
// ---------------------------------------------------------------------------

describe('ASF demuxer (synthetic)', () => {
  it('parses headers, single/multi/compressed payloads, padding, fragments, PAR, preroll, and Simple Index', async () => {
    const PKT_SIZE = 128;
    const PREROLL = 3000;
    const videoExtra = u8(0x4f, 0xf1, 0x08, 0x01, 0x00);
    const audioExtra = u8(0x00, 0x88, 0x00, 0x00, 0x0f, 0x00, 0x00, 0x00, 0x00, 0x00);

    // propertyFlags = 0x5d => streamNum u8 (1), objNum u8 (1), off u32 (3), repLen u8 (1)
    const PROP = 0x5d;
    const EC = u8(0x82, 0x00, 0x00); // 2-byte error correction prefix

    // Packet 0: single-payload with u8 padding (lengthTypeFlags: bit0=0, padType=1 -> 0x08)
    // Carries full audio packet of 32 bytes (stream 1, keyframe, pts=3000 -> 0)
    const audioPayload = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const p0HeadNoPad = 3 + 2 + 1 + 6 + (1 + 1 + 4 + 1 + 8); // EC + flags + padU8 + send/dur + payloadHdr
    const p0Pad = PKT_SIZE - p0HeadNoPad - audioPayload.length;
    const pkt0 = padPacket(
      concat(
        EC,
        u8(0x08, PROP),
        u8(p0Pad),
        u32(0),
        u16(33),
        u8(0x80 | 1), // stream 1 + keyframe
        u8(1), // objNum
        u32(0), // offset
        u8(8), // repLen
        u32(audioPayload.length),
        u32(PREROLL),
        audioPayload,
      ),
      PKT_SIZE,
    );

    // Packet 1: multi-payload (bit0=1, padType=2 u16 -> 0x11)
    //   - Payload A: video keyframe (stream 2), repLen=10 carrying PAR 40:33, pts=3033 -> 33
    //   - Payload B: compressed video payload (repLen=1), basePts=3066, delta=33, 3 sub-payloads
    const vKey = u8(0xaa, 0xbb, 0xcc, 0xdd, 0xee);
    const sub0 = u8(1, 2, 3);
    const sub1 = u8(4, 5);
    const sub2 = u8(6, 7, 8, 9);
    const compBody = concat(u8(sub0.length), sub0, u8(sub1.length), sub1, u8(sub2.length), sub2);
    const p1PayA = concat(
      u8(0x80 | 2),
      u8(1),
      u32(0),
      u8(10),
      u32(vKey.length),
      u32(PREROLL + 33),
      u8(40, 33), // PAR extension
      u16(vKey.length),
      vKey,
    );
    const p1PayB = concat(
      u8(2), // non-keyframe
      u8(2),
      u32(PREROLL + 66), // base PTS
      u8(1), // compressed repLen == 1
      u8(33), // ptsDeltaMs
      u16(compBody.length),
      compBody,
    );
    const p1HeaderLen = 3 + 2 + 2 + 6 + 1;
    const p1Pad = PKT_SIZE - p1HeaderLen - p1PayA.length - p1PayB.length;
    const pkt1 = padPacket(
      concat(
        EC,
        u8(0x11, PROP),
        u16(p1Pad),
        u32(33),
        u16(100),
        u8((2 << 6) | 2), // payLenType=u16, count=2
        p1PayA,
        p1PayB,
      ),
      PKT_SIZE,
    );

    // Packets 2..4: fragmented 150-byte video P-frame across 3 single-payload packets
    // (pts=3200 -> 200; pkt2 no padding, pkt3 no padding, pkt4 with u8 padding)
    const fragFull = Uint8Array.from({ length: 150 }, (_, i) => (i * 7) & 0xff);
    const singleNoPadHdr = 3 + 2 + 6 + (1 + 1 + 4 + 1 + 10);
    const singleCap = PKT_SIZE - singleNoPadHdr; // 100 bytes
    const part0 = fragFull.subarray(0, 60);
    const part1 = fragFull.subarray(60, 120);
    const part2 = fragFull.subarray(120, 150);

    const makeFragPkt = (chunk: Uint8Array, off: number, padU16: boolean): Uint8Array => {
      if (padU16) {
        const hdr = 3 + 2 + 2 + 6 + (1 + 1 + 4 + 1 + 10);
        const pad = PKT_SIZE - hdr - chunk.length;
        return padPacket(
          concat(
            EC,
            u8(0x10, PROP),
            u16(pad),
            u32(200),
            u16(33),
            u8(2),
            u8(5),
            u32(off),
            u8(10),
            u32(fragFull.length),
            u32(PREROLL + 200),
            u8(40, 33),
            chunk,
          ),
          PKT_SIZE,
        );
      }
      expect(chunk.length).toBeLessThanOrEqual(singleCap);
      const hdr = 3 + 2 + 1 + 6 + (1 + 1 + 4 + 1 + 10);
      const pad = PKT_SIZE - hdr - chunk.length;
      return padPacket(
        concat(
          EC,
          u8(0x08, PROP),
          u8(pad),
          u32(200),
          u16(33),
          u8(2),
          u8(5),
          u32(off),
          u8(10),
          u32(fragFull.length),
          u32(PREROLL + 200),
          u8(40, 33),
          chunk,
        ),
        PKT_SIZE,
      );
    };
    const pkt2 = makeFragPkt(part0, 0, false);
    const pkt3 = makeFragPkt(part1, 60, true);
    const pkt4 = makeFragPkt(part2, 120, false);

    // Packet 5: single-payload with ZERO padding (padType=0, lengthTypeFlags=0x00), exact fill
    const exactCap = PKT_SIZE - (3 + 2 + 6 + 1 + 1 + 4 + 1 + 8); // 102 bytes
    const exactPayload = Uint8Array.from({ length: exactCap }, (_, i) => 0x50 ^ i);
    const pkt5 = concat(
      EC,
      u8(0x00, PROP),
      u32(300),
      u16(33),
      u8(0x80 | 2),
      u8(6),
      u32(0),
      u8(8),
      u32(exactPayload.length),
      u32(PREROLL + 300),
      exactPayload,
    );
    expect(pkt5.length).toBe(PKT_SIZE);

    const children = concat(
      buildFileProperties(PKT_SIZE, 6, PREROLL, 5000),
      buildHeaderExtensionWithPar(2),
      buildAudioStreamProperties(1, 44100, 2, audioExtra),
      buildVideoStreamProperties(2, 704, 480, videoExtra),
    );
    const headerObj = wrapObject(ASF_HEADER_GUID, concat(u32(4), u8(1, 2), children));
    const dataBody = concat(new Uint8Array(16), u64(6), u16(0), pkt0, pkt1, pkt2, pkt3, pkt4, pkt5);
    const dataObj = wrapObject(ASF_DATA_GUID, dataBody);
    const simpleIdxObj = buildSimpleIndex([
      [1, 1],
      [5, 1],
    ]);
    const file = concat(headerObj, dataObj, simpleIdxObj);

    const parsedHdr = parseAsfHeader(file);
    expect(parsedHdr.packetSize).toBe(PKT_SIZE);
    expect(parsedHdr.prerollMs).toBe(PREROLL);
    expect(parsedHdr.durationMs).toBe(2000);
    expect(parsedHdr.video?.fourcc).toBe('WMV3');
    expect(parsedHdr.video?.extradata).toEqual(videoExtra);
    expect(parsedHdr.video?.parReplicatedOffset).toBe(8);
    expect(parsedHdr.audio?.sampleRate).toBe(44100);
    expect(parsedHdr.audio?.extradata).toEqual(audioExtra);

    const demuxer = await AsfDemuxer.open(memoryReader(file));
    expect(demuxer.sarNum).toBe(40);
    expect(demuxer.sarDen).toBe(33);
    expect(demuxer.simpleIndex?.entries).toEqual([
      { packetNumber: 1, packetCount: 1 },
      { packetNumber: 5, packetCount: 1 },
    ]);
    expect(findMidFileKeyframePacket(demuxer.simpleIndex, demuxer.dataPacketCount)).toBe(5);
    expect(findMidFileKeyframePacket(null, 100)).toBe(50);

    const pkts: AsfPacket[] = [];
    for (let p = await demuxer.nextPacket(); p !== null; p = await demuxer.nextPacket()) {
      pkts.push(p);
    }
    expect(pkts.map((p) => [p.kind, p.streamIndex, p.ptsMs, p.size, p.isKeyframe])).toEqual([
      ['audio', 0, 0, 32, true],
      ['video', 1, 33, 5, true],
      ['video', 1, 66, 3, false],
      ['video', 1, 99, 2, false],
      ['video', 1, 132, 4, false],
      ['video', 1, 200, 150, false],
      ['video', 1, 300, exactCap, true],
    ]);
    expect(pkts[0]!.data).toEqual(audioPayload);
    expect(pkts[1]!.data).toEqual(vKey);
    expect(pkts[2]!.data).toEqual(sub0);
    expect(pkts[3]!.data).toEqual(sub1);
    expect(pkts[4]!.data).toEqual(sub2);
    expect(pkts[5]!.data).toEqual(fragFull);
    expect(pkts[6]!.data).toEqual(exactPayload);

    // Seeking into packet 3 (mid-fragment) must drop the orphan tail and resume at packet 5.
    demuxer.seekToPacket(3);
    const afterSeek = await demuxer.nextPacket();
    expect(afterSeek?.ptsMs).toBe(300);
    expect(afterSeek?.isKeyframe).toBe(true);
    expect(await demuxer.nextPacket()).toBeNull();
  });

  it('returns null from parseSimpleIndex for non-matching GUID', () => {
    expect(parseSimpleIndex(new Uint8Array(64))).toBeNull();
  });

  it('resolves movie paths case-insensitively with HD/SD twin fallback', () => {
    const paths = ['mv000.pak', 'mv001.pak', 'IC/MV070.pak', 'IC/MV071.pak', 'IC/mv020.pak'];
    expect(resolveMoviePath(paths, 'mv07', 'HD')).toBe('IC/MV070.pak');
    expect(resolveMoviePath(paths, 'MV07', 'SD')).toBe('IC/MV071.pak');
    expect(resolveMoviePath(paths, 'mv02', 'SD')).toBe('IC/mv020.pak'); // falls back to HD when SD absent
    expect(resolveMoviePath(paths, 'IC/MV070.PAK', 'HD')).toBe('IC/MV070.pak');
    expect(resolveMoviePath(paths, 'mv99', 'HD')).toBeNull();
  });

  it('PrefetchRangeReader coalesces reads into 256 KiB aligned windows and WorkerIoClient enforces bounds', async () => {
    const raw = Uint8Array.from({ length: ASF_PREFETCH_WINDOW_BYTES * 2 + 123 }, (_, i) => i & 0xff);
    const stats = { reads: 0 };
    const pref = new PrefetchRangeReader(memoryReader(raw, stats));
    const a = await pref.read(0, 1024);
    const b = await pref.read(1024, 1024);
    expect(a).toEqual(raw.subarray(0, 1024));
    expect(b).toEqual(raw.subarray(1024, 2048));
    expect(stats.reads).toBe(1);

    // Cross-boundary read should pull window 1 + prefetch window 2.
    const cross = await pref.read(ASF_PREFETCH_WINDOW_BYTES - 16, 64);
    expect(cross).toEqual(raw.subarray(ASF_PREFETCH_WINDOW_BYTES - 16, ASF_PREFETCH_WINDOW_BYTES + 48));

    // WorkerIoClient enforces <= 4 in-flight and <= 8 MiB per request.
    let active = 0;
    let peak = 0;
    let maxSeenLen = 0;
    const sent: Array<{ id: number; offset: number; length: number }> = [];
    const client = new WorkerIoClient((req) => {
      active++;
      peak = Math.max(peak, active);
      maxSeenLen = Math.max(maxSeenLen, req.length);
      sent.push(req);
    });

    const reads = Array.from({ length: 10 }, (_, i) => client.read('mv000.pak', i * 16, 16));
    expect(client.inflightCount).toBe(WORKER_IO_MAX_INFLIGHT);
    expect(client.queuedCount).toBe(6);

    while (sent.length > 0) {
      const req = sent.shift()!;
      active--;
      const buf = new ArrayBuffer(req.length);
      new Uint8Array(buf).fill(req.id);
      client.handleReply({ type: 'readResult', id: req.id, buffer: buf });
    }
    const results = await Promise.all(reads);
    expect(peak).toBeLessThanOrEqual(WORKER_IO_MAX_INFLIGHT);
    expect(maxSeenLen).toBeLessThanOrEqual(WORKER_IO_MAX_READ_BYTES);
    expect(results[9]![0]).toBe(10);

    // Error reply propagation.
    const bad = client.read('missing.pak', 0, 16);
    const badReq = sent.shift()!;
    client.handleReply({ type: 'readError', id: badReq.id, code: 'NOT_FOUND' });
    await expect(bad).rejects.toBeInstanceOf(WorkerIoError);
  });

  it('drops mediaObjectSize exceeding ASF_MAX_MEDIA_OBJECT_BYTES without allocating and continues', async () => {
    const PKT_SIZE = 64;
    const PREROLL = 3000;
    const makeSingle = (obj: number, objSize: number, payload: Uint8Array, pts: number): Uint8Array => {
      const hdrLen = 3 + 2 + 1 + 6 + 1 + 1 + 4 + 1 + 8;
      const pad = PKT_SIZE - hdrLen - payload.length;
      return padPacket(
        concat(
          u8(0x82, 0, 0, 0x08, 0x5d, pad),
          u32(pts),
          u16(33),
          u8(0x80 | 1, obj),
          u32(0),
          u8(8),
          u32(objSize),
          u32(PREROLL + pts),
          payload,
        ),
        PKT_SIZE,
      );
    };
    const huge = makeSingle(1, ASF_MAX_MEDIA_OBJECT_BYTES + 1, u8(1, 2, 3), 0);
    const giant = makeSingle(2, 0xffffffff, u8(4, 5), 33);
    const ok = makeSingle(3, 4, u8(9, 8, 7, 6), 66);
    const children = concat(
      buildFileProperties(PKT_SIZE, 3, PREROLL, 5000),
      buildVideoStreamProperties(1, 16, 16, new Uint8Array(0)),
    );
    const headerObj = wrapObject(ASF_HEADER_GUID, concat(u32(2), u8(1, 2), children));
    const dataObj = wrapObject(ASF_DATA_GUID, concat(new Uint8Array(16), u64(3), u16(0), huge, giant, ok));
    const demuxer = await AsfDemuxer.open(memoryReader(concat(headerObj, dataObj)));
    const p = await demuxer.nextPacket();
    expect(p?.ptsMs).toBe(66);
    expect(p?.data).toEqual(u8(9, 8, 7, 6));
    expect(await demuxer.nextPacket()).toBeNull();
  });

  it('WorkerIoClient.cancelAll keeps inflight wire slots reserved until replies arrive', async () => {
    const sent: number[] = [];
    const cancelled: number[] = [];
    const client = new WorkerIoClient(
      (req) => sent.push(req.id),
      2,
      1024,
      (id) => cancelled.push(id),
    );
    const r1 = client.read('a.pak', 0, 4);
    const r2 = client.read('a.pak', 4, 4);
    const r3 = client.read('a.pak', 8, 4);
    expect(sent).toEqual([1, 2]);

    client.cancelAll();
    await expect(r1).rejects.toMatchObject({ code: 'ABORTED' });
    await expect(r2).rejects.toMatchObject({ code: 'ABORTED' });
    await expect(r3).rejects.toMatchObject({ code: 'ABORTED' });
    expect(cancelled).toEqual([1, 2]);
    // Both wire slots stay occupied until replies 1 & 2 come back.
    expect(client.inflightCount).toBe(2);

    const r4 = client.read('a.pak', 12, 4);
    expect(sent).toEqual([1, 2]); // Still queued!
    expect(client.queuedCount).toBe(1);

    // Late reply for cancelled id=1 frees slot and dispatches id=4.
    client.handleReply({ type: 'readError', id: 1, code: 'ABORTED' });
    expect(sent).toEqual([1, 2, 4]);
    client.handleReply({ type: 'readResult', id: 2, buffer: new ArrayBuffer(4) });
    const okBuf = new ArrayBuffer(4);
    new Uint8Array(okBuf).set([1, 2, 3, 4]);
    client.handleReply({ type: 'readResult', id: 4, buffer: okBuf });
    expect(await r4).toEqual(u8(1, 2, 3, 4));
    expect(client.inflightCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Real-asset-gated 32-file ffprobe parity test
// ---------------------------------------------------------------------------

const RESOURCE_DIR = process.env.WA2_RESOURCE_DIR;

async function listMoviePaks(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const dir of [root, join(root, 'IC')]) {
    if (!existsSync(dir)) continue;
    const entries = await readdir(dir);
    for (const name of entries) {
      if (/^mv.*\.pak$/i.test(name)) {
        out.push(join(dir, name));
      }
    }
  }
  return out.sort((a, b) => relative(root, a).localeCompare(relative(root, b)));
}

describe.skipIf(!RESOURCE_DIR || !existsSync(RESOURCE_DIR))(
  'ASF demuxer ffprobe parity (WA2_RESOURCE_DIR)',
  () => {
    it(
      'matches ffprobe -show_packets (stream, pts, size, keyflag) across all 32 mv*.pak files',
      async () => {
        const root = RESOURCE_DIR!;
        const files = await listMoviePaks(root);
        expect(files.length).toBe(32);

        const mismatches: string[] = [];
        let totalPackets = 0;

        for (const absPath of files) {
          const rel = relative(root, absPath);
          const st = await stat(absPath);
          const [{ stdout }, tsLines] = await Promise.all([
            execFileAsync(
              '/usr/bin/ffprobe',
              [
                '-v',
                'error',
                '-show_entries',
                'packet=stream_index,pts,size,flags',
                '-of',
                'csv=p=0',
                absPath,
              ],
              { maxBuffer: 64 * 1024 * 1024 },
            ),
            (async () => {
              const handle = fileRangeReader(absPath, st.size);
              try {
                const demuxer = await AsfDemuxer.open(handle.reader);
                const isSd = /1\.pak$/i.test(rel);
                if (isSd) {
                  expect(demuxer.header.video?.width).toBe(704);
                  expect(demuxer.header.video?.height).toBe(480);
                  expect(demuxer.sarNum).toBe(40);
                  expect(demuxer.sarDen).toBe(33);
                } else {
                  expect(demuxer.header.video?.width).toBe(1280);
                  expect(demuxer.header.video?.height).toBe(720);
                  expect(demuxer.sarNum).toBe(1);
                  expect(demuxer.sarDen).toBe(1);
                }
                const lines: string[] = [];
                for (let p = await demuxer.nextPacket(); p !== null; p = await demuxer.nextPacket()) {
                  lines.push(`${p.streamIndex},${p.ptsMs},${p.size},${p.isKeyframe ? 'K' : '_'}`);
                }
                return lines;
              } finally {
                await handle.close();
              }
            })(),
          ]);

          const ffLines = stdout
            .trim()
            .split('\n')
            .filter((l) => l.length > 0)
            .map((l) => {
              const [si, pts, sz, flags] = l.split(',');
              return `${si},${pts},${sz},${flags?.startsWith('K') ? 'K' : '_'}`;
            });

          totalPackets += ffLines.length;
          if (tsLines.length !== ffLines.length) {
            mismatches.push(`${rel}: count ts=${tsLines.length} ffprobe=${ffLines.length}`);
            continue;
          }
          for (let i = 0; i < ffLines.length; i++) {
            if (tsLines[i] !== ffLines[i]) {
              mismatches.push(`${rel}[${i}]: ts=${tsLines[i]} ffprobe=${ffLines[i]}`);
              break;
            }
          }
        }

        expect(totalPackets).toBeGreaterThan(100_000);
        expect(mismatches).toEqual([]);
      },
      180_000,
    );
  },
);
