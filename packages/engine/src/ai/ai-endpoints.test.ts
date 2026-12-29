import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AUTH_STYLE_BEARER,
  AUTH_STYLE_QUERY,
  AiEndpoints,
  AiSettings,
  DEFAULT_AI_PROVIDER_SETTINGS,
  DEFAULT_MODEL,
  LEGACY_VERTEX_PROJECT_SHA256,
  MODEL_PRESETS,
  PROVIDER_OPENAI_COMPATIBLE,
  PROVIDER_VERTEX_AI,
  VERTEX_AUTH_EXPRESS,
  isLegacyVertexProjectDefault,
  resetLegacyVertexProject,
  type AiProviderSettings,
} from './ai-endpoints.js';
import { sha256Hex } from '../util/sha256.js';
import { utf8Encode } from '../util/kt.js';

/**
 * Port of `AiEndpointsTest.kt`. v2 defaults `vertexProject` to "" (the legacy Android default is
 * matched by SHA-256 only and never embedded), so Vertex URL tests use an explicit demo project.
 */
const S = (p: Partial<AiProviderSettings> = {}): AiProviderSettings => ({ ...DEFAULT_AI_PROVIDER_SETTINGS, ...p });
const m = DEFAULT_MODEL;
const P = 'demo-project';
const gem = S({ geminiApiKey: 'K' });
const vtx = S({ providerType: PROVIDER_VERTEX_AI, vertexServiceAccountJson: '{}', vertexProject: P });
const url = (s: AiProviderSettings) => AiEndpoints.generateContentUrl(s);
const copy = (s: AiProviderSettings, p: Partial<AiProviderSettings>) => ({ ...s, ...p });

