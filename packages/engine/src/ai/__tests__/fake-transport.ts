/**
 * Recording [HttpTransport] that replays canned responses (or throws) in order (port of
 * `FakeTransport.kt`). Canned entries: `string` → HTTP 200 with that body, `{ status, body }` →
 * that response, `Error` → thrown.
 */
import type { HttpRequest, HttpResponse, HttpTransport } from '../ai-types.js';
import { J } from '../../util/json.js';
import { utf8Decode, utf8Encode } from '../../util/kt.js';

export interface FakeCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly timeoutMs: number;
}

export type Canned = string | { readonly status: number; readonly body: string } | Error;

export function response(status: number, body: string, headers: Record<string, string> = {}): HttpResponse {
  const bytes = utf8Encode(body);
  return { status, headers, bodyBytes: bytes, bodyText: body };
}

export class FakeTransport implements HttpTransport {
  readonly calls: FakeCall[] = [];
  readonly queue: Canned[];
  /** Used when the queue is empty. */
  fallback: Canned = { status: 500, body: 'no canned response' };
  /** Invoked before answering (e.g. to abort mid-flight). */
  onPost: ((call: FakeCall, signal?: AbortSignal) => void) | null = null;

  constructor(...responses: Canned[]) {
    this.queue = [...responses];
  }

  async send(req: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
    const body = req.body === undefined ? '' : typeof req.body === 'string' ? req.body : utf8Decode(req.body);
    const call: FakeCall = { method: req.method, url: req.url, headers: { ...(req.headers ?? {}) }, body, timeoutMs: req.timeoutMs ?? 60_000 };
    this.calls.push(call);
    this.onPost?.(call, signal);
    if (signal?.aborted) throw new Error('Socket closed');
    const r = this.queue.length > 0 ? this.queue.shift()! : this.fallback;
    if (r instanceof Error) throw r;
    if (typeof r === 'string') return response(200, r);
    return response(r.status, r.body);
  }

  /** Minimal `generateContent` success body whose candidate text is [text]. */
  static geminiBody(text: string, finishReason = 'STOP', modelVersion: string | null = null): string {
    const escaped = J.str(text).toString();
    const mv = modelVersion !== null ? `,"modelVersion":"${modelVersion}"` : '';
    return (
      `{"candidates":[{"content":{"role":"model","parts":[{"text":${escaped}}]},"finishReason":"${finishReason}"}],` +
      `"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5,"thoughtsTokenCount":2}${mv}}`
    );
  }
}
