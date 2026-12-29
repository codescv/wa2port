import {
  ASF_DATA_GUID,
  ASF_HEADER_GUID,
  ASF_SIMPLE_INDEX_GUID,
  guidEquals,
  readU16LE,
  readU32LE,
  readU64LE,
} from './asf-guids.js';
import {
  type AsfAudioSpread,
  type AsfHeader,
  type AsfSimpleIndex,
  type AsfStreamInfo,
  parseAsfHeader,
  parseSimpleIndex,
} from './asf-header.js';

/** Default prefetch window size for ASF demuxing (256 KiB per spec). */
export const ASF_PREFETCH_WINDOW_BYTES = 256 * 1024;
/** Maximum reassembled ASF media object size (8 MiB) to prevent corrupt-file OOM. */
export const ASF_MAX_MEDIA_OBJECT_BYTES = 8 * 1024 * 1024;
const MAX_CACHED_WINDOWS = 3;
const INITIAL_PROBE_BYTES = 64 * 1024;
const MAX_TRAILER_READ_BYTES = 1024 * 1024;

export interface AsyncRangeReader {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/**
 * Fixed-window read-ahead cache wrapping an `AsyncRangeReader`.
 * Prefetches the next aligned 256 KiB window while keeping concurrent reads
 * strictly bounded (at most 1 current + 1 prefetch = 2 in flight per reader).
 */
export class PrefetchRangeReader implements AsyncRangeReader {
  readonly size: number;
  private readonly inner: AsyncRangeReader;
  private readonly windowSize: number;
  private readonly cache = new Map<number, Promise<Uint8Array>>();
  private readonly lru: number[] = [];

  constructor(inner: AsyncRangeReader, windowSize = ASF_PREFETCH_WINDOW_BYTES) {
    this.inner = inner;
    this.size = inner.size;
    this.windowSize = Math.max(4096, windowSize);
  }

  clear(): void {
    this.cache.clear();
    this.lru.length = 0;
  }

  private getWindow(winIdx: number): Promise<Uint8Array> {
    const existing = this.cache.get(winIdx);
    if (existing) return existing;

    const start = winIdx * this.windowSize;
    const len = Math.min(this.windowSize, Math.max(0, this.size - start));
    const promise =
      len === 0
        ? Promise.resolve(new Uint8Array(0))
        : this.inner.read(start, len).catch((err) => {
            this.cache.delete(winIdx);
            throw err;
          });

    this.cache.set(winIdx, promise);
    this.lru.push(winIdx);
    while (this.lru.length > MAX_CACHED_WINDOWS) {
      const oldest = this.lru.shift()!;
      this.cache.delete(oldest);
    }
    return promise;
  }

