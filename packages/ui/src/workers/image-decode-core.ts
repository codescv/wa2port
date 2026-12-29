import { WorkerIoClient } from '../io/io-proxy-client.js';
import type { WorkerIoMessageEndpoint } from '../io/protocol.js';
import {
  decodeImageWithLuts,
  decodeTgaIndexed,
  indexedToAlpha8,
  parseAmpLut,
  type ParsedAmpLut,
} from './codecs.js';
import type { ImageDecodeWorkerCommand, ImageDecodeWorkerMessage } from './image-decode-protocol.js';

function ownArrayBuffer(view: Uint8Array): ArrayBuffer {
  if (
    view.buffer instanceof ArrayBuffer &&
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength
  ) {
    return view.buffer;
  }
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

function parseLutBuffers(buffers: readonly ArrayBuffer[] | undefined): ParsedAmpLut[] {
  if (!buffers || buffers.length === 0) return [];
  return buffers.map((buf, idx) => parseAmpLut(`lut_${idx}.amp`, new Uint8Array(buf)));
}

/**
 * Core message handler for the image-decode worker.
 * Never calls `fetch()`; all range reads go through `WorkerIoClient` (main-thread I/O proxy).
 * Separated from `self` bootstrap so Vitest can test the exact protocol in-process.
 */
export class ImageDecodeWorkerCore {
  private readonly io: WorkerIoClient;
  private readonly inflight = new Map<number, AbortController>();
  private readonly listener: (ev: MessageEvent<unknown>) => void;
  private disposed = false;

  constructor(private readonly endpoint: WorkerIoMessageEndpoint) {
    this.io = new WorkerIoClient(endpoint);
    this.listener = (ev: MessageEvent<unknown>) => {
      this.onMessage(ev.data);
    };
    this.endpoint.addEventListener('message', this.listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endpoint.removeEventListener('message', this.listener);
    for (const ctrl of this.inflight.values()) ctrl.abort();
    this.inflight.clear();
    this.io.dispose();
  }

  private post(msg: ImageDecodeWorkerMessage, transfer: Transferable[] = []): void {
    if (this.disposed) return;
    if (transfer.length > 0) {
      this.endpoint.postMessage(msg, transfer);
    } else {
      this.endpoint.postMessage(msg);
    }
  }

  private onMessage(raw: unknown): void {
    if (this.disposed) return;
    if (this.io.handleMessage(raw)) return;
    if (typeof raw !== 'object' || raw === null) return;
    const cmd = raw as ImageDecodeWorkerCommand;

    switch (cmd.type) {
      case 'cancel': {
        const ctrl = this.inflight.get(cmd.id);
        if (ctrl) {
          ctrl.abort();
          this.inflight.delete(cmd.id);
        }
        return;
      }
      case 'decodeBytes':
        this.handleDecodeBytes(cmd.id, cmd.format, new Uint8Array(cmd.buffer), cmd.luts, cmd.premultiply ?? true);
        return;
      case 'decodeRange':
        void this.handleDecodeRange(cmd);
        return;
      case 'decodeIndexedBytes':
        this.handleDecodeIndexed(cmd.id, new Uint8Array(cmd.buffer), cmd.toAlpha8 ?? false);
        return;
      case 'parseLut':
        this.handleParseLut(cmd.id, cmd.name, new Uint8Array(cmd.buffer));
        return;
      default:
        return;
    }
  }

  private handleDecodeBytes(
    id: number,
    format: 'tga' | 'bmp',
    bytes: Uint8Array,
    lutBuffers: readonly ArrayBuffer[] | undefined,
    premultiply: boolean,
  ): void {
    try {
      const luts = parseLutBuffers(lutBuffers);
      const img = decodeImageWithLuts(bytes, format, luts, premultiply);
      const buf = ownArrayBuffer(img.data);
      const view = new Uint8Array(buf);
      this.post(
        {
          type: 'decoded',
          id,
          width: img.width,
          height: img.height,
          hasAlpha: img.hasAlpha,
          premultiplied: img.premultiplied,
          pixels: view,
        },
        [buf],
      );
    } catch (err) {
      this.post({
        type: 'error',
        id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async handleDecodeRange(
    cmd: Extract<ImageDecodeWorkerCommand, { type: 'decodeRange' }>,
  ): Promise<void> {
    const ctrl = new AbortController();
    this.inflight.set(cmd.id, ctrl);
    try {
      const bytes = await this.io.readFully(cmd.path, cmd.offset, cmd.length, ctrl.signal);
      if (ctrl.signal.aborted || this.disposed) return;
      this.handleDecodeBytes(cmd.id, cmd.format, bytes, cmd.luts, cmd.premultiply ?? true);
    } catch (err) {
      if (ctrl.signal.aborted || this.disposed) return;
      this.post({
        type: 'error',
        id: cmd.id,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.inflight.delete(cmd.id);
    }
  }

  private handleDecodeIndexed(id: number, bytes: Uint8Array, toAlpha8: boolean): void {
    try {
      const img = decodeTgaIndexed(bytes);
      if (toAlpha8) {
        const alpha = indexedToAlpha8(img);
        const buf = ownArrayBuffer(alpha);
        this.post(
          {
            type: 'decodedIndexed',
            id,
            width: img.width,
            height: img.height,
            indices: new Uint8Array(buf),
            isAlpha8: true,
          },
          [buf],
        );
      } else {
        const idxBuf = ownArrayBuffer(img.indices);
        const palBuf = ownArrayBuffer(img.paletteRgba);
        this.post(
          {
            type: 'decodedIndexed',
            id,
            width: img.width,
            height: img.height,
            indices: new Uint8Array(idxBuf),
            paletteRgba: new Uint8Array(palBuf),
            isAlpha8: false,
          },
          [idxBuf, palBuf],
        );
      }
    } catch (err) {
      this.post({
        type: 'error',
        id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private handleParseLut(id: number, name: string, bytes: Uint8Array): void {
    try {
      const lut = parseAmpLut(name, bytes);
      const buf = ownArrayBuffer(lut.rgbaStrip);
      this.post(
        {
          type: 'lutParsed',
          id,
          name: lut.name,
          rgbaStrip: new Uint8Array(buf),
        },
        [buf],
      );
    } catch (err) {
      this.post({
        type: 'error',
        id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
