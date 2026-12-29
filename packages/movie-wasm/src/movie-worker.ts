/// <reference lib="webworker" />

import { MovieRuntime } from './movie-runtime.js';
import { loadWa2MovieModule } from './movie-wasm-module.js';
import type { MovieWorkerCommand, MovieWorkerMessage } from './protocol.js';
import { WorkerIoClient } from './worker-io-client.js';

declare const self: DedicatedWorkerGlobalScope;

const post = (msg: MovieWorkerMessage, transfer?: Transferable[]): void => {
  if (transfer && transfer.length > 0) {
    self.postMessage(msg, transfer);
  } else {
    self.postMessage(msg);
  }
};

// All game asset reads flow through the main-thread I/O proxy (zero direct Worker fetch).
const io = new WorkerIoClient((req) => post(req));
const runtime = new MovieRuntime({
  loadModule: () => loadWa2MovieModule(),
  createReader: (path, fileSize) => io.readerFor(path, fileSize),
  emit: post,
});

// Serialize control commands while letting I/O proxy replies resolve immediately.
let commandChain: Promise<void> = Promise.resolve();

self.onmessage = (ev: MessageEvent<MovieWorkerCommand>): void => {
  const cmd = ev.data;
  if (cmd.type === 'readResult' || cmd.type === 'readError') {
    io.handleReply(cmd);
    return;
  }
  if (cmd.type === 'close') {
    io.cancelAll();
    runtime.close();
    commandChain = Promise.resolve();
    return;
  }
  commandChain = commandChain.then(async () => {
    try {
      switch (cmd.type) {
        case 'open':
          await runtime.open(cmd.id, cmd.path, cmd.fileSize);
          break;
        case 'pull':
          await runtime.pull(cmd.targetPtsMs, cmd.skipToNextKeyframe);
          break;
        case 'benchmark':
          await runtime.benchmark(cmd.path, cmd.fileSize, cmd.maxFrames);
          break;
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      post({ type: 'error', message });
    }
  });
};
