/**
 * Streaming Ogg Vorbis decoder interface matching `ios/Native/wa2_core/ogg_vorbis.h`
 * (`Open / Decode / Rewind / Close`), plus:
 * - `createWasmVorbisFactory` adapter for `wa2vorbis.wasm` once `coder-media` merges it
 * - `createStubVorbisFactory` pure-TS mock/stub fallback for tests and pre-merge builds
 */

export interface VorbisStreamDecoder {
  readonly sampleRate: number;
  readonly channels: number;
  /** Total decoded frames from the final Ogg granule position, or `-1` if unknown. */
  readonly totalFrames: number;
  /**
   * Decodes up to `maxFrames` interleaved signed 16-bit PCM frames into `outInterleavedI16`.
   * Returns frames written (`> 0`), `0` at EOF, or `< 0` on a corrupt packet (retryable).
   */
  decode(outInterleavedI16: Int16Array, maxFrames: number): number;
  /** Restarts from the first audio packet for gapless BGM looping. */
  rewind(): boolean;
  /** Releases underlying decoder resources (WASM heap pointers). */
  close(): void;
}

export interface VorbisDecoderFactory {
  open(data: Uint8Array): Promise<VorbisStreamDecoder>;
}

/** Minimal Emscripten module surface matching `Wa2VorbisEmscriptenModule` (`@wa2port/movie-wasm`). */
export interface WasmVorbisModuleLike {
  readonly HEAPU8: Uint8Array;
  readonly HEAP16: Int16Array;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _vorbis_open(dataPtr: number, size: number): number;
  _vorbis_sample_rate(handle: number): number;
  _vorbis_channels(handle: number): number;
  _vorbis_total_frames(handle: number): number | bigint;
  _vorbis_decode_s16(handle: number, outPtr: number, maxFrames: number): number;
  _vorbis_rewind(handle: number): number;
  _vorbis_close(handle: number): void;
}

export interface OggVorbisHeaderInfo {
  readonly sampleRate: number;
  readonly channels: number;
  readonly totalFrames: number;
}

/**
 * Inspects the first `OggS` page (`\x01vorbis` identification header) and scans the tail
 * for the last `OggS` page granule position so duration/format are known without decoding.
 */
