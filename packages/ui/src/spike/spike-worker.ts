type SpikeWorkerRequest =
  | { readonly type: 'ping'; readonly nonce: string }
  | { readonly type: 'rangeFetchUrl'; readonly url: string; readonly fileSize: number }
  | { readonly type: 'rangeReadBlob'; readonly blob: Blob; readonly fileName: string; readonly expectedTailHex?: string };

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

    if (msg.type === 'rangeFetchUrl') {
      const fileSize = msg.fileSize;
      if (!Number.isFinite(fileSize) || fileSize <= 0) {
        workerScope.postMessage({ type: 'rangeResult', ok: false, detail: `Invalid fileSize=${fileSize}` });
        return;
      }
      const len = Math.min(16, fileSize);
      const start = fileSize - len;
      const end = fileSize - 1;
      const rangeHeader = `bytes=${start}-${end}`;
      const res = await fetch(msg.url, {
        method: 'GET',
        headers: { Range: rangeHeader },
        cache: 'no-store',
      });
      const contentRange = res.headers.get('content-range') ?? '';
      const bytes = new Uint8Array(await res.arrayBuffer());

      if (res.status !== 206) {
        workerScope.postMessage({
          type: 'rangeResult',
          ok: false,
          detail: `Expected HTTP 206, got ${res.status} (Range: ${rangeHeader}, Content-Range: ${contentRange || 'missing'})`,
        });
        return;
      }

      const expectedPrefix = `bytes ${start}-${end}/${fileSize}`;
      if (!contentRange.toLowerCase().startsWith(expectedPrefix.toLowerCase())) {
        workerScope.postMessage({
          type: 'rangeResult',
          ok: false,
          detail: `Content-Range mismatch: got "${contentRange}", expected "${expectedPrefix}"`,
        });
        return;
      }

      if (bytes.byteLength !== len) {
        workerScope.postMessage({
          type: 'rangeResult',
          ok: false,
          detail: `Byte count mismatch: got ${bytes.byteLength}, expected ${len}`,
        });
        return;
      }

      const resLast = await fetch(msg.url, {
        method: 'GET',
        headers: { Range: `bytes=${end}-${end}` },
        cache: 'no-store',
      });
      const lastBytes = new Uint8Array(await resLast.arrayBuffer());
      if (resLast.status !== 206 || lastBytes.byteLength !== 1 || lastBytes[0] !== bytes[len - 1]) {
        workerScope.postMessage({
          type: 'rangeResult',
          ok: false,
          detail: `EOF 1-byte cross-check failed (status=${resLast.status}, len=${lastBytes.byteLength})`,
        });
        return;
      }

      const gt4GiB = fileSize > 0x1_0000_0000;
      workerScope.postMessage({
        type: 'rangeResult',
        ok: true,
        status: res.status,
        start,
        end,
        fileSize,
        gt4GiB,
        hex: toHex(bytes),
        ascii: toPrintableAscii(bytes),
        detail: `HTTP 206 · range=${start}-${end}/${fileSize} (>4GiB=${gt4GiB ? 'yes' : 'no'}) · hex=${toHex(bytes)} · ascii="${toPrintableAscii(bytes)}"`,
      });
      return;
    }

    if (msg.type === 'rangeReadBlob') {
      const fileSize = msg.blob.size;
      if (fileSize <= 0) {
        workerScope.postMessage({ type: 'rangeResult', ok: false, detail: `Empty blob: ${msg.fileName}` });
        return;
      }
      const len = Math.min(16, fileSize);
      const start = fileSize - len;
      const end = fileSize - 1;
      const buf = await msg.blob.slice(start, end + 1).arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (bytes.byteLength !== len) {
        workerScope.postMessage({
          type: 'rangeResult',
          ok: false,
          detail: `Blob.slice length mismatch: got ${bytes.byteLength}, expected ${len}`,
        });
        return;
      }
      const hex = toHex(bytes);
      if (msg.expectedTailHex && hex !== msg.expectedTailHex.toLowerCase()) {
        workerScope.postMessage({
          type: 'rangeResult',
          ok: false,
          detail: `Blob tail mismatch: got ${hex}, expected ${msg.expectedTailHex}`,
        });
        return;
      }
      const lastBuf = await msg.blob.slice(end, end + 1).arrayBuffer();
      const lastBytes = new Uint8Array(lastBuf);
      if (lastBytes.byteLength !== 1 || lastBytes[0] !== bytes[len - 1]) {
        workerScope.postMessage({ type: 'rangeResult', ok: false, detail: 'Blob EOF 1-byte cross-check failed' });
        return;
      }
      const gt4GiB = fileSize > 0x1_0000_0000;
      workerScope.postMessage({
        type: 'rangeResult',
        ok: true,
        status: 200,
        start,
        end,
        fileSize,
        gt4GiB,
        hex,
        ascii: toPrintableAscii(bytes),
        detail: `Worker Blob.slice · ${msg.fileName} · bytes=${start}-${end}/${fileSize} (>4GiB=${gt4GiB ? 'yes' : 'no'}) · exact hex=${hex}`,
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ type: 'error', message });
  }
};
