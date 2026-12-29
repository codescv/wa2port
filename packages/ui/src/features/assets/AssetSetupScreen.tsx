import { useRef, type ChangeEvent, type InputHTMLAttributes } from 'react';
import { useAppStore, useStrings } from '../../app/AppContext.js';
import { IconCheck, IconClose, IconFolder, IconRotate } from '../../components/Icons.js';
import { CloseButton, MenuButton, SectionTitle } from '../../components/Primitives.js';

/**
 * AssetSetupScreen matching MIGRATION_PLAN.md §(a.1) #2:
 * - Live PAK Preflight Checklist (required + optional archives).
 * - Strictly NO manual path text field!
 * - Platform-specific folder pickers:
 *   - Android: SAF importer with resumable progress & cancel
 *   - iOS: UIDocumentPicker bookmark picker + Files app auto-detection guidance
 *   - Web: Zero-copy File System Access API (`showDirectoryPicker`) + `<input webkitdirectory>` fallback
 */
export function AssetSetupScreen() {
  const strings = useStrings();
  const capabilities = useAppStore((s) => s.runtime.platform.capabilities);
  const assetsReady = useAppStore((s) => s.assetsReady);
  const assetLabel = useAppStore((s) => s.assetLabel);
  const preflightRows = useAppStore((s) => s.preflightRows);
  const importProgress = useAppStore((s) => s.importProgress);
  const navigate = useAppStore((s) => s.navigate);
  const pickOrImportGameFolder = useAppStore((s) => s.pickOrImportGameFolder);
  const importWebkitDirectoryFiles = useAppStore((s) => s.importWebkitDirectoryFiles);
  const cancelFolderImport = useAppStore((s) => s.cancelFolderImport);
  const rescanAssets = useAppStore((s) => s.rescanAssets);

  const webkitInputRef = useRef<HTMLInputElement | null>(null);
  const isImporting =
    importProgress !== null &&
    (importProgress.phase === 'scanning' ||
      importProgress.phase === 'copying' ||
      importProgress.phase === 'verifying');

  const subtitle =
    capabilities.platform === 'android'
      ? strings.assetsSubtitleNative
      : capabilities.platform === 'ios'
        ? strings.assetsSubtitleIos
        : strings.assetsSubtitleWeb;

  const onWebkitDirChange = (ev: ChangeEvent<HTMLInputElement>) => {
    const files = ev.target.files;
    if (files && files.length > 0) {
      importWebkitDirectoryFiles(files);
    }
    ev.target.value = '';
  };

  const webkitDirExtra = {
    webkitdirectory: '',
    directory: '',
  } as InputHTMLAttributes<HTMLInputElement>;

  const fraction =
    importProgress && importProgress.bytesTotal > 0
      ? Math.min(1, importProgress.bytesDone / importProgress.bytesTotal)
      : 0;

  return (
    <div className="wa2-panel-screen" data-testid="asset-setup-screen">
      <header className="wa2-panel-header">
        <div>
          <h1 className="wa2-panel-title">{strings.assetsTitle}</h1>
          <p className="wa2-muted">{subtitle}</p>
        </div>
        <CloseButton onClose={() => navigate('title')} label={strings.commonClose} testId="assets-close-btn" />
      </header>

      <div className="wa2-panel-scroll">
        <SectionTitle text={strings.assetsSectionSource} />

        <div className="wa2-card wa2-asset-source-card">
          <div className="wa2-asset-current-row">
            <span className={`wa2-status-dot ${assetsReady ? 'wa2-status-dot--ok' : 'wa2-status-dot--warn'}`} />
            <span className="wa2-asset-path-label">
              {assetsReady ? strings.titleAssetsReady(assetLabel ?? 'wa2') : strings.titleAssetsMissing}
            </span>
          </div>

          {capabilities.platform === 'web' && (
            <p className="wa2-info-note" data-testid="assets-web-zerocopy-note">
              {strings.assetsWebZeroCopyNote}
            </p>
          )}
          {capabilities.platform === 'ios' && <p className="wa2-info-note">{strings.assetsIosFilesHint}</p>}

          <div className="wa2-btn-row">
            {capabilities.platform === 'android' && (
              <MenuButton
                title={strings.assetsPickFolderAndroid}
                subtitle={strings.assetsPickFolderAndroidSub}
                icon={<IconFolder size={16} />}
                primary
                enabled={!isImporting}
                testId="assets-pick-android"
                onClick={() => void pickOrImportGameFolder()}
              />
            )}

            {capabilities.platform === 'ios' && (
              <MenuButton
                title={strings.assetsPickFolderIos}
                subtitle={strings.assetsPickFolderIosSub}
                icon={<IconFolder size={16} />}
                primary
                enabled={!isImporting}
                testId="assets-pick-ios"
                onClick={() => void pickOrImportGameFolder()}
              />
            )}

            {capabilities.platform === 'web' && (
              <>
                <MenuButton
                  title={strings.assetsPickFolderWeb}
                  subtitle={strings.assetsPickFolderWebSub}
                  icon={<IconFolder size={16} />}
                  primary
                  enabled={!isImporting}
                  testId="assets-pick-web-fsa"
                  onClick={() => void pickOrImportGameFolder()}
                />
                <MenuButton
                  title={strings.assetsPickWebkitDir}
                  subtitle={strings.assetsPickWebkitDirSub}
                  icon={<IconFolder size={16} />}
                  enabled={!isImporting}
                  testId="assets-pick-web-dir"
                  onClick={() => webkitInputRef.current?.click()}
                />
                <input
                  ref={webkitInputRef}
                  type="file"
                  multiple
                  className="wa2-sr-file"
                  data-testid="assets-webkitdirectory-input"
                  onChange={onWebkitDirChange}
                  {...webkitDirExtra}
                />
              </>
            )}

            {isImporting ? (
              <MenuButton
                title={strings.assetsCancelImport}
                compact
                testId="assets-cancel-import"
                onClick={() => void cancelFolderImport()}
              />
            ) : (
              <MenuButton
                title={strings.assetsRescanBtn}
                icon={<IconRotate size={15} />}
                compact
                testId="assets-rescan-btn"
                onClick={() => void rescanAssets()}
              />
            )}
          </div>

          {importProgress && (
            <div className="wa2-import-progress" data-testid="assets-import-progress">
              <div className="wa2-import-progress-title">
                {importProgress.phase === 'scanning' && strings.assetsImportScanning}
                {importProgress.phase === 'copying' &&
                  strings.assetsImportCopying(
                    importProgress.filesDone,
                    importProgress.filesTotal,
                    (importProgress.bytesDone / 1e9).toFixed(2),
                    (importProgress.bytesTotal / 1e9).toFixed(2),
                  )}
                {importProgress.phase === 'verifying' && strings.assetsImportVerifying}
                {importProgress.phase === 'done' &&
                  strings.assetsImportDone(
                    importProgress.filesTotal,
                    (importProgress.bytesTotal / 1e9).toFixed(2),
                  )}
                {importProgress.phase === 'cancelled' && strings.assetsImportCancelled}
              </div>
              <div className="wa2-progress-bar">
                <div className="wa2-progress-fill" style={{ width: `${Math.round(fraction * 100)}%` }} />
              </div>
              {importProgress.currentFile && (
                <div className="wa2-muted">{importProgress.currentFile}</div>
              )}
            </div>
          )}
        </div>

        <SectionTitle text={strings.assetsSectionPreflight} />

        <div className="wa2-preflight-list" data-testid="pak-preflight-list">
          {preflightRows.map((row) => (
            <div
              key={row.id}
              className={`wa2-preflight-row ${row.present ? 'wa2-preflight-row--ok' : row.required ? 'wa2-preflight-row--missing' : ''}`}
              data-testid={`preflight-row-${row.id}`}
            >
              <span className="wa2-preflight-icon">
                {row.present ? (
                  <IconCheck size={16} className="wa2-icon-ok" />
                ) : (
                  <IconClose size={15} className={row.required ? 'wa2-icon-err' : 'wa2-icon-muted'} />
                )}
              </span>
              <div className="wa2-preflight-main">
                <div className="wa2-preflight-name">
                  <span>{row.fileName}</span>
                  <span className="wa2-preflight-desc">{strings[row.descKey]}</span>
                  <span className={`wa2-tag ${row.required ? 'wa2-tag--accent' : ''}`}>
                    {row.required ? strings.assetsRequired : strings.assetsOptional}
                  </span>
                </div>
                <div className="wa2-preflight-detail">{row.detail}</div>
              </div>
              <span className={`wa2-preflight-state ${row.present ? 'wa2-status-ok' : row.required ? 'wa2-status-err' : 'wa2-muted'}`}>
                {row.present
                  ? strings.assetsStatusReady
                  : row.required
                    ? strings.assetsStatusMissing
                    : strings.assetsStatusOptionalMissing}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
