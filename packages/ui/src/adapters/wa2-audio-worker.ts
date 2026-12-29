/// <reference lib="webworker" />

import { loadWa2VorbisModule } from '@wa2port/movie-wasm';
import wa2VorbisJsUrl from '@wa2port/movie-wasm/dist/wa2vorbis.js?url';
import wa2VorbisWasmUrl from '@wa2port/movie-wasm/dist/wa2vorbis.wasm?url';
import type { WorkerIoMessageEndpoint } from '../io/protocol.js';
import { AudioDecodeWorkerCore } from '../audio/audio-decode-core.js';
import { createWasmVorbisFactory } from '../audio/vorbis-adapter.js';

function resolveWorkerUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl, self.location.href).href;
  } catch {
    return rawUrl;
  }
}

let preloadedWasmBinary: ArrayBuffer | null = null;
let resolveWasmInit: (() => void) | null = null;
let wasmInitPromise: Promise<void> | null = null;

self.addEventListener('message', (ev: MessageEvent<unknown>) => {
  const msg = ev.data;
  if (typeof msg !== 'object' || msg === null) return;
  const rec = msg as Record<string, unknown>;
  if (rec.type === 'wasmInitPending') {
    if (!wasmInitPromise) {
      wasmInitPromise = new Promise<void>((resolve) => {
        resolveWasmInit = resolve;
      });
    }
  } else if (rec.type === 'wasmBinary' && rec.buffer instanceof ArrayBuffer) {
    preloadedWasmBinary = rec.buffer;
    if (resolveWasmInit) {
      resolveWasmInit();
      resolveWasmInit = null;
    }
  }
});

// Dedicated ES module worker entry point for streaming Ogg Vorbis (wa2vorbis.wasm)
// and RIFF WAV decoding. Reads asset bytes exclusively through the main-thread I/O proxy.
const workerScope = self as unknown as WorkerIoMessageEndpoint;
new AudioDecodeWorkerCore(workerScope, {
  vorbisFactory: createWasmVorbisFactory(async () => {
    if (wasmInitPromise) {
      await wasmInitPromise;
    }
    const jsUrl = resolveWorkerUrl(wa2VorbisJsUrl);
    const wasmUrl = resolveWorkerUrl(wa2VorbisWasmUrl);
    return loadWa2VorbisModule(
      preloadedWasmBinary ? { jsUrl, wasmUrl, wasmBinary: preloadedWasmBinary } : { jsUrl, wasmUrl },
    );
  }),
});
