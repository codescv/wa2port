import { Wa2Native, getPlatformName, isNativePlatform, type ResourceRootInfo } from '@wa2port/platform';
import workletDirectUrl from './spike-worklet-processor.js?url';
import workletSourceCode from './spike-worklet-processor.js?raw';

export type GatingSpikeId = 'module_worker' | 'range_fetch' | 'audio_worklet' | 'webgl2_lut';
export type SpikeId = GatingSpikeId | 'worker_direct_fetch';
export type SpikeStatus = 'RUNNING' | 'PASS' | 'FAIL' | 'INFO';

export interface SpikeCheckResult {
  readonly id: SpikeId;
  readonly label: string;
  readonly status: SpikeStatus;
  readonly gating: boolean;
  readonly durationMs: number;
  readonly detail: string;
}

export interface SpikeRunSummary {
  readonly rows: readonly SpikeCheckResult[];
  readonly gatingPassed: number;
  readonly gatingTotal: number;
  readonly allGatingPassed: boolean;
  readonly resourceRoot: ResourceRootInfo | null;
}

export interface SpikeEnvironmentInfo {
  readonly platform: 'android' | 'ios' | 'web';
  readonly isNative: boolean;
  readonly origin: string;
  readonly resourceRoot: ResourceRootInfo | null;
}

/** Expected 16-byte tail sentinel (`WA2SPIKE\x00\x01\x02\x03\xde\xad\xbe\xef`). */
export const SPIKE_SENTINEL_BYTES = new Uint8Array([
  0x57, 0x41, 0x32, 0x53, 0x50, 0x49, 0x4b, 0x45,
  0x00, 0x01, 0x02, 0x03, 0xde, 0xad, 0xbe, 0xef,
]);
export const SPIKE_SENTINEL_HEX = '5741325350494b4500010203deadbeef';

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

function createSpikeWorker(): Worker {
  return new Worker(new URL('./spike-worker.ts', import.meta.url), { type: 'module' });
}

