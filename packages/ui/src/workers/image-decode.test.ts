import { MemoryResourceSource } from '@wa2port/engine';
import { describe, expect, it } from 'vitest';
import { MainThreadIoProxyServer } from '../io/io-proxy-server.js';
import type { WorkerIoMessageEndpoint } from '../io/protocol.js';
import {
  applyAmpLutRgbaInPlace,
  decodeBmp,
  decodeBmpMaskLevels,
  decodeImageWithLuts,
  decodeTga,
  decodeTgaIndexed,
  ImageDecodeClient,
  ImageDecodeWorkerCore,
  indexedToAlpha8,
  parseAmpLut,
  premultiplyRgbaInPlace,
  unpremultiplyRgbaInPlace,
} from './index.js';

function makeTga(opts: {
  width: number;
  height: number;
  imageType: number;
  bpp: number;
  descriptor?: number;
  payload: Uint8Array;
  colorMap?: { first?: number; bpp: number; data: Uint8Array };
}): Uint8Array {
  const cmBytes = opts.colorMap ? opts.colorMap.data.byteLength : 0;
  const out = new Uint8Array(18 + cmBytes + opts.payload.byteLength);
  out[1] = opts.colorMap ? 1 : 0;
  out[2] = opts.imageType;
  if (opts.colorMap) {
    const entryBytes = Math.ceil(opts.colorMap.bpp / 8);
    const first = opts.colorMap.first ?? 0;
    const len = opts.colorMap.data.byteLength / entryBytes;
    out[3] = first & 0xff;
    out[4] = (first >> 8) & 0xff;
    out[5] = len & 0xff;
    out[6] = (len >> 8) & 0xff;
    out[7] = opts.colorMap.bpp;
    out.set(opts.colorMap.data, 18);
  }
  out[12] = opts.width & 0xff;
  out[13] = (opts.width >> 8) & 0xff;
  out[14] = opts.height & 0xff;
  out[15] = (opts.height >> 8) & 0xff;
  out[16] = opts.bpp;
  out[17] = opts.descriptor ?? 0x20; // default top-down
  out.set(opts.payload, 18 + cmBytes);
  return out;
}

function makeBmp(opts: {
  width: number;
  height: number; // negative = top-down
  bpp: 8 | 24 | 32;
  compression?: 0 | 1;
  paletteBgrx?: Uint8Array;
  pixels: Uint8Array;
}): Uint8Array {
  const palBytes = opts.paletteBgrx?.byteLength ?? 0;
  const dataOff = 54 + palBytes;
  const out = new Uint8Array(dataOff + opts.pixels.byteLength);
  const view = new DataView(out.buffer);
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  view.setUint32(2, out.byteLength, true);
  view.setUint32(10, dataOff, true);
  view.setUint32(14, 40, true); // BITMAPINFOHEADER
  view.setInt32(18, opts.width, true);
  view.setInt32(22, opts.height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, opts.bpp, true);
  view.setUint32(30, opts.compression ?? 0, true);
  if (opts.paletteBgrx) {
    view.setUint32(46, opts.paletteBgrx.byteLength / 4, true);
    out.set(opts.paletteBgrx, 54);
  }
  out.set(opts.pixels, dataOff);
  return out;
}

