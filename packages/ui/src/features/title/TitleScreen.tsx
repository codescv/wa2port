import { useEffect, useRef } from 'react';
import {
  formatRelativeTime,
  formatSceneLabel,
  useAppStore,
  useStrings,
  useViewport,
} from '../../app/AppContext.js';
import {
  IconCloudSync,
  IconFolder,
  IconMail,
  IconMusicNote,
  IconOrientation,
  IconPlay,
  IconWarning,
} from '../../components/Icons.js';
import { MenuButton } from '../../components/Primitives.js';
import { UpdateDialog, UpdatePill } from './UpdateDialog.js';

/**
 * TitleScreen matching Android `TitleScreen.kt`:
 * - Dusk vertical gradient (`#1B2744 -> #0B1020 -> #05070D`), strictly NO title snow!
 * - Top utility pills: Sync Saves (status + latest save time + conflict badge + expired GIS badge),
 *   Orientation pill (when supported), Android-only Update pill (never on iOS/Web).
 * - Continue hero card with 320x180 thumbnail preview, scene label, and relative timestamp.
 * - 2-column action grid (IC, CC, Load, Scene Replay, CG Gallery, BGM Gallery, Config, Assets).
 * - Footer version + Feedback trigger + Web zero-copy persistence hint.
 */
export function TitleScreen() {
  const strings = useStrings();
  const vp = useViewport();
  const capabilities = useAppStore((s) => s.runtime.platform.capabilities);
  const appVersion = useAppStore((s) => s.runtime.platform.appVersion);
  const assetsReady = useAppStore((s) => s.assetsReady);
  const assetLabel = useAppStore((s) => s.assetLabel);
  const latest = useAppStore((s) => s.latestContinuable);
  const orientation = useAppStore((s) => s.settings.orientation);
  const autoSync = useAppStore((s) => s.settings.cloudSyncAutoEnabled);
  const cloudSync = useAppStore((s) => s.cloudSync);
  const titleSyncFeedback = useAppStore((s) => s.titleSyncFeedback);

  const startGame = useAppStore((s) => s.startGame);
  const continueLatest = useAppStore((s) => s.continueLatest);
  const navigate = useAppStore((s) => s.navigate);
  const openConfig = useAppStore((s) => s.openConfig);
  const cycleOrientation = useAppStore((s) => s.cycleOrientation);
  const syncNow = useAppStore((s) => s.syncNow);
  const openConflictOverlay = useAppStore((s) => s.openConflictOverlay);
  const openFeedback = useAppStore((s) => s.openFeedback);
  const dismissTitleSyncFeedback = useAppStore((s) => s.dismissTitleSyncFeedback);

  // Auto-trigger cloud sync once per title mount/provider when connected & enabled (`TitleSyncController.kt`).
  // Guarded so a failed sync (where `lastSyncedAtMs` stays 0) never re-triggers an infinite retry loop.
  const autoSyncAttemptedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const connected =
      cloudSync.activeProvider === 'google-drive'
        ? cloudSync.driveSignedIn && !cloudSync.driveTokenExpired
        : cloudSync.webDavConnected;
    const providerKey = connected ? cloudSync.activeProvider : null;
    if (!autoSync || !providerKey) {
      autoSyncAttemptedKeyRef.current = null;
      return;
    }
    if (
      !cloudSync.isSyncing &&
      cloudSync.lastSyncedAtMs === 0 &&
      !cloudSync.lastError &&
      autoSyncAttemptedKeyRef.current !== providerKey
    ) {
      autoSyncAttemptedKeyRef.current = providerKey;
      void syncNow();
    }
  }, [
    autoSync,
    cloudSync.activeProvider,
    cloudSync.driveSignedIn,
    cloudSync.driveTokenExpired,
    cloudSync.webDavConnected,
    cloudSync.isSyncing,
    cloudSync.lastSyncedAtMs,
    cloudSync.lastError,
    syncNow,
  ]);

  useEffect(() => {
    if (!titleSyncFeedback) return;
    const timer = setTimeout(dismissTitleSyncFeedback, titleSyncFeedback.isError ? 5000 : 3500);
    return () => clearTimeout(timer);
  }, [titleSyncFeedback, dismissTitleSyncFeedback]);

  const busySync = cloudSync.isSyncing || cloudSync.isResolvingConflict;
  const syncSub = busySync
    ? strings.titleSyncing
    : cloudSync.driveTokenExpired && cloudSync.activeProvider === 'google-drive'
      ? strings.titleSyncSignInAgain
      : latest
        ? formatRelativeTime(latest.timestamp, strings)
        : strings.titleSyncNoSaves;

  const orientationLabel =
    orientation === 'AUTO'
      ? strings.titleAutoOrientPill
      : vp.isPortrait
        ? strings.titleLandscapePill
        : strings.titlePortraitPill;

  const singleColumn = vp.isCompact && vp.width < 480;

  return (
    <div
      className={`wa2-title-screen ${vp.isCompact ? 'wa2-title-screen--compact' : 'wa2-title-screen--wide'}`}
      data-testid="title-screen"
    >
      <div className="wa2-title-layout">
        <section className="wa2-title-hero">
          <h1 className="wa2-title-logo">WHITE ALBUM 2</h1>
          <p className="wa2-title-subtitle">{strings.titleSubtitle(appVersion)}</p>

          <div className="wa2-title-pills">
            {/* Android-only APK update pill (never renders on iOS or Web). */}
            <UpdatePill />

            {/* Sync Saves pill */}
            <button
              type="button"
              data-testid="title-sync-btn"
              className={`wa2-sync-pill ${cloudSync.driveTokenExpired ? 'wa2-sync-pill--warn' : ''}`}
              disabled={busySync}
              onClick={() => {
                if (cloudSync.conflicts.length > 0) {
                  openConflictOverlay();
                } else {
                  void syncNow();
                }
              }}
            >
              <span className={`wa2-sync-icon ${busySync ? 'wa2-spin' : ''}`}>
                <IconCloudSync size={20} />
              </span>
              <span className="wa2-sync-text">
                <span className="wa2-sync-label">
                  {strings.titleSyncSaves}
                  {cloudSync.conflicts.length > 0 && (
                    <span className="wa2-conflict-badge" data-testid="title-conflict-badge">
                      {strings.titleSyncConflictBadge(cloudSync.conflicts.length)}
                    </span>
                  )}
                </span>
                <span className="wa2-sync-sub">{syncSub}</span>
              </span>
            </button>

            {/* Orientation pill (hidden on Web when orientation lock API is unavailable). */}
            {capabilities.supportsOrientationLock && (
              <button
                type="button"
                data-testid="title-orientation-pill"
                className="wa2-pill"
                onClick={() => cycleOrientation(vp.isPortrait)}
              >
                <IconOrientation size={15} />
                <span>{orientationLabel}</span>
              </button>
            )}
          </div>

          <p className={`wa2-title-asset-line ${assetsReady ? '' : 'wa2-title-asset-line--missing'}`}>
            {!assetsReady && <IconWarning size={14} />}
            <span>{assetsReady ? strings.titleAssetsReady(assetLabel ?? 'wa2') : strings.titleAssetsMissing}</span>
          </p>

          {capabilities.platform === 'web' && assetsReady && (
            <p className="wa2-web-hint" data-testid="title-web-storage-hint">
              {strings.titleWebStorageHint}
            </p>
          )}

          <div className="wa2-title-footer">
            <span className="wa2-version-chip">v{appVersion}</span>
            <button
              type="button"
              className="wa2-text-link-btn"
              data-testid="title-feedback-btn"
              onClick={() => void openFeedback()}
            >
              <IconMail size={14} />
              <span>{strings.titleFeedback}</span>
            </button>
          </div>
        </section>

        <section className="wa2-title-menu">
          {/* Continue hero card with 320x180 thumbnail */}
          {latest && (
            <button
              type="button"
              className="wa2-continue-card"
              data-testid="title-continue-card"
              disabled={!assetsReady}
              onClick={continueLatest}
            >
              <div className="wa2-continue-thumb">
                {latest.thumbnail ? (
                  <img
                    src={
                      latest.thumbnail.startsWith('data:')
                        ? latest.thumbnail
                        : `data:image/jpeg;base64,${latest.thumbnail}`
                    }
                    alt=""
                  />
                ) : (
                  <div className="wa2-continue-thumb-placeholder">
                    <IconPlay size={22} />
                  </div>
                )}
              </div>
              <div className="wa2-continue-body">
                <div className="wa2-continue-title">{strings.titleContinue}</div>
                <div className="wa2-continue-meta">
                  {strings.titleContinueSub(
                    formatSceneLabel(latest.scene, strings),
                    formatRelativeTime(latest.timestamp, strings),
                  )}
                </div>
                <div className="wa2-continue-preview">
                  {(latest.previewCn || latest.previewJp).replace(/\n/g, ' ')}
                </div>
              </div>
            </button>
          )}

          <div className={`wa2-title-grid ${singleColumn ? 'wa2-title-grid--single' : ''}`}>
            <MenuButton
              title={strings.titleIc}
              subtitle={strings.titleIcSub}
              enabled={assetsReady}
              compact
              testId="title-new-ic"
              onClick={() => startGame('1001')}
            />
            <MenuButton
              title={strings.titleCc}
              subtitle={strings.titleCcSub}
              enabled={assetsReady}
              compact
              testId="title-new-cc"
              onClick={() => startGame('2001')}
            />
            <MenuButton
              title={strings.titleLoad}
              enabled={assetsReady}
              compact
              testId="title-load"
              onClick={() => navigate('load')}
            />
            <MenuButton
              title={strings.titleSceneReplay}
              enabled={assetsReady}
              compact
              testId="title-replay"
              onClick={() => navigate('replay')}
            />
            <MenuButton
              title={strings.titleCgGallery}
              enabled={assetsReady}
              compact
              testId="title-cg"
              onClick={() => navigate('cg')}
            />
            <MenuButton
              title={strings.titleBgmGallery}
              icon={<IconMusicNote size={15} />}
              enabled={assetsReady}
              compact
              testId="title-bgm"
              onClick={() => navigate('bgm')}
            />
            <MenuButton
              title={strings.titleConfig}
              compact
              testId="title-config"
              onClick={() => openConfig('ALL')}
            />
            <MenuButton
              title={strings.titleAssets}
              icon={<IconFolder size={15} />}
              compact
              testId="title-assets"
              onClick={() => navigate('assets')}
            />
          </div>
        </section>
      </div>

      {titleSyncFeedback && (
        <button
          type="button"
          className={`wa2-sync-toast ${titleSyncFeedback.isError ? 'wa2-sync-toast--err' : ''}`}
          onClick={dismissTitleSyncFeedback}
        >
          {titleSyncFeedback.message}
        </button>
      )}

      <UpdateDialog />
    </div>
  );
}
