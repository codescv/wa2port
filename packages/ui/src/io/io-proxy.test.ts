import { MemoryResourceSource, type ResourceSource } from '@wa2port/engine';
import { describe, expect, it } from 'vitest';
import {
  BGM_PREFETCH_CHUNK_BYTES,
  createBgmPrefetchReader,
  createMoviePrefetchReader,
  MainThreadIoProxyServer,
  MOVIE_PREFETCH_CHUNK_BYTES,
  WORKER_IO_MAX_INFLIGHT,
  WORKER_IO_MAX_READ_BYTES,
  WorkerIoClient,
  WorkerIoError,
  type WorkerIoMessageEndpoint,
  type WorkerIoReadReply,
} from './index.js';

interface TestEndpointPair {
  readonly mainSide: WorkerIoMessageEndpoint;
  readonly workerSide: WorkerIoMessageEndpoint;
  readonly transfersToWorker: Transferable[][];
}

function createEndpointPair(): TestEndpointPair {
  const mainListeners = new Set<(ev: MessageEvent<unknown>) => void>();
  const workerListeners = new Set<(ev: MessageEvent<unknown>) => void>();
  const transfersToWorker: Transferable[][] = [];

  const mainSide: WorkerIoMessageEndpoint = {
    postMessage(message: unknown, transfer?: Transferable[]) {
      if (transfer) transfersToWorker.push([...transfer]);
      const ev = { data: message } as MessageEvent<unknown>;
      for (const l of workerListeners) l(ev);
    },
    addEventListener(_t, l) {
      mainListeners.add(l);
    },
    removeEventListener(_t, l) {
      mainListeners.delete(l);
    },
  };

  const workerSide: WorkerIoMessageEndpoint = {
    postMessage(message: unknown) {
      const ev = { data: message } as MessageEvent<unknown>;
      for (const l of mainListeners) l(ev);
    },
    addEventListener(_t, l) {
      workerListeners.add(l);
    },
    removeEventListener(_t, l) {
      workerListeners.delete(l);
    },
  };

  return { mainSide, workerSide, transfersToWorker };
}