describe('AMP LUT & premultiply codecs', () => {
  it('parses 256-, 768-, and 1280-byte AMP layouts accurately', () => {
    const lut256 = new Uint8Array(256);
    for (let i = 0; i < 256; i++) lut256[i] = 255 - i;
    const p256 = parseAmpLut('nega.amp', lut256);
    expect(p256.red[10]).toBe(245);
    expect(p256.green[10]).toBe(245);
    expect(p256.blue[10]).toBe(245);
    expect(Array.from(p256.rgbaStrip.subarray(40, 44))).toEqual([245, 245, 245, 255]);

    const lut768 = new Uint8Array(768);
    for (let i = 0; i < 256; i++) {
      lut768[i] = Math.min(255, i + 10);
      lut768[256 + i] = Math.min(255, i + 20);
      lut768[512 + i] = Math.min(255, i + 30);
    }
    const p768 = parseAmpLut('evening.amp', lut768);
    expect([p768.red[100], p768.green[100], p768.blue[100]]).toEqual([110, 120, 130]);

    // 1280 B: T0 master applied AFTER T1(R), T2(G), T3(B); T4 ignored.
    const lut1280 = new Uint8Array(1280);
    for (let i = 0; i < 256; i++) {
      lut1280[i] = Math.floor(i / 2); // T0 master
      lut1280[256 + i] = Math.min(255, i + 40); // T1 R
      lut1280[512 + i] = Math.min(255, i + 20); // T2 G
      lut1280[768 + i] = Math.max(0, i - 10); // T3 B
      lut1280[1024 + i] = 0; // T4 unused
    }
    const p1280 = parseAmpLut('warm.amp', lut1280);
    expect(p1280.red[100]).toBe(70); // T0[140] = 70
    expect(p1280.green[100]).toBe(60); // T0[120] = 60
    expect(p1280.blue[100]).toBe(45); // T0[90] = 45

    expect(() => parseAmpLut('bad.amp', new Uint8Array(100))).toThrow();
    expect(() => parseAmpLut('bad2.amp', new Uint8Array(300))).toThrow();
  });

  it('blends AMP LUT by alpha on straight color (AmpLut.kt mix(c, lut(c), a))', () => {
    const raw = new Uint8Array(256).fill(200);
    const lut = parseAmpLut('const.amp', raw);
    const px = new Uint8Array([
      100, 100, 100, 0, // a=0 untouched
      100, 100, 100, 128, // a=128: (200*128 + 100*127) >> 8 = (25600+12700)>>8 = 149
      100, 100, 100, 255, // a=255: 200
    ]);
    applyAmpLutRgbaInPlace(px, lut, false);
    expect(Array.from(px.subarray(0, 4))).toEqual([100, 100, 100, 0]);
    expect(Array.from(px.subarray(4, 8))).toEqual([149, 149, 149, 128]);
    expect(Array.from(px.subarray(8, 12))).toEqual([200, 200, 200, 255]);

    // Premultiply + unpremultiply round-trip.
    const pm = new Uint8Array([200, 100, 50, 128, 10, 20, 30, 0]);
    premultiplyRgbaInPlace(pm);
    expect(Array.from(pm.subarray(0, 4))).toEqual([100, 50, 25, 128]);
    expect(Array.from(pm.subarray(4, 8))).toEqual([0, 0, 0, 0]);
    unpremultiplyRgbaInPlace(pm);
    expect(Math.abs(pm[0]! - 200)).toBeLessThanOrEqual(2);
  });
});

describe('TGA & BMP decoders', () => {
  it('decodes 32-bit TGA, infers bpp=0 char.pak quirk, handles bottom-up & premultiply', () => {
    // 2x1 BGRA bottom-up, bpp = 0 quirk.
    const payload = new Uint8Array([
      40, 80, 200, 128, // pixel 0: RGBA(200,80,40,128) -> premul (100,40,20,128)
      10, 20, 30, 0, // pixel 1: alpha 0 -> premul (0,0,0,0)
    ]);
    const tga = makeTga({ width: 2, height: 1, imageType: 2, bpp: 0, descriptor: 0x00, payload });
    const img = decodeTga(tga);
    expect(img.width).toBe(2);
    expect(img.height).toBe(1);
    expect(img.hasAlpha).toBe(true);
    expect(img.premultiplied).toBe(true);
    expect(Array.from(img.data)).toEqual([100, 40, 20, 128, 0, 0, 0, 0]);
  });

  it('decodes RLE type 10 TGA and bottom-up flipping + RTL', () => {
    // 2x2 BGR24 RLE, bottom-up (0x00) | RTL (0x10).
    // Row 0 in file (bottom): repeat 2 of blue (B=255,G=0,R=0)
    // Row 1 in file (top): raw 2 pixels: red (0,0,255), green (0,255,0) -> RTL reverses to green, red
    const payload = new Uint8Array([
      0x81, 255, 0, 0,
      0x01, 0, 0, 255, 0, 255, 0,
    ]);
    const tga = makeTga({ width: 2, height: 2, imageType: 10, bpp: 24, descriptor: 0x10, payload });
    const img = decodeTga(tga);
    expect(Array.from(img.data.subarray(0, 4))).toEqual([0, 255, 0, 255]); // top-left
    expect(Array.from(img.data.subarray(4, 8))).toEqual([255, 0, 0, 255]); // top-right
    expect(Array.from(img.data.subarray(8, 12))).toEqual([0, 0, 255, 255]); // bottom-left
  });

  it('decodes 8-bpp indexed TGA and extracts ALPHA_8 font coverage', () => {
    const pal = new Uint8Array([
      255, 255, 255, 0, // idx 0: transparent
      255, 255, 255, 192, // idx 1: coverage 192
    ]);
    const tga = makeTga({
      width: 2,
      height: 1,
      imageType: 1,
      bpp: 8,
      descriptor: 0x20,
      colorMap: { bpp: 32, data: pal },
      payload: new Uint8Array([0, 1]),
    });
    const indexed = decodeTgaIndexed(tga);
    const alpha = indexedToAlpha8(indexed);
    expect(Array.from(alpha)).toEqual([0, 192]);
  });

  it('decodes 8-bpp BI_RLE8 and 24-bpp BMP and mask levels', () => {
    const pal = new Uint8Array([
      10, 10, 10, 0,
      200, 200, 200, 0,
    ]);
    // 2x2 bottom-up BI_RLE8: row 0 = [1, 1], row 1 = [0, 1]
    const rle = new Uint8Array([2, 1, 0, 0, 1, 0, 1, 1, 0, 1]);
    const bmp = makeBmp({ width: 2, height: 2, bpp: 8, compression: 1, paletteBgrx: pal, pixels: rle });
    const img = decodeBmp(bmp);
    expect(img.hasAlpha).toBe(false);
    expect(img.premultiplied).toBe(true);
    const mask = decodeBmpMaskLevels(bmp);
    expect(Array.from(mask.levels)).toEqual([10, 200, 200, 200]);

    // 1x1 24-bpp padded to 4-byte stride.
    const bmp24 = makeBmp({
      width: 1,
      height: -1,
      bpp: 24,
      pixels: new Uint8Array([30, 60, 90, 0]),
    });
    expect(Array.from(decodeBmp(bmp24).data)).toEqual([90, 60, 30, 255]);
  });

  it('applies LUT before premultiplying in decodeImageWithLuts', () => {
    const tga = makeTga({
      width: 1,
      height: 1,
      imageType: 2,
      bpp: 32,
      payload: new Uint8Array([0, 0, 100, 128]),
    });
    const lut = parseAmpLut('b.amp', new Uint8Array(256).fill(200));
    const img = decodeImageWithLuts(tga, 'tga', [lut], true);
    // straight R=100 -> lut mix @ 128 = 149 -> premul @ 128 = (149*128+127)/255 = 75
    expect(img.data[0]).toBe(75);
    expect(img.data[3]).toBe(128);
  });
});

