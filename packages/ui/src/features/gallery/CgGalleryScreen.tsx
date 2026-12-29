import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type WheelEvent } from 'react';
import { useAppStore, useStrings, useViewport } from '../../app/AppContext.js';
import {
  IconChevronLeft,
  IconChevronRight,
  IconClose,
  IconLock,
} from '../../components/Icons.js';
import { CloseButton, MenuButton, Segmented } from '../../components/Primitives.js';
import type { CgCardEntry, CgCategory } from '../../adapters/types.js';
import { clampPanOffset } from '../game/game-layout.js';
import { isPullDownGesture } from '../game/gestures.js';

type CgFilter = 'ALL' | CgCategory;

function isVariationUnlocked(file: string, cgFlags: ReadonlySet<string>): boolean {
  const lower = file.toLowerCase();
  return cgFlags.has(lower) || cgFlags.has(lower.replace(/\.tga$/, ''));
}

function isCardUnlocked(card: CgCardEntry, cgFlags: ReadonlySet<string>): boolean {
  return card.variations.some((v) => isVariationUnlocked(v, cgFlags)) || cgFlags.has(card.id.toLowerCase());
}

function CgThumbImage({
  card,
  variationIndex,
  alt,
  className,
  style,
  draggable,
  loading,
}: {
  readonly card: CgCardEntry;
  readonly variationIndex: number;
  readonly alt: string;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly draggable?: boolean;
  readonly loading?: 'lazy' | 'eager';
}) {
  const runtime = useAppStore((s) => s.runtime);
  const [src, setSrc] = useState<string>(() => runtime.getCgPreviewUrl(card, variationIndex));

  useEffect(() => {
    setSrc(runtime.getCgPreviewUrl(card, variationIndex));
    if (!runtime.loadCgImageUrl) return;
    let alive = true;
    void runtime.loadCgImageUrl(card, variationIndex).then((realUrl) => {
      if (alive && realUrl) setSrc(realUrl);
    });
    return () => {
      alive = false;
    };
  }, [runtime, card, variationIndex]);

  return (
    <img
      src={src}
      alt={alt}
      className={className}
      style={style}
      draggable={draggable}
      loading={loading}
    />
  );
}

/**
 * CG Gallery Screen (149 cards from `cg_cards.tsv`, respects `galleryShowAll` default `false`).
 * Includes full-screen interactive `CgViewer` with pinch/wheel zoom (`1x..4x`), clamped pan,
 * double-tap reset, swipe variation step, pull-down dismiss, and keyboard navigation.
 */
