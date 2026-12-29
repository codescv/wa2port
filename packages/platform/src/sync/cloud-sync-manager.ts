import type { PlatformServices } from '../contracts.js';
import { CANONICAL_SECRET_KEYS } from '../legacy-migration.js';
import { redactSecrets } from '../log-redactor.js';
import { CloudSyncEngine } from './cloud-sync-engine.js';
import { GoogleDriveClient } from './google-drive-client.js';
import {
  NativeGoogleOAuthManager,
  WebGisOAuthManager,
  type DriveTokenProvider,
  type GisOAuth2Namespace,
} from './oauth-manager.js';
import {
  CLOUD_SYNC_SCHEMA,
  EMPTY_STORED_WEBDAV,
  GDriveAuthError,
  type ConflictChoice,
  type DriveApi,
  type StoredWebDavCredentials,
  type SyncConflict,
  type SyncProvider,
  type SyncResult,
  type SyncUiState,
} from './sync-models.js';
import { WebDavDriveClient } from './webdav-client.js';

export class CloudSyncManager {
  private readonly platform: PlatformServices;
  private readonly getWebClientId: () => string;
  private readonly nativeOAuth: NativeGoogleOAuthManager | null;
  private readonly webGis: WebGisOAuthManager | null;
  private state: SyncUiState;
  private readonly listeners = new Set<(state: SyncUiState) => void>();

  constructor(opts: {
    platform: PlatformServices;
    getWebClientId?: () => string;
    resolveWebGis?: () => Promise<GisOAuth2Namespace>;
    nowMs?: () => number;
  }) {
    this.platform = opts.platform;
    this.getWebClientId =
      opts.getWebClientId ?? (() => this.platform.capabilities.defaultGoogleClientId);

    if (this.platform.capabilities.platform === 'web') {
      this.nativeOAuth = null;
      this.webGis = new WebGisOAuthManager({
        getClientId: this.getWebClientId,
        ...(opts.resolveWebGis ? { resolveGis: opts.resolveWebGis } : {}),
        ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
      });
      this.webGis.onStatusChange((status) => {
        this.patchState({
          isSignedIn: status === 'signed-in',
          needsSignIn: status === 'needs-signin',
        });
      });
    } else {
      this.webGis = null;
      this.nativeOAuth = new NativeGoogleOAuthManager({
        storage: this.platform,
        http: this.platform.http,
        defaultClientId: this.platform.capabilities.defaultGoogleClientId,
        ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
      });
    }

    this.state = {
      activeProvider: 'GOOGLE_DRIVE',
      isSignedIn: false,
      needsSignIn: false,
      accountEmail: '',
      accountName: '',
      clientId: this.platform.capabilities.defaultGoogleClientId,
      isSigningIn: false,
      webDavUrl: '',
      webDavUsername: '',
      hasWebDavPassword: false,
      isWebDavConnected: false,
      isTestingWebDav: false,
      isSyncing: false,
      isResolvingConflict: false,
      progressMessage: null,
      lastResult: null,
      lastSyncedAtMs: 0,
      lastError: null,
      pendingConflicts: [],
    };
  }

  getState(): SyncUiState {
    return this.state;
  }

