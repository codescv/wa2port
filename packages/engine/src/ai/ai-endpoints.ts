import type { AiProviderConfig, AiProviderType, ProxyAuthStyle, VertexAuthMode } from './ai-types.js';
import { DEFAULT_AI_PROVIDER_CONFIG } from './ai-types.js';
import { Wa2I18n, type Wa2Strings } from '../i18n/strings.js';
import { formatJavaFloat } from '../script/value.js';
import { utf8Encode } from '../util/kt.js';
import { sha256Hex } from '../util/sha256.js';

/** Secrets that live in the platform secure store (never in `settings.json`). */
export interface AiSecrets {
  readonly geminiApiKey: string;
  /** Advanced: one `Name: value` per line, `{apiKey}` placeholder allowed. */
  readonly extraHeaders: string;
  readonly vertexServiceAccountJson: string;
  readonly vertexAccessToken: string;
  readonly vertexApiKey: string;
  readonly openaiApiKey: string;
}

export const EMPTY_AI_SECRETS: AiSecrets = {
  geminiApiKey: '',
  extraHeaders: '',
  vertexServiceAccountJson: '',
  vertexAccessToken: '',
  vertexApiKey: '',
  openaiApiKey: '',
};

/**
 * Runtime AI provider settings = persisted secret-free [AiProviderConfig] + secure-store [AiSecrets]
 * (port of `AiProviderSettings.kt` plus the iOS `openai-compatible` provider).
 */
export interface AiProviderSettings extends AiProviderConfig, AiSecrets {}

export const DEFAULT_AI_PROVIDER_SETTINGS: AiProviderSettings = { ...DEFAULT_AI_PROVIDER_CONFIG, ...EMPTY_AI_SECRETS };

export const PROVIDER_GEMINI_API: AiProviderType = 'gemini-api';
export const PROVIDER_VERTEX_AI: AiProviderType = 'vertex-ai';
export const PROVIDER_OPENAI_COMPATIBLE: AiProviderType = 'openai-compatible';
export const AUTH_STYLE_HEADER: ProxyAuthStyle = 'x-goog-api-key';
export const AUTH_STYLE_BEARER: ProxyAuthStyle = 'bearer';
export const AUTH_STYLE_QUERY: ProxyAuthStyle = 'query-key';
export const VERTEX_AUTH_SERVICE_ACCOUNT: VertexAuthMode = 'service-account';
export const VERTEX_AUTH_ACCESS_TOKEN: VertexAuthMode = 'access-token';
export const VERTEX_AUTH_EXPRESS: VertexAuthMode = 'express-api-key';
export const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const MODEL_PRESETS: readonly string[] = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
export const VERTEX_LOCATION_PRESETS: readonly string[] = ['global', 'us-central1', 'asia-northeast1', 'europe-west1'];
export const API_VERSIONS: readonly string[] = ['v1beta', 'v1'];

const RETIRED_GEMINI_MODEL = /^gemini-(?:1\.[05]|2\.[05])(?:$|[-.].*)/i;

/**
 * SHA-256 (hex, UTF-8) of the legacy Android hard-coded `vertexProject` default. v2 defaults to
 * `""`; a persisted value matching this digest is reset during migration. The literal itself is
 * intentionally never embedded.
 */
export const LEGACY_VERTEX_PROJECT_SHA256 = '669f0876c372d3cb4896bc947fe6fb2f5ad67ceb6aa01327d29d4b233b92ab67';

/** True when [vertexProject] equals the legacy hard-coded default (compared by SHA-256 only). */
export function isLegacyVertexProjectDefault(vertexProject: string | null | undefined): boolean {
  if (vertexProject == null || vertexProject.length === 0) return false;
  return sha256Hex(utf8Encode(vertexProject)) === LEGACY_VERTEX_PROJECT_SHA256;
}

