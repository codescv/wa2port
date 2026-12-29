import Foundation

/// WA2Port OTA configuration matching `packages/host-android/ota-config.json`.
/// Note: `appId` matches the signed `ota-manifest.json` (`com.wa2port.android`) so both mobile
/// hosts verify the same signed Web OTA manifest while keeping `com.wa2port.ios` as the bundle ID.
public enum Wa2PortOtaConfig {
  public static let appId = "com.wa2port.android"
  public static let nativeBridgeVersion = 1
  public static let manifestUrl =
    "https://github.com/codescv/wa2port/releases/download/ota-latest/ota-manifest.json"
  public static let publicKeySpkiBase64 =
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE5AM9gsz5yQJJhCYNXrglKKusZ/6puH+Kz+h02u4Ir6N/9SZWzjWLcDLIbQWaZvimVNYvHmCdS+SjgMfyJBemtw=="
  public static let allowedBundleHosts: [String] = VibeOtaHostHelpers.defaultGitHubReleaseHosts

  public static func defaultOtaRoot(dataRoot: URL? = nil) -> URL {
    VibeOtaHostHelpers.defaultOtaRoot(dataRoot: dataRoot)
  }

  @MainActor
  public static func makeManager(
    bundledVersion: String? = nil,
    otaRoot: URL? = nil,
    http: VibeOtaHttpClient = URLSessionVibeOtaHttpClient()
  ) -> VibeOtaManager {
    let resolvedBundled =
      bundledVersion
      ?? VibeOtaHostHelpers.resolveBundledWebVersion(
        fallback: (AppPlugin.info()["version"] as? String) ?? AppPlugin.fallbackVersion)
    let cfg = VibeOtaConfig(
      appId: appId,
      bundledWebVersion: resolvedBundled,
      nativeBridgeVersion: nativeBridgeVersion,
      manifestUrl: manifestUrl,
      publicKeySpkiBase64: publicKeySpkiBase64,
      allowedBundleHosts: allowedBundleHosts,
      otaRootDir: otaRoot ?? defaultOtaRoot()
    )
    return VibeOtaManager(
      config: cfg,
      http: http,
      logger: { msg in VibeDiagnosticLog.shared.log("OTA", msg) }
    )
  }
}

/// `Wa2PortOta`: signed ECDSA P-256 Web OTA Capacitor plugin bridged to `VibeOtaKit`.
@MainActor
public final class Wa2PortOtaPlugin: CapacitorPlugin {
  public let manager: VibeOtaManager
  public var onAppReady: (() -> Void)?
  public var onDisarmWatchdog: (() -> Void)?

  public init(manager: VibeOtaManager) {
    self.manager = manager
    super.init(pluginId: "Wa2PortOta")
  }

  public override var promiseMethods: [String] {
    [
      "getStatus",
      "checkAndDownload",
      "applyPendingUpdate",
      "confirmBootHealthy",
      "resetToBundled",
    ]
  }

  private static func otaStatusDict(_ status: VibeOtaStatus) -> [String: Any] {
    let state: String
    if status.pendingVersion != nil {
      state = "pending-restart"
    } else if status.isOtaActive {
      state = "active-ota"
    } else {
      state = "bundled"
    }
    return [
      "bundledVersion": status.bundledVersion,
      "activeWebVersion": status.activeVersion,
      "pendingWebVersion": status.pendingVersion ?? NSNull(),
      "nativeBridgeVersion": status.nativeBridgeVersion,
      "state": state,
      "lastError": NSNull(),
    ]
  }

  public override func handle(_ call: CapacitorPluginCall) {
    switch call.methodName {
    case "getStatus":
      call.resolve(Self.otaStatusDict(manager.getStatus()))

    case "checkAndDownload":
      let mgr = manager
      Task {
        let res = await mgr.sync()
        let mapped: String
        switch res.status {
        case .staged:
          mapped = "downloaded"
        case .requiresNativeUpdate:
          mapped = "requires-native-update"
        case .error:
          mapped = "error"
        default:
          mapped = "up-to-date"
        }
        var out: [String: Any] = ["status": mapped]
        if let latest = res.latestVersion { out["webVersion"] = latest }
        if let err = res.error { out["error"] = err }
        call.resolve(out)
      }

    case "applyPendingUpdate":
      let applied = manager.getStatus().pendingVersion != nil
      call.resolve(["applied": applied])

    case "confirmBootHealthy":
      _ = manager.notifyAppReady()
      onDisarmWatchdog?()
      onAppReady?()
      call.resolve()

    case "resetToBundled":
      manager.resetToBundled()
      onDisarmWatchdog?()
      call.resolve()

    default:
      call.unimplemented()
    }
  }
}
