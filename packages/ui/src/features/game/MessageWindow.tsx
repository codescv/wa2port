import { Fragment, type MouseEvent } from 'react';
import type { DialogueLine, DisplayLang, FuriganaMode, RichText, TextItem } from '@wa2port/engine';
import { useStrings } from '../../app/AppContext.js';
import { IconSparkles, IconVolume } from '../../components/Icons.js';
import { extractPlainTextFromRich } from '../../adapters/types.js';
import { AdvPillsLogic, DeckLayout, MessageLayout, TextScale, type DeckBothMode } from './game-layout.js';

interface RenderedRichProps {
  readonly rich: RichText;
  readonly isJp: boolean;
  readonly visibleChars: number;
  readonly furiganaMode: FuriganaMode;
  readonly revealedGroups: readonly number[];
  readonly tapToAnalyze: boolean;
  readonly onRevealRubyGroup?: (groupId: number) => void;
  readonly onTapJpChar?: (charIndex: number) => void;
}

function codesToString(codes: Int32Array): string {
  let s = '';
  for (let i = 0; i < codes.length; i++) {
    s += String.fromCodePoint(codes[i]!);
  }
  return s;
}

function RichDialogueBlock({
  rich,
  isJp,
  visibleChars,
  furiganaMode,
  revealedGroups,
  tapToAnalyze,
  onRevealRubyGroup,
  onTapJpChar,
}: RenderedRichProps) {
  let consumed = 0;
  let jpCharOffset = 0;
  let rubyGroupId = 0;
  const reserveRubyHeadroom = isJp && furiganaMode !== 'OFF';

  return (
    <span className={`wa2-rich-block ${reserveRubyHeadroom ? 'wa2-rich-block--ruby' : ''}`} lang={isJp ? 'ja' : 'zh-Hans'}>
      {rich.items.map((item: TextItem, idx: number) => {
        if (consumed >= visibleChars) return null;

        if (item.kind === 'newline' || item.kind === 'pageBreak') {
          consumed += 1;
          return <br key={idx} />;
        }
        if (item.kind === 'wait') {
          return null;
        }
        if (item.kind === 'run') {
          const full = codesToString(item.codes);
          const take = Math.min(full.length, visibleChars - consumed);
          const startOffset = jpCharOffset;
          consumed += take;
          jpCharOffset += take;
          const slice = full.slice(0, take);
          if (!isJp || !tapToAnalyze || !onTapJpChar) {
            return <Fragment key={idx}>{slice}</Fragment>;
          }
          return (
            <span
              key={idx}
              className="wa2-jp-tappable"
              onClick={(e: MouseEvent) => {
                e.stopPropagation();
                onTapJpChar(startOffset);
              }}
            >
              {slice}
            </span>
          );
        }
        if (item.kind === 'ruby') {
          const base = codesToString(item.base);
          const reading = codesToString(item.reading);
          const take = Math.min(base.length, visibleChars - consumed);
          const startOffset = jpCharOffset;
          consumed += take;
          jpCharOffset += take;
          const baseSlice = base.slice(0, take);
          const myGroup = rubyGroupId++;

          if (!isJp || furiganaMode === 'OFF') {
            return <Fragment key={idx}>{baseSlice}</Fragment>;
          }

          const isRevealed = !item.auto || furiganaMode === 'ALL' || revealedGroups.includes(myGroup);

          return (
            <ruby
              key={idx}
              data-testid={`ruby-group-${myGroup}`}
              data-ruby-revealed={isRevealed ? 'true' : 'false'}
              className={`wa2-ruby ${furiganaMode === 'TAP' && item.auto ? 'wa2-ruby--tap' : ''}`}
              onClick={(e: MouseEvent) => {
                if (furiganaMode === 'TAP' && item.auto && !isRevealed && onRevealRubyGroup) {
                  e.stopPropagation();
                  onRevealRubyGroup(myGroup);
                  if (tapToAnalyze && onTapJpChar) {
                    onTapJpChar(startOffset);
                  }
                  return;
                }
                if (tapToAnalyze && onTapJpChar) {
                  e.stopPropagation();
                  onTapJpChar(startOffset);
                }
              }}
            >
              {baseSlice}
              <rt className={isRevealed ? 'wa2-rt wa2-rt--visible' : 'wa2-rt wa2-rt--hidden'}>
                {reading}
              </rt>
            </ruby>
          );
        }
        return null;
      })}
    </span>
  );
}

