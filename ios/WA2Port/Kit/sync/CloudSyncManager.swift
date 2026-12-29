// Copyright 2026 Google LLC

import Combine
import Foundation
import UIKit

/// Triggers for background Cloud Auto-Sync (Google Drive or WebDAV).
public enum CloudAutoSyncReason: Equatable, Sendable {
  case appLaunch
  case foregroundResume
  case saveMutated
}

/// `@MainActor` coordinator managing dual-provider Cloud Save Sync (Google Drive OAuth + WebDAV),
/// Keychain credentials, isolated per-provider sync baselines, manual "Sync Now", debounced
/// Auto-Sync hooks, and interactive conflict resolution (弹窗二选一).
@MainActor
public final class CloudSyncManager: ObservableObject {
  public static let defaultClientId =
    "304560912778-avj1tcj585kv0sv7o7f282o3mnvhudc2.apps.googleusercontent.com"
  public static let foregroundDebounceSeconds: TimeInterval = 30
  public static let saveMutationDebounceSeconds: TimeInterval = 3

  @Published public private(set) var activeProvider: SyncProvider = .googleDrive

  // Google Drive settings & state
  @Published public var clientId: String {
    didSet {
      let trimmed = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
      secretStore.set(trimmed.isEmpty ? nil : trimmed, forKey: SyncSecretKey.clientId)
    }
  }
  @Published public private(set) var isSignedIn: Bool = false
  @Published public private(set) var accountEmail: String?
  @Published public private(set) var accountName: String?
  @Published public private(set) var isSigningIn: Bool = false

  // WebDAV settings & state
  @Published public var webdavUrl: String = ""
  @Published public var webdavUsername: String = ""
  /// Transient password input buffer; cleared after saving to Keychain and never pre-filled from
  /// Keychain. Check `hasWebDavPassword` to know whether a password is already stored.
  @Published public var webdavPassword: String = ""
  @Published public private(set) var hasWebDavPassword: Bool = false
  @Published public private(set) var isWebDavConnected: Bool = false
  @Published public private(set) var isTestingWebDav: Bool = false

  // Shared sync & conflict state for the currently active provider
  @Published public private(set) var isSyncing: Bool = false
  @Published public private(set) var isResolvingConflict: Bool = false
  @Published public private(set) var lastResult: CloudSyncResult?
  @Published public private(set) var lastSyncedAt: Date?
  @Published public private(set) var lastError: String?

  @Published public private(set) var pendingConflicts: [SyncConflict] = []
  @Published public private(set) var conflictBatchTotal: Int = 0
  @Published public private(set) var conflictBatchCompleted: Int = 0
  @Published public private(set) var conflictError: String?

  public let secretStore: SyncSecretStore
  public let tokenManager: GoogleDriveTokenManager
  public let driveClient: GoogleDriveClient
  public let engine: CloudSyncEngine
  public private(set) var webdavEngine: CloudSyncEngine?
  public let webdavStateFileURL: URL

  /// Called on `@MainActor` right before reading local files for sync (e.g., flush
  /// `WA2SystemData`).
  public var onBeforeSync: (() -> Void)?
  /// Called on `@MainActor` whenever sync or conflict resolution updates local saves or
  /// `system.json`.
  public var onSyncCompleted: ((_ savesChanged: Bool, _ systemChanged: Bool) -> Void)?

  private weak var settingsStore: SettingsStore?
  private let saveStore: SaveStore
  private let systemFileURL: URL
  private let stateFileURL: URL
  private let conflictsBackupDir: URL
  private let authorizer: OAuthBrowserAuthorizer
  private let webdavTransportOverride: DriveHTTPTransport?
  private lazy var defaultWebDavTransport: DriveHTTPTransport = URLSessionDriveTransport(
    session: WebDavClient.makeEphemeralSession())
  private let now: @Sendable () -> Date
  private let saveMutationDebounceSeconds: TimeInterval
  private var lastAutoSyncAt: Date?
  private var activeSyncTask: Task<CloudSyncResult?, Never>?
  private var pendingSaveSyncTask: Task<Void, Never>?
  private var needsFollowUpSync = false

