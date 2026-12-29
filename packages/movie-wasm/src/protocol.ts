export interface Yuv420Frame {
  readonly width: number;
  readonly height: number;
  readonly sarNum: number; // 1 (HD) or 40 (SD)
  readonly sarDen: number; // 1 (HD) or 33 (SD)
  readonly ptsMs: number;
  readonly yStride: number;
  readonly uvStride: number;
  readonly y: Uint8Array;
  readonly u: Uint8Array;
  readonly v: Uint8Array;
}

/** Main Thread -> Movie Worker commands (async Range / File.slice; no Asyncify). */
export type MovieWorkerCommand =
  | { type: 'open'; id: number; fileSize: number; rangeUrl: string | null; file?: File }
  | { type: 'pull'; targetPtsMs: number; skipToNextKeyframe: boolean }
  | { type: 'benchmark'; fileSize: number; rangeUrl: string | null; file?: File; maxFrames: number }
  | { type: 'close' };

/** Movie Worker -> Main Thread messages. */
export type MovieWorkerMessage =
  | {
      type: 'opened';
      id: number;
      width: number;
      height: number;
      sarNum: number;
      sarDen: number;
      durationMs: number;
      sampleRate: number;
      channels: number;
    }
  | { type: 'videoFrame'; frame: Yuv420Frame; decodeMs: number; isKeyframe: boolean }
  | { type: 'audioChunk'; ptsMs: number; sampleRate: number; channels: number; pcmInterleavedF32: Float32Array }
  | { type: 'benchmarkResult'; framesDecoded: number; avgMs: number; p95Ms: number; recommendSd: boolean }
  | { type: 'eof' }
  | { type: 'error'; message: string };

/** Main Thread -> Audio Decode Worker commands (streaming Vorbis WASM / TS WAV). */
export type AudioDecodeWorkerCommand =
  | {
      type: 'openStream';
      streamId: number;
      codec: 'ogg' | 'wav';
      offset: number;
      length: number;
      rangeUrl: string | null;
      file?: File;
      loop: boolean;
    }
  | { type: 'pullChunk'; streamId: number; frames: number }
  | { type: 'closeStream'; streamId: number };

/** Audio Decode Worker -> Main Thread messages. */
export type AudioDecodeWorkerMessage =
  | { type: 'streamOpened'; streamId: number; sampleRate: number; channels: number }
  | { type: 'pcmChunk'; streamId: number; pcmInterleavedF32: Float32Array; eof: boolean }
  | { type: 'streamError'; streamId: number; message: string };

export const MOVIE_WASM_CONTRACT_VERSION = 1;
