// Copyright 2026 Google LLC

import Foundation
import Security

/// Persisted Google Drive OAuth credentials and signed-in account profile.
public struct SyncCredentials: Codable, Equatable, Sendable {
  public var clientId: String
  public var clientSecret: String
  public var accessToken: String
  public var refreshToken: String
  public var expiresAtMs: Int64
  public var accountEmail: String?
  public var accountName: String?

  public init(
    clientId: String = "",
    clientSecret: String = "",
    accessToken: String = "",
    refreshToken: String = "",
    expiresAtMs: Int64 = 0,
    accountEmail: String? = nil,
    accountName: String? = nil
  ) {
    self.clientId = clientId
    self.clientSecret = clientSecret
    self.accessToken = accessToken
    self.refreshToken = refreshToken
    self.expiresAtMs = expiresAtMs
    self.accountEmail = accountEmail
    self.accountName = accountName
  }

  public var isSignedIn: Bool {
    !accessToken.isEmpty || !refreshToken.isEmpty
  }

  public var canRefresh: Bool {
    !refreshToken.isEmpty && !clientId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
}

/// Active cloud save sync backend. Defaults to `.googleDrive` for backwards compatibility.
public enum SyncProvider: String, Codable, CaseIterable, Identifiable, Sendable {
  case googleDrive
  case webdav

  public var id: String { rawValue }
}

/// Persisted WebDAV server configuration & credentials stored in `SyncSecretStore` (Keychain).
public struct WebDavCredentials: Codable, Equatable, Sendable {
  public var serverUrl: String
  public var username: String
  public var password: String
  public var isConnected: Bool

  public init(
    serverUrl: String = "",
    username: String = "",
    password: String = "",
    isConnected: Bool = false
  ) {
    self.serverUrl = serverUrl
    self.username = username
    self.password = password
    self.isConnected = isConnected
  }
}

/// Key names stored in `SyncSecretStore`.
public enum SyncSecretKey {
  public static let clientId = "clientId"
  public static let clientSecret = "clientSecret"
  public static let accessToken = "accessToken"
  public static let refreshToken = "refreshToken"
  public static let expiresAtMs = "expiresAtMs"
  public static let accountEmail = "accountEmail"
  public static let accountName = "accountName"

  public static let syncProvider = "syncProvider"
  public static let webdavUrl = "webdavUrl"
  public static let webdavUsername = "webdavUsername"
  public static let webdavPassword = "webdavPassword"
  public static let webdavConnected = "webdavConnected"
  public static let webdavETagTrustScope = "webdavETagTrustScope"
  public static let webdavETagTrustValue = "webdavETagTrustValue"

  public static let allKeys: [String] = [
    clientId, clientSecret, accessToken, refreshToken, expiresAtMs, accountEmail, accountName,
    syncProvider, webdavUrl, webdavUsername, webdavPassword, webdavConnected,
    webdavETagTrustScope, webdavETagTrustValue,
  ]
}

/// Abstract secret storage backing Google Drive OAuth credentials. Production uses
/// `KeychainSyncSecretStore`; XCTests inject `InMemorySyncSecretStore`.
public protocol SyncSecretStore: Sendable {
  func string(forKey key: String) -> String?
  func set(_ value: String?, forKey key: String)
  func removeAll()
}

extension SyncSecretStore {
  public func loadCredentials() -> SyncCredentials {
    let expiresAtMs = Int64(string(forKey: SyncSecretKey.expiresAtMs) ?? "") ?? 0
    let email = string(forKey: SyncSecretKey.accountEmail).flatMap { $0.isEmpty ? nil : $0 }
    let name = string(forKey: SyncSecretKey.accountName).flatMap { $0.isEmpty ? nil : $0 }
    return SyncCredentials(
      clientId: string(forKey: SyncSecretKey.clientId) ?? "",
      clientSecret: string(forKey: SyncSecretKey.clientSecret) ?? "",
      accessToken: string(forKey: SyncSecretKey.accessToken) ?? "",
      refreshToken: string(forKey: SyncSecretKey.refreshToken) ?? "",
      expiresAtMs: expiresAtMs,
      accountEmail: email,
      accountName: name
    )
  }

  public func saveCredentials(_ creds: SyncCredentials) {
    set(creds.clientId, forKey: SyncSecretKey.clientId)
    set(creds.clientSecret, forKey: SyncSecretKey.clientSecret)
    set(creds.accessToken, forKey: SyncSecretKey.accessToken)
    set(creds.refreshToken, forKey: SyncSecretKey.refreshToken)
    set(creds.expiresAtMs > 0 ? String(creds.expiresAtMs) : nil, forKey: SyncSecretKey.expiresAtMs)
    set(creds.accountEmail, forKey: SyncSecretKey.accountEmail)
    set(creds.accountName, forKey: SyncSecretKey.accountName)
  }

