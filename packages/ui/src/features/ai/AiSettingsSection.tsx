import { useState } from 'react';
import type { AiProviderType, ProxyAuthStyle, VertexAuthMode } from '@wa2port/engine';
import { useAppStore, useStrings } from '../../app/AppContext.js';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconEye,
  IconEyeOff,
  IconSparkles,
  IconWarning,
} from '../../components/Icons.js';
import {
  ConfirmDialog,
  LabeledSlider,
  MenuButton,
  OptionRow,
  SectionTitle,
  Segmented,
} from '../../components/Primitives.js';
import { OfflinePackSettingsCard } from './OfflinePackCards.js';

const MODEL_PRESETS = [
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gpt-4o-mini',
] as const;

const VERTEX_LOCATIONS = ['global', 'us-central1', 'us-east5', 'asia-northeast1'] as const;

function SecretInput({
  label,
  value,
  placeholder,
  testId,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly testId?: string;
  readonly onChange: (val: string) => void;
}) {
  const strings = useStrings();
  const [reveal, setReveal] = useState(false);

  return (
    <div className="wa2-field">
      <label className="wa2-field-label">{label}</label>
      <div className="wa2-input-with-btn">
        <input
          type={reveal ? 'text' : 'password'}
          className="wa2-text-input"
          value={value}
          placeholder={placeholder}
          data-testid={testId}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className="wa2-input-eye-btn"
          aria-label={reveal ? strings.aiSecretHide : strings.aiSecretShow}
          onClick={() => setReveal((r) => !r)}
        >
          {reveal ? <IconEyeOff size={16} /> : <IconEye size={16} />}
        </button>
      </div>
    </div>
  );
}

/**
 * Full 3-provider AI settings (`gemini-api`, `vertex-ai`, `openai-compatible`),
 * persona settings, `aiTapToAnalyze` (default `false`), `aiPrefetchEnabled` / `aiPrefetchDailyLimit` (`300`),
 * offline `.wa2ai` pack card, secrets isolated in secure store.
 */