  private prefetchWindow(winIdx: number): void {
    if (winIdx * this.windowSize >= this.size) return;
    if (this.cache.has(winIdx)) return;
    // Swallow unhandled rejection on speculative prefetch; foreground reader observes it if needed.
    void this.getWindow(winIdx).catch(() => {});
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    if (offset < 0 || length < 0 || offset + length > this.size) {
      throw new RangeError(
        `Range out of bounds: offset=${offset} length=${length} size=${this.size}`,
      );
    }
    if (length === 0) return new Uint8Array(0);

    const firstWin = Math.floor(offset / this.windowSize);
    const lastWin = Math.floor((offset + length - 1) / this.windowSize);

    if (firstWin === lastWin) {
      const win = await this.getWindow(firstWin);
      const local = offset - firstWin * this.windowSize;
      // Prefetch next window when consuming the second half of the current window.
      if (local + length >= this.windowSize / 2) {
        this.prefetchWindow(firstWin + 1);
      }
      return win.subarray(local, local + length);
    }

    const out = new Uint8Array(length);
    let written = 0;
    for (let w = firstWin; w <= lastWin; w++) {
      const win = await this.getWindow(w);
      const winStart = w * this.windowSize;
      const sliceStart = Math.max(0, offset + written - winStart);
      const toCopy = Math.min(length - written, win.length - sliceStart);
      out.set(win.subarray(sliceStart, sliceStart + toCopy), written);
      written += toCopy;
    }
    this.prefetchWindow(lastWin + 1);
    return out;
  }
}

export interface AsfPacket {
  readonly streamNumber: number;
  readonly streamIndex: number;
  readonly kind: 'video' | 'audio';
  readonly ptsMs: number;
  readonly size: number;
  readonly isKeyframe: boolean;
  readonly data: Uint8Array;
}

interface PendingAssembly {
  objectNumber: number;
  totalSize: number;
  ptsMs: number;
  isKeyframe: boolean;
  received: number;
  data: Uint8Array;
}

function readVarInt(
  buf: Uint8Array,
  pos: number,
  type: number,
  end: number,
): [value: number, nextPos: number] {
  switch (type) {
    case 0:
      return [0, pos];
    case 1:
      if (pos + 1 > end) throw new Error('ASF packet truncated (u8)');
      return [buf[pos]!, pos + 1];
    case 2:
      if (pos + 2 > end) throw new Error('ASF packet truncated (u16)');
      return [readU16LE(buf, pos), pos + 2];
    case 3:
      if (pos + 4 > end) throw new Error('ASF packet truncated (u32)');
      return [readU32LE(buf, pos), pos + 4];
    default:
      throw new Error(`Invalid ASF varint type: ${type}`);
  }
}

function descrambleAudio(src: Uint8Array, spread: AsfAudioSpread): Uint8Array {
  const { span, virtualPacketLength: blkLen, virtualChunkLength: chunkLen } = spread;
  if (span <= 1 || blkLen <= 0 || chunkLen <= 0 || blkLen % chunkLen !== 0) {
    return src;
  }
  const chunksPerBlk = blkLen / chunkLen;
  const totalBlk = span * blkLen;
  if (src.length < totalBlk) return src;
  const out = new Uint8Array(src.length);
  for (let off = 0; off + totalBlk <= src.length; off += totalBlk) {
    for (let y = 0; y < span; y++) {
      for (let x = 0; x < chunksPerBlk; x++) {
        const srcPos = off + (x * span + y) * chunkLen;
        const dstPos = off + (y * chunksPerBlk + x) * chunkLen;
        out.set(src.subarray(srcPos, srcPos + chunkLen), dstPos);
      }
    }
  }
  return out;
}

/**
 * Pure-TS ASF demuxer over an `AsyncRangeReader`.
 * Handles fixed-size packets, EC header (`0x82`), single- and multi-payload
 * packets, trailing padding (`lengthTypeFlags` bits 3..4), compressed payloads
 * (`replicatedDataLength == 1`), fragment reassembly, keyframe flags, preroll
 * subtraction, PAR payload extensions, and trailing Simple Index Objects.
 */
export class AsfDemuxer {
  readonly header: AsfHeader;
  readonly simpleIndex: AsfSimpleIndex | null;
  readonly dataOffset: number;
  readonly dataPacketCount: number;
  sarNum: number;
  sarDen: number;

  private readonly reader: PrefetchRangeReader;
  private readonly streamByNumber = new Map<number, AsfStreamInfo>();
  private readonly assemblies = new Map<number, PendingAssembly>();
  private readonly queue: AsfPacket[] = [];
  private queueHead = 0;
  private packetIndex = 0;

  private constructor(
    reader: PrefetchRangeReader,
    header: AsfHeader,
    simpleIndex: AsfSimpleIndex | null,
    dataOffset: number,
    dataPacketCount: number,
  ) {
    this.reader = reader;
    this.header = header;
    this.simpleIndex = simpleIndex;
    this.dataOffset = dataOffset;
    this.dataPacketCount = dataPacketCount;
    this.sarNum = header.video?.sarNum ?? 1;
    this.sarDen = header.video?.sarDen ?? 1;
    for (const s of header.streams) {
      this.streamByNumber.set(s.streamNumber, s);
    }
  }

