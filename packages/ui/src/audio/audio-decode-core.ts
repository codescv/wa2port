import { WorkerIoClient } from '../io/io-proxy-client.js';
import { createBgmPrefetchReader, type RangePrefetchReader } from '../io/prefetch.js';
import { BGM_PREFETCH_CHUNK_BYTES, type WorkerIoMessageEndpoint } from '../io/protocol.js';
import type { AudioCodec, AudioWorkerCommand, AudioWorkerMessage } from './protocol.js';
import {
  createStubVorbisFactory,
  type VorbisDecoderFactory,
  type VorbisStreamDecoder,
} from './vorbis-adapter.js';
import {
  decodeWavPcmSlice,
  parseWavHeader,
  WavNeedMoreDataError,
  type WavHeader,
} from './wav-parser.js';

const MAX_WAV_HEADER_PROBE = 64 * 1024;
const MAX_CONSECUTIVE_CORRUPT_PACKETS = 16;

interface WavStreamState {
  readonly kind: 'wav';
  readonly reader: RangePrefetchReader;
  readonly header: WavHeader;
  readonly loop: boolean;
  byteCursor: number;
}

interface OggStreamState {
  readonly kind: 'ogg';
  readonly decoder: VorbisStreamDecoder;
  readonly loop: boolean;
  readonly compressedBytes: number;
  scratchI16: Int16Array;
}

type OpenStream = WavStreamState | OggStreamState;

function sniffCodec(magic: Uint8Array, hint: AudioCodec): AudioCodec {
  if (magic.byteLength >= 4) {
    if (magic[0] === 0x52 && magic[1] === 0x49 && magic[2] === 0x46 && magic[3] === 0x46) {
      return 'wav';
    }
    if (magic[0] === 0x4f && magic[1] === 0x67 && magic[2] === 0x67 && magic[3] === 0x53) {
      return 'ogg';
    }
  }
  return hint;
}

function ownBuffer(arr: Float32Array): ArrayBuffer {
  if (arr.buffer instanceof ArrayBuffer && arr.byteOffset === 0 && arr.byteLength === arr.buffer.byteLength) {
    return arr.buffer;
  }
  const copy = new Float32Array(arr.length);
  copy.set(arr);
  return copy.buffer;
}

export interface AudioDecodeWorkerCoreOptions {
  readonly vorbisFactory?: VorbisDecoderFactory;
}

/**
 * Core message handler for `audio-decode-worker.ts`.
 * Reads all bytes exclusively via `WorkerIoClient` (main-thread I/O proxy, `64 KiB` prefetch
 * chunks, `<= 4` in-flight, `<= 8 MiB` per read) — never calls `fetch()` directly.
 *
 * - WAV streams stay truly Range-streamed (only `64 KiB` prefetch window in memory).
 * - Ogg Vorbis streams decode incrementally via `VorbisStreamDecoder` (`Open/Decode/Rewind`).
 */
export class AudioDecodeWorkerCore {
  private readonly io: WorkerIoClient;
  private readonly vorbisFactory: VorbisDecoderFactory;
  private readonly streams = new Map<number, OpenStream>();
  private readonly opening = new Map<number, AbortController>();
  private readonly listener: (ev: MessageEvent<unknown>) => void;
  private disposed = false;