  /// Whether a debounced or follow-up save-mutation auto-sync is currently pending.
  public var hasScheduledSaveSync: Bool {
    pendingSaveSyncTask != nil || needsFollowUpSync
  }

  public init(
    saveStore: SaveStore,
    systemFileURL: URL = AppPaths.systemFile,
    stateFileURL: URL = AppPaths.syncStateFile,
    webdavStateFileURL: URL? = nil,
    conflictsBackupDir: URL = AppPaths.savesConflictsDir,
    settingsStore: SettingsStore? = nil,
    secretStore: SyncSecretStore = KeychainSyncSecretStore(),
    transport: DriveHTTPTransport = URLSessionDriveTransport(),
    webdavTransport: DriveHTTPTransport? = nil,
    authorizer: OAuthBrowserAuthorizer? = nil,
    defaultClientId: String = CloudSyncManager.defaultClientId,
    saveMutationDebounceSeconds: TimeInterval = CloudSyncManager.saveMutationDebounceSeconds,
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.settingsStore = settingsStore
    self.saveStore = saveStore
    self.systemFileURL = systemFileURL
    self.stateFileURL = stateFileURL
    self.webdavStateFileURL =
      webdavStateFileURL
      ?? (stateFileURL == AppPaths.syncStateFile
        ? AppPaths.webdavSyncStateFile
        : stateFileURL.deletingLastPathComponent().appendingPathComponent(
          "sync_state_webdav.json"))
    self.conflictsBackupDir = conflictsBackupDir
    self.secretStore = secretStore
    self.webdavTransportOverride = webdavTransport
    self.authorizer = authorizer ?? ASWebAuthBrowserAuthorizer()
    self.saveMutationDebounceSeconds = saveMutationDebounceSeconds
    self.now = now

    let tokenMgr = GoogleDriveTokenManager(
      secretStore: secretStore, transport: transport, now: now)
    let client = GoogleDriveClient(tokenProvider: tokenMgr, transport: transport)
    let syncEngine = CloudSyncEngine(
      client: client,
      saveStore: saveStore,
      systemFileURL: systemFileURL,
      stateFileURL: stateFileURL,
      conflictsBackupDir: conflictsBackupDir,
      now: now)

    self.tokenManager = tokenMgr
    self.driveClient = client
    self.engine = syncEngine

    // Restore active provider (default Google Drive).
    self.activeProvider = secretStore.loadSyncProvider()

    // Restore Google Drive credentials.
    let creds = secretStore.loadCredentials()
    let trimmedDefault = defaultClientId.trimmingCharacters(in: .whitespacesAndNewlines)
    if creds.clientId.isEmpty && !trimmedDefault.isEmpty {
      self.clientId = trimmedDefault
      secretStore.set(trimmedDefault, forKey: SyncSecretKey.clientId)
    } else {
      self.clientId = creds.clientId
    }
    self.isSignedIn = creds.isSignedIn
    self.accountEmail = creds.accountEmail
    self.accountName = creds.accountName

    // Restore WebDAV credentials from Keychain (keep plaintext password out of @Published state).
    let davCreds = secretStore.loadWebDavCredentials()
    self.webdavUrl = davCreds.serverUrl
    self.webdavUsername = davCreds.username
    self.webdavPassword = ""
    self.hasWebDavPassword = !davCreds.password.isEmpty
    if davCreds.isConnected,
      let normalizedUrl = WebDavClient.normalizeBaseUrl(davCreds.serverUrl),
      let davClient = try? WebDavClient(
        baseUrl: normalizedUrl,
        username: davCreds.username,
        password: davCreds.password,
        transport: webdavTransport
          ?? URLSessionDriveTransport(
            session: WebDavClient.makeEphemeralSession()),
        initialETagTrust: secretStore.loadWebDavETagTrust(forServerUrl: normalizedUrl),
        onETagTrustChanged: { [secretStore] trust in
          secretStore.saveWebDavETagTrust(trust, forServerUrl: normalizedUrl)
        },
        now: now)
    {
      self.webdavUrl = normalizedUrl
      self.isWebDavConnected = true
      let scopeKey = WebDavClient.baselineScopeKey(
        baseUrl: normalizedUrl, username: davCreds.username)
      self.webdavEngine = CloudSyncEngine(
        client: davClient,
        saveStore: saveStore,
        systemFileURL: systemFileURL,
        stateFileURL: self.webdavStateFileURL,
        conflictsBackupDir: conflictsBackupDir,
        serverIdentifier: scopeKey,
        now: now)
    } else {
      self.isWebDavConnected = false
      self.webdavEngine = nil
    }

    reloadLastSyncedAt()
  }

