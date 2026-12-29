import { beforeAll, describe, expect, it } from 'vitest';
import { AiClient, TransportError } from './ai-client.js';
import { AiException, AiPersonas, type FollowUpMessage } from './ai-model.js';
import { AiSampleExplanation } from './ai-sample.js';
import {
  DEFAULT_AI_PROVIDER_SETTINGS,
  DEFAULT_MODEL,
  PROVIDER_OPENAI_COMPATIBLE,
  PROVIDER_VERTEX_AI,
  VERTEX_AUTH_ACCESS_TOKEN,
  type AiProviderSettings,
} from './ai-endpoints.js';
import { ExplainCache, MemoryCacheStore } from './explain-cache.js';
import { INVALID_JSON_NUDGE } from './wa2-explain-prompts.js';
import { Wa2I18n } from '../i18n/strings.js';
import { FakeTransport } from './__tests__/fake-transport.js';
import { saFixture, type SaFixture } from './__tests__/sa-fixture.js';

/** Port of `GeminiAiClientTest.kt` (+ OpenAI-compatible request/response shape). */
const S = (p: Partial<AiProviderSettings> = {}): AiProviderSettings => ({ ...DEFAULT_AI_PROVIDER_SETTINGS, ...p });

const e = AiSampleExplanation.RAW;
const sampleJson = JSON.stringify({
  translation: e.translation,
  literalTranslation: e.literalTranslation,
  officialTranslationNote: e.officialTranslationNote,
  register: 'casual',
  ruby: e.ruby.map((r) => (r.ruby != null ? { base: r.base, ruby: r.ruby } : { base: r.base })),
  chunks: e.chunks.map((c) => ({ surface: c.surface, reading: c.reading, textbookForm: c.textbookForm, role: c.role, meaning: c.meaning, vocab: [] })),
  grammar: [],
});
const req = AiSampleExplanation.request(5);
const client = (s: AiProviderSettings, t: FakeTransport, clock = 100, fx?: SaFixture) =>
  new AiClient(() => s, t, { now: () => clock, ...(fx ? {} : {}) });

async function rejects(p: Promise<unknown>): Promise<AiException> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AiException);
    return err as AiException;
  }
  throw new Error('expected AiException');
}

function withLang<T>(lang: 'ZH' | 'EN', f: () => Promise<T>): Promise<T> {
  const prev = Wa2I18n.currentLanguage;
  Wa2I18n.currentLanguage = lang;
  return f().finally(() => {
    Wa2I18n.currentLanguage = prev;
  });
}

let fx: SaFixture;
beforeAll(async () => {
  fx = await saFixture();
});

