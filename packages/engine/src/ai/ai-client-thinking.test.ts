import { describe, expect, it } from 'vitest';
import { AiClient } from './ai-client.js';
import { AiException, AiPersonas } from './ai-model.js';
import { AiSampleExplanation } from './ai-sample.js';
import { AiSettings, DEFAULT_AI_PROVIDER_SETTINGS, DEFAULT_MODEL, type AiProviderSettings } from './ai-endpoints.js';
import { FakeTransport, type Canned } from './__tests__/fake-transport.js';

/**
 * Port of `GeminiAiClientThinkingTest.kt`: thinking budget policy and the HTTP 400 `thinkingConfig`
 * fallback. The Kotlin suite drove the JVM HTTP transport against a loopback server; here the
 * platform transport is replaced by [FakeTransport] (loopback transport policy is covered by the
 * platform package's http-policy tests).
 */
const explainJson =
  '{"translation":"是雪呢","ruby":[],"chunks":[{"surface":"雪だね","reading":"ゆきだね","textbookForm":"雪ですね","role":"r","meaning":"m","vocab":[]}],"grammar":[]}';
const req = AiSampleExplanation.request();
const settings = (model = DEFAULT_MODEL, budget = -1): AiProviderSettings => ({
  ...DEFAULT_AI_PROVIDER_SETTINGS,
  geminiApiKey: 'K',
  customBaseUrl: 'http://127.0.0.1:8080/',
  model,
  thinkingBudget: budget,
});
const ok = (text: string): Canned => FakeTransport.geminiBody(text);
const error400 = (message: string): Canned => ({ status: 400, body: `{"error":{"code":400,"message":"${message}","status":"INVALID_ARGUMENT"}}` });
const gen = (body: string): Record<string, unknown> => (JSON.parse(body).generationConfig ?? {}) as Record<string, unknown>;
const sentBudget = (body: string): number | null => {
  const tc = gen(body)['thinkingConfig'] as { thinkingBudget?: number } | undefined;
  return tc?.thinkingBudget ?? null;
};

async function rejects(p: Promise<unknown>): Promise<AiException> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AiException);
    return e as AiException;
  }
  throw new Error('expected AiException');
}

/** Transport whose default (empty queue) reply is `200 OK`, like the Kotlin mock server. */
function server(...replies: Canned[]): FakeTransport {
  const t = new FakeTransport(...replies);
  t.fallback = ok('OK');
  return t;
}

