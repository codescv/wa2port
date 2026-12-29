// Copyright 2026 Google LLC
//
// Credential storage for the AI providers. API keys, access tokens and the
// Vertex service-account private key never touch disk in plaintext: they
// live in the iOS Keychain (kSecClassGenericPassword, this-device-only) and
// are blanked out of `ai_settings.json`.

import Foundation
import Security

public protocol SecretStore: AnyObject {
  func get(_ key: String) -> String?
  /// Stores `value`; nil or "" deletes the item.
  func set(_ key: String, _ value: String?)
}

/// Keychain-backed store (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`).
public final class KeychainSecretStore: SecretStore {
  let service: String

  public init(service: String = (Bundle.main.bundleIdentifier ?? "com.wa2port.ios") + ".ai") {
    self.service = service
  }

  private func query(_ key: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
    ]
  }

  public func get(_ key: String) -> String? {
    var q = query(key)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data
    else { return nil }
    return String(data: data, encoding: .utf8)
  }

  public func set(_ key: String, _ value: String?) {
    SecItemDelete(query(key) as CFDictionary)
    guard let value, !value.isEmpty else { return }
    var q = query(key)
    q[kSecValueData as String] = Data(value.utf8)
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(q as CFDictionary, nil)
  }
}

/// In-memory store (unit tests: hostless XCTest has no Keychain entitlement).
public final class InMemorySecretStore: SecretStore {
  private var values: [String: String] = [:]
  private let lock = NSLock()
  public init() {}
  public func get(_ key: String) -> String? { lock.withLock { values[key] } }
  public func set(_ key: String, _ value: String?) {
    lock.withLock { values[key] = (value?.isEmpty ?? true) ? nil : value }
  }
}

extension AiProviderSettings {
  /// Keychain account names of the secret fields.
  static let secretKeys = [
    "geminiApiKey", "vertexServiceAccountJson", "vertexAccessToken", "vertexApiKey", "openAIApiKey",
  ]

  /// Copy with every secret blanked (what is written to disk).
  public func redactedForDisk() -> AiProviderSettings {
    var c = self
    c.geminiApiKey = ""
    c.vertexServiceAccountJson = ""
    c.vertexAccessTokenValue = ""
    c.vertexApiKey = ""
    c.openAIApiKey = ""
    return c
  }

  func storeSecrets(in store: SecretStore) {
    store.set("geminiApiKey", geminiApiKey)
    store.set("vertexServiceAccountJson", vertexServiceAccountJson)
    store.set("vertexAccessToken", vertexAccessTokenValue)
    store.set("vertexApiKey", vertexApiKey)
    store.set("openAIApiKey", openAIApiKey)
  }

  /// Fills blank secret fields from `store` (non-blank values, e.g. from a
  /// legacy plaintext file, win and are migrated on the next save).
  func withSecrets(from store: SecretStore) -> AiProviderSettings {
    var c = self
    if c.geminiApiKey.isEmpty { c.geminiApiKey = store.get("geminiApiKey") ?? "" }
    if c.vertexServiceAccountJson.isEmpty {
      c.vertexServiceAccountJson = store.get("vertexServiceAccountJson") ?? ""
    }
    if c.vertexAccessTokenValue.isEmpty {
      c.vertexAccessTokenValue = store.get("vertexAccessToken") ?? ""
    }
    if c.vertexApiKey.isEmpty { c.vertexApiKey = store.get("vertexApiKey") ?? "" }
    if c.openAIApiKey.isEmpty { c.openAIApiKey = store.get("openAIApiKey") ?? "" }
    return c
  }
}
