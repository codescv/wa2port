import { AiException } from './ai-model.js';
import { AiEndpoints } from './ai-endpoints.js';
import { ExplainCache } from './explain-cache.js';
import type { HttpTransport } from './ai-types.js';
import { Wa2I18n } from '../i18n/strings.js';
import { J, JsonObject, JsonPrimitive, contentOrNull, parseJson, type JsonElement } from '../util/json.js';
import { base64Decode, base64UrlEncode } from '../util/base64.js';
import { isBlank, utf8Encode } from '../util/kt.js';

/** Parsed Google service-account key. */
export interface ServiceAccountKey {
  readonly clientEmail: string;
  readonly privateKeyPem: string;
  readonly tokenUri: string;
  readonly projectId: string | null;
  readonly privateKeyId: string | null;
}

/** RS256 signer over PKCS#8 DER (WebCrypto by default; injectable for tests / native). */
export type Rs256Signer = (pkcs8Der: Uint8Array, data: Uint8Array) => Promise<Uint8Array>;

interface SubtleLike {
  importKey(format: 'pkcs8', key: Uint8Array, algorithm: unknown, extractable: boolean, usages: string[]): Promise<unknown>;
  sign(algorithm: unknown, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}

/** Default signer: WebCrypto `RSASSA-PKCS1-v1_5` / SHA-256 (available in browsers, WebViews and Node). */
export const webCryptoRs256: Rs256Signer = async (der, data) => {
  const subtle = (globalThis as unknown as { crypto?: { subtle?: SubtleLike } }).crypto?.subtle;
  if (!subtle) throw new Error('WebCrypto subtle API unavailable');
  const key = await subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, key, data));
};

function str(o: JsonObject, k: string): string | null {
  const v = contentOrNull(o.get(k) instanceof JsonPrimitive ? o.get(k) : undefined);
  return v !== null && !isBlank(v) ? v : null;
}

const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const CLOCK_SKEW_SECONDS = 30;
const signingInputOf = (k: ServiceAccountKey, n: number, s: string): string => ServiceAccountJwt.signingInput(k, n, s);
const pemToDerOf = (p: string): Uint8Array => ServiceAccountJwt.pemToDer(p);

interface ServiceAccountJwtApi {
  readonly CLOUD_PLATFORM_SCOPE: string;
  readonly DEFAULT_TOKEN_URI: string;
  readonly CLOCK_SKEW_SECONDS: number;
  parse(json: string): ServiceAccountKey;
  pemToDer(pem: string): Uint8Array;
  base64Url(bytes: Uint8Array): string;
  signingInput(key: ServiceAccountKey, nowMs: number, scope?: string): string;
  signJwt(key: ServiceAccountKey, nowMs: number, scope?: string, signer?: Rs256Signer): Promise<string>;
}

