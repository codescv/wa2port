import {
  formatSceneLabel,
  formatShortDate,
  useAppStore,
  useStrings,
  useViewport,
} from '../../app/AppContext.js';
import { IconLock } from '../../components/Icons.js';
import { CloseButton, MenuButton } from '../../components/Primitives.js';
import type { ConflictSideInfo } from '../../adapters/types.js';

function ConflictSideCard({
  title,
  side,
  variant,
  isNewer,
}: {
  readonly title: string;
  readonly side: ConflictSideInfo;
  readonly variant: 'local' | 'cloud';
  readonly isNewer: boolean;
}) {
  const strings = useStrings();
  return (
    <div
      className={[
        'wa2-conflict-side',
        `wa2-conflict-side--${variant}`,
        side.isLocked ? 'wa2-conflict-side--locked' : '',
        isNewer ? 'wa2-conflict-side--newer' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="wa2-conflict-side-head">
        <span className="wa2-conflict-side-title">{title}</span>
        <div className="wa2-conflict-side-badges">
          {side.isLocked && (
            <span className="wa2-tag wa2-tag--gold">
              <IconLock size={11} /> {strings.saveTagLocked}
            </span>
          )}
          {isNewer && <span className="wa2-tag wa2-tag--ok">{strings.syncNewerTag}</span>}
        </div>
      </div>

      {!side.exists ? (
        <div className="wa2-conflict-empty">{strings.syncDeletedOrEmpty}</div>
      ) : (
        <>
          <div className="wa2-conflict-thumb">
            {side.thumbnailBase64 ? (
              <img
                src={
                  side.thumbnailBase64.startsWith('data:')
                    ? side.thumbnailBase64
                    : `data:image/jpeg;base64,${side.thumbnailBase64}`
                }
                alt=""
              />
            ) : (
              <div className="wa2-save-thumb-empty" />
            )}
          </div>
          <div className="wa2-conflict-meta">
            {side.timestampMs > 0
              ? side.timestampReliable
                ? formatShortDate(side.timestampMs)
                : strings.syncUnreliableTs(formatShortDate(side.timestampMs))
              : strings.syncNoTimestamp}
          </div>
          {side.scene && (
            <div className="wa2-status-accent">{formatSceneLabel(side.scene, strings)}</div>
          )}
          {side.previewCn && <div className="wa2-conflict-preview">{side.previewCn}</div>}
          {side.previewJp && side.previewJp !== side.previewCn && (
            <div className="wa2-muted">{side.previewJp}</div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Interactive 3-way Cloud Sync Conflict Overlay (`CloudSyncConflictOverlay.kt`):
 * - Side-by-side comparison in landscape (`>= 560px`), stacked in portrait.
 * - `320×180` thumbnails, scene label, lock badge, newer badge, Keep Local / Use Cloud,
 *   batch Keep All Local / Use All Cloud, Handle Later.
 */
export function CloudSyncConflictOverlay() {
  const strings = useStrings();
  const vp = useViewport();
  const open = useAppStore((s) => s.conflictOverlayOpen);
  const cloudSync = useAppStore((s) => s.cloudSync);
  const resolveConflict = useAppStore((s) => s.resolveConflict);
  const resolveAllConflicts = useAppStore((s) => s.resolveAllConflicts);
  const closeConflictOverlay = useAppStore((s) => s.closeConflictOverlay);

  const conflict = cloudSync.conflicts[0];
  if (!open || !conflict) return null;

  const total = cloudSync.conflicts.length;
  const sideBySide = !vp.isPortrait && vp.width >= 560;
  const localNewer =
    conflict.local.exists &&
    conflict.remote.exists &&
    conflict.local.timestampReliable &&
    conflict.remote.timestampReliable &&
    conflict.local.timestampMs > conflict.remote.timestampMs;
  const remoteNewer =
    conflict.local.exists &&
    conflict.remote.exists &&
    conflict.local.timestampReliable &&
    conflict.remote.timestampReliable &&
    conflict.remote.timestampMs > conflict.local.timestampMs;

  return (
    <div className="wa2-modal-scrim" role="dialog" aria-modal="true" data-testid="cloud-sync-conflict-overlay">
      <div className={`wa2-conflict-modal ${sideBySide ? 'wa2-conflict-modal--wide' : ''}`}>
        <header className="wa2-modal-header">
          <div>
            <div className="wa2-conflict-title-row">
              <h2 className="wa2-modal-title">{strings.syncConflictTitle}</h2>
              <span className="wa2-tag wa2-tag--accent">{conflict.displayLabel}</span>
              <span className="wa2-tag">1 / {total}</span>
            </div>
            <p className="wa2-status-warn">{conflict.reason}</p>
          </div>
          <CloseButton
            onClose={() => {
              if (!cloudSync.isResolvingConflict) closeConflictOverlay();
            }}
            label={strings.commonClose}
            testId="conflict-close-btn"
          />
        </header>

        <div className={`wa2-conflict-cards ${sideBySide ? 'wa2-conflict-cards--side' : ''}`}>
          <ConflictSideCard
            title={strings.syncLocalSaveTitle}
            side={conflict.local}
            variant="local"
            isNewer={localNewer}
          />
          <ConflictSideCard
            title={strings.syncCloudSaveTitle}
            side={conflict.remote}
            variant="cloud"
            isNewer={remoteNewer}
          />
        </div>

        {cloudSync.isResolvingConflict ? (
          <p className="wa2-muted wa2-center-text">{strings.syncResolving}</p>
        ) : (
          <div className="wa2-conflict-actions">
            <div className="wa2-conflict-primary-row">
              <MenuButton
                title={strings.syncKeepLocal}
                subtitle={
                  conflict.local.exists
                    ? strings.syncKeepLocalUpload
                    : strings.syncKeepLocalDeleteCloud
                }
                primary
                fullWidth
                testId="conflict-keep-local"
                onClick={() => void resolveConflict(conflict.id, 'KEEP_LOCAL')}
              />
              <MenuButton
                title={strings.syncUseCloud}
                subtitle={
                  conflict.remote.exists
                    ? strings.syncUseCloudDownload
                    : strings.syncUseCloudDeleteLocal
                }
                primary
                fullWidth
                testId="conflict-use-cloud"
                onClick={() => void resolveConflict(conflict.id, 'USE_CLOUD')}
              />
            </div>

            <div className="wa2-conflict-secondary-row">
              {total > 1 && (
                <>
                  <button
                    type="button"
                    className="wa2-btn"
                    data-testid="conflict-keep-all-local"
                    onClick={() => void resolveAllConflicts('KEEP_LOCAL')}
                  >
                    {strings.syncKeepAllLocal(total)}
                  </button>
                  <button
                    type="button"
                    className="wa2-btn"
                    data-testid="conflict-use-all-cloud"
                    onClick={() => void resolveAllConflicts('USE_CLOUD')}
                  >
                    {strings.syncUseAllCloud(total)}
                  </button>
                </>
              )}
              <button
                type="button"
                className="wa2-btn"
                data-testid="conflict-handle-later"
                onClick={closeConflictOverlay}
              >
                {strings.syncHandleLater}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
