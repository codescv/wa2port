import type { WorkerIoMessageEndpoint } from '../io/protocol.js';
import { ImageDecodeWorkerCore } from './image-decode-core.js';

// Dedicated ES module worker entry point for TGA/BMP/AMP decoding.
// Uses the unified main-thread I/O proxy; never calls `fetch()` directly.
const workerScope = self as unknown as WorkerIoMessageEndpoint;
new ImageDecodeWorkerCore(workerScope);
