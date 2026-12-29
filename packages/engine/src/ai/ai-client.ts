import type { AiConnectionTestResult, AiPersonaSettings, ExplainRequest, FollowUpMessage, SentenceExplanation } from './ai-model.js';
import { AiException, ROLE_MODEL, ROLE_USER } from './ai-model.js';
import type { HttpResponse, HttpTransport } from './ai-types.js';
import { AiEndpoints, AiSettings, VERTEX_AUTH_ACCESS_TOKEN, VERTEX_AUTH_EXPRESS, type AiProviderSettings } from './ai-endpoints.js';
import { ExplainCache } from './explain-cache.js';
import { EXPLAIN_RESPONSE_SCHEMA, ExplainJsonCodec, type GeminiRequest, type GeminiResponse, type RawExplanation } from './explain-json-codec.js';
import { ServiceAccountTokenProvider, webCryptoRs256, type Rs256Signer } from './service-account-jwt.js';
import { EXPLAIN_JSON_SCHEMA_HINT, INVALID_JSON_NUDGE, TEST_PROMPT, buildExplainPrompt, buildFollowUpPrompt } from './wa2-explain-prompts.js';
import { Wa2I18n } from '../i18n/strings.js';
import { J, JsonArray, JsonObject, JsonPrimitive, contentOrNull, parseJson, type JsonElement } from '../util/json.js';
import { jfloat } from '../util/kjson.js';
import { isBlank, kotlinTrim } from '../util/kt.js';

/** Transport failure classes a platform [HttpTransport] may throw (mapped to AI error codes). */
export class TransportError extends Error {
  constructor(
    readonly kind: 'timeout' | 'unknown-host' | 'cleartext-blocked' | 'network',
    message: string,
  ) {
    super(message);
    this.name = 'TransportError';
  }
}

export interface AiClientOptions {
  readonly now?: () => number;
  readonly signer?: Rs256Signer;
  readonly newId?: () => string;
}

