import { useState } from 'react';
import { useAppStore, useStrings, useViewport } from '../../app/AppContext.js';
import {
  IconMusicNote,
  IconNextTrack,
  IconPause,
  IconPlay,
  IconPrevTrack,
  IconRepeat,
  IconRepeatOne,
  IconShuffle,
  IconStop,
} from '../../components/Icons.js';
import { CloseButton, MenuButton, Segmented } from '../../components/Primitives.js';
import type { BgmPage, BgmTrackItem } from '../../adapters/types.js';

type BgmFilter = 'ALL' | BgmPage;

function isTrackUnlocked(entry: BgmTrackItem, gflags: Int32Array, bgmFlags: ReadonlySet<number>): boolean {
  if (entry.bgmId === 21) {
    return gflags[121] !== 0 || gflags[135] !== 0 || bgmFlags.has(21) || bgmFlags.has(35);
  }
  if (entry.bgmId === 34 && gflags[104] !== 0 && gflags[163] !== 0) return true;
  return gflags[100 + entry.bgmId] !== 0 || bgmFlags.has(entry.bgmId);
}

/**
 * BGM Gallery Screen (63 tracks, Page 1 / Page 2 filters, `galleryShowAll` spoiler-safe default `false`,
 * Play/Pause/Stop, Prev/Next, Loop All / Loop One / Shuffle — all consistent flat SVG icons).
 */
