import { useAppStore, useStrings } from '../../app/AppContext.js';
import { IconFastForward } from '../../components/Icons.js';

/**
 * Letterboxed 16:9 movie presentation with exact Android `MovieSkipGate` (`HINT_MS = 2200 ms`).
 * First tap/Back on an unwatched movie shows the bottom-right `"Tap again to skip"` pill;
 * second tap/Back while visible skips and records stem in `settings.viewedMovies`.
 */
export function MovieOverlay() {
  const strings = useStrings();
  const movieStem = useAppStore((s) => s.movieStem);
  const hintVisible = useAppStore((s) => s.movieHintVisible);
  const quality = useAppStore((s) => s.settings.movieQuality);
  const requestMovieSkip = useAppStore((s) => s.requestMovieSkip);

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
        <div className="wa2-movie-placeholder">
          <div className="wa2-movie-stem">{movieStem}.pak</div>
          <div className="wa2-muted">16:9 Movie Playback · Quality: {quality}</div>
        </div>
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