  public var activeEngine: CloudSyncEngine? {
    activeProvider == .googleDrive ? engine : webdavEngine
  }

  /// Whether the currently selected sync provider is authenticated and ready to sync.
  public var isConnected: Bool {
    activeProvider == .googleDrive ? isSignedIn : isWebDavConnected
  }

  public var redirectURI: String {
    GoogleDriveOAuthPKCE.redirectURI(clientId: clientId)
  }

  public var canSignIn: Bool {
    !clientId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !isSigningIn
  }

  public var canConnectWebDav: Bool {
    !webdavUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !isTestingWebDav
      && !isSyncing
  }

  public var isCustomClientId: Bool {
    clientId.trimmingCharacters(in: .whitespacesAndNewlines) != Self.defaultClientId
  }

  public var currentConflict: SyncConflict? {
    pendingConflicts.first
  }

  public var conflictProgressText: String {
    let total = max(conflictBatchTotal, pendingConflicts.count)
    guard total > 0 else { return "0 / 0" }
    let current = min(conflictBatchCompleted + 1, total)
    return "\(current) / \(total)"
  }

  public var accountDisplayLabel: String {
    if let email = accountEmail, !email.isEmpty {
      if let name = accountName, !name.isEmpty, name != email {
        return "\(name) (\(email))"
      }
      return email
    }
    if let name = accountName, !name.isEmpty {
      return name
    }
    return L10n.tr(.syncBadgeConnected)
  }

  public var webdavDisplayLabel: String {
    let trimmedUrl = webdavUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    let hostDisplay: String = {
      if let comps = URLComponents(string: trimmedUrl), let host = comps.host, !host.isEmpty {
        let path = comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if path.isEmpty { return host }
        return "\(host)/\(path)"
      }
      return trimmedUrl
    }()
    let user = webdavUsername.trimmingCharacters(in: .whitespacesAndNewlines)
    if !user.isEmpty && !hostDisplay.isEmpty {
      return "\(user) @ \(hostDisplay)"
    }
    return hostDisplay.isEmpty ? L10n.tr(.syncBadgeConnected) : hostDisplay
  }

  public var autoSyncEnabled: Bool {
    settingsStore?.settings.cloudAutoSync ?? true
  }

  public func resetClientIdToDefault() {
    clientId = Self.defaultClientId
  }

  private func resolvedWebDavTransport() -> DriveHTTPTransport {
    webdavTransportOverride ?? defaultWebDavTransport
  }

  private func reloadLastSyncedAt() {
    let url = activeProvider == .googleDrive ? stateFileURL : webdavStateFileURL
    guard let data = try? Data(contentsOf: url),
      let baseline = try? JSONDecoder().decode(SyncBaselineState.self, from: data)
    else {
      lastSyncedAt = nil
      return
    }
    if activeProvider == .webdav,
      let normalized = WebDavClient.normalizeBaseUrl(webdavUrl)
    {
      let expectedScope = WebDavClient.baselineScopeKey(
        baseUrl: normalized, username: webdavUsername)
      if baseline.serverUrl != expectedScope {
        lastSyncedAt = nil
        return
      }
    }
    if let ms = baseline.lastSyncedAtMs, ms > 0 {
      lastSyncedAt = Date(timeIntervalSince1970: Double(ms) / 1000.0)
    } else {
      lastSyncedAt = nil
    }
  }

