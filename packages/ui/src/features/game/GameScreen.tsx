import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { AUTO_SLOT } from '../../adapters/types.js';
import { useAppStore, useAppStoreApi, useStrings, useViewport } from '../../app/AppContext.js';
import { IconFastForward, IconPlay, IconSparkles, IconVolume } from '../../components/Icons.js';
import { AiBreakdownOverlay } from '../ai/AiBreakdownOverlay.js';
import { ConfigPanel } from '../config/ConfigScreen.js';
import { SaveLoadPanel } from '../saveload/SaveLoadScreen.js';
import { GameLayout, QuickBarLayout, TextScale, rectHeight, rectWidth } from './game-layout.js';
import {
  GESTURE_CONSTANTS,
  isNearScreenEdge,
  isSwipeUpGesture,
  isTwoFingerTap,
} from './gestures.js';
import { MessageWindow } from './MessageWindow.js';
import { MovieOverlay } from './MovieOverlay.js';
import {
  BacklogOverlay,
  CalendarCardOverlay,
  ChoiceCards,
  GameMenu,
  QuickLoadUndoToast,
} from './Overlays.js';
import { QuickBar, type QuickBarAction } from './QuickBar.js';

/**
 * Full GameScreen matching Android `GameScreen.kt`:
 * - Portrait Split-Stage Theater default + Landscape 16:9 letterbox/pillarbox mode
 * - WebGL2/2D Stage canvas attached to `StageRenderer`
 * - MessageWindow (ADV/NOVEL, bilingual, constant font scale, opacity, furigana ALL/TAP/OFF)
 * - Gestures: single tap, 350ms hold-skip, 64dp swipe-up backlog w/ 24/32/56dp edge shields,
 *   two-finger tap hide window, direct overflow scroll
 * - Keyboard bindings on Web (`Space`/`Enter`, `Ctrl` hold-skip, `A`, `S`, `H`, `L`, `Esc`, `F5`/`F9`)
 * - Adaptive 4-mode QuickBar (`SIDE` / `TOP` / `OVERLAY` / `PORTRAIT_BAR`)
 * - Overlays (`MENU`, `BACKLOG`, `SAVE`, `LOAD`, `CONFIG`), `AiBreakdownOverlay`, `MovieOverlay`,
 *   `CalendarCardOverlay`, `QuickLoadUndoToast`, `Toast`
 */
