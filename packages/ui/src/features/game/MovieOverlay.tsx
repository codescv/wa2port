import { useEffect, useRef, useState } from 'react';
import type { MovieController } from '../../adapters/movie-controller.js';
import { useAppStore, useStrings } from '../../app/AppContext.js';
import { IconFastForward } from '../../components/Icons.js';

/**
 * Letterboxed 16:9 movie presentation with exact Android `MovieSkipGate` (`HINT_MS = 2200 ms`).
 * Drives real `MovieController` (`wa2-movie-worker.ts` + `wa2movie.wasm` YUV420p WebGL2 + WebAudio)
 * or loose `mvNN.mp4` `<video>` when real assets are mounted; keeps mock placeholder in tests.
 */
export function MovieOverlay() {
  const strings = useStrings();
  const runtime = useAppStore((s) => s.runtime);
  const movieStem = useAppStore((s) => s.movieStem);
  const hintVisible = useAppStore((s) => s.movieHintVisible);
  const quality = useAppStore((s) => s.settings.movieQuality);
  const autoSdResolved = useAppStore((s) => s.settings.movieAutoSdResolved);
  const bgmVolume = useAppStore((s) => s.settings.bgmVolume);
  const requestMovieSkip = useAppStore((s) => s.requestMovieSkip);
  const finishMovie = useAppStore((s) => s.finishMovie);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<MovieController | null>(null);
  const [mp4Url, setMp4Url] = useState<string | null>(null);
  const [movieError, setMovieError] = useState<string | null>(null);

  // Keep latest settings/callbacks in a ref so AUTO benchmark updates (`autoSdResolved`)
  // or volume changes never tear down and restart active movie playback.
  const latestRef = useRef({
    quality,
    autoSdResolved,
    bgmVolume,
    finishMovie,
    updateSettings,
  });
  latestRef.current = {
    quality,
    autoSdResolved,
    bgmVolume,
    finishMovie,
    updateSettings,
  };

  const hasRealMoviePipeline = typeof runtime.createMovieController === 'function';

  useEffect(() => {
    controllerRef.current?.setVolume(Math.max(0, Math.min(1, bgmVolume / 100)));
  }, [bgmVolume]);

  useEffect(() => {
    if (!movieStem || !hasRealMoviePipeline) {
      setMp4Url(null);
      setMovieError(null);
      return;
    }

    const ctrl = runtime.createMovieController?.() ?? null;
    if (!ctrl) {
      const timer = setTimeout(() => latestRef.current.finishMovie(), 1500);
      return () => clearTimeout(timer);
    }
    controllerRef.current = ctrl;
    window.__wa2ActiveMovieStats = () => ctrl.getStats();
    let cancelled = false;
    let revokeMp4: (() => void) | null = null;
    let errorFinishTimer: ReturnType<typeof setTimeout> | null = null;

    setMovieError(null);
    setMp4Url(null);

    void ctrl.resolveLooseMp4Url(movieStem).then((loose) => {
      if (cancelled) {
        loose?.revoke();
        return;
      }
      if (loose) {
        revokeMp4 = loose.revoke;
        setMp4Url(loose.url);
        return;
      }
      const canvas = canvasRef.current;
      if (!canvas) {
        latestRef.current.finishMovie();
        return;
      }
      const snap = latestRef.current;
      ctrl.startWasmOnCanvas(canvas, {
        stem: movieStem,
        quality: snap.quality,
        autoSdResolved: snap.autoSdResolved,
        volume: Math.max(0, Math.min(1, snap.bgmVolume / 100)),
        onAutoSdResolved: (recommendSd) => {
          latestRef.current.updateSettings((prev) => ({ ...prev, movieAutoSdResolved: recommendSd }));
        },
        onEnded: () => {
          if (!cancelled) latestRef.current.finishMovie();
        },
        onError: (msg, unavailable) => {
          if (cancelled) return;
          setMovieError(msg);
          if (errorFinishTimer) clearTimeout(errorFinishTimer);
          // Match native MoviePlayer.kt: auto-complete immediately on decode/playback error,
          // or after 1500 ms notice when optional movie archive is unavailable.
          if (unavailable) {
            errorFinishTimer = setTimeout(() => {
              if (!cancelled) latestRef.current.finishMovie();
            }, 1500);
          } else {
            latestRef.current.finishMovie();
          }
        },
      });
    });

    return () => {
      cancelled = true;
      if (errorFinishTimer) {
        clearTimeout(errorFinishTimer);
        errorFinishTimer = null;
      }
      ctrl.stop();
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
      if (window.__wa2ActiveMovieStats) {
        delete window.__wa2ActiveMovieStats;
      }
      revokeMp4?.();
    };
  }, [movieStem, hasRealMoviePipeline, runtime]);

  if (!movieStem) return null;

  return (
    <div
      className="wa2-movie-overlay"
      data-testid="movie-overlay"
      role="dialog"
      aria-label={`Movie ${movieStem}`}
      onClick={requestMovieSkip}
    >
      <div className="wa2-movie-frame">
        {hasRealMoviePipeline ? (
          mp4Url ? (
            <video
              src={mp4Url}
              className="wa2-movie-video"
              data-testid="movie-video"
              autoPlay
              playsInline
              onEnded={finishMovie}
              onError={finishMovie}
            />
          ) : (
            <>
              <canvas
                ref={canvasRef}
                width={1280}
                height={720}
                className="wa2-movie-canvas"
                data-testid="movie-canvas"
              />
              {movieError && (
                <div className="wa2-movie-placeholder">
                  <div className="wa2-movie-stem">{movieStem}</div>
                  <div className="wa2-muted">{movieError}</div>
                </div>
              )}
            </>
          )
        ) : (
          <div className="wa2-movie-placeholder">
            <div className="wa2-movie-stem">{movieStem}.pak</div>
            <div className="wa2-muted">16:9 Movie Playback · Quality: {quality}</div>
          </div>
        )}
      </div>

      {hintVisible && (
        <div className="wa2-movie-skip-pill" data-testid="movie-skip-pill">
          <span>{strings.movieTapAgainToSkip}</span>
          <IconFastForward size={14} />
        </div>
      )}
    </div>
  );
}
