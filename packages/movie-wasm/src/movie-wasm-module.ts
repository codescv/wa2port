/** Emscripten exports exposed by `dist/wa2movie.{js,wasm}` (LGPL v2.1+ decode-only FFmpeg 7.0.2). */
export interface Wa2MovieEmscriptenModule {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  _malloc(bytes: number): number;
  _free(ptr: number): void;

  _video_init(
    codecTag: number,
    width: number,
    height: number,
    extradataPtr: number,
    extradataLen: number,
  ): number;
  _video_send(
    handle: number,
    dataPtr: number,
    len: number,
    ptsMs: number,
    isKeyframe: number,
  ): number;
  _video_receive(handle: number): number;
  _video_decode(handle: number, dataPtr: number, len: number, ptsMs: number): number;
  _video_flush(handle: number): void;
  _video_close(handle: number): void;
  _video_width(handle: number): number;
  _video_height(handle: number): number;
  _video_pix_fmt(handle: number): number;
  _video_is_yuv420p(handle: number): number;
  _video_y_ptr(handle: number): number;
  _video_u_ptr(handle: number): number;
  _video_v_ptr(handle: number): number;
  _video_y_stride(handle: number): number;
  _video_u_stride(handle: number): number;
  _video_v_stride(handle: number): number;
  _video_pts_ms(handle: number): number;
  _video_is_keyframe(handle: number): number;
  _video_sar_num(handle: number): number;
  _video_sar_den(handle: number): number;
  _video_copy_yuv420p(handle: number, yPtr: number, uPtr: number, vPtr: number): number;

  _audio_init(
    codecTag: number,
    sampleRate: number,
    channels: number,
    blockAlign: number,
    bitRate: number,
    extradataPtr: number,
    extradataLen: number,
  ): number;
  _audio_send(handle: number, dataPtr: number, len: number, ptsMs: number): number;
  _audio_receive(handle: number): number;
  _audio_decode(handle: number, dataPtr: number, len: number, ptsMs: number): number;
  _audio_flush(handle: number): void;
  _audio_close(handle: number): void;
  _audio_nb_samples(handle: number): number;
  _audio_channels(handle: number): number;
  _audio_sample_rate(handle: number): number;
  _audio_sample_fmt(handle: number): number;
  _audio_plane_f32(handle: number, ch: number): number;
  _audio_pts_ms(handle: number): number;
  _audio_copy_interleaved_f32(handle: number, dstPtr: number, maxFrames: number): number;
}

/** Emscripten exports exposed by `dist/wa2vorbis.{js,wasm}` (clean-room, zero FFmpeg). */
export interface Wa2VorbisEmscriptenModule {
  HEAPU8: Uint8Array;
  HEAP16: Int16Array;
  HEAPF32: Float32Array;
  UTF8ToString(ptr: number): string;
  _malloc(bytes: number): number;
  _free(ptr: number): void;

  _vorbis_open(dataPtr: number, size: number): number;
  _vorbis_sample_rate(handle: number): number;
  _vorbis_channels(handle: number): number;
  _vorbis_total_frames(handle: number): number;
  _vorbis_decode_s16(handle: number, outPtr: number, maxFrames: number): number;
  _vorbis_decode_f32(handle: number, outPtr: number, maxFrames: number): number;
  _vorbis_rewind(handle: number): number;
  _vorbis_close(handle: number): void;
  _vorbis_last_error(): number;
}

export interface WasmLoadOptions {
  /** Override JS glue URL (must be an ES module exporting Emscripten factory as default). */
  readonly jsUrl?: string;
  /** Override `.wasm` binary URL used by Emscripten `locateFile`. */
  readonly wasmUrl?: string;
  /** Pre-loaded `.wasm` bytes (bypasses `fetch`; useful in Node tests or custom loaders). */
  readonly wasmBinary?: ArrayBuffer | Uint8Array;
}

type EmscriptenFactory<T> = (opts?: Record<string, unknown>) => Promise<T>;

function buildEmscriptenOpts(opts?: WasmLoadOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (opts?.wasmBinary) {
    out.wasmBinary =
      opts.wasmBinary instanceof Uint8Array
        ? opts.wasmBinary
        : new Uint8Array(opts.wasmBinary);
  }
  if (opts?.wasmUrl) {
    const target = opts.wasmUrl;
    out.locateFile = (file: string) => (file.endsWith('.wasm') ? target : file);
  }
  return out;
}