  constructor(
    private readonly endpoint: WorkerIoMessageEndpoint,
    options: AudioDecodeWorkerCoreOptions = {},
  ) {
    this.io = new WorkerIoClient(endpoint);
    this.vorbisFactory = options.vorbisFactory ?? createStubVorbisFactory();
    this.listener = (ev: MessageEvent<unknown>) => this.onMessage(ev.data);
    this.endpoint.addEventListener('message', this.listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endpoint.removeEventListener('message', this.listener);
    for (const ctrl of this.opening.values()) ctrl.abort();
    this.opening.clear();
    for (const id of Array.from(this.streams.keys())) this.closeStream(id);
    this.io.dispose();
  }

  private post(msg: AudioWorkerMessage, transfer: Transferable[] = []): void {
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
    const cmd = raw as AudioWorkerCommand;
    switch (cmd.type) {
      case 'openStream':
        void this.openStream(cmd);
        return;
      case 'pullChunk':
        void this.pullChunk(cmd.streamId, cmd.frames);
        return;
      case 'rewindStream':
        this.rewindStream(cmd.streamId);
        return;
      case 'closeStream':
        this.closeStream(cmd.streamId);
        return;
      default:
        return;
    }
  }

  private async openStream(
    cmd: Extract<AudioWorkerCommand, { type: 'openStream' }>,
  ): Promise<void> {
    this.closeStream(cmd.streamId);
    const ctrl = new AbortController();
    this.opening.set(cmd.streamId, ctrl);
    try {
      if (cmd.length <= 0) {
        throw new Error(`Empty audio slice for ${cmd.path}`);
      }
      const reader = createBgmPrefetchReader(this.io, cmd.path, cmd.offset, cmd.length, 2);
      const magicLen = Math.min(4, cmd.length);
      const magic = await reader.readAt(0, magicLen, ctrl.signal);
      if (ctrl.signal.aborted || this.disposed) {
        reader.close();
        return;
      }
      const codec = sniffCodec(magic, cmd.codec);

      if (codec === 'wav') {
        let probeSize = Math.min(4096, cmd.length);
        let header: WavHeader | null = null;
        while (!header) {
          const probe = await reader.readAt(0, probeSize, ctrl.signal);
          if (ctrl.signal.aborted || this.disposed) {
            reader.close();
            return;
          }
          try {
            header = parseWavHeader(probe, cmd.length);
          } catch (err) {
            if (err instanceof WavNeedMoreDataError && probeSize < Math.min(MAX_WAV_HEADER_PROBE, cmd.length)) {
              probeSize = Math.min(MAX_WAV_HEADER_PROBE, cmd.length, Math.max(probeSize * 2, err.requiredBytes));
              continue;
            }
            reader.close();
            throw err;
          }
        }
        reader.prefetchFrom(header.dataOffset);
        this.streams.set(cmd.streamId, {
          kind: 'wav',
          reader,
          header,
          loop: cmd.loop,
          byteCursor: 0,
        });
        this.post({
          type: 'streamOpened',
          streamId: cmd.streamId,
          sampleRate: header.sampleRate,
          channels: header.channels,
          totalFrames: header.totalFrames,
          durationSec: header.durationSec,
          compressedBytes: 0,
        });
        return;
      }

      // Ogg Vorbis: `OggVorbisDecoder::Open` operates on the compressed bitstream (typically 3-8 MB).
      // Fetch through the `64 KiB` aligned prefetch reader (bounded by main-thread I/O proxy).
      const compressed = new Uint8Array(cmd.length);
      let pos = 0;
      while (pos < cmd.length) {
        const step = Math.min(BGM_PREFETCH_CHUNK_BYTES, cmd.length - pos);
        const chunk = await reader.readAt(pos, step, ctrl.signal);
        if (ctrl.signal.aborted || this.disposed) {
          reader.close();
          return;
        }
        if (chunk.byteLength === 0) break;
        compressed.set(chunk, pos);
        pos += chunk.byteLength;
      }
      reader.close();
      const slice = pos === cmd.length ? compressed : compressed.subarray(0, pos);
      const decoder = await this.vorbisFactory.open(slice);
      if (ctrl.signal.aborted || this.disposed) {
        decoder.close();
        return;
      }
      this.streams.set(cmd.streamId, {
        kind: 'ogg',
        decoder,
        loop: cmd.loop,
        compressedBytes: slice.byteLength,
        scratchI16: new Int16Array(4096 * Math.max(1, decoder.channels)),
      });
      const durationSec =
        decoder.totalFrames >= 0 && decoder.sampleRate > 0
          ? decoder.totalFrames / decoder.sampleRate
          : -1;
      this.post({
        type: 'streamOpened',
        streamId: cmd.streamId,
        sampleRate: decoder.sampleRate,
        channels: decoder.channels,
        totalFrames: decoder.totalFrames,
        durationSec,
        compressedBytes: slice.byteLength,
      });
    } catch (err) {
      if (ctrl.signal.aborted || this.disposed) return;
      this.post({
        type: 'streamError',
        streamId: cmd.streamId,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (this.opening.get(cmd.streamId) === ctrl) {
        this.opening.delete(cmd.streamId);
      }
    }
  }

  private async pullChunk(streamId: number, requestedFrames: number): Promise<void> {
    const stream = this.streams.get(streamId);
    if (!stream) {
      this.post({
        type: 'streamError',
        streamId,
        message: `Unknown or closed audio stream: ${streamId}`,
      });
      return;
    }
    const targetFrames = Math.max(1, Math.floor(requestedFrames));

    try {
      if (stream.kind === 'wav') {
        const { header, reader, loop } = stream;
        const ch = header.channels;
        const out = new Float32Array(targetFrames * ch);
        let filledFrames = 0;
        let eof = false;

        while (filledFrames < targetFrames) {
          if (this.streams.get(streamId) !== stream) return;
          const remainingBytes = header.dataLength - stream.byteCursor;
          const remainingFrames = Math.floor(remainingBytes / header.blockAlign);
          if (remainingFrames <= 0) {
            if (loop && header.totalFrames > 0) {
              stream.byteCursor = 0;
              reader.seek(header.dataOffset);
              continue;
            }
            eof = true;
            break;
          }
          const wantFrames = Math.min(targetFrames - filledFrames, remainingFrames);
          const wantBytes = wantFrames * header.blockAlign;
          const raw = await reader.readAt(header.dataOffset + stream.byteCursor, wantBytes);
          if (this.streams.get(streamId) !== stream) return;
          const gotFrames = Math.floor(raw.byteLength / header.blockAlign);
          if (gotFrames <= 0) {
            eof = true;
            break;
          }
          const usableBytes = gotFrames * header.blockAlign;
          const decoded = decodeWavPcmSlice(header, raw.subarray(0, usableBytes));
          out.set(decoded, filledFrames * ch);
          stream.byteCursor += usableBytes;
          filledFrames += gotFrames;
        }

        const finalArr = filledFrames === targetFrames ? out : out.slice(0, filledFrames * ch);
        const buf = ownBuffer(finalArr);
        this.post(
          { type: 'pcmChunk', streamId, pcmInterleavedF32: new Float32Array(buf), eof },
          [buf],
        );
        return;
      }

      // Ogg Vorbis streaming decode with sample-exact gapless rewind on loop.
      const { decoder, loop } = stream;
      const ch = decoder.channels;
      const out = new Float32Array(targetFrames * ch);
      let filledFrames = 0;
      let eof = false;
      let corruptCount = 0;

      while (filledFrames < targetFrames) {
        const want = targetFrames - filledFrames;
        const needSamples = want * ch;
        if (stream.scratchI16.length < needSamples) {
          stream.scratchI16 = new Int16Array(needSamples);
        }
        const n = decoder.decode(stream.scratchI16, want);
        if (n > 0) {
          corruptCount = 0;
          const dstBase = filledFrames * ch;
          const samples = n * ch;
          for (let i = 0; i < samples; i++) {
            out[dstBase + i] = stream.scratchI16[i]! / 32768;
          }
          filledFrames += n;
        } else if (n === 0) {
          if (loop && decoder.rewind()) {
            // Guard against zero-length streams looping forever.
            if (decoder.totalFrames === 0) {
              eof = true;
              break;
            }
            const probe = decoder.decode(stream.scratchI16, want);
            if (probe > 0) {
              const dstBase = filledFrames * ch;
              const samples = probe * ch;
              for (let i = 0; i < samples; i++) {
                out[dstBase + i] = stream.scratchI16[i]! / 32768;
              }
              filledFrames += probe;
              continue;
            }
          }
          eof = true;
          break;
        } else {
          corruptCount++;
          if (corruptCount > MAX_CONSECUTIVE_CORRUPT_PACKETS) {
            throw new Error('Too many consecutive corrupt Vorbis packets');
          }
        }
      }

      const finalArr = filledFrames === targetFrames ? out : out.slice(0, filledFrames * ch);
      const buf = ownBuffer(finalArr);
      this.post(
        { type: 'pcmChunk', streamId, pcmInterleavedF32: new Float32Array(buf), eof },
        [buf],
      );
    } catch (err) {
      if (this.streams.get(streamId) !== stream) return;
      this.post({
        type: 'streamError',
        streamId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private rewindStream(streamId: number): void {
    const stream = this.streams.get(streamId);
    if (!stream) return;
    if (stream.kind === 'wav') {
      stream.byteCursor = 0;
      stream.reader.seek(stream.header.dataOffset);
    } else {
      stream.decoder.rewind();
    }
  }

  private closeStream(streamId: number): void {
    const opening = this.opening.get(streamId);
    if (opening) {
      opening.abort();
      this.opening.delete(streamId);
    }
    const stream = this.streams.get(streamId);
    if (!stream) return;
    this.streams.delete(streamId);
    if (stream.kind === 'wav') {
      stream.reader.close();
    } else {
      stream.decoder.close();
    }
  }
}