/** Returns [cfg] with a legacy-default `vertexProject` reset to `""` (other values untouched). */
export function resetLegacyVertexProject<T extends { readonly vertexProject: string }>(cfg: T): { value: T; reset: boolean } {
  if (!isLegacyVertexProjectDefault(cfg.vertexProject)) return { value: cfg, reset: false };
  return { value: { ...cfg, vertexProject: '' }, reset: true };
}

export const AiSettings = {
  isVertex: (s: AiProviderConfig) => s.providerType === PROVIDER_VERTEX_AI,
  isOpenAi: (s: AiProviderConfig) => s.providerType === PROVIDER_OPENAI_COMPATIBLE,

  /** Breakdown / connection test thinking budget: default −1 → 0; explicit budgets kept. */
  explainThinkingBudget: (s: AiProviderConfig) => (s.thinkingBudget < 0 ? 0 : s.thinkingBudget),

  isConfigured: (s: AiProviderSettings) => AiSettings.validationError(s) === null,

  /** Localized reason why the settings are incomplete, or null when usable. */
  validationError(s: AiProviderSettings, strings: Wa2Strings = Wa2I18n.s): string | null {
    if (AiEndpoints.sanitizeModel(s.model).length === 0) return strings.errAiModelEmpty;
    const hasBase = AiEndpoints.normalizeBaseUrl(s.customBaseUrl).length > 0;
    if (AiSettings.isOpenAi(s)) return hasBase ? null : strings.errAiMissingOpenAiBaseUrl;
    if (!AiSettings.isVertex(s)) {
      return AiEndpoints.sanitizeValue(s.geminiApiKey).length === 0 && !hasBase ? strings.errAiMissingGeminiKey : null;
    }
    if (!AiEndpoints.isValidVertexLocation(s)) return strings.errAiInvalidVertexLocation;
    switch (s.vertexAuthMode) {
      case VERTEX_AUTH_EXPRESS:
        return AiEndpoints.sanitizeValue(s.vertexApiKey).length === 0 ? strings.errAiMissingVertexExpressKey : null;
      case VERTEX_AUTH_ACCESS_TOKEN:
        if (AiEndpoints.sanitizeValue(s.vertexProject).length === 0) return strings.errAiMissingVertexProject;
        return AiEndpoints.sanitizeValue(s.vertexAccessToken).length === 0 ? strings.errAiMissingVertexToken : null;
      default:
        if (AiEndpoints.sanitizeValue(s.vertexProject).length === 0) return strings.errAiMissingVertexProject;
        return s.vertexServiceAccountJson.trim().length === 0 ? strings.errAiMissingVertexSaJson : null;
    }
  },

  /** Strips paste artefacts / `models/` and migrates blank or retired Gemini 1.x/2.0/2.5 ids. */
  withNormalizedModel<T extends AiProviderConfig>(s: T): T {
    const cleaned = AiEndpoints.sanitizeModel(s.model);
    const normalized = cleaned.length === 0 || (RETIRED_GEMINI_MODEL.test(cleaned) && !AiSettings.isOpenAi(s)) ? DEFAULT_MODEL : cleaned;
    return normalized === s.model ? s : { ...s, model: normalized };
  },

  /** Non-blocking warning: plain `http://` only allowed for localhost / 127.0.0.1 / 10.0.2.2. */
  connectionWarning(s: AiProviderConfig, strings: Wa2Strings = Wa2I18n.s): string | null {
    const base = AiEndpoints.normalizeBaseUrl(s.customBaseUrl);
    if (!base.toLowerCase().startsWith('http://')) return null;
    const host = AiEndpoints.hostOf(base).toLowerCase();
    return AiEndpoints.CLEARTEXT_HOSTS.has(host) ? null : strings.errAiCleartextWarning;
  },

  /** API key used for the `{apiKey}` placeholder in extra headers. */
  placeholderKey(s: AiProviderSettings): string {
    if (AiSettings.isVertex(s)) return s.vertexApiKey;
    if (AiSettings.isOpenAi(s)) return s.openaiApiKey;
    return s.geminiApiKey;
  },

  /** Redacted description (secrets never leak through logs / crash reports). */
  describe(s: AiProviderSettings): string {
    const r = (v: string) => (v.length === 0 ? '""' : `***(${v.length})`);
    return (
      `AiProviderSettings(providerType=${s.providerType}, geminiApiKey=${r(s.geminiApiKey)}, geminiApiVersion=${s.geminiApiVersion}, ` +
      `customBaseUrl=${AiEndpoints.normalizeBaseUrl(s.customBaseUrl)}, proxyAuthStyle=${s.proxyAuthStyle}, extraHeaders=${r(s.extraHeaders)}, ` +
      `vertexProject=${s.vertexProject}, vertexLocation=${s.vertexLocation}, vertexAuthMode=${s.vertexAuthMode}, ` +
      `vertexServiceAccountJson=${r(s.vertexServiceAccountJson)}, vertexAccessToken=${r(s.vertexAccessToken)}, vertexApiKey=${r(s.vertexApiKey)}, ` +
      `openaiApiKey=${r(s.openaiApiKey)}, model=${s.model}, temperature=${formatJavaFloat(Math.fround(s.temperature))}, thinkingBudget=${s.thinkingBudget}, ` +
      `timeoutMs=${s.timeoutMs}, cacheEnabled=${s.cacheEnabled})`
    );
  },
};

