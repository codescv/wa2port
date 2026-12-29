/**
 * Idempotent secret redactor for WA2Port diagnostic logs, error messages, and feedback payloads.
 *
 * Invariant: `redactSecrets(redactSecrets(x)) === redactSecrets(x)` for every input `x`.
 * Always redact BEFORE truncating so truncation can never bisect a secret.
 */

const SECRET_KEY_CORE =
  '(?:' +
  '(?:[A-Za-z0-9_-]*)(?:pass(?:word|phrase)?|passwd|pwd|psk|secret' +
  '|access[_-]?token(?:[_-]?value)?|refresh[_-]?token|id[_-]?token|auth[_-]?token|session[_-]?token|bearer[_-]?token' +
  '|code[_-]?verifier|verifier|assertion' +
  '|api[_-]?key|x[_-](?:goog[_-])?api[_-]?key|private[_-]?key|extra[_-]?headers)' +
  '|(?:[A-Za-z0-9]+[_-])*pin' +
  ')';

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const WIFI_QR_RE = /(WIFI:(?:[A-Za-z]{1,8}:(?:\\.|[^;\\])*;)*?P:)((?:\\.|[^;\\])+)/g;

const AUTH_HEADER_RE = /(Authorization\s*:\s*(?:Bearer|Basic)\s+)((?:(?!\\n)[^\s,;'"`<>])+)/gi;

const STANDALONE_BEARER_BASIC_RE =
  /(^|[\s(\[{"'`]|\\n)(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

const URL_CREDENTIALS_RE =
  /(^|[\s(\[{"'`]|\\n)((?:https?|ftps?|webdavs?|wss?):\/\/)([^/\s:@]+):([^/\s@]+)@/gi;

const JSON_SECRET_RE = new RegExp(
  `("(${SECRET_KEY_CORE})"\\s*:\\s*")((?:\\\\.|[^"\\\\])*)(")`,
  'gi',
);

const SINGLE_QUOTED_SECRET_RE = new RegExp(
  `('(${SECRET_KEY_CORE})'\\s*:\\s*')((?:\\\\.|[^'\\\\])*)(')`,
  'gi',
);

const QUERY_SECRET_RE =
  /([?&](?:key|[A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|code[_-]?verifier|verifier|assertion|pass(?:word|phrase)?|passwd|pwd|secret|token)|code)=)((?:(?!\\n)[^&\s#"'<>])+)/gi;

const KV_SECRET_RE = new RegExp(
  `(^|[^A-Za-z0-9_-]|\\\\n)(${SECRET_KEY_CORE})(\\s*[:=]\\s*)("[^"]+"|'[^']+'|(?:(?!\\\\n)[^\\s&;,\\)\\]\\}"'<>])+)`,
  'gi',
);

// Bare credential token shapes (idempotent — `<redacted>` never re-matches).
const GOOGLE_API_KEY_RE = /(^|[^A-Za-z0-9_-]|\\n)AIza[0-9A-Za-z_-]{20,}/g;
const GOOGLE_OAUTH_ACCESS_RE = /(^|[^A-Za-z0-9_.-]|\\n)ya29\.[0-9A-Za-z._-]{8,}/g;
const GOOGLE_OAUTH_REFRESH_RE = /(^|[^A-Za-z0-9_/-]|\\n)1\/\/[0-9A-Za-z._-]{8,}/g;
const OPENAI_API_KEY_RE = /(^|[^A-Za-z0-9_-]|\\n)sk-(?:proj-|live-|test-)?[0-9A-Za-z_-]{12,}/g;
const GOOGLE_CLIENT_SECRET_RE = /(^|[^A-Za-z0-9_-]|\\n)GOCSPX-[0-9A-Za-z_-]{10,}/g;
const BARE_JWT_RE =
  /(^|[^A-Za-z0-9_.-]|\\n)eyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{8,}/g;

const JSON_SESSION_TOKEN_RE = /("(?:tok|token)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi;

const KV_SESSION_TOKEN_RE =
  /(^|[^A-Za-z0-9_"-]|\\n)(tok|token)(\s*[:=]\s*)((?:(?!\\n)[^\s&;,)\]}"'<>])+)/gi;

const ALREADY_MASKED_TOKEN_RE = /^.{0,4}\u2026$/u;

export const SENSITIVE_BRIDGE_METHODS: ReadonlySet<string> = new Set([
  'legacyExport',
  'secureGet',
  'secureSet',
  'secureRemove',
  'authSession',
  'httpRequest',
]);

export function redactSecrets(input: string): string {
  if (!input) return '';
  let out = input.replace(PEM_PRIVATE_KEY_RE, '<redacted-private-key>');
  out = out.replace(WIFI_QR_RE, '$1<redacted>');
  out = out.replace(AUTH_HEADER_RE, '$1<redacted>');
  out = out.replace(STANDALONE_BEARER_BASIC_RE, '$1$2 <redacted>');
  out = out.replace(URL_CREDENTIALS_RE, '$1$2$3:<redacted>@');
  out = out.replace(JSON_SECRET_RE, (_m, prefix: string, _key: string, _val: string, suffix: string) => {
    return `${prefix}<redacted>${suffix}`;
  });
  out = out.replace(
    SINGLE_QUOTED_SECRET_RE,
    (_m, prefix: string, _key: string, _val: string, suffix: string) => `${prefix}<redacted>${suffix}`,
  );
  out = out.replace(QUERY_SECRET_RE, '$1<redacted>');
  out = out.replace(KV_SECRET_RE, (full, lead: string, key: string, sep: string, val: string) => {
    if (val === '<redacted>' || val === '"<redacted>"' || val === "'<redacted>'") {
      return full;
    }
    return `${lead}${key}${sep}<redacted>`;
  });
  out = out.replace(GOOGLE_API_KEY_RE, '$1<redacted>');
  out = out.replace(GOOGLE_OAUTH_ACCESS_RE, '$1<redacted>');
  out = out.replace(GOOGLE_OAUTH_REFRESH_RE, '$1<redacted>');
  out = out.replace(OPENAI_API_KEY_RE, '$1<redacted>');
  out = out.replace(GOOGLE_CLIENT_SECRET_RE, '$1<redacted>');
  out = out.replace(BARE_JWT_RE, '$1<redacted>');
  out = out.replace(JSON_SESSION_TOKEN_RE, (_m, prefix: string, val: string, suffix: string) => {
    return `${prefix}${maskSessionToken(val)}${suffix}`;
  });
  out = out.replace(KV_SESSION_TOKEN_RE, (full, lead: string, key: string, sep: string, val: string) => {
    const masked = maskSessionToken(val);
    return masked === val ? full : `${lead}${key}${sep}${masked}`;
  });
  return out;
}

export function redactUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  return redactSecrets(rawUrl);
}

/** Strips all header values for safe diagnostic telemetry (returns key names only, never values). */
export function redactHeadersForLog(
  headers?: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const key of Object.keys(headers)) {
    out[key.toLowerCase()] = '<redacted>';
  }
  return out;
}

export function isSensitiveBridgeMethod(methodName: string): boolean {
  return SENSITIVE_BRIDGE_METHODS.has(methodName);
}

function maskSessionToken(raw: string): string {
  if (!raw) return '';
  if (raw === '<redacted>' || ALREADY_MASKED_TOKEN_RE.test(raw)) return raw;
  const chars = [...raw];
  if (chars.length <= 4) return '\u2026';
  return `${chars.slice(0, 4).join('')}\u2026`;
}