/** Dynamically loads the standalone LGPL `wa2movie` WASM module (never inlined). */
export async function loadWa2MovieModule(
  opts?: WasmLoadOptions,
): Promise<Wa2MovieEmscriptenModule> {
  const jsUrl = opts?.jsUrl ?? new URL('../dist/wa2movie.js', import.meta.url).href;
  const imported = (await import(/* @vite-ignore */ jsUrl)) as {
    default: EmscriptenFactory<Wa2MovieEmscriptenModule>;
  };
  return imported.default(buildEmscriptenOpts(opts));
}

/** Dynamically loads the standalone clean-room `wa2vorbis` WASM module (never inlined). */
export async function loadWa2VorbisModule(
  opts?: WasmLoadOptions,
): Promise<Wa2VorbisEmscriptenModule> {
  const jsUrl = opts?.jsUrl ?? new URL('../dist/wa2vorbis.js', import.meta.url).href;
  const imported = (await import(/* @vite-ignore */ jsUrl)) as {
    default: EmscriptenFactory<Wa2VorbisEmscriptenModule>;
  };
  return imported.default(buildEmscriptenOpts(opts));
}

export interface DecodedYuvFrame {
  readonly width: number;
  readonly height: number;
  readonly ptsMs: number;
  readonly isKeyframe: boolean;
  readonly sarNum: number;
  readonly sarDen: number;
  readonly y: Uint8Array;
  readonly u: Uint8Array;
  readonly v: Uint8Array;
}

export interface DecodedAudioFrame {
  readonly ptsMs: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly nbSamples: number;
  /** Interleaved float32 PCM (`nbSamples * channels`). */
  readonly interleavedF32: Float32Array;
}

export interface DecodedPlanarAudioFrame {
  readonly ptsMs: number;
  readonly sampleRate: number;
  readonly channels: number;
  readonly nbSamples: number;
  /** Per-channel float32 PCM planes (`channels` entries of `nbSamples` floats). */
  readonly planes: readonly Float32Array[];
}

/** Safe scratch-buffered wrapper around a single WMV3/VC-1 video decoder instance. */
export class WasmVideoDecoder {
  private readonly mod: Wa2MovieEmscriptenModule;
  private handle: number;
  private pktPtr = 0;
  private pktCap = 0;

  constructor(
    mod: Wa2MovieEmscriptenModule,
    codecTag: number,
    width: number,
    height: number,
    extradata: Uint8Array,
  ) {
    this.mod = mod;
    let exPtr = 0;
    try {
      if (extradata.length > 0) {
        exPtr = mod._malloc(extradata.length);
        if (!exPtr) throw new Error('WASM malloc failed for video extradata');
        mod.HEAPU8.set(extradata, exPtr);
      }
      this.handle = mod._video_init(codecTag, width, height, exPtr, extradata.length);
    } finally {
      if (exPtr) mod._free(exPtr);
    }
    if (!this.handle) {
      throw new Error(`Failed to initialize video decoder (tag=0x${codecTag.toString(16)}, ${width}x${height})`);
    }
  }

  private ensurePktBuf(len: number): number {
    if (len > this.pktCap) {
      if (this.pktPtr) this.mod._free(this.pktPtr);
      const nextCap = Math.max(len, Math.min(len * 2, len + 1024 * 1024));
      this.pktPtr = this.mod._malloc(nextCap);
      if (!this.pktPtr) {
        this.pktCap = 0;
        throw new Error(`WASM malloc failed for video packet (${nextCap} bytes)`);
      }
      this.pktCap = nextCap;
    }
    return this.pktPtr;
  }

  private static copyPlane(
    heap: Uint8Array,
    srcPtr: number,
    srcStride: number,
    width: number,
    height: number,
  ): Uint8Array {
    if (srcStride === width) {
      return heap.slice(srcPtr, srcPtr + width * height);
    }
    const out = new Uint8Array(width * height);
    for (let r = 0; r < height; r++) {
      const s = srcPtr + r * srcStride;
      out.set(heap.subarray(s, s + width), r * width);
    }
    return out;
  }

