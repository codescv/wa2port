import AuthenticationServices
import Foundation
import Security
import UIKit

@MainActor
public protocol Wa2ScreenController: AnyObject {
  func setKeepAwake(_ enabled: Bool)
  func setOrientationMode(_ mode: String)
  func setImmersiveMode(_ enabled: Bool)
}

/// Exact 15-method `Wa2Native` Capacitor plugin skeleton on iOS:
/// `importGameFolder, getResourceRoot, listResources, setKeepAwake, setOrientation, setImmersive,
/// authSession, secureGet, secureSet, secureRemove, legacyExport, markLegacyMigrated, httpRequest,
/// downloadFile, cancelDownload`.
@MainActor
public final class Wa2NativePlugin: CapacitorPlugin {
  public let assetRoots: Wa2AssetRootResolver
  public let dataRoot: URL
  public weak var screen: (any Wa2ScreenController)?
  private let ioQueue = DispatchQueue(label: "com.wa2port.ios.native", qos: .userInitiated)

  public init(assetRoots: Wa2AssetRootResolver, dataRoot: URL) {
    self.assetRoots = assetRoots
    self.dataRoot = dataRoot
    super.init(pluginId: "Wa2Native")
  }

  public override var promiseMethods: [String] {
    [
      "importGameFolder",
      "getResourceRoot",
      "listResources",
      "setKeepAwake",
      "setOrientation",
      "setImmersive",
      "authSession",
      "secureGet",
      "secureSet",
      "secureRemove",
      "legacyExport",
      "markLegacyMigrated",
      "httpRequest",
      "downloadFile",
      "cancelDownload",
    ]
  }

  public override func handle(_ call: CapacitorPluginCall) {
    switch call.methodName {
    case "importGameFolder":
      call.reject("importGameFolder UIDocumentPicker will be wired in M2", code: "UNIMPLEMENTED")

    case "getResourceRoot":
      let resolver = assetRoots
      call.runAsync(on: ioQueue) {
        if let root = resolver.resolveActiveRoot() {
          return [
            "available": true,
            "displayLabel": root.displayLabel,
            "baseUrl": CapacitorServer.wa2AssetBaseURL,
            "source": root.source,
          ]
        }
        return [
          "available": false,
          "displayLabel": NSNull(),
          "baseUrl": NSNull(),
          "source": "none",
        ]
      }

    case "listResources":
      let subdir = call.string("subdir")
      let resolver = assetRoots
      let rootData = dataRoot
      call.runAsync(on: ioQueue) {
        let items = try resolver.listResources(subdir: subdir, dataRoot: rootData)
        let entries: [[String: Any]] = items.map { item in
          [
            "name": item.name,
            "lowerName": item.lowerName,
            "isDirectory": item.isDirectory,
            "size": item.size,
          ]
        }
        return ["entries": entries]
      }

    case "setKeepAwake":
      let enabled = call.bool("enabled") ?? false
      screen?.setKeepAwake(enabled)
      call.resolve()

    case "setOrientation":
      let mode = call.string("mode") ?? "PORTRAIT"
      screen?.setOrientationMode(mode)
      call.resolve()

    case "setImmersive":
      let enabled = call.bool("enabled") ?? false
      screen?.setImmersiveMode(enabled)
      call.resolve()

    case "authSession":
      // ASWebAuthenticationSession PKCE handoff will be wired in M2.
      _ = ASWebAuthenticationSession.self
      call.reject("authSession will be wired in M2", code: "UNIMPLEMENTED")

    case "secureGet", "secureSet", "secureRemove":
      call.reject("\(call.methodName) Keychain store will be wired in M2", code: "UNIMPLEMENTED")

    case "legacyExport":
      call.resolve([
        "platform": "ios",
        "hasLegacyData": false,
        "settingsJson": NSNull(),
        "aiSettingsJson": NSNull(),
        "aiControllerPrefsJson": NSNull(),
        "secrets": [String: String](),
        "prefs": [String: Any](),
      ])

    case "markLegacyMigrated":
      call.resolve()

    case "httpRequest":
      call.reject("httpRequest URLSession delegate will be wired in M2", code: "UNIMPLEMENTED")

    case "downloadFile":
      call.reject("downloadFile resumable downloader will be wired in M2", code: "UNIMPLEMENTED")

    case "cancelDownload":
      call.resolve(["cancelled": false])

    default:
      call.unimplemented()
    }
  }
}
