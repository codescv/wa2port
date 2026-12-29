import type { AsyncRangeReader } from './asf/asf-demuxer.js';
import type { Wa2VorbisEmscriptenModule } from './movie-wasm-module.js';
import { WORKER_IO_MAX_INFLIGHT } from './protocol.js';

/** Default audio prefetch chunk size (64 KiB per spec). */
export const AUDIO_PREFETCH_CHUNK_BYTES = 64 * 1024;

/**
 * Streaming Ogg Vorbis decoder backed by `wa2vorbis.wasm` (compiled from the
 * clean-room `ogg_vorbis.{h,cc}`, zero FFmpeg dependency).
 * Holds only the compressed Ogg bytes in WASM memory and streams decoded PCM
 * chunks of `maxFrames` on demand with `rewind()` support for seamless looping.
 */
export class VorbisStreamDecoder {
  private readonly mod: Wa2VorbisEmscriptenModule;
  private dataPtr = 0;
  private handle = 0;
  private outPtr = 0;
  private outCapBytes = 0;
  private _sampleRate = 0;
  private _channels = 0;
  private _totalFrames = -1;

  constructor(mod: Wa2VorbisEmscriptenModule) {
    this.mod = mod;
  }

  get isOpen(): boolean {
    return this.handle !== 0;
  }

  get sampleRate(): number {
    return this._sampleRate;
  }

  get channels(): number {
    return this._channels;
  }

  get totalFrames(): number {
    return this._totalFrames;
  }

  open(oggBytes: Uint8Array): { sampleRate: number; channels: number; totalFrames: number } {
    this.close();
    if (oggBytes.length === 0) {
      throw new Error('Cannot open empty Ogg Vorbis buffer');
    }
    const mod = this.mod;
    const ptr = mod._malloc(oggBytes.length);
    if (!ptr) {
      throw new Error(`WASM malloc failed for Ogg Vorbis stream (${oggBytes.length} bytes)`);
    }
    mod.HEAPU8.set(oggBytes, ptr);
    const handle = mod._vorbis_open(ptr, oggBytes.length);
    if (!handle) {
      const errPtr = mod._vorbis_last_error();
      const errMsg = errPtr ? mod.UTF8ToString(errPtr) : 'failed to open Ogg Vorbis stream';
      mod._free(ptr);
      throw new Error(errMsg);
    }
    this.dataPtr = ptr;
    this.handle = handle;
    this._sampleRate = mod._vorbis_sample_rate(handle);
    this._channels = mod._vorbis_channels(handle);
    this._totalFrames = mod._vorbis_total_frames(handle);
    return {
      sampleRate: this._sampleRate,
      channels: this._channels,
      totalFrames: this._totalFrames,
    };
  }

  /**
   * Opens an Ogg Vorbis slice through a bounded `AsyncRangeReader` (main-thread
   * I/O proxy), reading in 64 KiB chunks (`<= WORKER_IO_MAX_INFLIGHT` concurrent).
   */
  async openFromReader(
    reader: AsyncRangeReader,
    offset = 0,
    length = reader.size - offset,
    chunkBytes = AUDIO_PREFETCH_CHUNK_BYTES,
  ): Promise<{ sampleRate: number; channels: number; totalFrames: number }> {
    const bytes = await readRangeChunked(reader, offset, length, chunkBytes);
    return this.open(bytes);
  }

  private ensureOutBuf(bytes: number): number {
    if (bytes > this.outCapBytes) {
      if (this.outPtr) this.mod._free(this.outPtr);
      this.outPtr = this.mod._malloc(bytes);
      if (!this.outPtr) {
        this.outCapBytes = 0;
        throw new Error(`WASM malloc failed for Vorbis PCM buffer (${bytes} bytes)`);
      }
      this.outCapBytes = bytes;
    }
    return this.outPtr;
  }

  /**
   * Decodes up to `maxFrames` interleaved float32 frames in `[-1.0, 1.0]`.
   * Returns an empty `Float32Array` on EOF. Automatically skips corrupt packets
   * by retrying once (matching `OggVorbisDecoder::Decode` contract).
   */
  decode(maxFrames = 4096): Float32Array {
    if (!this.handle || maxFrames <= 0) return new Float32Array(0);
    const ch = this._channels;
    const ptr = this.ensureOutBuf(maxFrames * ch * 4);
    for (let attempt = 0; attempt < 16; attempt++) {
      const frames = this.mod._vorbis_decode_f32(this.handle, ptr, maxFrames);
      if (frames > 0) {
        const start = ptr >> 2;
        return this.mod.HEAPF32.slice(start, start + frames * ch);
      }
      if (frames === 0) return new Float32Array(0);
      // frames < 0: corrupt packet skipped internally; retry next packet.
    }
    throw new Error('Too many consecutive corrupt Ogg Vorbis packets');
  }

  /** Decodes up to `maxFrames` interleaved signed 16-bit PCM frames. */
  decodeS16(maxFrames = 4096): Int16Array {
    if (!this.handle || maxFrames <= 0) return new Int16Array(0);
    const ch = this._channels;
    const ptr = this.ensureOutBuf(maxFrames * ch * 2);
    for (let attempt = 0; attempt < 16; attempt++) {
      const frames = this.mod._vorbis_decode_s16(this.handle, ptr, maxFrames);
      if (frames > 0) {
        const start = ptr >> 1;
        return this.mod.HEAP16.slice(start, start + frames * ch);
      }
      if (frames === 0) return new Int16Array(0);
    }
    throw new Error('Too many consecutive corrupt Ogg Vorbis packets');
  }

  rewind(): boolean {
    if (!this.handle) return false;
    return this.mod._vorbis_rewind(this.handle) !== 0;
  }