  /** Sends one encoded packet (or `null` to enter drain mode). Returns 0 ok, 1 EAGAIN, <0 error. */
  send(data: Uint8Array | null, ptsMs: number, isKeyframe: boolean): number {
    if (!this.handle) return -1;
    if (data === null) {
      return this.mod._video_send(this.handle, 0, 0, ptsMs, 0);
    }
    const ptr = data.length > 0 ? this.ensurePktBuf(data.length) : 0;
    if (data.length > 0) {
      this.mod.HEAPU8.set(data, ptr);
    }
    return this.mod._video_send(this.handle, ptr, data.length, ptsMs, isKeyframe ? 1 : 0);
  }

  /** Receives the next decoded frame without copying planes out of WASM. Returns 1/0/-1/-2. */
  receiveRaw(): number {
    if (!this.handle) return -2;
    return this.mod._video_receive(this.handle);
  }

  /** Returns the currently received frame's PTS (ms) without copying YUV planes. */
  currentPtsMs(fallbackPtsMs: number): number {
    if (!this.handle) return fallbackPtsMs;
    const rawPts = this.mod._video_pts_ms(this.handle);
    return Number.isFinite(rawPts) ? rawPts : fallbackPtsMs;
  }

  /** Copies the currently received YUV420p frame directly into fresh transferable `Uint8Array`s (single copy). */
  copyCurrentFrame(fallbackPtsMs: number): DecodedYuvFrame {
    const mod = this.mod;
    const h = this.handle;
    if (!mod._video_is_yuv420p(h)) {
      throw new Error(`Unexpected video pixel format: ${mod._video_pix_fmt(h)}`);
    }
    const width = mod._video_width(h);
    const height = mod._video_height(h);
    const cw = (width + 1) >> 1;
    const ch = (height + 1) >> 1;
    const heap = mod.HEAPU8;
    const y = WasmVideoDecoder.copyPlane(heap, mod._video_y_ptr(h), mod._video_y_stride(h), width, height);
    const u = WasmVideoDecoder.copyPlane(heap, mod._video_u_ptr(h), mod._video_u_stride(h), cw, ch);
    const v = WasmVideoDecoder.copyPlane(heap, mod._video_v_ptr(h), mod._video_v_stride(h), cw, ch);
    const rawPts = mod._video_pts_ms(h);
    return {
      width,
      height,
      ptsMs: Number.isFinite(rawPts) ? rawPts : fallbackPtsMs,
      isKeyframe: mod._video_is_keyframe(h) !== 0,
      sarNum: mod._video_sar_num(h),
      sarDen: mod._video_sar_den(h),
      y,
      u,
      v,
    };
  }

  /** Convenience: receives and copies a YUV420p frame, or returns `null` on EAGAIN/EOF. */
  receive(fallbackPtsMs = 0): DecodedYuvFrame | null {
    const r = this.receiveRaw();
    if (r !== 1) return null;
    return this.copyCurrentFrame(fallbackPtsMs);
  }

  flush(): void {
    if (this.handle) this.mod._video_flush(this.handle);
  }

  close(): void {
    if (this.handle) {
      this.mod._video_close(this.handle);
      this.handle = 0;
    }
    if (this.pktPtr) {
      this.mod._free(this.pktPtr);
      this.pktPtr = 0;
      this.pktCap = 0;
    }
  }
}

/** Safe scratch-buffered wrapper around a single WMAv2 audio decoder instance. */
export class WasmAudioDecoder {
  private readonly mod: Wa2MovieEmscriptenModule;
  private handle: number;
  private pktPtr = 0;
  private pktCap = 0;
  private pcmPtr = 0;
  private pcmCapFloats = 0;

  constructor(
    mod: Wa2MovieEmscriptenModule,
    formatTag: number,
    sampleRate: number,
    channels: number,
    blockAlign: number,
    bitRate: number,
    extradata: Uint8Array,
  ) {
    this.mod = mod;
    let exPtr = 0;
    try {
      if (extradata.length > 0) {
        exPtr = mod._malloc(extradata.length);
        if (!exPtr) throw new Error('WASM malloc failed for audio extradata');
        mod.HEAPU8.set(extradata, exPtr);
      }
      this.handle = mod._audio_init(
        formatTag,
        sampleRate,
        channels,
        blockAlign,
        bitRate,
        exPtr,
        extradata.length,
      );
    } finally {
      if (exPtr) mod._free(exPtr);
    }
    if (!this.handle) {
      throw new Error(
        `Failed to initialize audio decoder (tag=0x${formatTag.toString(16)}, ${sampleRate}Hz, ch=${channels})`,
      );
    }
  }

