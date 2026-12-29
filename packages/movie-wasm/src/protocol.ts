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

export const WORKER_IO_MAX_INFLIGHT = 4;
export const WORKER_IO_MAX_READ_BYTES = 8 * 1024 * 1024;

export type WorkerIoErrorCode =
  | 'NOT_FOUND'
  | 'OUT_OF_RANGE'
  | 'LIMIT_EXCEEDED'
  | 'ABORTED'
  | 'IO_ERROR';

/** Worker -> Main Thread bounded range read request (no direct Worker fetch). */
export interface WorkerIoReadRequest {
  readonly type: 'read';
  readonly id: number;
  readonly path: string;
  readonly offset: number;
  readonly length: number;
}

/** Main Thread -> Worker reply (`buffer` transferred via transferList). */
export type WorkerIoReadReply =
  | { readonly type: 'readResult'; readonly id: number; readonly buffer: ArrayBuffer }
  | { readonly type: 'readError'; readonly id: number; readonly code: WorkerIoErrorCode };

/** Main Thread -> Movie Worker commands (main-thread I/O proxy; no Asyncify). */
export type MovieWorkerCommand =
  | { type: 'open'; id: number; path: string; fileSize: number }
  | { type: 'pull'; targetPtsMs: number; skipToNextKeyframe: boolean }
  | { type: 'benchmark'; path: string; fileSize: number; maxFrames: number }
  | { type: 'close' }
  | WorkerIoReadReply;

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
  | { type: 'videoFrame'; frame: Yuv420Frame; decodeMs: number; isKeyframe: boolean; sessionId?: number }
  | { type: 'audioChunk'; ptsMs: number; sampleRate: number; channels: number; pcmInterleavedF32: Float32Array; sessionId?: number }
  | { type: 'audioPulled'; sessionId?: number; produced: number; paused: boolean }
  | { type: 'benchmarkResult'; framesDecoded: number; avgMs: number; p95Ms: number; recommendSd: boolean }
  | { type: 'eof'; sessionId?: number }
  | { type: 'error'; message: string; sessionId?: number }
  | WorkerIoReadRequest;

/** Main Thread -> Audio Decode Worker commands (streaming Vorbis WASM / TS WAV). */
export type AudioDecodeWorkerCommand =
  | {
      type: 'openStream';
      streamId: number;
      codec: 'ogg' | 'wav';
      path: string;
      offset: number;
      length: number;
      loop: boolean;
    }
  | { type: 'pullChunk'; streamId: number; frames: number }
  | { type: 'closeStream'; streamId: number }
  | WorkerIoReadReply;

/** Audio Decode Worker -> Main Thread messages. */
export type AudioDecodeWorkerMessage =
  | { type: 'streamOpened'; streamId: number; sampleRate: number; channels: number }
  | { type: 'pcmChunk'; streamId: number; pcmInterleavedF32: Float32Array; eof: boolean }
  | { type: 'streamError'; streamId: number; message: string }
  | WorkerIoReadRequest;

export const MOVIE_WASM_CONTRACT_VERSION = 1;
