import UIKit

/// Window scene delegate for WA2Port, adopting the `UIScene` lifecycle for iOS 17+.
@MainActor
@objc(WA2PortSceneDelegate)
final class WA2PortSceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private var controller: Wa2WebViewController?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else { return }
    VibeDiagnosticLog.shared.installCrashHandler(storageSubdir: "WA2Port")
    let appInfo = AppPlugin.info()
    let version = (appInfo["version"] as? String) ?? AppPlugin.fallbackVersion
    let build = (appInfo["build"] as? String) ?? AppPlugin.fallbackBuild
    VibeDiagnosticLog.shared.log("APP", "Scene willConnect v\(version) (\(build))")
    let controller = Wa2WebViewController()
    self.controller = controller
    let window = UIWindow(windowScene: windowScene)
    window.backgroundColor = .black
    window.rootViewController = controller
    window.makeKeyAndVisible()
    self.window = window
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    controller?.syncSafeArea(force: true)
  }
}