  // MARK: - Provider Switching

  /// Switches the active sync provider while preserving both Google Drive tokens and WebDAV
  /// Keychain credentials, and isolating per-provider baselines.
  public func selectProvider(_ provider: SyncProvider) {
    guard provider != activeProvider else { return }

    // Fence and cancel any in-flight sync from the previous provider.
    activeEngine?.sessionFence.advance()
    needsFollowUpSync = false
    pendingSaveSyncTask?.cancel()
    pendingSaveSyncTask = nil
    activeSyncTask?.cancel()
    activeSyncTask = nil
    let previousEngine = activeEngine
    if let previousEngine {
      Task {
        await previousEngine.cancelActiveSync()
      }
    }

    isSyncing = false
    isResolvingConflict = false
    pendingConflicts = []
    conflictBatchTotal = 0
    conflictBatchCompleted = 0
    conflictError = nil
    lastResult = nil
    lastError = nil

    activeProvider = provider
    secretStore.saveSyncProvider(provider)
    reloadLastSyncedAt()
  }

  // MARK: - Google Drive Sign-In / Sign-Out

  /// Launches the Google OAuth 2.0 PKCE browser sign-in flow (`drive.file` scope) and fetches
  /// account profile metadata via `drive/v3/about`.
  public func signIn() async {
    let trimmedId = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedId.isEmpty else {
      lastError = GoogleDriveSyncError.missingClientId.localizedDescription
      return
    }
    guard !isSigningIn else { return }

    isSigningIn = true
    lastError = nil
    defer { isSigningIn = false }

    do {
      let pkce = GoogleDriveOAuthPKCE()
      let authURL = try pkce.authorizationURL(clientId: trimmedId)
      let scheme = GoogleDriveOAuthPKCE.callbackScheme(clientId: trimmedId)
      let callbackURL = try await authorizer.authorize(url: authURL, callbackScheme: scheme)
      let code = try pkce.extractCode(fromRedirectURL: callbackURL)

      var creds = try await tokenManager.exchangeCode(code, pkce: pkce, clientId: trimmedId)
      if let user = try? await driveClient.fetchAbout() {
        creds.accountEmail = user.emailAddress
        creds.accountName = user.displayName
        secretStore.saveCredentials(creds)
      }

      isSignedIn = creds.isSignedIn
      accountEmail = creds.accountEmail
      accountName = creds.accountName

      if activeProvider == .googleDrive && isSignedIn && autoSyncEnabled {
        _ = await syncNow()
      }
    } catch let err as GoogleDriveSyncError where err == .cancelled {
      lastError = nil
    } catch {
      lastError = error.localizedDescription
    }
  }

  /// Signs out of Google Drive, advances the Drive session fence synchronously, cancels active
  /// Drive sync/refresh tasks, clears Drive tokens (preserving `clientId` and all WebDAV
  /// credentials), and removes `sync_state.json`.
  public func signOut() {
    engine.sessionFence.advance()
    if activeProvider == .googleDrive {
      needsFollowUpSync = false
      pendingSaveSyncTask?.cancel()
      pendingSaveSyncTask = nil
      activeSyncTask?.cancel()
      activeSyncTask = nil
      isSyncing = false
      isResolvingConflict = false
      pendingConflicts = []
      conflictBatchTotal = 0
      conflictBatchCompleted = 0
      conflictError = nil
      lastResult = nil
      lastSyncedAt = nil
      lastError = nil
    }
    secretStore.clearSessionTokens()
    try? FileManager.default.removeItem(at: stateFileURL)
    let tokenMgr = tokenManager
    let syncEngine = engine
    Task {
      await tokenMgr.cancelInFlightRefresh()
      await syncEngine.cancelActiveSync()
      await syncEngine.clearBaselineState()
    }
    isSignedIn = false
    accountEmail = nil
    accountName = nil
  }

  // MARK: - WebDAV Connect / Disconnect

