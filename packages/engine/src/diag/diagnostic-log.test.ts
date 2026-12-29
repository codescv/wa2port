import { describe, expect, it } from 'vitest';
import { CrashLogStorage, DiagnosticRingBuffer, LogcatThreadtimeParser, Wa2DiagLog } from './diagnostic-log.js';
import { DiagnosticLogRedactor } from './log-redactor.js';
import { BridgeLogPolicy, sanitizeUrlForLog } from './bridge-log-policy.js';
import { utf8Length } from '../util/kt.js';

/** Port of `DiagnosticLogTest.kt` + Zero-Leak Logging Rule tests for bridge payloads. */
const iso = (s: string): number => Date.parse(s);

/** Fake credential shapes, assembled at runtime so source scanners never see a literal token. */
const FAKE = {
  ya29: ['ya', '29.', 'a0FakeAccessTokenValue'].join(''),
  refresh: ['1', '//', '0gFakeRefreshTokenValue'].join(''),
  openai: ['sk', '-proj-', 'FAKEFAKEFAKEFAKEFAKE'].join(''),
  gocspx: ['GOC', 'SPX-', 'FakeClientSecret'].join(''),
};

describe('DiagnosticLogRedactor', () => {
  it('covers v2 camelCase secret keys and bare credential shapes (idempotent)', () => {
    const cases: Array<[string, string]> = [
      [`{"openaiApiKey":"${FAKE.openai}"}`, '{"openaiApiKey":"<redacted>"}'],
      ['{"openAIApiKey":"zzz"}', '{"openAIApiKey":"<redacted>"}'],
      ['{"geminiApiKey":"plainvalue"}', '{"geminiApiKey":"<redacted>"}'],
      ['{"vertexAccessToken":"abc.def"}', '{"vertexAccessToken":"<redacted>"}'],
      ['{"accessToken":"x1","refreshToken":"x2","idToken":"x3"}', '{"accessToken":"<redacted>","refreshToken":"<redacted>","idToken":"<redacted>"}'],
      ['{"clientSecret":"cs","webdavPassword":"pw","codeVerifier":"cv"}', '{"clientSecret":"<redacted>","webdavPassword":"<redacted>","codeVerifier":"<redacted>"}'],
      ['{"privateKey":"k","vertexServiceAccountJson":"{}","webdavCredentialsJson":"{}"}', '{"privateKey":"<redacted>","vertexServiceAccountJson":"<redacted>","webdavCredentialsJson":"<redacted>"}'],
      ['geminiApiKey=plainvalue webdavPassword: hunter2', 'geminiApiKey=<redacted> webdavPassword: <redacted>'],
      [`clientSecret="q1" refreshToken='q2'`, `clientSecret="<redacted>" refreshToken='<redacted>'`],
      ['err\\nclientSecret=abc', 'err\\nclientSecret=<redacted>'],
      ['code_verifier=abcdef&assertion=xyz', 'code_verifier=<redacted>&assertion=<redacted>'],
      ['https://h/t?code_verifier=abc&client_assertion=def&ok=1', 'https://h/t?code_verifier=<redacted>&client_assertion=<redacted>&ok=1'],
      ['{"private_key":"-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----\\n"}', '{"private_key":"<redacted>"}'],
      ['{"session_token":"abc","vertex_access_token":"def"}', '{"session_token":"<redacted>","vertex_access_token":"<redacted>"}'],
      [`auth ${FAKE.ya29} done`, 'auth <redacted> done'],
      [`rt ${FAKE.refresh} done`, 'rt <redacted> done'],
      [`k ${FAKE.openai} done`, 'k <redacted> done'],
      [`cs ${FAKE.gocspx} done`, 'cs <redacted> done'],
      ['jwt eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJ4In0.c2lnbmF0dXJl end', 'jwt <redacted> end'],
      ['pem -----BEGIN PRIVATE KEY-----\nMIIEvQIB\nAAAA\n-----END PRIVATE KEY----- tail', 'pem -----BEGIN PRIVATE KEY-----<redacted>-----END PRIVATE KEY----- tail'],
      ['pem -----BEGIN RSA PRIVATE KEY-----\nMIIEtruncated', 'pem -----BEGIN RSA PRIVATE KEY-----<redacted>'],
    ];
    for (const [input, expected] of cases) {
      const once = DiagnosticLogRedactor.redact(input);
      expect(once, input).toBe(expected);
      expect(DiagnosticLogRedactor.redact(once), input).toBe(once);
    }
    // Non-secrets stay readable.
    for (const keep of ['runpassword=keep', '{"tokenUri":"https://oauth2.example.com/token"}', 'tokens=12 keyId=3', '{"model":"gemini-3.8-flash"}', 'skip-ahead sk-short']) {
      expect(DiagnosticLogRedactor.redact(keep), keep).toBe(keep);
    }
    // Linear on long identifier-like runs.
    const long = 'a'.repeat(20_000) + 'Password=x';
    const t0 = Date.now();
    DiagnosticLogRedactor.redact(long);
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('scrubs all secret classes and is strictly idempotent', () => {
    const cases: Array<[string, string]> = [
      ['WIFI:T:WPA;S:HomeNet;P:sup3r\\;pass;H:false;;', 'WIFI:T:WPA;S:HomeNet;P:<redacted>;H:false;;'],
      ['Authorization: Bearer abc', 'Authorization: Bearer <redacted>'],
      ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic <redacted>'],
      ['hdr Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig ok', 'hdr Bearer <redacted> ok'],
      ['hdr Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ== ok', 'hdr Basic <redacted> ok'],
      ['https://alice:s3cr3t@dav.example.org/sync', 'https://alice:<redacted>@dav.example.org/sync'],
      ['webdavs://bob:hunter2@dav.example.org/wa2', 'webdavs://bob:<redacted>@dav.example.org/wa2'],
      ['ftps://u:p@ftp.example.net/dir', 'ftps://u:<redacted>@ftp.example.net/dir'],
      ['wss://u:pw@relay.example.net/ws', 'wss://u:<redacted>@relay.example.net/ws'],
      [
        '{"webdav_password":"pw1","ftp_password":"pw2","client_secret":"cs3","access_token":"at4","refresh_token":"rt5","id_token":"it6","api_key":"ak7","x_goog_api_key":"gk8","pin":"1234"}',
        '{"webdav_password":"<redacted>","ftp_password":"<redacted>","client_secret":"<redacted>","access_token":"<redacted>","refresh_token":"<redacted>","id_token":"<redacted>","api_key":"<redacted>","x_goog_api_key":"<redacted>","pin":"<redacted>"}',
      ],
      [
        'x-goog-api-key: secret-header-val x-api-key: another-key webdav_password=myPass',
        'x-goog-api-key: <redacted> x-api-key: <redacted> webdav_password=<redacted>',
      ],
      [
        'https://example.com/v1?key=secretKey123&code=oauthCode99&safe=ok#frag',
        'https://example.com/v1?key=<redacted>&code=<redacted>&safe=ok#frag',
      ],
      ['leaked AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz01 in trace', 'leaked <redacted> in trace'],
      ['{"tok":"abcdef123456","token":"xy"}', '{"tok":"abcd…","token":"…"}'],
      ['tok=987654321 token=1234', 'tok=9876… token=…'],
      [
        `password="hunter2q" api_key='akq123' secret: 'scq456' x-api-key: "xak789"`,
        `password="<redacted>" api_key='<redacted>' secret: '<redacted>' x-api-key: "<redacted>"`,
      ],
      [
        `token="abcdef123456" tok='987654321' err\\npassword="nlQuoted" err\\ntoken='nlTok999'`,
        `token="abcd…" tok='9876…' err\\npassword="<redacted>" err\\ntoken='nlTo…'`,
      ],
    ];
    for (const [input, expected] of cases) {
      const once = DiagnosticLogRedactor.redact(input);
      expect(once, input).toBe(expected);
      expect(DiagnosticLogRedactor.redact(once), input).toBe(once);
    }
  });

  it('multi-line and escaped-newline secrets are redacted in ring and redactor without stack overflow', () => {
    const now = iso('2026-12-12T08:00:00.000Z');
    const ring = new DiagnosticRingBuffer(100, 64 * 1024, () => now, () => 'UTC');
    const inputs: Array<[string, string[]]> = [
      ['err\npassword=nlPw', ['nlPw']],
      ['err\nBearer abcdefghijkl', ['abcdefghijkl']],
      ['err\nBasic dXNlcjpwYXNz', ['dXNlcjpwYXNz']],
      ['err\nAuthorization: Bearer short', ['short']],
      ['err\ntoken=nlTok12345', ['nlTok12345']],
      ['err\nhttps://u:pw@dav.example.org/sync', [':pw@']],
      ['err\nAIzaSyAbCdEfGhIjKlMnOpQrStUvWx', ['AIzaSyAbCdEfGhIjKlMnOpQrStUvWx']],
    ];
    for (const [raw, forbidden] of inputs) {
      ring.log('SYNC', raw);
      const lines = ring.recentLines(1);
      expect(lines.length).toBe(1);
      for (const secret of forbidden) expect(lines[0]!.includes(secret), `ring leak ${secret}: ${lines[0]}`).toBe(false);
      const escaped = raw.replace(/\n/g, '\\n');
      const redactedEscaped = DiagnosticLogRedactor.redact(escaped);
      for (const secret of forbidden) expect(redactedEscaped.includes(secret), `escaped leak ${secret}`).toBe(false);
      expect(DiagnosticLogRedactor.redact(redactedEscaped)).toBe(redactedEscaped);
    }
    expect(DiagnosticLogRedactor.redact('runpassword=keep')).toBe('runpassword=keep');
    expect(DiagnosticLogRedactor.redact('err\\npassword=nlPw')).toBe('err\\npassword=<redacted>');
    expect(DiagnosticLogRedactor.redact('err\\ntoken=nlTok12345')).toBe('err\\ntoken=nlTo…');

    const longVal = 'A'.repeat(10_000);
    expect(DiagnosticLogRedactor.redact(`{"password":"${longVal}"}`)).toBe('{"password":"<redacted>"}');
    expect(DiagnosticLogRedactor.redact(`WIFI:T:WPA;S:Net;P:${longVal};H:false;;`)).toBe('WIFI:T:WPA;S:Net;P:<redacted>;H:false;;');
    expect(DiagnosticLogRedactor.redact(`{"token":"${longVal}"}`)).toBe('{"token":"AAAA…"}');
  });
});

describe('DiagnosticRingBuffer', () => {
  it('enforces bounds, formats local offset never Z and redacts before truncating', () => {
    let now = iso('2026-12-12T08:00:00.123Z');
    const ring = new DiagnosticRingBuffer(2000, 256 * 1024, () => now, () => 'UTC');
    const tailSecret = 'A'.repeat(4100) + ' password=superSecretPassword123';
    ring.log('ai / tutor!', `line1\r\nline2\n${tailSecret}`);
    const firstLine = ring.recentLines(1)[0]!;
    expect(firstLine.startsWith('2026-12-12T08:00:00.123+00:00 [AITUTOR] '), firstLine).toBe(true);
    expect(firstLine.includes('Z [')).toBe(false);
    expect(firstLine.includes('line1\\nline2\\n')).toBe(true);
    expect(firstLine.includes('superSecretPassword123')).toBe(false);

    ring.log('!!!', 'fallback tag');
    expect(ring.recentLines(1)[0]!.includes(' [APP] fallback tag')).toBe(true);

    const payload = 'x'.repeat(160);
    for (let i = 0; i < 5000; i++) {
      now += 10;
      ring.log('ENGINE', `step=${i} ${payload}`);
    }
    expect(ring.size()).toBeLessThanOrEqual(2000);
    expect(ring.totalBytes()).toBeLessThanOrEqual(256 * 1024);
    expect(ring.droppedCount()).toBeGreaterThanOrEqual(3000);
    expect(ring.recentLines(1)[0]!.includes('step=4999')).toBe(true);
  });

  it('export filters 10 min window and truncates newest-preserving within 192 KiB', () => {
    const base = iso('2026-12-12T10:00:00.000Z');
    const ring = new DiagnosticRingBuffer(2000, 256 * 1024, () => base, () => 'Etc/GMT-8');
    ring.log('APP', 'too-old-event', base - 600_001);
    ring.log('APP', 'boundary-event', base - 600_000);
    ring.log('SYNC', 'recent-event', base - 1_000);
    const smallReport = Wa2DiagLog.buildExportReport({
      subject: 'wa2port: [v1.4.22] Audio crackle',
      versionName: '1.4.22',
      versionCode: 31,
      osInfo: 'Android 15 (SDK 35)',
      deviceInfo: 'Pixel 9',
      locale: 'zh-CN',
      userTitle: 'Audio crackle',
      userDescription: 'Happens after scene 1002 with https://user:pw@dav.example.org',
      stateLines: ['scene=1002 line=42'],
      ringBuffer: ring,
      nowMs: base,
      uptimeSec: 42,
      timeZone: 'Etc/GMT-8',
    });
    expect(smallReport).toContain('Subject: wa2port: [v1.4.22] Audio crackle');
    expect(smallReport).toContain('Project: wa2port');
    expect(smallReport).toContain('User Title: Audio crackle');
    expect(smallReport).toContain('https://user:<redacted>@dav.example.org');
    expect(smallReport).not.toContain('too-old-event');
    expect(smallReport).toContain('boundary-event');
    expect(smallReport).toContain('recent-event');
    expect(smallReport).toContain('+08:00');

    const bigRing = new DiagnosticRingBuffer(2000, 256 * 1024, () => base, () => 'UTC');
    for (let i = 0; i < 700; i++) bigRing.log('ENGINE', `entry-${i} ` + 'z'.repeat(240), base - 10_000 + i);
    const bigSys = Array.from({ length: 400 }, (_, i) => `12-12 09:59:59.000  100  100 I WA2 : sys-${i} ` + 'y'.repeat(220));
    const bigReport = Wa2DiagLog.buildExportReport({
      subject: 'wa2port: [v1.4.22] Big report',
      versionName: '1.4.22',
      versionCode: 31,
      osInfo: 'Android 15 (SDK 35)',
      deviceInfo: 'Pixel 9',
      locale: 'en-US',
      ringBuffer: bigRing,
      systemLogLines: bigSys,
      nowMs: base,
      uptimeSec: 120,
      timeZone: 'UTC',
    });
    expect(utf8Length(bigReport)).toBeLessThanOrEqual(DiagnosticRingBuffer.MAX_EXPORT_BYTES);
    expect(bigReport).toContain('# … truncated ');
    expect(bigReport).toContain('entry-699');
    expect(bigReport).toContain('sys-399');
    expect(bigReport).not.toContain('entry-0 ');
  });
});

describe('CrashLogStorage', () => {
  it('formats only on crash, redacts, caps 32 KiB and honors the 30 min window', () => {
    const now = iso('2026-12-12T10:00:00.000Z');
    // 0 disk writes when no crash occurred: nothing stored -> nothing read.
    expect(CrashLogStorage.readRecentCrashIfFresh(null, 0, now)).toEqual({ action: 'ignore' });

    const bigMsg = 'boom api_key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWx ' + 'Q'.repeat(40_000);
    const text = CrashLogStorage.formatCrash(
      'main',
      `IllegalStateException: ${bigMsg}\n    at Foo.bar(Foo.kt:1)`,
      ['2026-12-12T09:59:59.000+00:00 [APP] token=abcdef123456'],
      now,
      'UTC',
    );
    expect(utf8Length(text)).toBeLessThanOrEqual(DiagnosticRingBuffer.MAX_CRASH_BYTES);
    expect(text).not.toContain('AIzaSyAbCdEfGhIjKlMnOpQrStUvWx');
    expect(text).toContain('<redacted>');

    expect(CrashLogStorage.readRecentCrashIfFresh(text, now - 10 * 60 * 1000, now).action).toBe('use');
    expect(CrashLogStorage.readRecentCrashIfFresh(text, now - 31 * 60 * 1000, now)).toEqual({ action: 'ignore' });
    expect(CrashLogStorage.readRecentCrashIfFresh(text, now - 25 * 60 * 60 * 1000, now)).toEqual({ action: 'delete' });
  });

  it('purge of stale files preserves fresh sibling image and log files', () => {
    const now = iso('2026-12-12T10:00:00.000Z');
    const stale = CrashLogStorage.staleFiles(
      [
        { name: 'old_image.jpg', lastModifiedMs: now - 25 * 60 * 60 * 1000 },
        { name: 'wa2port_feedback_1.png', lastModifiedMs: now - 5_000 },
        { name: 'wa2port-android-diag-20261212-100000.txt', lastModifiedMs: now - 1_000 },
      ],
      now,
    );
    expect(stale).toEqual(['old_image.jpg']);
  });
});

describe('LogcatThreadtimeParser', () => {
  it('handles Jan 1 year rollover, window, continuation and redaction', () => {
    const nowMs = Date.parse('2026-01-01T00:03:00.000+09:00');
    const lines = [
      '--------- beginning of main',
      '12-31 23:48:00.000  1234  1234 E WA2     : stale error',
      '    at com.wa2port.OldFrame(Old.kt:1)',
      '12-31 23:59:30.500  1234  1234 W WA2     : sync Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret',
      '    at com.wa2port.Sync(Sync.kt:42)',
      '01-01 00:02:00.123  1234  1234 I WA2     : ok',
    ];
    const filtered = LogcatThreadtimeParser.filterAndRedact(lines, nowMs, 600_000, 'Asia/Tokyo');
    expect(filtered.length, JSON.stringify(filtered)).toBe(3);
    expect(filtered[0]).toContain('12-31 23:59:30.500');
    expect(filtered[0]).toContain('Authorization: Bearer <redacted>');
    expect(filtered[0]).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(filtered[1]).toBe('    at com.wa2port.Sync(Sync.kt:42)');
    expect(filtered[2]).toContain('01-01 00:02:00.123');
  });
});

describe('Zero-Leak Logging Rule (bridge payloads)', () => {
  // Realistic secrets in the shapes the bridge sees (camelCase keys the redactor cannot know).
  const SECRETS = [
    'gk-AIzaSyZZZZZZZZZZZZZZZZZZZZZZZZZZZ9',
    'vertexSaPrivateKeyMIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
    'vtx-access-token-value-123456',
    'sk-openaiKeyValue9876543210abcdef',
    'X-Custom-Secret-Header-Value-42',
    '1//0gRefreshTokenValueForDrive',
    'davPassw0rdValue!',
    'GOCSPX-clientSecretValue777',
    'oauthCodeValue-abc123',
    'responseBodySecretPayload',
  ];
  const legacyExportResult = {
    platform: 'android',
    hasLegacyData: true,
    settingsJson: JSON.stringify({ geminiApiKey: SECRETS[0], openAIApiKey: SECRETS[3], textScale: 100 }),
    aiSettingsJson: JSON.stringify({ extraHeaders: { 'X-Custom': SECRETS[4] } }),
    aiControllerPrefsJson: null,
    secrets: {
      'ai.geminiApiKey': SECRETS[0],
      'ai.vertexServiceAccountJson': JSON.stringify({ private_key: SECRETS[1], client_email: 'sa@example.iam' }),
      'ai.vertexAccessToken': SECRETS[2],
      'ai.openAIApiKey': SECRETS[3],
      'ai.extraHeaders': JSON.stringify({ 'X-Custom': SECRETS[4] }),
      'sync.oauthCredentialsJson': JSON.stringify({ refreshToken: SECRETS[5], clientSecret: SECRETS[7] }),
      'sync.webdavCredentialsJson': JSON.stringify({ url: 'https://dav.example.org', username: 'u', password: SECRETS[6] }),
    },
    prefs: { agentFeedbackEmail: 'someone@example.org' },
  };

  function exercise(ring: DiagnosticRingBuffer): void {
    const log = (m: string, args: unknown, result?: unknown, error?: unknown) => {
      ring.log('BRIDGE', BridgeLogPolicy.describeCall(m, args));
      ring.log('BRIDGE', BridgeLogPolicy.describeResult(m, result, error));
    };
    log('legacyExport', undefined, legacyExportResult);
    for (const [k, v] of Object.entries(legacyExportResult.secrets)) {
      log('secureSet', { key: k, value: v });
      log('secureGet', { key: k }, { value: v });
    }
    log('secureRemove', { key: 'ai.geminiApiKey' });
    log('secureGet', { key: 'ai.openAIApiKey' }, undefined, new Error(`mismatch: ${SECRETS[3]}`));
    log('authSession', { url: `https://accounts.example.com/o/oauth2/auth?code=${SECRETS[8]}`, callbackScheme: 'wa2port' }, {
      callbackUrl: `wa2port:/cb?code=${SECRETS[8]}`,
    });
    log(
      'httpRequest',
      {
        method: 'POST',
        url: `https://generativelanguage.example.com/v1beta/models/x:generateContent?key=${SECRETS[0]}`,
        headers: { Authorization: `Bearer ${SECRETS[2]}`, 'x-goog-api-key': SECRETS[0], 'X-Custom': SECRETS[4] },
        bodyBase64: btoa(JSON.stringify({ apiKey: SECRETS[3] })),
      },
      { status: 200, headers: { 'set-cookie': SECRETS[9] }, bodyBase64: btoa(SECRETS[9]!) },
    );
    log('httpRequest', { method: 'PROPFIND', url: `https://u:${SECRETS[6]}@dav.example.org/wa2/` }, undefined, {
      code: 'HTTP_401',
      message: `denied ${SECRETS[9]}`,
    });
    log('downloadFile', { url: `https://cdn.example.org/pack.wa2ai?token=${SECRETS[5]}`, headers: { Authorization: SECRETS[2] } }, {
      status: 206,
    });
    log('setKeepAwake', { enabled: true });
    log('listResources', { subdir: 'IC' });
  }

  it('ring buffer, recent lines and export report never contain any secret', () => {
    const now = iso('2026-12-12T10:00:00.000Z');
    const ring = new DiagnosticRingBuffer(2000, 256 * 1024, () => now, () => 'UTC');
    exercise(ring);
    const lines = ring.recentLines(1000);
    expect(lines.length).toBeGreaterThan(20);
    const report = Wa2DiagLog.buildExportReport({
      subject: 's',
      versionName: '2.0.0',
      versionCode: 200,
      osInfo: 'os',
      deviceInfo: 'dev',
      locale: 'en',
      ringBuffer: ring,
      nowMs: now,
      uptimeSec: 1,
      timeZone: 'UTC',
    });
    const crash = CrashLogStorage.formatCrash('main', 'Error: x', lines.slice(-40), now, 'UTC');
    for (const haystack of [lines.join('\n'), report, crash]) {
      for (const s of SECRETS) expect(haystack.includes(s), `leaked ${s}`).toBe(false);
      expect(haystack.includes(btoa(SECRETS[9]!))).toBe(false);
    }
    // Lines stay useful: method names, sanitized endpoints, status codes.
    const all = lines.join('\n');
    expect(all).toContain('legacyExport(<withheld>)');
    expect(all).toContain('secureSet(<withheld>)');
    expect(all).toContain('secureGet failed: Error');
    expect(all).toContain('authSession(<withheld>)');
    expect(all).toContain('httpRequest POST https://generativelanguage.example.com/v1beta/models/x:generateContent headers=3');
    expect(all).toContain('httpRequest -> 200');
    expect(all).toContain('httpRequest failed: HTTP_401');
    expect(all).toContain('downloadFile GET https://cdn.example.org/pack.wa2ai headers=1');
    expect(all).toContain('setKeepAwake(enabled=true)');
    expect(all).toContain('listResources(subdir=IC)');
  });

  it('sanitizeUrlForLog drops userinfo, query and fragment', () => {
    expect(sanitizeUrlForLog('https://u:p@h.example/a/b?key=1#f')).toBe('https://h.example/a/b');
    expect(sanitizeUrlForLog('HTTPS://h.example')).toBe('https://h.example');
    expect(sanitizeUrlForLog(undefined)).toBe('?');
    expect(sanitizeUrlForLog('not a url?key=zz')).toBe('not a url');
  });
});
