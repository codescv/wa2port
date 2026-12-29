import type { HttpTransport } from '@wa2port/engine';
import { CANONICAL_SECRET_KEYS } from '../legacy-migration.js';
import { redactSecrets } from '../log-redactor.js';
import { constantTimeEqual, sha256BytesSync } from '../sha256.js';
import {
  DEFAULT_OAUTH_AUTH_ENDPOINT,
  DEFAULT_OAUTH_REVOKE_ENDPOINT,
  DEFAULT_OAUTH_TOKEN_ENDPOINT,
  DRIVE_SCOPE,
  EMPTY_STORED_OAUTH,
  GDriveAuthError,
  encodeBase64,
  type StoredOAuthCredentials,
} from './sync-models.js';

export const GOOGLE_CLIENT_ID_SUFFIX = '.apps.googleusercontent.com';
export const REVERSE_DNS_SCHEME_PREFIX = 'com.googleusercontent.apps.';
export const OAUTH_REDIRECT_PATH = '/oauth2redirect';

const VALID_SCHEME_PREFIX_RE = /^[A-Za-z0-9._-]+$/;
const TOKEN_REFRESH_SKEW_MS = 60_000;

export interface OAuthTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAtMs: number;
  readonly scope: string;
}

export type OAuthCallbackResult =
  | { readonly kind: 'success'; readonly code: string }
  | { readonly kind: 'error'; readonly error: string; readonly errorDescription: string }
  | { readonly kind: 'invalid_state'; readonly receivedState: string | null }
  | { readonly kind: 'missing_code' };

export interface DriveTokenProvider {
  accessToken(staleToken?: string | null): Promise<string>;
  hasValidInMemoryToken?(): boolean;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function deriveRedirectScheme(clientId: string): string {
  const trimmed = clientId.trim();
  if (!trimmed) throw new Error('OAuth Client ID is required');
  if (
    !trimmed.toLowerCase().endsWith(GOOGLE_CLIENT_ID_SUFFIX) ||
    trimmed.length <= GOOGLE_CLIENT_ID_SUFFIX.length
  ) {
    throw new Error(`OAuth Client ID must end with ${GOOGLE_CLIENT_ID_SUFFIX}`);
  }
  const prefix = trimmed.slice(0, trimmed.length - GOOGLE_CLIENT_ID_SUFFIX.length);
  if (!prefix || !VALID_SCHEME_PREFIX_RE.test(prefix)) {
    throw new Error('Invalid Google OAuth Client ID format');
  }
  return `${REVERSE_DNS_SCHEME_PREFIX}${prefix}`;
}

export function deriveRedirectUri(clientId: string): string {
  return `${deriveRedirectScheme(clientId)}:${OAUTH_REDIRECT_PATH}`;
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  throw new Error('Secure random generator unavailable');
}

export function generateCodeVerifier(bytes: Uint8Array = randomBytes(32)): string {
  return base64UrlEncode(bytes);
}

export function computeCodeChallengeS256(verifier: string): string {
  const ascii = new TextEncoder().encode(verifier);
  return base64UrlEncode(sha256BytesSync(ascii));
}

export function generateOAuthState(bytes: Uint8Array = randomBytes(16)): string {
  return base64UrlEncode(bytes);
}

export function parseOAuthRedirectCallback(
  redirectUri: string,
  expectedState: string,
): OAuthCallbackResult {
  const hashIdx = redirectUri.indexOf('#');
  const withoutFragment = hashIdx >= 0 ? redirectUri.slice(0, hashIdx) : redirectUri;
  const qIdx = withoutFragment.indexOf('?');
  const query = qIdx >= 0 ? withoutFragment.slice(qIdx + 1) : '';
  const params = new URLSearchParams(query);

  const gotState = params.get('state');
  if (!gotState || !constantTimeEqual(gotState, expectedState)) {
    return { kind: 'invalid_state', receivedState: gotState };
  }

  const err = params.get('error')?.trim();
  if (err) {
    return {
      kind: 'error',
      error: err,
      errorDescription: params.get('error_description')?.trim() ?? '',
    };
  }

  const code = params.get('code')?.trim();
  if (!code) return { kind: 'missing_code' };
  return { kind: 'success', code };
}

export function buildGoogleAuthUrl(opts: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  authEndpoint?: string;
}): string {
  const base = (opts.authEndpoint ?? DEFAULT_OAUTH_AUTH_ENDPOINT).replace(/\?+$/, '');
  const sep = base.includes('?') ? '&' : '?';
  const params = new URLSearchParams({
    client_id: opts.clientId.trim(),
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: DRIVE_SCOPE,
    code_challenge: opts.codeChallenge,
    code_challenge_method: 'S256',
    state: opts.state,
    access_type: 'offline',
    prompt: 'consent',
  });
  return `${base}${sep}${params.toString()}`;
}

