import UIKit

/// WA2Port iOS entry point: custom zero-CocoaPods Swift Capacitor 8 host around `@wa2port/ui`.
@main
final class WA2PortAppDelegate: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return true
  }

  func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let config = UISceneConfiguration(
      name: "Default Configuration", sessionRole: connectingSceneSession.role)
    config.delegateClass = WA2PortSceneDelegate.self
    return config
  }
}
