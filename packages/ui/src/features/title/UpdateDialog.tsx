import { useAppStore, useStrings } from '../../app/AppContext.js';
import { IconCheck, IconDownload, IconMail, IconWarning } from '../../components/Icons.js';
import { CloseButton, MenuButton } from '../../components/Primitives.js';

function mb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Android-only Title Screen APK Update Pill. Never rendered on iOS or Web. */
export function UpdatePill() {
  const capabilities = useAppStore((s) => s.runtime.platform.capabilities);
  const apkUpdate = useAppStore((s) => s.apkUpdate);
  const openApkUpdateDialog = useAppStore((s) => s.openApkUpdateDialog);
  const strings = useStrings();

  if (!capabilities.supportsApkUpdate) return null;

  const highlight = apkUpdate.kind === 'available' || apkUpdate.kind === 'downloaded';
  let label = strings.updatePillCheck;
  if (apkUpdate.kind === 'checking') label = strings.updatePillChecking;
  else if (apkUpdate.kind === 'up-to-date') label = strings.updatePillUpToDate;
  else if (apkUpdate.kind === 'available') label = strings.updatePillAvailable(apkUpdate.latest.latestVersion);
  else if (apkUpdate.kind === 'downloading') {
    const pct =
      apkUpdate.totalBytes > 0
        ? `${Math.round((apkUpdate.bytes / apkUpdate.totalBytes) * 100)}%`
        : mb(apkUpdate.bytes);
    label = strings.updatePillDownloading(pct);
  } else if (apkUpdate.kind === 'downloaded') {
    label = strings.updatePillInstall(apkUpdate.latest.latestVersion);
  }

  return (
    <button
      type="button"
      data-testid="title-update-pill"
      className={`wa2-pill ${highlight ? 'wa2-pill--highlight' : ''}`}
      onClick={() => openApkUpdateDialog(true)}
    >
      <IconDownload size={15} />
      <span>{label}</span>
    </button>
  );
}

