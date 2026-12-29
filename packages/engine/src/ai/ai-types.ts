export type AiProviderType = 'gemini-api' | 'vertex-ai' | 'openai-compatible';
export type ProxyAuthStyle = 'x-goog-api-key' | 'bearer' | 'query-key';
export type VertexAuthMode = 'service-account' | 'access-token' | 'express-api-key';

/** Persisted inside settings.json — strictly ZERO secrets (API keys & extraHeaders live in secure store). */
export interface AiProviderConfig {
  readonly providerType: AiProviderType; // default 'gemini-api'
  readonly geminiApiVersion: 'v1beta' | 'v1'; // default 'v1beta'
  readonly customBaseUrl: string; // default ''
  readonly proxyAuthStyle: ProxyAuthStyle; // default 'x-goog-api-key'
  readonly vertexProject: string; // default ''
  readonly vertexLocation: string; // default 'global'
  readonly vertexAuthMode: VertexAuthMode; // default 'service-account'
  readonly model: string; // default 'gemini-3.5-flash-lite'
  readonly temperature: number; // default 0.2
  readonly thinkingBudget: number; // default -1 (-1 dynamic, 0 off, >0 tokens)
  readonly timeoutMs: number; // default 60_000
  readonly cacheEnabled: boolean; // default true
}

export const DEFAULT_AI_PROVIDER_CONFIG: AiProviderConfig = {
  providerType: 'gemini-api',
  geminiApiVersion: 'v1beta',
  customBaseUrl: '',
  proxyAuthStyle: 'x-goog-api-key',
  vertexProject: '',
  vertexLocation: 'global',
  vertexAuthMode: 'service-account',
  model: 'gemini-3.5-flash-lite',
  temperature: 0.2,
  thinkingBudget: -1,
  timeoutMs: 60_000,
  cacheEnabled: true,
};

export interface HttpRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PROPFIND' | 'MKCOL' | 'HEAD';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly followRedirects?: boolean; // default false; forced false when auth/credentials present
  readonly timeoutMs?: number; // default 60_000
  readonly maxResponseBytes?: number; // default 33_554_432 (32 MiB)
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>; // lowercased keys
  readonly bodyBytes: Uint8Array;
  readonly bodyText: string; // lazily UTF-8 decoded
}

export interface HttpTransport {
  send(req: HttpRequest, signal?: AbortSignal): Promise<HttpResponse>;
}