describe('AiEndpoints', () => {
  it('gemini default', () => {
    expect(DEFAULT_MODEL).toBe('gemini-3.5-flash-lite');
    expect(MODEL_PRESETS).toEqual(['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
    expect(url(gem)).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`);
    const h = AiEndpoints.headers(gem);
    expect(h.get('x-goog-api-key')).toBe('K');
    expect(h.get('Content-Type')).toBe('application/json');
    expect(h.has('Authorization')).toBe(false);
  });

  it('custom base URL variants', () => {
    const expected = `https://p.example.com/v1beta/models/${m}:generateContent`;
    for (const b of [
      'https://p.example.com',
      'https://p.example.com/',
      'https://p.example.com///',
      'https://p.example.com/v1beta',
      'https://p.example.com/v1beta/',
      '  https://p.example.com/V1BETA/ \n',
      'HTTPS://p.example.com',
    ]) {
      expect(url(copy(gem, { customBaseUrl: b })), JSON.stringify(b)).toBe(expected);
    }
    expect(url(copy(gem, { customBaseUrl: 'p.example.com/gemini' }))).toBe(`https://p.example.com/gemini/v1beta/models/${m}:generateContent`);
    expect(AiEndpoints.headers(copy(gem, { customBaseUrl: 'https://p.example.com' })).get('x-goog-api-key')).toBe('K');
  });

  it('API version setting and pasted version', () => {
    expect(url(copy(gem, { customBaseUrl: 'https://p.example.com', geminiApiVersion: 'v1' }))).toBe(
      `https://p.example.com/v1/models/${m}:generateContent`,
    );
    expect(url(copy(gem, { customBaseUrl: 'https://p.example.com/v1' }))).toBe(`https://p.example.com/v1/models/${m}:generateContent`);
    expect(url(copy(gem, { customBaseUrl: 'https://p.example.com/v1alpha/' }))).toBe(
      `https://p.example.com/v1alpha/models/${m}:generateContent`,
    );
    expect(AiEndpoints.pastedVersion('https://p.example.com/v1/')).toBe('v1');
    expect(AiEndpoints.pastedVersion('https://p.example.com')).toBeNull();
  });

  it('normalize edge cases', () => {
    const n = AiEndpoints.normalizeBaseUrl;
    expect(n('https://p.example.com/v1beta/models/gemini-x:generateContent?key=SECRET')).toBe('https://p.example.com');
    expect(n('https://p.example.com/proxy/v1/projects/p/locations/global/publishers/google/models/x:generateContent')).toBe(
      'https://p.example.com/proxy',
    );
    expect(n('https://p.example.com#frag')).toBe('https://p.example.com');
    expect(n('https://v1.example.com')).toBe('https://v1.example.com');
    expect(n('https://h/foo-v1')).toBe('https://h/foo-v1');
    expect(n('https://p.example.com/vertex/v1beta1')).toBe('https://p.example.com/vertex');
    expect(n('https://[::1]:8443/x')).toBe('https://[::1]:8443/x');
    expect(n('http://10.0.2.2:8080/')).toBe('http://10.0.2.2:8080');
    expect(n('h:8443/a/b/')).toBe('https://h:8443/a/b');
    expect(n('   ')).toBe('');
  });

  it('query key and bearer styles', () => {
    const q = copy(gem, { customBaseUrl: 'https://p.example.com', proxyAuthStyle: AUTH_STYLE_QUERY });
    expect(url(q)).toBe(`https://p.example.com/v1beta/models/${m}:generateContent?key=K`);
    expect(AiEndpoints.headers(q).has('x-goog-api-key')).toBe(false);
    expect(AiEndpoints.headers(q).has('Authorization')).toBe(false);
    const b = copy(gem, { customBaseUrl: 'https://p.example.com', proxyAuthStyle: AUTH_STYLE_BEARER });
    expect(url(b)).toBe(`https://p.example.com/v1beta/models/${m}:generateContent`);
    expect(AiEndpoints.headers(b).get('Authorization')).toBe('Bearer K');
    expect(AiEndpoints.headers(b).has('x-goog-api-key')).toBe(false);
  });

  it('vertex URLs', () => {
    expect(url(vtx)).toBe(`https://aiplatform.googleapis.com/v1/projects/${P}/locations/global/publishers/google/models/${m}:generateContent`);
    expect(url(copy(vtx, { vertexLocation: 'us-central1' }))).toBe(
      `https://us-central1-aiplatform.googleapis.com/v1/projects/${P}/locations/us-central1/publishers/google/models/${m}:generateContent`,
    );
    const express = copy(vtx, { vertexAuthMode: VERTEX_AUTH_EXPRESS, vertexApiKey: 'K' });
    expect(url(express)).toBe(`https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=K`);
    expect(AiEndpoints.headers(express, 'ignored').has('Authorization')).toBe(false);
    expect(url(copy(vtx, { customBaseUrl: 'https://vp.example.com/v1/' }))).toBe(
      `https://vp.example.com/v1/projects/${P}/locations/global/publishers/google/models/${m}:generateContent`,
    );
    expect(url(copy(vtx, { customBaseUrl: 'vp.example.com', vertexLocation: 'asia-northeast1' }))).toBe(
      `https://vp.example.com/v1/projects/${P}/locations/asia-northeast1/publishers/google/models/${m}:generateContent`,
    );
    expect(AiEndpoints.headers(vtx, 'TOKEN').get('Authorization')).toBe('Bearer TOKEN');
  });

  it('extra headers', () => {
    const s = copy(gem, { extraHeaders: 'X-Proxy-Token: {apiKey}\nbad line\nBad Name: x\n: novalue\nX-Evil: a\rInjected: b\nx-goog-api-key: OVERRIDE' });
    const h = AiEndpoints.headers(s);
    expect(h.get('X-Proxy-Token')).toBe('K');
    expect([...h.keys()].some((k) => k.includes(' '))).toBe(false);
    expect(h.get('X-Evil')).toBe('a');
    expect(h.get('Injected')).toBe('b');
    expect(h.get('x-goog-api-key')).toBe('OVERRIDE');
    expect([...h.values()].every((v) => !/[\r\n]/.test(v))).toBe(true);
    expect(AiEndpoints.headers(S({ geminiApiKey: ' K2\r\n' })).get('x-goog-api-key')).toBe('K2');
  });

  it('configuration and redaction', () => {
    expect(AiSettings.isConfigured(S())).toBe(false);
    expect(AiSettings.isConfigured(gem)).toBe(true);
    expect(AiSettings.isConfigured(S({ customBaseUrl: 'https://p' }))).toBe(true);
    expect(AiSettings.isConfigured(copy(vtx, { vertexServiceAccountJson: '' }))).toBe(false);
    expect(AiSettings.isConfigured(copy(vtx, { vertexProject: '' }))).toBe(false);
    expect(AiSettings.isConfigured(copy(vtx, { vertexProject: '', vertexAuthMode: VERTEX_AUTH_EXPRESS, vertexApiKey: 'k' }))).toBe(true);
    const str = AiSettings.describe(S({ geminiApiKey: 'SECRET-KEY', vertexAccessToken: 'TOK', vertexApiKey: 'VK', openaiApiKey: 'OAK' }));
    expect(str.includes('SECRET-KEY') || str.includes('TOK') || str.includes('VK,') || str.includes('OAK')).toBe(false);
    expect(AiSettings.connectionWarning(S({ customBaseUrl: 'http://10.0.2.2:8080' }))).toBeNull();
    expect(AiSettings.connectionWarning(S({ customBaseUrl: 'http://192.168.1.2:8080' }))).not.toBeNull();
    expect(AiEndpoints.hostOf('https://p.example.com:443/v1?key=x')).toBe('p.example.com');
    expect(AiEndpoints.redactUrl('https://h/x?key=abc&alt=sse')).toBe('https://h/x?key=***&alt=sse');
  });

  it('unicode invisible char and proxy sanitization', () => {
    const dirtyKey = '\uFEFF\u200BAIzaSy_TEST\u200E\u00A0\u3000\u2060\r\n';
    expect(AiEndpoints.sanitizeValue(dirtyKey)).toBe('AIzaSy_TEST');
    const cfProxy = S({
      geminiApiKey: dirtyKey,
      customBaseUrl: ' \u200Bhttps://gemini.proxy.example.dev/\uFEFF ',
      model: '\u200Bmodels/gemini-3.5-flash-lite\u00A0',
    });
    expect(url(cfProxy)).toBe('https://gemini.proxy.example.dev/v1beta/models/gemini-3.5-flash-lite:generateContent');
    const h = AiEndpoints.headers(cfProxy);
    expect(h.get('Content-Type')).toBe('application/json');
    expect(h.get('x-goog-api-key')).toBe('AIzaSy_TEST');
    expect(url(copy(cfProxy, { proxyAuthStyle: AUTH_STYLE_QUERY }))).toBe(
      'https://gemini.proxy.example.dev/v1beta/models/gemini-3.5-flash-lite:generateContent?key=AIzaSy_TEST',
    );
    const expressDirty = copy(vtx, { vertexAuthMode: VERTEX_AUTH_EXPRESS, vertexApiKey: dirtyKey, model: 'gemini-3.8-flash\u200B' });
    expect(url(expressDirty)).toBe('https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.8-flash:generateContent?key=AIzaSy_TEST');
    expect(AiSettings.withNormalizedModel(S({ model: 'gemini-2.5-flash' })).model).toBe(DEFAULT_MODEL);
    expect(AiSettings.withNormalizedModel(S({ model: 'gemini-2.0-flash-exp' })).model).toBe(DEFAULT_MODEL);
    expect(AiSettings.withNormalizedModel(S({ model: 'gemini-3.8-flash' })).model).toBe('gemini-3.8-flash');
    expect(AiSettings.isConfigured(S({ geminiApiKey: '\u200B\uFEFF' }))).toBe(false);
  });

  it('vertexLocation outside [a-z0-9-] is rejected and never reaches the hostname', () => {
    for (const bad of ['evil.example.com/x?', 'us-central1.attacker', 'US-CENTRAL1', 'a@b', 'x:443']) {
      const s = copy(vtx, { vertexLocation: bad });
      expect(AiSettings.validationError(s), bad).not.toBeNull();
      expect(AiSettings.isConfigured(s)).toBe(false);
      const u = url(s);
      expect(u.startsWith('https://aiplatform.googleapis.com/'), u).toBe(true);
      expect(u).toContain('/locations/global/');
    }
    expect(AiSettings.isConfigured(copy(vtx, { vertexLocation: ' asia-northeast1 ' }))).toBe(true);
    expect(AiSettings.isConfigured(copy(vtx, { vertexLocation: '' }))).toBe(true);
  });

  it('openai-compatible provider requires a base URL and uses Bearer auth', () => {
    const o = S({ providerType: PROVIDER_OPENAI_COMPATIBLE, openaiApiKey: 'OK', model: 'gpt-x' });
    expect(AiSettings.isConfigured(o)).toBe(false);
    const ob = copy(o, { customBaseUrl: 'https://api.example.com/v1/chat/completions' });
    expect(AiSettings.isConfigured(ob)).toBe(true);
    expect(AiEndpoints.normalizeBaseUrl(ob.customBaseUrl)).toBe('https://api.example.com');
  });
});

describe('legacy vertexProject default reset (SHA-256 only)', () => {
  it('v2 default is empty and never matches', () => {
    expect(DEFAULT_AI_PROVIDER_SETTINGS.vertexProject).toBe('');
    expect(isLegacyVertexProjectDefault('')).toBe(false);
    expect(isLegacyVertexProjectDefault(null)).toBe(false);
    expect(isLegacyVertexProjectDefault('my-own-project')).toBe(false);
    const kept = resetLegacyVertexProject({ vertexProject: 'my-own-project', x: 1 });
    expect(kept.reset).toBe(false);
    expect(kept.value.vertexProject).toBe('my-own-project');
  });

  it('digest is a well-formed SHA-256 and matching uses UTF-8 SHA-256', () => {
    expect(LEGACY_VERTEX_PROJECT_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(utf8Encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  // Cross-checks against the legacy Kotlin source while it still exists (removed in M3).
  const here = path.dirname(fileURLToPath(import.meta.url));
  const kt = path.resolve(here, '../../../../core/src/main/kotlin/com/wa2port/core/ai/AiProviderSettings.kt');
  const legacy = fs.existsSync(kt) ? /val vertexProject: String = "([^"]+)"/.exec(fs.readFileSync(kt, 'utf8'))?.[1] ?? null : null;
  it.skipIf(legacy === null)('resets exactly the legacy Android default', () => {
    expect(isLegacyVertexProjectDefault(legacy)).toBe(true);
    const r = resetLegacyVertexProject({ ...DEFAULT_AI_PROVIDER_SETTINGS, vertexProject: legacy! });
    expect(r.reset).toBe(true);
    expect(r.value.vertexProject).toBe('');
    expect(isLegacyVertexProjectDefault(`${legacy} `)).toBe(false);
  });
});
