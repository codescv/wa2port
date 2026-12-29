import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HttpPolicyError,
  createCapacitorHttpTransport,
  createWebHttpTransport,
  encodeBase64,
  hasCredentialHeaders,
  validateHttpRequestPolicy,
  validateHttpUrl,
  validateRedirectTransition,
} from './index.js';

describe('http-policy & transports', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Test': 'ok' });
        res.end('hello-wa2');
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/ok' });
        res.end();
        return;
      }
      if (req.url === '/big') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(Buffer.alloc(1024, 0x41));
        return;
      }
      if (req.url === '/dav' && req.method === 'PROPFIND') {
        res.writeHead(207, { 'Content-Type': 'application/xml' });
        res.end('<d:multistatus xmlns:d="DAV:"></d:multistatus>');
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('enforces HTTPS-only except localhost/127.0.0.1/10.0.2.2 and rejects userInfo', () => {
    expect(validateHttpUrl('https://api.github.com/repos/codescv/wa2port').protocol).toBe('https:');
    expect(validateHttpUrl('http://localhost:8080/test').hostname).toBe('localhost');
    expect(validateHttpUrl('http://127.0.0.1:9000/test').hostname).toBe('127.0.0.1');
    expect(validateHttpUrl('http://10.0.2.2:9000/test').hostname).toBe('10.0.2.2');

    expect(() => validateHttpUrl('http://example.com/api')).toThrow(HttpPolicyError);
    expect(() => validateHttpUrl('file:///etc/passwd')).toThrow(HttpPolicyError);
    expect(() => validateHttpUrl('https://user:pass@example.com/api')).toThrow(HttpPolicyError);
    expect(() => validateHttpUrl('https://example.com/a\r\nb')).toThrow(HttpPolicyError);
  });

  it('defaults followRedirects=false and forbids redirects when credential headers are present', () => {
    const p1 = validateHttpRequestPolicy({ method: 'GET', url: 'https://example.com' });
    expect(p1.followRedirects).toBe(false);

    expect(hasCredentialHeaders({ Authorization: 'Bearer tok' })).toBe(true);
    expect(hasCredentialHeaders({ 'x-goog-api-key': 'k' })).toBe(true);
    expect(hasCredentialHeaders({ 'API-Key': 'k' })).toBe(true);
    expect(hasCredentialHeaders({ Cookie: 'sid=1' })).toBe(true);
    expect(hasCredentialHeaders({ Accept: 'application/json' })).toBe(false);

    expect(() =>
      validateHttpRequestPolicy({
        method: 'GET',
        url: 'https://example.com',
        headers: { Authorization: 'Bearer secret' },
        followRedirects: true,
      }),
    ).toThrow(HttpPolicyError);

    expect(() =>
      validateRedirectTransition(
        new URL('https://github.com/a'),
        'http://127.0.0.1/b',
      ),
    ).toThrow(HttpPolicyError);

    expect(() =>
      validateRedirectTransition(
        new URL('https://github.com/a'),
        'https://objects.githubusercontent.com/b',
        { Authorization: 'Bearer secret' },
      ),
    ).toThrow(HttpPolicyError);
  });

  it('web transport handles loopback GET/PROPFIND, manual redirects, and maxResponseBytes', async () => {
    const http = createWebHttpTransport();
    const ok = await http.send({ method: 'GET', url: `${baseUrl}/ok` });
    expect(ok.status).toBe(200);
    expect(ok.bodyText).toBe('hello-wa2');
    expect(ok.headers['x-test']).toBe('ok');

    // Default followRedirects=false returns 302 directly.
    const redir = await http.send({ method: 'GET', url: `${baseUrl}/redirect` });
    expect(redir.status).toBe(302);

    // Explicit followRedirects=true with NO credentials follows loopback redirect.
    const followed = await http.send({
      method: 'GET',
      url: `${baseUrl}/redirect`,
      followRedirects: true,
    });
    expect(followed.status).toBe(200);
    expect(followed.bodyText).toBe('hello-wa2');

    // WebDAV PROPFIND works cleanly.
    const dav = await http.send({
      method: 'PROPFIND',
      url: `${baseUrl}/dav`,
      headers: { Depth: '0' },
    });
    expect(dav.status).toBe(207);

    // Enforces maxResponseBytes ceiling.
    await expect(
      http.send({ method: 'GET', url: `${baseUrl}/big`, maxResponseBytes: 128 }),
    ).rejects.toThrow(/maxResponseBytes/);
  });

  it('capacitor transport passes policy-checked options and redacts native errors', async () => {
    const seen: unknown[] = [];
    const transport = createCapacitorHttpTransport({
      async httpRequest(opts) {
        seen.push(opts);
        if (opts.url.includes('fail')) {
          throw new Error('Failed with Authorization: Bearer topsecret12345678');
        }
        return {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
          bodyBase64: encodeBase64(new TextEncoder().encode('{"ok":true}')),
        };
      },
    });

    const res = await transport.send({
      method: 'POST',
      url: 'https://example.com/api',
      headers: { 'X-Goog-Api-Key': 'secret-key' },
      body: '{"hi":1}',
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.bodyText).toBe('{"ok":true}');
    expect((seen[0] as { followRedirects: boolean }).followRedirects).toBe(false);

    await expect(
      transport.send({ method: 'GET', url: 'https://example.com/fail' }),
    ).rejects.toThrow(/<redacted>/);

    // Removes AbortSignal listener in finally so signals never leak listeners.
    let added = 0;
    let removed = 0;
    const fakeSignal = {
      aborted: false,
      addEventListener() {
        added += 1;
      },
      removeEventListener() {
        removed += 1;
      },
    } as unknown as AbortSignal;
    await transport.send({ method: 'GET', url: 'https://example.com/ok' }, fakeSignal);
    expect(added).toBe(1);
    expect(removed).toBe(1);

    // Web transport handles opaqueredirect explicitly (never silently status 0).
    const opaqueResp = { type: 'opaqueredirect', status: 0, headers: new Headers() } as Response;
    const webTransport = createWebHttpTransport(async () => opaqueResp);
    const blocked = await webTransport.send({ method: 'GET', url: 'https://example.com/r' });
    expect(blocked.status).toBe(302);
    await expect(
      webTransport.send({ method: 'GET', url: 'https://example.com/r', followRedirects: true }),
    ).rejects.toThrow(/Opaque redirect/i);
  });
});