  static async open(
    source: AsyncRangeReader,
    windowSize = ASF_PREFETCH_WINDOW_BYTES,
  ): Promise<AsfDemuxer> {
    if (source.size < 30) {
      throw new Error(`ASF file too small: ${source.size} bytes`);
    }
    const reader =
      source instanceof PrefetchRangeReader ? source : new PrefetchRangeReader(source, windowSize);

    const probeLen = Math.min(source.size, INITIAL_PROBE_BYTES);
    let head = await reader.read(0, probeLen);
    if (!guidEquals(head, 0, ASF_HEADER_GUID)) {
      throw new Error('Missing ASF Header Object GUID');
    }
    const headerSize = readU64LE(head, 16);
    if (headerSize < 30 || headerSize + 50 > source.size) {
      throw new Error(`Invalid ASF headerSize=${headerSize} for fileSize=${source.size}`);
    }
    if (head.length < headerSize + 50) {
      head = await reader.read(0, headerSize + 50);
    }

    const header = parseAsfHeader(head.subarray(0, headerSize));
    const dataHdr = head.subarray(headerSize, headerSize + 50);
    if (!guidEquals(dataHdr, 0, ASF_DATA_GUID)) {
      throw new Error('Missing ASF Data Object GUID after Header Object');
    }
    const dataObjSize = readU64LE(dataHdr, 16);
    const dataObjPackets = readU64LE(dataHdr, 40);
    const dataOffset = headerSize + 50;
    const maxPacketsInFile = Math.floor((source.size - dataOffset) / header.packetSize);
    const declaredPackets = header.dataPacketCount > 0 ? header.dataPacketCount : dataObjPackets;
    const dataPacketCount =
      declaredPackets > 0 ? Math.min(declaredPackets, maxPacketsInFile) : maxPacketsInFile;

    // Parse trailing objects (Simple Index) if Data Object has a known finite size.
    let simpleIndex: AsfSimpleIndex | null = null;
    if (dataObjSize >= 50) {
      const trailerStart = headerSize + dataObjSize;
      if (trailerStart + 24 <= source.size) {
        simpleIndex = await AsfDemuxer.readSimpleIndex(source, trailerStart);
      }
    }

    const demuxer = new AsfDemuxer(reader, header, simpleIndex, dataOffset, dataPacketCount);

    // Peek the first few data packets when PAR lives in payload replicatedData so
    // callers see accurate SAR (e.g. 40:33 for SD 704x480) right after open().
    if (header.video && header.video.parReplicatedOffset >= 0 && dataPacketCount > 0) {
      const peekCount = Math.min(4, dataPacketCount);
      for (let i = 0; i < peekCount; i++) {
        const pkt = await reader.read(dataOffset + i * header.packetSize, header.packetSize);
        demuxer.peekParFromPacket(pkt);
        if (demuxer.sarNum !== 1 || demuxer.sarDen !== 1) break;
      }
    }

    return demuxer;
  }

  private static async readSimpleIndex(
    source: AsyncRangeReader,
    trailerStart: number,
  ): Promise<AsfSimpleIndex | null> {
    const remaining = source.size - trailerStart;
    if (remaining <= MAX_TRAILER_READ_BYTES) {
      const buf = await source.read(trailerStart, remaining);
      let pos = 0;
      while (pos + 24 <= buf.length) {
        const objSize = readU64LE(buf, pos + 16);
        if (objSize < 24 || pos + objSize > buf.length) break;
        if (guidEquals(buf, pos, ASF_SIMPLE_INDEX_GUID)) {
          return parseSimpleIndex(buf.subarray(pos, pos + objSize));
        }
        pos += objSize;
      }
      return null;
    }

    let pos = trailerStart;
    while (pos + 24 <= source.size) {
      const hdr = await source.read(pos, 24);
      const objSize = readU64LE(hdr, 16);
      if (objSize < 24 || pos + objSize > source.size) break;
      if (guidEquals(hdr, 0, ASF_SIMPLE_INDEX_GUID) && objSize <= MAX_TRAILER_READ_BYTES) {
        const obj = await source.read(pos, objSize);
        return parseSimpleIndex(obj);
      }
      pos += objSize;
    }
    return null;
  }

  get currentPacketIndex(): number {
    return this.packetIndex;
  }

  seekToPacket(packetIndex: number): void {
    const clamped = Math.max(0, Math.min(this.dataPacketCount, Math.trunc(packetIndex)));
    this.packetIndex = clamped;
    this.assemblies.clear();
    this.queue.length = 0;
    this.queueHead = 0;
    this.reader.clear();
  }