export function BgmGalleryScreen() {
  const strings = useStrings();
  const vp = useViewport();
  const runtime = useAppStore((s) => s.runtime);
  const assetsReady = useAppStore((s) => s.assetsReady);
  const showAll = useAppStore((s) => s.settings.galleryShowAll);
  const currentSlot = useAppStore((s) => s.bgmCurrentSlot);
  const isPlaying = useAppStore((s) => s.bgmPlaying);
  const isPaused = useAppStore((s) => s.bgmPaused);
  const playMode = useAppStore((s) => s.bgmPlayMode);

  const updateSettings = useAppStore((s) => s.updateSettings);
  const navigate = useAppStore((s) => s.navigate);
  const playBgmTrack = useAppStore((s) => s.playBgmTrack);
  const toggleBgmPlayPause = useAppStore((s) => s.toggleBgmPlayPause);
  const stopBgm = useAppStore((s) => s.stopBgm);
  const stepBgmTrack = useAppStore((s) => s.stepBgmTrack);
  const cycleBgmPlayMode = useAppStore((s) => s.cycleBgmPlayMode);

  const [filter, setFilter] = useState<BgmFilter>('ALL');

  const sys = runtime.engine.system;
  const allTracks = runtime.bgmCatalog;
  const visibleTracks = filter === 'ALL' ? allTracks : allTracks.filter((t) => t.page === filter);
  const unlockedCount = allTracks.filter((t) => isTrackUnlocked(t, sys.gflags, sys.bgmFlags)).length;
  const activeEntry = allTracks.find((t) => t.slotNumber === currentSlot) ?? null;

  if (!assetsReady) {
    return (
      <div className="wa2-panel-screen wa2-center-empty">
        <p>{strings.commonAssetNotFound}</p>
        <MenuButton title={strings.commonBack} onClick={() => navigate('title')} />
      </div>
    );
  }

  const playModeLabel =
    playMode === 'LOOP_ONE'
      ? strings.bgmModeLoopOne
      : playMode === 'SHUFFLE'
        ? strings.bgmModeShuffle
        : strings.bgmModeLoopAll;

  return (
    <div className="wa2-panel-screen" data-testid="bgm-gallery-screen">
      <header className="wa2-panel-header wa2-panel-header--wrap">
        <div>
          <h1 className="wa2-panel-title">{strings.bgmTitle}</h1>
          <p className="wa2-muted" data-testid="bgm-count-summary">
            {strings.bgmCountSummary(unlockedCount, allTracks.length, visibleTracks.length)}
          </p>
        </div>

        <div className="wa2-gallery-controls">
          <Segmented<BgmFilter>
            testId="bgm-filter"
            selected={filter}
            onSelect={setFilter}
            options={[
              { value: 'ALL', label: strings.bgmFilterAll(allTracks.length) },
              { value: 'PAGE_1', label: strings.bgmFilterPage1(31) },
              { value: 'PAGE_2', label: strings.bgmFilterPage2(32) },
            ]}
          />
          <button
            type="button"
            data-testid="bgm-show-all-toggle"
            className={`wa2-toggle-pill ${showAll ? 'wa2-toggle-pill--on' : ''}`}
            onClick={() => updateSettings((s) => ({ ...s, galleryShowAll: !s.galleryShowAll }))}
          >
            {vp.isCompact
              ? showAll
                ? strings.galleryShowAllShortOn
                : strings.galleryShowAllShortOff
              : showAll
                ? strings.galleryShowAllOn
                : strings.galleryShowAllOff}
          </button>
          <CloseButton
            onClose={() => {
              stopBgm();
              navigate('title');
            }}
            label={strings.commonClose}
            testId="bgm-close-btn"
          />
        </div>
      </header>

      <div className="wa2-panel-scroll">
        <div className="wa2-bgm-list" data-testid="bgm-list">
          {visibleTracks.map((entry) => {
            const unlocked = showAll || isTrackUnlocked(entry, sys.gflags, sys.bgmFlags);
            const active = entry.slotNumber === currentSlot && isPlaying;
            return (
              <button
                key={entry.slotNumber}
                type="button"
                data-testid={`bgm-track-${entry.slotNumber}`}
                data-unlocked={unlocked ? 'true' : 'false'}
                disabled={!unlocked}
                className={`wa2-bgm-row ${active ? 'wa2-bgm-row--active' : ''} ${unlocked ? '' : 'wa2-bgm-row--locked'}`}
                onClick={() => playBgmTrack(entry.slotNumber)}
              >
                <span className="wa2-bgm-num">
                  {active ? (
                    isPaused ? <IconPause size={14} /> : <IconMusicNote size={14} />
                  ) : (
                    `#${String(entry.slotNumber).padStart(2, '0')}`
                  )}
                </span>
                <span className="wa2-bgm-info">
                  <span className="wa2-bgm-title">{unlocked ? entry.titleJp : strings.bgmLockedTitle}</span>
                  <span className="wa2-bgm-credits">{unlocked ? entry.creditsJp : strings.bgmLockedHint}</span>
                </span>
                <span className="wa2-bgm-badges">
                  <span className="wa2-bgm-id">BGM_{String(entry.bgmId).padStart(3, '0')}</span>
                  <span className="wa2-bgm-loop">
                    {entry.hasIntroLoop ? strings.bgmLoopSeamless : strings.bgmLoopSingle}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <footer className="wa2-bgm-transport" data-testid="bgm-transport">
        <div className="wa2-bgm-now">
          <div className="wa2-bgm-now-title">
            {activeEntry && isPlaying
              ? `${isPaused ? strings.bgmStatePaused : strings.bgmStatePlaying} · #${String(activeEntry.slotNumber).padStart(2, '0')} ${activeEntry.titleJp}`
              : strings.bgmStateStopped}
          </div>
          <div className="wa2-bgm-now-sub">{activeEntry?.creditsJp ?? strings.bgmDefaultSubtitle}</div>
        </div>

        <div className="wa2-bgm-transport-btns">
          <button
            type="button"
            className="wa2-transport-btn"
            aria-label={strings.bgmPrev}
            data-testid="bgm-prev-btn"
            onClick={() => stepBgmTrack(-1)}
          >
            <IconPrevTrack size={16} />
            <span>{strings.bgmPrev}</span>
          </button>
          <button
            type="button"
            className={`wa2-transport-btn ${isPlaying && !isPaused ? 'wa2-transport-btn--active' : ''}`}
            aria-label={isPlaying && !isPaused ? strings.bgmPause : strings.bgmPlay}
            data-testid="bgm-play-btn"
            onClick={toggleBgmPlayPause}
          >
            {isPlaying && !isPaused ? <IconPause size={16} /> : <IconPlay size={16} />}
            <span>{!isPlaying ? strings.bgmPlay : isPaused ? strings.bgmResume : strings.bgmPause}</span>
          </button>
          <button
            type="button"
            className="wa2-transport-btn"
            aria-label={strings.bgmStop}
            data-testid="bgm-stop-btn"
            onClick={stopBgm}
          >
            <IconStop size={16} />
            <span>{strings.bgmStop}</span>
          </button>
          <button
            type="button"
            className="wa2-transport-btn"
            aria-label={strings.bgmNext}
            data-testid="bgm-next-btn"
            onClick={() => stepBgmTrack(1)}
          >
            <IconNextTrack size={16} />
            <span>{strings.bgmNext}</span>
          </button>
          <button
            type="button"
            className="wa2-transport-btn"
            aria-label={playModeLabel}
            data-testid="bgm-mode-btn"
            onClick={cycleBgmPlayMode}
          >
            {playMode === 'LOOP_ONE' ? (
              <IconRepeatOne size={16} />
            ) : playMode === 'SHUFFLE' ? (
              <IconShuffle size={16} />
            ) : (
              <IconRepeat size={16} />
            )}
            <span>{playModeLabel}</span>
          </button>
        </div>
      </footer>
    </div>
  );
}