describe('ImageDecodeWorkerCore + ImageDecodeClient over main-thread I/O proxy', () => {
  it('decodes bytes and proxy-fetched ranges with transferred ArrayBufferView', async () => {
    const tga = makeTga({
      width: 1,
      height: 1,
      imageType: 2,
      bpp: 32,
      payload: new Uint8Array([50, 100, 200, 128]),
    });
    const lutBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) lutBytes[i] = i; // identity

    const source = new MemoryResourceSource({ 'char.pak': new Uint8Array([0, 0, 0, 0, ...tga]) });
    const ioServer = new MainThreadIoProxyServer(source);

    const transfersFromWorker: Transferable[][] = [];
    const mainListeners = new Set<(ev: MessageEvent<unknown>) => void>();
    const workerListeners = new Set<(ev: MessageEvent<unknown>) => void>();
    const mainSide: WorkerIoMessageEndpoint = {
      postMessage(msg) {
        queueMicrotask(() => {
          for (const l of workerListeners) l({ data: msg } as MessageEvent<unknown>);
        });
      },
      addEventListener(_t, l) {
        mainListeners.add(l);
      },
      removeEventListener(_t, l) {
        mainListeners.delete(l);
      },
    };
    const workerSide: WorkerIoMessageEndpoint = {
      postMessage(msg, transfer) {
        if (transfer) transfersFromWorker.push([...transfer]);
        queueMicrotask(() => {
          for (const l of mainListeners) l({ data: msg } as MessageEvent<unknown>);
        });
      },
      addEventListener(_t, l) {
        workerListeners.add(l);
      },
      removeEventListener(_t, l) {
        workerListeners.delete(l);
      },
    };

    const core = new ImageDecodeWorkerCore(workerSide);
    const client = new ImageDecodeClient({
      endpoint: mainSide,
      ioServer,
      onDisposeEndpoint: () => core.dispose(),
    });

    const decoded = await client.decodeRange('tga', 'char.pak', 4, tga.byteLength, {
      luts: [lutBytes],
    });
    expect(decoded.width).toBe(1);
    expect(decoded.premultiplied).toBe(true);
    expect(Array.from(decoded.data)).toEqual([100, 50, 25, 128]);
    expect(transfersFromWorker.some((t) => t.includes(decoded.data.buffer))).toBe(true);

    const strip = await client.parseLut('id.amp', lutBytes);
    expect(strip.byteLength).toBe(256 * 4);
    expect(Array.from(strip.subarray(20, 24))).toEqual([5, 5, 5, 255]);

    client.dispose();
    ioServer.dispose();
  });

  it('rejects pending jobs, recreates worker on error/messageerror, and enforces per-job timeouts', async () => {
    interface FakeWorker {
      endpoint: WorkerIoMessageEndpoint;
      fireError: (msg: string) => void;
      fireMessageError: () => void;
      posted: unknown[];
      disposed: boolean;
    }
    const created: FakeWorker[] = [];
    const makeFake = (autoReply: boolean): FakeWorker => {
      const msgListeners = new Set<(ev: MessageEvent<unknown>) => void>();
      const errListeners = new Set<(ev: Event) => void>();
      const msgErrListeners = new Set<(ev: Event) => void>();
      const fake: FakeWorker = {
        posted: [],
        disposed: false,
        fireError(message: string) {
          const ev = Object.assign(new Event('error'), { message });
          for (const l of errListeners) l(ev);
        },
        fireMessageError() {
          const ev = new Event('messageerror');
          for (const l of msgErrListeners) l(ev);
        },
        endpoint: {
          postMessage(msg: unknown) {
            fake.posted.push(msg);
            if (autoReply && typeof msg === 'object' && msg !== null && (msg as { type?: string }).type === 'parseLut') {
              const id = (msg as { id: number }).id;
              queueMicrotask(() => {
                const strip = new Uint8Array(256 * 4);
                for (const l of msgListeners) {
                  l({ data: { type: 'lutParsed', id, rgbaStrip: strip } } as MessageEvent<unknown>);
                }
              });
            }
          },
          addEventListener(type: string, listener: (ev: MessageEvent<unknown>) => void) {
            if (type === 'message') msgListeners.add(listener);
            else if (type === 'error') errListeners.add(listener as unknown as (ev: Event) => void);
            else if (type === 'messageerror') msgErrListeners.add(listener as unknown as (ev: Event) => void);
          },
          removeEventListener(type: string, listener: (ev: MessageEvent<unknown>) => void) {
            if (type === 'message') msgListeners.delete(listener);
            else if (type === 'error') errListeners.delete(listener as unknown as (ev: Event) => void);
            else if (type === 'messageerror') msgErrListeners.delete(listener as unknown as (ev: Event) => void);
          },
        },
      };
      created.push(fake);
      return fake;
    };

    const client = new ImageDecodeClient({
      jobTimeoutMs: 50,
      endpointFactory: () => {
        // Worker 0 hangs then crashes; worker 1 crashes with messageerror; worker 2 replies; worker 3 hangs (timeout).
        const idx = created.length;
        const w = makeFake(idx === 2);
        return {
          endpoint: w.endpoint,
          dispose: () => {
            w.disposed = true;
          },
        };
      },
    });
    expect(created).toHaveLength(1);

    // 1. Crash via `error` rejects both pending jobs and recreates worker.
    const j1 = client.parseLut('a.amp', new Uint8Array(256));
    const j2 = client.parseLut('b.amp', new Uint8Array(256));
    created[0]!.fireError('oom');
    await expect(j1).rejects.toThrow(/crashed: oom/);
    await expect(j2).rejects.toThrow(/crashed: oom/);
    expect(created[0]!.disposed).toBe(true);
    expect(created).toHaveLength(2);

    // 2. Crash via `messageerror` rejects pending job and recreates worker.
    const j3 = client.parseLut('c.amp', new Uint8Array(256));
    created[1]!.fireMessageError();
    await expect(j3).rejects.toThrow(/messageerror/);
    expect(created[1]!.disposed).toBe(true);
    expect(created).toHaveLength(3);

    // 3. Subsequent job succeeds on the recreated healthy worker (and resets crash counter).
    const ok = await client.parseLut('d.amp', new Uint8Array(256));
    expect(ok.byteLength).toBe(1024);

    // 4. Per-job timeout rejects wedged job and emits `cancel`.
    created[2]!.fireError('reset');
    expect(created).toHaveLength(4);
    const hung = client.parseLut('e.amp', new Uint8Array(256));
    await expect(hung).rejects.toThrow(/timed out after 50ms/);
    expect(
      created[3]!.posted.some((m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'cancel'),
    ).toBe(true);

    client.dispose();
  });
});
