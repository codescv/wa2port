import type { HttpRequest } from '@wa2port/engine';
import { redactUrl } from './log-redactor.js';

export const LOCAL_CLEARTEXT_HOSTS: ReadonlySet<string> = new Set([
  'localhost',
  '127.0.0.1',
  '10.0.2.2',
]);

export const SENSITIVE_HEADER_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'x-goog-api-key',
  'api-key',
  'x-api-key',
  'cookie',
  'proxy-authorization',
]);

export const DEFAULT_HTTP_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 33_554_432; // 32 MiB
export const MAX_DOWNLOAD_REDIRECTS = 5;

export class HttpPolicyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'HttpPolicyError';
    this.code = code;
  }
}

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates that a URL uses HTTPS, or cleartext HTTP strictly for localhost / 127.0.0.1 / 10.0.2.2.
 * Rejects embedded userInfo credentials, control characters, and non-HTTP(S) schemes.
 */
export function validateHttpUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed || hasControlChars(trimmed)) {
    throw new HttpPolicyError('INVALID_URL', 'URL is empty or contains control characters');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpPolicyError('INVALID_URL', `Malformed URL: ${redactUrl(trimmed)}`);
  }

  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'https:' && proto !== 'http:') {
    throw new HttpPolicyError('UNSUPPORTED_SCHEME', `Unsupported URL scheme: ${proto}`);
  }
  if (parsed.username || parsed.password) {
    throw new HttpPolicyError('USERINFO_FORBIDDEN', 'URLs with embedded credentials are forbidden');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new HttpPolicyError('INVALID_URL', 'URL missing host');
  }
  if (proto === 'http:' && !LOCAL_CLEARTEXT_HOSTS.has(host)) {
    throw new HttpPolicyError(
      'CLEARTEXT_FORBIDDEN',
      `Cleartext HTTP is only allowed for localhost/127.0.0.1/10.0.2.2 (got ${host})`,
    );
  }
  return parsed;
}

export function hasCredentialHeaders(headers?: Readonly<Record<string, string>>): boolean {
  if (!headers) return false;
  for (const [k, v] of Object.entries(headers)) {
    if (!v) continue;
    if (SENSITIVE_HEADER_NAMES.has(k.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Validates an outgoing HttpRequest against WA2Port's uniform security policy:
 * - HTTPS only (cleartext only localhost / 127.0.0.1 / 10.0.2.2)
 * - `followRedirects` defaults to `false`
 * - Hard-forbids following redirects whenever credential headers are present
 * - Rejects CR/LF in header names or values
 */
export function validateHttpRequestPolicy(req: HttpRequest): {
  url: URL;
  followRedirects: boolean;
  timeoutMs: number;
  maxResponseBytes: number;
} {
  const url = validateHttpUrl(req.url);
  if (req.headers) {
    for (const [k, v] of Object.entries(req.headers)) {
      if (!k.trim() || hasControlChars(k) || hasControlChars(v)) {
        throw new HttpPolicyError('INVALID_HEADER', 'Invalid HTTP header name or value');
      }
    }
  }
  const wantsRedirects = req.followRedirects === true;
  if (wantsRedirects && hasCredentialHeaders(req.headers)) {
    throw new HttpPolicyError(
      'REDIRECT_WITH_CREDENTIALS_FORBIDDEN',
      'Following redirects is forbidden when credential headers are present',
    );
  }
  const timeoutMs =
    typeof req.timeoutMs === 'number' && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0
      ? Math.floor(req.timeoutMs)
      : DEFAULT_HTTP_TIMEOUT_MS;
  const maxResponseBytes =
    typeof req.maxResponseBytes === 'number' &&
    Number.isFinite(req.maxResponseBytes) &&
    req.maxResponseBytes > 0
      ? Math.floor(req.maxResponseBytes)
      : DEFAULT_MAX_RESPONSE_BYTES;

  return {
    url,
    followRedirects: wantsRedirects && !hasCredentialHeaders(req.headers),
    timeoutMs,
    maxResponseBytes,
  };
}

/**
 * Validates a redirect hop (`fromUrl -> location`):
 * - Forbidden if credential headers are present
 * - Forbidden if `https:` downgrades to `http:`
 * - Target URL must satisfy `validateHttpUrl`
 */
export function validateRedirectTransition(
  fromUrl: URL,
  locationHeader: string,
  headers?: Readonly<Record<string, string>>,
): URL {
  if (hasCredentialHeaders(headers)) {
    throw new HttpPolicyError(
      'REDIRECT_WITH_CREDENTIALS_FORBIDDEN',
      'Refusing redirect when credential headers are present',
    );
  }
  const trimmed = locationHeader.trim();
  if (!trimmed || hasControlChars(trimmed)) {
    throw new HttpPolicyError('INVALID_REDIRECT', 'Redirect Location header is empty or invalid');
  }
  let resolved: URL;
  try {
    resolved = new URL(trimmed, fromUrl);
  } catch {
    throw new HttpPolicyError('INVALID_REDIRECT', 'Malformed redirect Location URL');
  }
  const next = validateHttpUrl(resolved.toString());
  if (fromUrl.protocol.toLowerCase() === 'https:' && next.protocol.toLowerCase() !== 'https:') {
    throw new HttpPolicyError('HTTPS_DOWNGRADE_FORBIDDEN', 'Refusing HTTPS -> HTTP redirect downgrade');
  }
  return next;
}

export function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}