export interface MessageWindowProps {
  readonly line: DialogueLine;
  readonly page: readonly DialogueLine[];
  readonly isNovelMode: boolean;
  readonly portrait: boolean;
  readonly bothMode: DeckBothMode;
  readonly lang: DisplayLang;
  readonly textScale: number;
  readonly windowOpacity: number;
  readonly furiganaMode: FuriganaMode;
  readonly visibleJp: number;
  readonly visibleCn: number;
  readonly waiting: boolean;
  readonly aiTapToAnalyze: boolean;
  readonly revealedRubyGroups: readonly number[];
  readonly revealedPageRubyGroups: Readonly<Record<string, readonly number[]>>;
  readonly onRevealRubyGroup: (groupId: number) => void;
  readonly onRevealPageRubyGroup: (lineKey: string, groupId: number) => void;
  readonly onReplayVoice: () => void;
  readonly onOpenAi: (focusCharIndex: number | null) => void;
}

export function MessageWindow({
  line,
  page,
  isNovelMode,
  portrait,
  bothMode,
  lang,
  textScale,
  windowOpacity,
  furiganaMode,
  visibleJp,
  visibleCn,
  waiting,
  aiTapToAnalyze,
  revealedRubyGroups,
  revealedPageRubyGroups,
  onRevealRubyGroup,
  onRevealPageRubyGroup,
  onReplayVoice,
  onOpenAi,
}: MessageWindowProps) {
  const strings = useStrings();
  const scaleFactor = TextScale.factor(textScale);
  const opacity = Math.max(0, Math.min(1, windowOpacity / 100));

  const speakerCn = extractPlainTextFromRich(line.speakerCn).trim();
  const speakerJp = extractPlainTextFromRich(line.speakerJp).trim();
  const hasCn = line.cn !== null && !line.cn.isEmpty;
  const twoCol = lang === 'BOTH' && hasCn;
  const stacked = portrait && twoCol && bothMode === 'STACKED';

  // Constant font sizing scaled strictly by user's textScale (70..150%)
  const baseStagePx = twoCol ? MessageLayout.TWO_COL_PX : MessageLayout.MAIN_PX;
  const deckScale = portrait ? DeckLayout.DECK_SCALE : 0.62;
  const fontSizePx = Math.round(baseStagePx * deckScale * scaleFactor * 10) / 10;
  const nameFontPx = Math.round(MessageLayout.NAME_PX * deckScale * scaleFactor * 10) / 10;

  const showVoicePill = line.ref.voice !== null;
  const showRimAiPill = !isNovelMode && AdvPillsLogic.showsRimAi(line.jp.isEmpty, portrait);

  // Deduplicated bilingual speaker nameplate
  const namePrimary =
    lang === 'JP' ? speakerJp : lang === 'CN' ? speakerCn || speakerJp : speakerCn || speakerJp;
  const nameSecondary =
    lang === 'BOTH' && speakerCn && speakerJp && speakerCn !== speakerJp ? speakerJp : '';

  const activeLines = isNovelMode ? (page.length > 0 ? page : [line]) : [line];

  return (
    <div
      className={[
        'wa2-msg-window',
        portrait ? 'wa2-msg-window--portrait' : 'wa2-msg-window--landscape',
        isNovelMode ? 'wa2-msg-window--novel' : 'wa2-msg-window--adv',
      ].join(' ')}
      data-testid="message-window"
      data-layout-mode={portrait ? (stacked ? 'portrait-stacked' : 'portrait-two-col') : twoCol ? 'landscape-two-col' : 'landscape-single'}
      style={{
        backgroundColor: `rgba(10, 20, 40, ${opacity})`,
        borderColor: `rgba(74, 106, 153, ${0.6 * opacity + 0.2})`,
      }}
    >
      {/* Detached NamePlate overlapping top edge */}
      {!isNovelMode && namePrimary && (
        <div
          className="wa2-nameplate"
          data-testid="nameplate"
          style={{
            backgroundColor: `rgba(22, 40, 74, ${portrait ? 1 : 0.35 + 0.6 * opacity})`,
            fontSize: `${nameFontPx}px`,
          }}
        >
          <span className="wa2-nameplate-primary">{namePrimary}</span>
          {nameSecondary && <span className="wa2-nameplate-secondary">{nameSecondary}</span>}
        </div>
      )}

      {/* Rim AdvPills: Landscape ADV has [AI Breakdown] [Voice Replay]; Portrait deck has [Voice Replay] */}
      {(showRimAiPill || showVoicePill) && (
        <div className="wa2-adv-pills" data-testid="adv-pills">
          {showRimAiPill && (
            <button
              type="button"
              className="wa2-adv-pill wa2-adv-pill--ai"
              data-testid="adv-pill-ai"
              onClick={(e) => {
                e.stopPropagation();
                onOpenAi(null);
              }}
            >
              <IconSparkles size={14} />
              <span>{strings.advPillAi}</span>
            </button>
          )}
          {showVoicePill && (
            <button
              type="button"
              className="wa2-adv-pill wa2-adv-pill--voice"
              data-testid="adv-pill-voice"
              onClick={(e) => {
                e.stopPropagation();
                onReplayVoice();
              }}
            >
              <IconVolume size={14} />
              <span>{strings.advPillVoice}</span>
            </button>
          )}
        </div>
      )}

      {/* Scrollable dialogue text area (consumes direct vertical drag when overflowing) */}
      <div
        className="wa2-msg-scroll"
        data-testid="message-scroll"
        style={{ fontSize: `${fontSizePx}px`, lineHeight: MessageLayout.LINE_PITCH }}
      >
        {activeLines.map((entry, entryIdx) => {
          const isLast = entryIdx === activeLines.length - 1;
          const vJp = isLast ? visibleJp : Number.MAX_SAFE_INTEGER;
          const vCn = isLast ? visibleCn : Number.MAX_SAFE_INTEGER;
          const lineKey = `${entry.ref.scene}:${entry.ref.token}`;
          const lineRevealed = isNovelMode
            ? (revealedPageRubyGroups[lineKey] ?? [])
            : revealedRubyGroups;
          const handleReveal = (gid: number) => {
            if (isNovelMode) onRevealPageRubyGroup(lineKey, gid);
            else onRevealRubyGroup(gid);
          };

          const entryCn = entry.cn && !entry.cn.isEmpty ? entry.cn : null;
          const showTwo = lang === 'BOTH' && entryCn !== null;

          return (
            <div key={lineKey + '-' + entryIdx} className="wa2-msg-entry">
              {isNovelMode && (entry.speakerCn || entry.speakerJp) && (
                <div className="wa2-novel-speaker">
                  {extractPlainTextFromRich(lang === 'JP' ? entry.speakerJp : entry.speakerCn ?? entry.speakerJp)}
                </div>
              )}

              {showTwo && stacked ? (
                <div className="wa2-bilingual-stacked">
                  <div className="wa2-col-cn" data-testid="msg-col-cn">
                    <RichDialogueBlock
                      rich={entryCn}
                      isJp={false}
                      visibleChars={vCn}
                      furiganaMode={furiganaMode}
                      revealedGroups={[]}
                      tapToAnalyze={false}
                    />
                  </div>
                  <div className="wa2-stacked-divider" />
                  <div className="wa2-col-jp" data-testid="msg-col-jp">
                    <RichDialogueBlock
                      rich={entry.jp}
                      isJp
                      visibleChars={vJp}
                      furiganaMode={furiganaMode}
                      revealedGroups={lineRevealed}
                      tapToAnalyze={aiTapToAnalyze && !isNovelMode}
                      onRevealRubyGroup={handleReveal}
                      onTapJpChar={(charIdx) => onOpenAi(charIdx)}
                    />
                  </div>
                </div>
              ) : showTwo ? (
                <div className="wa2-bilingual-columns">
                  <div className="wa2-col-cn" data-testid="msg-col-cn">
                    <RichDialogueBlock
                      rich={entryCn}
                      isJp={false}
                      visibleChars={vCn}
                      furiganaMode={furiganaMode}
                      revealedGroups={[]}
                      tapToAnalyze={false}
                    />
                  </div>
                  <div className="wa2-col-divider" />
                  <div className="wa2-col-jp" data-testid="msg-col-jp">
                    <RichDialogueBlock
                      rich={entry.jp}
                      isJp
                      visibleChars={vJp}
                      furiganaMode={furiganaMode}
                      revealedGroups={lineRevealed}
                      tapToAnalyze={aiTapToAnalyze && !isNovelMode}
                      onRevealRubyGroup={handleReveal}
                      onTapJpChar={(charIdx) => onOpenAi(charIdx)}
                    />
                  </div>
                </div>
              ) : lang === 'CN' && entryCn ? (
                <div className="wa2-col-cn" data-testid="msg-col-cn">
                  <RichDialogueBlock
                    rich={entryCn}
                    isJp={false}
                    visibleChars={vCn}
                    furiganaMode={furiganaMode}
                    revealedGroups={[]}
                    tapToAnalyze={false}
                  />
                </div>
              ) : (
                <div className="wa2-col-jp" data-testid="msg-col-jp">
                  <RichDialogueBlock
                    rich={entry.jp}
                    isJp
                    visibleChars={vJp}
                    furiganaMode={furiganaMode}
                    revealedGroups={lineRevealed}
                    tapToAnalyze={aiTapToAnalyze && !isNovelMode}
                    onRevealRubyGroup={handleReveal}
                    onTapJpChar={(charIdx) => onOpenAi(charIdx)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {waiting && <span className="wa2-wait-mark" data-testid="wait-mark" aria-hidden="true" />}
    </div>
  );
}