  /// Tests the configured WebDAV server (`PROPFIND Depth: 0`), saves credentials to Keychain on
  /// success, resets `sync_state_webdav.json` if the server URL changed, and optionally triggers an
  /// initial sync when Auto-Sync is enabled.
  @discardableResult
  public func connectWebDav() async -> Bool {
    guard !isTestingWebDav else { return false }
    guard let normalizedUrl = WebDavClient.normalizeBaseUrl(webdavUrl) else {
      lastError = WebDavError.invalidURL(webdavUrl).localizedDescription
      return false
    }

    let trimmedUser = webdavUsername.trimmingCharacters(in: .whitespacesAndNewlines)
    let storedCreds = secretStore.loadWebDavCredentials()
    let sameStoredTarget =
      !storedCreds.serverUrl.isEmpty && storedCreds.serverUrl == normalizedUrl
      && storedCreds.username == trimmedUser
    let effectivePassword =
      (webdavPassword.isEmpty && hasWebDavPassword && sameStoredTarget)
      ? storedCreds.password : webdavPassword

    isTestingWebDav = true
    lastError = nil
    defer { isTestingWebDav = false }

    do {
      let client = try WebDavClient(
        baseUrl: normalizedUrl,
        username: trimmedUser,
        password: effectivePassword,
        transport: resolvedWebDavTransport(),
        initialETagTrust: secretStore.loadWebDavETagTrust(forServerUrl: normalizedUrl),
        onETagTrustChanged: { [secretStore] trust in
          secretStore.saveWebDavETagTrust(trust, forServerUrl: normalizedUrl)
        },
        now: now)
      try await client.testConnection()

      let newScope = WebDavClient.baselineScopeKey(baseUrl: normalizedUrl, username: trimmedUser)
      let previousScope =
        storedCreds.serverUrl.isEmpty
        ? ""
        : WebDavClient.baselineScopeKey(
          baseUrl: storedCreds.serverUrl, username: storedCreds.username)
      let scopeChanged = !previousScope.isEmpty && previousScope != newScope

      // Fence and drain any previous WebDAV engine sync before modifying baseline state.
      if let oldEngine = webdavEngine {
        oldEngine.sessionFence.advance()
        if activeProvider == .webdav {
          pendingSaveSyncTask?.cancel()
          pendingSaveSyncTask = nil
          activeSyncTask?.cancel()
          activeSyncTask = nil
          isSyncing = false
        }
        await oldEngine.cancelActiveSync()
      }

      if scopeChanged {
        try? FileManager.default.removeItem(at: webdavStateFileURL)
      } else if let data = try? Data(contentsOf: webdavStateFileURL),
        let existing = try? JSONDecoder().decode(SyncBaselineState.self, from: data),
        existing.serverUrl != newScope
      {
        try? FileManager.default.removeItem(at: webdavStateFileURL)
      }

      secretStore.saveWebDavCredentials(
        WebDavCredentials(
          serverUrl: normalizedUrl,
          username: trimmedUser,
          password: effectivePassword,
          isConnected: true))

      webdavUrl = normalizedUrl
      webdavUsername = trimmedUser
      webdavPassword = ""
      hasWebDavPassword = !effectivePassword.isEmpty
      webdavEngine = CloudSyncEngine(
        client: client,
        saveStore: saveStore,
        systemFileURL: systemFileURL,
        stateFileURL: webdavStateFileURL,
        conflictsBackupDir: conflictsBackupDir,
        serverIdentifier: newScope,
        now: now)
      isWebDavConnected = true
      lastError = nil
      if activeProvider == .webdav {
        reloadLastSyncedAt()
      }

      if activeProvider == .webdav && autoSyncEnabled {
        _ = await syncNow()
      }
      return true
    } catch {
      lastError = error.localizedDescription
      return false
    }
  }

