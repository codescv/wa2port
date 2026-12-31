import { useRef, useState, type ChangeEvent } from 'react';
import { useAppStore, useStrings } from '../../app/AppContext.js';
import { IconCheck, IconDownload, IconPackage, IconUpload, IconWarning } from '../../components/Icons.js';
import { MenuButton } from '../../components/Primitives.js';

function mb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/**
 * Offline `.wa2ai` AI Pack Card:
 * - Native (Android/iOS): resumable download/verify/delete + local `.wa2ai` `<input type="file" accept=".wa2ai">` import.
 * - Web: local `.wa2ai` file import into OPFS (documented primary offline-pack path; no CORS-blocked direct GitHub download).
 */
export function OfflinePackSettingsCard() {
  const strings = useStrings();
  const platform = useAppStore((s) => s.runtime.platform.capabilities.platform);
  const state = useAppStore((s) => s.offlinePack);
  const downloadOfflinePack = useAppStore((s) => s.downloadOfflinePack);
  const cancelOfflinePackDownload = useAppStore((s) => s.cancelOfflinePackDownload);
  const importLocalOfflinePack = useAppStore((s) => s.importLocalOfflinePack);
  const deleteOfflinePack = useAppStore((s) => s.deleteOfflinePack);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isWeb = platform === 'web';

  const onFileSelected = (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (file) {
      void importLocalOfflinePack(file);
    }
    ev.target.value = '';
  };

  return (
    <div
      className={`wa2-card wa2-pack-card ${state.kind === 'installed' ? 'wa2-pack-card--installed' : ''}`}
      data-testid="offline-pack-card"
    >
      <div className="wa2-pack-header">
        <IconPackage size={18} />
        <span className="wa2-card-title">{strings.packSettingsTitle}</span>
      </div>

      {state.kind === 'installed' && (
        <>
          <p className="wa2-status-ok">
            <IconCheck size={15} /> {strings.packInstalled}
          </p>
          <p className="wa2-muted">
            {strings.packCoverage(state.sceneCount, state.lineCount, mb(state.fileBytes))}
          </p>
        </>
      )}

      {state.kind === 'downloading' && (
        <>
          <p className="wa2-status-accent">{strings.packDownloading}</p>
          <div className="wa2-progress-bar">
            <div
              className="wa2-progress-fill"
              style={{
                width:
                  state.totalBytes > 0
                    ? `${Math.min(100, Math.round((state.downloadedBytes / state.totalBytes) * 100))}%`
                    : '30%',
              }}
            />
          </div>
          <p className="wa2-muted">
            {state.totalBytes > 0
              ? `${mb(state.downloadedBytes)} MB / ${mb(state.totalBytes)} MB`
              : `${mb(state.downloadedBytes)} MB`}
          </p>
        </>
      )}

      {state.kind === 'error' && (
        <p className="wa2-status-err">
          <IconWarning size={15} /> {state.message}
        </p>
      )}

      {state.kind === 'not-installed' && (
        <>
          <p className="wa2-muted">{strings.packNotInstalledDesc}</p>
          {isWeb && (
            <p className="wa2-info-note" data-testid="pack-web-import-note">
              {strings.packWebImportNote}
            </p>
          )}
        </>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".wa2ai"
        className="wa2-sr-file"
        data-testid="offline-pack-file-input"
        onChange={onFileSelected}
      />

      <div className="wa2-btn-row">
        {state.kind === 'installed' ? (
          <>
            <MenuButton
              title={strings.packImportLocalBtn}
              icon={<IconUpload size={15} />}
              compact
              testId="pack-import-local-btn"
              onClick={() => fileInputRef.current?.click()}
            />
            {!confirmDelete ? (
              <MenuButton
                title={strings.packDeleteBtn}
                compact
                testId="pack-delete-btn"
                onClick={() => setConfirmDelete(true)}
              />
            ) : (
              <>
                <MenuButton
                  title={strings.packConfirmDeleteBtn}
                  compact
                  testId="pack-confirm-delete-btn"
                  onClick={() => {
                    setConfirmDelete(false);
                    deleteOfflinePack();
                  }}
                />
                <MenuButton
                  title={strings.commonCancel}
                  compact
                  onClick={() => setConfirmDelete(false)}
                />
              </>
            )}
          </>
        ) : state.kind === 'downloading' ? (
          <MenuButton title={strings.commonCancel} compact onClick={cancelOfflinePackDownload} />
        ) : (
          <>
            {!isWeb && (
              <MenuButton
                title={
                  (state.kind === 'not-installed' && state.partialBytes > 0) ||
                  (state.kind === 'error' && state.resumableBytes > 0)
                    ? strings.packResumeBtn
                    : strings.packDownloadBtn
                }
                icon={<IconDownload size={15} />}
                primary
                compact
                testId="pack-download-btn"
                onClick={() => void downloadOfflinePack()}
              />
            )}
            <MenuButton
              title={strings.packImportLocalBtn}
              icon={<IconUpload size={15} />}
              primary={isWeb}
              compact
              testId="pack-import-local-btn"
              onClick={() => fileInputRef.current?.click()}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** Compact in-sheet offer shown when AI request fails and offline pack is not installed. */
export function OfflinePackOfferCard() {
  const strings = useStrings();
  const platform = useAppStore((s) => s.runtime.platform.capabilities.platform);
  const state = useAppStore((s) => s.offlinePack);
  const downloadOfflinePack = useAppStore((s) => s.downloadOfflinePack);
  const cancelOfflinePackDownload = useAppStore((s) => s.cancelOfflinePackDownload);
  const importLocalOfflinePack = useAppStore((s) => s.importLocalOfflinePack);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (state.kind === 'installed') return null;

  const isWeb = platform === 'web';
  const hasResume =
    (state.kind === 'not-installed' && state.partialBytes > 0) ||
    (state.kind === 'error' && state.resumableBytes > 0);

  return (
    <div className="wa2-card wa2-pack-offer" data-testid="offline-pack-offer">
      <div className="wa2-pack-header">
        <IconPackage size={16} />
        <span className="wa2-card-title">{strings.packOfferTitle}</span>
      </div>
      {state.kind === 'downloading' ? (
        <>
          <p className="wa2-status-accent">{strings.packDownloading}</p>
          <div className="wa2-progress-bar">
            <div
              className="wa2-progress-fill"
              style={{
                width:
                  state.totalBytes > 0
                    ? `${Math.min(100, Math.round((state.downloadedBytes / state.totalBytes) * 100))}%`
                    : '30%',
              }}
            />
          </div>
          <p className="wa2-muted">
            {state.totalBytes > 0
              ? `${mb(state.downloadedBytes)} MB / ${mb(state.totalBytes)} MB`
              : `${mb(state.downloadedBytes)} MB`}
          </p>
        </>
      ) : (
        <>
          <p className="wa2-muted">{strings.packOfferDesc}</p>
          {state.kind === 'error' && (
            <p className="wa2-status-err">
              <IconWarning size={14} /> {state.message}
            </p>
          )}
        </>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept=".wa2ai"
        className="wa2-sr-file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importLocalOfflinePack(file);
          e.target.value = '';
        }}
      />
      <div className="wa2-btn-row">
        {state.kind === 'downloading' ? (
          <MenuButton title={strings.commonCancel} compact onClick={cancelOfflinePackDownload} />
        ) : (
          <>
            {!isWeb && (
              <MenuButton
                title={hasResume ? strings.packResumeBtn : strings.packDownloadBtn}
                icon={<IconDownload size={14} />}
                primary
                compact
                onClick={() => void downloadOfflinePack()}
              />
            )}
            <MenuButton
              title={strings.packImportLocalBtn}
              icon={<IconUpload size={14} />}
              primary={isWeb}
              compact
              onClick={() => fileInputRef.current?.click()}
            />
          </>
        )}
      </div>
    </div>
  );
}