function defaultId(): string {
  const c = (globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID().slice(0, 12);
  let s = '';
  for (let i = 0; i < 12; i++) s += '0123456789abcdef'[Math.floor(Math.random() * 16)];
  return s;
}

/**
 * REST client for the Gemini API, Vertex AI and OpenAI-compatible chat completions (port of
 * `GeminiAiClient.kt` + the iOS OpenAI path) over the platform [HttpTransport]. Settings are read
 * per call. Every failure surfaces as an [AiException].
 */
export class AiClient {
  private saProvider: ServiceAccountTokenProvider | null = null;
  /** Models that rejected an explicit `thinkingConfig` with HTTP 400 (in-memory only). */
  private readonly thinkingUnsupportedModels = new Set<string>();
  private readonly now: () => number;
  private readonly signer: Rs256Signer;
  private readonly newId: () => string;

  constructor(
    private readonly settings: () => AiProviderSettings,
    private readonly transport: HttpTransport,
    opts: AiClientOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.signer = opts.signer ?? webCryptoRs256;
    this.newId = opts.newId ?? defaultId;
  }

  private async bearerToken(s: AiProviderSettings, signal?: AbortSignal): Promise<string | null> {
    if (!AiSettings.isVertex(s)) return null;
    if (s.vertexAuthMode === VERTEX_AUTH_ACCESS_TOKEN) return AiEndpoints.sanitizeValue(s.vertexAccessToken);
    if (s.vertexAuthMode === VERTEX_AUTH_EXPRESS) return null;
    return this.serviceAccount(s).token(signal);
  }

  private serviceAccount(s: AiProviderSettings): ServiceAccountTokenProvider {
    const fp = ExplainCache.sha256Hex(s.vertexServiceAccountJson.trim()).slice(0, 16);
    const viaProxy = AiEndpoints.normalizeBaseUrl(s.customBaseUrl).length > 0;
    if (this.saProvider && this.saProvider.keyFingerprint === fp) return this.saProvider;
    this.saProvider = new ServiceAccountTokenProvider(s.vertexServiceAccountJson, this.transport, this.now, viaProxy, 30_000, this.signer);
    return this.saProvider;
  }

  isThinkingUnsupported(model: string): boolean {
    return this.thinkingUnsupportedModels.has(AiEndpoints.sanitizeModel(model));
  }

  /** One round trip with the HTTP 400 `thinkingConfig` fallback (see Kotlin `generate`). */
  async generate(req: GeminiRequest, signal?: AbortSignal): Promise<GeminiResponse> {
    const modelKey = AiEndpoints.sanitizeModel(req.model);
    const sendsThinking = (req.thinkingBudget ?? -1) >= 0;
    if (sendsThinking && this.thinkingUnsupportedModels.has(modelKey)) return this.generateOnce({ ...req, thinkingBudget: null }, signal);
    try {
      return await this.generateOnce(req, signal);
    } catch (e) {
      if (!(e instanceof AiException)) throw e;
      const explicitThinking = e.httpStatus === 400 && e.code === 'INVALID_ARGUMENT' && /thinking/i.test(e.message);
      const invalidArg400 = e.httpStatus === 400 && e.code === 'INVALID_ARGUMENT';
      if (!sendsThinking || (!explicitThinking && !invalidArg400) || signal?.aborted) throw e;
      if (explicitThinking) this.thinkingUnsupportedModels.add(modelKey);
      const res = await this.generateOnce({ ...req, thinkingBudget: null }, signal);
      this.thinkingUnsupportedModels.add(modelKey);
      return res;
    }
  }

  private async generateOnce(req: GeminiRequest, signal?: AbortSignal): Promise<GeminiResponse> {
    const s = this.settings();
    const invalid = AiSettings.validationError(s);
    if (invalid !== null) throw new AiException('NOT_CONFIGURED', invalid);
    let host = '';
    const timeoutMs = req.timeoutMs ?? 60_000;
    try {
      if (signal?.aborted) throw new AiException('CANCELLED', Wa2I18n.s.errCancelled);
      const url = AiEndpoints.generateContentUrl(s, req.model);
      host = AiEndpoints.hostOf(url);
      const headers = Object.fromEntries(AiEndpoints.headers(s, await this.bearerToken(s, signal)));
      const openAi = AiSettings.isOpenAi(s);
      const body = openAi ? buildOpenAiBody(req) : ExplainJsonCodec.buildGenerateBody(req);
      const res: HttpResponse = await this.transport.send({ method: 'POST', url, headers, body, timeoutMs }, signal);
      if (signal?.aborted) throw new AiException('CANCELLED', Wa2I18n.s.errCancelled);
      if (res.status < 200 || res.status > 299) {
        throw new AiException(ExplainJsonCodec.mapHttpError(res.status, res.bodyText), ExplainJsonCodec.extractErrorMessage(res.bodyText, res.status), undefined, res.status);
      }
      return openAi ? parseOpenAiResponse(res.bodyText, req.model) : ExplainJsonCodec.parseGenerateResponse(res.bodyText, req.model);
    } catch (e) {
      throw this.mapError(e, signal, host, timeoutMs);
    }
  }

  private mapError(e: unknown, signal: AbortSignal | undefined, host: string, timeoutMs: number): AiException {
    if (e instanceof AiException) return e;
    if (signal?.aborted) return new AiException('CANCELLED', Wa2I18n.s.errCancelled, e);
    const where = host.length > 0 ? ` (${host})` : '';
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof TransportError) {
      switch (e.kind) {
        case 'timeout':
          return new AiException('TIMEOUT', Wa2I18n.s.errAiTimedOutMs(timeoutMs, where), e);
        case 'cleartext-blocked':
          return new AiException('NETWORK', Wa2I18n.s.errCleartextBlocked(where), e);
        case 'unknown-host':
          return new AiException('NETWORK', Wa2I18n.s.errUnknownHost(where), e);
        default:
          return new AiException('NETWORK', Wa2I18n.s.errNetworkError(where, msg || e.name), e);
      }
    }
    if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) return new AiException('TIMEOUT', Wa2I18n.s.errAiTimedOutMs(timeoutMs, where), e);
    if (e instanceof SyntaxError) return new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiUnparseableContent(msg.slice(0, 160)), e);
    if (e instanceof RangeError || e instanceof TypeError) return new AiException('INVALID_ARGUMENT', Wa2I18n.s.errAiInvalidRequest(where, msg), e);
    return new AiException('NETWORK', Wa2I18n.s.errNetworkError(where, msg || (e instanceof Error ? e.name : 'Error')), e);
  }

  cacheKey(req: ExplainRequest): string {
    return ExplainCache.keyOf(req, AiEndpoints.sanitizeModel(this.settings().model));
  }

  /**
   * Sentence breakdown: cache lookup → structured-output call (schema-less fallback on HTTP 400)
   * → tolerant parse (one invalid-JSON nudge retry unless MAX_TOKENS) → span alignment → cache.
   */
  async explainSentence(req: ExplainRequest, cache: ExplainCache | null, signal?: AbortSignal): Promise<SentenceExplanation> {
    const s = this.settings();
    const invalid = AiSettings.validationError(s);
    if (invalid !== null) throw new AiException('NOT_CONFIGURED', invalid);
    if (isBlank(req.sentence)) throw new AiException('INVALID_ARGUMENT', Wa2I18n.s.aiNoJapaneseText);
    const model = AiEndpoints.sanitizeModel(s.model);
    const id = ExplainCache.keyOf(req, model);
    const useCache = cache !== null && s.cacheEnabled;
    if (useCache && !req.force) {
      try {
        const hit = await cache.get(id);
        if (hit) return hit;
      } catch {
        /* cache failures are non-fatal */
      }
    }
    const prompt = buildExplainPrompt(req);
    const openAi = AiSettings.isOpenAi(s);
    let activeBase: GeminiRequest = {
      model,
      systemInstruction: openAi ? `${prompt.systemInstruction}\n\n${EXPLAIN_JSON_SCHEMA_HINT}` : prompt.systemInstruction,
      contents: prompt.contents,
      responseMimeType: 'application/json',
      responseSchema: openAi ? null : EXPLAIN_RESPONSE_SCHEMA,
      temperature: s.temperature,
      thinkingBudget: openAi ? null : AiSettings.explainThinkingBudget(s),
      timeoutMs: s.timeoutMs,
    };
    let res: GeminiResponse;
    try {
      res = await this.generate(activeBase, signal);
    } catch (e) {
      if (!(e instanceof AiException) || activeBase.responseSchema == null || e.httpStatus !== 400 || e.code !== 'INVALID_ARGUMENT' || signal?.aborted) throw e;
      activeBase = {
        ...activeBase,
        responseSchema: null,
        systemInstruction: [activeBase.systemInstruction, EXPLAIN_JSON_SCHEMA_HINT].filter((x): x is string => x !== null).join('\n\n'),
      };
      res = await this.generate(activeBase, signal);
    }
    let raw: RawExplanation | null;
    try {
      raw = ExplainJsonCodec.parseRawExplanation(ExplainJsonCodec.parseModelJson(res.text));
    } catch (e) {
      if (!(e instanceof AiException) || e.code !== 'INVALID_RESPONSE') throw e;
      if (res.finishReason === 'MAX_TOKENS') throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiTruncatedMaxTokens, e);
      raw = null;
    }
    if (raw === null) {
      const retry: GeminiRequest = {
        ...activeBase,
        contents: [...activeBase.contents, { role: 'model', text: res.text }, { role: 'user', text: INVALID_JSON_NUDGE }],
      };
      res = await this.generate(retry, signal);
      raw = ExplainJsonCodec.parseRawExplanation(ExplainJsonCodec.parseModelJson(res.text));
    }
    let expl: SentenceExplanation;
    try {
      expl = ExplainJsonCodec.toSentenceExplanation(raw, req, { id, model: res.model, usage: res.usage, now: this.now() });
    } catch (e) {
      throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiCannotAssemble(e instanceof Error ? e.message : String(e)), e);
    }
    if (useCache) {
      try {
        await cache.put(expl);
        if (req.force) await cache.clearThread(id);
      } catch {
        /* ignore */
      }
    }
    return expl;
  }

  /** Follow-up question in the voice of [persona] (temperature ≥ 0.4). */
  async askFollowUp(
    expl: SentenceExplanation,
    history: readonly FollowUpMessage[],
    question: string,
    persona: AiPersonaSettings,
    cache: ExplainCache | null,
    signal?: AbortSignal,
  ): Promise<FollowUpMessage> {
    const s = this.settings();
    const q = kotlinTrim(question);
    if (q.length === 0) throw new AiException('INVALID_ARGUMENT', Wa2I18n.s.errAiEmptyQuestion);
    const prompt = buildFollowUpPrompt(expl, history, q, persona);
    const res = await this.generate(
      {
        model: AiEndpoints.sanitizeModel(s.model),
        systemInstruction: prompt.systemInstruction,
        contents: prompt.contents,
        temperature: Math.max(s.temperature, 0.4),
        thinkingBudget: AiSettings.isOpenAi(s) ? null : s.thinkingBudget,
        timeoutMs: s.timeoutMs,
      },
      signal,
    );
    const answer = kotlinTrim(res.text);
    if (answer.length === 0) throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiEmptyAnswer);
    const t = this.now();
    const userMsg: FollowUpMessage = { id: this.newId(), role: ROLE_USER, text: q, createdAt: t, usage: null };
    const modelMsg: FollowUpMessage = { id: this.newId(), role: ROLE_MODEL, text: answer, createdAt: t, usage: res.usage };
    if (cache !== null && s.cacheEnabled) {
      try {
        await cache.appendThread(expl.id, userMsg);
        await cache.appendThread(expl.id, modelMsg);
      } catch {
        /* ignore */
      }
    }
    return modelMsg;
  }

  /** Round-trips [TEST_PROMPT]. Never throws. */
  async testConnection(): Promise<AiConnectionTestResult> {
    const started = this.now();
    let model = '';
    try {
      model = AiEndpoints.sanitizeModel(this.settings().model);
    } catch {
      model = '';
    }
    try {
      const s = this.settings();
      const m = AiEndpoints.sanitizeModel(s.model);
      const res = await this.generate({
        model: m,
        systemInstruction: null,
        contents: [{ role: 'user', text: TEST_PROMPT }],
        temperature: 0,
        thinkingBudget: AiSettings.isOpenAi(s) ? null : AiSettings.explainThinkingBudget(s),
        timeoutMs: s.timeoutMs,
      });
      const text = kotlinTrim(res.text);
      return { ok: true, model: res.model, latencyMs: this.now() - started, message: text.length > 0 ? text : 'OK' };
    } catch (e) {
      const err = e instanceof AiException ? e : this.mapError(e, undefined, '', 0);
      return { ok: false, model, latencyMs: this.now() - started, message: `${err.code}: ${err.message}` };
    }
  }
}

