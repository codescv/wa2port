import type { HttpRequest, HttpResponse, HttpTransport } from '@wa2port/engine';
import {
  MAX_DOWNLOAD_REDIRECTS,
  isRedirectStatus,
  validateHttpRequestPolicy,
  validateRedirectTransition,
} from '../http-policy.js';
import { redactSecrets } from '../log-redactor.js';
import type { FetchLike } from '../capacitor/cap-resource-source.js';

/**
 * Browser `fetch()` `HttpTransport` enforcing `http-policy.ts`:
 * - HTTPS only (cleartext only localhost / 127.0.0.1 / 10.0.2.2)
 * - Manual redirect control (never follows redirects when `followRedirects=false` or credentials present)
 * - Streaming `maxResponseBytes` cap
 * - Zero header/body logging
 */
export function createWebHttpTransport(
  fetchImpl: FetchLike = (input, init) => globalThis.fetch(input, init),
): HttpTransport {
  const dec = new TextDecoder();

  return {
    async send(req: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
      const policy = validateHttpRequestPolicy(req);
      let currentUrl = policy.url;

      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) throw new DOMException('Request aborted', 'AbortError');
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const timer = setTimeout(() => controller.abort(), policy.timeoutMs);

      try {
        for (let hop = 0; ; hop++) {
          let bodyInit: BodyInit | undefined;
          if (req.body !== undefined) {
            if (typeof req.body === 'string') {
              bodyInit = req.body;
            } else {
              const copy = new Uint8Array(req.body.byteLength);
              copy.set(req.body);
              bodyInit = copy.buffer;
            }
          }
          const resp = await fetchImpl(currentUrl.toString(), {
            method: req.method,
            ...(req.headers ? { headers: { ...req.headers } } : {}),
            ...(bodyInit !== undefined ? { body: bodyInit } : {}),
            redirect: 'manual',
            signal: controller.signal,
          });

          if (resp.type === 'opaqueredirect') {
            if (!policy.followRedirects) {
              return {
                status: 302,
                headers: {},
                bodyBytes: new Uint8Array(0),
                bodyText: '',
              };
            }
            throw new Error(
              'Opaque redirect cannot be validated in browser fetch; use a direct HTTPS URL without redirects',
            );
          }

          if (isRedirectStatus(resp.status)) {
            if (!policy.followRedirects) {
              return await buildResponse(resp, policy.maxResponseBytes, dec);
            }
            if (hop >= MAX_DOWNLOAD_REDIRECTS) {
              throw new Error(`Too many redirects (>${MAX_DOWNLOAD_REDIRECTS})`);
            }
            const location = resp.headers.get('location') ?? '';
            currentUrl = validateRedirectTransition(currentUrl, location, req.headers);
            continue;
          }

          return await buildResponse(resp, policy.maxResponseBytes, dec);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        throw new Error(redactSecrets(err instanceof Error ? err.message : String(err)));
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

async function buildResponse(
  resp: Response,
  maxResponseBytes: number,
  dec: TextDecoder,
): Promise<HttpResponse> {
  const headers: Record<string, string> = {};
  resp.headers.forEach((val, key) => {
    headers[key.toLowerCase()] = val;
  });

  const bodyBytes = await readBoundedBody(resp, maxResponseBytes);
  let cachedText: string | null = null;
  return {
    status: resp.status,
    headers,
    bodyBytes,
    get bodyText(): string {
      if (cachedText === null) cachedText = dec.decode(bodyBytes);
      return cachedText;
    },
  };
}

async function readBoundedBody(resp: Response, maxBytes: number): Promise<Uint8Array> {
  if (!resp.body) {
    const ab = await resp.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`HTTP response exceeded maxResponseBytes (${maxBytes})`);
    }
    return new Uint8Array(ab);
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`HTTP response exceeded maxResponseBytes (${maxBytes})`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