export function parseOggVorbisHeaderInfo(bytes: Uint8Array): OggVorbisHeaderInfo | null {
  if (bytes.byteLength < 58) return null;
  if (
    bytes[0] !== 0x4f || // 'O'
    bytes[1] !== 0x67 || // 'g'
    bytes[2] !== 0x67 || // 'g'
    bytes[3] !== 0x53 // 'S'
  ) {
    return null;
  }
  const pageSegments = bytes[26]!;
  const packetStart = 27 + pageSegments;
  if (packetStart + 30 > bytes.byteLength) return null;
  // Identification header: 0x01 "vorbis"
  if (
    bytes[packetStart] !== 0x01 ||
    bytes[packetStart + 1] !== 0x76 ||
    bytes[packetStart + 2] !== 0x6f ||
    bytes[packetStart + 3] !== 0x72 ||
    bytes[packetStart + 4] !== 0x62 ||
    bytes[packetStart + 5] !== 0x69 ||
    bytes[packetStart + 6] !== 0x73
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(packetStart + 7, true);
  if (version !== 0) return null;
  const channels = bytes[packetStart + 11]!;
  const sampleRate = view.getUint32(packetStart + 12, true);
  if (channels <= 0 || sampleRate <= 0) return null;

  // Scan backward up to 64 KiB for the last OggS page granule position.
  let totalFrames = -1;
  const scanStart = Math.max(0, bytes.byteLength - 65536);
  for (let i = bytes.byteLength - 14; i >= scanStart; i--) {
    if (
      bytes[i] === 0x4f &&
      bytes[i + 1] === 0x67 &&
      bytes[i + 2] === 0x67 &&
      bytes[i + 3] === 0x53
    ) {
      const lo = view.getUint32(i + 6, true);
      const hi = view.getInt32(i + 10, true);
      if (hi >= 0 && !(hi === -1 && lo === 0xffffffff)) {
        totalFrames = hi * 0x1_0000_0000 + lo;
        break;
      }
    }
  }
  return { sampleRate, channels, totalFrames };
}

/**
 * Wraps an Emscripten-compiled `wa2vorbis.wasm` module into a `VorbisDecoderFactory`.
 */
export function createWasmVorbisFactory(
  loadModule: () => Promise<WasmVorbisModuleLike>,
): VorbisDecoderFactory {
  let modPromise: Promise<WasmVorbisModuleLike> | null = null;
  return {
    async open(data: Uint8Array): Promise<VorbisStreamDecoder> {
      if (!modPromise) modPromise = loadModule();
      const mod = await modPromise;
      const dataPtr = mod._malloc(data.byteLength);
      if (!dataPtr) {
        console.warn(`[WA2Audio] wa2vorbis.wasm malloc failed for input stream (${data.byteLength} B)`);
        throw new Error(`wa2vorbis.wasm malloc failed for input stream (${data.byteLength} B)`);
      }
      mod.HEAPU8.set(data, dataPtr);
      const handle = mod._vorbis_open(dataPtr, data.byteLength);
      if (!handle) {
        mod._free(dataPtr);
        throw new Error('wa2vorbis.wasm vorbis_open failed');
      }
      const sampleRate = mod._vorbis_sample_rate(handle);
      const channels = mod._vorbis_channels(handle);
      const rawTotal = mod._vorbis_total_frames(handle);
      const totalFrames = typeof rawTotal === 'bigint' ? Number(rawTotal) : rawTotal;

      let outPtr = 0;
      let outCapSamples = 0;
      let closed = false;

      return {
        sampleRate,
        channels,
        totalFrames,
        decode(outInterleavedI16: Int16Array, maxFrames: number): number {
          if (closed || maxFrames <= 0) return 0;
          const needSamples = maxFrames * channels;
          if (needSamples > outCapSamples) {
            if (outPtr) mod._free(outPtr);
            outPtr = mod._malloc(needSamples * 2);
            if (!outPtr) {
              outCapSamples = 0;
              console.warn(`[WA2Audio] wa2vorbis.wasm malloc failed for decode buffer (${needSamples * 2} B)`);
              return -1;
            }
            outCapSamples = needSamples;
          }
          const written = mod._vorbis_decode_s16(handle, outPtr, maxFrames);
          if (written > 0) {
            const start = outPtr >> 1;
            outInterleavedI16.set(mod.HEAP16.subarray(start, start + written * channels), 0);
          }
          return written;
        },
        rewind(): boolean {
          if (closed) return false;
          return mod._vorbis_rewind(handle) !== 0;
        },
        close(): void {
          if (closed) return;
          closed = true;
          mod._vorbis_close(handle);
          if (outPtr) {
            mod._free(outPtr);
            outPtr = 0;
            outCapSamples = 0;
          }
          mod._free(dataPtr);
        },
      };
    },
  };
}

export interface StubVorbisOptions {
  readonly defaultSampleRate?: number;
  readonly defaultChannels?: number;
  readonly defaultTotalFrames?: number;
  /** Optional deterministic PCM generator for unit tests (returns signed int16 sample). */
  readonly generateSample?: (frameIndex: number, channel: number, sampleRate: number) => number;
}

/**
 * Pure-TS stub/mock Vorbis factory used until `wa2vorbis.wasm` is wired in M3.
 * Parses real `OggS` identification headers & granule positions when present and outputs
 * deterministic silence (or custom `generateSample` waveform in tests).
 */
export function createStubVorbisFactory(options: StubVorbisOptions = {}): VorbisDecoderFactory {
  return {
    async open(data: Uint8Array): Promise<VorbisStreamDecoder> {
      const info = parseOggVorbisHeaderInfo(data);
      const sampleRate = info?.sampleRate ?? options.defaultSampleRate ?? 48_000;
      const channels = info?.channels ?? options.defaultChannels ?? 2;
      const totalFrames =
        info && info.totalFrames >= 0
          ? info.totalFrames
          : (options.defaultTotalFrames ?? sampleRate);
      let cursor = 0;
      let closed = false;

      return {
        sampleRate,
        channels,
        totalFrames,
        decode(outInterleavedI16: Int16Array, maxFrames: number): number {
          if (closed || cursor >= totalFrames || maxFrames <= 0) return 0;
          const count = Math.min(maxFrames, totalFrames - cursor);
          if (options.generateSample) {
            let dst = 0;
            for (let f = 0; f < count; f++) {
              const fi = cursor + f;
              for (let ch = 0; ch < channels; ch++) {
                outInterleavedI16[dst++] = options.generateSample(fi, ch, sampleRate);
              }
            }
          } else {
            outInterleavedI16.fill(0, 0, count * channels);
          }
          cursor += count;
          return count;
        },
        rewind(): boolean {
          if (closed) return false;
          cursor = 0;
          return true;
        },
        close(): void {
          closed = true;
        },
      };
    },
  };
}
