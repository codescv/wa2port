import {
  ASF_AUDIO_MEDIA_GUID,
  ASF_AUDIO_SPREAD_GUID,
  ASF_EXTENDED_CONTENT_DESCRIPTION_GUID,
  ASF_EXTENDED_STREAM_PROPERTIES_GUID,
  ASF_EXT_SYS_PIXEL_ASPECT_RATIO_GUID,
  ASF_FILE_PROPERTIES_GUID,
  ASF_HEADER_EXTENSION_GUID,
  ASF_HEADER_GUID,
  ASF_METADATA_GUID,
  ASF_METADATA_LIBRARY_GUID,
  ASF_SIMPLE_INDEX_GUID,
  ASF_STREAM_PROPERTIES_GUID,
  ASF_VIDEO_MEDIA_GUID,
  guidEquals,
  readI32LE,
  readU16LE,
  readU32LE,
  readU64LE,
} from './asf-guids.js';

export interface AsfAudioSpread {
  readonly span: number;
  readonly virtualPacketLength: number;
  readonly virtualChunkLength: number;
  readonly silenceDataLength: number;
}

export interface AsfVideoStream {
  readonly kind: 'video';
  readonly streamNumber: number;
  readonly streamIndex: number;
  readonly width: number;
  readonly height: number;
  /** Little-endian FourCC (e.g. 0x33564D57 for 'WMV3'). */
  readonly codecTag: number;
  readonly fourcc: string;
  readonly extradata: Uint8Array;
  readonly timeOffsetMs: number;
  /** Byte offset of 2-byte Pixel Aspect Ratio within replicatedData, or -1. */
  readonly parReplicatedOffset: number;
  readonly sarNum: number;
  readonly sarDen: number;
}

export interface AsfAudioStream {
  readonly kind: 'audio';
  readonly streamNumber: number;
  readonly streamIndex: number;
  readonly formatTag: number;
  readonly channels: number;
  readonly sampleRate: number;
  readonly avgBytesPerSec: number;
  readonly blockAlign: number;
  readonly bitsPerSample: number;
  readonly extradata: Uint8Array;
  readonly timeOffsetMs: number;
  readonly spread: AsfAudioSpread | null;
}

export type AsfStreamInfo = AsfVideoStream | AsfAudioStream;

export interface AsfHeader {
  readonly headerSize: number;
  readonly fileSize: number;
  readonly dataPacketCount: number;
  readonly packetSize: number;
  readonly prerollMs: number;
  readonly durationMs: number;
  readonly streams: readonly AsfStreamInfo[];
  readonly video: AsfVideoStream | null;
  readonly audio: AsfAudioStream | null;
}

export interface AsfSimpleIndexEntry {
  readonly packetNumber: number;
  readonly packetCount: number;
}

export interface AsfSimpleIndex {
  readonly entryIntervalMs: number;
  readonly maxPacketCount: number;
  readonly entries: readonly AsfSimpleIndexEntry[];
}

interface PayloadExtension {
  readonly isPar: boolean;
  readonly dataSize: number;
}

interface MutableHeader {
  headerSize: number;
  fileSize: number;
  dataPacketCount: number;
  packetSize: number;
  prerollMs: number;
  durationMs: number;
  rawStreams: Array<Omit<AsfVideoStream, 'parReplicatedOffset' | 'sarNum' | 'sarDen'> | AsfAudioStream>;
  extensionsByStream: Map<number, PayloadExtension[]>;
  metaSarX: Map<number, number>;
  metaSarY: Map<number, number>;
}