/** RS256 JWT signing for the OAuth2 JWT-bearer flow (port of `ServiceAccountJwt.kt`). */
export const ServiceAccountJwt: ServiceAccountJwtApi = {
  CLOUD_PLATFORM_SCOPE,
  DEFAULT_TOKEN_URI,
  /** Seconds subtracted from `iat` to absorb device clock skew. */
  CLOCK_SKEW_SECONDS,

  /** Parses a service-account JSON key; AUTH with a clear reason when unusable. */
  parse(json: string): ServiceAccountKey {
    let root: JsonElement | null = null;
    try {
      root = parseJson(json.trim(), true);
    } catch {
      root = null;
    }
    if (!(root instanceof JsonObject)) throw new AiException('AUTH', Wa2I18n.s.errSaNotValidJson);
    const type = str(root, 'type');
    if (type !== null && type !== 'service_account') throw new AiException('AUTH', Wa2I18n.s.errSaWrongType(type));
    const email = str(root, 'client_email');
    if (email === null) throw new AiException('AUTH', Wa2I18n.s.errSaMissingEmail);
    const pk = str(root, 'private_key');
    if (pk === null) throw new AiException('AUTH', Wa2I18n.s.errSaMissingPrivateKey);
    if (!pk.includes('PRIVATE KEY')) throw new AiException('AUTH', Wa2I18n.s.errSaNotPem);
    const tokenUri = str(root, 'token_uri')?.trim() || DEFAULT_TOKEN_URI;
    // The signed assertion is posted to token_uri: never send it over cleartext / odd schemes.
    if (!/^https:\/\/[^/?#\s@]+(?:[/?#]|$)/i.test(tokenUri)) throw new AiException('AUTH', Wa2I18n.s.errSaTokenUriNotHttps);
    return {
      clientEmail: email,
      privateKeyPem: pk,
      tokenUri,
      projectId: str(root, 'project_id'),
      privateKeyId: str(root, 'private_key_id'),
    };
  },

  /** PKCS#8 PEM → DER. Handles literal `\n` escapes and whitespace; PKCS#1 is rejected. */
  pemToDer(pem: string): Uint8Array {
    const text = pem.split('\\n').join('\n');
    if (text.includes('BEGIN RSA PRIVATE KEY')) throw new AiException('AUTH', Wa2I18n.s.errSaPkcs1NotSupported);
    const body = text
      .replace(/-----BEGIN [^-]+-----/g, '')
      .replace(/-----END [^-]+-----/g, '')
      .replace(/[\s\u001c-\u001f]/g, '');
    try {
      return base64Decode(body);
    } catch (e) {
      throw new AiException('AUTH', Wa2I18n.s.errSaBadBase64Pem, e);
    }
  },

  base64Url(bytes: Uint8Array): string {
    return base64UrlEncode(bytes);
  },

  /** Unsigned `header.payload` (header `{alg, typ[, kid]}`, payload `{iss, scope, aud, iat, exp}`). */
  signingInput(key: ServiceAccountKey, nowMs: number, scope: string = CLOUD_PLATFORM_SCOPE): string {
    const iat = Math.trunc(nowMs / 1000) - CLOCK_SKEW_SECONDS;
    const header: Array<[string, JsonElement]> = [['alg', J.str('RS256')], ['typ', J.str('JWT')]];
    if (key.privateKeyId !== null) header.push(['kid', J.str(key.privateKeyId)]);
    const payload = J.obj([
      ['iss', J.str(key.clientEmail)],
      ['scope', J.str(scope)],
      ['aud', J.str(key.tokenUri)],
      ['iat', J.int(iat)],
      ['exp', J.int(iat + 3600)],
    ]);
    return `${base64UrlEncode(utf8Encode(J.obj(header).toString()))}.${base64UrlEncode(utf8Encode(payload.toString()))}`;
  },

  /** Builds and signs the RS256 assertion. */
  async signJwt(key: ServiceAccountKey, nowMs: number, scope: string = CLOUD_PLATFORM_SCOPE, signer: Rs256Signer = webCryptoRs256): Promise<string> {
    const input = signingInputOf(key, nowMs, scope);
    const der = pemToDerOf(key.privateKeyPem);
    let sig: Uint8Array;
    try {
      sig = await signer(der, utf8Encode(input));
    } catch (e) {
      if (e instanceof AiException) throw e;
      throw new AiException('AUTH', Wa2I18n.s.errSaCannotImportKey(e instanceof Error ? e.message : String(e)), e);
    }
    return `${input}.${base64UrlEncode(sig)}`;
  },
};

/** `URLEncoder.encode(v, "UTF-8")` (form encoding: space → `+`). */
export function formEncode(v: string): string {
  return encodeURIComponent(v)
    .replace(/[!'()~]/g, (c) => (c === '~' ? '%7E' : `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .replace(/%20/g, '+');
}

/**
 * Cached OAuth2 access-token provider for a service-account key (tokens reused until 60 s before
 * expiry). Failures: non-2xx / non-JSON / no `access_token` → AUTH (clock hint on `invalid_grant`),
 * transport errors → NETWORK (proxy hint when [viaProxy]).
 */
export class ServiceAccountTokenProvider {
  static readonly REFRESH_SKEW_MS = 60_000;
  private readonly key: ServiceAccountKey;
  readonly keyFingerprint: string;
  private cached: { token: string; exp: number } | null = null;
  private inflight: Promise<string> | null = null;

  constructor(
    json: string,
    private readonly transport: HttpTransport,
    private readonly now: () => number = Date.now,
    private readonly viaProxy = false,
    private readonly timeoutMs = 30_000,
    private readonly signer: Rs256Signer = webCryptoRs256,
  ) {
    this.key = ServiceAccountJwt.parse(json);
    this.keyFingerprint = ExplainCache.sha256Hex(json.trim()).slice(0, 16);
  }

  token(signal?: AbortSignal): Promise<string> {
    const c = this.cached;
    if (c && this.now() < c.exp - ServiceAccountTokenProvider.REFRESH_SKEW_MS) return Promise.resolve(c.token);
    if (!this.inflight) {
      this.inflight = this.fetch(signal).finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async fetch(signal?: AbortSignal): Promise<string> {
    const issuedAt = this.now();
    const assertion = await ServiceAccountJwt.signJwt(this.key, issuedAt, ServiceAccountJwt.CLOUD_PLATFORM_SCOPE, this.signer);
    const body = `grant_type=${formEncode('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${formEncode(assertion)}`;
    let res;
    try {
      res = await this.transport.send(
        { method: 'POST', url: this.key.tokenUri, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, timeoutMs: this.timeoutMs },
        signal,
      );
    } catch (e) {
      if (signal?.aborted) throw new AiException('CANCELLED', Wa2I18n.s.errCancelled, e);
      const hint = this.viaProxy ? Wa2I18n.s.errSaProxyHint : '';
      throw new AiException('NETWORK', Wa2I18n.s.errSaTokenEndpointUnreachable(AiEndpoints.hostOf(this.key.tokenUri), e instanceof Error ? e.message : String(e), hint), e);
    }
    if (res.status < 200 || res.status > 299) {
      const skew = /invalid_grant|Invalid JWT/i.test(res.bodyText) ? Wa2I18n.s.errSaCheckClockHint : '';
      throw new AiException('AUTH', Wa2I18n.s.errSaTokenExchangeFailed(res.status, res.bodyText.slice(0, 200), skew), undefined, res.status);
    }
    let obj: JsonElement | null = null;
    try {
      obj = parseJson(res.bodyText, true);
    } catch {
      obj = null;
    }
    if (!(obj instanceof JsonObject)) throw new AiException('AUTH', Wa2I18n.s.errSaTokenNonJson);
    const tok = obj.get('access_token');
    const token = tok instanceof JsonPrimitive && !tok.isNull && !isBlank(tok.content) ? tok.content : null;
    if (token === null) throw new AiException('AUTH', Wa2I18n.s.errSaTokenMissingAccessToken);
    const ex = obj.get('expires_in');
    const exN = ex instanceof JsonPrimitive && /^[+-]?\d+$/.test(ex.content) ? Number(ex.content) : NaN;
    const expiresIn = Number.isFinite(exN) && exN > 0 ? exN : 3600;
    this.cached = { token, exp: issuedAt + expiresIn * 1000 };
    return token;
  }
}
