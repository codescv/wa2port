import { describe, expect, it } from 'vitest';
import { EXPLAIN_RESPONSE_SCHEMA, ExplainJsonCodec, type GeminiRequest } from './explain-json-codec.js';
import { AiException, formalityLevel, isEvolved, type FollowUpMessage, type SentenceExplanation } from './ai-model.js';
import { AiSampleExplanation } from './ai-sample.js';
import { PROMPT_VERSION } from './wa2-explain-prompts.js';
import { DEFAULT_AI_PROVIDER_SETTINGS, DEFAULT_MODEL, type AiProviderSettings } from './ai-endpoints.js';
import { AiSettingsCodec } from './ai-settings-codec.js';
import { JsonArray, JsonObject, JsonPrimitive } from '../util/json.js';
import { FLASH_LITE_DRUM_PAYLOAD, JUKUJIKUN_PAYLOAD, LEGACY_CACHED_EXPLANATION, QUIRKY_MODEL_OUTPUT } from './__tests__/codec-fixtures.js';

/** Port of `ExplainJsonCodecTest.kt`. */
const sentence = 'てめぇ、何してんだよ';
const S = (p: Partial<AiProviderSettings> = {}): AiProviderSettings => ({ ...DEFAULT_AI_PROVIDER_SETTINGS, ...p });
const pairs = (t: ReadonlyArray<{ base: string; ruby?: string | null }>) => t.map((x) => [x.base, x.ruby ?? null]);
const raw = () => ExplainJsonCodec.parseRawExplanation(ExplainJsonCodec.parseModelJson(QUIRKY_MODEL_OUTPUT));

function build(): SentenceExplanation {
  return ExplainJsonCodec.toSentenceExplanation(raw(), { sentence, speakerJp: '武也', officialCnTranslation: '你在干嘛啊' }, { id: 'ex_test', model: 'm', now: 42 });
}

function throwsAi(f: () => unknown): AiException {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(AiException);
    return e as AiException;
  }
  throw new Error('expected AiException');
}

const strs = (a: JsonArray | undefined) => (a?.items ?? []).map((x) => (x as JsonPrimitive).content);

