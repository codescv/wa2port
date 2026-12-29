import { useState } from 'react';
import { formatShortDate, useAppStore, useStrings } from '../../app/AppContext.js';
import {
  IconCheck,
  IconCloudSync,
  IconEye,
  IconEyeOff,
  IconWarning,
} from '../../components/Icons.js';
import { MenuButton, OptionRow, SectionTitle, Segmented } from '../../components/Primitives.js';
import type { SyncProviderId } from '../../adapters/types.js';

function isDisallowedCleartext(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  if (!trimmed.startsWith('http://')) return false;
  return !(
    trimmed.startsWith('http://localhost') ||
    trimmed.startsWith('http://127.0.0.1') ||
    trimmed.startsWith('http://10.0.2.2')
  );
}

/**
 * Cloud Sync Settings (`CloudSyncSection.kt` + Web same-project `304560912778` notice
 * and explicit "sign in again" state for expired in-memory GIS tokens).
 */
export function CloudSyncSection() {
  const strings = useStrings();
  const platform = useAppStore((s) => s.runtime.platform.capabilities.platform);
  const settings = useAppStore((s) => s.settings);
  const state = useAppStore((s) => s.cloudSync);

  const updateSettings = useAppStore((s) => s.updateSettings);
  const selectSyncProvider = useAppStore((s) => s.selectSyncProvider);
  const signInDrive = useAppStore((s) => s.signInDrive);
  const cancelDriveSignIn = useAppStore((s) => s.cancelDriveSignIn);
  const signOutDrive = useAppStore((s) => s.signOutDrive);
  const connectWebDav = useAppStore((s) => s.connectWebDav);
  const disconnectWebDav = useAppStore((s) => s.disconnectWebDav);
  const syncNow = useAppStore((s) => s.syncNow);
  const openConflictOverlay = useAppStore((s) => s.openConflictOverlay);

  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [davUrl, setDavUrl] = useState(state.webDavUrl);
  const [davUser, setDavUser] = useState(state.webDavUsername);
  const [davPass, setDavPass] = useState('');
  const [revealPass, setRevealPass] = useState(false);

  const isWeb = platform === 'web';

  return (
    <section className="wa2-settings-section" data-testid="cloud-sync-section">
      <SectionTitle text={strings.syncSectionTitle} />

      <OptionRow label={strings.syncProviderLabel}>
        <Segmented<SyncProviderId>
          testId="sync-provider-segmented"
          selected={state.activeProvider}
          onSelect={(p) => {
            setConfirmSignOut(false);
            setConfirmDisconnect(false);
            selectSyncProvider(p);
          }}
          options={[
            { value: 'google-drive', label: 'Google Drive' },
            { value: 'webdav', label: 'WebDAV' },
          ]}
        />
      </OptionRow>

      {state.activeProvider === 'google-drive' ? (
        <div className="wa2-card wa2-sync-card" data-testid="sync-drive-card">
          {state.driveTokenExpired ? (
            <div className="wa2-token-expired-box" data-testid="drive-token-expired-banner">
              <p className="wa2-status-warn">
                <IconWarning size={15} /> {strings.syncTokenExpiredBanner}
              </p>
              <MenuButton
                title={strings.syncSignInAgainBtn}
                icon={<IconCloudSync size={15} />}
                primary
                compact
                testId="drive-signin-again-btn"
                onClick={() => void signInDrive()}
              />
            </div>
          ) : state.driveSignedIn ? (
            <>
              <p className="wa2-status-ok">
                <IconCheck size={15} /> {strings.syncConnected}
                {state.driveAccountEmail ? ` · ${state.driveAccountEmail}` : ''}
              </p>
              {state.lastSyncedAtMs > 0 && (
                <p className="wa2-muted">{formatShortDate(state.lastSyncedAtMs)}</p>
              )}
              {state.lastSummary && <p className="wa2-muted">{state.lastSummary}</p>}
            </>
          ) : (
            <>
              <p className="wa2-card-title">
                {state.driveSigningIn ? strings.syncSigningIn : strings.syncNotSignedIn}
              </p>
              <p className="wa2-muted">{strings.syncSignInDesc}</p>
            </>
          )}

          {isWeb && (
            <div className="wa2-web-drive-notice" data-testid="web-drive-project-notice">
              <p className="wa2-info-note">{strings.syncWebDriveNotice}</p>
              <div className="wa2-field">
                <label className="wa2-field-label">{strings.syncWebClientIdLabel}</label>
                <input
                  type="text"
                  className="wa2-text-input"
                  value={settings.webGoogleClientId}
                  placeholder="304560912778-xxxx.apps.googleusercontent.com"
                  data-testid="web-google-client-id-input"
                  onChange={(e) =>
                    updateSettings((s) => ({ ...s, webGoogleClientId: e.target.value.trim() }))
                  }
                />
              </div>
            </div>
          )}

          {state.lastError && (
            <p className="wa2-status-err">
              <IconWarning size={14} /> {state.lastError}
            </p>
          )}

          <div className="wa2-btn-row">
            {!state.driveSignedIn && !state.driveTokenExpired && (
              state.driveSigningIn ? (
                <MenuButton title={strings.syncCancelSignInBtn} compact onClick={cancelDriveSignIn} />
              ) : (
                <MenuButton
                  title={strings.syncSignInBtn}
                  icon={<IconCloudSync size={15} />}
                  primary
                  compact
                  testId="drive-signin-btn"
                  onClick={() => void signInDrive()}
                />
              )
            )}

            {state.driveSignedIn && !state.driveTokenExpired && (
              <>
                <MenuButton
                  title={state.isSyncing ? strings.syncSyncingBtn : strings.syncSyncNowBtn}
                  enabled={!state.isSyncing}
                  primary
                  compact
                  testId="drive-sync-now-btn"
                  onClick={() => void syncNow()}
                />
                {state.conflicts.length > 0 && (
                  <MenuButton
                    title={strings.saveConflictResolveBtn}
                    compact
                    onClick={openConflictOverlay}
                  />
                )}
                {!confirmSignOut ? (
                  <MenuButton
                    title={strings.syncSignOutBtn}
                    compact
                    onClick={() => setConfirmSignOut(true)}
                  />
                ) : (
                  <>
                    <MenuButton
                      title={strings.syncConfirmSignOutBtn}
                      compact
                      onClick={() => {
                        setConfirmSignOut(false);
                        signOutDrive();
                      }}
                    />
                    <MenuButton
                      title={strings.commonCancel}
                      compact
                      onClick={() => setConfirmSignOut(false)}
                    />
                  </>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="wa2-card wa2-sync-card" data-testid="sync-webdav-card">
          {state.webDavConnected ? (
            <p className="wa2-status-ok">
              <IconCheck size={15} /> {strings.syncWebDavConnected} · {state.webDavUrl}
            </p>
          ) : (
            <>
              <p className="wa2-card-title">
                {state.webDavTesting ? strings.syncWebDavTesting : strings.syncWebDavNotConnected}
              </p>
              <p className="wa2-muted">{strings.syncWebDavDesc}</p>
            </>
          )}

          {isWeb && <p className="wa2-info-note">{strings.syncWebDavCorsHint}</p>}

          <div className="wa2-field">
            <label className="wa2-field-label">{strings.syncWebDavUrlLabel}</label>
            <input
              type="url"
              className="wa2-text-input"
              value={davUrl}
              placeholder="https://dav.example.com"
              data-testid="webdav-url-input"
              onChange={(e) => setDavUrl(e.target.value)}
            />
            {isDisallowedCleartext(davUrl) && (
              <span className="wa2-status-warn">
                <IconWarning size={13} /> {strings.syncWebDavCleartextWarn}
              </span>
            )}
          </div>

          <div className="wa2-field">
            <label className="wa2-field-label">{strings.syncWebDavUsernameLabel}</label>
            <input
              type="text"
              className="wa2-text-input"
              value={davUser}
              data-testid="webdav-user-input"
              onChange={(e) => setDavUser(e.target.value)}
            />
          </div>

          <div className="wa2-field">
            <label className="wa2-field-label">{strings.syncWebDavPasswordLabel}</label>
            <div className="wa2-input-with-btn">
              <input
                type={revealPass ? 'text' : 'password'}
                className="wa2-text-input"
                value={davPass}
                placeholder={state.hasWebDavPassword ? strings.syncWebDavPasswordSavedHint : ''}
                data-testid="webdav-pass-input"
                onChange={(e) => setDavPass(e.target.value)}
              />
              <button
                type="button"
                className="wa2-input-eye-btn"
                aria-label={revealPass ? strings.aiSecretHide : strings.aiSecretShow}
                onClick={() => setRevealPass((r) => !r)}
              >
                {revealPass ? <IconEyeOff size={16} /> : <IconEye size={16} />}
              </button>
            </div>
          </div>

          {state.lastError && (
            <p className="wa2-status-err">
              <IconWarning size={14} /> {state.lastError}
            </p>
          )}

          <div className="wa2-btn-row">
            {state.webDavConnected && (
              <MenuButton
                title={state.isSyncing ? strings.syncSyncingBtn : strings.syncSyncNowBtn}
                enabled={!state.isSyncing}
                primary
                compact
                onClick={() => void syncNow()}
              />
            )}
            <MenuButton
              title={state.webDavConnected ? strings.syncWebDavTestSaveBtn : strings.syncWebDavConnectBtn}
              enabled={!state.webDavTesting && davUrl.trim().length > 0}
              primary={!state.webDavConnected}
              compact
              testId="webdav-connect-btn"
              onClick={() => {
                void connectWebDav(davUrl, davUser, davPass || null).then((ok) => {
                  if (ok) setDavPass('');
                });
              }}
            />
            {state.webDavConnected &&
              (!confirmDisconnect ? (
                <MenuButton
                  title={strings.syncWebDavDisconnectBtn}
                  compact
                  onClick={() => setConfirmDisconnect(true)}
                />
              ) : (
                <>
                  <MenuButton
                    title={strings.syncWebDavConfirmDisconnectBtn}
                    compact
                    onClick={() => {
                      setConfirmDisconnect(false);
                      disconnectWebDav();
                    }}
                  />
                  <MenuButton
                    title={strings.commonCancel}
                    compact
                    onClick={() => setConfirmDisconnect(false)}
                  />
                </>
              ))}
          </div>
        </div>
      )}

      <OptionRow label={strings.syncAutoLabel}>
        <Segmented<boolean>
          testId="sync-auto-segmented"
          selected={settings.cloudSyncAutoEnabled}
          onSelect={(cloudSyncAutoEnabled) => updateSettings((s) => ({ ...s, cloudSyncAutoEnabled }))}
          options={[
            { value: true, label: strings.commonOn },
            { value: false, label: strings.commonOff },
          ]}
        />
      </OptionRow>
      <p className="wa2-field-hint">{strings.syncAutoDesc}</p>
    </section>
  );
}