export function GameScreen() {
  const strings = useStrings();
  const vp = useViewport();
  const storeApi = useAppStoreApi();
  const runtime = useAppStore((s) => s.runtime);
  const settings = useAppStore((s) => s.settings);
  const stage = useAppStore((s) => s.stage);
  const line = useAppStore((s) => s.currentLine);
  const page = useAppStore((s) => s.page);
  const choices = useAppStore((s) => s.choices);
  const backlog = useAppStore((s) => s.backlog);
  const visibleJp = useAppStore((s) => s.visibleJp);
  const visibleCn = useAppStore((s) => s.visibleCn);
  const revealDone = useAppStore((s) => s.revealDone);
  const autoMode = useAppStore((s) => s.autoMode);
  const skipToggle = useAppStore((s) => s.skipToggle);
  const holdSkipping = useAppStore((s) => s.holdSkipping);
  const windowHidden = useAppStore((s) => s.windowHidden);
  const inReplayMode = useAppStore((s) => s.inReplayMode);
  const overlay = useAppStore((s) => s.overlay);
  const aiBreakdown = useAppStore((s) => s.aiBreakdown);
  const movieStem = useAppStore((s) => s.movieStem);
  const toast = useAppStore((s) => s.toast);
  const revealedRubyGroups = useAppStore((s) => s.revealedRubyGroups);
  const revealedPageRubyGroups = useAppStore((s) => s.revealedPageRubyGroups);

  const tickGame = useAppStore((s) => s.tickGame);
  const onStageTap = useAppStore((s) => s.onStageTap);
  const chooseOption = useAppStore((s) => s.chooseOption);
  const toggleAuto = useAppStore((s) => s.toggleAuto);
  const toggleSkip = useAppStore((s) => s.toggleSkip);
  const setHoldSkip = useAppStore((s) => s.setHoldSkip);
  const setWindowHidden = useAppStore((s) => s.setWindowHidden);
  const setOverlay = useAppStore((s) => s.setOverlay);
  const toggleQuickLang = useAppStore((s) => s.toggleQuickLang);
  const replayCurrentVoice = useAppStore((s) => s.replayCurrentVoice);
  const revealRubyGroup = useAppStore((s) => s.revealRubyGroup);
  const revealPageRubyGroup = useAppStore((s) => s.revealPageRubyGroup);
  const openAiBreakdown = useAppStore((s) => s.openAiBreakdown);
  const closeAiBreakdown = useAppStore((s) => s.closeAiBreakdown);
  const quickSave = useAppStore((s) => s.quickSave);
  const quickLoad = useAppStore((s) => s.quickLoad);
  const autoSave = useAppStore((s) => s.autoSave);
  const backToTitle = useAppStore((s) => s.backToTitle);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const showToast = useAppStore((s) => s.showToast);

  const screenRef = useRef<HTMLDivElement | null>(null);
  const portraitBarRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [barInteraction, setBarInteraction] = useState(0);
  const [barIdle, setBarIdle] = useState(false);
  const [barExpanded, setBarExpanded] = useState(true);
  const [portraitInsets, setPortraitInsets] = useState<{ top: number; bottom: number }>({
    top: 8,
    bottom: 16,
  });

  const isPortraitViewport = vp.height > vp.width;

  // Measure real safe-area top inset and rendered portrait QuickBar height (including
  // `--wa2-safe-bottom` on Android gesture/3-button nav or iOS home indicator) so
  // `GameLayout.portrait` never places choice cards behind the bottom QuickBar.
  useLayoutEffect(() => {
    if (!isPortraitViewport) return;
    const measure = () => {
      const screenEl = screenRef.current;
      const barEl = portraitBarRef.current;
      let safeTop = 0;
      let safeBottom = 0;
      if (screenEl && typeof window !== 'undefined') {
        const cs = window.getComputedStyle(screenEl);
        safeTop = Number.parseFloat(cs.paddingTop) || 0;
        safeBottom = Number.parseFloat(cs.paddingBottom) || 0;
      }
      const barH = barEl ? barEl.getBoundingClientRect().height : 0;
      const nextTop = Math.max(8, Math.ceil(safeTop));
      const nextBottom = Math.max(
        16,
        barH > 0
          ? Math.ceil(barH - GameLayout.HUD_HEIGHT_DP) + 4
          : 16 + Math.ceil(safeBottom),
      );
      setPortraitInsets((prev) =>
        prev.top === nextTop && prev.bottom === nextBottom
          ? prev
          : { top: nextTop, bottom: nextBottom },
      );
    };
    measure();
    const barEl = portraitBarRef.current;
    if (barEl && typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(barEl);
      return () => ro.disconnect();
    }
    return undefined;
  }, [isPortraitViewport, vp.width, vp.height, overlay]);

  // Attach StageRenderer & run vsync loop
  useEffect(() => {
    let disposed = false;
    const canvas = canvasRef.current;
    if (canvas) {
      runtime.renderer.attach(canvas);
      const initialStage = storeApi.getState().stage;
      void Promise.resolve(runtime.renderer.setStage(initialStage))
        .then(() => {
          if (disposed) return;
          const cur = storeApi.getState();
          if (cur.screen !== 'game' || cur.inReplayMode || cur.movieStem !== null) return;
          const existingAuto = cur.saves[AUTO_SLOT];
          if (!existingAuto || !existingAuto.thumbnail) {
            cur.autoSave(true);
          }
        })
        .catch(() => {});
    }
    let rafId = 0;
    let lastTs = -1;
    const loop = (now: number) => {
      const dt = lastTs < 0 ? 0 : Math.min(100, Math.max(0, now - lastTs));
      lastTs = now;
      tickGame(dt);
      runtime.renderer.renderFrame(now);
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      runtime.renderer.detach();
    };
  }, [runtime, storeApi, tickGame]);

  // Quick-bar 3s auto-collapse / idle dim
  useEffect(() => {
    setBarIdle(false);
    const timer = setTimeout(() => {
      setBarIdle(true);
      setBarExpanded(false);
    }, 3000);
    return () => clearTimeout(timer);
  }, [barInteraction]);

  // Lifecycle background autosave + audio pause
  useEffect(() => {
    const off = runtime.platform.onLifecycleChange((state) => {
      if (state === 'background') {
        setHoldSkip(false);
        runtime.audio.pause();
        autoSave(true);
      } else {
        runtime.audio.resume();
      }
    });
    return off;
  }, [runtime, setHoldSkip, autoSave]);

  // Keyboard bindings (Web + hardware keyboard)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (overlay !== 'NONE' || aiBreakdown !== null || movieStem !== null) return;

      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        onStageTap();
      } else if (e.key === 'Control') {
        setHoldSkip(true);
      } else if (e.key === 'a' || e.key === 'A') {
        toggleAuto();
      } else if (e.key === 's' || e.key === 'S') {
        toggleSkip();
      } else if (e.key === 'h' || e.key === 'H') {
        setWindowHidden(!windowHidden);
      } else if (e.key === 'l' || e.key === 'L') {
        setOverlay('BACKLOG');
      } else if (e.key === 'Escape') {
        setOverlay('MENU');
      } else if (e.key === 'F5' && !inReplayMode) {
        e.preventDefault();
        quickSave();
        showToast(strings.toastQuickSaved);
      } else if (e.key === 'F9' && !inReplayMode) {
        e.preventDefault();
        quickLoad();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control') setHoldSkip(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    overlay,
    aiBreakdown,
    movieStem,
    windowHidden,
    inReplayMode,
    onStageTap,
    setHoldSkip,
    toggleAuto,
    toggleSkip,
    setWindowHidden,
    setOverlay,
    quickSave,
    quickLoad,
    showToast,
    strings.toastQuickSaved,
  ]);

  // Pointer Gesture Controller (tap, 350ms hold-skip, 64dp swipe-up backlog w/ 24/32/56dp edge shields, two-finger hide)
  const gestureRef = useRef<{
    activePointers: Map<number, { x: number; y: number }>;
    primaryId: number | null;
    startX: number;
    startY: number;
    startMs: number;
    maxPointers: number;
    moved: boolean;
    swiped: boolean;
    longPressActive: boolean;
    nearEdge: boolean;
    inScrollable: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  }>({
    activePointers: new Map(),
    primaryId: null,
    startX: 0,
    startY: 0,
    startMs: 0,
    maxPointers: 0,
    moved: false,
    swiped: false,
    longPressActive: false,
    nearEdge: false,
    inScrollable: false,
    timer: null,
  });

  const stageInteractive = overlay === 'NONE' && aiBreakdown === null && movieStem === null;

  const clearLongPressTimer = () => {
    const g = gestureRef.current;
    if (g.timer) {
      clearTimeout(g.timer);
      g.timer = null;
    }
  };

  const onStagePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!stageInteractive) return;
    const g = gestureRef.current;
    g.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.activePointers.size > g.maxPointers) g.maxPointers = g.activePointers.size;

    if (g.activePointers.size === 1) {
      g.primaryId = e.pointerId;
      g.startX = e.clientX;
      g.startY = e.clientY;
      g.startMs = performance.now();
      g.maxPointers = 1;
      g.moved = false;
      g.swiped = false;
      g.longPressActive = false;
      g.nearEdge = isNearScreenEdge(e.clientX, e.clientY, vp.width, vp.height, 1);

      // Check if pointer started inside an overflowing message scroll container
      const scrollTarget = (e.target as HTMLElement | null)?.closest('.wa2-msg-scroll') as HTMLElement | null;
      g.inScrollable = Boolean(scrollTarget && scrollTarget.scrollHeight > scrollTarget.clientHeight + 2);

      clearLongPressTimer();
      g.timer = setTimeout(() => {
        if (!g.moved && g.maxPointers === 1 && !windowHidden && choices.length === 0) {
          g.longPressActive = true;
          setHoldSkip(true);
        }
      }, GESTURE_CONSTANTS.LONG_PRESS_MS);
    } else {
      clearLongPressTimer();
      if (g.longPressActive) {
        g.longPressActive = false;
        setHoldSkip(false);
      }
    }
  };

  const onStagePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!stageInteractive) return;
    const g = gestureRef.current;
    if (!g.activePointers.has(e.pointerId)) return;
    g.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (e.pointerId !== g.primaryId) return;

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (Math.hypot(dx, dy) > GESTURE_CONSTANTS.TOUCH_SLOP_DP) {
      g.moved = true;
      clearLongPressTimer();
    }
    if (!g.inScrollable && !g.nearEdge && !g.longPressActive && !g.swiped && g.maxPointers === 1) {
      if (isSwipeUpGesture(dx, dy, 1)) {
        g.swiped = true;
        setOverlay('BACKLOG');
      }
    }
  };

  const finishStagePointer = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gestureRef.current;
    g.activePointers.delete(e.pointerId);
    if (g.activePointers.size > 0) return;

    clearLongPressTimer();
    const duration = performance.now() - g.startMs;

    if (g.longPressActive) {
      g.longPressActive = false;
      setHoldSkip(false);
      return;
    }
    if (cancelled || !stageInteractive) return;
    if (g.swiped) return;

    if (isTwoFingerTap(g.maxPointers, duration)) {
      setWindowHidden(!windowHidden);
      return;
    }
    if (g.maxPointers === 1 && !g.moved) {
      // Ignore taps that originated on interactive buttons inside the stage/window
      const btn = (e.target as HTMLElement | null)?.closest('button, ruby.wa2-ruby--tap');
      if (!btn) onStageTap();
    }
  };

  // Compute exact Android GameLayout geometry using live measured portrait safe-area & QuickBar height
  const isNovelMode = settings.windowMode === 'NOVEL' || stage.novelMode;
  const g = GameLayout.compute(
    vp.width,
    vp.height,
    portraitInsets.top,
    portraitInsets.bottom,
    TextScale.factor(settings.textScale),
    settings.lang,
    choices.length > 0,
    line !== null,
  );

  const act = (fn: () => void) => () => {
    setBarInteraction((n) => n + 1);
    fn();
  };

  const voiceAction: QuickBarAction | null = QuickBarLayout.showsVoiceKey(
    isNovelMode,
    line?.ref.voice !== null && line?.ref.voice !== undefined,
    g.portrait,
  )
    ? {
        id: 'voice',
        label: strings.advPillVoice,
        icon: <IconVolume size={14} />,
        onClick: act(replayCurrentVoice),
      }
    : null;

  const aiAction: QuickBarAction | null = QuickBarLayout.showsAiKey(isNovelMode, g.portrait)
    ? {
        id: 'ai',
        label: 'AI',
        icon: <IconSparkles size={14} />,
        active: aiBreakdown !== null,
        onClick: act(() => {
          if (line) void openAiBreakdown(line);
          else showToast(strings.commonNoLine);
        }),
      }
    : null;

  const logAction: QuickBarAction = {
    id: 'log',
    label: 'LOG',
    onClick: act(() => setOverlay('BACKLOG')),
  };

  const leftActions: QuickBarAction[] = [
    { id: 'auto', label: 'AUTO', active: autoMode, onClick: act(toggleAuto) },
    { id: 'skip', label: 'SKIP', active: skipToggle, onClick: act(toggleSkip) },
    logAction,
    ...(voiceAction ? [voiceAction] : []),
  ];

  const rightActions: QuickBarAction[] = [
    ...(aiAction ? [aiAction] : []),
    {
      id: 'lang',
      label: '日⇄双',
      active: settings.lang === 'BOTH',
      onClick: act(() => {
        const wasBoth = settings.lang === 'BOTH';
        toggleQuickLang();
        showToast(wasBoth ? strings.toastLangJapanese : strings.toastLangBilingual);
      }),
    },
    inReplayMode
      ? {
          id: 'exit-replay',
          label: strings.quickBarExitReplayShort,
          onClick: act(() => backToTitle(false)),
        }
      : {
          id: 'qsave',
          label: 'Q.SAVE',
          onClick: act(() => {
            quickSave();
            showToast(strings.toastQuickSaved);
          }),
        },
    { id: 'menu', label: 'MENU', onClick: act(() => setOverlay('MENU')) },
  ];

  const orderedActions = g.portrait
    ? QuickBarLayout.portraitOrder(leftActions, rightActions, logAction)
    : QuickBarLayout.rowOrder(leftActions, rightActions, voiceAction, aiAction);

  const skipping = holdSkipping || skipToggle;
  const waiting = revealDone && choices.length === 0;

  return (
    <div
      ref={screenRef}
      className={`wa2-game-screen ${g.portrait ? 'wa2-game-screen--portrait' : 'wa2-game-screen--landscape'}`}
      data-testid="game-screen"
      data-orientation-mode={g.portrait ? 'portrait' : 'landscape'}
    >
      {/* Content Box: Portrait Split-Stage Theater OR Landscape 16:9 Stage */}
      <div
        className={`wa2-game-content ${g.portrait ? 'wa2-game-content--portrait' : 'wa2-game-content--landscape'}`}
        data-testid="game-stage-gesture-layer"
        style={
          g.portrait
            ? {
                top: `${g.content.top}px`,
                height: `${rectHeight(g.content)}px`,
              }
            : {
                left: `${g.content.left}px`,
                top: `${g.content.top}px`,
                width: `${rectWidth(g.content)}px`,
                height: `${rectHeight(g.content)}px`,
              }
        }
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={(e) => finishStagePointer(e, false)}
        onPointerCancel={(e) => finishStagePointer(e, true)}
      >
        {/* 16:9 Stage Canvas */}
        <div
          className="wa2-stage-box"
          style={
            g.portrait
              ? {
                  width: `${g.stageWidth}px`,
                  height: `${g.stageHeight}px`,
                  marginLeft: `${g.stage.left}px`,
                }
              : { width: '100%', height: '100%' }
          }
        >
          <canvas
            ref={canvasRef}
            width={1280}
            height={720}
            className="wa2-stage-canvas"
            data-testid="stage-canvas"
          />

          <CalendarCardOverlay calendar={stage.calendar} />

          {/* Mode indicators & tappable Tap-to-Analyze off-switch */}
          <div className="wa2-mode-badges">
            {skipping && (
              <span className="wa2-mode-badge" data-testid="mode-badge-skip">
                <IconFastForward size={12} /> SKIP
              </span>
            )}
            {!skipping && autoMode && (
              <span className="wa2-mode-badge" data-testid="mode-badge-auto">
                <IconPlay size={12} /> AUTO
              </span>
            )}
            {settings.aiTapToAnalyze && !isNovelMode && (
              <button
                type="button"
                className="wa2-mode-badge wa2-mode-badge--btn"
                data-testid="mode-badge-tap-analyze"
                onClick={(e) => {
                  e.stopPropagation();
                  updateSettings((s) => ({ ...s, aiTapToAnalyze: false }));
                  showToast(strings.gameTapAnalyzeOffToast);
                }}
              >
                <IconSparkles size={12} />
                <span>{strings.gameTapAnalyzeBadge}</span>
              </button>
            )}
          </div>
        </div>

        {/* Message Window (Reading Deck in portrait, overlay over lower stage in landscape) */}
        {line && !windowHidden && (
          <div
            className={g.portrait ? 'wa2-portrait-deck-slot' : 'wa2-landscape-msg-slot'}
            style={
              g.portrait && g.advFrame
                ? {
                    left: `${g.advFrame.left}px`,
                    top: `${g.advFrame.top}px`,
                    width: `${rectWidth(g.advFrame)}px`,
                    height: `${rectHeight(g.advFrame)}px`,
                  }
                : undefined
            }
          >
            <MessageWindow
              line={line}
              page={page}
              isNovelMode={isNovelMode}
              portrait={g.portrait}
              bothMode={g.bothMode}
              lang={settings.lang}
              textScale={settings.textScale}
              windowOpacity={settings.windowOpacity}
              furiganaMode={settings.furiganaMode}
              visibleJp={visibleJp}
              visibleCn={visibleCn}
              waiting={waiting}
              aiTapToAnalyze={settings.aiTapToAnalyze}
              revealedRubyGroups={revealedRubyGroups}
              revealedPageRubyGroups={revealedPageRubyGroups}
              onRevealRubyGroup={revealRubyGroup}
              onRevealPageRubyGroup={revealPageRubyGroup}
              onReplayVoice={replayCurrentVoice}
              onOpenAi={(charIdx) => void openAiBreakdown(line, charIdx)}
            />
          </div>
        )}

        {/* Choices */}
        {choices.length > 0 && !windowHidden && (
          <div
            className={g.portrait ? 'wa2-portrait-choices-slot' : 'wa2-landscape-choices-slot'}
            style={
              g.portrait && g.choiceRect
                ? {
                    left: `${g.choiceRect.left}px`,
                    top: `${g.choiceRect.top}px`,
                    width: `${rectWidth(g.choiceRect)}px`,
                    height: `${rectHeight(g.choiceRect)}px`,
                  }
                : undefined
            }
          >
            <ChoiceCards
              choices={choices}
              lang={settings.lang}
              portrait={g.portrait}
              onChoose={chooseOption}
            />
          </div>
        )}
      </div>

      {/* Adaptive 4-mode QuickBar */}
      {(!windowHidden || g.placement === 'PORTRAIT_BAR') && overlay === 'NONE' && (
        <QuickBar
          placement={g.placement}
          leftActions={leftActions}
          rightActions={rightActions}
          orderedActions={orderedActions}
          idle={barIdle}
          expanded={barExpanded}
          onSetExpanded={(v) => {
            setBarExpanded(v);
            if (v) setBarInteraction((n) => n + 1);
          }}
          sideWidthPx={g.side}
          topHeightPx={g.topBox}
          portraitBarRef={portraitBarRef}
        />
      )}

      {/* Overlays */}
      {overlay === 'MENU' && (
        <GameMenu
          onResume={() => setOverlay('NONE')}
          onSave={() => setOverlay('SAVE')}
          onLoad={() => setOverlay('LOAD')}
          onQuickLoad={() => {
            setOverlay('NONE');
            quickLoad();
          }}
          onLog={() => setOverlay('BACKLOG')}
          onConfig={() => setOverlay('CONFIG')}
          onHideWindow={() => {
            setOverlay('NONE');
            setWindowHidden(true);
          }}
          onReturnTitle={() => backToTitle(true)}
        />
      )}

      {overlay === 'BACKLOG' && (
        <BacklogOverlay entries={backlog} onClose={() => setOverlay('NONE')} />
      )}

      {overlay === 'SAVE' && (
        <div className="wa2-fullscreen-overlay">
          <SaveLoadPanel mode="SAVE" onClose={() => setOverlay('NONE')} />
        </div>
      )}

      {overlay === 'LOAD' && (
        <div className="wa2-fullscreen-overlay">
          <SaveLoadPanel mode="LOAD" onClose={() => setOverlay('NONE')} />
        </div>
      )}

      {overlay === 'CONFIG' && (
        <div className="wa2-fullscreen-overlay">
          <ConfigPanel onClose={() => setOverlay('NONE')} inGame />
        </div>
      )}

      {/* AI Breakdown Overlay (stacks above game and overlays) */}
      <AiBreakdownOverlay
        onOpenSettings={() => {
          closeAiBreakdown();
          setOverlay('CONFIG');
        }}
      />

      {/* Undo Toast & General Toast */}
      <QuickLoadUndoToast portrait={g.portrait} />
      {toast && (
        <div
          className={`wa2-toast ${g.portrait ? 'wa2-toast--portrait' : 'wa2-toast--landscape'}`}
          data-testid="game-toast"
          role="status"
        >
          {toast}
        </div>
      )}

      {/* Movie Overlay + 2200ms Skip Gate */}
      <MovieOverlay />
    </div>
  );
}
