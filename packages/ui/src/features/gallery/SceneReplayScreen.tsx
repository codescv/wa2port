import { useEffect, useState } from 'react';
import { useAppStore, useStrings, useViewport } from '../../app/AppContext.js';
import { IconLock } from '../../components/Icons.js';
import { CloseButton, MenuButton, Segmented } from '../../components/Primitives.js';
import type { ReplayCategory, SceneReplayItem } from '../../adapters/types.js';

function ReplayThumbImage({ item }: { readonly item: SceneReplayItem }) {
  const runtime = useAppStore((s) => s.runtime);
  const [src, setSrc] = useState<string>(() => runtime.getReplayPreviewUrl(item));

  useEffect(() => {
    setSrc(runtime.getReplayPreviewUrl(item));
    if (!runtime.loadReplayImageUrl) return;
    let alive = true;
    void runtime.loadReplayImageUrl(item).then((realUrl) => {
      if (alive && realUrl) setSrc(realUrl);
    });
    return () => {
      alive = false;
    };
  }, [runtime, item]);

  return <img src={src} alt={item.titleCn} loading="lazy" />;
}

type ReplayFilter = 'ALL' | ReplayCategory;

/**
 * Scene Replay Screen (24 slots via `9999.bnr` dispatcher, respects `galleryShowAll`).
 */
export function SceneReplayScreen() {
  const strings = useStrings();
  const vp = useViewport();
  const runtime = useAppStore((s) => s.runtime);
  const assetsReady = useAppStore((s) => s.assetsReady);
  const showAll = useAppStore((s) => s.settings.galleryShowAll);
  const lang = useAppStore((s) => s.settings.lang);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const navigate = useAppStore((s) => s.navigate);
  const startReplay = useAppStore((s) => s.startReplay);

  const [filter, setFilter] = useState<ReplayFilter>('ALL');

  useEffect(() => {
    return () => {
      runtime.clearGalleryImageCache?.();
    };
  }, [runtime]);

  const gflags = runtime.engine.system.gflags;
  const allEntries = runtime.replayCatalog;
  const visibleEntries = filter === 'ALL' ? allEntries : allEntries.filter((e) => e.category === filter);
  const unlockedCount = allEntries.filter((e) => gflags[e.gflagId] !== 0).length;

  if (!assetsReady) {
    return (
      <div className="wa2-panel-screen wa2-center-empty">
        <p>{strings.commonAssetNotFound}</p>
        <MenuButton title={strings.commonBack} onClick={() => navigate('title')} />
      </div>
    );
  }

  return (
    <div className="wa2-panel-screen" data-testid="scene-replay-screen">
      <header className="wa2-panel-header wa2-panel-header--wrap">
        <div>
          <h1 className="wa2-panel-title">{strings.replayTitle}</h1>
          <p className="wa2-muted" data-testid="replay-count-summary">
            {strings.replayCountSummary(unlockedCount, allEntries.length, visibleEntries.length)}
          </p>
        </div>

        <div className="wa2-gallery-controls">
          <Segmented<ReplayFilter>
            testId="replay-filter"
            selected={filter}
            onSelect={setFilter}
            options={[
              { value: 'ALL', label: strings.replayFilterAll(24) },
              { value: 'IC', label: strings.replayFilterIc(1) },
              { value: 'CC', label: strings.replayFilterCc(13) },
              { value: 'CODA', label: strings.replayFilterCoda(10) },
            ]}
          />
          <button
            type="button"
            data-testid="replay-show-all-toggle"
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
          <CloseButton onClose={() => navigate('title')} label={strings.commonClose} testId="replay-close-btn" />
        </div>
      </header>

      <div className="wa2-panel-scroll">
        <div className="wa2-replay-grid" data-testid="replay-grid">
          {visibleEntries.map((entry) => {
            const unlocked = showAll || gflags[entry.gflagId] !== 0;
            return (
              <button
                key={entry.slotNumber}
                type="button"
                data-testid={`replay-slot-${entry.slotNumber}`}
                data-unlocked={unlocked ? 'true' : 'false'}
                disabled={!unlocked}
                className={`wa2-replay-card ${unlocked ? '' : 'wa2-replay-card--locked'}`}
                onClick={() => {
                  if (unlocked) startReplay(entry.slotNumber, entry.scriptName);
                }}
              >
                <div className="wa2-replay-thumb">
                  {unlocked ? (
                    <ReplayThumbImage item={entry} />
                  ) : (
                    <div className="wa2-locked-placeholder">
                      <IconLock size={18} />
                      <span>{strings.commonLocked}</span>
                    </div>
                  )}
                  <span className="wa2-replay-slot-badge">
                    #{String(entry.slotNumber).padStart(2, '0')} · {entry.category}
                  </span>
                  <span className="wa2-replay-heroine-badge">
                    {lang === 'JP' ? entry.heroineJp : entry.heroineCn}
                  </span>
                </div>

                <div className="wa2-replay-caption">
                  {unlocked ? (
                    <>
                      <div className="wa2-replay-title">
                        {lang === 'JP' ? entry.titleJp : entry.titleCn}
                      </div>
                      <div className="wa2-replay-sub">
                        {lang === 'BOTH' ? entry.titleJp : lang === 'JP' ? entry.heroineJp : entry.heroineCn}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="wa2-muted">{strings.replayLockedTitle}</div>
                      <div className="wa2-replay-sub">
                        {strings.replayScriptFlag(entry.scriptName, entry.gflagId)}
                      </div>
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
