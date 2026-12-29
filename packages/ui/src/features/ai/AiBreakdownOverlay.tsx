import { useState, type FormEvent } from 'react';
import { useAppStore, useStrings, useViewport } from '../../app/AppContext.js';
import {
  IconBook,
  IconChevronLeft,
  IconChevronRight,
  IconFlame,
  IconRotate,
  IconSend,
  IconSparkles,
  IconVolume,
  IconWarning,
} from '../../components/Icons.js';
import { CloseButton, MenuButton } from '../../components/Primitives.js';
import { PullDismissSheet } from '../../components/PullDismissSheet.js';
import { OfflinePackOfferCard } from './OfflinePackCards.js';

/**
 * AI Breakdown Overlay (`AiBreakdownOverlay.kt`):
 * - Pull-dismiss sheet with interactive ruby/furigana sentence spans.
 * - 2-stage loading skeleton -> full Simplified Chinese breakdown (AI output ALWAYS stays Simplified Chinese).
 * - Semantic chunk strip + Textbook (Book SVG) vs Spoken Evolution (Flame SVG) + 1..5 formality meter.
 * - Vocab & grammar cards, source badge (`Offline Pack` / `Cached` / `Online`), follow-up tutor chat thread.
 * - Prev/Next live line nav (bottom thumb bar on compact portrait) + Regenerate + persona chips.
 */