  close(): void {
    if (this.handle) {
      this.mod._vorbis_close(this.handle);
      this.handle = 0;
    }
    if (this.dataPtr) {
      this.mod._free(this.dataPtr);
      this.dataPtr = 0;
    }
    if (this.outPtr) {
      this.mod._free(this.outPtr);
      this.outPtr = 0;
      this.outCapBytes = 0;
    }
    this._sampleRate = 0;
    this._channels = 0;
    this._totalFrames = -1;
  }
}

/**
 * Reads `[offset, offset + length)` from an `AsyncRangeReader` in bounded
 * chunks with concurrency capped at `WORKER_IO_MAX_INFLIGHT` (4).
 */
export async function readRangeChunked(
  reader: AsyncRangeReader,
  offset: number,
  length: number,
  chunkBytes = AUDIO_PREFETCH_CHUNK_BYTES,
): Promise<Uint8Array> {
  if (offset < 0 || length < 0 || offset + length > reader.size) {
    throw new RangeError(`Range out of bounds: offset=${offset} length=${length} size=${reader.size}`);
  }
  const out = new Uint8Array(length);
  if (length === 0) return out;

  const step = Math.max(1024, chunkBytes);
  const offsets: Array<{ src: number; dst: number; len: number }> = [];
  for (let pos = 0; pos < length; pos += step) {
    offsets.push({ src: offset + pos, dst: pos, len: Math.min(step, length - pos) });
  }

  let cursor = 0;
  const workerCount = Math.min(WORKER_IO_MAX_INFLIGHT, offsets.length);
  const workers: Array<Promise<void>> = [];
  for (let w = 0; w < workerCount; w++) {
    workers.push(
      (async () => {
        while (cursor < offsets.length) {
          const item = offsets[cursor++]!;
          const chunk = await reader.read(item.src, item.len);
          out.set(chunk, item.dst);
        }
      })(),
    );
  }
  await Promise.all(workers);
  return out;
}

export interface WavHeader {
  readonly format: 'pcm' | 'float';
  readonly channels: number;
  readonly sampleRate: number;
  readonly bitsPerSample: number;
  readonly blockAlign: number;
  readonly dataOffset: number;
  readonly dataSize: number;
  readonly totalFrames: number;
}

/** Pure-TS RIFF WAVE header parser (PCM 8/16/24/32-bit and IEEE float 32/64). */
export function parseWavHeader(bytes: Uint8Array): WavHeader {
  if (
    bytes.length < 44 ||
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x41 ||
    bytes[10] !== 0x56 ||
    bytes[11] !== 0x45
  ) {
    throw new Error('Not a RIFF WAVE stream');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  let fmtCode = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let blockAlign = 0;
  let haveFmt = false;
  let dataOffset = -1;
  let dataSize = 0;

  while (pos + 8 <= bytes.length) {
    const id = view.getUint32(pos, false);
    const size = view.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === 0x666d7420 /* 'fmt ' */ && body + 16 <= bytes.length) {
      fmtCode = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      blockAlign = view.getUint16(body + 12, true);
      bitsPerSample = view.getUint16(body + 14, true);
      if (fmtCode === 0xfffe && body + 26 <= bytes.length) {
        fmtCode = view.getUint16(body + 24, true);
      }
      haveFmt = true;
    } else if (id === 0x64617461 /* 'data' */ && dataOffset < 0) {
      dataOffset = body;
      dataSize = size;
      break;
    }
    const next = body + size + (size & 1);
    if (next <= pos || next > bytes.length) break;
    pos = next;
  }

  if (!haveFmt || dataOffset < 0) {
    throw new Error('RIFF WAVE missing fmt or data chunk');
  }
  const isPcm = fmtCode === 1 && (bitsPerSample === 8 || bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat = fmtCode === 3 && (bitsPerSample === 32 || bitsPerSample === 64);
  if ((!isPcm && !isFloat) || channels <= 0 || sampleRate <= 0) {
    throw new Error(`Unsupported WAV format: tag=${fmtCode} bits=${bitsPerSample} ch=${channels}`);
  }
  const frameBytes = blockAlign > 0 ? blockAlign : channels * (bitsPerSample >> 3);
  return {
    format: isPcm ? 'pcm' : 'float',
    channels,
    sampleRate,
    bitsPerSample,
    blockAlign: frameBytes,
    dataOffset,
    dataSize,
    totalFrames: Math.floor(dataSize / frameBytes),
  };
}

/** Converts raw WAV `data` payload bytes into interleaved float32 PCM. */
export function decodeWavChunkToF32(raw: Uint8Array, header: WavHeader): Float32Array {
  const frames = Math.floor(raw.length / header.blockAlign);
  const samples = frames * header.channels;
  const out = new Float32Array(samples);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const bps = header.bitsPerSample >> 3;
  let off = 0;

  for (let i = 0; i < samples; i++, off += bps) {
    if (header.format === 'pcm') {
      switch (header.bitsPerSample) {
        case 8:
          out[i] = (raw[off]! - 128) / 128;
          break;
        case 16:
          out[i] = view.getInt16(off, true) / 32768;
          break;
        case 24: {
          const s = (raw[off]! << 8) | (raw[off + 1]! << 16) | (raw[off + 2]! << 24);
          out[i] = (s >> 8) / 8388608;
          break;
        }
        default:
          out[i] = view.getInt32(off, true) / 2147483648;
          break;
      }
    } else if (header.bitsPerSample === 32) {
      out[i] = view.getFloat32(off, true);
    } else {
      out[i] = view.getFloat64(off, true);
    }
  }
  return out;
}
