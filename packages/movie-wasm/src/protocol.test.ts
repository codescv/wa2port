import { describe, expect, it } from 'vitest';
import { MOVIE_WASM_CONTRACT_VERSION, type MovieWorkerCommand, type Yuv420Frame } from './index.js';

describe('@wa2port/movie-wasm contracts', () => {
  it('exports protocol version and YUV420 / worker message types', () => {
    expect(MOVIE_WASM_CONTRACT_VERSION).toBe(1);
    const frame: Yuv420Frame = {
      width: 1280,
      height: 720,
      sarNum: 1,
      sarDen: 1,
      ptsMs: 0,
      yStride: 1280,
      uvStride: 640,
      y: new Uint8Array(4),
      u: new Uint8Array(1),
      v: new Uint8Array(1),
    };
    const cmd: MovieWorkerCommand = { type: 'pull', targetPtsMs: 33, skipToNextKeyframe: false };
    expect(frame.width).toBe(1280);
    expect(cmd.type).toBe('pull');
  });
});