  async nextPacket(): Promise<AsfPacket | null> {
    while (this.queueHead >= this.queue.length) {
      this.queue.length = 0;
      this.queueHead = 0;
      if (this.packetIndex >= this.dataPacketCount) return null;
      const offset = this.dataOffset + this.packetIndex * this.header.packetSize;
      this.packetIndex++;
      const raw = await this.reader.read(offset, this.header.packetSize);
      this.parseDataPacket(raw, false);
    }
    const pkt = this.queue[this.queueHead++]!;
    if (this.queueHead >= this.queue.length) {
      this.queue.length = 0;
      this.queueHead = 0;
    }
    return pkt;
  }

  private peekParFromPacket(raw: Uint8Array): void {
    this.parseDataPacket(raw, true);
  }

  private emit(stream: AsfStreamInfo, ptsMs: number, isKeyframe: boolean, data: Uint8Array): void {
    let payload = data;
    if (stream.kind === 'audio' && stream.spread && stream.spread.span > 1) {
      payload = descrambleAudio(data, stream.spread);
    }
    // Intra-only audio streams (e.g. WMAv2) are always random-accessible keyframes
    // even when ASF encoders omit bit 7 on the stream-number byte (matches FFmpeg).
    this.queue.push({
      streamNumber: stream.streamNumber,
      streamIndex: stream.streamIndex,
      kind: stream.kind,
      ptsMs,
      size: payload.length,
      isKeyframe: stream.kind === 'audio' ? true : isKeyframe,
      data: payload,
    });
  }

