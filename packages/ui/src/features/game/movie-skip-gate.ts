/**
 * Exact port of `AsfMoviePlayer.kt:106-150` `MovieSkipGate`.
 * While `isFirstView` is true, first tap / Back shows the bottom-right skip hint pill
 * for `HINT_MS = 2200 ms`; second tap / Back while visible skips the movie.
 * Already-watched stems skip on the first tap / Back.
 */
export class MovieSkipGate {
  static readonly HINT_MS = 2200;

  readonly isFirstView: boolean;
  private seq = 0;
  private _hintToken = 0;

  constructor(isFirstView: boolean) {
    this.isFirstView = isFirstView;
  }

  get hintToken(): number {
    return this._hintToken;
  }

  get hintVisible(): boolean {
    return this._hintToken !== 0;
  }

  /** Returns `true` if movie should skip now, `false` if hint pill was shown instead. */
  requestSkip(): boolean {
    if (!this.isFirstView || this.hintVisible) {
      return true;
    }
    this._hintToken = ++this.seq;
    return false;
  }

  /** Expires the hint pill if `token` is still current. */
  expireHint(token: number): void {
    if (this._hintToken === token) {
      this._hintToken = 0;
    }
  }
}
