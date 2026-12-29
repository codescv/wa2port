import type {
  AudioDecodeWorkerCommand,
  AudioDecodeWorkerMessage,
  WorkerIoReadReply,
  WorkerIoReadRequest,
} from '@wa2port/movie-wasm';
import type { WorkerIoCancelRequest } from '../io/protocol.js';

export type {
  AudioDecodeWorkerCommand,
  AudioDecodeWorkerMessage,
} from '@wa2port/movie-wasm';

export type AudioCodec = 'ogg' | 'wav';

/** Superset of `AudioDecodeWorkerCommand` adding advisory `readCancel`. */
export type AudioWorkerCommand =
  | AudioDecodeWorkerCommand
  | { readonly type: 'rewindStream'; readonly streamId: number }
  | WorkerIoReadReply;

/** Superset of `AudioDecodeWorkerMessage` with optional metadata on `streamOpened`. */
export type AudioWorkerMessage =
  | Exclude<AudioDecodeWorkerMessage, { type: 'streamOpened' }>
  | {
      readonly type: 'streamOpened';
      readonly streamId: number;
      readonly sampleRate: number;
      readonly channels: number;
      readonly totalFrames?: number;
      readonly durationSec?: number;
      /** Compressed bytes resident in the decode worker (e.g. Ogg bitstream in WASM heap). */
      readonly compressedBytes?: number;
    }
  | WorkerIoReadRequest
  | WorkerIoCancelRequest;
