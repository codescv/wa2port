/**
 * Scrubs secrets from diagnostic log lines before they enter the ring buffer and on export / crash
 * capture (port of `DiagnosticLogRedactor.kt`). Strictly idempotent: `redact(redact(x)) == redact(x)`.
 * Java possessive quantifiers become plain greedy ones (the unrolled bodies never backtrack into
 * different matches); `\b` uses the JVM's Unicode letter/digit notion via lookarounds.
 */
export const REDACTED = '<redacted>';
export const ELLIPSIS = '\u2026';
export const TOKEN_PREFIX_CHARS = 4;

const R = '<redacted>';
const SECRET_KEY =
  '(?:(?:[A-Za-z0-9]+[_-])*(?:pass|password|passwd|pwd|passphrase|psk|secret|client_secret|' +
  'access_token|refresh_token|id_token|api_key|api-key|apikey|x_api_key|x-api-key|' +
  'x_goog_api_key|x-goog-api-key|pin|verifier|code_verifier|assertion|client_assertion|' +
  'private_key|private-key|privatekey|credential|credentials)' +
  // `<prefix>_token` / `<prefix>-token` (bare `tok` / `token` keep the 4-char prefix rule below).
  '|(?:[A-Za-z0-9]+[_-])+token)';
/**
 * camelCase secret keys (case-sensitive): `webdavPassword`, `clientSecret`, `geminiApiKey`,
 * `openAIApiKey`, `vertexServiceAccountJson`, `codeVerifier`, `…Token` (last hump only, so
 * `tokenUri` stays readable). Bounded quantifiers + the rules' identifier-start lookbehind keep
 * matching linear.
 */
const CAMEL_SECRET_KEY =
  '(?:' +
  '[a-z][a-z0-9]{0,40}(?:[A-Z][a-z0-9]{0,40}){0,6}?' +
  '(?:Password|Passwd|Passphrase|Secret|ApiKey|APIKey|PrivateKey|Verifier|Assertion|Credentials?|ServiceAccountJson)' +
  '(?:[A-Z0-9][A-Za-z0-9]{0,40})?' +
  '|[a-z][a-z0-9]{0,40}(?:[A-Z][a-z0-9]{0,40}){0,6}?Token' +
  '|(?:apiKey|privateKey|codeVerifier)(?:[A-Z0-9][A-Za-z0-9]{0,40})?' +
  ')';
const JSON_STRING_BODY = String.raw`[^"\\]*(?:\\.[^"\\]*)*`;
const SINGLE_QUOTED_BODY = String.raw`[^'\\]*(?:\\.[^'\\]*)*`;
const WIFI_FIELD_BODY = String.raw`[^;\\]*(?:\\.[^;\\]*)*`;
const VALUE = String.raw`(?=(?:(?!\\n)[^\s&;,"'()}\]]))[^\s&;,"'()}\]\\]*(?:\\(?!n)[^\s&;,"'()}\]\\]*)*`;
const QUERY_VALUE = String.raw`(?=(?:(?!\\n)[^\s&#;,"'()}\]]))[^\s&#;,"'()}\]\\]*(?:\\(?!n)[^\s&#;,"'()}\]\\]*)*`;
const URL_PASS_VALUE = String.raw`(?=(?:(?!\\n)[^/\s@]))[^/\s@\\]*(?:\\(?!n)[^/\s@\\]*)*`;
const TOKEN_KEY = '(?:tok|token)';
/** JVM `\b` before a word character: previous char is not a letter / digit / underscore. */
const WB = String.raw`(?<![\p{L}\p{Nd}_])`;
const AFTER_ESC_NL = String.raw`(?<=\\n)`;

const re = (src: string) => new RegExp(src, 'giu');
const reCs = (src: string) => new RegExp(src, 'gu');