/** OpenAI-compatible chat-completions body (iOS `AiClient.requestBody`). */
export function buildOpenAiBody(req: GeminiRequest): string {
  const messages: JsonElement[] = [];
  if (req.systemInstruction) messages.push(J.obj([['role', J.str('system')], ['content', J.str(req.systemInstruction)]]));
  for (const c of req.contents) messages.push(J.obj([['role', J.str(c.role === 'model' ? 'assistant' : 'user')], ['content', J.str(c.text)]]));
  const e: Array<[string, JsonElement]> = [
    ['model', J.str(AiEndpoints.sanitizeModel(req.model))],
    ['messages', J.arr(messages)],
  ];
  if (req.temperature != null) e.push(['temperature', jfloat(req.temperature)]);
  if (req.maxOutputTokens != null) e.push(['max_tokens', J.int(req.maxOutputTokens)]);
  if (req.responseMimeType === 'application/json') e.push(['response_format', J.obj([['type', J.str('json_object')]])]);
  return J.obj(e).toString();
}

/** Parses `choices[0].message.content` (+ `usage`) of an OpenAI-compatible response. */
export function parseOpenAiResponse(body: string, requestedModel: string): GeminiResponse {
  let root: JsonElement | null = null;
  try {
    root = parseJson(body, true);
  } catch {
    root = null;
  }
  if (!(root instanceof JsonObject)) throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiNonJsonBody(body.slice(0, 120)));
  const choices = root.get('choices');
  const first = choices instanceof JsonArray ? choices.items[0] : undefined;
  if (!(first instanceof JsonObject)) throw new AiException('INVALID_RESPONSE', Wa2I18n.s.errAiNoCandidates);
  const msg = first.get('message');
  const contentEl = msg instanceof JsonObject ? msg.get('content') : undefined;
  const text = contentEl instanceof JsonPrimitive && !contentEl.isNull ? contentEl.content : '';
  const finishEl = first.get('finish_reason');
  const finish = contentOrNull(finishEl instanceof JsonPrimitive ? finishEl : undefined);
  const u = root.get('usage');
  const num = (o: JsonObject, k: string) => {
    const v = o.get(k);
    return v instanceof JsonPrimitive && /^\d+$/.test(v.content) ? Number(v.content) : null;
  };
  const usage = u instanceof JsonObject ? { promptTokens: num(u, 'prompt_tokens') ?? 0, outputTokens: num(u, 'completion_tokens') ?? 0, cachedTokens: null } : null;
  const modelEl = root.get('model');
  const model = modelEl instanceof JsonPrimitive && !modelEl.isNull && !isBlank(modelEl.content) ? modelEl.content : requestedModel;
  return { text, model, finishReason: finish === 'length' ? 'MAX_TOKENS' : finish, usage };
}
