import { useEffect, useRef, useState } from 'react';
import type { CalendarCard, ChoiceOption, DisplayLang, FuriganaMode, LineRef, OrientationMode } from '@wa2port/engine';
import { formatSceneLabel, useAppStore, useStrings, useViewport } from '../../app/AppContext.js';
import {
  IconArrowDown,
  IconCalendar,
  IconClose,
  IconEyeOff,
  IconPlay,
  IconSparkles,
  IconUndo,
} from '../../components/Icons.js';
import { CloseButton, ConfirmDialog, MenuButton, Segmented } from '../../components/Primitives.js';
import { PullDismissSheet } from '../../components/PullDismissSheet.js';
import { extractPlainTextFromRich } from '../../adapters/types.js';
import { TextScale } from './game-layout.js';

export function ChoiceCards({
  choices,
  lang,
  portrait,
  onChoose,
}: {
  readonly choices: readonly ChoiceOption[];
  readonly lang: DisplayLang;
  readonly portrait: boolean;
  readonly onChoose: (index: number) => void;
}) {
  if (choices.length === 0) return null;

  return (
    <div
      className={`wa2-choices-wrap ${portrait ? 'wa2-choices-wrap--portrait' : 'wa2-choices-wrap--landscape'}`}
      data-testid="choice-cards"
    >
      <div className="wa2-choices-list">
        {choices.map((ch, idx) => {
          const cn = extractPlainTextFromRich(ch.cn).trim();
          const jp = extractPlainTextFromRich(ch.jp).trim();
          return (
            <button
              key={ch.token}
              type="button"
              className="wa2-choice-card"
              data-testid={`choice-card-${idx}`}
              onClick={(e) => {
                e.stopPropagation();
                onChoose(idx);
              }}
            >
              {lang === 'JP' || !cn ? (
                <span className="wa2-choice-main">{jp}</span>
              ) : lang === 'CN' ? (
                <span className="wa2-choice-main">{cn}</span>
              ) : (
                <>
                  <span className="wa2-choice-main">{cn}</span>
                  <span className="wa2-choice-sub">{jp}</span>
                </>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function BacklogOverlay({
  entries,
  onClose,
}: {
  readonly entries: readonly LineRef[];
  readonly onClose: () => void;
}) {
  const strings = useStrings();
  const vp = useViewport();
  const lang = useAppStore((s) => s.settings.lang);
  const textScale = useAppStore((s) => s.settings.textScale);
  const engine = useAppStore((s) => s.runtime.engine);
  const replayLineVoice = useAppStore((s) => s.replayLineVoice);
  const openAiBreakdown = useAppStore((s) => s.openAiBreakdown);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries.length]);

  const scrollToLatest = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const scaleFactor = TextScale.factor(textScale);

  return (
    <PullDismissSheet
      onDismiss={onClose}
      maxWidthPx={760}
      testId="backlog-overlay"
      className="wa2-backlog-sheet"
    >
      <div className="wa2-sheet-header">
        <h2 className="wa2-modal-title">{strings.backlogTitle}</h2>
        <CloseButton onClose={onClose} label={strings.commonClose} testId="backlog-close-btn" />
      </div>

      <div
        ref={listRef}
        className="wa2-backlog-list"
        style={{ fontSize: `${Math.round(15 * scaleFactor)}px` }}
      >
        {entries.length === 0 ? (
          <p className="wa2-muted">{strings.backlogEmpty}</p>
        ) : (
          entries.map((ref, idx) => {
            const resolved = engine.resolve(ref);
            const speaker = extractPlainTextFromRich(
              lang === 'JP' ? resolved.speakerJp : resolved.speakerCn ?? resolved.speakerJp,
            );
            const cn = extractPlainTextFromRich(resolved.cn);
            const jp = extractPlainTextFromRich(resolved.jp);
            return (
              <div key={`${ref.scene}-${ref.token}-${idx}`} className="wa2-backlog-item">
                <div className="wa2-backlog-text">
                  {speaker && <div className="wa2-backlog-speaker">{speaker}</div>}
                  {lang !== 'JP' && cn && <div className="wa2-backlog-main">{cn}</div>}
                  {(lang !== 'CN' || !cn) && (
                    <div className={lang === 'BOTH' && cn ? 'wa2-backlog-sub' : 'wa2-backlog-main'}>
                      {jp}
                    </div>
                  )}
                </div>
                <div className="wa2-backlog-actions">
                  {!resolved.jp.isEmpty && (
                    <button
                      type="button"
                      className="wa2-circle-btn wa2-circle-btn--ai"
                      aria-label={strings.advPillAi}
                      data-testid={`backlog-ai-${idx}`}
                      onClick={() => void openAiBreakdown(resolved)}
                    >
                      <IconSparkles size={15} />
                    </button>
                  )}
                  {ref.voice && (
                    <button
                      type="button"
                      className="wa2-circle-btn wa2-circle-btn--voice"
                      aria-label={strings.advPillVoice}
                      data-testid={`backlog-voice-${idx}`}
                      onClick={() => replayLineVoice(ref)}
                    >
                      <IconPlay size={15} />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {vp.isPortrait && (
        <div className="wa2-backlog-footer">
          <MenuButton
            title={strings.backlogLatestBtn}
            icon={<IconArrowDown size={15} />}
            compact
            fullWidth
            onClick={scrollToLatest}
          />
          <MenuButton
            title={strings.commonClose}
            icon={<IconClose size={15} />}
            compact
            fullWidth
            onClick={onClose}
          />
        </div>
      )}
    </PullDismissSheet>
  );
}

export function GameMenu({
  onResume,
  onSave,
  onLoad,
  onQuickLoad,
  onLog,
  onConfig,
  onHideWindow,
  onReturnTitle,
}: {
  readonly onResume: () => void;
  readonly onSave: () => void;
  readonly onLoad: () => void;
  readonly onQuickLoad: () => void;
  readonly onLog: () => void;
  readonly onConfig: () => void;
  readonly onHideWindow: () => void;
  readonly onReturnTitle: () => void;
}) {
  const strings = useStrings();
  const vp = useViewport();
  const scene = useAppStore((s) => s.scene);
  const inReplayMode = useAppStore((s) => s.inReplayMode);
  const settings = useAppStore((s) => s.settings);
  const capabilities = useAppStore((s) => s.runtime.platform.capabilities);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [confirmTitle, setConfirmTitle] = useState(false);

  const exitLabel = inReplayMode ? strings.menuExitReplay : strings.menuReturnTitle;

  return (
    <>
      <PullDismissSheet
        onDismiss={onResume}
        maxWidthPx={480}
        testId="game-menu"
        className={vp.isPortrait ? 'wa2-menu-sheet--portrait' : 'wa2-menu-sheet--landscape'}
      >
        <div className="wa2-sheet-header">
          <div>
            <h2 className="wa2-modal-title">{strings.menuHeader}</h2>
            <p className="wa2-muted">{formatSceneLabel(scene, strings)}</p>
          </div>
          <CloseButton onClose={onResume} label={strings.commonClose} testId="menu-close-btn" />
        </div>

        <div className="wa2-menu-body">
          {capabilities.supportsOrientationLock && (
            <Segmented<OrientationMode>
              fullWidth
              selected={settings.orientation}
              onSelect={(mode) => updateSettings((s) => ({ ...s, orientation: mode }))}
              options={[
                { value: 'PORTRAIT', label: strings.orientPortrait },
                { value: 'LANDSCAPE', label: strings.orientLandscape },
                { value: 'AUTO', label: strings.orientAuto },
              ]}
            />
          )}

          <Segmented<DisplayLang>
            fullWidth
            testId="menu-lang-segmented"
            selected={settings.lang}
            onSelect={(lang) => updateSettings((s) => ({ ...s, lang }))}
            options={[
              { value: 'BOTH', label: strings.scriptLangBoth },
              { value: 'JP', label: strings.scriptLangJp },
              { value: 'CN', label: strings.scriptLangCn },
            ]}
          />

          <div className="wa2-menu-furigana-row">
            <span className="wa2-muted">{strings.configFurigana}</span>
            <Segmented<FuriganaMode>
              testId="menu-furigana-segmented"
              selected={settings.furiganaMode}
              onSelect={(furiganaMode) => updateSettings((s) => ({ ...s, furiganaMode }))}
              options={[
                { value: 'ALL', label: strings.furiganaModeAll },
                { value: 'TAP', label: strings.furiganaModeTap },
                { value: 'OFF', label: strings.furiganaModeOff },
              ]}
            />
          </div>

          <div className="wa2-quick-chips-grid">
            <button
              type="button"
              className="wa2-chip-btn"
              data-testid="menu-chip-window"
              onClick={() =>
                updateSettings((s) => ({
                  ...s,
                  windowMode: s.windowMode === 'ADV' ? 'NOVEL' : 'ADV',
                }))
              }
            >
              {strings.menuChipWindow(settings.windowMode)}
            </button>
            <button
              type="button"
              className={`wa2-chip-btn ${settings.textScale !== TextScale.DEFAULT ? 'wa2-chip-btn--active' : ''}`}
              data-testid="menu-chip-font"
              onClick={() =>
                updateSettings((s) => {
                  const next = TextScale.nextPreset(s.textScale);
                  return { ...s, textScale: next, deckTextScale: next };
                })
              }
            >
              {strings.menuChipFont(TextScale.clamp(settings.textScale))}
            </button>
            <button
              type="button"
              className={`wa2-chip-btn ${settings.aiTapToAnalyze ? 'wa2-chip-btn--active' : ''}`}
              data-testid="menu-chip-tap-analyze"
              onClick={() => updateSettings((s) => ({ ...s, aiTapToAnalyze: !s.aiTapToAnalyze }))}
            >
              <IconSparkles size={14} />
              <span>{settings.aiTapToAnalyze ? strings.menuChipTapOn : strings.menuChipTapOff}</span>
            </button>
            <button
              type="button"
              className="wa2-chip-btn"
              data-testid="menu-chip-hide-window"
              onClick={onHideWindow}
            >
              <IconEyeOff size={14} />
              <span>{strings.menuChipHideWindow}</span>
            </button>
          </div>

          <div className="wa2-divider" />

          <div className="wa2-menu-action-grid">
            {!inReplayMode && (
              <>
                <MenuButton title={strings.menuSave} compact testId="menu-save" onClick={onSave} />
                <MenuButton title={strings.menuLoad} compact testId="menu-load" onClick={onLoad} />
                <MenuButton title={strings.menuQuickLoad} compact testId="menu-qload" onClick={onQuickLoad} />
              </>
            )}
            <MenuButton title={strings.menuLog} compact testId="menu-log" onClick={onLog} />
            <MenuButton title={strings.menuConfig} compact testId="menu-config" onClick={onConfig} />
            <MenuButton
              title={exitLabel}
              compact
              testId="menu-title"
              onClick={() => {
                if (inReplayMode) onReturnTitle();
                else setConfirmTitle(true);
              }}
            />
          </div>

          <MenuButton
            title={strings.menuResume}
            primary
            fullWidth
            testId="menu-resume"
            onClick={onResume}
          />
        </div>
      </PullDismissSheet>

      {confirmTitle && (
        <ConfirmDialog
          message={strings.menuReturnTitleConfirm}
          confirmLabel={exitLabel}
          cancelLabel={strings.commonCancel}
          onConfirm={() => {
            setConfirmTitle(false);
            onReturnTitle();
          }}
          onCancel={() => setConfirmTitle(false)}
        />
      )}
    </>
  );
}

export function CalendarCardOverlay({ calendar }: { readonly calendar: CalendarCard | null }) {
  if (!calendar) return null;
  const mm = String(calendar.month).padStart(2, '0');
  const dd = String(calendar.day).padStart(2, '0');
  return (
    <div className="wa2-calendar-card" data-testid="calendar-card">
      <IconCalendar size={14} />
      <span>
        {calendar.year}.{mm}.{dd}
      </span>
    </div>
  );
}

export function QuickLoadUndoToast({ portrait }: { readonly portrait: boolean }) {
  const strings = useStrings();
  const undoAction = useAppStore((s) => s.undoAction);
  const performUndo = useAppStore((s) => s.performUndo);
  const dismissUndo = useAppStore((s) => s.dismissUndo);
  const showToast = useAppStore((s) => s.showToast);

  useEffect(() => {
    if (!undoAction) return;
    const timer = setTimeout(dismissUndo, 5000);
    return () => clearTimeout(timer);
  }, [undoAction, dismissUndo]);

  if (!undoAction) return null;

  return (
    <div
      className={`wa2-undo-toast ${portrait ? 'wa2-undo-toast--portrait' : 'wa2-undo-toast--landscape'}`}
      data-testid="undo-toast"
    >
      <span>{undoAction.message}</span>
      <button
        type="button"
        className="wa2-undo-btn"
        data-testid="undo-action-btn"
        onClick={() => {
          performUndo();
          showToast(strings.toastUndone);
        }}
      >
        <IconUndo size={14} />
        <span>{strings.toastUndoBtn}</span>
      </button>
    </div>
  );
}