  /// Disconnects WebDAV, advances its session fence, clears password & connected flag in Keychain
  /// (leaving Google Drive tokens and `sync_state.json` untouched), and deletes
  /// `sync_state_webdav.json`.
  public func disconnectWebDav() {
    let oldEngine = webdavEngine
    oldEngine?.sessionFence.advance()
    if activeProvider == .webdav {
      needsFollowUpSync = false
      pendingSaveSyncTask?.cancel()
      pendingSaveSyncTask = nil
      activeSyncTask?.cancel()
      activeSyncTask = nil
      isSyncing = false
      isResolvingConflict = false
      pendingConflicts = []
      conflictBatchTotal = 0
      conflictBatchCompleted = 0
      conflictError = nil
      lastResult = nil
      lastSyncedAt = nil
      lastError = nil
    }
    secretStore.clearWebDavSession()
    webdavPassword = ""
    hasWebDavPassword = false
    try? FileManager.default.removeItem(at: webdavStateFileURL)
    if let oldEngine {
      Task {
        await oldEngine.cancelActiveSync()
        await oldEngine.clearBaselineState()
      }
    }
    webdavEngine = nil
    isWebDavConnected = false
  }

  // MARK: - Sync & Conflict Resolution

  /// Performs a single-flight sync now against the active provider. Concurrent callers coalesce
  /// onto the active task.
  @discardableResult
  public func syncNow() async -> CloudSyncResult? {
    if let existing = activeSyncTask {
      return await existing.value
    }
    guard isConnected, let targetEngine = activeEngine else {
      lastError =
        activeProvider == .googleDrive
        ? GoogleDriveSyncError.notSignedIn.localizedDescription
        : WebDavError.notConfigured.localizedDescription
      return nil
    }

    let startProvider = activeProvider
    let startGen = targetEngine.sessionFence.current
    isSyncing = true
    lastError = nil
    VibeDiagnosticLog.shared.log("SYNC", "start provider=\(startProvider.rawValue)")
    saveStore.flushPendingAutoSave(suppressMutationNotification: true)
    onBeforeSync?()
    pendingSaveSyncTask?.cancel()
    pendingSaveSyncTask = nil

    let task = Task<CloudSyncResult?, Never> { [targetEngine] in
      do {
        let syncResult = try await targetEngine.sync()
        guard targetEngine.sessionFence.current == startGen, self.activeProvider == startProvider
        else { return nil }
        VibeDiagnosticLog.shared.log(
          "SYNC",
          "done provider=\(startProvider.rawValue) conflicts=\(syncResult.conflicts.count) errors=\(syncResult.errors.count)"
        )
        self.lastResult = syncResult
        self.lastSyncedAt = syncResult.completedAt
        if !syncResult.errors.isEmpty {
          self.lastError = syncResult.errors.joined(separator: "\n")
        }
        if !syncResult.conflicts.isEmpty {
          self.pendingConflicts = syncResult.conflicts
          self.conflictBatchTotal = syncResult.conflicts.count
          self.conflictBatchCompleted = 0
          self.conflictError = nil
        } else {
          self.pendingConflicts = []
          self.conflictBatchTotal = 0
          self.conflictBatchCompleted = 0
          self.conflictError = nil
        }
        self.onSyncCompleted?(syncResult.savesUpdatedLocally, syncResult.systemUpdatedLocally)
        return syncResult
      } catch is CancellationError {
        return nil
      } catch {
        VibeDiagnosticLog.shared.log(
          "SYNC", "error provider=\(startProvider.rawValue) err=\(error.localizedDescription)")
        if targetEngine.sessionFence.current == startGen && self.activeProvider == startProvider {
          self.lastError = error.localizedDescription
        }
        return nil
      }
    }

    activeSyncTask = task
    let result = await task.value
    if activeSyncTask == task {
      activeSyncTask = nil
    }
    if activeProvider == startProvider {
      isSyncing = false
    }

    if needsFollowUpSync && targetEngine.sessionFence.current == startGen
      && activeProvider == startProvider && isConnected && autoSyncEnabled
      && pendingConflicts.isEmpty
    {
      needsFollowUpSync = false
      triggerAutoSync(reason: .saveMutated)
    }
    return result
  }