export function parseTokenResponse(rawJson: string, nowMs: number): OAuthTokens {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    throw new Error('OAuth token response is not valid JSON');
  }
  const accessToken = typeof obj.access_token === 'string' ? obj.access_token.trim() : '';
  if (!accessToken) throw new Error('OAuth token response missing access_token');
  const refreshToken = typeof obj.refresh_token === 'string' ? obj.refresh_token : '';
  const rawExpires = typeof obj.expires_in === 'number' ? obj.expires_in : Number(obj.expires_in ?? 3600);
  const expiresIn = Number.isFinite(rawExpires) ? Math.max(60, Math.trunc(rawExpires)) : 3600;
  const scope = typeof obj.scope === 'string' && obj.scope ? obj.scope : DRIVE_SCOPE;
  return {
    accessToken,
    refreshToken,
    expiresAtMs: nowMs + expiresIn * 1000,
    scope,
  };
}

export interface NativeOAuthStorage {
  secureGet(key: string): Promise<string | null>;
  secureSet(key: string, value: string): Promise<void>;
  openAuthSession(url: string, callbackScheme: string): Promise<{ callbackUrl: string }>;
}

/**
 * Native Android / iOS Google OAuth 2.0 PKCE (`S256`) manager backed by `Wa2Native.authSession`
 * and Keystore/Keychain `secureGet`/`secureSet`.
 */
export class NativeGoogleOAuthManager implements DriveTokenProvider {
  private readonly storage: NativeOAuthStorage;
  private readonly http: HttpTransport;
  private readonly defaultClientId: string;
  private readonly authEndpoint: string;
  private readonly tokenEndpoint: string;
  private readonly revokeEndpoint: string;
  private readonly nowMs: () => number;

  constructor(opts: {
    storage: NativeOAuthStorage;
    http: HttpTransport;
    defaultClientId: string;
    authEndpoint?: string;
    tokenEndpoint?: string;
    revokeEndpoint?: string;
    nowMs?: () => number;
  }) {
    this.storage = opts.storage;
    this.http = opts.http;
    this.defaultClientId = opts.defaultClientId;
    this.authEndpoint = opts.authEndpoint ?? DEFAULT_OAUTH_AUTH_ENDPOINT;
    this.tokenEndpoint = opts.tokenEndpoint ?? DEFAULT_OAUTH_TOKEN_ENDPOINT;
    this.revokeEndpoint = opts.revokeEndpoint ?? DEFAULT_OAUTH_REVOKE_ENDPOINT;
    this.nowMs = opts.nowMs ?? Date.now;
  }

  async loadCredentials(): Promise<StoredOAuthCredentials> {
    const raw = await this.storage.secureGet(CANONICAL_SECRET_KEYS.syncOAuthCredentialsJson);
    if (!raw) {
      return { ...EMPTY_STORED_OAUTH, clientId: this.defaultClientId };
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredOAuthCredentials>;
      return {
        ...EMPTY_STORED_OAUTH,
        ...parsed,
        clientId: parsed.clientId || this.defaultClientId,
        webDav: { ...EMPTY_STORED_OAUTH.webDav, ...(parsed.webDav ?? {}) },
      };
    } catch {
      return { ...EMPTY_STORED_OAUTH, clientId: this.defaultClientId };
    }
  }

  async saveCredentials(creds: StoredOAuthCredentials): Promise<void> {
    await this.storage.secureSet(
      CANONICAL_SECRET_KEYS.syncOAuthCredentialsJson,
      JSON.stringify(creds),
    );
  }

