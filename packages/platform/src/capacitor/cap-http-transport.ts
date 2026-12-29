import type { HttpRequest, HttpResponse, HttpTransport } from '@wa2port/engine';
import type { Wa2NativePlugin } from '../contracts.js';
import { validateHttpRequestPolicy } from '../http-policy.js';
import { redactSecrets } from '../log-redactor.js';
import { decodeBase64Flexible, encodeBase64 } from '../sync/sync-models.js';

/**
 * Native HTTP transport wrapping `Wa2Native.httpRequest` (OkHttp on Android, URLSession delegate on iOS).
 * Replaces `CapacitorHttp` completely, enforces `http-policy.ts`, and never logs headers or bodies.
 */
export function createCapacitorHttpTransport(native: Pick<Wa2NativePlugin, 'httpRequest'>): HttpTransport {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  return {
    async send(req: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
      if (signal?.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }
      const policy = validateHttpRequestPolicy(req);

      let bodyBase64: string | undefined;
      if (req.body !== undefined) {
        const bytes = typeof req.body === 'string' ? enc.encode(req.body) : req.body;
        bodyBase64 = encodeBase64(bytes);
      }

      const headers: Record<string, string> = {};
      if (req.headers) {
        for (const [k, v] of Object.entries(req.headers)) {
          headers[k] = v;
        }
      }

      let onAbort: (() => void) | null = null;
      const abortPromise = signal
        ? new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(new DOMException('Request aborted', 'AbortError'));
            signal.addEventListener('abort', onAbort, { once: true });
          })
        : null;

      const nativeCall = native.httpRequest({
        method: req.method,
        url: policy.url.toString(),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(bodyBase64 !== undefined ? { bodyBase64 } : {}),
        followRedirects: policy.followRedirects,
        timeoutMs: policy.timeoutMs,
        maxResponseBytes: policy.maxResponseBytes,
      });

      let rawResp: { status: number; headers: Record<string, string>; bodyBase64: string };
      try {
        rawResp = abortPromise ? await Promise.race([nativeCall, abortPromise]) : await nativeCall;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        throw new Error(redactSecrets(err instanceof Error ? err.message : String(err)));
      } finally {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
      }

      const lowerHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawResp.headers ?? {})) {
        lowerHeaders[k.toLowerCase()] = v;
      }

      const bodyBytes = rawResp.bodyBase64 ? decodeBase64Flexible(rawResp.bodyBase64) : new Uint8Array(0);
      if (bodyBytes.byteLength > policy.maxResponseBytes) {
        throw new Error(`HTTP response exceeded maxResponseBytes (${policy.maxResponseBytes})`);
      }

      let cachedText: string | null = null;
      return {
        status: rawResp.status,
        headers: lowerHeaders,
        bodyBytes,
        get bodyText(): string {
          if (cachedText === null) cachedText = dec.decode(bodyBytes);
          return cachedText;
        },
      };
    },
  };
}