function decodeUtf16LE(buf: Uint8Array, off: number, byteLen: number): string {
  const end = Math.min(buf.length, off + byteLen);
  let out = '';
  for (let i = off; i + 1 < end; i += 2) {
    const code = readU16LE(buf, i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

function parseMetaValueU32(buf: Uint8Array, off: number, len: number, dataType: number): number | null {
  if ((dataType === 3 || dataType === 4) && len >= 4 && off + 4 <= buf.length) {
    return readU32LE(buf, off);
  }
  if (dataType === 5 && len >= 2 && off + 2 <= buf.length) {
    return readU16LE(buf, off);
  }
  return null;
}

function parseStreamProperties(obj: Uint8Array, state: MutableHeader): void {
  if (obj.length < 78) return;
  const timeOffset100ns = readU64LE(obj, 56);
  const timeOffsetMs = Math.trunc(timeOffset100ns / 10000);
  const tsLen = readU32LE(obj, 64);
  const ecLen = readU32LE(obj, 68);
  const flags = readU16LE(obj, 72);
  const streamNumber = flags & 0x7f;
  const availTs = Math.max(0, obj.length - 78);
  const actualTsLen = Math.min(tsLen, availTs);
  const ts = obj.subarray(78, 78 + actualTsLen);
  const ecStart = 78 + actualTsLen;
  const ec = obj.subarray(ecStart, Math.min(obj.length, ecStart + ecLen));
  const streamIndex = state.rawStreams.length;

  if (guidEquals(obj, 24, ASF_VIDEO_MEDIA_GUID)) {
    if (ts.length < 11 + 40) return;
    const encodedW = readU32LE(ts, 0);
    const encodedH = readU32LE(ts, 4);
    const fmtSize = readU16LE(ts, 9);
    const biW = readI32LE(ts, 15);
    const biH = readI32LE(ts, 19);
    const width = biW > 0 ? biW : encodedW;
    const height = biH !== 0 ? Math.abs(biH) : encodedH;
    const codecTag = readU32LE(ts, 27);
    let fourcc = '';
    for (let i = 0; i < 4; i++) {
      const c = ts[27 + i]!;
      fourcc += c >= 0x20 && c <= 0x7e ? String.fromCharCode(c) : '?';
    }
    // BITMAPINFOHEADER is always 40 bytes; many WMV3 encoders set biSize == fmtSize (e.g. 45),
    // including the 5-byte sequence header extradata right after byte 40.
    const extraStart = 11 + 40;
    const extraEnd = Math.min(ts.length, 11 + fmtSize);
    const extradata =
      extraEnd > extraStart ? ts.slice(extraStart, extraEnd) : new Uint8Array(0);
    state.rawStreams.push({
      kind: 'video',
      streamNumber,
      streamIndex,
      width,
      height,
      codecTag,
      fourcc: fourcc.trim(),
      extradata,
      timeOffsetMs,
    });
  } else if (guidEquals(obj, 24, ASF_AUDIO_MEDIA_GUID)) {
    if (ts.length < 18) return;
    const formatTag = readU16LE(ts, 0);
    const channels = readU16LE(ts, 2);
    const sampleRate = readU32LE(ts, 4);
    const avgBytesPerSec = readU32LE(ts, 8);
    const blockAlign = readU16LE(ts, 12);
    const bitsPerSample = readU16LE(ts, 14);
    const cbSize = readU16LE(ts, 16);
    const extraEnd = Math.min(ts.length, 18 + cbSize);
    const extradata = extraEnd > 18 ? ts.slice(18, extraEnd) : new Uint8Array(0);
    let spread: AsfAudioSpread | null = null;
    if (guidEquals(obj, 40, ASF_AUDIO_SPREAD_GUID) && ec.length >= 7) {
      spread = {
        span: ec[0]!,
        virtualPacketLength: readU16LE(ec, 1),
        virtualChunkLength: readU16LE(ec, 3),
        silenceDataLength: readU16LE(ec, 5),
      };
    }
    state.rawStreams.push({
      kind: 'audio',
      streamNumber,
      streamIndex,
      formatTag,
      channels,
      sampleRate,
      avgBytesPerSec,
      blockAlign,
      bitsPerSample,
      extradata,
      timeOffsetMs,
      spread,
    });
  }
}

function parseExtendedStreamProperties(obj: Uint8Array, state: MutableHeader): void {
  if (obj.length < 88) return;
  const startTime = readU64LE(obj, 24);
  const endTime = readU64LE(obj, 32);
  if (state.durationMs <= 0 && endTime > startTime) {
    state.durationMs = endTime - startTime;
  }
  const streamNumber = readU16LE(obj, 72) & 0x7f;
  const nameCount = readU16LE(obj, 84);
  const extCount = readU16LE(obj, 86);
  let pos = 88;
  for (let i = 0; i < nameCount; i++) {
    if (pos + 4 > obj.length) return;
    const nameLen = readU16LE(obj, pos + 2);
    pos += 4 + nameLen;
  }
  const exts: PayloadExtension[] = [];
  for (let i = 0; i < extCount; i++) {
    if (pos + 22 > obj.length) return;
    const isPar = guidEquals(obj, pos, ASF_EXT_SYS_PIXEL_ASPECT_RATIO_GUID);
    const dataSize = readU16LE(obj, pos + 16);
    const infoLen = readU32LE(obj, pos + 18);
    exts.push({ isPar, dataSize });
    pos += 22 + infoLen;
  }
  if (exts.length > 0) {
    state.extensionsByStream.set(streamNumber, exts);
  }
  if (pos + 24 <= obj.length && guidEquals(obj, pos, ASF_STREAM_PROPERTIES_GUID)) {
    const subSize = readU64LE(obj, pos + 16);
    if (subSize >= 24 && pos + subSize <= obj.length) {
      parseStreamProperties(obj.subarray(pos, pos + subSize), state);
    }
  }
}

function parseMetadataObject(obj: Uint8Array, state: MutableHeader): void {
  if (obj.length < 26) return;
  const count = readU16LE(obj, 24);
  let pos = 26;
  for (let i = 0; i < count; i++) {
    if (pos + 12 > obj.length) break;
    const streamNum = readU16LE(obj, pos + 2) & 0x7f;
    const nameLen = readU16LE(obj, pos + 4);
    const dataType = readU16LE(obj, pos + 6);
    const dataLen = readU32LE(obj, pos + 8);
    pos += 12;
    if (pos + nameLen + dataLen > obj.length) break;
    const name = decodeUtf16LE(obj, pos, nameLen);
    const val = parseMetaValueU32(obj, pos + nameLen, dataLen, dataType);
    if (val !== null && val > 0) {
      if (name === 'AspectRatioX') state.metaSarX.set(streamNum, val);
      else if (name === 'AspectRatioY') state.metaSarY.set(streamNum, val);
    }
    pos += nameLen + dataLen;
  }
}

function parseExtendedContentDescription(obj: Uint8Array, state: MutableHeader): void {
  if (obj.length < 26) return;
  const count = readU16LE(obj, 24);
  let pos = 26;
  for (let i = 0; i < count; i++) {
    if (pos + 2 > obj.length) break;
    const nameLen = readU16LE(obj, pos);
    pos += 2;
    if (pos + nameLen + 4 > obj.length) break;
    const name = decodeUtf16LE(obj, pos, nameLen);
    pos += nameLen;
    const dataType = readU16LE(obj, pos);
    const dataLen = readU16LE(obj, pos + 2);
    pos += 4;
    if (pos + dataLen > obj.length) break;
    const val = parseMetaValueU32(obj, pos, dataLen, dataType);
    if (val !== null && val > 0) {
      if (name === 'AspectRatioX' && !state.metaSarX.has(0)) state.metaSarX.set(0, val);
      else if (name === 'AspectRatioY' && !state.metaSarY.has(0)) state.metaSarY.set(0, val);
    }
    pos += dataLen;
  }
}

function scanHeaderChildren(buf: Uint8Array, state: MutableHeader, depth: number): void {
  let pos = 0;
  while (pos + 24 <= buf.length) {
    const objSize = readU64LE(buf, pos + 16);
    if (objSize < 24 || pos + objSize > buf.length) break;
    const obj = buf.subarray(pos, pos + objSize);

    if (guidEquals(obj, 0, ASF_FILE_PROPERTIES_GUID)) {
      if (obj.length >= 104) {
        state.fileSize = readU64LE(obj, 40);
        state.dataPacketCount = readU64LE(obj, 56);
        const playDuration100ns = readU64LE(obj, 64);
        state.prerollMs = readU64LE(obj, 80);
        const minPkt = readU32LE(obj, 92);
        const maxPkt = readU32LE(obj, 96);
        state.packetSize = minPkt > 0 ? minPkt : maxPkt;
        const playMs = Math.trunc(playDuration100ns / 10000);
        state.durationMs = Math.max(0, playMs - state.prerollMs);
      }
    } else if (guidEquals(obj, 0, ASF_STREAM_PROPERTIES_GUID)) {
      parseStreamProperties(obj, state);
    } else if (guidEquals(obj, 0, ASF_EXTENDED_STREAM_PROPERTIES_GUID)) {
      parseExtendedStreamProperties(obj, state);
    } else if (
      guidEquals(obj, 0, ASF_METADATA_GUID) ||
      guidEquals(obj, 0, ASF_METADATA_LIBRARY_GUID)
    ) {
      parseMetadataObject(obj, state);
    } else if (guidEquals(obj, 0, ASF_EXTENDED_CONTENT_DESCRIPTION_GUID)) {
      parseExtendedContentDescription(obj, state);
    } else if (guidEquals(obj, 0, ASF_HEADER_EXTENSION_GUID) && depth < 2) {
      if (obj.length >= 46) {
        const extSize = readU32LE(obj, 42);
        const extEnd = Math.min(obj.length, 46 + extSize);
        scanHeaderChildren(obj.subarray(46, extEnd), state, depth + 1);
      }
    }
    pos += objSize;
  }
}

function findParReplicatedOffset(exts: readonly PayloadExtension[] | undefined): number {
  if (!exts) return -1;
  let offset = 8; // Standard replicated data prefix: mediaObjectSize (4) + pts (4)
  for (const ext of exts) {
    if (ext.isPar && ext.dataSize === 2) return offset;
    if (ext.dataSize === 0xffff) return -1; // Variable-length extension before PAR
    offset += ext.dataSize;
  }
  return -1;
}

/** Parses an ASF Header Object (bytes must contain at least headerSize bytes). */
export function parseAsfHeader(bytes: Uint8Array): AsfHeader {
  if (bytes.length < 30 || !guidEquals(bytes, 0, ASF_HEADER_GUID)) {
    throw new Error('Invalid ASF header GUID');
  }
  const headerSize = readU64LE(bytes, 16);
  if (headerSize < 30 || headerSize > bytes.length) {
    throw new Error(`Truncated ASF header: need ${headerSize} bytes, have ${bytes.length}`);
  }
  const state: MutableHeader = {
    headerSize,
    fileSize: 0,
    dataPacketCount: 0,
    packetSize: 0,
    prerollMs: 0,
    durationMs: 0,
    rawStreams: [],
    extensionsByStream: new Map(),
    metaSarX: new Map(),
    metaSarY: new Map(),
  };
  scanHeaderChildren(bytes.subarray(30, headerSize), state, 0);

  if (state.packetSize <= 0) {
    throw new Error('ASF File Properties missing valid packet size');
  }

  let video: AsfVideoStream | null = null;
  let audio: AsfAudioStream | null = null;
  const streams: AsfStreamInfo[] = state.rawStreams.map((s) => {
    if (s.kind === 'video') {
      const parOffset = findParReplicatedOffset(state.extensionsByStream.get(s.streamNumber));
      const sarX = state.metaSarX.get(s.streamNumber) ?? state.metaSarX.get(0) ?? 1;
      const sarY = state.metaSarY.get(s.streamNumber) ?? state.metaSarY.get(0) ?? 1;
      const v: AsfVideoStream = {
        ...s,
        parReplicatedOffset: parOffset,
        sarNum: sarX,
        sarDen: sarY,
      };
      if (!video) video = v;
      return v;
    }
    if (!audio) audio = s;
    return s;
  });

  return {
    headerSize,
    fileSize: state.fileSize,
    dataPacketCount: state.dataPacketCount,
    packetSize: state.packetSize,
    prerollMs: state.prerollMs,
    durationMs: state.durationMs,
    streams,
    video,
    audio,
  };
}

/** Parses an ASF Simple Index Object (MS-ASF §6.2). */
export function parseSimpleIndex(bytes: Uint8Array): AsfSimpleIndex | null {
  // Header (24) + File ID (16) + Entry Time Interval (8) + Max Packet Count (4) + Entries Count (4) = 56
  if (bytes.length < 56 || !guidEquals(bytes, 0, ASF_SIMPLE_INDEX_GUID)) {
    return null;
  }
  const objSize = readU64LE(bytes, 16);
  const avail = Math.min(bytes.length, objSize);
  if (avail < 56) return null;
  const interval100ns = readU64LE(bytes, 40);
  const maxPacketCount = readU32LE(bytes, 48);
  const count = readU32LE(bytes, 52);
  const maxEntries = Math.floor((avail - 56) / 6);
  const actualCount = Math.min(count, maxEntries);
  const entries: AsfSimpleIndexEntry[] = new Array(actualCount);
  let pos = 56;
  for (let i = 0; i < actualCount; i++) {
    entries[i] = {
      packetNumber: readU32LE(bytes, pos),
      packetCount: readU16LE(bytes, pos + 4),
    };
    pos += 6;
  }
  return {
    entryIntervalMs: Math.trunc(interval100ns / 10000),
    maxPacketCount,
    entries,
  };
}

/**
 * Selects a mid-file keyframe ASF packet index using the Simple Index Object
 * (avoiding cheap opening black/fade frames), falling back to a mid-file packet
 * offset when no Simple Index is present.
 */
export function findMidFileKeyframePacket(
  simpleIndex: AsfSimpleIndex | null,
  dataPacketCount: number,
): number {
  if (simpleIndex && simpleIndex.entries.length > 0) {
    const mid = Math.floor(simpleIndex.entries.length / 2);
    for (let delta = 0; delta <= mid; delta++) {
      const candidates = delta === 0 ? [mid] : [mid - delta, mid + delta];
      for (const idx of candidates) {
        const entry = simpleIndex.entries[idx];
        if (entry && entry.packetCount > 0 && entry.packetNumber < dataPacketCount) {
          return entry.packetNumber;
        }
      }
    }
  }
  return Math.max(0, Math.floor(dataPacketCount / 2));
}

/**
 * Case-insensitive movie PAK path lookup across available relative resource
 * paths (handles root, `IC/`, `movies/`, `movie/`, and HD `0` / SD `1` twins).
 */
export function resolveMoviePath(
  availablePaths: readonly string[],
  stem: string,
  quality: 'HD' | 'SD' = 'HD',
): string | null {
  let base = stem.trim().replace(/\\/g, '/').toLowerCase();
  if (base.endsWith('.pak')) base = base.slice(0, -4);
  if (!base) return null;

  const byLower = new Map<string, string>();
  for (const p of availablePaths) {
    byLower.set(p.replace(/\\/g, '/').toLowerCase(), p);
  }

  const names =
    quality === 'SD'
      ? [`${base}1.pak`, `${base}.pak`, `${base}0.pak`]
      : [`${base}0.pak`, `${base}.pak`, `${base}1.pak`];
  const dirs = ['', 'ic/', 'movies/', 'movie/'];

  for (const name of names) {
    if (name.includes('/')) {
      const hit = byLower.get(name);
      if (hit !== undefined) return hit;
      continue;
    }
    for (const dir of dirs) {
      const hit = byLower.get(dir + name);
      if (hit !== undefined) return hit;
    }
  }
  return null;
}
