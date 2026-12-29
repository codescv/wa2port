import Foundation
import UIKit

/// Confined `Filesystem` plugin mounted at `<ApplicationSupport>/WA2Port` (minus `vibe_ota` / `VibeOTA`).
@MainActor
public final class FilesystemPlugin: CapacitorPlugin {
  public let filesystem: CapacitorFilesystem
  private let queue = DispatchQueue(label: "com.wa2port.ios.filesystem", qos: .userInitiated)

  public init(filesystem: CapacitorFilesystem) {
    self.filesystem = filesystem
    super.init(pluginId: "Filesystem")
  }

  public override var promiseMethods: [String] {
    [
      "readFile", "writeFile", "appendFile", "deleteFile", "mkdir", "rmdir",
      "readdir", "getUri", "stat", "rename", "copy",
    ]
  }

  public override func permissions() -> [String: Any] { filesystem.permissions() }

  public override func handle(_ call: CapacitorPluginCall) {
    let fs = filesystem
    let options = UncheckedBox(call.options)
    switch call.methodName {
    case "readFile": call.runAsync(on: queue) { try fs.readFile(options.value) }
    case "writeFile": call.runAsync(on: queue) { try fs.writeFile(options.value) }
    case "appendFile":
      call.runAsync(on: queue) {
        try fs.appendFile(options.value)
        return [:]
      }
    case "deleteFile":
      call.runAsync(on: queue) {
        try fs.deleteFile(options.value)
        return [:]
      }
    case "mkdir":
      call.runAsync(on: queue) {
        try fs.mkdir(options.value)
        return [:]
      }
    case "rmdir":
      call.runAsync(on: queue) {
        try fs.rmdir(options.value)
        return [:]
      }
    case "readdir": call.runAsync(on: queue) { try fs.readdir(options.value) }
    case "getUri": call.runAsync(on: queue) { try fs.getUri(options.value) }
    case "stat": call.runAsync(on: queue) { try fs.stat(options.value) }
    case "rename":
      call.runAsync(on: queue) {
        try fs.rename(options.value)
        return [:]
      }
    case "copy": call.runAsync(on: queue) { try fs.copy(options.value) }
    default: call.unimplemented()
    }
  }
}

/// `@capacitor/app`: info & lifecycle events (`appStateChange`, `pause`, `resume`).
@MainActor
public final class AppPlugin: CapacitorPlugin {
  public static let appName = "WA2 Port"
  public static let defaultBundleId = "com.wa2port.ios"
  public static let fallbackVersion = "2.0.0"
  public static let fallbackBuild = "200"
  private var observers: [NSObjectProtocol] = []

  public init() { super.init(pluginId: "App") }

  public override var promiseMethods: [String] {
    ["exitApp", "getInfo", "getLaunchUrl", "getState", "minimizeApp", "toggleBackButtonHandler"]
  }

  public static func info(bundle: Bundle = .main) -> [String: Any] {
    let rawDict = bundle.infoDictionary ?? [:]
    let sceneManifest = rawDict["UIApplicationSceneManifest"] as? [String: Any]
    let sceneConfigs = sceneManifest?["UISceneConfigurations"] as? [String: Any]
    let appScenes = sceneConfigs?["UIWindowSceneSessionRoleApplication"] as? [[String: Any]] ?? []
    let isApp = appScenes.contains {
      ($0["UISceneDelegateClassName"] as? String) == "WA2PortSceneDelegate"
    }
    let dict = isApp ? rawDict : [:]
    func value(_ key: String, _ fallback: String) -> String {
      guard let v = dict[key] as? String, !v.isEmpty, !v.hasPrefix("$(") else { return fallback }
      return v
    }
    return [
      "name": value("CFBundleDisplayName", appName),
      "id": (isApp ? bundle.bundleIdentifier : nil) ?? defaultBundleId,
      "build": value("CFBundleVersion", fallbackBuild),
      "version": value("CFBundleShortVersionString", fallbackVersion),
    ]
  }

  public override func load() {
    let center = NotificationCenter.default
    observers.append(
      center.addObserver(
        forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        self?.notifyListeners("appStateChange", data: ["isActive": true])
        self?.notifyListeners("resume", data: [:])
      })
    observers.append(
      center.addObserver(
        forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        self?.notifyListeners("appStateChange", data: ["isActive": false])
        self?.notifyListeners("pause", data: [:])
      })
  }

  public override func handle(_ call: CapacitorPluginCall) {
    switch call.methodName {
    case "getInfo":
      call.resolve(AppPlugin.info())
    case "getState":
      call.resolve(["isActive": UIApplication.shared.applicationState == .active])
    case "getLaunchUrl":
      call.resolve([:])
    case "minimizeApp", "exitApp", "toggleBackButtonHandler":
      call.resolve()
    default:
      call.unimplemented()
    }
  }
}
