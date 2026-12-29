// Copyright 2026 Google LLC

import SwiftUI

@main
struct WA2PortApp: App {
  @UIApplicationDelegateAdaptor(WA2AppDelegate.self) private var appDelegate

  init() {
    VibeDiagnosticLog.shared.installCrashHandler(storageSubdir: "WA2Port")
    let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "42"
    VibeDiagnosticLog.shared.log(
      "APP",
      "launch version=\(AgentFeedbackHelper.currentVersion) build=\(build)"
    )
  }

  var body: some Scene {
    WindowGroup { WA2RootView() }
  }
}
