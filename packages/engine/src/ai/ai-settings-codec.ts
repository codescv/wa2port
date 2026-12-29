import type { AiProviderConfig, AiProviderType, ProxyAuthStyle, VertexAuthMode } from './ai-types.js';
import { AiSettings, DEFAULT_AI_PROVIDER_SETTINGS, EMPTY_AI_SECRETS, type AiProviderSettings, type AiSecrets } from './ai-endpoints.js';
import { J, JsonObject, parseJson, type JsonElement } from '../util/json.js';
import { ObjReader, isNullEl, jfloat } from '../util/kjson.js';

/**
 * JSON codec of [AiProviderSettings] (port of `ExplainJsonCodec.encodeSettings` /
 * `decodeSettings`: kotlinx `AiJson` with `encodeDefaults`, `ignoreUnknownKeys`, `isLenient`,
 * `coerceInputValues`). Field order follows the Kotlin data class; the TS-only `openaiApiKey`
 * (iOS OpenAI-compatible provider) is appended and ignored by Android.
 *
 * v2 persists only the secret-free [AiProviderConfig] (`encodeConfig`); secrets live in the
 * platform secure store. `decode` also reads legacy v1 `settings.json` payloads that still carry
 * secrets, for the one-time migration (`splitSecrets`). Missing `vertexProject` decodes to the v2
 * default `""`; legacy hard-coded defaults are reset by `resetLegacyVertexProject`.
 */
const CONFIG_KEYS = [
  'providerType',
  'geminiApiVersion',
  'customBaseUrl',
  'proxyAuthStyle',
  'vertexProject',
  'vertexLocation',
  'vertexAuthMode',
  'model',
  'temperature',
  'thinkingBudget',
  'timeoutMs',
  'cacheEnabled',
] as const;

function fieldJson(s: AiProviderSettings, k: keyof AiProviderSettings): JsonElement {
  const v = s[k];
  if (k === 'temperature') return jfloat(v as number);
  if (typeof v === 'number') return J.int(v);
  if (typeof v === 'boolean') return J.bool(v);
  return J.str(String(v));
}

/** Kotlin data-class property order of `AiProviderSettings` (+ `openaiApiKey`). */
const ALL_KEYS: ReadonlyArray<keyof AiProviderSettings> = [
  'providerType',
  'geminiApiKey',
  'geminiApiVersion',
  'customBaseUrl',
  'proxyAuthStyle',
  'extraHeaders',
  'vertexProject',
  'vertexLocation',
  'vertexAuthMode',
  'vertexServiceAccountJson',
  'vertexAccessToken',
  'vertexApiKey',
  'model',
  'temperature',
  'thinkingBudget',
  'timeoutMs',
  'cacheEnabled',
  'openaiApiKey',
];

export const AiSettingsCodec = {
  /** Full settings (including secrets) — legacy wire format; never persist this in v2. */
  encode(s: AiProviderSettings): string {
    return J.obj(ALL_KEYS.map((k) => [k, fieldJson(s, k)] as const)).toString();
  },

  /** Secret-free persisted config (`settings.json` in v2). */
  encodeConfig(c: AiProviderConfig): string {
    const s: AiProviderSettings = { ...DEFAULT_AI_PROVIDER_SETTINGS, ...c };
    return J.obj(CONFIG_KEYS.map((k) => [k, fieldJson(s, k)] as const)).toString();
  },

  /** Tolerant decode (unknown keys ignored, nulls → defaults) + model normalization. */
  decode(text: string): AiProviderSettings {
    const root = parseJson(text, true);
    if (!(root instanceof JsonObject)) throw new Error('AiProviderSettings: expected a JSON object');
    const r = new ObjReader(root, '');
    const d = DEFAULT_AI_PROVIDER_SETTINGS;
    const has = (k: string) => r.has(k) && !isNullEl(r.raw(k));
    const str = (k: keyof AiProviderSettings) => (has(k) ? r.str(k) : (d[k] as string));
    const s: AiProviderSettings = {
      providerType: str('providerType') as AiProviderType,
      geminiApiKey: str('geminiApiKey'),
      geminiApiVersion: str('geminiApiVersion') as AiProviderSettings['geminiApiVersion'],
      customBaseUrl: str('customBaseUrl'),
      proxyAuthStyle: str('proxyAuthStyle') as ProxyAuthStyle,
      extraHeaders: str('extraHeaders'),
      vertexProject: str('vertexProject'),
      vertexLocation: str('vertexLocation'),
      vertexAuthMode: str('vertexAuthMode') as VertexAuthMode,
      vertexServiceAccountJson: str('vertexServiceAccountJson'),
      vertexAccessToken: str('vertexAccessToken'),
      vertexApiKey: str('vertexApiKey'),
      openaiApiKey: has('openaiApiKey') ? r.str('openaiApiKey') : has('openAIApiKey') ? r.str('openAIApiKey') : d.openaiApiKey,
      model: str('model'),
      temperature: has('temperature') ? r.float('temperature') : d.temperature,
      thinkingBudget: has('thinkingBudget') ? r.int('thinkingBudget') : d.thinkingBudget,
      timeoutMs: has('timeoutMs') ? r.int('timeoutMs') : d.timeoutMs,
      cacheEnabled: has('cacheEnabled') ? r.bool('cacheEnabled') : d.cacheEnabled,
    };
    return AiSettings.withNormalizedModel(s);
  },

  /** Splits runtime settings into the persisted config and the secure-store secrets. */
  splitSecrets(s: AiProviderSettings): { config: AiProviderConfig; secrets: AiSecrets } {
    const config = Object.fromEntries(CONFIG_KEYS.map((k) => [k, s[k]])) as unknown as AiProviderConfig;
    const secrets = Object.fromEntries(Object.keys(EMPTY_AI_SECRETS).map((k) => [k, s[k as keyof AiSecrets]])) as unknown as AiSecrets;
    return { config, secrets };
  },
};
