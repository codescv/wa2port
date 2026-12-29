import { webcrypto } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { ServiceAccountJwt, ServiceAccountTokenProvider } from './service-account-jwt.js';
import { AiException } from './ai-model.js';
import { Wa2I18n } from '../i18n/strings.js';
import { base64UrlDecode } from '../util/base64.js';
import { utf8Decode, utf8Encode } from '../util/kt.js';
import { FakeTransport } from './__tests__/fake-transport.js';
import { saFixture, type SaFixture } from './__tests__/sa-fixture.js';

/** Port of `ServiceAccountJwtTest.kt` (WebCrypto RS256; key pair generated per run). */
let fx: SaFixture;
beforeAll(async () => {
  fx = await saFixture();
});

const b64 = (s: string): string => utf8Decode(base64UrlDecode(s));

async function rejectsWith(p: Promise<unknown> | (() => unknown)): Promise<AiException> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    expect(e).toBeInstanceOf(AiException);
    return e as AiException;
  }
  throw new Error('expected AiException');
}

describe('ServiceAccountJwt', () => {
  it('parses Google JSON', async () => {
    const k = ServiceAccountJwt.parse(fx.saJson());
    expect(k.clientEmail).toBe('bot@demo-project.iam.gserviceaccount.com');
    expect(k.privateKeyId).toBe('kid123');
    expect(k.projectId).toBe('demo-project');
    for (const bad of [
      'nope',
      '{}',
      '{"type":"authorized_user","client_email":"a","private_key":"-----BEGIN PRIVATE KEY-----"}',
      '{"client_email":"a","private_key":"zzz"}',
    ]) {
      expect((await rejectsWith(() => ServiceAccountJwt.parse(bad))).code, bad).toBe('AUTH');
    }
  });

  it('token_uri must be https', async () => {
    const base = JSON.parse(fx.saJson());
    for (const bad of ['http://oauth2.googleapis.com/token', 'ftp://x/y', 'javascript:alert(1)', 'https://user@evil.example/t', 'https:///nohost']) {
      expect((await rejectsWith(() => ServiceAccountJwt.parse(JSON.stringify({ ...base, token_uri: bad })))).code, bad).toBe('AUTH');
    }
    expect(ServiceAccountJwt.parse(JSON.stringify({ ...base, token_uri: undefined })).tokenUri).toBe('https://oauth2.googleapis.com/token');
    expect(ServiceAccountJwt.parse(JSON.stringify({ ...base, token_uri: 'https://tok.example.com:8443/t' })).tokenUri).toBe('https://tok.example.com:8443/t');
  });

  it('PEM parsing', async () => {
    const der = ServiceAccountJwt.pemToDer(fx.pem().replace(/\n/g, '\\n'));
    expect(Array.from(der)).toEqual(Array.from(fx.pkcs8));
    const pkcs1 = await rejectsWith(() => ServiceAccountJwt.pemToDer('-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----'));
    expect(pkcs1.message).toContain('PKCS#8');
    await rejectsWith(() => ServiceAccountJwt.pemToDer('-----BEGIN PRIVATE KEY-----\n!!!!\n-----END PRIVATE KEY-----'));
  });

  it('signs verifiable RS256', async () => {
    const key = ServiceAccountJwt.parse(fx.saJson());
    const now = 1_700_000_000_000;
    const jwt = await ServiceAccountJwt.signJwt(key, now);
    const [h, p, s] = jwt.split('.') as [string, string, string];
    const header = JSON.parse(b64(h));
    const payload = JSON.parse(b64(p));
    expect(header.alg).toBe('RS256');
    expect(header.typ).toBe('JWT');
    expect(header.kid).toBe('kid123');
    expect(payload.iss).toBe(key.clientEmail);
    expect(payload.aud).toBe(key.tokenUri);
    expect(payload.scope).toBe(ServiceAccountJwt.CLOUD_PLATFORM_SCOPE);
    expect(payload.iat).toBe(now / 1000 - 30);
    expect(payload.exp - payload.iat).toBe(3600);
    const ok = await webcrypto.subtle.verify('RSASSA-PKCS1-v1_5', fx.publicKey, base64UrlDecode(s), utf8Encode(`${h}.${p}`));
    expect(ok).toBe(true);
    expect(/[=+/]/.test(jwt)).toBe(false);
  });

  it('token provider caches and refreshes', async () => {
    let clock = 1_000_000;
    const t = new FakeTransport('{"access_token":"T1","expires_in":3600}', '{"access_token":"T2","expires_in":"3600"}');
    const p = new ServiceAccountTokenProvider(fx.saJson('https://tok.example.com/token'), t, () => clock);
    expect(await p.token()).toBe('T1');
    clock += 3_000_000;
    expect(await p.token()).toBe('T1');
    expect(t.calls.length).toBe(1);
    clock += 600_000;
    expect(await p.token()).toBe('T2');
    expect(t.calls.length).toBe(2);
    const call = t.calls[0]!;
    expect(call.url).toBe('https://tok.example.com/token');
    expect(call.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    const form = Object.fromEntries(
      call.body.split('&').map((kv) => {
        const i = kv.indexOf('=');
        return [kv.slice(0, i), decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '))];
      }),
    );
    expect(form['grant_type']).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(form['assertion']!.split('.').length).toBe(3);
    expect(p.keyFingerprint).not.toBe('');
  });

  it('token provider errors', async () => {
    const deniedBody = { status: 400, body: '{"error":"invalid_grant","error_description":"Invalid JWT Signature."}' };
    const prev = Wa2I18n.currentLanguage;
    try {
      Wa2I18n.currentLanguage = 'ZH';
      const e = await rejectsWith(new ServiceAccountTokenProvider(fx.saJson(), new FakeTransport(deniedBody)).token());
      expect(e.code).toBe('AUTH');
      expect(e.message).toContain('设备时间');
      Wa2I18n.currentLanguage = 'EN';
      const eEn = await rejectsWith(new ServiceAccountTokenProvider(fx.saJson(), new FakeTransport(deniedBody)).token());
      expect(eEn.message.toLowerCase()).toContain('device clock');
    } finally {
      Wa2I18n.currentLanguage = prev;
    }
    expect((await rejectsWith(new ServiceAccountTokenProvider(fx.saJson(), new FakeTransport('{"foo":1}')).token())).code).toBe('AUTH');
    const net = await rejectsWith(new ServiceAccountTokenProvider(fx.saJson(), new FakeTransport(new Error('down')), Date.now, true).token());
    expect(net.code).toBe('NETWORK');
    expect(net.message).toContain('oauth2.googleapis.com');
  });
});