export async function runModuleWorkerSpike(): Promise<SpikeCheckResult> {
  const t0 = performance.now();
  let worker: Worker | null = null;
  try {
    if (typeof Worker === 'undefined') {
      throw new Error('Worker is unavailable in this environment');
    }
    worker = createSpikeWorker();
    const w = worker;
    const nonce = `wa2-${Math.random().toString(16).slice(2, 10)}`;
    const reply = await withTimeout(
      new Promise<{ nonce: string; workerHref: string }>((resolve, reject) => {
        w.onmessage = (ev: MessageEvent) => {
          const data = ev.data as { type?: string; nonce?: string; workerHref?: string; message?: string };
          if (data?.type === 'pong') {
            resolve({ nonce: String(data.nonce ?? ''), workerHref: String(data.workerHref ?? '') });
          } else {
            reject(new Error(data?.message ?? 'Unexpected worker response'));
          }
        };
        w.onerror = (err) => reject(new Error(err.message || 'Worker error'));
        w.postMessage({ type: 'ping', nonce });
      }),
      5000,
      'module_worker',
    );
    if (reply.nonce !== nonce) {
      throw new Error(`Nonce mismatch: expected ${nonce}, got ${reply.nonce}`);
    }
    const elapsed = Math.round(performance.now() - t0);
    return {
      id: 'module_worker',
      label: 'ES Module Worker',
      status: 'PASS',
      gating: true,
      durationMs: elapsed,
      detail: `pong OK (${elapsed} ms) · ${reply.workerHref}`,
    };
  } catch (err) {
    return {
      id: 'module_worker',
      label: 'ES Module Worker',
      status: 'FAIL',
      gating: true,
      durationMs: Math.round(performance.now() - t0),
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    worker?.terminate();
  }
}

function encodeRelPath(relPath: string): string {
  return relPath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

interface NativeProbeTarget {
  readonly resourceRoot: ResourceRootInfo;
  readonly probeName: string;
  readonly probeSize: number;
  readonly probeUrl: string;
}

async function resolveNativeProbeTarget(): Promise<
  { readonly ok: true; readonly target: NativeProbeTarget } | { readonly ok: false; readonly resourceRoot: ResourceRootInfo; readonly reason: string }
> {
  const resourceRoot = await Wa2Native.getResourceRoot();
  if (!resourceRoot.available || !resourceRoot.baseUrl) {
    return {
      ok: false,
      resourceRoot,
      reason: `No native resource root available (source=${resourceRoot.source}, label=${resourceRoot.displayLabel ?? 'none'})`,
    };
  }
  const { entries } = await Wa2Native.listResources();
  const files = entries.filter((e) => !e.isDirectory && e.size > 0);
  const probe =
    files.find((e) => e.lowerName === 'spike_sparse.bin') ??
    files.find((e) => e.lowerName.endsWith('.pak')) ??
    files[0];

  if (!probe) {
    return {
      ok: false,
      resourceRoot,
      reason: `No probe file (spike_sparse.bin or *.pak) in ${resourceRoot.displayLabel ?? resourceRoot.source}`,
    };
  }

  const base = resourceRoot.baseUrl.endsWith('/') ? resourceRoot.baseUrl : `${resourceRoot.baseUrl}/`;
  return {
    ok: true,
    target: {
      resourceRoot,
      probeName: probe.name,
      probeSize: probe.size,
      probeUrl: `${base}${encodeRelPath(probe.name)}`,
    },
  };
}

/**
 * Gating `range_fetch` spike using the unified main-thread I/O proxy architecture:
 * 1. Main thread reads the last 16 bytes (`HTTP 206` Range fetch on native, `File.slice`/`Blob.slice` on web).
 * 2. Main thread transfers the `ArrayBuffer` zero-copy to the ES module Worker (`postMessage(..., [buf])`).
 * 3. Worker verifies the exact 16 bytes (sentinel for `spike_sparse.bin` / virtual blob, or echoed hex + EOF cross-check for `.pak`).
 *
 * Also returns the non-gating informational `worker_direct_fetch` row showing direct-from-Worker behavior.
 */
export async function runRangeFetchSpikes(
  webFile: File | null = null,
): Promise<{
  readonly gatingResult: SpikeCheckResult;
  readonly directInfoResult: SpikeCheckResult;
  readonly resourceRoot: ResourceRootInfo | null;
}> {
  const t0 = performance.now();
  const native = isNativePlatform();
  let resourceRoot: ResourceRootInfo | null = null;
  let worker: Worker | null = null;

  try {
    if (typeof Worker === 'undefined') {
      throw new Error('Worker is unavailable in this environment');
    }
    worker = createSpikeWorker();
    const w = worker;

    let fileName: string;
    let fileSize: number;
    let start: number;
    let end: number;
    let buffer: ArrayBuffer;
    let expectedHex: string | undefined;
    let expectedLastByte: number | undefined;
    let transportSummary: string;
    let directRequest: { readonly type: 'directFetchUrl'; readonly url: string; readonly fileSize: number } | { readonly type: 'directReadBlob'; readonly blob: Blob; readonly fileName: string };

    if (native) {
      const resolved = await resolveNativeProbeTarget();
      resourceRoot = resolved.ok ? resolved.target.resourceRoot : resolved.resourceRoot;
      if (!resolved.ok) {
        const failRes: SpikeCheckResult = {
          id: 'range_fetch',
          label: 'Main-Thread Range Proxy → Worker',
          status: 'FAIL',
          gating: true,
          durationMs: Math.round(performance.now() - t0),
          detail: resolved.reason,
        };
        const infoRes: SpikeCheckResult = {
          id: 'worker_direct_fetch',
          label: 'Worker Direct Fetch (Info)',
          status: 'INFO',
          gating: false,
          durationMs: Math.round(performance.now() - t0),
          detail: `Skipped: ${resolved.reason}`,
        };
        return { gatingResult: failRes, directInfoResult: infoRes, resourceRoot };
      }

      const { target } = resolved;
      fileName = target.probeName;
      fileSize = target.probeSize;
      const len = Math.min(16, fileSize);
      start = fileSize - len;
      end = fileSize - 1;
      const rangeHeader = `bytes=${start}-${end}`;

      const useQueryRange = getPlatformName() === 'android';
      const rangeUrl = useQueryRange ? `${target.probeUrl}?start=${start}&end=${end}` : target.probeUrl;
      const rangeHeaders: Record<string, string> = useQueryRange ? {} : { Range: rangeHeader };
      const res = await fetch(rangeUrl, {
        method: 'GET',
        headers: rangeHeaders,
        cache: 'no-store',
      });
      const contentRange = res.headers.get('content-range') ?? '';
      buffer = await res.arrayBuffer();

      if (res.status !== 206) {
        throw new Error(
          `Main-thread fetch expected HTTP 206, got ${res.status} (Range: ${rangeHeader}, Content-Range: ${contentRange || 'missing'})`,
        );
      }
      const expectedPrefix = `bytes ${start}-${end}/${fileSize}`;
      if (!contentRange.toLowerCase().startsWith(expectedPrefix.toLowerCase())) {
        throw new Error(`Content-Range mismatch: got "${contentRange}", expected "${expectedPrefix}"`);
      }
      if (buffer.byteLength !== len) {
        throw new Error(`Byte count mismatch: got ${buffer.byteLength}, expected ${len}`);
      }

      // Main-thread 1-byte EOF cross-check.
      const lastUrl = useQueryRange ? `${target.probeUrl}?start=${end}&end=${end}` : target.probeUrl;
      const lastHeaders: Record<string, string> = useQueryRange ? {} : { Range: `bytes=${end}-${end}` };
      const resLast = await fetch(lastUrl, {
        method: 'GET',
        headers: lastHeaders,
        cache: 'no-store',
      });
      const lastBuf = new Uint8Array(await resLast.arrayBuffer());
      if (resLast.status !== 206 || lastBuf.byteLength !== 1) {
        throw new Error(`EOF 1-byte cross-check failed (status=${resLast.status}, len=${lastBuf.byteLength})`);
      }
      expectedLastByte = lastBuf[0];
      if (fileName.toLowerCase() === 'spike_sparse.bin' && len === 16) {
        expectedHex = SPIKE_SENTINEL_HEX;
      }
      transportSummary = `Main-thread HTTP 206 (${target.resourceRoot.source})`;
      directRequest = { type: 'directFetchUrl', url: target.probeUrl, fileSize };
    } else {
      let blob: Blob;
      if (webFile) {
        blob = webFile;
        fileName = webFile.name;
      } else {
        const prefix = new Uint8Array(64 * 1024);
        blob = new Blob([prefix, SPIKE_SENTINEL_BYTES], { type: 'application/octet-stream' });
        fileName = 'virtual_spike.bin';
        expectedHex = SPIKE_SENTINEL_HEX;
      }
      fileSize = blob.size;
      if (fileSize <= 0) {
        throw new Error(`Empty blob: ${fileName}`);
      }
      const len = Math.min(16, fileSize);
      start = fileSize - len;
      end = fileSize - 1;
      buffer = await blob.slice(start, end + 1).arrayBuffer();
      const lastBuf = new Uint8Array(await blob.slice(end, end + 1).arrayBuffer());
      expectedLastByte = lastBuf[0];
      transportSummary = webFile ? 'Main-thread File.slice' : 'Main-thread Blob.slice';
      directRequest = { type: 'directReadBlob', blob, fileName };
    }

    // Transfer ArrayBuffer zero-copy to Worker and verify bytes inside Worker.
    const verifyRes = await withTimeout(
      new Promise<{ ok: boolean; detail: string }>((resolve, reject) => {
        w.onmessage = (ev: MessageEvent) => {
          const d = ev.data as { type?: string; ok?: boolean; detail?: string; message?: string };
          if (d?.type === 'verifyResult') {
            resolve({ ok: Boolean(d.ok), detail: String(d.detail ?? '') });
          } else {
            reject(new Error(d?.message ?? 'Unexpected worker verify response'));
          }
        };
        w.onerror = (err) => reject(new Error(err.message || 'Worker error'));
        const payload: Record<string, unknown> = {
          type: 'verifyRangeChunk',
          fileName,
          start,
          end,
          fileSize,
          buffer,
        };
        if (expectedHex !== undefined) payload.expectedHex = expectedHex;
        if (expectedLastByte !== undefined) payload.expectedLastByte = expectedLastByte;
        w.postMessage(payload, [buffer]);
      }),
      8000,
      'range_fetch_verify',
    );

    const transferredZeroCopy = buffer.byteLength === 0;
    const gatingResult: SpikeCheckResult = {
      id: 'range_fetch',
      label: 'Main-Thread Range Proxy → Worker',
      status: verifyRes.ok && transferredZeroCopy ? 'PASS' : 'FAIL',
      gating: true,
      durationMs: Math.round(performance.now() - t0),
      detail: `${transportSummary} → transfer(0-copy=${transferredZeroCopy ? 'yes' : 'no'}) · ${fileName} · ${verifyRes.detail}`,
    };

    // Informational, non-gating direct-from-Worker probe.
    const tDirect = performance.now();
    let directDetail: string;
    try {
      directDetail = await withTimeout(
        new Promise<string>((resolve, reject) => {
          w.onmessage = (ev: MessageEvent) => {
            const d = ev.data as { type?: string; detail?: string; message?: string };
            if (d?.type === 'directResult') {
              resolve(String(d.detail ?? ''));
            } else {
              reject(new Error(d?.message ?? 'Unexpected direct probe response'));
            }
          };
          w.onerror = (err) => reject(new Error(err.message || 'Worker error'));
          w.postMessage(directRequest);
        }),
        6000,
        'worker_direct_fetch',
      );
    } catch (err) {
      directDetail = `Direct probe error (${err instanceof Error ? err.message : String(err)}) [non-gating]`;
    }

    const directInfoResult: SpikeCheckResult = {
      id: 'worker_direct_fetch',
      label: 'Worker Direct Fetch (Info)',
      status: 'INFO',
      gating: false,
      durationMs: Math.round(performance.now() - tDirect),
      detail: directDetail,
    };

    return { gatingResult, directInfoResult, resourceRoot };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      resourceRoot,
      gatingResult: {
        id: 'range_fetch',
        label: 'Main-Thread Range Proxy → Worker',
        status: 'FAIL',
        gating: true,
        durationMs: Math.round(performance.now() - t0),
        detail: msg,
      },
      directInfoResult: {
        id: 'worker_direct_fetch',
        label: 'Worker Direct Fetch (Info)',
        status: 'INFO',
        gating: false,
        durationMs: Math.round(performance.now() - t0),
        detail: `Not run (${msg}) [non-gating]`,
      },
    };
  } finally {
    worker?.terminate();
  }
}

export async function runAudioWorkletSpike(): Promise<SpikeCheckResult> {
  const t0 = performance.now();
  let blobUrl: string | null = null;
  try {
    const OfflineCtor =
      window.OfflineAudioContext ??
      (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!OfflineCtor) {
      throw new Error('OfflineAudioContext is unavailable in this browser/WebView');
    }
    const ctx = new OfflineCtor(1, 256, 48_000);
    if (!ctx.audioWorklet) {
      throw new Error('AudioWorklet is unavailable (requires secure context)');
    }

    let loadMode: 'direct' | 'blob-fallback' = 'direct';
    let directErr = '';
    const resolvedDirectUrl = new URL(workletDirectUrl, window.location.href).href;

    try {
      await withTimeout(ctx.audioWorklet.addModule(resolvedDirectUrl), 4000, 'audioWorklet.addModule(direct)');
    } catch (err) {
      directErr = err instanceof Error ? err.message : String(err);
      loadMode = 'blob-fallback';
      const blob = new Blob([workletSourceCode], { type: 'text/javascript' });
      blobUrl = URL.createObjectURL(blob);
      await withTimeout(ctx.audioWorklet.addModule(blobUrl), 4000, 'audioWorklet.addModule(blob)');
    }

    const node = new AudioWorkletNode(ctx, 'wa2-spike-processor');
    node.connect(ctx.destination);
    const rendered = await withTimeout(ctx.startRendering(), 4000, 'OfflineAudioContext.startRendering');
    const samples = rendered.getChannelData(0);
    let maxAbs = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i]!);
      if (a > maxAbs) maxAbs = a;
    }
    if (samples.length !== 256 || maxAbs < 0.2) {
      throw new Error(`Unexpected rendered PCM (len=${samples.length}, peak=${maxAbs.toFixed(4)})`);
    }

    const elapsed = Math.round(performance.now() - t0);
    const extra = loadMode === 'blob-fallback' ? ` (direct failed: ${directErr})` : '';
    return {
      id: 'audio_worklet',
      label: 'AudioWorklet',
      status: 'PASS',
      gating: true,
      durationMs: elapsed,
      detail: `mode=${loadMode}${extra} · ${samples.length} frames @ ${rendered.sampleRate} Hz · peak=${maxAbs.toFixed(3)}`,
    };
  } catch (err) {
    return {
      id: 'audio_worklet',
      label: 'AudioWorklet',
      status: 'FAIL',
      gating: true,
      durationMs: Math.round(performance.now() - t0),
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  }
}

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTex;
uniform sampler2D uLut;
out vec4 fragColor;
void main() {
  vec4 tex = texture(uTex, vUv);
  float a = tex.a;
  vec3 straight = tex.rgb / max(a, 1e-5);
  float r = texture(uLut, vec2((straight.r * 255.0 + 0.5) / 256.0, 0.5)).r;
  float g = texture(uLut, vec2((straight.g * 255.0 + 0.5) / 256.0, 0.5)).g;
  float b = texture(uLut, vec2((straight.b * 255.0 + 0.5) / 256.0, 0.5)).b;
  vec3 mixed = mix(straight, vec3(r, g, b), a);
  fragColor = vec4(mixed * a, a);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('gl.createShader returned null');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown shader error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

export function runWebGl2LutSpike(targetCanvas: HTMLCanvasElement | null): SpikeCheckResult {
  const t0 = performance.now();
  try {
    const canvas = targetCanvas ?? document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const gl = canvas.getContext('webgl2', {
      preserveDrawingBuffer: true,
      premultipliedAlpha: true,
      antialias: false,
    });
    if (!gl) {
      throw new Error('canvas.getContext("webgl2") returned null');
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    if (!prog) throw new Error('gl.createProgram returned null');
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) ?? 'Program link failed');
    }

    const srcPixels = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      srcPixels[i * 4 + 0] = 160;
      srcPixels[i * 4 + 1] = 96;
      srcPixels[i * 4 + 2] = 48;
      srcPixels[i * 4 + 3] = 255;
    }

    const lutPixels = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      lutPixels[i * 4 + 0] = Math.min(255, i + 40);
      lutPixels[i * 4 + 1] = Math.min(255, i + 60);
      lutPixels[i * 4 + 2] = Math.min(255, i + 80);
      lutPixels[i * 4 + 3] = 255;
    }

    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, srcPixels);

    const lut = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, lut);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutPixels);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    gl.viewport(0, 0, 64, 64);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
    gl.uniform1i(gl.getUniformLocation(prog, 'uLut'), 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const out = new Uint8Array(4);
    gl.readPixels(32, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    const renderer = String(gl.getParameter(gl.RENDERER) ?? 'WebGL2');

    gl.deleteBuffer(vbo);
    gl.deleteVertexArray(vao);
    gl.deleteTexture(tex);
    gl.deleteTexture(lut);
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    const [r, g, b, a] = [out[0]!, out[1]!, out[2]!, out[3]!];
    const ok =
      Math.abs(r - 200) <= 3 &&
      Math.abs(g - 156) <= 3 &&
      Math.abs(b - 128) <= 3 &&
      a === 255;
    if (!ok) {
      throw new Error(`readPixels=rgba(${r},${g},${b},${a}), expected ~rgba(200,156,128,255)`);
    }

    return {
      id: 'webgl2_lut',
      label: 'WebGL2 + 256×1 LUT',
      status: 'PASS',
      gating: true,
      durationMs: Math.round(performance.now() - t0),
      detail: `readPixels=rgba(${r},${g},${b},${a}) · ${renderer}`,
    };
  } catch (err) {
    return {
      id: 'webgl2_lut',
      label: 'WebGL2 + 256×1 LUT',
      status: 'FAIL',
      gating: true,
      durationMs: Math.round(performance.now() - t0),
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export function getSpikeEnvironment(resourceRoot: ResourceRootInfo | null): SpikeEnvironmentInfo {
  return {
    platform: getPlatformName(),
    isNative: isNativePlatform(),
    origin: typeof window !== 'undefined' ? window.location.origin : 'unknown',
    resourceRoot,
  };
}