describe('ExplainJsonCodec', () => {
  it('tolerant raw parse', () => {
    const r = raw();
    expect(r.literalTranslation).toBeNull();
    expect(r.officialTranslationNote).toBeNull();
    expect(r.register).toBe('ROUGH');
    expect(Math.abs(r.chunks[0]!.spokenEvolution!.formality! - 0.1)).toBeLessThan(1e-6);
    expect(r.chunks[0]!.vocab[0]!.partOfSpeech).toBe('pronoun');
    expect(r.chunks[0]!.vocab[0]!.jlpt).toBe('N1');
    expect(r.chunks[0]!.vocab[0]!.pitchAccent).toBe(0);
    expect(r.chunks[1]!.vocab[0]!.partOfSpeech).toBe('proper-noun');
    expect(r.chunks[1]!.vocab[0]!.jlpt).toBeNull();
    expect(r.chunks[2]!.vocab[0]!.partOfSpeech).toBe('other');
    expect(r.grammar[1]!.chunkSurfaces).toEqual([]);
    expect(r.ruby[1]!.ruby).toBe('ナニ');
  });

  it('assembles aligned explanation', () => {
    const e = build();
    expect(e.ruby.map((x) => x.base).join('')).toBe(sentence);
    expect(e.ruby.find((x) => x.base === '何')!.ruby).toBe('なに');
    expect(e.chunks[0]!.span).toEqual({ start: 0, end: 3 });
    expect(e.chunks[1]!.span).toEqual({ start: 4, end: 10 });
    expect(e.chunks[2]!.alignment).toBe('UNALIGNED');
    expect(e.chunks[2]!.textbookForm).toBe('きえた');
    expect(e.vocab[e.vocab.length - 1]!.alignment).toBe('UNALIGNED');
    expect(e.chunks[0]!.vocabIds).toEqual(['v0']);
    expect(e.chunks[1]!.vocabIds).toEqual(['v1', 'v2']);
    expect(e.vocab[1]!.span).toEqual({ start: 4, end: 5 });
    expect(e.vocab[2]!.span).toEqual({ start: 5, end: 8 });
    expect(formalityLevel(e.chunks[0]!.spokenEvolution!)).toBe(1);
    expect(isEvolved(e.chunks[1]!)).toBe(true);
    expect(e.grammar[0]!.chunkIds).toEqual(['c1']);
    expect(e.officialCnTranslation).toBe('你在干嘛啊');
    expect(e.speakerJp).toBe('武也');
    expect(e.promptVersion).toBe(PROMPT_VERSION);
    expect(e.id).toBe('ex_test');
    expect(e.vocab[0]!.lemma).toBe('手前');
    expect(e.vocab[e.vocab.length - 1]!.lemma).toBe('き');
  });

  it('evolution dropped when surface is standard', () => {
    const r = ExplainJsonCodec.parseRawExplanation(
      ExplainJsonCodec.parseModelJson('{"translation":"t","chunks":[{"surface":"ハル","textbookForm":"はる","spokenEvolution":{"kind":"x","derivation":"y"}}],"ruby":[],"grammar":[]}'),
    );
    const e = ExplainJsonCodec.toSentenceExplanation(r, { sentence: 'ハル' }, { id: 'id', model: 'm', now: 0 });
    expect(e.chunks[0]!.spokenEvolution).toBeNull();
  });

  it('round-trip serialisation', () => {
    for (const e of [build(), AiSampleExplanation.build(7)]) {
      expect(ExplainJsonCodec.decodeExplanation(ExplainJsonCodec.encodeExplanation(e))).toEqual(e);
    }
    const s = S({ geminiApiKey: 'k', customBaseUrl: 'https://p', temperature: Math.fround(0.7) });
    expect(AiSettingsCodec.decode(AiSettingsCodec.encode(s))).toEqual(s);
    expect(AiSettingsCodec.decode('{"model":"x","future":1}')).toEqual(S({ model: 'x' }));
    for (const m of ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']) {
      expect(AiSettingsCodec.decode(`{"model":"${m}"}`).model).toBe(DEFAULT_MODEL);
    }
    expect(AiSettingsCodec.decode('{"model":"  \\u200B "}').model).toBe(DEFAULT_MODEL);
    expect(AiSettingsCodec.decode('{"model":"models/gemini-3.8-flash\\uFEFF"}').model).toBe('gemini-3.8-flash');
    const thread: FollowUpMessage[] = [
      { id: 'a', role: 'user', text: 'q', createdAt: 1, usage: null },
      { id: 'b', role: 'model', text: 'a', createdAt: 2, usage: { promptTokens: 1, outputTokens: 2, cachedTokens: null } },
    ];
    expect(ExplainJsonCodec.decodeThread(ExplainJsonCodec.encodeThread(thread))).toEqual(thread);
  });

  it('settings codec keeps v2 config secret-free and splits legacy secrets', () => {
    const s = S({ geminiApiKey: 'SECRET', extraHeaders: 'X: y', openaiApiKey: 'OAK', model: 'gemini-3.8-flash' });
    const cfg = AiSettingsCodec.encodeConfig(s);
    expect(cfg).not.toContain('SECRET');
    expect(cfg).not.toContain('OAK');
    expect(cfg).not.toContain('extraHeaders');
    const { config, secrets } = AiSettingsCodec.splitSecrets(AiSettingsCodec.decode(AiSettingsCodec.encode(s)));
    expect(config.model).toBe('gemini-3.8-flash');
    expect(secrets.geminiApiKey).toBe('SECRET');
    expect(secrets.openaiApiKey).toBe('OAK');
    expect(secrets.extraHeaders).toBe('X: y');
    expect(Object.keys(config)).not.toContain('geminiApiKey');
    expect(AiSettingsCodec.decode('{"vertexProject":null,"temperature":null}')).toEqual(S());
  });

  it('invalid outputs', () => {
    throwsAi(() => ExplainJsonCodec.parseModelJson('not json at all {'));
    throwsAi(() => ExplainJsonCodec.parseModelJson('   '));
    expect(throwsAi(() => ExplainJsonCodec.parseRawExplanation(ExplainJsonCodec.parseModelJson('{"chunks":[]}'))).code).toBe('INVALID_RESPONSE');
    throwsAi(() => ExplainJsonCodec.parseRawExplanation(ExplainJsonCodec.parseModelJson('[1,2]')));
  });

  it('schema shape', () => {
    const s = EXPLAIN_RESPONSE_SCHEMA;
    expect(ExplainJsonCodec.EXPLAIN_RESPONSE_SCHEMA).toBe(s);
    const schemaJson = s.toString();
    expect(schemaJson).not.toContain('"nullable"');
    expect(schemaJson).not.toContain('"lemmaRuby"');
    expect(schemaJson).not.toContain('"pitchAccent"');
    const order = strs(s.get('propertyOrdering') as JsonArray);
    expect(order.filter((k) => k === 'officialTranslationNote').length).toBe(1);
    expect(strs(s.get('required') as JsonArray)).not.toContain('officialTranslationNote');
    const props = s.get('properties') as JsonObject;
    const chunkItems = ((props.get('chunks') as JsonObject).get('items') as JsonObject).get('properties') as JsonObject;
    const vocabItem = (chunkItems.get('vocab') as JsonObject).get('items') as JsonObject;
    const vocabProps = vocabItem.get('properties') as JsonObject;
    expect(((vocabProps.get('partOfSpeech') as JsonObject).get('enum') as JsonArray).items.length).toBe(17);
    expect(((vocabProps.get('jlpt') as JsonObject).get('enum') as JsonArray).items.length).toBe(5);
    expect(strs(vocabItem.get('required') as JsonArray)).toEqual(['surface', 'lemma', 'lemmaReading', 'partOfSpeech', 'meaning']);

    const check = (node: JsonObject, path: string): void => {
      const type = (node.get('type') as JsonPrimitive | undefined)?.content;
      if (type === 'OBJECT') {
        const p = node.get('properties') as JsonObject;
        const keys = [...p.map.keys()];
        const req = strs(node.get('required') as JsonArray | undefined);
        const ord = strs(node.get('propertyOrdering') as JsonArray);
        expect(req.every((k) => keys.includes(k)), `${path} required ⊆ properties`).toBe(true);
        expect(new Set(ord), `${path} propertyOrdering`).toEqual(new Set(keys));
        expect(ord.length).toBe(keys.length);
        for (const [k, v] of p.map) if (v instanceof JsonObject) check(v, `${path}.${k}`);
      } else if (type === 'ARRAY') {
        const items = node.get('items');
        if (items instanceof JsonObject) check(items, `${path}[]`);
      }
    };
    check(s, 'root');
  });

  it('generate body', () => {
    const req: GeminiRequest = {
      model: 'm',
      systemInstruction: 'SYS',
      contents: [{ role: 'user', text: 'hi' }],
      responseMimeType: 'application/json',
      responseSchema: EXPLAIN_RESPONSE_SCHEMA,
      temperature: Math.fround(0.2),
      thinkingBudget: -1,
    };
    const o = JSON.parse(ExplainJsonCodec.buildGenerateBody(req));
    expect('thinkingConfig' in o.generationConfig).toBe(false);
    expect('responseSchema' in o.generationConfig).toBe(true);
    expect(o.generationConfig.responseMimeType).toBe('application/json');
    expect(o.systemInstruction.parts[0].text).toBe('SYS');
    expect(o.contents[0].parts[0].text).toBe('hi');
    const body = ExplainJsonCodec.buildGenerateBody({ model: 'm', systemInstruction: null, contents: [], thinkingBudget: 0 });
    expect(body).toContain('"thinkingConfig":{"thinkingBudget":0}');
    expect('systemInstruction' in JSON.parse(body)).toBe(false);
  });

  it('generate response', () => {
    const body =
      '{"candidates":[{"content":{"parts":[{"text":"思考中","thought":true},{"text":"Hello "},{"text":"world"}]},"finishReason":"STOP"}],' +
      '"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":4,"thoughtsTokenCount":5,"cachedContentTokenCount":1},"modelVersion":"gemini-x-001"}';
    const r = ExplainJsonCodec.parseGenerateResponse(body, 'req');
    expect(r.text).toBe('Hello world');
    expect(r.model).toBe('gemini-x-001');
    expect(r.usage).toEqual({ promptTokens: 3, outputTokens: 9, cachedTokens: 1 });
    expect(throwsAi(() => ExplainJsonCodec.parseGenerateResponse('{"promptFeedback":{"blockReason":"SAFETY"}}', 'm')).code).toBe('SAFETY');
    expect(throwsAi(() => ExplainJsonCodec.parseGenerateResponse('{"candidates":[{"finishReason":"PROHIBITED_CONTENT"}]}', 'm')).code).toBe('SAFETY');
    expect(throwsAi(() => ExplainJsonCodec.parseGenerateResponse('{"candidates":[]}', 'm')).code).toBe('INVALID_RESPONSE');
    expect(throwsAi(() => ExplainJsonCodec.parseGenerateResponse('<html>', 'm')).code).toBe('INVALID_RESPONSE');
    expect(ExplainJsonCodec.parseGenerateResponse('{"candidates":[{"content":{"parts":[{"text":"x"}]}}]}', 'req').model).toBe('req');
  });

  it('HTTP errors', () => {
    const m = ExplainJsonCodec.mapHttpError;
    expect(m(401, '')).toBe('AUTH');
    expect(m(403, '')).toBe('AUTH');
    expect(m(429, '')).toBe('QUOTA');
    expect(m(400, 'API key not valid. Please pass a valid API key.')).toBe('AUTH');
    expect(m(400, 'bad')).toBe('INVALID_ARGUMENT');
    expect(m(404, '')).toBe('NOT_FOUND');
    expect(m(504, '')).toBe('TIMEOUT');
    expect(m(502, '')).toBe('NETWORK');
    expect(ExplainJsonCodec.extractErrorMessage('[{"error":{"message":"quota"}}]', 429)).toBe('quota');
    expect(ExplainJsonCodec.extractErrorMessage('plain', 500)).toBe('plain');
    expect(ExplainJsonCodec.extractErrorMessage('', 401)).toBe('HTTP 401');
  });

  it('backfills missing kanji ruby from chunks and vocab on flash-lite payload', () => {
    const drum = '「ドラムどうすんだよ！他にいないんだぞ。放り出す気かよ？」';
    const r = ExplainJsonCodec.parseRawExplanation(ExplainJsonCodec.parseModelJson(FLASH_LITE_DRUM_PAYLOAD));
    const e = ExplainJsonCodec.toSentenceExplanation(
      r,
      { sentence: drum, speakerJp: '武也', officialCnTranslation: '「那鼓手怎么办啊！ 没有其他人了啊。你准备抛下不管了吗？」' },
      { id: 'ex_40f2c30308', model: 'gemini-3.5-flash-lite', now: 1 },
    );
    expect(e.ruby.map((x) => x.base).join('')).toBe(drum);
    const rb = (b: string) => e.ruby.find((x) => x.base === b)!.ruby ?? null;
    expect(rb('他')).toBe('ほか');
    expect(rb('放')).toBe('ほう');
    expect(rb('り')).toBeNull();
    expect(rb('出')).toBe('だ');
    expect(rb('す')).toBeNull();
    expect(rb('気')).toBe('き');
    expect(pairs(e.chunks.find((c) => c.surface === '放り出す')!.ruby)).toEqual([
      ['放', 'ほう'],
      ['り', null],
      ['出', 'だ'],
      ['す', null],
    ]);
    expect(pairs(e.chunks.find((c) => c.surface === '気かよ？')!.ruby)).toEqual([
      ['気', 'き'],
      ['かよ？', null],
    ]);
    expect(pairs(e.vocab.find((v) => v.lemma === '放り出す')!.lemmaRuby)).toEqual([
      ['放', 'ほう'],
      ['り', null],
      ['出', 'だ'],
      ['す', null],
    ]);
    expect(pairs(e.vocab.find((v) => v.lemma === '気')!.lemmaRuby)).toEqual([['気', 'き']]);

    const jr = ExplainJsonCodec.parseRawExplanation(ExplainJsonCodec.parseModelJson(JUKUJIKUN_PAYLOAD));
    const e2 = ExplainJsonCodec.toSentenceExplanation(jr, { sentence: '明日も放り出す' }, { id: 'ex_juku', model: 'gemini-3.5-flash-lite', now: 2 });
    expect(e2.ruby.map((x) => x.base).join('')).toBe('明日も放り出す');
    expect(e2.ruby.find((x) => x.base === '明日')!.ruby).toBe('あした');
    expect(e2.ruby.find((x) => x.base === '放')!.ruby).toBe('ほう');
    expect(e2.ruby.find((x) => x.base === '出')!.ruby).toBe('だ');
  });

  it('decodeExplanation repairs legacy cached missing ruby', () => {
    const d = ExplainJsonCodec.decodeExplanation(LEGACY_CACHED_EXPLANATION);
    const rb = (b: string) => d.ruby.find((x) => x.base === b)!.ruby;
    expect(rb('他')).toBe('ほか');
    expect(rb('放')).toBe('ほう');
    expect(rb('出')).toBe('だ');
    expect(rb('気')).toBe('き');
    expect(d.chunks.find((c) => c.id === 'c4')!.ruby.find((x) => x.base === '放')!.ruby).toBe('ほう');
    expect(d.chunks.find((c) => c.id === 'c5')!.ruby.find((x) => x.base === '気')!.ruby).toBe('き');
    expect(d.vocab.find((v) => v.id === 'v9')!.lemmaRuby.find((x) => x.base === '放')!.ruby).toBe('ほう');
    expect(d.vocab.find((v) => v.id === 'v10')!.lemmaRuby.find((x) => x.base === '気')!.ruby).toBe('き');
  });
});
