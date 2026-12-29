import Foundation

/// Strictly read-only iOS v1.4.33 legacy exporter + post-commit cleanup (`markLegacyMigrated`).
///
/// Legacy inventory (§(d.1)–(d.2)):
/// - 5 Keychain keys under `com.wa2port.ios.ai`
/// - 14 Keychain keys under `com.wa2port.ios.gdrive-sync`
/// - 3 `UserDefaults.standard` keys (`wa2port.gameFolderBookmark`, `wa2.aiTapToAnalyze`,
///   `wa2.agentFeedbackEmail`)
/// - 3 split JSON files under `Application Support/WA2Port/`: `settings.json`, `ai_settings.json`
///   (lifting plaintext `extraHeaders`!), and `ai_controller_prefs.json`.
///
/// Never mutates Keychain, UserDefaults, or files during `legacyExport`.
/// Never logs exported secrets or settings payloads.
public enum Wa2LegacyMigrator {
  private static var bundleIdPrefix: String {
    let raw = (Bundle.main.bundleIdentifier ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return raw.isEmpty ? "com.wa2port.ios" : raw
  }

  public static var legacyAiKeychainService: String {
    bundleIdPrefix + ".ai"
  }

  public static var legacySyncKeychainService: String {
    bundleIdPrefix + ".gdrive-sync"
  }

  public static let legacyAiPackFiles: [String] = [
    "wa2-ai-pack-v1.wa2ai",
    "pack-info.json",
  ]

  public static let legacyAiKeys: [String] = [
    "geminiApiKey",
    "vertexServiceAccountJson",
    "vertexAccessToken",
    "vertexApiKey",
    "openAIApiKey",
  ]

  public static let legacySyncKeys: [String] = [
    "clientId",
    "clientSecret",
    "accessToken",
    "refreshToken",
    "expiresAtMs",
    "accountEmail",
    "accountName",
    "syncProvider",
    "webdavUrl",
    "webdavUsername",
    "webdavPassword",
    "webdavConnected",
    "webdavETagTrustScope",
    "webdavETagTrustValue",
  ]

  public static let defaultsBookmarkKey = Wa2AssetRootResolver.bookmarkKey
  public static let defaultsTapToAnalyzeKey = "wa2.aiTapToAnalyze"
  public static let defaultsFeedbackEmailKey = "wa2.agentFeedbackEmail"

  private static let maxJsonBytes = 2 * 1024 * 1024

  public static func legacyExport(
    dataRoot: URL,
    assetRoots: Wa2AssetRootResolver,
    defaults: UserDefaults = .standard
  ) -> [String: Any] {
    let settingsJson = readTextIfSmall(dataRoot.appendingPathComponent("settings.json"))
    let aiSettingsJson = readTextIfSmall(dataRoot.appendingPathComponent("ai_settings.json"))
    let aiControllerPrefsJson = readTextIfSmall(
      dataRoot.appendingPathComponent("ai_controller_prefs.json"))

    var secrets: [String: String] = [:]

    // 1. Read the 5 legacy AI Keychain keys (`com.wa2port.ios.ai`).
    let aiMap: [(String, String)] = [
      ("geminiApiKey", "ai.geminiApiKey"),
      ("vertexServiceAccountJson", "ai.vertexServiceAccountJson"),
      ("vertexAccessToken", "ai.vertexAccessToken"),
      ("vertexApiKey", "ai.vertexApiKey"),
      ("openAIApiKey", "ai.openAIApiKey"),
    ]
    for (legacyKey, canonicalKey) in aiMap {
      if let v = Wa2KeychainStore.readItem(service: legacyAiKeychainService, account: legacyKey),
        !v.isEmpty
      {
        secrets[canonicalKey] = v
      }
    }

    // Also lift plaintext `extraHeaders` (and any plaintext API keys) from `ai_settings.json`.
    if let aiSettingsJson,
      let data = aiSettingsJson.data(using: .utf8),
      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    {
      if let eh = obj["extraHeaders"] as? String,
        !eh.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      {
        secrets["ai.extraHeaders"] = eh
      }
      let jsonKeyMap: [(String, String)] = [
        ("geminiApiKey", "ai.geminiApiKey"),
        ("vertexServiceAccountJson", "ai.vertexServiceAccountJson"),
        ("vertexAccessTokenValue", "ai.vertexAccessToken"),
        ("vertexAccessToken", "ai.vertexAccessToken"),
        ("vertexApiKey", "ai.vertexApiKey"),
        ("openAIApiKey", "ai.openAIApiKey"),
      ]
      for (src, dst) in jsonKeyMap where secrets[dst] == nil {
        if let v = obj[src] as? String, !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          secrets[dst] = v
        }
      }
    }

    // 2. Read the 14 legacy Sync Keychain keys (`com.wa2port.ios.gdrive-sync`).
    var syncValues: [String: String] = [:]
    for key in legacySyncKeys {
      if let v = Wa2KeychainStore.readItem(service: legacySyncKeychainService, account: key),
        !v.isEmpty
      {
        syncValues[key] = v
      }
    }

    if !syncValues.isEmpty {
      let webdavConnected = syncValues["webdavConnected"] == "1"
      let webdavDict: [String: Any] = [
        "serverUrl": syncValues["webdavUrl"] ?? "",
        "username": syncValues["webdavUsername"] ?? "",
        "password": syncValues["webdavPassword"] ?? "",
        "connected": webdavConnected && !(syncValues["webdavUrl"] ?? "").isEmpty,
      ]
      let providerRaw = (syncValues["syncProvider"] ?? "").lowercased()
      let activeProvider = providerRaw == "webdav" ? "WEBDAV" : "GOOGLE_DRIVE"
      let expiresAtMs = Int64(syncValues["expiresAtMs"] ?? "") ?? 0

      let oauthDict: [String: Any] = [
        "clientId": syncValues["clientId"] ?? "",
        "clientSecret": syncValues["clientSecret"] ?? "",
        "accessToken": syncValues["accessToken"] ?? "",
        "refreshToken": syncValues["refreshToken"] ?? "",
        "expiresAtMs": expiresAtMs,
        "accountEmail": syncValues["accountEmail"] ?? "",
        "accountName": syncValues["accountName"] ?? "",
        "activeProvider": activeProvider,
        "webDav": webdavDict,
      ]
      if let oauthJson = encodeJsonString(oauthDict) {
        secrets["sync.oauthCredentialsJson"] = oauthJson
      }
      if !(syncValues["webdavUrl"] ?? "").isEmpty || !(syncValues["webdavPassword"] ?? "").isEmpty
        || webdavConnected
      {
        if let webdavJson = encodeJsonString(webdavDict) {
          secrets["sync.webdavCredentialsJson"] = webdavJson
        }
      }
    }

    // 3. Read the 3 legacy UserDefaults keys.
    var prefs: [String: Any] = [:]
    var hasLegacyPrefs = false
    if let email = defaults.string(forKey: defaultsFeedbackEmailKey),
      !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    {
      prefs["agentFeedbackEmail"] = email.trimmingCharacters(in: .whitespacesAndNewlines)
      hasLegacyPrefs = true
    }
    if defaults.object(forKey: defaultsTapToAnalyzeKey) != nil {
      prefs["aiTapToAnalyze"] = defaults.bool(forKey: defaultsTapToAnalyzeKey)
      hasLegacyPrefs = true
    }
    let hasBookmark = defaults.data(forKey: defaultsBookmarkKey) != nil
    if hasBookmark {
      prefs["hasGameFolderBookmark"] = true
      if let resolved = assetRoots.resolveBookmarkURL() {
        prefs["gameFolderDisplayName"] = resolved.lastPathComponent
      }
      hasLegacyPrefs = true
    }

    let hasLegacyData =
      settingsJson != nil || aiSettingsJson != nil || aiControllerPrefsJson != nil
      || !secrets.isEmpty || hasLegacyPrefs

    return [
      "platform": "ios",
      "hasLegacyData": hasLegacyData,
      "settingsJson": settingsJson ?? NSNull(),
      "aiSettingsJson": aiSettingsJson ?? NSNull(),
      "aiControllerPrefsJson": aiControllerPrefsJson ?? NSNull(),
      "secrets": secrets,
      "prefs": prefs,
    ]
  }

