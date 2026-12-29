import { useState } from 'react';
import type { AppLanguage, DisplayLang, FuriganaMode, OrientationMode, WindowMode } from '@wa2port/engine';
import { useAppStore, useStrings, useViewport } from '../../app/AppContext.js';
import { IconFolder, IconMail, IconMinus, IconPlus, IconTerminal } from '../../components/Icons.js';
import {
  CloseButton,
  LabeledSlider,
  MenuButton,
  OptionRow,
  SectionTitle,
  Segmented,
} from '../../components/Primitives.js';
import type { ConfigCategory } from '../../store/app-store.js';
import { AiSettingsSection } from '../ai/AiSettingsSection.js';
import { DeckLayout, MessageLayout, TEXT_SPEED_INSTANT, TextScale } from '../game/game-layout.js';
import { CloudSyncSection } from '../sync/CloudSyncSection.js';
import { ApkUpdateStatusBlock } from '../title/UpdateDialog.js';

const PREVIEW_CN = '「……啊，下雪了呢。今年的冬天，肯定也会很冷吧。」';
const PREVIEW_JP_TOKENS: readonly { base: string; ruby?: string }[] = [
  { base: '「……あ、' },
  { base: '雪', ruby: 'ゆき' },
  { base: 'だね。' },
  { base: '今年', ruby: 'ことし' },
  { base: 'の' },
  { base: '冬', ruby: 'ふゆ' },
  { base: 'も、きっと' },
  { base: '寒', ruby: 'さむ' },
  { base: 'くなるね」' },
];

function FontPreviewCard({
  percent,
  lang,
  furiganaMode,
  portrait,
}: {
  readonly percent: number;
  readonly lang: DisplayLang;
  readonly furiganaMode: FuriganaMode;
  readonly portrait: boolean;
}) {
  const strings = useStrings();
  const [revealed, setRevealed] = useState<readonly number[]>([]);
  const scale = TextScale.factor(percent);
  const bilingual = lang === 'BOTH';
  const basePx = (bilingual ? MessageLayout.TWO_COL_PX : MessageLayout.MAIN_PX) * DeckLayout.DECK_SCALE * scale;
  const capChars = bilingual ? Math.round(19 / scale) : Math.round(34 / scale);

  const presetLabels: Record<number, string> = {
    85: strings.textScaleSmall,
    100: strings.textScaleNormal,
    115: strings.textScaleLarge,
    130: strings.textScaleXLarge,
    145: strings.textScaleXXLarge,
  };
  const layoutName = bilingual
    ? portrait
      ? strings.configPreviewLayoutStacked
      : strings.configPreviewLayoutTwoCol
    : strings.configPreviewLayoutSingle;

  const renderJp = () => (
    <div className="wa2-preview-jp" lang="ja" style={{ fontSize: `${Math.round(basePx)}px` }}>
      {PREVIEW_JP_TOKENS.map((tok, i) => {
        if (!tok.ruby || furiganaMode === 'OFF') return <span key={i}>{tok.base}</span>;
        const show = furiganaMode === 'ALL' || revealed.includes(i);
        return (
          <ruby
            key={i}
            className={furiganaMode === 'TAP' ? 'wa2-ruby wa2-ruby--tap' : 'wa2-ruby'}
            onClick={() => {
              if (furiganaMode !== 'TAP') return;
              setRevealed((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]));
            }}
          >
            {tok.base}
            <rt className={show ? 'wa2-rt wa2-rt--visible' : 'wa2-rt wa2-rt--hidden'}>{tok.ruby}</rt>
          </ruby>
        );
      })}
    </div>
  );

  return (
    <div className="wa2-font-preview" data-testid="config-font-preview">
      <div className="wa2-field-hint">
        {portrait ? strings.configPreviewPortraitTitle : strings.configPreviewTitle}
      </div>
      <div className="wa2-preview-box">
        <span className="wa2-preview-name">雪菜</span>
        {bilingual && !portrait ? (
          <div className="wa2-bilingual-columns">
            <div style={{ fontSize: `${Math.round(basePx)}px` }}>{PREVIEW_CN}</div>
            <div className="wa2-col-divider" />
            {renderJp()}
          </div>
        ) : bilingual ? (
          <div className="wa2-bilingual-stacked">
            <div style={{ fontSize: `${Math.round(basePx)}px` }}>{PREVIEW_CN}</div>
            <div className="wa2-stacked-divider" />
            {renderJp()}
          </div>
        ) : lang === 'JP' ? (
          renderJp()
        ) : (
          <div style={{ fontSize: `${Math.round(basePx)}px` }}>{PREVIEW_CN}</div>
        )}
      </div>
      <div className="wa2-field-hint">
        {strings.configPreviewCaption(percent, presetLabels[percent] ?? null, layoutName, capChars)}
      </div>
    </div>
  );
}