describe('AiClient thinking budget policy', () => {
  it('explain defaults to zero while follow-up keeps dynamic thinking', async () => {
    const t = server(ok(explainJson), ok('回答'), ok('OK'));
    const c = new AiClient(() => settings(DEFAULT_MODEL, -1), t);
    const expl = await c.explainSentence(req, null);
    await c.askFollowUp(expl, [], '为什么？', AiPersonas.KOTORI, null);
    expect((await c.testConnection()).ok).toBe(true);
    expect(t.calls.length).toBe(3);
    expect(sentBudget(t.calls[0]!.body)).toBe(0);
    expect(t.calls[0]!.body).toContain('"thinkingConfig":{"thinkingBudget":0}');
    expect(sentBudget(t.calls[1]!.body)).toBeNull();
    expect('thinkingConfig' in gen(t.calls[1]!.body)).toBe(false);
    expect(sentBudget(t.calls[2]!.body)).toBe(0);
  });

  it('explicit budget is kept for both calls', async () => {
    const t = server(ok(explainJson), ok('回答'));
    const c = new AiClient(() => settings(DEFAULT_MODEL, 512), t);
    const expl = await c.explainSentence(req, null);
    await c.askFollowUp(expl, [], '为什么？', AiPersonas.KOTORI, null);
    expect(sentBudget(t.calls[0]!.body)).toBe(512);
    expect(sentBudget(t.calls[1]!.body)).toBe(512);
    expect(AiSettings.explainThinkingBudget(settings(DEFAULT_MODEL, -1))).toBe(0);
    expect(AiSettings.explainThinkingBudget(settings(DEFAULT_MODEL, 0))).toBe(0);
    expect(AiSettings.explainThinkingBudget(settings(DEFAULT_MODEL, 512))).toBe(512);
  });

  it('thinking 400 retries once without thinkingConfig and memoizes model', async () => {
    const pro = 'gemini-2.5-pro';
    const t = server(error400('Unable to submit request because thinkingBudget is not supported by this model.'), ok(explainJson));
    const c = new AiClient(() => settings(pro), t);
    expect(c.isThinkingUnsupported(pro)).toBe(false);
    const expl = await c.explainSentence(req, null);
    expect(expl.chunks.map((x) => x.surface)).toEqual(['雪だね']);
    expect(t.calls.length).toBe(2);
    expect(sentBudget(t.calls[0]!.body)).toBe(0);
    expect('thinkingConfig' in gen(t.calls[1]!.body)).toBe(false);
    expect('responseSchema' in gen(t.calls[1]!.body)).toBe(true);
    expect(c.isThinkingUnsupported(pro)).toBe(true);
    t.calls.length = 0;
    const t2calls = t.calls;
    (t as unknown as { queue: Canned[] }).queue.push(ok(explainJson));
    await c.explainSentence({ ...req, force: true }, null);
    expect(t2calls.length).toBe(1);
    expect('thinkingConfig' in gen(t2calls[0]!.body)).toBe(false);
    expect(t2calls[0]!.url).toContain(pro);
  });

  it('memo is per model', async () => {
    let model = 'gemini-2.5-pro';
    const t = server(error400('Thinking level is not supported; use thinkingLevel.'), ok(explainJson));
    const c = new AiClient(() => settings(model), t);
    await c.explainSentence(req, null);
    expect(c.isThinkingUnsupported('gemini-2.5-pro')).toBe(true);
    model = 'gemini-3.8-flash';
    t.calls.length = 0;
    (t as unknown as { queue: Canned[] }).queue.push(ok(explainJson));
    await c.explainSentence(req, null);
    expect(t.calls.length).toBe(1);
    expect(sentBudget(t.calls[0]!.body)).toBe(0);
    expect(c.isThinkingUnsupported('gemini-3.8-flash')).toBe(false);
  });

  it('opaque proxy 400 retries once without thinkingConfig and memoizes on success', async () => {
    const proxyModel = 'gemini-proxy-flash';
    const t = server(error400('Request contains an invalid argument.'), ok(explainJson));
    const c = new AiClient(() => settings(proxyModel), t);
    const expl = await c.explainSentence(req, null);
    expect(expl.chunks.map((x) => x.surface)).toEqual(['雪だね']);
    expect(t.calls.length).toBe(2);
    expect(sentBudget(t.calls[0]!.body)).toBe(0);
    expect('thinkingConfig' in gen(t.calls[1]!.body)).toBe(false);
    expect('responseSchema' in gen(t.calls[1]!.body)).toBe(true);
    expect(c.isThinkingUnsupported(proxyModel)).toBe(true);
    t.calls.length = 0;
    (t as unknown as { queue: Canned[] }).queue.push(ok(explainJson));
    await c.explainSentence({ ...req, force: true }, null);
    expect(t.calls.length).toBe(1);
    expect('thinkingConfig' in gen(t.calls[0]!.body)).toBe(false);
  });

  it('persistent non-thinking 400 does not poison the thinking memo', async () => {
    const badErr = error400('Invalid JSON payload received. Unknown name \\\\\\"foo\\\\\\".');
    const t = server(badErr, badErr, badErr, badErr);
    const c = new AiClient(() => settings(), t);
    const e = await rejects(c.explainSentence(req, null));
    expect(e.code).toBe('INVALID_ARGUMENT');
    expect(e.httpStatus).toBe(400);
    expect(c.isThinkingUnsupported(DEFAULT_MODEL)).toBe(false);
  });

  it('responseSchema 400 falls back to JSON mime with schema hint', async () => {
    const schemaErr = error400('Invalid JSON payload received at response_schema.');
    const t = server(schemaErr, schemaErr, ok(explainJson));
    const c = new AiClient(() => settings(), t);
    const expl = await c.explainSentence(req, null);
    expect(expl.chunks.map((x) => x.surface)).toEqual(['雪だね']);
    expect(t.calls.length).toBe(3);
    const fallbackBody = JSON.parse(t.calls[2]!.body);
    expect(fallbackBody.generationConfig.responseMimeType).toBe('application/json');
    expect('responseSchema' in fallbackBody.generationConfig).toBe(false);
    const sysText: string = fallbackBody.systemInstruction.parts[0].text;
    expect(sysText.includes('officialTranslationNote') && sysText.includes('spokenEvolution')).toBe(true);
    expect(c.isThinkingUnsupported(DEFAULT_MODEL)).toBe(false);
  });

  it('thinking 400 without thinkingConfig is not retried', async () => {
    const t = server(error400('thinking is unavailable in this region'));
    const c = new AiClient(() => settings(DEFAULT_MODEL, -1), t);
    const expl = AiSampleExplanation.build(0);
    await rejects(c.askFollowUp(expl, [], '为什么？', AiPersonas.KOTORI, null));
    expect(t.calls.length).toBe(1);
    expect(c.isThinkingUnsupported(DEFAULT_MODEL)).toBe(false);
  });

  it('non-400 mentioning thinking does not retry', async () => {
    const t = server({ status: 500, body: '{"error":{"code":500,"message":"internal error while thinking","status":"INTERNAL"}}' });
    const c = new AiClient(() => settings(), t);
    const e = await rejects(c.explainSentence(req, null));
    expect(e.httpStatus).toBe(500);
    expect(t.calls.length).toBe(1);
    expect(c.isThinkingUnsupported(DEFAULT_MODEL)).toBe(false);
  });
});