  subscribe(cb: (state: SyncUiState) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async initialize(): Promise<SyncUiState> {
    const webDav = await this.loadWebDavCredentials();
    if (this.nativeOAuth) {
      const oauth = await this.nativeOAuth.loadCredentials();
      this.patchState({
        activeProvider: oauth.activeProvider,
        isSignedIn: Boolean(oauth.refreshToken || oauth.accessToken),
        needsSignIn: false,
        accountEmail: oauth.accountEmail,
        accountName: oauth.accountName,
        clientId: oauth.clientId || this.platform.capabilities.defaultGoogleClientId,
        webDavUrl: webDav.serverUrl || oauth.webDav.serverUrl,
        webDavUsername: webDav.username || oauth.webDav.username,
        hasWebDavPassword: Boolean(webDav.password || oauth.webDav.password),
        isWebDavConnected: Boolean(
          (webDav.connected && webDav.serverUrl) || (oauth.webDav.connected && oauth.webDav.serverUrl),
        ),
      });
    } else {
      this.patchState({
        activeProvider: webDav.connected && webDav.serverUrl ? 'WEBDAV' : 'GOOGLE_DRIVE',
        isSignedIn: this.webGis?.hasValidInMemoryToken() ?? false,
        needsSignIn: this.webGis?.getStatus() === 'needs-signin',
        clientId: this.getWebClientId(),
        webDavUrl: webDav.serverUrl,
        webDavUsername: webDav.username,
        hasWebDavPassword: Boolean(webDav.password),
        isWebDavConnected: Boolean(webDav.connected && webDav.serverUrl),
      });
    }
    return this.state;
  }

  async setActiveProvider(provider: SyncProvider): Promise<void> {
    this.patchState({ activeProvider: provider, lastError: null });
    if (this.nativeOAuth) {
      const creds = await this.nativeOAuth.loadCredentials();
      await this.nativeOAuth.saveCredentials({ ...creds, activeProvider: provider });
    }
  }

  async signInGoogleDrive(clientIdOverride?: string): Promise<void> {
    this.patchState({ isSigningIn: true, lastError: null });
    try {
      if (this.nativeOAuth) {
        const creds = await this.nativeOAuth.signIn(clientIdOverride);
        this.patchState({
          isSigningIn: false,
          isSignedIn: Boolean(creds.accessToken || creds.refreshToken),
          needsSignIn: false,
          accountEmail: creds.accountEmail,
          accountName: creds.accountName,
          clientId: creds.clientId,
        });
      } else if (this.webGis) {
        await this.webGis.signInInteractive();
        this.patchState({
          isSigningIn: false,
          isSignedIn: true,
          needsSignIn: false,
          clientId: this.getWebClientId(),
        });
      }
    } catch (e) {
      this.patchState({
        isSigningIn: false,
        lastError: redactSecrets(e instanceof Error ? e.message : String(e)),
      });
      throw e;
    }
  }

  async signOutGoogleDrive(): Promise<void> {
    if (this.nativeOAuth) await this.nativeOAuth.signOut();
    if (this.webGis) await this.webGis.signOut();
    this.patchState({
      isSignedIn: false,
      needsSignIn: false,
      accountEmail: '',
      accountName: '',
      pendingConflicts: [],
    });
  }

  async connectWebDav(serverUrl: string, username: string, password: string): Promise<void> {
    this.patchState({ isTestingWebDav: true, lastError: null });
    try {
      const client = new WebDavDriveClient({
        baseUrl: serverUrl,
        username,
        password,
        http: this.platform.http,
      });
      await client.testConnection();
      const stored: StoredWebDavCredentials = {
        serverUrl: client.normalizedBaseUrl,
        username,
        password,
        connected: true,
      };
      await this.saveWebDavCredentials(stored);
      this.patchState({
        isTestingWebDav: false,
        webDavUrl: stored.serverUrl,
        webDavUsername: stored.username,
        hasWebDavPassword: Boolean(stored.password),
        isWebDavConnected: true,
      });
    } catch (e) {
      this.patchState({
        isTestingWebDav: false,
        lastError: redactSecrets(e instanceof Error ? e.message : String(e)),
      });
      throw e;
    }
  }

  async disconnectWebDav(): Promise<void> {
    const cur = await this.loadWebDavCredentials();
    await this.saveWebDavCredentials({ ...cur, password: '', connected: false });
    this.patchState({
      hasWebDavPassword: false,
      isWebDavConnected: false,
      pendingConflicts: [],
    });
  }

  canAutoSync(): boolean {
    if (this.state.activeProvider === 'WEBDAV') return this.state.isWebDavConnected;
    if (this.webGis) return this.webGis.hasValidInMemoryToken();
    return this.state.isSignedIn;
  }

  async syncNow(): Promise<SyncResult> {
    this.patchState({ isSyncing: true, progressMessage: 'Starting sync...', lastError: null });
    try {
      const engine = await this.createActiveEngine();
      const result = await engine.syncAll((msg) => this.patchState({ progressMessage: msg }));
      this.patchState({
        isSyncing: false,
        progressMessage: null,
        lastResult: result,
        lastSyncedAtMs: result.syncedAtMs,
        pendingConflicts: result.pendingConflicts,
        lastError: result.errors[0] ?? null,
      });
      return result;
    } catch (e) {
      const needsSignIn = e instanceof GDriveAuthError && e.needsInteraction;
      this.patchState({
        isSyncing: false,
        progressMessage: null,
        needsSignIn: needsSignIn || this.state.needsSignIn,
        isSignedIn: needsSignIn && this.webGis ? false : this.state.isSignedIn,
        lastError: redactSecrets(e instanceof Error ? e.message : String(e)),
      });
      throw e;
    }
  }

  async resolveConflict(conflict: SyncConflict, choice: ConflictChoice): Promise<void> {
    this.patchState({ isResolvingConflict: true, lastError: null });
    try {
      const engine = await this.createActiveEngine();
      await engine.resolveConflict(conflict, choice);
      this.patchState({
        isResolvingConflict: false,
        pendingConflicts: this.state.pendingConflicts.filter(
          (c) => c.relativePath !== conflict.relativePath,
        ),
      });
    } catch (e) {
      this.patchState({
        isResolvingConflict: false,
        lastError: redactSecrets(e instanceof Error ? e.message : String(e)),
      });
      throw e;
    }
  }

  private async createActiveEngine(): Promise<CloudSyncEngine> {
    if (this.state.activeProvider === 'WEBDAV') {
      const wd = await this.loadWebDavCredentials();
      if (!wd.connected || !wd.serverUrl) {
        throw new Error('WebDAV is not connected');
      }
      const api: DriveApi = new WebDavDriveClient({
        baseUrl: wd.serverUrl,
        username: wd.username,
        password: wd.password,
        http: this.platform.http,
      });
      return new CloudSyncEngine({
        driveApi: api,
        platform: this.platform,
        baselineFileName: CLOUD_SYNC_SCHEMA.WEBDAV_SYNC_STATE_FILE_NAME,
        expectedServerUrl: wd.serverUrl,
        expectedUsername: wd.username,
      });
    }

    const tokenProvider: DriveTokenProvider = this.nativeOAuth ?? this.webGis!;
    const drive = new GoogleDriveClient({
      http: this.platform.http,
      tokenProvider,
    });
    return new CloudSyncEngine({
      driveApi: drive,
      platform: this.platform,
      baselineFileName: CLOUD_SYNC_SCHEMA.SYNC_STATE_FILE_NAME,
    });
  }

  private async loadWebDavCredentials(): Promise<StoredWebDavCredentials> {
    const raw = await this.platform.secureGet(CANONICAL_SECRET_KEYS.syncWebDavCredentialsJson);
    if (!raw) return EMPTY_STORED_WEBDAV;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredWebDavCredentials>;
      return { ...EMPTY_STORED_WEBDAV, ...parsed };
    } catch {
      return EMPTY_STORED_WEBDAV;
    }
  }

  private async saveWebDavCredentials(creds: StoredWebDavCredentials): Promise<void> {
    await this.platform.secureSet(
      CANONICAL_SECRET_KEYS.syncWebDavCredentialsJson,
      JSON.stringify(creds),
    );
    if (this.nativeOAuth) {
      const oauth = await this.nativeOAuth.loadCredentials();
      await this.nativeOAuth.saveCredentials({ ...oauth, webDav: creds });
    }
  }

  private patchState(patch: Partial<SyncUiState>): void {
    this.state = { ...this.state, ...patch };
    for (const cb of this.listeners) cb(this.state);
  }
}