export function CgGalleryScreen() {
  const strings = useStrings();
  const vp = useViewport();
  const runtime = useAppStore((s) => s.runtime);
  const assetsReady = useAppStore((s) => s.assetsReady);
  const showAll = useAppStore((s) => s.settings.galleryShowAll);
  const cgViewerOpen = useAppStore((s) => s.cgViewerOpen);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const navigate = useAppStore((s) => s.navigate);
  const setCgViewerOpen = useAppStore((s) => s.setCgViewerOpen);

  const [filter, setFilter] = useState<CgFilter>('ALL');
  const [viewerIndex, setViewerIndex] = useState<number>(0);

  useEffect(() => {
    return () => {
      runtime.clearGalleryImageCache?.();
    };
  }, [runtime]);

  const cgFlags = runtime.engine.system.cgFlags;
  const filteredCards =
    filter === 'ALL' ? runtime.cgCatalog : runtime.cgCatalog.filter((c) => c.category === filter);
  const unlockedCount = showAll
    ? filteredCards.length
    : filteredCards.filter((c) => isCardUnlocked(c, cgFlags)).length;

  const viewableCards = showAll ? filteredCards : filteredCards.filter((c) => isCardUnlocked(c, cgFlags));

  if (!assetsReady) {
    return (
      <div className="wa2-panel-screen wa2-center-empty">
        <p>{strings.commonAssetNotFound}</p>
        <MenuButton title={strings.commonBack} onClick={() => navigate('title')} />
      </div>
    );
  }

  return (
    <div className="wa2-panel-screen" data-testid="cg-gallery-screen">
      <header className="wa2-panel-header wa2-panel-header--wrap">
        <div>
          <h1 className="wa2-panel-title">{strings.cgTitle}</h1>
          <p className="wa2-muted" data-testid="cg-count-summary">
            {strings.cgCountSummary(filteredCards.length, unlockedCount)}
          </p>
        </div>

        <div className="wa2-gallery-controls">
          <Segmented<CgFilter>
            testId="cg-filter"
            selected={filter}
            onSelect={setFilter}
            options={[
              { value: 'ALL', label: strings.cgFilterAll },
              { value: 'IC', label: strings.cgFilterIc },
              { value: 'CC', label: strings.cgFilterCc },
            ]}
          />
          <button
            type="button"
            data-testid="cg-show-all-toggle"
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
          <CloseButton onClose={() => navigate('title')} label={strings.commonClose} testId="cg-close-btn" />
        </div>
      </header>

      <div className="wa2-panel-scroll">
        <div className="wa2-cg-grid" data-testid="cg-grid">
          {filteredCards.map((card) => {
            const unlocked = showAll || isCardUnlocked(card, cgFlags);
            const coverIdx = showAll
              ? 0
              : Math.max(
                  0,
                  card.variations.findIndex((v) => isVariationUnlocked(v, cgFlags)),
                );
            return (
              <button
                key={card.id}
                type="button"
                data-testid={`cg-card-${card.id}`}
                data-unlocked={unlocked ? 'true' : 'false'}
                disabled={!unlocked}
                className={`wa2-cg-card ${unlocked ? '' : 'wa2-cg-card--locked'}`}
                onClick={() => {
                  if (!unlocked) return;
                  const idx = viewableCards.findIndex((v) => v.id === card.id);
                  if (idx >= 0) {
                    setViewerIndex(idx);
                    setCgViewerOpen(true);
                  }
                }}
              >
                <div className="wa2-cg-thumb">
                  {unlocked ? (
                    <CgThumbImage card={card} variationIndex={coverIdx} alt={card.id} loading="lazy" />
                  ) : (
                    <div className="wa2-locked-placeholder">
                      <IconLock size={18} />
                      <span>{strings.commonLocked}</span>
                    </div>
                  )}
                  <span className="wa2-cg-badge-var">1/{card.variations.length}</span>
                  <span className="wa2-cg-badge-id">{card.id}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {cgViewerOpen && viewableCards.length > 0 && (
        <CgViewer
          cards={viewableCards}
          initialIndex={Math.min(viewerIndex, viewableCards.length - 1)}
          showAll={showAll}
          cgFlags={cgFlags}
          onClose={() => setCgViewerOpen(false)}
        />
      )}
    </div>
  );
}

function CgViewer({
  cards,
  initialIndex,
  showAll,
  cgFlags,
  onClose,
}: {
  readonly cards: readonly CgCardEntry[];
  readonly initialIndex: number;
  readonly showAll: boolean;
  readonly cgFlags: ReadonlySet<string>;
  readonly onClose: () => void;
}) {
  const strings = useStrings();
  const [groupIdx, setGroupIdx] = useState(initialIndex);
  const [varIdx, setVarIdx] = useState(0);
  const [hudVisible, setHudVisible] = useState(true);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; startOffset: { x: number; y: number }; active: boolean } | null>(null);
  const lastTapMsRef = useRef(0);

  const card = cards[Math.max(0, Math.min(groupIdx, cards.length - 1))]!;
  const safeVar = Math.max(0, Math.min(varIdx, card.variations.length - 1));
  const currentFile = card.variations[safeVar] ?? card.id;
  const stemLabel = currentFile.replace(/\.tga$/i, '');
  const variantUnlocked = showAll || isVariationUnlocked(currentFile, cgFlags);

  const resetTransform = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  const stepNext = () => {
    resetTransform();
    if (safeVar + 1 < card.variations.length) {
      setVarIdx(safeVar + 1);
    } else {
      setGroupIdx((groupIdx + 1) % cards.length);
      setVarIdx(0);
    }
  };

  const stepPrev = () => {
    resetTransform();
    if (safeVar > 0) {
      setVarIdx(safeVar - 1);
    } else {
      const prevIdx = (groupIdx - 1 + cards.length) % cards.length;
      setGroupIdx(prevIdx);
      setVarIdx(Math.max(0, cards[prevIdx]!.variations.length - 1));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') stepNext();
      else if (e.key === 'ArrowLeft') stepPrev();
      else if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!variantUnlocked) return;
    e.preventDefault();
    const nextScale = Math.max(1, Math.min(4, scale + (e.deltaY < 0 ? 0.35 : -0.35)));
    setScale(nextScale);
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      setOffset((prev) => clampPanOffset(prev, nextScale, rect.width, rect.height));
    }
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startOffset: offset,
      active: true,
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || !d.active) return;
    if (scale > 1.05 && variantUnlocked) {
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) {
        setOffset(
          clampPanOffset(
            { x: d.startOffset.x + (e.clientX - d.startX), y: d.startOffset.y + (e.clientY - d.startY) },
            scale,
            rect.width,
            rect.height,
          ),
        );
      }
    }
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const dist = Math.hypot(dx, dy);

    if (scale <= 1.05) {
      if (isPullDownGesture(dx, dy, 1)) {
        onClose();
        return;
      }
      if (Math.abs(dx) >= 64 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        if (dx < 0) stepNext();
        else stepPrev();
        return;
      }
    }

    if (dist < 10) {
      const now = performance.now();
      if (now - lastTapMsRef.current < 280 && variantUnlocked) {
        lastTapMsRef.current = 0;
        if (scale > 1.05) resetTransform();
        else {
          setScale(2);
          setOffset({ x: 0, y: 0 });
        }
        return;
      }
      lastTapMsRef.current = now;
      const rect = containerRef.current?.getBoundingClientRect();
      if (scale <= 1.05 && rect && rect.width > 0) {
        const ratio = (e.clientX - rect.left) / rect.width;
        if (ratio < 0.22) stepPrev();
        else if (ratio > 0.78) stepNext();
        else setHudVisible((v) => !v);
      } else {
        setHudVisible((v) => !v);
      }
    }
  };

  return (
    <div
      ref={containerRef}
      className="wa2-cg-viewer"
      data-testid="cg-viewer"
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {variantUnlocked ? (
        <CgThumbImage
          card={card}
          variationIndex={safeVar}
          alt={stemLabel}
          className="wa2-cg-viewer-img"
          draggable={false}
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          }}
        />
      ) : (
        <div className="wa2-locked-placeholder">
          <IconLock size={28} />
          <p>{strings.cgLockedVariant}</p>
          <p className="wa2-muted">
            {stemLabel} · {safeVar + 1}/{card.variations.length}
          </p>
        </div>
      )}

      {hudVisible && (
        <div
          className="wa2-cg-hud"
          data-testid="cg-viewer-hud"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button type="button" className="wa2-hud-btn" aria-label="Previous" onClick={stepPrev}>
            <IconChevronLeft size={18} />
          </button>
          <span className="wa2-cg-hud-label">
            {stemLabel} · {safeVar + 1}/{card.variations.length}{' '}
            {!variantUnlocked ? strings.cgViewerLockedTag : ''} ({groupIdx + 1}/{cards.length})
          </span>
          <button type="button" className="wa2-hud-btn" aria-label="Next" onClick={stepNext}>
            <IconChevronRight size={18} />
          </button>
          <button
            type="button"
            className="wa2-hud-btn"
            aria-label={strings.commonClose}
            data-testid="cg-viewer-close"
            onClick={onClose}
          >
            <IconClose size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