describe('AiClient (Gemini / Vertex)', () => {
  it('custom base URL reaches transport for all three calls', async () => {
    const s = S({ geminiApiKey: 'K', customBaseUrl: 'https://proxy.example.com/v1beta/' });
    const t = new FakeTransport(FakeTransport.geminiBody('OK'), FakeTransport.geminiBody(sampleJson), FakeTransport.geminiBody('因为…'));
    const c = client(s, t);
    expect((await c.testConnection()).ok).toBe(true);
    const expl = await c.explainSentence(req, null);
    const answer = await c.askFollowUp(expl, [], '为什么？', AiPersonas.SETSUNA, null);
    expect(answer.text).toBe('因为…');
    expect(t.calls.length).toBe(3);
    for (const call of t.calls) {
      expect(call.url).toBe(`https://proxy.example.com/v1beta/models/${DEFAULT_MODEL}:generateContent`);
      expect(call.headers['x-goog-api-key']).toBe('K');
      expect(call.headers['Content-Type']).toBe('application/json');
    }
  });

  it('vertex access token headers', async () => {
    const s = S({
      providerType: PROVIDER_VERTEX_AI,
      vertexAuthMode: VERTEX_AUTH_ACCESS_TOKEN,
      vertexAccessToken: 'fake-access-token',
      vertexLocation: 'us-central1',
      vertexProject: 'demo-project',
    });
    const t = new FakeTransport(FakeTransport.geminiBody('OK'));
    expect((await client(s, t).testConnection()).ok).toBe(true);
    expect(t.calls[0]!.headers['Authorization']).toBe('Bearer fake-access-token');
    expect(t.calls[0]!.url.startsWith('https://us-central1-aiplatform.googleapis.com/v1/projects/demo-project/locations/us-central1/')).toBe(true);
  });

  it('vertex service account exchanges token once and reuses it', async () => {
    const s = S({ providerType: PROVIDER_VERTEX_AI, vertexServiceAccountJson: fx.saJson('https://tok.example.com/t'), vertexProject: 'demo-project' });
    const t = new FakeTransport('{"access_token":"SA-TOKEN","expires_in":3600}', FakeTransport.geminiBody('OK'), FakeTransport.geminiBody('OK'));
    const c = client(s, t);
    expect((await c.testConnection()).ok).toBe(true);
    expect((await c.testConnection()).ok).toBe(true);
    expect(t.calls.length).toBe(3);
    expect(t.calls[0]!.url).toBe('https://tok.example.com/t');
    expect(t.calls[2]!.headers['Authorization']).toBe('Bearer SA-TOKEN');
  });

  it('explain parses and caches', async () => {
    const cache = new ExplainCache(new MemoryCacheStore());
    const s = S({ geminiApiKey: 'K' });
    const t = new FakeTransport(FakeTransport.geminiBody(sampleJson, 'STOP', 'gemini-3.8-flash-001'));
    const c = client(s, t);
    const ex = await c.explainSentence(req, cache);
    expect(ex.fromCache).toBe(false);
    expect(ex.model).toBe('gemini-3.8-flash-001');
    expect(ex.sentence).toBe(AiSampleExplanation.SENTENCE);
    expect(ex.id).toBe(ExplainCache.keyOf(req, s.model));
    expect(ex.id).toBe(c.cacheKey(req));
    expect(ex.officialCnTranslation).toBe(AiSampleExplanation.OFFICIAL_CN);
    expect(ex.chunks.every((ch) => ch.alignment === 'EXACT')).toBe(true);
    const body = JSON.parse(t.calls[0]!.body);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect('responseSchema' in body.generationConfig).toBe(true);
    // Kotlin Float formatting of the double setting 0.2 (regression: was serialized as 0.0).
    expect(t.calls[0]!.body).toContain('"temperature":0.2');
    const userText: string = body.contents[0].parts[0].text;
    expect(userText.includes('「雪」') && userText.includes('Speaker: 雪菜') && userText.includes('CK-GAL')).toBe(true);
    const again = await c.explainSentence(req, cache);
    expect(again.fromCache).toBe(true);
    expect(t.calls.length).toBe(1);
    expect(again).toEqual({ ...ex, fromCache: true });
  });

  it('invalid JSON retries once with nudge', async () => {
    const t = new FakeTransport(FakeTransport.geminiBody('Sure! here is {broken'), FakeTransport.geminiBody('```json\n' + sampleJson + '\n```'));
    const ex = await client(S({ geminiApiKey: 'K' }), t).explainSentence(req, null);
    expect(ex.sentence).toBe(AiSampleExplanation.SENTENCE);
    expect(t.calls.length).toBe(2);
    const contents = JSON.parse(t.calls[1]!.body).contents;
    expect(contents.length).toBe(3);
    expect(contents[1].role).toBe('model');
    expect(contents[2].parts[0].text).toBe(INVALID_JSON_NUDGE);
  });

  it('MAX_TOKENS skips retry', async () => {
    const t = new FakeTransport(FakeTransport.geminiBody('{"translation":"tru', 'MAX_TOKENS'));
    const err = await withLang('ZH', () => rejects(client(S({ geminiApiKey: 'K' }), t).explainSentence(req, null)));
    expect(err.code).toBe('INVALID_RESPONSE');
    expect(err.message).toContain('截断');
    expect(t.calls.length).toBe(1);
    const eEn = await withLang('EN', () =>
      rejects(client(S({ geminiApiKey: 'K' }), new FakeTransport(FakeTransport.geminiBody('{"translation":"tru', 'MAX_TOKENS'))).explainSentence(req, null)),
    );
    expect(eEn.message.toLowerCase()).toContain('truncated');
  });

  it('HTTP errors map to codes', async () => {
    const s = S({ geminiApiKey: 'K' });
    const auth = await rejects(client(s, new FakeTransport({ status: 401, body: '{"error":{"code":401,"message":"API key expired"}}' })).explainSentence(req, null));
    expect(auth.code).toBe('AUTH');
    expect(auth.message).toBe('API key expired');
    expect(auth.httpStatus).toBe(401);
    const quota = await rejects(client(s, new FakeTransport({ status: 429, body: '{}' })).explainSentence(req, null));
    expect(quota.code).toBe('QUOTA');
  });

  it('transport failures never escape raw', async () => {
    const s = S({ geminiApiKey: 'K', customBaseUrl: 'https://proxy.example.com' });
    const codeOf = (failure: Error) => rejects(client(s, new FakeTransport(failure)).generate({ model: 'm', systemInstruction: null, contents: [] }));
    expect((await codeOf(new TransportError('timeout', 't'))).code).toBe('TIMEOUT');
    const net = await codeOf(new TransportError('network', 'reset'));
    expect(net.code).toBe('NETWORK');
    expect(net.message).toContain('proxy.example.com');
    expect(net.message).not.toContain('key=');
    const plain = await codeOf(new Error('reset'));
    expect(plain.code).toBe('NETWORK');
    expect(plain.message).toContain('proxy.example.com');
    expect((await codeOf(new TransportError('unknown-host', 'h'))).code).toBe('NETWORK');
    expect((await codeOf(new TransportError('cleartext-blocked', 'CLEARTEXT communication not permitted'))).message.toLowerCase()).toContain('https');
    expect((await codeOf(new TypeError('bad header'))).code).toBe('INVALID_ARGUMENT');
    expect((await codeOf(new Error('weird'))).code).toBe('NETWORK');
  });

  it('cancellation reports CANCELLED', async () => {
    const ctl = new AbortController();
    const t = new FakeTransport(FakeTransport.geminiBody('OK'));
    t.onPost = () => ctl.abort();
    const err = await rejects(client(S({ geminiApiKey: 'K' }), t).explainSentence(req, null, ctl.signal));
    expect(err.code).toBe('CANCELLED');
    // Already cancelled → no I/O at all.
    const t2 = new FakeTransport(FakeTransport.geminiBody('OK'));
    const err2 = await rejects(client(S({ geminiApiKey: 'K' }), t2).generate({ model: 'm', systemInstruction: null, contents: [] }, ctl.signal));
    expect(err2.code).toBe('CANCELLED');
    expect(t2.calls.length).toBe(0);
  });

  it('not configured before any I/O', async () => {
    const t = new FakeTransport();
    const err = await rejects(client(S(), t).explainSentence(req, null));
    expect(err.code).toBe('NOT_CONFIGURED');
    expect(t.calls.length).toBe(0);
    const r = await client(S(), t).testConnection();
    expect(r.ok).toBe(false);
    expect(r.message.startsWith('NOT_CONFIGURED')).toBe(true);
  });

  it('testConnection never throws', async () => {
    const r = await client(S({ geminiApiKey: 'K' }), new FakeTransport({ status: 403, body: '{"error":{"message":"denied"}}' })).testConnection();
    expect(r.ok).toBe(false);
    expect(r.message).toBe('AUTH: denied');
    const ok = await client(S({ geminiApiKey: 'K' }), new FakeTransport(FakeTransport.geminiBody(' OK \n', 'STOP', 'gemini-x'))).testConnection();
    expect(ok.ok).toBe(true);
    expect(ok.model).toBe('gemini-x');
    expect(ok.message).toBe('OK');
    const boom = await client(S({ geminiApiKey: 'K' }), new FakeTransport(new Error('boom'))).testConnection();
    expect(boom.ok).toBe(false);
  });

  it('follow-up persists only on success', async () => {
    const cache = new ExplainCache(new MemoryCacheStore());
    const expl = AiSampleExplanation.build();
    const s = S({ geminiApiKey: 'K', temperature: 0.1 });
    const t = new FakeTransport(FakeTransport.geminiBody('答1'), { status: 500, body: 'oops' }, FakeTransport.geminiBody('   '));
    const c = client(s, t);
    const a1 = await c.askFollowUp(expl, [], '  问1 ', AiPersonas.KOTORI, cache);
    expect(a1.role).toBe('model');
    await rejects(c.askFollowUp(expl, await cache.thread(expl.id), '问2', AiPersonas.KOTORI, cache));
    expect((await rejects(c.askFollowUp(expl, await cache.thread(expl.id), '问3', AiPersonas.KOTORI, cache))).code).toBe('INVALID_RESPONSE');
    expect((await cache.thread(expl.id)).map((m) => [m.role, m.text])).toEqual([
      ['user', '问1'],
      ['model', '答1'],
    ]);
    const body = JSON.parse(t.calls[1]!.body);
    expect(Math.fround(body.generationConfig.temperature)).toBe(Math.fround(0.4));
    expect(body.contents.length).toBe(3);
    await rejects(c.askFollowUp(expl, [], '   ', AiPersonas.KOTORI, cache));
  });

  it('force bypasses cache and clears thread', async () => {
    const cache = new ExplainCache(new MemoryCacheStore());
    const s = S({ geminiApiKey: 'K' });
    const t = new FakeTransport(FakeTransport.geminiBody(sampleJson), FakeTransport.geminiBody(sampleJson));
    const c = client(s, t);
    const ex = await c.explainSentence(req, cache);
    const msg: FollowUpMessage = { id: '1', role: 'user', text: 'q', createdAt: 1, usage: null };
    await cache.appendThread(ex.id, msg);
    const forced = await c.explainSentence({ ...req, force: true }, cache);
    expect(forced.fromCache).toBe(false);
    expect(t.calls.length).toBe(2);
    expect(await cache.thread(ex.id)).toEqual([]);
    const t2 = new FakeTransport(FakeTransport.geminiBody(sampleJson), FakeTransport.geminiBody(sampleJson));
    const noCache = new AiClient(() => ({ ...s, cacheEnabled: false, model: 'other' }), t2);
    await noCache.explainSentence(req, cache);
    await noCache.explainSentence(req, cache);
    expect(t2.calls.length).toBe(2);
  });
});

describe('AiClient (OpenAI-compatible)', () => {
  const s = S({ providerType: PROVIDER_OPENAI_COMPATIBLE, customBaseUrl: 'https://api.example.com', openaiApiKey: 'OK-KEY', model: 'gpt-x' });
  const oaBody = (content: string, model = 'gpt-x-2025') =>
    JSON.stringify({ model, choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4 } });

  it('posts chat completions with Bearer auth and parses the reply', async () => {
    const t = new FakeTransport(oaBody('pong'), oaBody(sampleJson));
    const c = client(s, t);
    const r = await c.testConnection();
    expect(r.ok).toBe(true);
    expect(r.message).toBe('pong');
    expect(t.calls[0]!.url).toBe('https://api.example.com/v1/chat/completions');
    expect(t.calls[0]!.headers['Authorization']).toBe('Bearer OK-KEY');
    expect(t.calls[0]!.headers['x-goog-api-key']).toBeUndefined();
    const ex = await c.explainSentence(req, null);
    expect(ex.sentence).toBe(AiSampleExplanation.SENTENCE);
    const body = JSON.parse(t.calls[1]!.body);
    expect(body.model).toBe('gpt-x');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0].role).toBe('system');
    expect('thinkingConfig' in body).toBe(false);
  });
});