/** Shared Android-only APK update status body for UpdateDialog & ConfigScreen. */
export function ApkUpdateStatusBlock({
  compact = false,
  onDismiss,
}: {
  readonly compact?: boolean;
  readonly onDismiss?: () => void;
}) {
  const strings = useStrings();
  const appVersion = useAppStore((s) => s.runtime.platform.appVersion);
  const apkUpdate = useAppStore((s) => s.apkUpdate);
  const checkForApkUpdate = useAppStore((s) => s.checkForApkUpdate);
  const downloadApkUpdate = useAppStore((s) => s.downloadApkUpdate);
  const installApkUpdate = useAppStore((s) => s.installApkUpdate);
  const cancelApkDownload = useAppStore((s) => s.cancelApkDownload);

  return (
    <div className="wa2-update-status-block" data-testid="apk-update-status">
      {apkUpdate.kind === 'idle' && !compact && (
        <>
          <p className="wa2-muted">{strings.updateIdleHint}</p>
          <div className="wa2-btn-row">
            <MenuButton
              title={strings.updateCheckUpdateBtn}
              primary
              compact
              onClick={() => void checkForApkUpdate()}
            />
          </div>
        </>
      )}

      {apkUpdate.kind === 'checking' && (
        <>
          <div className="wa2-progress-bar wa2-progress-bar--indeterminate" />
          <p className="wa2-muted">{strings.updateCheckingHint}</p>
          <div className="wa2-btn-row">
            <MenuButton title={strings.commonCancel} compact onClick={cancelApkDownload} />
          </div>
        </>
      )}

      {apkUpdate.kind === 'up-to-date' && (
        <>
          <p className="wa2-status-ok">
            <IconCheck size={15} /> {strings.updateUpToDateMsg(appVersion)}
          </p>
          <div className="wa2-btn-row">
            <MenuButton
              title={strings.updateCheckUpdateBtn}
              compact
              onClick={() => void checkForApkUpdate()}
            />
          </div>
        </>
      )}

      {apkUpdate.kind === 'available' && (
        <>
          <p className="wa2-status-accent">{strings.updateNewVersion(apkUpdate.latest.latestVersion)}</p>
          {!compact && apkUpdate.latest.releaseNotes && (
            <pre className="wa2-release-notes">{apkUpdate.latest.releaseNotes}</pre>
          )}
          <div className="wa2-btn-row">
            {apkUpdate.latest.apkUrl && (
              <MenuButton
                title={strings.updateDownloadInstallBtn}
                primary
                compact
                onClick={() => void downloadApkUpdate()}
              />
            )}
            {onDismiss && <MenuButton title={strings.updateLaterBtn} compact onClick={onDismiss} />}
          </div>
        </>
      )}

      {apkUpdate.kind === 'downloading' && (
        <>
          <div className="wa2-progress-bar">
            <div
              className="wa2-progress-fill"
              style={{
                width:
                  apkUpdate.totalBytes > 0
                    ? `${Math.min(100, Math.round((apkUpdate.bytes / apkUpdate.totalBytes) * 100))}%`
                    : '35%',
              }}
            />
          </div>
          <p className="wa2-muted">
            {mb(apkUpdate.bytes)}
            {apkUpdate.totalBytes > 0 ? ` / ${mb(apkUpdate.totalBytes)}` : ''}
          </p>
          <div className="wa2-btn-row">
            <MenuButton title={strings.updateCancelDownloadBtn} compact onClick={cancelApkDownload} />
          </div>
        </>
      )}

      {apkUpdate.kind === 'downloaded' && (
        <>
          <p className="wa2-status-ok">
            <IconCheck size={15} /> APK verified (SHA-256)
          </p>
          <div className="wa2-btn-row">
            <MenuButton
              title={strings.updateInstallBtn}
              primary
              compact
              onClick={() => void installApkUpdate()}
            />
          </div>
        </>
      )}

      {apkUpdate.kind === 'error' && (
        <>
          <p className="wa2-status-err">
            <IconWarning size={15} /> {apkUpdate.message}
          </p>
          <div className="wa2-btn-row">
            <MenuButton
              title={strings.commonRetry}
              primary
              compact
              onClick={() => void checkForApkUpdate()}
            />
          </div>
        </>
      )}
    </div>
  );
}

/** Android-only in-layout APK Update modal. */
export function UpdateDialog() {
  const open = useAppStore((s) => s.apkUpdateDialogOpen);
  const supportsApkUpdate = useAppStore((s) => s.runtime.platform.capabilities.supportsApkUpdate);
  const appVersion = useAppStore((s) => s.runtime.platform.appVersion);
  const closeApkUpdateDialog = useAppStore((s) => s.closeApkUpdateDialog);
  const openFeedback = useAppStore((s) => s.openFeedback);
  const strings = useStrings();

  if (!open || !supportsApkUpdate) return null;

  return (
    <div
      className="wa2-modal-scrim"
      role="dialog"
      aria-modal="true"
      data-testid="apk-update-dialog"
      onClick={closeApkUpdateDialog}
    >
      <div className="wa2-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="wa2-modal-header">
          <div>
            <h2 className="wa2-modal-title">{strings.updateDialogTitle}</h2>
            <p className="wa2-muted">{strings.updateCurrentVersion(appVersion)}</p>
          </div>
          <CloseButton onClose={closeApkUpdateDialog} label={strings.commonClose} />
        </div>
        <ApkUpdateStatusBlock compact={false} onDismiss={closeApkUpdateDialog} />
        <div className="wa2-modal-footer">
          <MenuButton
            title={strings.titleFeedback}
            icon={<IconMail size={15} />}
            compact
            onClick={() => {
              closeApkUpdateDialog();
              void openFeedback();
            }}
          />
        </div>
      </div>
    </div>
  );
}
