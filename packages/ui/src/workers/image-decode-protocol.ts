import type {
  WorkerIoCancelRequest,
  WorkerIoReadReply,
  WorkerIoReadRequest,
} from '../io/protocol.js';

export type ImageFormat = 'tga' | 'bmp';

/** Main Thread -> Image Decode Worker messages. */
export type ImageDecodeWorkerCommand =
  | {
      readonly type: 'decodeBytes';
      readonly id: number;
      readonly format: ImageFormat;
      readonly buffer: ArrayBuffer;
      readonly luts?: readonly ArrayBuffer[];
      readonly premultiply?: boolean;
    }
  | {
      readonly type: 'decodeRange';
      readonly id: number;
      readonly format: ImageFormat;
      readonly path: string;
      readonly offset: number;
      readonly length: number;
      readonly luts?: readonly ArrayBuffer[];
      readonly premultiply?: boolean;
    }
  | {
      readonly type: 'decodeIndexedBytes';
      readonly id: number;
      readonly buffer: ArrayBuffer;
      readonly toAlpha8?: boolean;
    }
  | {
      readonly type: 'parseLut';
      readonly id: number;
      readonly name: string;
      readonly buffer: ArrayBuffer;
    }
  | { readonly type: 'cancel'; readonly id: number }
  | WorkerIoReadReply;

/** Image Decode Worker -> Main Thread messages (pixel `ArrayBuffer`s transferred zero-copy). */
export type ImageDecodeWorkerMessage =
  | {
      readonly type: 'decoded';
      readonly id: number;
      readonly width: number;
      readonly height: number;
      readonly hasAlpha: boolean;
      readonly premultiplied: boolean;
      readonly pixels: Uint8Array;
    }
  | {
      readonly type: 'decodedIndexed';
      readonly id: number;
      readonly width: number;
      readonly height: number;
      readonly indices: Uint8Array;
      readonly paletteRgba?: Uint8Array;
      readonly isAlpha8: boolean;
    }
  | {
      readonly type: 'lutParsed';
      readonly id: number;
      readonly name: string;
      readonly rgbaStrip: Uint8Array;
    }
  | { readonly type: 'error'; readonly id: number; readonly message: string }
  | WorkerIoReadRequest
  | WorkerIoCancelRequest;