  /// Carries over legacy iOS v1.4.33 offline AI pack files (`Documents/ai_pack/`) into
  /// `dataRoot/ai_pack/` when missing there, so upgraded users do not have to re-download the 36 MB
  /// `.wa2ai` pack. Safe to call on launch and idempotent.
  public static func migrateLegacyAiPackIfNeeded(
    dataRoot: URL,
    documentsDir: URL? = nil
  ) {
    let fm = FileManager.default
    let docs =
      documentsDir
      ?? fm.urls(for: .documentDirectory, in: .userDomainMask).first
    guard let docs else { return }
    let legacyDir = docs.appendingPathComponent("ai_pack", isDirectory: true)
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: legacyDir.path, isDirectory: &isDir), isDir.boolValue else {
      return
    }
    let destDir = dataRoot.appendingPathComponent("ai_pack", isDirectory: true)
    for fileName in legacyAiPackFiles {
      let src = legacyDir.appendingPathComponent(fileName)
      guard fm.fileExists(atPath: src.path) else { continue }
      let dst = destDir.appendingPathComponent(fileName)
      if fm.fileExists(atPath: dst.path) { continue }
      try? fm.createDirectory(at: destDir, withIntermediateDirectories: true)
      do {
        try fm.moveItem(at: src, to: dst)
      } catch {
        // Cross-volume fallback: copy then remove source on success.
        if (try? fm.copyItem(at: src, to: dst)) != nil {
          try? fm.removeItem(at: src)
        }
      }
    }
    // Remove legacy Documents/ai_pack directory only if it is now completely empty.
    if let remaining = try? fm.contentsOfDirectory(atPath: legacyDir.path), remaining.isEmpty {
      try? fm.removeItem(at: legacyDir)
    }
  }

  /// Deletes legacy Keychain items, legacy split AI JSONs, and legacy UserDefaults mirrors AFTER
  /// TS migration Steps 2–5 have verified and committed v2 secrets, settings, and sentinel.
  /// Explicitly KEEPS `wa2port.gameFolderBookmark` active for `Wa2AssetRootResolver`.
  public static func markLegacyMigrated(
    dataRoot: URL,
    defaults: UserDefaults = .standard
  ) {
    migrateLegacyAiPackIfNeeded(dataRoot: dataRoot)
    for key in legacyAiKeys {
      Wa2KeychainStore.deleteItem(service: legacyAiKeychainService, account: key)
    }
    for key in legacySyncKeys {
      Wa2KeychainStore.deleteItem(service: legacySyncKeychainService, account: key)
    }
    defaults.removeObject(forKey: defaultsTapToAnalyzeKey)
    defaults.removeObject(forKey: defaultsFeedbackEmailKey)

    let fm = FileManager.default
    try? fm.removeItem(at: dataRoot.appendingPathComponent("ai_settings.json"))
    try? fm.removeItem(at: dataRoot.appendingPathComponent("ai_controller_prefs.json"))
  }

  private static func readTextIfSmall(_ url: URL) -> String? {
    let fm = FileManager.default
    guard fm.fileExists(atPath: url.path),
      let attrs = try? fm.attributesOfItem(atPath: url.path),
      let size = (attrs[.size] as? NSNumber)?.intValue,
      size > 0, size <= maxJsonBytes,
      let data = try? Data(contentsOf: url)
    else { return nil }
    return String(decoding: data, as: UTF8.self)
  }

  private static func encodeJsonString(_ dict: [String: Any]) -> String? {
    guard JSONSerialization.isValidJSONObject(dict),
      let data = try? JSONSerialization.data(
        withJSONObject: dict, options: [.sortedKeys, .withoutEscapingSlashes])
    else { return nil }
    return String(decoding: data, as: UTF8.self)
  }
}