  private ensurePktBuf(len: number): number {
    if (len > this.pktCap) {
      if (this.pktPtr) this.mod._free(this.pktPtr);
      const nextCap = Math.max(len, 16384);
      this.pktPtr = this.mod._malloc(nextCap);
      if (!this.pktPtr) {
        this.pktCap = 0;
        throw new Error(`WASM malloc failed for audio packet (${nextCap} bytes)`);
      }
      this.pktCap = nextCap;
    }
    return this.pktPtr;
  }

  private ensurePcmBuf(floats: number): number {
    if (floats > this.pcmCapFloats) {
      if (this.pcmPtr) this.mod._free(this.pcmPtr);
      const nextCap = Math.max(floats, 16384);
      this.pcmPtr = this.mod._malloc(nextCap * 4);
      if (!this.pcmPtr) {
        this.pcmCapFloats = 0;
        throw new Error(`WASM malloc failed for audio PCM (${nextCap} floats)`);
      }
      this.pcmCapFloats = nextCap;
    }
    return this.pcmPtr;
  }

  send(data: Uint8Array | null, ptsMs: number): number {
    if (!this.handle) return -1;
    if (data === null) {
      return this.mod._audio_send(this.handle, 0, 0, ptsMs);
    }
    const ptr = data.length > 0 ? this.ensurePktBuf(data.length) : 0;
    if (data.length > 0) {
      this.mod.HEAPU8.set(data, ptr);
    }
    return this.mod._audio_send(this.handle, ptr, data.length, ptsMs);
  }

  receiveInterleaved(fallbackPtsMs = 0): DecodedAudioFrame | null {
    if (!this.handle) return null;
    const r = this.mod._audio_receive(this.handle);
    if (r !== 1) return null;
    const mod = this.mod;
    const h = this.handle;
    const nbSamples = mod._audio_nb_samples(h);
    const channels = mod._audio_channels(h);
    const sampleRate = mod._audio_sample_rate(h);
    const rawPts = mod._audio_pts_ms(h);
    const ptsMs = Number.isFinite(rawPts) ? rawPts : fallbackPtsMs;
    const totalFloats = nbSamples * channels;
    if (totalFloats <= 0) {
      return { ptsMs, sampleRate, channels, nbSamples: 0, interleavedF32: new Float32Array(0) };
    }
    const dstPtr = this.ensurePcmBuf(totalFloats);
    const got = mod._audio_copy_interleaved_f32(h, dstPtr, nbSamples);
    if (got < 0) {
      throw new Error(`Unsupported decoded audio sample format: ${mod._audio_sample_fmt(h)}`);
    }
    const start = dstPtr >> 2;
    const interleavedF32 = mod.HEAPF32.slice(start, start + got * channels);
    return { ptsMs, sampleRate, channels, nbSamples: got, interleavedF32 };
  }

  /** Receives the next decoded WMAv2 frame as native float-planar PCM (`FLTP`). */
  receivePlanar(fallbackPtsMs = 0): DecodedPlanarAudioFrame | null {
    if (!this.handle) return null;
    const r = this.mod._audio_receive(this.handle);
    if (r !== 1) return null;
    const mod = this.mod;
    const h = this.handle;
    const nbSamples = mod._audio_nb_samples(h);
    const channels = mod._audio_channels(h);
    const sampleRate = mod._audio_sample_rate(h);
    const rawPts = mod._audio_pts_ms(h);
    const ptsMs = Number.isFinite(rawPts) ? rawPts : fallbackPtsMs;
    const planes: Float32Array[] = [];
    for (let c = 0; c < channels; c++) {
      const ptr = mod._audio_plane_f32(h, c);
      if (!ptr) {
        throw new Error(`Audio frame is not float-planar (fmt=${mod._audio_sample_fmt(h)})`);
      }
      const start = ptr >> 2;
      planes.push(mod.HEAPF32.slice(start, start + nbSamples));
    }
    return { ptsMs, sampleRate, channels, nbSamples, planes };
  }

  flush(): void {
    if (this.handle) this.mod._audio_flush(this.handle);
  }

  close(): void {
    if (this.handle) {
      this.mod._audio_close(this.handle);
      this.handle = 0;
    }
    if (this.pktPtr) {
      this.mod._free(this.pktPtr);
      this.pktPtr = 0;
      this.pktCap = 0;
    }
    if (this.pcmPtr) {
      this.mod._free(this.pcmPtr);
      this.pcmPtr = 0;
      this.pcmCapFloats = 0;
    }
  }
}