  async signIn(clientIdOverride?: string): Promise<StoredOAuthCredentials> {
    const existing = await this.loadCredentials();
    const clientId = (clientIdOverride?.trim() || existing.clientId || this.defaultClientId).trim();
    const scheme = deriveRedirectScheme(clientId);
    const redirectUri = `${scheme}:${OAUTH_REDIRECT_PATH}`;
    const verifier = generateCodeVerifier();
    const challenge = computeCodeChallengeS256(verifier);
    const state = generateOAuthState();

    const authUrl = buildGoogleAuthUrl({
      clientId,
      redirectUri,
      codeChallenge: challenge,
      state,
      authEndpoint: this.authEndpoint,
    });

    const { callbackUrl } = await this.storage.openAuthSession(authUrl, scheme);
    const parsed = parseOAuthRedirectCallback(callbackUrl, state);
    if (parsed.kind === 'invalid_state') {
      throw new GDriveAuthError('Google sign-in state mismatch — please try again', true);
    }
    if (parsed.kind === 'missing_code') {
      throw new GDriveAuthError('Google sign-in did not return an authorization code', true);
    }
    if (parsed.kind === 'error') {
      const msg =
        parsed.error === 'access_denied'
          ? 'Google sign-in was denied'
          : `Google sign-in failed (${redactSecrets(`${parsed.error}: ${parsed.errorDescription}`)})`;
      throw new GDriveAuthError(msg, true);
    }

    const tokens = await this.exchangeCode(clientId, parsed.code, redirectUri, verifier);
    const updated: StoredOAuthCredentials = {
      ...existing,
      clientId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || existing.refreshToken,
      expiresAtMs: tokens.expiresAtMs,
    };
    await this.saveCredentials(updated);
    return updated;
  }

  async accessToken(staleToken?: string | null): Promise<string> {
    const creds = await this.loadCredentials();
    const now = this.nowMs();
    if (
      creds.accessToken &&
      creds.accessToken !== staleToken &&
      creds.expiresAtMs > now + TOKEN_REFRESH_SKEW_MS
    ) {
      return creds.accessToken;
    }
    if (!creds.refreshToken) {
      throw new GDriveAuthError('Google Drive sign-in expired — sign in again', true);
    }
    const clientId = (creds.clientId || this.defaultClientId).trim();
    const form = new URLSearchParams({
      client_id: clientId,
      refresh_token: creds.refreshToken,
      grant_type: 'refresh_token',
    });
    if (creds.clientSecret) {
      form.set('client_secret', creds.clientSecret);
    }
    const resp = await this.http.send({
      method: 'POST',
      url: this.tokenEndpoint,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'application/json',
      },
      body: form.toString(),
      followRedirects: false,
      timeoutMs: 15_000,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new GDriveAuthError(
        `OAuth token refresh failed (HTTP ${resp.status})`,
        resp.status === 400 || resp.status === 401,
      );
    }
    const tokens = parseTokenResponse(resp.bodyText, this.nowMs());
    const updated: StoredOAuthCredentials = {
      ...creds,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || creds.refreshToken,
      expiresAtMs: tokens.expiresAtMs,
    };
    await this.saveCredentials(updated);
    return updated.accessToken;
  }

  async signOut(): Promise<void> {
    const creds = await this.loadCredentials();
    const tokenToRevoke = creds.refreshToken || creds.accessToken;
    if (tokenToRevoke) {
      await this.http
        .send({
          method: 'POST',
          url: this.revokeEndpoint,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
          body: new URLSearchParams({ token: tokenToRevoke }).toString(),
          followRedirects: false,
          timeoutMs: 10_000,
        })
        .catch(() => {});
    }
    await this.saveCredentials({
      ...creds,
      accessToken: '',
      refreshToken: '',
      expiresAtMs: 0,
      accountEmail: '',
      accountName: '',
    });
  }

  private async exchangeCode(
    clientId: string,
    code: string,
    redirectUri: string,
    codeVerifier: string,
  ): Promise<OAuthTokens> {
    const form = new URLSearchParams({
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    });
    const resp = await this.http.send({
      method: 'POST',
      url: this.tokenEndpoint,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'application/json',
      },
      body: form.toString(),
      followRedirects: false,
      timeoutMs: 15_000,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new GDriveAuthError(
        `OAuth token exchange failed (HTTP ${resp.status})`,
        true,
      );
    }
    return parseTokenResponse(resp.bodyText, this.nowMs());
  }
}

export interface GisTokenResponse {
  readonly access_token?: string;
  readonly expires_in?: number | string;
  readonly error?: string;
  readonly error_description?: string;
}

export interface GisTokenClient {
  requestAccessToken(overrideConfig?: { prompt?: string }): void;
}

export interface GisOAuth2Namespace {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (response: GisTokenResponse) => void;
    error_callback?: (err: { type?: string; message?: string }) => void;
  }): GisTokenClient;
  revoke?(token: string, done?: () => void): void;
}

export type WebGisStatus = 'signed-out' | 'signed-in' | 'needs-signin';

/**
 * Web Google Identity Services (GIS) Token Client.
 *
 * Security invariants (§(d.4)):
 * - Access tokens live **STRICTLY IN MEMORY ONLY** (never written to OPFS, IndexedDB, localStorage, or sessionStorage).
 * - On expiry, attempts ONE silent re-request (`prompt: ''`); if silent refresh fails, clears the
 *   in-memory token and transitions state to `'needs-signin'` ("Sign in again").
 * - Auto-sync checks `hasValidInMemoryToken()` and only runs while a valid in-memory token exists.
 */