  /// Clears tokens and signed-in account metadata while preserving the configured OAuth Client ID
  /// and any saved WebDAV credentials.
  public func clearSessionTokens() {
    set(nil, forKey: SyncSecretKey.accessToken)
    set(nil, forKey: SyncSecretKey.refreshToken)
    set(nil, forKey: SyncSecretKey.expiresAtMs)
    set(nil, forKey: SyncSecretKey.accountEmail)
    set(nil, forKey: SyncSecretKey.accountName)
  }

  public func loadSyncProvider() -> SyncProvider {
    guard let raw = string(forKey: SyncSecretKey.syncProvider),
      let provider = SyncProvider(rawValue: raw)
    else {
      return .googleDrive
    }
    return provider
  }

  public func saveSyncProvider(_ provider: SyncProvider) {
    set(provider.rawValue, forKey: SyncSecretKey.syncProvider)
  }

  public func loadWebDavCredentials() -> WebDavCredentials {
    let url = string(forKey: SyncSecretKey.webdavUrl) ?? ""
    let username = string(forKey: SyncSecretKey.webdavUsername) ?? ""
    let password = string(forKey: SyncSecretKey.webdavPassword) ?? ""
    let connectedFlag = string(forKey: SyncSecretKey.webdavConnected) == "1"
    return WebDavCredentials(
      serverUrl: url,
      username: username,
      password: password,
      isConnected: connectedFlag && !url.isEmpty)
  }

  public func saveWebDavCredentials(_ creds: WebDavCredentials) {
    set(creds.serverUrl, forKey: SyncSecretKey.webdavUrl)
    set(creds.username, forKey: SyncSecretKey.webdavUsername)
    set(creds.password, forKey: SyncSecretKey.webdavPassword)
    set(creds.isConnected ? "1" : nil, forKey: SyncSecretKey.webdavConnected)
  }

  /// Clears the stored WebDAV password and connected state while preserving server URL, username,
  /// and all Google Drive OAuth credentials.
  public func clearWebDavSession() {
    set(nil, forKey: SyncSecretKey.webdavPassword)
    set(nil, forKey: SyncSecretKey.webdavConnected)
    set(nil, forKey: SyncSecretKey.webdavETagTrustScope)
    set(nil, forKey: SyncSecretKey.webdavETagTrustValue)
  }

  public func loadWebDavETagTrust(forServerUrl serverUrl: String) -> WebDavETagMd5Trust {
    guard string(forKey: SyncSecretKey.webdavETagTrustScope) == serverUrl,
      let raw = string(forKey: SyncSecretKey.webdavETagTrustValue),
      let trust = WebDavETagMd5Trust(rawValue: raw)
    else {
      return .unknown
    }
    return trust
  }

  public func saveWebDavETagTrust(_ trust: WebDavETagMd5Trust, forServerUrl serverUrl: String) {
    set(serverUrl, forKey: SyncSecretKey.webdavETagTrustScope)
    set(trust.rawValue, forKey: SyncSecretKey.webdavETagTrustValue)
  }
}

/// iOS Keychain-backed secret store (`kSecClassGenericPassword`,
/// `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).
public final class KeychainSyncSecretStore: SyncSecretStore, @unchecked Sendable {
  public let service: String

  public init(service: String = (Bundle.main.bundleIdentifier ?? "com.wa2port.ios") + ".gdrive-sync") {
    self.service = service
  }

  public func string(forKey key: String) -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var out: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
      let data = out as? Data
    else { return nil }
    return String(decoding: data, as: UTF8.self)
  }

  public func set(_ value: String?, forKey key: String) {
    let base: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
    ]
    guard let value, !value.isEmpty else {
      SecItemDelete(base as CFDictionary)
      return
    }
    let data = Data(value.utf8)
    let attributesToUpdate: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let updateStatus = SecItemUpdate(base as CFDictionary, attributesToUpdate as CFDictionary)
    if updateStatus == errSecItemNotFound {
      var add = base
      add[kSecValueData as String] = data
      add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      _ = SecItemAdd(add as CFDictionary, nil)
    }
  }

  public func removeAll() {
    for key in SyncSecretKey.allKeys {
      set(nil, forKey: key)
    }
  }
}

/// Thread-safe in-memory `SyncSecretStore` for unit tests.
public final class InMemorySyncSecretStore: SyncSecretStore, @unchecked Sendable {
  private let lock = NSLock()
  private var storage: [String: String] = [:]

  public init(initial: [String: String] = [:]) {
    self.storage = initial
  }

  public func string(forKey key: String) -> String? {
    lock.withLock { storage[key] }
  }

  public func set(_ value: String?, forKey key: String) {
    lock.withLock {
      if let value, !value.isEmpty {
        storage[key] = value
      } else {
        storage.removeValue(forKey: key)
      }
    }
  }

  public func removeAll() {
    lock.withLock { storage.removeAll() }
  }
}