  private parseDataPacket(pkt: Uint8Array, parOnly: boolean): void {
    const pktSize = pkt.length;
    if (pktSize < 8) return;
    let pos = 0;

    // Optional Error Correction Data (MS-ASF §5.2.1).
    const first = pkt[pos]!;
    if ((first & 0x80) !== 0) {
      const ecLenType = (first >> 5) & 0x03;
      if (ecLenType !== 0) return; // Opaque / unsupported EC format
      const ecLen = first & 0x0f;
      pos += 1 + ecLen;
      if (pos + 2 > pktSize) return;
    }

    // Payload Parsing Information (MS-ASF §5.2.2).
    const lengthTypeFlags = pkt[pos++]!;
    const propertyFlags = pkt[pos++]!;
    const multiplePayloads = (lengthTypeFlags & 0x01) !== 0;
    const seqType = (lengthTypeFlags >> 1) & 0x03;
    const padType = (lengthTypeFlags >> 3) & 0x03;
    const pktLenType = (lengthTypeFlags >> 5) & 0x03;

    const repLenType = propertyFlags & 0x03;
    const offType = (propertyFlags >> 2) & 0x03;
    const objNumType = (propertyFlags >> 4) & 0x03;
    const streamNumType = (propertyFlags >> 6) & 0x03;
    if (streamNumType !== 1) return; // MS-ASF mandates streamNumType == 1 (u8)

    let declaredPktLen: number;
    let paddingLen: number;
    [declaredPktLen, pos] = readVarInt(pkt, pos, pktLenType, pktSize);
    [, pos] = readVarInt(pkt, pos, seqType, pktSize);
    [paddingLen, pos] = readVarInt(pkt, pos, padType, pktSize);

    if (pos + 6 > pktSize) return;
    pos += 4; // Send Time (u32)
    pos += 2; // Duration (u16)

    const effectivePktLen = declaredPktLen > 0 ? Math.min(declaredPktLen, pktSize) : pktSize;
    if (paddingLen > effectivePktLen) return;
    const payloadEnd = effectivePktLen - paddingLen;

    let numPayloads = 1;
    let payLenType = 0;
    if (multiplePayloads) {
      if (pos >= payloadEnd) return;
      const payloadFlags = pkt[pos++]!;
      numPayloads = payloadFlags & 0x3f;
      payLenType = (payloadFlags >> 6) & 0x03;
    }

    const preroll = this.header.prerollMs;

    for (let i = 0; i < numPayloads; i++) {
      if (pos >= payloadEnd) break;
      const streamByte = pkt[pos++]!;
      const streamNumber = streamByte & 0x7f;
      const isKeyframe = (streamByte & 0x80) !== 0;

      let objNum: number;
      let offsetOrPts: number;
      let repLen: number;
      [objNum, pos] = readVarInt(pkt, pos, objNumType, payloadEnd);
      [offsetOrPts, pos] = readVarInt(pkt, pos, offType, payloadEnd);
      [repLen, pos] = readVarInt(pkt, pos, repLenType, payloadEnd);

      const stream = this.streamByNumber.get(streamNumber);

      if (repLen === 1) {
        // Compressed payload (MS-ASF §5.2.3.3): offset field holds base PTS (ms),
        // single replicated byte holds Presentation Time Delta (ms), and payload
        // body holds packed [u8 subLen][subBytes] complete media objects.
        if (pos >= payloadEnd) break;
        const ptsDelta = pkt[pos++]!;
        let payloadLen: number;
        if (multiplePayloads) {
          [payloadLen, pos] = readVarInt(pkt, pos, payLenType, payloadEnd);
        } else {
          payloadLen = payloadEnd - pos;
        }
        const bodyEnd = Math.min(payloadEnd, pos + payloadLen);
        if (!parOnly && stream) {
          let subPos = pos;
          let subIdx = 0;
          while (subPos < bodyEnd) {
            const subLen = pkt[subPos++]!;
            if (subPos + subLen > bodyEnd) break;
            const ptsMs = offsetOrPts + subIdx * ptsDelta - preroll;
            // Copy so callers may retain or transfer the packet independent of prefetch window.
            this.emit(stream, ptsMs, isKeyframe, pkt.slice(subPos, subPos + subLen));
            subPos += subLen;
            subIdx++;
          }
        }
        pos = bodyEnd;
        continue;
      }

      if (pos + repLen > payloadEnd) break;
      const repStart = pos;
      pos += repLen;

      let payloadLen: number;
      if (multiplePayloads) {
        [payloadLen, pos] = readVarInt(pkt, pos, payLenType, payloadEnd);
      } else {
        payloadLen = payloadEnd - pos;
      }
      if (pos + payloadLen > payloadEnd) break;
      const chunkStart = pos;
      pos += payloadLen;

      if (!stream || repLen < 8) continue;

      if (
        stream.kind === 'video' &&
        stream.parReplicatedOffset >= 0 &&
        stream.parReplicatedOffset + 2 <= repLen
      ) {
        const sx = pkt[repStart + stream.parReplicatedOffset]!;
        const sy = pkt[repStart + stream.parReplicatedOffset + 1]!;
        if (sx > 0 && sy > 0) {
          this.sarNum = sx;
          this.sarDen = sy;
        }
      }
      if (parOnly) continue;

      const mediaObjectSize = readU32LE(pkt, repStart);
      const presentationTime = readU32LE(pkt, repStart + 4);
      const ptsMs = presentationTime - preroll;

      if (mediaObjectSize > ASF_MAX_MEDIA_OBJECT_BYTES) {
        this.assemblies.delete(streamNumber);
        continue;
      }

      if (offsetOrPts === 0 && payloadLen === mediaObjectSize) {
        this.assemblies.delete(streamNumber);
        this.emit(stream, ptsMs, isKeyframe, pkt.slice(chunkStart, chunkStart + payloadLen));
        continue;
      }

      if (offsetOrPts + payloadLen > mediaObjectSize) continue;

      let asm = this.assemblies.get(streamNumber);
      if (offsetOrPts === 0) {
        asm = {
          objectNumber: objNum,
          totalSize: mediaObjectSize,
          ptsMs,
          isKeyframe,
          received: 0,
          data: new Uint8Array(mediaObjectSize),
        };
        this.assemblies.set(streamNumber, asm);
      } else if (
        !asm ||
        asm.objectNumber !== objNum ||
        asm.totalSize !== mediaObjectSize
      ) {
        // Tail fragment without a matching start (e.g. after seeking into a packet boundary).
        continue;
      }

      asm.data.set(pkt.subarray(chunkStart, chunkStart + payloadLen), offsetOrPts);
      // Track contiguous progress; fragments in ASF arrive sequentially.
      const endOff = offsetOrPts + payloadLen;
      if (endOff > asm.received) {
        asm.received = endOff;
      }
      if (asm.received >= asm.totalSize) {
        this.assemblies.delete(streamNumber);
        this.emit(stream, asm.ptsMs, asm.isKeyframe || isKeyframe, asm.data);
      }
    }
  }
}