export class WebGisOAuthManager implements DriveTokenProvider {
  private accessTokenValue: string | null = null;
  private expiresAtMs = 0;
  private status: WebGisStatus = 'signed-out';
  private readonly getClientId: () => string;
  private readonly resolveGis: () => Promise<GisOAuth2Namespace>;
  private readonly nowMs: () => number;
  private readonly listeners = new Set<(status: WebGisStatus) => void>();

  constructor(opts: {
    getClientId: () => string;
    resolveGis?: () => Promise<GisOAuth2Namespace>;
    nowMs?: () => number;
  }) {
    this.getClientId = opts.getClientId;
    this.resolveGis = opts.resolveGis ?? defaultResolveBrowserGis;
    this.nowMs = opts.nowMs ?? Date.now;
  }

  getStatus(): WebGisStatus {
    return this.status;
  }

  onStatusChange(cb: (status: WebGisStatus) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  hasValidInMemoryToken(): boolean {
    return (
      this.accessTokenValue !== null &&
      this.accessTokenValue.length > 0 &&
      this.expiresAtMs > this.nowMs() + TOKEN_REFRESH_SKEW_MS
    );
  }

  async signInInteractive(): Promise<string> {
    const token = await this.requestToken('consent');
    return token;
  }

  async accessToken(staleToken?: string | null): Promise<string> {
    if (
      this.accessTokenValue &&
      this.accessTokenValue !== staleToken &&
      this.expiresAtMs > this.nowMs() + TOKEN_REFRESH_SKEW_MS
    ) {
      return this.accessTokenValue;
    }

    // Attempt silent re-request (`prompt: ''`) on expiry before transitioning to "Sign in again".
    try {
      return await this.requestToken('');
    } catch {
      this.accessTokenValue = null;
      this.expiresAtMs = 0;
      this.setStatus('needs-signin');
      throw new GDriveAuthError('Google Drive session expired — sign in again', true);
    }
  }

  async signOut(): Promise<void> {
    const tok = this.accessTokenValue;
    this.accessTokenValue = null;
    this.expiresAtMs = 0;
    this.setStatus('signed-out');
    if (tok) {
      try {
        const gis = await this.resolveGis();
        gis.revoke?.(tok);
      } catch {
        // Non-fatal.
      }
    }
  }

  private async requestToken(prompt: '' | 'consent'): Promise<string> {
    const clientId = this.getClientId().trim();
    if (!clientId) {
      throw new GDriveAuthError(
        'Web Google OAuth Client ID is not configured (must belong to Cloud project 304560912778)',
        true,
      );
    }
    const gis = await this.resolveGis();
    return new Promise<string>((resolve, reject) => {
      const client = gis.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            reject(
              new GDriveAuthError(
                redactSecrets(resp.error_description || resp.error || 'GIS token request failed'),
                true,
              ),
            );
            return;
          }
          const rawExp = Number(resp.expires_in ?? 3600);
          const expiresIn = Number.isFinite(rawExp) ? Math.max(60, Math.trunc(rawExp)) : 3600;
          this.accessTokenValue = resp.access_token;
          this.expiresAtMs = this.nowMs() + expiresIn * 1000;
          this.setStatus('signed-in');
          resolve(resp.access_token);
        },
        error_callback: (err) => {
          reject(new GDriveAuthError(redactSecrets(err.message || err.type || 'GIS error'), true));
        },
      });
      client.requestAccessToken({ prompt });
    });
  }

  private setStatus(next: WebGisStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const cb of this.listeners) cb(next);
  }
}

async function defaultResolveBrowserGis(): Promise<GisOAuth2Namespace> {
  const g = (globalThis as { google?: { accounts?: { oauth2?: GisOAuth2Namespace } } }).google;
  if (g?.accounts?.oauth2) return g.accounts.oauth2;
  if (typeof document === 'undefined') {
    throw new GDriveAuthError('Google Identity Services script is only available in browser contexts', true);
  }
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load Google GIS script')), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Google GIS script'));
    document.head.appendChild(script);
  });
  const loaded = (globalThis as { google?: { accounts?: { oauth2?: GisOAuth2Namespace } } }).google;
  if (!loaded?.accounts?.oauth2) {
    throw new GDriveAuthError('Google Identity Services failed to initialize', true);
  }
  return loaded.accounts.oauth2;
}
