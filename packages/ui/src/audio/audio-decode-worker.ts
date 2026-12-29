import { loadWa2VorbisModule } from '@wa2port/movie-wasm';
import type { WorkerIoMessageEndpoint } from '../io/protocol.js';
import { AudioDecodeWorkerCore } from './audio-decode-core.js';
import { createWasmVorbisFactory } from './vorbis-adapter.js';

// Dedicated ES module worker entry point for streaming Ogg Vorbis (wa2vorbis.wasm)
// and RIFF WAV decoding. Reads bytes exclusively through the main-thread I/O proxy.
const workerScope = self as unknown as WorkerIoMessageEndpoint;
new AudioDecodeWorkerCore(workerScope, {
  vorbisFactory: createWasmVorbisFactory(() => loadWa2VorbisModule()),
});