const VERSION_SEGMENT = /\/(v1beta1|v1beta|v1alpha|v1)$/i;
const ENDPOINT_TAIL = /\/(models|publishers|projects|chat)(\/.*)?$/i;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const VERTEX_LOCATION = /^[a-z0-9-]+$/;
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function isInvisibleOrOddSpace(c: number): boolean {
  return (
    c === 0xa0 ||
    c === 0x180e ||
    (c >= 0x2000 && c <= 0x200f) ||
    (c >= 0x2028 && c <= 0x202f) ||
    (c >= 0x205f && c <= 0x206f) ||
    c === 0x3000 ||
    c === 0xfeff ||
    FORMAT_CHAR.test(String.fromCharCode(c))
  );
}
const FORMAT_CHAR = /^\p{Cf}$/u;

function stripWs(s: string): string {
  return s.replace(/[\s\u001c-\u001f]/g, '');
}

function trimEnd(s: string, ch: string): string {
  let e = s.length;
  while (e > 0 && s[e - 1] === ch) e--;
  return s.slice(0, e);
}

function substringBefore(s: string, ch: string): string {
  const i = s.indexOf(ch);
  return i < 0 ? s : s.slice(0, i);
}

/** `URLEncoder.encode(v.trim(), "UTF-8").replace("+", "%20")`. */
function enc(v: string): string {
  return encodeURIComponent(v.trim()).replace(/[!'()~]/g, (c) => (c === '~' ? '%7E' : `%${c.charCodeAt(0).toString(16).toUpperCase()}`));
}

/** URL and header construction for all providers, including the custom base URL / proxy rules. */
export const AiEndpoints = {
  DEFAULT_GEMINI_BASE: 'https://generativelanguage.googleapis.com',
  /** Hosts for which cleartext `http://` is permitted. */
  CLEARTEXT_HOSTS: new Set(['localhost', '127.0.0.1', '10.0.2.2']) as ReadonlySet<string>,

  cleanBase(raw: string): string {
    let s = stripWs(AiEndpoints.sanitizeValue(raw));
    if (s.length === 0) return s;
    s = substringBefore(substringBefore(s, '#'), '?');
    if (SCHEME.test(s)) {
      const i = s.indexOf('://');
      s = `${s.slice(0, i).toLowerCase()}://${s.slice(i + 3)}`;
    } else s = `https://${s}`;
    s = trimEnd(s, '/');
    const ae = s.indexOf('/', s.indexOf('://') + 3);
    const authorityEnd = ae < 0 ? s.length : ae;
    const path = s.substring(authorityEnd);
    const tail = ENDPOINT_TAIL.exec(path);
    if (tail) s = s.substring(0, authorityEnd + tail.index);
    return trimEnd(s, '/');
  },

  /** Normalises a user-entered base URL (scheme, trailing `/`, endpoint tail, ONE version segment). */
  normalizeBaseUrl(raw: string): string {
    const s = AiEndpoints.cleanBase(raw);
    if (s.length === 0) return s;
    const authorityEnd = s.indexOf('/', s.indexOf('://') + 3);
    if (authorityEnd < 0) return s;
    return trimEnd(s.replace(VERSION_SEGMENT, ''), '/');
  },

  /** API version pasted at the end of [raw] (lower-cased) or null. */
  pastedVersion(raw: string): string | null {
    const s = AiEndpoints.cleanBase(raw);
    if (s.length === 0 || s.indexOf('/', s.indexOf('://') + 3) < 0) return null;
    const m = VERSION_SEGMENT.exec(s);
    return m ? m[1]!.toLowerCase() : null;
  },

  geminiBase(s: AiProviderConfig): string {
    const b = AiEndpoints.normalizeBaseUrl(s.customBaseUrl);
    return b.length > 0 ? b : AiEndpoints.DEFAULT_GEMINI_BASE;
  },

  vertexBase(s: AiProviderConfig): string {
    const custom = AiEndpoints.normalizeBaseUrl(s.customBaseUrl);
    if (custom.length > 0) return custom;
    const loc = AiEndpoints.vertexLocation(s);
    return loc === 'global' ? 'https://aiplatform.googleapis.com' : `https://${loc}-aiplatform.googleapis.com`;
  },

  geminiVersion(s: AiProviderConfig): string {
    const p = AiEndpoints.pastedVersion(s.customBaseUrl);
    if (p !== null) return p;
    const v = AiEndpoints.sanitizeValue(s.geminiApiVersion).replace(/^\/+|\/+$/g, '');
    return v.length > 0 ? v : 'v1beta';
  },

  /**
   * Sanitized Vertex location; `global` when blank. A value outside `[a-z0-9-]+` (it becomes part
   * of the hostname) is never used — `validationError` reports it, and URLs fall back to `global`.
   */
  vertexLocation(s: AiProviderConfig): string {
    const l = stripWs(AiEndpoints.sanitizeValue(s.vertexLocation));
    if (l.length === 0) return 'global';
    return VERTEX_LOCATION.test(l) ? l : 'global';
  },

  /** True when the (sanitized) Vertex location is blank or matches `[a-z0-9-]+`. */
  isValidVertexLocation(s: AiProviderConfig): boolean {
    const l = stripWs(AiEndpoints.sanitizeValue(s.vertexLocation));
    return l.length === 0 || VERTEX_LOCATION.test(l);
  },

  vertexVersion(s: AiProviderConfig): string {
    return AiEndpoints.pastedVersion(s.customBaseUrl) ?? 'v1';
  },

  /** Full request URL (`generateContent`, or `chat/completions` for OpenAI-compatible). */
  generateContentUrl(s: AiProviderSettings, model: string = s.model): string {
    const m = enc(AiEndpoints.sanitizeModel(model));
    if (AiSettings.isOpenAi(s)) {
      return `${AiEndpoints.normalizeBaseUrl(s.customBaseUrl)}/${AiEndpoints.pastedVersion(s.customBaseUrl) ?? 'v1'}/chat/completions`;
    }
    if (!AiSettings.isVertex(s)) {
      const base = `${AiEndpoints.geminiBase(s)}/${AiEndpoints.geminiVersion(s)}/models/${m}:generateContent`;
      const key = AiEndpoints.sanitizeValue(s.geminiApiKey);
      return s.proxyAuthStyle === AUTH_STYLE_QUERY && key.length > 0 ? `${base}?key=${enc(key)}` : base;
    }
    const base = `${AiEndpoints.vertexBase(s)}/${AiEndpoints.vertexVersion(s)}`;
    if (s.vertexAuthMode === VERTEX_AUTH_EXPRESS) {
      return `${base}/publishers/google/models/${m}:generateContent?key=${enc(AiEndpoints.sanitizeValue(s.vertexApiKey))}`;
    }
    const loc = AiEndpoints.vertexLocation(s);
    return `${base}/projects/${enc(AiEndpoints.sanitizeValue(s.vertexProject))}/locations/${enc(loc)}/publishers/google/models/${m}:generateContent`;
  },

  /** [url] with any `key=` query value masked. */
  redactUrl(url: string): string {
    return url.replace(/([?&]key=)[^&#]*/g, '$1***');
  },

  /** Request headers: content type, provider auth and the user's extra headers (override case-insensitively). */
  headers(s: AiProviderSettings, bearerToken: string | null = null): Map<string, string> {
    const h = new Map<string, string>();
    h.set('Content-Type', 'application/json');
    if (AiSettings.isOpenAi(s)) {
      const key = AiEndpoints.sanitizeValue(s.openaiApiKey);
      if (key.length > 0) h.set('Authorization', `Bearer ${key}`);
    } else if (!AiSettings.isVertex(s)) {
      const key = AiEndpoints.sanitizeValue(s.geminiApiKey);
      if (key.length > 0) {
        if (s.proxyAuthStyle === AUTH_STYLE_BEARER) h.set('Authorization', `Bearer ${key}`);
        else if (s.proxyAuthStyle !== AUTH_STYLE_QUERY) h.set('x-goog-api-key', key);
      }
    } else if (s.vertexAuthMode !== VERTEX_AUTH_EXPRESS) {
      const token = bearerToken !== null ? AiEndpoints.sanitizeValue(bearerToken) : '';
      if (token.length > 0) h.set('Authorization', `Bearer ${token}`);
    }
    for (const [name, value] of AiEndpoints.parseExtraHeaders(s.extraHeaders, AiEndpoints.sanitizeValue(AiSettings.placeholderKey(s)))) {
      for (const k of [...h.keys()]) if (k.toLowerCase() === name.toLowerCase()) h.delete(k);
      h.set(name, value);
    }
    return h;
  },

  /** Removes CR/LF, controls and Unicode zero-width / format / odd spaces; trims. */
  sanitizeValue(v: string): string {
    let out = '';
    for (let i = 0; i < v.length; i++) {
      const c = v.charCodeAt(i);
      if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || isInvisibleOrOddSpace(c)) continue;
      out += v[i];
    }
    return out.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '').trim();
  },

  sanitizeModel(v: string): string {
    return stripWs(AiEndpoints.sanitizeValue(v)).replace(/^models\//i, '');
  },

  /** `Name: value` lines → pairs; malformed lines skipped; `{apiKey}` substituted. */
  parseExtraHeaders(text: string, apiKey: string): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (const raw of text.split(/[\n\r]/)) {
      const line = AiEndpoints.sanitizeValue(raw);
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const name = line.substring(0, colon).trim();
      if (!HEADER_TOKEN.test(name)) continue;
      out.push([name, AiEndpoints.sanitizeValue(line.substring(colon + 1).split('{apiKey}').join(apiKey))]);
    }
    return out;
  },

  /** Host of [url] (never the full URL: it may carry `?key=`). */
  hostOf(url: string): string {
    const i = url.indexOf('://');
    const afterScheme = i < 0 ? url : url.slice(i + 3);
    let authority = substringBefore(substringBefore(substringBefore(afterScheme, '/'), '?'), '#');
    const at = authority.lastIndexOf('@');
    if (at >= 0) authority = authority.slice(at + 1);
    return authority.startsWith('[') ? `${substringBefore(authority, ']')}]` : substringBefore(authority, ':');
  },
};