describe('MainThreadIoProxyServer + WorkerIoClient', () => {
  it('reads byte ranges, transfers ArrayBuffers, and preserves MemoryResourceSource buffers', async () => {
    const file = new Uint8Array(256);
    for (let i = 0; i < 256; i++) file[i] = i;
    const source = new MemoryResourceSource({ 'BGM.PAK': file });
    const server = new MainThreadIoProxyServer(source);
    const pair = createEndpointPair();
    const handle = server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true });

    const slice = await client.read('BGM.PAK', 100, 16);
    expect(Array.from(slice)).toEqual(Array.from({ length: 16 }, (_, i) => 100 + i));
    expect(pair.transfersToWorker).toHaveLength(1);
    expect(pair.transfersToWorker[0]?.[0]).toBe(slice.buffer);
    // Backing buffer in MemoryResourceSource was NOT passed directly for transfer.
    expect(slice.buffer).not.toBe(file.buffer);
    expect(handle.getStats().totalReads).toBe(1);
    expect(handle.getStats().totalBytes).toBe(16);

    client.dispose();
    server.dispose();
  });

  it('transfers exact backing buffer zero-copy for non-memory sources', async () => {
    const owned = new Uint8Array([1, 2, 3, 4]);
    const source: ResourceSource = {
      kind: 'capacitor-android',
      displayLabel: 'mock',
      async listDir() {
        return [];
      },
      async stat() {
        return { size: 4 };
      },
      async readRange() {
        return owned;
      },
      async close() {},
    };
    const server = new MainThreadIoProxyServer(source);
    const pair = createEndpointPair();
    server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true });

    const out = await client.read('a.pak', 0, 4);
    expect(out.buffer).toBe(owned.buffer);

    client.dispose();
    server.dispose();
  });

  it('supports >4 GiB safe-integer offsets', async () => {
    const bigOffset = 0x1_0000_0000 + 42;
    let seenOffset = -1;
    const source: ResourceSource = {
      kind: 'web-fsa',
      displayLabel: 'big',
      async listDir() {
        return [];
      },
      async stat() {
        return { size: bigOffset + 8 };
      },
      async readRange(_p, off, len) {
        seenOffset = off;
        return new Uint8Array(len).fill(0xab);
      },
      async close() {},
    };
    const server = new MainThreadIoProxyServer(source);
    const pair = createEndpointPair();
    server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true });

    const out = await client.read('VOICE.PAK', bigOffset, 4);
    expect(seenOffset).toBe(bigOffset);
    expect(Array.from(out)).toEqual([0xab, 0xab, 0xab, 0xab]);

    client.dispose();
    server.dispose();
  });

  it('enforces WORKER_IO_MAX_INFLIGHT = 4 on client queue and server backpressure', async () => {
    const resolvers: Array<() => void> = [];
    const source: ResourceSource = {
      kind: 'memory',
      displayLabel: 'slow',
      async listDir() {
        return [];
      },
      async stat() {
        return { size: 1024 };
      },
      readRange(_p, off, len) {
        return new Promise<Uint8Array>((resolve) => {
          resolvers.push(() => resolve(new Uint8Array(len).fill(off & 0xff)));
        });
      },
      async close() {},
    };

    const server = new MainThreadIoProxyServer(source);
    const pair = createEndpointPair();
    const handle = server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true });

    const promises = Array.from({ length: 7 }, (_, i) => client.read('x.pak', i, 2));
    expect(handle.getInflightCount()).toBe(WORKER_IO_MAX_INFLIGHT);
    expect(client.inflightCount).toBe(4);
    expect(client.queuedCount).toBe(3);

    // Raw 5th request straight onto the wire is rejected with LIMIT_EXCEEDED.
    const rawReplies: WorkerIoReadReply[] = [];
    pair.workerSide.addEventListener('message', (ev) => {
      rawReplies.push(ev.data as WorkerIoReadReply);
    });
    pair.workerSide.postMessage({ type: 'read', id: 999, path: 'x.pak', offset: 0, length: 1 });
    expect(rawReplies.at(-1)).toEqual({ type: 'readError', id: 999, code: 'LIMIT_EXCEEDED' });

    while (resolvers.length > 0) {
      resolvers.shift()!();
      await Promise.resolve();
    }
    const results = await Promise.all(promises);
    expect(results.map((r) => r[0])).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(handle.getStats().peakInflight).toBe(4);

    client.dispose();
    server.dispose();
  });

  it('rejects invalid bounds, path traversal, >8 MiB reads, and missing files', async () => {
    const source = new MemoryResourceSource({ 'ok.bin': new Uint8Array([1, 2]) });
    const server = new MainThreadIoProxyServer(source);
    const pair = createEndpointPair();
    server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true });

    await expect(client.read('ok.bin', -1, 1)).rejects.toMatchObject({ code: 'OUT_OF_RANGE' });
    await expect(client.read('ok.bin', 0, 0)).rejects.toMatchObject({ code: 'OUT_OF_RANGE' });
    await expect(client.read('ok.bin', 0, WORKER_IO_MAX_READ_BYTES + 1)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
    await expect(client.read('../secret', 0, 1)).rejects.toMatchObject({ code: 'OUT_OF_RANGE' });
    await expect(client.read('missing.pak', 0, 1)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // Also verify server rejects raw >8 MiB read bypassing client.
    const replies: WorkerIoReadReply[] = [];
    pair.workerSide.addEventListener('message', (ev) => replies.push(ev.data as WorkerIoReadReply));
    pair.workerSide.postMessage({
      type: 'read',
      id: 777,
      path: 'ok.bin',
      offset: 0,
      length: WORKER_IO_MAX_READ_BYTES + 1,
    });
    expect(replies.at(-1)).toEqual({ type: 'readError', id: 777, code: 'LIMIT_EXCEEDED' });

    client.dispose();
    server.dispose();
  });

  it('handles cancellation of both queued and in-flight reads without exceeding inflight limit', async () => {
    const resolvers = new Map<number, (b: Uint8Array) => void>();
    const source: ResourceSource = {
      kind: 'memory',
      displayLabel: 'cancel',
      async listDir() {
        return [];
      },
      async stat() {
        return { size: 100 };
      },
      readRange(_p, off) {
        return new Promise<Uint8Array>((resolve) => {
          resolvers.set(off, resolve);
        });
      },
      async close() {},
    };
    const server = new MainThreadIoProxyServer(source);
    const pair = createEndpointPair();
    const handle = server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true });

    const cInflight = new AbortController();
    const cQueued = new AbortController();
    const p0 = client.read('f', 0, 1, cInflight.signal);
    const p1 = client.read('f', 1, 1);
    const p2 = client.read('f', 2, 1);
    const p3 = client.read('f', 3, 1);
    const p4 = client.read('f', 4, 1, cQueued.signal);
    const p5 = client.read('f', 5, 1);

    cQueued.abort();
    await expect(p4).rejects.toBeInstanceOf(WorkerIoError);
    expect(client.queuedCount).toBe(1);

    cInflight.abort();
    await expect(p0).rejects.toMatchObject({ code: 'ABORTED' });
    // Slot stays reserved on wire until server finishes offset 0.
    expect(handle.getInflightCount()).toBe(4);
    expect(handle.getStats().cancelled).toBe(1);

    resolvers.get(0)!(new Uint8Array([9]));
    await Promise.resolve();
    // Now offset 5 should be dispatched.
    expect(resolvers.has(5)).toBe(true);
    expect(handle.getStats().peakInflight).toBe(4);

    for (const off of [1, 2, 3, 5]) resolvers.get(off)!(new Uint8Array([off]));
    const vals = await Promise.all([p1, p2, p3, p5]);
    expect(vals.map((v) => v[0])).toEqual([1, 2, 3, 5]);

    client.dispose();
    server.dispose();
  });

  it('splits readFully across maxReadBytes', async () => {
    const data = new Uint8Array(25);
    for (let i = 0; i < data.length; i++) data[i] = i + 1;
    const server = new MainThreadIoProxyServer(new MemoryResourceSource({ 'f.bin': data }), {
      maxReadBytes: 8,
    });
    const pair = createEndpointPair();
    const handle = server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true, maxReadBytes: 8 });

    const out = await client.readFully('f.bin', 0, 25);
    expect(Array.from(out)).toEqual(Array.from(data));
    expect(handle.getStats().totalReads).toBe(4);

    client.dispose();
    server.dispose();
  });

  it('prefetches aligned 64 KiB BGM and 256 KiB movie chunks with seek eviction', async () => {
    const reads: Array<{ offset: number; length: number }> = [];
    const total = MOVIE_PREFETCH_CHUNK_BYTES * 4;
    const backing = new Uint8Array(total);
    for (let i = 0; i < backing.length; i += 1024) backing[i] = (i / 1024) & 0xff;
    const source: ResourceSource = {
      kind: 'memory',
      displayLabel: 'pf',
      async listDir() {
        return [];
      },
      async stat() {
        return { size: total };
      },
      async readRange(_p, offset, length) {
        reads.push({ offset, length });
        return backing.subarray(offset, Math.min(total, offset + length));
      },
      async close() {},
    };

    const server = new MainThreadIoProxyServer(source);
    const pair = createEndpointPair();
    server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true });

    const bgm = createBgmPrefetchReader(client, 'BGM.PAK', 1024, BGM_PREFETCH_CHUNK_BYTES * 3 + 50, 2);
    expect(bgm.chunkSize).toBe(64 * 1024);
    const first = await bgm.readSequential(16);
    expect(first.byteLength).toBe(16);
    // Requested chunk 0 + 2 lookahead chunks = 3 reads of 64 KiB aligned to sliceOffset.
    expect(reads).toEqual([
      { offset: 1024, length: BGM_PREFETCH_CHUNK_BYTES },
      { offset: 1024 + BGM_PREFETCH_CHUNK_BYTES, length: BGM_PREFETCH_CHUNK_BYTES },
      { offset: 1024 + BGM_PREFETCH_CHUNK_BYTES * 2, length: BGM_PREFETCH_CHUNK_BYTES },
    ]);
    bgm.seek(BGM_PREFETCH_CHUNK_BYTES * 3);
    expect(bgm.cachedChunkCount).toBe(0);
    const tail = await bgm.readSequential(100);
    expect(tail.byteLength).toBe(50);
    bgm.close();

    reads.length = 0;
    const movie = createMoviePrefetchReader(client, 'mv000.pak', total, 1);
    expect(movie.chunkSize).toBe(256 * 1024);
    await movie.readAt(0, MOVIE_PREFETCH_CHUNK_BYTES + 10);
    expect(reads.map((r) => r.length)).toEqual([
      MOVIE_PREFETCH_CHUNK_BYTES,
      MOVIE_PREFETCH_CHUNK_BYTES,
      MOVIE_PREFETCH_CHUNK_BYTES,
    ]);
    // Chunk 0 should be evicted now that read ended inside chunk 1.
    expect(movie.cachedChunkCount).toBeLessThanOrEqual(2);
    movie.close();

    client.dispose();
    server.dispose();
  });

  it('passes best-effort AbortSignal to readRange and aborts on readCancel / cancelAll', async () => {
    const signals: AbortSignal[] = [];
    const source: ResourceSource = {
      kind: 'capacitor-android',
      displayLabel: 'abortable',
      async listDir() {
        return [];
      },
      async stat() {
        return { size: 1024 };
      },
      readRange(_p: string, _off: number, _len: number, opts?: { signal?: AbortSignal }) {
        return new Promise<Uint8Array>((_resolve, reject) => {
          if (opts?.signal) {
            signals.push(opts.signal);
            opts.signal.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }
        });
      },
      async close() {},
    } as ResourceSource;

    const server = new MainThreadIoProxyServer(source);
    const pair = createEndpointPair();
    const handle = server.attach(pair.mainSide);
    const client = new WorkerIoClient(pair.workerSide, { autoAttach: true });

    const ac = new AbortController();
    const p1 = client.read('a.pak', 0, 8, ac.signal);
    const p2 = client.read('a.pak', 8, 8);
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(false);

    ac.abort();
    expect(signals[0]!.aborted).toBe(true);
    await expect(p1).rejects.toMatchObject({ code: 'ABORTED' });

    handle.cancelAll();
    expect(signals[1]!.aborted).toBe(true);
    await expect(p2).rejects.toMatchObject({ code: 'ABORTED' });
    expect(handle.getInflightCount()).toBe(0);

    client.dispose();
    server.dispose();
  });
});
