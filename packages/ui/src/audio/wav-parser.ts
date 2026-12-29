/**
 * Pure-TS streaming RIFF WAVE parser and PCM-to-Float32 converter.
 * Supports PCM 8/16/24/32-bit integer, IEEE float 32/64-bit, and `WAVE_FORMAT_EXTENSIBLE`
 * (matching `ios/Native/wa2_core/ogg_vorbis.h` `DecodeWav`).
 */

export interface WavHeader {
  readonly audioFormat: number;
  readonly isFloat: boolean;
  readonly channels: number;
  readonly sampleRate: number;
  readonly bitsPerSample: number;
  readonly blockAlign: number;
  /** Byte offset of the first sample byte relative to the start of the WAV slice. */
  readonly dataOffset: number;
  /** Byte length of the sample payload (clamped to `totalFileLength` if supplied). */
  readonly dataLength: number;
  readonly totalFrames: number;
  readonly durationSec: number;
}

export class WavNeedMoreDataError extends Error {
  readonly requiredBytes: number;
  constructor(requiredBytes: number) {
    super(`WAV header requires at least ${requiredBytes} bytes`);
    this.name = 'WavNeedMoreDataError';
    this.requiredBytes = requiredBytes;
  }
}

function readFourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
}

/**
 * Parses a RIFF WAVE header from the leading probe `bytes`.
 * Throws `WavNeedMoreDataError` if `data` starts beyond `bytes.byteLength` so the caller
 * can stream-read a slightly larger header window without buffering the full WAV payload.
 */
export function parseWavHeader(bytes: Uint8Array, totalFileLength?: number): WavHeader {
  if (bytes.byteLength < 12) {
    throw new WavNeedMoreDataError(12);
  }
  if (readFourCc(bytes, 0) !== 'RIFF' || readFourCc(bytes, 8) !== 'WAVE') {
    throw new Error('Not a RIFF WAVE file');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;

  let fmtParsed = false;
  let audioFormat = 0;
  let isFloat = false;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let blockAlign = 0;

  while (pos + 8 <= bytes.byteLength) {
    const id = readFourCc(bytes, pos);
    const size = view.getUint32(pos + 4, true);
    const payloadStart = pos + 8;

    if (id === 'fmt ') {
      if (payloadStart + size > bytes.byteLength) {
        throw new WavNeedMoreDataError(payloadStart + size);
      }
      if (size < 16) throw new Error(`Invalid WAV fmt chunk size: ${size}`);
      audioFormat = view.getUint16(payloadStart, true);
      channels = view.getUint16(payloadStart + 2, true);
      sampleRate = view.getUint32(payloadStart + 4, true);
      blockAlign = view.getUint16(payloadStart + 12, true);
      bitsPerSample = view.getUint16(payloadStart + 14, true);

      let effectiveFormat = audioFormat;
      if (audioFormat === 0xfffe && size >= 40) {
        effectiveFormat = view.getUint16(payloadStart + 24, true);
      }
      if (effectiveFormat !== 1 && effectiveFormat !== 3) {
        throw new Error(`Unsupported WAV format tag: 0x${effectiveFormat.toString(16)}`);
      }
      isFloat = effectiveFormat === 3;
      if (channels <= 0 || sampleRate <= 0) {
        throw new Error(`Invalid WAV parameters: ch=${channels}, sr=${sampleRate}`);
      }
      const bytesPerSample = bitsPerSample / 8;
      if (!Number.isInteger(bytesPerSample) || bytesPerSample <= 0) {
        throw new Error(`Unsupported WAV bit depth: ${bitsPerSample}`);
      }
      if (isFloat && bitsPerSample !== 32 && bitsPerSample !== 64) {
        throw new Error(`Unsupported IEEE float WAV bit depth: ${bitsPerSample}`);
      }
      if (!isFloat && bitsPerSample !== 8 && bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32) {
        throw new Error(`Unsupported PCM WAV bit depth: ${bitsPerSample}`);
      }
      if (blockAlign < channels * bytesPerSample) {
        blockAlign = channels * bytesPerSample;
      }
      fmtParsed = true;
    } else if (id === 'data') {
      if (!fmtParsed) throw new Error('WAV data chunk appeared before fmt chunk');
      const maxAvail =
        totalFileLength !== undefined ? Math.max(0, totalFileLength - payloadStart) : size;
      const dataLength = Math.min(size, maxAvail);
      const totalFrames = Math.floor(dataLength / blockAlign);
      return {
        audioFormat,
        isFloat,
        channels,
        sampleRate,
        bitsPerSample,
        blockAlign,
        dataOffset: payloadStart,
        dataLength,
        totalFrames,
        durationSec: totalFrames / sampleRate,
      };
    }

    const padded = size + (size & 1);
    pos = payloadStart + padded;
    if (totalFileLength !== undefined && pos > totalFileLength) {
      break;
    }
  }

  if (totalFileLength === undefined || pos < totalFileLength) {
    throw new WavNeedMoreDataError(Math.max(bytes.byteLength * 2, pos + 16));
  }
  throw new Error('WAV data chunk not found');
}

/**
 * Decodes whole PCM frames from a raw `data` chunk slice into interleaved `Float32Array` `[-1, 1]`.
 */
export function decodeWavPcmSlice(header: WavHeader, bytes: Uint8Array): Float32Array {
  const { channels, bitsPerSample, blockAlign, isFloat } = header;
  const frames = Math.floor(bytes.byteLength / blockAlign);
  const out = new Float32Array(frames * channels);
  if (frames === 0) return out;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bps = bitsPerSample >> 3;

  let dst = 0;
  for (let f = 0; f < frames; f++) {
    const frameOff = f * blockAlign;
    for (let ch = 0; ch < channels; ch++) {
      const off = frameOff + ch * bps;
      let sample = 0;
      if (isFloat) {
        sample = bitsPerSample === 32 ? view.getFloat32(off, true) : view.getFloat64(off, true);
      } else if (bitsPerSample === 8) {
        sample = (bytes[off]! - 128) / 128;
      } else if (bitsPerSample === 16) {
        sample = view.getInt16(off, true) / 32768;
      } else if (bitsPerSample === 24) {
        let v = bytes[off]! | (bytes[off + 1]! << 8) | (bytes[off + 2]! << 16);
        if (v & 0x800000) v |= ~0xffffff;
        sample = v / 8388608;
      } else if (bitsPerSample === 32) {
        sample = view.getInt32(off, true) / 2147483648;
      }
      out[dst++] = sample < -1 ? -1 : sample > 1 ? 1 : sample;
    }
  }
  return out;
}
