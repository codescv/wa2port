import Foundation
import SwiftUI
import UIKit

/// `Wa2Feedback`: iOS feedback & diagnostic log plugin backed by `VibeFeedbackKit`.
@MainActor
public final class Wa2FeedbackPlugin: CapacitorPlugin {
  public init() {
    super.init(pluginId: "Wa2Feedback")
  }

  public override var promiseMethods: [String] {
    ["collectNativeLogs", "presentFeedbackSheet"]
  }

  public override func handle(_ call: CapacitorPluginCall) {
    switch call.methodName {
    case "collectNativeLogs":
      let minutes = max(1, call.int("minutes") ?? 10)
      let appInfo = AppPlugin.info()
      let version = (appInfo["version"] as? String) ?? AppPlugin.fallbackVersion
      let build = (appInfo["build"] as? String) ?? AppPlugin.fallbackBuild
      Task {
        let ctx = VibeDiagnosticExportContext(
          appName: "WA2Port",
          appSlug: "wa2port",
          appVersion: version,
          appBuild: build
        )
        let text = await VibeDiagnosticLog.shared.exportRecentLogAsync(
          context: ctx,
          windowSeconds: TimeInterval(minutes * 60)
        )
        call.resolve(["text": text])
      }

    case "presentFeedbackSheet":
      guard let presenter = bridge?.presentingViewController() else {
        call.resolve(["launched": false, "channel": "unavailable"])
        return
      }
      let appInfo = AppPlugin.info()
      let version =
        call.string("appVersion")
        ?? (appInfo["version"] as? String)
        ?? AppPlugin.fallbackVersion
      let build = (appInfo["build"] as? String) ?? AppPlugin.fallbackBuild
      let recipient = call.string("defaultRecipient") ?? ""
      let jsDiag = call.string("diagnosticLog") ?? ""
      let config = VibeAgentFeedbackConfig(
        appName: "WA2Port",
        appSlug: "wa2port",
        appVersion: version,
        appBuild: build,
        extraSectionsProvider: {
          jsDiag.isEmpty
            ? []
            : [VibeDiagnosticExtraSection(title: "WEB / JS LOG", content: jsDiag)]
        }
      )
      let sheet = VibeAgentFeedbackSheet(config: config, initialEmail: recipient)
      let host = UIHostingController(rootView: sheet)
      presenter.present(host, animated: true) {
        call.resolve(["launched": true, "channel": "vibe-feedback-sheet"])
      }

    default:
      call.unimplemented()
    }
  }
}
