type SpikeWorkerRequest =
  | { readonly type: 'ping'; readonly nonce: string }
  | {
      readonly type: 'verifyRangeChunk';
      readonly fileName: string;
      readonly start: number;
      readonly end: number;
      readonly fileSize: number;
      readonly buffer: ArrayBuffer;
      readonly expectedHex?: string;
      readonly expectedLastByte?: number;
    }
  | { readonly type: 'directFetchUrl'; readonly url: string; readonly fileSize: number }
  | { readonly type: 'directReadBlob'; readonly blob: Blob; readonly fileName: string };

interface WorkerGlobalLike {
  readonly location: { readonly href: string };
  onmessage: ((ev: MessageEvent<SpikeWorkerRequest>) => void) | null;
  postMessage(message: unknown): void;
}

const workerScope = self as unknown as WorkerGlobalLike;

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function toPrintableAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
  }
  return out;
}

workerScope.onmessage = async (ev: MessageEvent<SpikeWorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'ping') {
      workerScope.postMessage({
        type: 'pong',
        nonce: msg.nonce,
        workerHref: workerScope.location.href,
      });
      return;
    }

    if (msg.type === 'verifyRangeChunk') {
      const bytes = new Uint8Array(msg.buffer);
      const expectedLen = msg.end - msg.start + 1;
      if (bytes.byteLength !== expectedLen) {
        workerScope.postMessage({
          type: 'verifyResult',
          ok: false,
          detail: `Transferred byteLength mismatch: got ${bytes.byteLength}, expected ${expectedLen}`,
        });
        return;
      }

      const hex = toHex(bytes);
      if (msg.expectedHex && hex !== msg.expectedHex.toLowerCase()) {
        workerScope.postMessage({
          type: 'verifyResult',
          ok: false,
          detail: `Tail bytes mismatch for ${msg.fileName}: got ${hex}, expected ${msg.expectedHex}`,
        });
        return;
      }

      if (msg.expectedLastByte !== undefined && bytes[bytes.byteLength - 1] !== msg.expectedLastByte) {
        workerScope.postMessage({
          type: 'verifyResult',
          ok: false,
          detail: `EOF 1-byte cross-check mismatch: got ${bytes[bytes.byteLength - 1]}, expected ${msg.expectedLastByte}`,
        });
        return;
      }

      const gt4GiB = msg.fileSize > 0x1_0000_0000;
      const ascii = toPrintableAscii(bytes);
      const matchTag = msg.expectedHex ? 'exact sentinel match' : 'echoed bytes verified';
      workerScope.postMessage({
        type: 'verifyResult',
        ok: true,
        hex,
        ascii,
        gt4GiB,
        detail: `bytes=${msg.start}-${msg.end}/${msg.fileSize} (>4GiB=${gt4GiB ? 'yes' : 'no'}) · ${matchTag} · hex=${hex} · ascii="${ascii}"`,
      });
      return;
    }

    if (msg.type === 'directFetchUrl') {
      const fileSize = msg.fileSize;
      const len = Math.min(16, fileSize);
      const start = Math.max(0, fileSize - len);
      const end = Math.max(0, fileSize - 1);
      const rangeHeader = `bytes=${start}-${end}`;
      try {
        const res = await fetch(msg.url, {
          method: 'GET',
          headers: { Range: rangeHeader },
          cache: 'no-store',
        });
        const buf = new Uint8Array(await res.arrayBuffer());
        const cr = res.headers.get('content-range') ?? '';
        workerScope.postMessage({
          type: 'directResult',
          detail: `Direct worker fetch -> HTTP ${res.status} (${buf.byteLength} B${cr ? `, ${cr}` : ''}) [non-gating]`,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        workerScope.postMessage({
          type: 'directResult',
          detail: `Direct worker fetch blocked/failed (${message}) [non-gating; main-thread proxy is used]`,
        });
      }
      return;
    }

    if (msg.type === 'directReadBlob') {
      const fileSize = msg.blob.size;
      const len = Math.min(16, fileSize);
      const start = Math.max(0, fileSize - len);
      const end = Math.max(0, fileSize - 1);
      const buf = new Uint8Array(await msg.blob.slice(start, end + 1).arrayBuffer());
      workerScope.postMessage({
        type: 'directResult',
        detail: `Direct worker Blob.slice -> ${buf.byteLength} B (${msg.fileName}, hex=${toHex(buf)}) [non-gating]`,
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ type: 'error', message });
  }
};
