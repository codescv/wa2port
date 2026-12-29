import Foundation
import Security

/// Keychain-backed secret store (`kSecClassGenericPassword`,
/// `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) for WA2Port v2.0.0.
///
/// Never logs keys or values.
public final class Wa2KeychainStore: Sendable {
  public static let defaultService = "com.wa2port.ios.v2"

  public let service: String

  public init(service: String = Wa2KeychainStore.defaultService) {
    self.service = service
  }

  public func get(_ key: String) -> String? {
    Self.readItem(service: service, account: key)
  }

  public func set(_ key: String, value: String) throws {
    let base: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
    ]
    let data = Data(value.utf8)
    let updateAttrs: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let status = SecItemUpdate(base as CFDictionary, updateAttrs as CFDictionary)
    if status == errSecSuccess { return }
    if status == errSecItemNotFound {
      var add = base
      add[kSecValueData as String] = data
      add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      let addStatus = SecItemAdd(add as CFDictionary, nil)
      guard addStatus == errSecSuccess else {
        throw CapacitorPluginError("Keychain write failed (\(addStatus))", code: "KEYCHAIN_ERROR")
      }
      return
    }
    throw CapacitorPluginError("Keychain update failed (\(status))", code: "KEYCHAIN_ERROR")
  }

  public func remove(_ key: String) {
    Self.deleteItem(service: service, account: key)
  }

  public static func readItem(service: String, account: String) -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var out: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
      let data = out as? Data
    else { return nil }
    return String(decoding: data, as: UTF8.self)
  }

  public static func deleteItem(service: String, account: String) {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
    ]
    _ = SecItemDelete(query as CFDictionary)
  }
}