export function AiSettingsSection() {
  const strings = useStrings();
  const settings = useAppStore((s) => s.settings);
  const aiSecrets = useAppStore((s) => s.aiSecrets);
  const aiTesting = useAppStore((s) => s.aiTesting);
  const aiTestResult = useAppStore((s) => s.aiTestResult);
  const aiCacheStats = useAppStore((s) => s.aiCacheStats);
  const aiPrefetchedCount = useAppStore((s) => s.aiPrefetchedCount);
  const aiPrefetchHitCount = useAppStore((s) => s.aiPrefetchHitCount);

  const updateSettings = useAppStore((s) => s.updateSettings);
  const updateAiSecret = useAppStore((s) => s.updateAiSecret);
  const testAiConnection = useAppStore((s) => s.testAiConnection);
  const clearAiCache = useAppStore((s) => s.clearAiCache);
  const openAiSample = useAppStore((s) => s.openAiSample);

  const [extraHeadersOpen, setExtraHeadersOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const ai = settings.ai;
  const setAi = (updater: (prev: typeof ai) => typeof ai) =>
    updateSettings((s) => ({ ...s, ai: updater(s.ai) }));

  return (
    <section className="wa2-settings-section" data-testid="ai-settings-section">
      <SectionTitle text={strings.aiSectionTitle} />

      <OfflinePackSettingsCard />

      <OptionRow label={strings.aiProviderLabel}>
        <Segmented<AiProviderType>
          testId="ai-provider-segmented"
          selected={ai.providerType}
          onSelect={(providerType) => setAi((p) => ({ ...p, providerType }))}
          options={[
            { value: 'gemini-api', label: strings.aiProviderGemini },
            { value: 'vertex-ai', label: strings.aiProviderVertex },
            { value: 'openai-compatible', label: strings.aiProviderOpenAi },
          ]}
        />
      </OptionRow>

      {ai.providerType === 'gemini-api' && (
        <>
          <SecretInput
            label={strings.aiApiKeyLabel}
            value={aiSecrets.geminiApiKey}
            placeholder="AIza…"
            testId="ai-gemini-key"
            onChange={(v) => updateAiSecret('geminiApiKey', v)}
          />
          <div className="wa2-field">
            <label className="wa2-field-label">{strings.aiCustomBaseUrlLabel}</label>
            <input
              type="url"
              className="wa2-text-input"
              value={ai.customBaseUrl}
              placeholder="https://generativelanguage.googleapis.com"
              onChange={(e) => setAi((p) => ({ ...p, customBaseUrl: e.target.value }))}
            />
            <span className="wa2-field-hint">{strings.aiCustomBaseUrlHelper}</span>
          </div>
          <OptionRow label={strings.aiApiVersionLabel}>
            <Segmented<'v1beta' | 'v1'>
              selected={ai.geminiApiVersion}
              onSelect={(geminiApiVersion) => setAi((p) => ({ ...p, geminiApiVersion }))}
              options={[
                { value: 'v1beta', label: 'v1beta' },
                { value: 'v1', label: 'v1' },
              ]}
            />
          </OptionRow>
          {ai.customBaseUrl.trim().length > 0 && (
            <OptionRow label={strings.aiProxyAuthLabel}>
              <Segmented<ProxyAuthStyle>
                selected={ai.proxyAuthStyle}
                onSelect={(proxyAuthStyle) => setAi((p) => ({ ...p, proxyAuthStyle }))}
                options={[
                  { value: 'x-goog-api-key', label: strings.aiProxyAuthHeader },
                  { value: 'bearer', label: strings.aiProxyAuthBearer },
                  { value: 'query-key', label: strings.aiProxyAuthQuery },
                ]}
              />
            </OptionRow>
          )}
        </>
      )}

      {ai.providerType === 'vertex-ai' && (
        <>
          <div className="wa2-field">
            <label className="wa2-field-label">{strings.aiVertexProjectLabel}</label>
            <input
              type="text"
              className="wa2-text-input"
              value={ai.vertexProject}
              placeholder="my-cloud-project"
              data-testid="ai-vertex-project"
              onChange={(e) => setAi((p) => ({ ...p, vertexProject: e.target.value.trim() }))}
            />
          </div>
          <OptionRow label={strings.aiVertexLocationLabel}>
            <Segmented<string>
              selected={ai.vertexLocation}
              onSelect={(vertexLocation) => setAi((p) => ({ ...p, vertexLocation }))}
              options={VERTEX_LOCATIONS.map((loc) => ({ value: loc, label: loc }))}
            />
          </OptionRow>
          <OptionRow label={strings.aiVertexAuthLabel}>
            <Segmented<VertexAuthMode>
              selected={ai.vertexAuthMode}
              onSelect={(vertexAuthMode) => setAi((p) => ({ ...p, vertexAuthMode }))}
              options={[
                { value: 'service-account', label: strings.aiVertexAuthSa },
                { value: 'access-token', label: strings.aiVertexAuthToken },
                { value: 'express-api-key', label: strings.aiVertexAuthExpress },
              ]}
            />
          </OptionRow>
          {ai.vertexAuthMode === 'service-account' && (
            <div className="wa2-field">
              <label className="wa2-field-label">{strings.aiSaJsonLabel}</label>
              <textarea
                className="wa2-textarea"
                rows={3}
                value={aiSecrets.vertexServiceAccountJson}
                placeholder='{"type":"service_account","client_email":"...","private_key":"..."}'
                onChange={(e) => updateAiSecret('vertexServiceAccountJson', e.target.value)}
              />
            </div>
          )}
          {ai.vertexAuthMode === 'access-token' && (
            <SecretInput
              label={strings.aiVertexAuthToken}
              value={aiSecrets.vertexAccessToken}
              onChange={(v) => updateAiSecret('vertexAccessToken', v)}
            />
          )}
          {ai.vertexAuthMode === 'express-api-key' && (
            <SecretInput
              label={strings.aiVertexAuthExpress}
              value={aiSecrets.vertexApiKey}
              onChange={(v) => updateAiSecret('vertexApiKey', v)}
            />
          )}
          <div className="wa2-field">
            <label className="wa2-field-label">{strings.aiCustomBaseUrlLabel}</label>
            <input
              type="url"
              className="wa2-text-input"
              value={ai.customBaseUrl}
              placeholder="https://aiplatform.googleapis.com"
              onChange={(e) => setAi((p) => ({ ...p, customBaseUrl: e.target.value }))}
            />
          </div>
        </>
      )}

      {ai.providerType === 'openai-compatible' && (
        <>
          <div className="wa2-field">
            <label className="wa2-field-label">{strings.aiCustomBaseUrlLabel}</label>
            <input
              type="url"
              className="wa2-text-input"
              value={ai.customBaseUrl}
              placeholder="https://api.openai.com/v1"
              data-testid="ai-openai-base-url"
              onChange={(e) => setAi((p) => ({ ...p, customBaseUrl: e.target.value }))}
            />
            <span className="wa2-field-hint">{strings.aiCustomBaseUrlHelper}</span>
          </div>
          <SecretInput
            label={strings.aiApiKeyLabel}
            value={aiSecrets.openAIApiKey}
            placeholder="sk-…"
            testId="ai-openai-key"
            onChange={(v) => updateAiSecret('openAIApiKey', v)}
          />
        </>
      )}

      {/* Extra Headers (stored in secure store, never settings.json) */}
      <button
        type="button"
        className="wa2-collapse-btn"
        onClick={() => setExtraHeadersOpen((o) => !o)}
      >
        {extraHeadersOpen ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
        <span>{strings.aiExtraHeadersToggle}</span>
      </button>
      {extraHeadersOpen && (
        <div className="wa2-field">
          <label className="wa2-field-label">{strings.aiExtraHeadersLabel}</label>
          <textarea
            className="wa2-textarea"
            rows={3}
            value={aiSecrets.extraHeaders}
            placeholder="X-Proxy-Token: {apiKey}"
            onChange={(e) => updateAiSecret('extraHeaders', e.target.value)}
          />
        </div>
      )}

      <OptionRow label={strings.aiModelLabel}>
        <Segmented<string>
          selected={ai.model}
          onSelect={(model) => setAi((p) => ({ ...p, model }))}
          options={MODEL_PRESETS.map((m) => ({ value: m, label: m }))}
        />
      </OptionRow>
      <div className="wa2-field">
        <label className="wa2-field-label">{strings.aiCustomModelLabel}</label>
        <input
          type="text"
          className="wa2-text-input"
          value={ai.model}
          onChange={(e) => setAi((p) => ({ ...p, model: e.target.value.trim() }))}
        />
      </div>

      {/* Persona Settings */}
      <OptionRow label={strings.aiPersonaLabel}>
        <Segmented<string>
          testId="ai-persona-segmented"
          selected={settings.aiPersonaId}
          onSelect={(aiPersonaId) => updateSettings((s) => ({ ...s, aiPersonaId }))}
          options={[
            { value: 'kazusa', label: strings.aiPersonaKazusaName },
            { value: 'setsuna', label: strings.aiPersonaSetsunaName },
            { value: 'custom', label: strings.aiPersonaCustomChip(settings.aiCustomPersonaName) },
          ]}
        />
      </OptionRow>
      {settings.aiPersonaId === 'custom' ? (
        <div className="wa2-card">
          <div className="wa2-field">
            <label className="wa2-field-label">{strings.aiCustomNameLabel}</label>
            <input
              type="text"
              className="wa2-text-input"
              value={settings.aiCustomPersonaName}
              placeholder="Tutor"
              onChange={(e) => updateSettings((s) => ({ ...s, aiCustomPersonaName: e.target.value }))}
            />
          </div>
          <div className="wa2-field">
            <label className="wa2-field-label">{strings.aiCustomSoulLabel}</label>
            <textarea
              className="wa2-textarea"
              rows={3}
              value={settings.aiCustomPersonaSoul}
              onChange={(e) => updateSettings((s) => ({ ...s, aiCustomPersonaSoul: e.target.value }))}
            />
          </div>
        </div>
      ) : (
        <p className="wa2-muted">
          {settings.aiPersonaId === 'kazusa' ? strings.aiPersonaKazusaDesc : strings.aiPersonaSetsunaDesc}
        </p>
      )}

      <OptionRow label={strings.aiTapToAnalyzeLabel}>
        <Segmented<boolean>
          testId="ai-tap-analyze-segmented"
          selected={settings.aiTapToAnalyze}
          onSelect={(aiTapToAnalyze) => updateSettings((s) => ({ ...s, aiTapToAnalyze }))}
          options={[
            { value: false, label: strings.commonOff },
            { value: true, label: strings.aiTapToAnalyzeOn },
          ]}
        />
      </OptionRow>

      <OptionRow label={strings.aiCacheLabel}>
        <Segmented<boolean>
          selected={ai.cacheEnabled}
          onSelect={(cacheEnabled) => setAi((p) => ({ ...p, cacheEnabled }))}
          options={[
            { value: true, label: strings.commonOn },
            { value: false, label: strings.commonOff },
          ]}
        />
      </OptionRow>

      <OptionRow label={strings.aiPrefetchLabel}>
        <Segmented<boolean>
          selected={settings.aiPrefetchEnabled}
          onSelect={(aiPrefetchEnabled) => updateSettings((s) => ({ ...s, aiPrefetchEnabled }))}
          options={[
            { value: false, label: strings.commonOff },
            { value: true, label: strings.commonOn },
          ]}
        />
      </OptionRow>

      <LabeledSlider
        label={strings.aiPrefetchDailyLimitLabel}
        value={settings.aiPrefetchDailyLimit}
        min={50}
        max={1000}
        step={50}
        valueText={`${settings.aiPrefetchDailyLimit}`}
        testId="ai-prefetch-limit-slider"
        onChange={(aiPrefetchDailyLimit) => updateSettings((s) => ({ ...s, aiPrefetchDailyLimit }))}
      />
      <p className="wa2-field-hint">
        {strings.aiPrefetchHint(aiPrefetchedCount, aiPrefetchHitCount, settings.aiPrefetchDailyLimit)}
      </p>

      <LabeledSlider
        label={strings.aiTemperatureLabel}
        value={Math.round(ai.temperature * 10)}
        min={0}
        max={10}
        valueText={ai.temperature.toFixed(1)}
        onChange={(v) => setAi((p) => ({ ...p, temperature: v / 10 }))}
      />

      <OptionRow label={strings.aiThinkingLabel}>
        <Segmented<number>
          selected={ai.thinkingBudget}
          onSelect={(thinkingBudget) => setAi((p) => ({ ...p, thinkingBudget }))}
          options={[
            { value: -1, label: strings.commonDefault },
            { value: 0, label: strings.aiThinkingOff },
            { value: 512, label: '512' },
            { value: 2048, label: '2048' },
            { value: 8192, label: '8192' },
          ]}
        />
      </OptionRow>

      <LabeledSlider
        label={strings.aiTimeoutLabel}
        value={Math.round(ai.timeoutMs / 1000)}
        min={10}
        max={180}
        valueText={`${Math.round(ai.timeoutMs / 1000)} s`}
        onChange={(sec) => setAi((p) => ({ ...p, timeoutMs: sec * 1000 }))}
      />

      {aiTestResult && (
        <p className={aiTestResult.ok ? 'wa2-status-ok' : 'wa2-status-err'} data-testid="ai-test-result">
          {aiTestResult.ok ? <IconCheck size={15} /> : <IconWarning size={15} />}{' '}
          {aiTestResult.ok
            ? `${aiTestResult.model} · ${aiTestResult.latencyMs} ms · ${aiTestResult.message}`
            : aiTestResult.message}
        </p>
      )}

      <div className="wa2-btn-row">
        <MenuButton
          title={aiTesting ? strings.aiTestingBtn : strings.aiTestBtn}
          enabled={!aiTesting}
          compact
          testId="ai-test-btn"
          onClick={() => void testAiConnection()}
        />
        <MenuButton
          title={strings.aiClearCacheBtn}
          subtitle={strings.aiCacheStats(aiCacheStats.entries, Math.ceil(aiCacheStats.bytes / 1024))}
          compact
          onClick={() => setConfirmClear(true)}
        />
        <MenuButton
          title={strings.aiPreviewBtn}
          icon={<IconSparkles size={15} />}
          primary
          compact
          testId="ai-sample-preview-btn"
          onClick={() => void openAiSample()}
        />
      </div>

      {confirmClear && (
        <ConfirmDialog
          message={strings.aiClearCacheConfirm}
          confirmLabel={strings.commonClear}
          cancelLabel={strings.commonCancel}
          onConfirm={() => {
            setConfirmClear(false);
            clearAiCache();
          }}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </section>
  );
}