  /// Resolves one conflict immediately (`keepLocal` or `useCloud`), updates the active provider's
  /// baseline state file, notifies `onSyncCompleted`, and advances to the next pending conflict.
  @discardableResult
  public func resolveConflict(_ conflict: SyncConflict, choice: SyncConflictChoice) async -> Bool {
    guard !isResolvingConflict, let targetEngine = activeEngine else { return false }
    let startProvider = activeProvider
    let startGen = targetEngine.sessionFence.current
    isResolvingConflict = true
    conflictError = nil
    defer { isResolvingConflict = false }

    do {
      let outcome = try await targetEngine.resolveConflict(conflict, choice: choice)
      guard targetEngine.sessionFence.current == startGen, activeProvider == startProvider else {
        return false
      }
      pendingConflicts.removeAll { $0.id == conflict.id }
      conflictBatchCompleted += 1
      if pendingConflicts.isEmpty {
        conflictBatchTotal = 0
        conflictBatchCompleted = 0
      }
      lastSyncedAt = now()
      onSyncCompleted?(outcome.savesUpdatedLocally, outcome.systemUpdatedLocally)
      return true
    } catch {
      if targetEngine.sessionFence.current == startGen && activeProvider == startProvider {
        conflictError = error.localizedDescription
        lastError = error.localizedDescription
      }
      return false
    }
  }

  /// Resolves every remaining pending conflict with the same `choice`. Stops on first error.
  public func resolveAllConflicts(choice: SyncConflictChoice) async {
    guard !isResolvingConflict else { return }
    let snapshot = pendingConflicts
    for conflict in snapshot {
      let ok = await resolveConflict(conflict, choice: choice)
      if !ok { break }
    }
  }

  /// Defers a single conflict without modifying local, remote, or baseline.
  public func skipConflict(_ conflict: SyncConflict) {
    pendingConflicts.removeAll { $0.id == conflict.id }
    conflictBatchCompleted += 1
    if pendingConflicts.isEmpty {
      conflictBatchTotal = 0
      conflictBatchCompleted = 0
      conflictError = nil
    }
  }

  /// Defers all remaining conflicts ("稍后处理") without modifying local, remote, or baseline.
  public func skipAllConflicts() {
    pendingConflicts = []
    conflictBatchTotal = 0
    conflictBatchCompleted = 0
    conflictError = nil
  }

  /// Non-blocking debounced background Auto-Sync hook for launch, foreground resume, and save
  /// mutations.
  public func triggerAutoSync(reason: CloudAutoSyncReason) {
    guard isConnected, autoSyncEnabled else { return }
    // Do not auto-sync on top of unresolved user conflicts.
    guard pendingConflicts.isEmpty else { return }

    let current = now()
    switch reason {
    case .appLaunch:
      lastAutoSyncAt = current
      Task { [weak self] in
        _ = await self?.syncNow()
      }

    case .foregroundResume:
      if let last = lastAutoSyncAt,
        current.timeIntervalSince(last) < Self.foregroundDebounceSeconds
      {
        return
      }
      lastAutoSyncAt = current
      Task { [weak self] in
        _ = await self?.syncNow()
      }

    case .saveMutated:
      if isSyncing || activeSyncTask != nil {
        needsFollowUpSync = true
        return
      }
      pendingSaveSyncTask?.cancel()
      let delayNs = UInt64(max(0, saveMutationDebounceSeconds) * 1_000_000_000)
      pendingSaveSyncTask = Task { [weak self] in
        try? await Task.sleep(nanoseconds: delayNs)
        guard !Task.isCancelled, let self else { return }
        self.pendingSaveSyncTask = nil
        guard self.isConnected, self.autoSyncEnabled, self.pendingConflicts.isEmpty else { return }
        if self.isSyncing || self.activeSyncTask != nil {
          self.needsFollowUpSync = true
          return
        }
        self.lastAutoSyncAt = self.now()
        _ = await self.syncNow()
      }
    }
  }
}