const wifiPassword = re(String.raw`(WIFI:(?:[A-Za-z]{1,8}:${WIFI_FIELD_BODY};)*?P:)${WIFI_FIELD_BODY}`);
const urlCredentials = re(String.raw`(https?|ftps?|webdavs?|wss?)://([^/\s:@]+):(${URL_PASS_VALUE})@`);
const authHeader = re(String.raw`(?:${AFTER_ESC_NL}|${WB})(Authorization\s*:\s*)(Bearer|Basic)(\s+)(?!${R})${VALUE}`);
const standaloneAuthScheme = re(String.raw`(?:${AFTER_ESC_NL}|${WB})(Bearer|Basic)\s+(?!${R})[A-Za-z0-9._~+/=-]{8,}`);
const jsonSecret = re(String.raw`("${SECRET_KEY}"\s*:\s*)"${JSON_STRING_BODY}"`);
const querySecret = re(String.raw`(?<=[?&])(key|api_key|api-key|apikey|access_token|refresh_token|id_token|client_secret|password|passwd|pwd|secret|code|code_verifier|assertion|client_assertion)=(?!${R})${QUERY_VALUE}`);
const kvSecretDoubleQuoted = re(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_"-]))(${SECRET_KEY})(\s*[=:]\s*)"${JSON_STRING_BODY}"`);
const kvSecretSingleQuoted = re(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_'-]))(${SECRET_KEY})(\s*[=:]\s*)'${SINGLE_QUOTED_BODY}'`);
const kvSecret = re(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_-]))(${SECRET_KEY})(\s*[=:]\s*)(?!${R})${VALUE}`);
const googleApiKey = new RegExp(String.raw`AIza[0-9A-Za-z_-]{20,}`, 'gu');
const jsonCamelSecret = reCs(String.raw`("${CAMEL_SECRET_KEY}"\s*:\s*)"${JSON_STRING_BODY}"`);
const kvCamelSecretDoubleQuoted = reCs(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_"-]))(${CAMEL_SECRET_KEY})(\s*[=:]\s*)"${JSON_STRING_BODY}"`);
const kvCamelSecretSingleQuoted = reCs(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_'-]))(${CAMEL_SECRET_KEY})(\s*[=:]\s*)'${SINGLE_QUOTED_BODY}'`);
const kvCamelSecret = reCs(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_-]))(${CAMEL_SECRET_KEY})(\s*[=:]\s*)(?!${R})${VALUE}`);
// Bare credential shapes (no key needed).
const BARE = String.raw`(?<![A-Za-z0-9_-])`;
const googleOAuthAccessToken = reCs(String.raw`${BARE}ya29\.[0-9A-Za-z_-]{8,}`);
const googleOAuthRefreshToken = reCs(String.raw`(?<![A-Za-z0-9_/-])1//[0-9A-Za-z_-]{8,}`);
const openAiKey = reCs(String.raw`${BARE}sk-[A-Za-z0-9_-]{16,}`);
const googleClientSecret = reCs(String.raw`${BARE}GOCSPX-[A-Za-z0-9_-]{8,}`);
const jwt = reCs(String.raw`${BARE}eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}`);
const pemPrivateKey = reCs(String.raw`(-----BEGIN [A-Z ]*PRIVATE KEY-----)(?:[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)|[\s\S]*)`);
const jsonToken = re(String.raw`("${TOKEN_KEY}"\s*:\s*)"(${JSON_STRING_BODY})"`);
const kvTokenDoubleQuoted = re(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_"-]))(${TOKEN_KEY})(\s*=\s*)"(${JSON_STRING_BODY})"`);
const kvTokenSingleQuoted = re(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_'-]))(${TOKEN_KEY})(\s*=\s*)'(${SINGLE_QUOTED_BODY})'`);
const kvToken = re(String.raw`(?:${AFTER_ESC_NL}|(?<![A-Za-z0-9_-]))(${TOKEN_KEY})(\s*=\s*)(${VALUE})`);

export const DiagnosticLogRedactor = {
  REDACTED,
  ELLIPSIS,
  TOKEN_PREFIX_CHARS,

  redact(input: string): string {
    if (input.length === 0) return input;
    let s = input;
    s = s.replace(wifiPassword, (_m, g1: string) => g1 + REDACTED);
    s = s.replace(urlCredentials, (_m, g1: string, g2: string) => `${g1}://${g2}:${REDACTED}@`);
    s = s.replace(authHeader, (_m, g1: string, g2: string, g3: string) => `${g1}${g2}${g3}${REDACTED}`);
    s = s.replace(standaloneAuthScheme, (_m, g1: string) => `${g1} ${REDACTED}`);
    s = s.replace(jsonSecret, (_m, g1: string) => `${g1}"${REDACTED}"`);
    s = s.replace(querySecret, (_m, g1: string) => `${g1}=${REDACTED}`);
    s = s.replace(kvSecretDoubleQuoted, (_m, g1: string, g2: string) => `${g1}${g2}"${REDACTED}"`);
    s = s.replace(kvSecretSingleQuoted, (_m, g1: string, g2: string) => `${g1}${g2}'${REDACTED}'`);
    s = s.replace(kvSecret, (_m, g1: string, g2: string) => `${g1}${g2}${REDACTED}`);
    s = s.replace(googleApiKey, REDACTED);
    s = s.replace(jsonCamelSecret, (_m, g1: string) => `${g1}"${REDACTED}"`);
    s = s.replace(kvCamelSecretDoubleQuoted, (_m, g1: string, g2: string) => `${g1}${g2}"${REDACTED}"`);
    s = s.replace(kvCamelSecretSingleQuoted, (_m, g1: string, g2: string) => `${g1}${g2}'${REDACTED}'`);
    s = s.replace(kvCamelSecret, (_m, g1: string, g2: string) => `${g1}${g2}${REDACTED}`);
    s = s.replace(pemPrivateKey, (_m, g1: string, g2: string | undefined) => `${g1}${REDACTED}${g2 ?? ''}`);
    s = s.replace(googleOAuthAccessToken, REDACTED);
    s = s.replace(googleOAuthRefreshToken, REDACTED);
    s = s.replace(openAiKey, REDACTED);
    s = s.replace(googleClientSecret, REDACTED);
    s = s.replace(jwt, REDACTED);
    s = s.replace(jsonToken, (_m, g1: string, g2: string) => `${g1}"${DiagnosticLogRedactor.tokenPrefix(g2)}"`);
    s = s.replace(kvTokenDoubleQuoted, (_m, g1: string, g2: string, g3: string) => `${g1}${g2}"${DiagnosticLogRedactor.tokenPrefix(g3)}"`);
    s = s.replace(kvTokenSingleQuoted, (_m, g1: string, g2: string, g3: string) => `${g1}${g2}'${DiagnosticLogRedactor.tokenPrefix(g3)}'`);
    s = s.replace(kvToken, (_m, g1: string, g2: string, g3: string) => `${g1}${g2}${DiagnosticLogRedactor.tokenPrefix(g3)}`);
    return s;
  },

  /** `abcdef123` → `abcd…`; ≤4 chars → `…`; already-truncated values and `<redacted>` unchanged. */
  tokenPrefix(token: string | null | undefined): string {
    if (token == null || token.length === 0) return '';
    if (token === REDACTED) return token;
    if (token.endsWith(ELLIPSIS) && token.length <= TOKEN_PREFIX_CHARS + ELLIPSIS.length) return token;
    if (token.length <= TOKEN_PREFIX_CHARS) return ELLIPSIS;
    return token.slice(0, TOKEN_PREFIX_CHARS) + ELLIPSIS;
  },
};
