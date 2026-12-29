import { beforeAll, describe, expect, it } from 'vitest';
import { AiClient } from './ai-client.js';
import { AiPersonas, formalityLevel, isEvolved, type ExplainRequest } from './ai-model.js';
import { AUTH_STYLE_BEARER, DEFAULT_AI_PROVIDER_SETTINGS, PROVIDER_GEMINI_API, type AiProviderSettings } from './ai-endpoints.js';
import { ExplainCache, MemoryCacheStore } from './explain-cache.js';
import { JpSentence } from './sentence-text.js';
import { SpanAlign } from './span-align.js';
import { Wa2Engine } from '../engine/wa2-engine.js';
import { HeadlessRunner } from '../engine/headless-runner.js';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import { TestAssets } from '../__tests__/test-assets.js';
import { FakeTransport } from './__tests__/fake-transport.js';
import { SCENE_1002_LINE0_EXPLANATION } from './__tests__/qa-fixtures.js';

/**
 * Port of `Wa2KotoriQaVerificationTest.kt`: real scene `1002` dialogue extraction, then
 * `testConnection` → `explainSentence` → `askFollowUp` through a custom-base-URL reverse proxy.
 * The JVM loopback proxy becomes a recording [FakeTransport] (requests are inspected the same way).
 */
describe.skipIf(!TestAssets.available)('WA2 × Kotori QA verification (real WA2 install)', () => {
  let assets: Wa2Assets;
  beforeAll(async () => {
    assets = await TestAssets.require();
  });

  it('scene 1002 real dialogue end-to-end over customBaseUrl mock proxy', async () => {
    const engine = new Wa2Engine(assets);
    expect(engine.start('1002')).toBe(true);
    new HeadlessRunner(engine).run(5, 2_000_000, '1002');
    const refs = [...engine.backlog];
    expect(refs.length).toBe(5);
    const lines = refs.map((r) => engine.resolve(r));
    for (const l of lines) {
      const jp = JpSentence.fromRich(l.jp, engine.decoder);
      const cn = JpSentence.officialCn(l.cn, engine.decoder);
      expect(jp.text.trim().length).toBeGreaterThan(0);
      expect(cn).not.toBeNull();
      expect(jp.glyphCharStart.length).toBe(l.jp.baseCodes().length + 1);
      expect(jp.glyphCharStart[jp.glyphCharStart.length - 1]).toBe(jp.text.length);
    }

    const line0 = lines[0]!;
    const jp0 = JpSentence.fromRich(line0.jp, engine.decoder);
    const cn0 = JpSentence.officialCn(line0.cn, engine.decoder);
    const speakerJp0 = JpSentence.speaker(line0.speakerJp, engine.decoder, 'JP');
    const speakerCn0 = JpSentence.speaker(line0.speakerCn, engine.decoder, 'CN');
    expect(speakerJp0).toBe('武也');
    expect(jp0.text).toContain('ちょっと待てって');
    expect(jp0.text).toContain('行っちまう');

    const proxyBase = 'http://127.0.0.1:8080/custom-proxy/v1beta/';
    const settings: AiProviderSettings = {
      ...DEFAULT_AI_PROVIDER_SETTINGS,
      providerType: PROVIDER_GEMINI_API,
      geminiApiKey: 'proxy-secret-key',
      customBaseUrl: proxyBase,
      proxyAuthStyle: AUTH_STYLE_BEARER,
      extraHeaders: 'X-Kotori-Client: wa2port-qa\nX-Auth-Echo: {apiKey}',
      model: 'gemini-3.8-flash',
    };
    const cache = new ExplainCache(new MemoryCacheStore());
    const t = new FakeTransport(
      FakeTransport.geminiBody('OK', 'STOP', 'gemini-3.8-flash'),
      FakeTransport.geminiBody(SCENE_1002_LINE0_EXPLANATION, 'STOP', 'gemini-3.8-flash'),
      FakeTransport.geminiBody('「**行っちまう**」是「行ってしまう」的音便缩约；换成礼貌敬体可以说是 `行ってしまうのですか` 或 `行かれてしまうのですか` 哦。'),
    );
    t.fallback = FakeTransport.geminiBody('OK');
    const client = new AiClient(() => settings, t);

    const conn = await client.testConnection();
    expect(conn.ok, conn.message).toBe(true);
    expect(conn.model).toBe('gemini-3.8-flash');
    expect(conn.message).toBe('OK');

    const focusIdx = jp0.text.indexOf('行');
    expect(focusIdx).toBeGreaterThanOrEqual(0);
    const req: ExplainRequest = {
      sentence: jp0.text,
      contextBefore: [],
      speakerJp: speakerJp0,
      speakerCn: speakerCn0,
      officialCnTranslation: cn0,
      sceneHint: 'WHITE ALBUM 2 · 序章 IC · 1002',
      focusCharIndex: focusIdx,
      scriptRuby: jp0.scriptRuby,
      persona: AiPersonas.KOTORI,
    };
    const expl = await client.explainSentence(req, cache);
    expect(expl.fromCache).toBe(false);
    expect(expl.sentence).toBe(jp0.text);
    expect(expl.ruby.map((r) => r.base).join('')).toBe(jp0.text);
    expect(expl.register).toBe('ROUGH');
    expect(expl.chunks.length).toBe(4);
    expect(expl.chunks.every((c) => c.alignment === 'EXACT')).toBe(true);

    const waitChunk = expl.chunks.find((c) => c.surface === '待てって')!;
    expect(isEvolved(waitChunk)).toBe(true);
    expect(waitChunk.textbookForm).toBe('待ってください / 待てと言っている');
    expect(formalityLevel(waitChunk.spokenEvolution!)).toBe(2);
    const goChunk = expl.chunks.find((c) => c.surface === '行っちまうの')!;
    expect(isEvolved(goChunk)).toBe(true);
    expect(goChunk.textbookForm).toBe('行ってしまうのですか');
    expect(formalityLevel(goChunk.spokenEvolution!)).toBe(1);

    expect(SpanAlign.findChunkAtChar(expl.chunks, focusIdx)?.id).toBe(goChunk.id);
    const goVocab = SpanAlign.findVocabForChunk(goChunk, expl.vocab);
    expect(goVocab.map((v) => v.lemma)).toEqual(['行く']);
    const goGrammar = SpanAlign.grammarForChunk(goChunk, expl.grammar);
    expect(goGrammar.length).toBe(1);
    expect(goGrammar[0]!.pattern).toContain('ちまう');

    const cached = await client.explainSentence(req, cache);
    expect(cached.fromCache).toBe(true);
    expect(t.calls.length).toBe(2);

    const followUp = await client.askFollowUp(expl, [], '换成敬体怎么说？', AiPersonas.KAZUSA, cache);
    expect(followUp.text).toContain('行ってしまうのですか');
    expect((await cache.thread(expl.id)).length).toBe(2);

    expect(t.calls.length).toBe(3);
    for (const c of t.calls) {
      const h = Object.fromEntries(Object.entries(c.headers).map(([k, v]) => [k.toLowerCase(), v]));
      expect(c.method).toBe('POST');
      expect(new URL(c.url).pathname).toBe('/custom-proxy/v1beta/models/gemini-3.8-flash:generateContent');
      expect(h['authorization']).toBe('Bearer proxy-secret-key');
      expect(h['x-kotori-client']).toBe('wa2port-qa');
      expect(h['x-auth-echo']).toBe('proxy-secret-key');
    }
  });
});