export function AiBreakdownOverlay({
  onOpenSettings,
}: {
  readonly onOpenSettings?: () => void;
}) {
  const strings = useStrings();
  const vp = useViewport();
  const state = useAppStore((s) => s.aiBreakdown);
  const settings = useAppStore((s) => s.settings);
  const backlog = useAppStore((s) => s.backlog);

  const updateSettings = useAppStore((s) => s.updateSettings);
  const closeAiBreakdown = useAppStore((s) => s.closeAiBreakdown);
  const selectAiChunk = useAppStore((s) => s.selectAiChunk);
  const navigateAiLine = useAppStore((s) => s.navigateAiLine);
  const regenerateAiBreakdown = useAppStore((s) => s.regenerateAiBreakdown);
  const sendAiFollowUp = useAppStore((s) => s.sendAiFollowUp);
  const replayLineVoice = useAppStore((s) => s.replayLineVoice);
  const showToast = useAppStore((s) => s.showToast);

  const [followUpDraft, setFollowUpDraft] = useState('');

  if (!state) return null;

  const personaName =
    settings.aiPersonaId === 'kazusa'
      ? strings.aiPersonaKazusaName
      : settings.aiPersonaId === 'setsuna'
        ? strings.aiPersonaSetsunaName
        : settings.aiCustomPersonaName || 'Tutor';

  const curIdx = backlog.findIndex(
    (r) => r.scene === state.lineRef.scene && r.token === state.lineRef.token,
  );
  const canPrev = !state.isSample && curIdx > 0;
  const canNext = !state.isSample && curIdx >= 0 && curIdx < backlog.length - 1;

  const data = state.status.kind === 'ready' ? state.status.data : null;
  const rubyTokens = data?.ruby ?? state.scriptRuby;
  const activeChunk = data?.chunks.find((c) => c.id === state.activeChunkId) ?? data?.chunks[0] ?? null;

  const handleFollowUpSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!followUpDraft.trim()) return;
    const q = followUpDraft;
    setFollowUpDraft('');
    void sendAiFollowUp(q);
  };

  const sourceBadgeLabel =
    data?.source === 'offline-pack'
      ? strings.aiSourceOffline
      : data?.source === 'cached'
        ? strings.aiSourceCached
        : strings.aiSourceOnline;

  return (
    <PullDismissSheet
      onDismiss={closeAiBreakdown}
      maxWidthPx={980}
      testId="ai-breakdown-overlay"
      className="wa2-ai-sheet"
    >
      {/* Header: Title, Nav/Personas/Regenerate, Close */}
      <div className="wa2-ai-header">
        <div className="wa2-ai-header-top">
          <div className="wa2-ai-title-row">
            <IconSparkles size={18} />
            <h2 className="wa2-modal-title">{strings.aiBreakdownTitle(personaName)}</h2>
          </div>
          <CloseButton onClose={closeAiBreakdown} label={strings.commonClose} testId="ai-close-btn" />
        </div>

        <div className="wa2-ai-chip-bar">
          {!state.isSample && !vp.isPortrait && (
            <>
              <button
                type="button"
                className="wa2-pill-chip"
                disabled={!canPrev}
                data-testid="ai-prev-line-btn"
                onClick={() => void navigateAiLine(-1)}
              >
                <IconChevronLeft size={14} />
                <span>{strings.aiPrevLine}</span>
              </button>
              <button
                type="button"
                className="wa2-pill-chip"
                disabled={!canNext}
                data-testid="ai-next-line-btn"
                onClick={() => void navigateAiLine(1)}
              >
                <span>{strings.aiNextLine}</span>
                <IconChevronRight size={14} />
              </button>
            </>
          )}

          {(['kazusa', 'setsuna', 'custom'] as const).map((pid) => {
            const label =
              pid === 'kazusa'
                ? strings.aiPersonaKazusaName
                : pid === 'setsuna'
                  ? strings.aiPersonaSetsunaName
                  : strings.aiPersonaCustomChip(settings.aiCustomPersonaName);
            const active = settings.aiPersonaId === pid;
            return (
              <button
                key={pid}
                type="button"
                className={`wa2-pill-chip ${active ? 'wa2-pill-chip--active' : ''}`}
                onClick={() => {
                  updateSettings((s) => ({ ...s, aiPersonaId: pid }));
                  showToast(strings.toastPersonaSwitched);
                }}
              >
                {label}
              </button>
            );
          })}

          <button
            type="button"
            className="wa2-pill-chip"
            disabled={state.status.kind === 'loading-skeleton'}
            data-testid="ai-regenerate-btn"
            onClick={() => void regenerateAiBreakdown()}
          >
            <IconRotate size={14} />
            <span>{strings.aiRegenerateBtn}</span>
          </button>
        </div>
      </div>

      {/* Main content (2-pane on wide, stacked on narrow) */}
      <div className={`wa2-ai-body ${vp.width >= 680 ? 'wa2-ai-body--wide' : ''}`}>
        {/* Left / Top pane: Interactive ruby sentence + translations + chunk strip */}
        <div className="wa2-ai-pane">
          <div className="wa2-card wa2-ai-sentence-card">
            <div className="wa2-ai-sentence-top">
              <span className="wa2-speaker-tag">
                {state.speakerJp || state.speakerCn || strings.commonNarration}
              </span>
              <div className="wa2-ai-badges">
                {data && (
                  <span className="wa2-source-badge" data-testid="ai-source-badge">
                    {sourceBadgeLabel}
                  </span>
                )}
                {state.voice && (
                  <button
                    type="button"
                    className="wa2-pill-chip"
                    onClick={() => replayLineVoice(state.lineRef)}
                  >
                    <IconVolume size={14} />
                    <span>{strings.aiVoiceBtn}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Interactive ruby/furigana sentence (click token -> highlights chunk) */}
            <div className="wa2-ai-ruby-sentence" data-testid="ai-ruby-sentence" lang="ja">
              {rubyTokens.map((tok, i) => {
                const owningChunk = data?.chunks.find(
                  (c) => tok.startChar >= c.startChar && tok.startChar < c.endChar,
                );
                const isSelected = owningChunk && owningChunk.id === activeChunk?.id;
                const isFocus =
                  state.focusCharIndex !== null &&
                  state.focusCharIndex >= tok.startChar &&
                  state.focusCharIndex < tok.endChar;

                if (tok.base === '\n') return <br key={i} />;
                return (
                  <span
                    key={i}
                    className={[
                      'wa2-ai-token',
                      isSelected ? 'wa2-ai-token--selected' : '',
                      isFocus ? 'wa2-ai-token--focus' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => {
                      if (owningChunk) selectAiChunk(owningChunk.id);
                    }}
                  >
                    {tok.ruby ? (
                      <ruby>
                        {tok.base}
                        <rt>{tok.ruby}</rt>
                      </ruby>
                    ) : (
                      tok.base
                    )}
                  </span>
                );
              })}
            </div>

            {state.cnText && <p className="wa2-ai-cn-ref">{state.cnText}</p>}
          </div>

          {/* Stage 1: Skeleton */}
          {state.status.kind === 'loading-skeleton' && (
            <div className="wa2-card wa2-skeleton-card" data-testid="ai-skeleton">
              <p className="wa2-muted">{strings.aiStageLoadingSkeleton}</p>
              <div className="wa2-skeleton-line wa2-skeleton-line--lg" />
              <div className="wa2-skeleton-line" />
              <div className="wa2-skeleton-line wa2-skeleton-line--sm" />
            </div>
          )}

          {/* Error state + Offline Pack offer */}
          {state.status.kind === 'error' && (
            <div className="wa2-ai-error-wrap">
              <div className="wa2-card wa2-error-card">
                <p className="wa2-status-err">
                  <IconWarning size={16} /> {state.status.message}
                </p>
                {onOpenSettings && (
                  <MenuButton title={strings.aiOpenSettingsBtn} compact onClick={onOpenSettings} />
                )}
              </div>
              <OfflinePackOfferCard />
            </div>
          )}

          {/* Stage 2: Translations + clickable chunk strip */}
          {data && (
            <>
              <div className="wa2-card wa2-ai-trans-card" data-testid="ai-translations">
                <div className="wa2-ai-sublabel">{strings.aiTranslationLabel}</div>
                <p className="wa2-ai-cn-body">{data.translationCn}</p>
                <div className="wa2-ai-sublabel">{strings.aiLiteralLabel}</div>
                <p className="wa2-muted">{data.literalCn}</p>
              </div>

              <div className="wa2-ai-chunk-strip" data-testid="ai-chunk-strip">
                {data.chunks.map((chunk) => (
                  <button
                    key={chunk.id}
                    type="button"
                    className={`wa2-pill-chip ${activeChunk?.id === chunk.id ? 'wa2-pill-chip--active' : ''}`}
                    onClick={() => selectAiChunk(chunk.id)}
                  >
                    {chunk.surface}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Right / Bottom pane: Chunk cards (textbook vs spoken + formality), vocab, grammar, follow-up */}
        <div className="wa2-ai-pane">
          {data && activeChunk && (
            <div className="wa2-card wa2-ai-chunk-detail" data-testid="ai-chunk-detail">
              <div className="wa2-ai-chunk-surface">{activeChunk.surface}</div>
              <div className="wa2-ai-evolution-grid">
                <div className="wa2-evo-box wa2-evo-box--textbook">
                  <div className="wa2-evo-title">
                    <IconBook size={14} />
                    <span>{strings.aiTextbookLabel}</span>
                  </div>
                  <div className="wa2-evo-text">{activeChunk.textbookForm}</div>
                </div>
                <div className="wa2-evo-box wa2-evo-box--spoken">
                  <div className="wa2-evo-title">
                    <IconFlame size={14} />
                    <span>{strings.aiSpokenLabel}</span>
                  </div>
                  <div className="wa2-evo-text">{activeChunk.spokenEvolution}</div>
                </div>
              </div>

              <div className="wa2-formality-row">
                <span className="wa2-muted">{strings.aiFormalityLabel}</span>
                <div className="wa2-formality-bars" aria-label={`${activeChunk.formality}/5`}>
                  {[1, 2, 3, 4, 5].map((lv) => (
                    <span
                      key={lv}
                      className={`wa2-formality-pip ${lv <= activeChunk.formality ? 'wa2-formality-pip--on' : ''}`}
                    />
                  ))}
                </div>
                <span className="wa2-muted">{activeChunk.formality}/5</span>
              </div>
              <p className="wa2-ai-cn-body">{activeChunk.explanationCn}</p>
            </div>
          )}

          {data && data.vocab.length > 0 && (
            <div className="wa2-card" data-testid="ai-vocab-card">
              <div className="wa2-ai-sublabel">{strings.aiVocabSection}</div>
              <div className="wa2-vocab-list">
                {data.vocab.map((v, i) => (
                  <div key={i} className="wa2-vocab-row">
                    <span className="wa2-vocab-word">
                      {v.word} <span className="wa2-muted">({v.reading})</span>
                    </span>
                    <span className="wa2-tag">{v.partOfSpeech}</span>
                    <span className="wa2-vocab-meaning">{v.meaningCn}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {data && data.grammar.length > 0 && (
            <div className="wa2-card" data-testid="ai-grammar-card">
              <div className="wa2-ai-sublabel">{strings.aiGrammarSection}</div>
              {data.grammar.map((g, i) => (
                <div key={i} className="wa2-grammar-item">
                  <div className="wa2-grammar-pattern">{g.pattern}</div>
                  <div className="wa2-ai-cn-body">{g.meaningCn}</div>
                  <div className="wa2-muted">{g.nuanceCn}</div>
                </div>
              ))}
            </div>
          )}

          {/* Follow-Up Q&A thread (AI output Simplified Chinese) */}
          {data && (
            <div className="wa2-card wa2-followup-card" data-testid="ai-followup-section">
              <div className="wa2-ai-sublabel">{strings.aiFollowUpSection}</div>
              {state.followUps.length > 0 && (
                <div className="wa2-followup-list">
                  {state.followUps.map((msg) => (
                    <div
                      key={msg.id}
                      className={`wa2-followup-msg wa2-followup-msg--${msg.role}`}
                    >
                      {msg.text}
                    </div>
                  ))}
                </div>
              )}
              <form className="wa2-followup-form" onSubmit={handleFollowUpSubmit}>
                <input
                  type="text"
                  className="wa2-text-input"
                  value={followUpDraft}
                  placeholder={strings.aiFollowUpPlaceholder}
                  data-testid="ai-followup-input"
                  onChange={(e) => setFollowUpDraft(e.target.value)}
                />
                <button
                  type="submit"
                  className="wa2-btn wa2-btn--accent"
                  disabled={state.sendingFollowUp || !followUpDraft.trim()}
                  data-testid="ai-followup-send"
                >
                  <IconSend size={14} />
                  <span>{strings.aiFollowUpSend}</span>
                </button>
              </form>
            </div>
          )}
        </div>
      </div>

      {/* Portrait bottom thumb nav bar */}
      {vp.isPortrait && !state.isSample && (
        <div className="wa2-ai-bottom-nav">
          <MenuButton
            title={strings.aiPrevLine}
            icon={<IconChevronLeft size={14} />}
            enabled={canPrev}
            compact
            fullWidth
            onClick={() => void navigateAiLine(-1)}
          />
          <MenuButton
            title={strings.aiVoiceBtn}
            icon={<IconVolume size={14} />}
            enabled={state.voice !== null}
            compact
            fullWidth
            onClick={() => replayLineVoice(state.lineRef)}
          />
          <MenuButton
            title={strings.aiNextLine}
            icon={<IconChevronRight size={14} />}
            enabled={canNext}
            compact
            fullWidth
            onClick={() => void navigateAiLine(1)}
          />
        </div>
      )}
    </PullDismissSheet>
  );
}