/**
 * ConfigPanel (used both full-screen from Title and as in-game overlay):
 * - Exact `Settings.kt` v2 matrix (`SettingsV2`).
 * - Platform capability gating:
 *   - Android: Manual APK update check UI + passive Web OTA status line (no manual OTA check button).
 *   - iOS: Passive Web OTA status line ONLY — strictly NO manual update or OTA check button!
 *   - Web: Version info + passive SW auto-update note (no update button).
 */
export function ConfigPanel({
  onClose,
  inGame = false,
}: {
  readonly onClose: () => void;
  readonly inGame?: boolean;
}) {
  const strings = useStrings();
  const vp = useViewport();
  const initialCategory = useAppStore((s) => s.configCategory);
  const settings = useAppStore((s) => s.settings);
  const capabilities = useAppStore((s) => s.runtime.platform.capabilities);
  const appVersion = useAppStore((s) => s.runtime.platform.appVersion);
  const otaStatus = useAppStore((s) => s.otaStatus);
  const apkUpdate = useAppStore((s) => s.apkUpdate);

  const updateSettings = useAppStore((s) => s.updateSettings);
  const navigate = useAppStore((s) => s.navigate);
  const checkForApkUpdate = useAppStore((s) => s.checkForApkUpdate);
  const openFeedback = useAppStore((s) => s.openFeedback);
  const openDiagLog = useAppStore((s) => s.openDiagLog);

  const [category, setCategory] = useState<ConfigCategory>(initialCategory);

  const tabs: readonly { id: ConfigCategory; label: string }[] = [
    { id: 'ALL', label: strings.configTabAll },
    { id: 'TEXT_DISPLAY', label: strings.configTabTextDisplay },
    { id: 'AUDIO', label: strings.configTabAudio },
    { id: 'CLOUD_SYNC', label: strings.configTabCloudSync },
    { id: 'AI', label: strings.configTabAi },
    { id: 'UPDATE', label: strings.configTabUpdate },
  ];

  const presetOptions = [
    { value: 85, name: strings.textScaleSmall, pct: '85%' },
    { value: 100, name: strings.textScaleNormal, pct: '100%' },
    { value: 115, name: strings.textScaleLarge, pct: '115%' },
    { value: 130, name: strings.textScaleXLarge, pct: '130%' },
    { value: 145, name: strings.textScaleXXLarge, pct: '145%' },
  ];

  const otaStateText =
    otaStatus?.state === 'active-ota'
      ? strings.otaStateActiveOta
      : otaStatus?.state === 'pending-restart'
        ? strings.otaStatePendingRestart
        : otaStatus?.state === 'rolled-back'
          ? strings.otaStateRolledBack
          : strings.otaStateBundled;

  const setTextScale = (val: number) =>
    updateSettings((s) => {
      const clamped = TextScale.clamp(val);
      return { ...s, textScale: clamped, deckTextScale: clamped };
    });

  return (
    <div className="wa2-panel-screen" data-testid="config-screen">
      <header className="wa2-panel-header">
        <h1 className="wa2-panel-title">{strings.configTitle}</h1>
        <CloseButton onClose={onClose} label={strings.commonClose} testId="config-close-btn" />
      </header>

      <nav className="wa2-config-tabs" aria-label="Settings Categories" data-testid="config-tabs">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-testid={`config-tab-${tab.id}`}
            className={`wa2-pill-chip ${category === tab.id ? 'wa2-pill-chip--active' : ''}`}
            onClick={() => setCategory(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <div className="wa2-panel-scroll">
        {(category === 'ALL' || category === 'TEXT_DISPLAY') && (
          <section className="wa2-settings-section" data-testid="config-section-text-display">
            <SectionTitle text={strings.configSectionText} />

            <LabeledSlider
              label={strings.configTextSpeed}
              value={settings.textSpeed}
              min={5}
              max={TEXT_SPEED_INSTANT}
              valueText={
                settings.textSpeed >= TEXT_SPEED_INSTANT
                  ? strings.configTextSpeedInstant
                  : `${settings.textSpeed}/s`
              }
              testId="config-text-speed-slider"
              onChange={(textSpeed) => updateSettings((s) => ({ ...s, textSpeed }))}
            />

            <LabeledSlider
              label={strings.configAutoDelay}
              value={Math.round(settings.autoDelayMs / 100)}
              min={3}
              max={60}
              valueText={`${(settings.autoDelayMs / 1000).toFixed(1)} s`}
              testId="config-auto-delay-slider"
              onChange={(v) => updateSettings((s) => ({ ...s, autoDelayMs: v * 100 }))}
            />

            <div className="wa2-option-row wa2-option-row--stack">
              <div className="wa2-option-label">{strings.configFontPresets}</div>
              <div
                className="wa2-font-preset-grid"
                role="radiogroup"
                aria-label={strings.configFontPresets}
                data-testid="config-text-scale-presets"
              >
                {presetOptions.map((opt) => {
                  const active = TextScale.clamp(settings.textScale) === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`wa2-font-preset-item ${active ? 'wa2-font-preset-item--active' : ''}`}
                      onClick={() => setTextScale(opt.value)}
                    >
                      <span className="wa2-font-preset-name">{opt.name}</span>
                      <span className="wa2-font-preset-pct">{opt.pct}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="wa2-step-slider-row">
              <span className="wa2-slider-label">{strings.configFontSize}</span>
              <button
                type="button"
                className="wa2-step-btn"
                aria-label="Decrease font size"
                disabled={settings.textScale <= TextScale.MIN}
                onClick={() => setTextScale(TextScale.step(settings.textScale, false))}
              >
                <IconMinus size={16} />
              </button>
              <input
                type="range"
                className="wa2-range-input"
                min={TextScale.MIN}
                max={TextScale.MAX}
                step={TextScale.STEP}
                value={TextScale.clamp(settings.textScale)}
                data-testid="config-text-scale-slider"
                onChange={(e) => setTextScale(Number(e.target.value))}
              />
              <button
                type="button"
                className="wa2-step-btn"
                aria-label="Increase font size"
                disabled={settings.textScale >= TextScale.MAX}
                onClick={() => setTextScale(TextScale.step(settings.textScale, true))}
              >
                <IconPlus size={16} />
              </button>
              <span className="wa2-slider-value">{TextScale.clamp(settings.textScale)}%</span>
            </div>

            <FontPreviewCard
              percent={TextScale.clamp(settings.textScale)}
              lang={settings.lang}
              furiganaMode={settings.furiganaMode}
              portrait={vp.isPortrait}
            />

            <OptionRow label={strings.configFurigana}>
              <Segmented<FuriganaMode>
                testId="config-furigana-segmented"
                selected={settings.furiganaMode}
                onSelect={(furiganaMode) => updateSettings((s) => ({ ...s, furiganaMode }))}
                options={[
                  { value: 'ALL', label: strings.furiganaModeAll },
                  { value: 'TAP', label: strings.furiganaModeTap },
                  { value: 'OFF', label: strings.furiganaModeOff },
                ]}
              />
            </OptionRow>
            <p className="wa2-field-hint">{strings.configFuriganaHint}</p>

            <OptionRow label={strings.configWindowOpacityPresets}>
              <Segmented<number>
                selected={settings.windowOpacity}
                onSelect={(windowOpacity) => updateSettings((s) => ({ ...s, windowOpacity }))}
                options={[
                  { value: 85, label: strings.opacityPresetClear },
                  { value: 70, label: strings.opacityPresetOriginal },
                  { value: 50, label: strings.opacityPresetTranslucent },
                ]}
              />
            </OptionRow>

            <LabeledSlider
              label={strings.configWindowOpacity}
              value={settings.windowOpacity}
              min={0}
              max={100}
              valueText={`${settings.windowOpacity}%`}
              testId="config-opacity-slider"
              onChange={(windowOpacity) => updateSettings((s) => ({ ...s, windowOpacity }))}
            />

            <SectionTitle text={strings.configSectionDisplay} />

            <OptionRow label={strings.configAppLanguage}>
              <Segmented<AppLanguage>
                testId="config-app-lang-segmented"
                selected={settings.appLanguage}
                onSelect={(appLanguage) => updateSettings((s) => ({ ...s, appLanguage }))}
                options={[
                  { value: 'SYSTEM', label: strings.langSystemDefault },
                  { value: 'ZH', label: '中文' },
                  { value: 'EN', label: 'English' },
                  { value: 'JA', label: '日本語' },
                ]}
              />
            </OptionRow>

            <OptionRow label={strings.configOrientation}>
              <Segmented<OrientationMode>
                testId="config-orientation-segmented"
                selected={settings.orientation}
                onSelect={(orientation) => updateSettings((s) => ({ ...s, orientation }))}
                options={[
                  { value: 'PORTRAIT', label: strings.orientPortrait },
                  { value: 'LANDSCAPE', label: strings.orientLandscape },
                  { value: 'AUTO', label: strings.orientAuto },
                ]}
              />
            </OptionRow>
            <p className="wa2-field-hint">{strings.configOrientationHint}</p>

            <OptionRow label={strings.configScriptLanguage}>
              <Segmented<DisplayLang>
                testId="config-script-lang-segmented"
                selected={settings.lang}
                onSelect={(lang) => updateSettings((s) => ({ ...s, lang }))}
                options={[
                  { value: 'BOTH', label: strings.scriptLangBoth },
                  { value: 'CN', label: strings.scriptLangCn },
                  { value: 'JP', label: strings.scriptLangJp },
                ]}
              />
            </OptionRow>

            <OptionRow label={strings.configWindowMode}>
              <Segmented<WindowMode>
                testId="config-window-mode-segmented"
                selected={settings.windowMode}
                onSelect={(windowMode) => updateSettings((s) => ({ ...s, windowMode }))}
                options={[
                  { value: 'ADV', label: strings.windowModeAdv },
                  { value: 'NOVEL', label: strings.windowModeNovel },
                ]}
              />
            </OptionRow>

            <OptionRow label={strings.configSkip}>
              <Segmented<boolean>
                selected={settings.skipAll}
                onSelect={(skipAll) => updateSettings((s) => ({ ...s, skipAll }))}
                options={[
                  { value: false, label: strings.configSkipReadOnly },
                  { value: true, label: strings.configSkipAll },
                ]}
              />
            </OptionRow>

            <OptionRow label={strings.configGalleryShowAll}>
              <Segmented<boolean>
                testId="config-gallery-show-all"
                selected={settings.galleryShowAll}
                onSelect={(galleryShowAll) => updateSettings((s) => ({ ...s, galleryShowAll }))}
                options={[
                  { value: false, label: strings.commonOff },
                  { value: true, label: strings.commonOn },
                ]}
              />
            </OptionRow>

            <OptionRow label={strings.configMovieQuality}>
              <Segmented<'AUTO' | 'HD' | 'SD'>
                testId="config-movie-quality-segmented"
                selected={settings.movieQuality}
                onSelect={(movieQuality) => updateSettings((s) => ({ ...s, movieQuality }))}
                options={[
                  { value: 'AUTO', label: strings.movieQualityAuto },
                  { value: 'HD', label: strings.movieQualityHd },
                  { value: 'SD', label: strings.movieQualitySd },
                ]}
              />
            </OptionRow>
          </section>
        )}

        {(category === 'ALL' || category === 'AUDIO') && (
          <section className="wa2-settings-section" data-testid="config-section-audio">
            <SectionTitle text={strings.configSectionVolume} />
            <LabeledSlider
              label={strings.configVolumeBgm}
              value={settings.bgmVolume}
              min={0}
              max={100}
              valueText={`${settings.bgmVolume}`}
              testId="config-bgm-slider"
              onChange={(bgmVolume) => updateSettings((s) => ({ ...s, bgmVolume }))}
            />
            <LabeledSlider
              label={strings.configVolumeSe}
              value={settings.seVolume}
              min={0}
              max={100}
              valueText={`${settings.seVolume}`}
              testId="config-se-slider"
              onChange={(seVolume) => updateSettings((s) => ({ ...s, seVolume }))}
            />
            <LabeledSlider
              label={strings.configVolumeVoice}
              value={settings.voiceVolume}
              min={0}
              max={100}
              valueText={`${settings.voiceVolume}`}
              testId="config-voice-slider"
              onChange={(voiceVolume) => updateSettings((s) => ({ ...s, voiceVolume }))}
            />
          </section>
        )}

        {(category === 'ALL' || category === 'CLOUD_SYNC') && <CloudSyncSection />}

        {(category === 'ALL' || category === 'AI') && <AiSettingsSection />}

        {(category === 'ALL' || category === 'UPDATE') && (
          <section className="wa2-settings-section" data-testid="config-section-update">
            <SectionTitle text={strings.configSectionDataDiag} />
            <div className="wa2-btn-row">
              {!inGame && (
                <MenuButton
                  title={strings.configOpenAssetsBtn}
                  icon={<IconFolder size={15} />}
                  compact
                  onClick={() => navigate('assets')}
                />
              )}
              <MenuButton
                title={strings.configViewDiagLogBtn}
                icon={<IconTerminal size={15} />}
                compact
                testId="config-diag-log-btn"
                onClick={() => void openDiagLog()}
              />
              <MenuButton
                title={
                  capabilities.supportsNativeFeedbackSheet
                    ? strings.feedbackOpenSheetIosBtn
                    : strings.feedbackWriteBtn
                }
                icon={<IconMail size={15} />}
                primary
                compact
                testId="config-feedback-btn"
                onClick={() => void openFeedback()}
              />
            </div>

            <SectionTitle text={strings.updateSectionTitle} />
            <div className="wa2-card wa2-update-card" data-testid="config-version-card">
              <div className="wa2-version-row">
                <span className="wa2-muted">{strings.updateVersionRow}</span>
                <strong>v{appVersion}</strong>
                {/* Android ONLY: manual APK update check button. NEVER on iOS or Web! */}
                {capabilities.supportsApkUpdate && (
                  <MenuButton
                    title={
                      apkUpdate.kind === 'checking'
                        ? strings.updatePillChecking
                        : strings.updateCheckUpdateBtn
                    }
                    enabled={apkUpdate.kind !== 'checking' && apkUpdate.kind !== 'downloading'}
                    compact
                    testId="config-android-apk-check-btn"
                    onClick={() => void checkForApkUpdate()}
                  />
                )}
              </div>

              {capabilities.supportsApkUpdate && <ApkUpdateStatusBlock compact />}

              {/* Passive OTA status line on Android & iOS — NO manual OTA check button! */}
              {capabilities.supportsNativeOta && otaStatus && (
                <div className="wa2-ota-passive-line" data-testid="ota-passive-status">
                  <span className="wa2-muted">{strings.otaStatusLabel}:</span>
                  <span>
                    {otaStateText} ({otaStatus.activeWebVersion}
                    {otaStatus.pendingWebVersion ? ` → ${otaStatus.pendingWebVersion}` : ''})
                  </span>
                </div>
              )}

              {/* Web: Service Worker updates automatically on next launch (no button). */}
              {capabilities.platform === 'web' && (
                <p className="wa2-field-hint" data-testid="web-sw-update-note">
                  {strings.webSwAutoUpdateNote}
                </p>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export function ConfigScreen() {
  const navigate = useAppStore((s) => s.navigate);
  return <ConfigPanel onClose={() => navigate('title')} inGame={false} />;
}
