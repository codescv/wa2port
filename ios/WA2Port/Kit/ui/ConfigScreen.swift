// Copyright 2026 Google LLC
//
// Config screen with sticky category filter tabs (`全部 All`, `文字与显示`, `音频`,
// `✨ AI 学习`, `关于与反馈`), live 1:1 `FontPreviewCard` (landscape `AdvWindow` /
// portrait `ReadingDeck`), `OfflinePackCard`, and `AgentFeedbackHelper` +
// `AgentFeedbackDialog`.

import Combine
import Foundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// MARK: - Config Category Filter Tabs

public enum ConfigCategory: String, CaseIterable, Identifiable, Sendable {
  case all
  case textDisplay
  case audio
  case ai
  case cloudSync
  case about

  public var id: String { rawValue }

  public var label: String {
    switch self {
    case .all: return L10n.tr(.cfgTabAll)
    case .textDisplay: return L10n.tr(.cfgTabTextDisplay)
    case .audio: return L10n.tr(.cfgTabAudio)
    case .ai: return L10n.tr(.cfgTabAi)
    case .cloudSync: return L10n.tr(.cfgTabCloudSync)
    case .about: return L10n.tr(.cfgTabAbout)
    }
  }
}

// MARK: - AgentFeedbackHelper & FeedbackGameContext

public struct FeedbackGameContext: Equatable, Sendable {
  public var scene: String
  public var sceneTitle: String?
  public var lineNo: Int?
  public var token: Int?
  public var speaker: String?
  public var textJp: String?
  public var textCn: String?
  public var voiceFile: String?
  public var windowMode: String?
  public var displayLang: String?
  public var textScalePercent: Int?
  public var inReplayMode: Bool

  public init(
    scene: String,
    sceneTitle: String? = nil,
    lineNo: Int? = nil,
    token: Int? = nil,
    speaker: String? = nil,
    textJp: String? = nil,
    textCn: String? = nil,
    voiceFile: String? = nil,
    windowMode: String? = nil,
    displayLang: String? = nil,
    textScalePercent: Int? = nil,
    inReplayMode: Bool = false
  ) {
    self.scene = scene
    self.sceneTitle = sceneTitle
    self.lineNo = lineNo
    self.token = token
    self.speaker = speaker
    self.textJp = textJp
    self.textCn = textCn
    self.voiceFile = voiceFile
    self.windowMode = windowMode
    self.displayLang = displayLang
    self.textScalePercent = textScalePercent
    self.inReplayMode = inReplayMode
  }

  public func summaryBadge() -> String {
    let base =
      (sceneTitle?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
        $0.isEmpty ? nil : $0
      } ?? scene.trimmingCharacters(in: .whitespacesAndNewlines)
    var out = base
    if let lineNo, lineNo >= 0 { out += " · #\(lineNo)" }
    if inReplayMode { out += " · \(L10n.tr(.fbReplayTag))" }
    return out
  }

  @MainActor
  public static func fromSession(_ session: GameSession) -> FeedbackGameContext {
    let line = session.line
    let s = session.settingsStore.settings
    let spkJp = line?.speakerJp.trimmingCharacters(in: .whitespacesAndNewlines)
    let spkCn = line?.speakerCn.trimmingCharacters(in: .whitespacesAndNewlines)
    let speaker: String? = {
      let j = (spkJp?.isEmpty == false) ? spkJp : nil
      let c = (spkCn?.isEmpty == false) ? spkCn : nil
      if let c, let j, c != j { return "\(c) (\(j))" }
      return c ?? j
    }()
    let jp = line?.jpSentence.trimmingCharacters(in: .whitespacesAndNewlines)
    let cn = line?.officialCn.trimmingCharacters(in: .whitespacesAndNewlines)
    let voice = line?.voiceFile?.trimmingCharacters(in: .whitespacesAndNewlines)
    return FeedbackGameContext(
      scene: session.engine.scene.trimmingCharacters(in: .whitespacesAndNewlines),
      sceneTitle: nil,
      lineNo: line.flatMap { $0.lineNo >= 0 ? $0.lineNo : nil },
      token: line.flatMap { $0.token >= 0 ? $0.token : nil },
      speaker: speaker,
      textJp: (jp?.isEmpty == false) ? jp : nil,
      textCn: (cn?.isEmpty == false) ? cn : nil,
      voiceFile: (voice?.isEmpty == false) ? voice : nil,
      windowMode: s.windowMode.label,
      displayLang: s.lang.label,
      textScalePercent: s.textScale,
      inReplayMode: session.inReplay
    )
  }
}

public struct AgentFeedbackMail: Equatable, Sendable {
  public var toEmail: String
  public var subject: String
  public var body: String
  public var mailtoUri: String
  public var attachmentName: String?

  public init(
    toEmail: String, subject: String, body: String, mailtoUri: String,
    attachmentName: String? = nil
  ) {
    self.toEmail = toEmail
    self.subject = subject
    self.body = body
    self.mailtoUri = mailtoUri
    self.attachmentName = attachmentName
  }
}

/// Pure validator and formatter for one-click Agent feedback emails (`wa2port: [vX.Y.Z] <title>`).
public enum AgentFeedbackHelper {
  public static let appAlias = "wa2port"
  public static let defaultAppVersion = "1.4.33"
  public static let placeholderEmail = VibeFeedbackStrings.placeholderEmail
  public static let defaultSummary = "App Feedback"
  public static let maxSummaryChars = 72
  public static let maxTitleChars = 120
  public static let maxAttachmentNameChars = 120

  public static var currentVersion: String {
    let raw =
      (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? defaultAppVersion
    return normalizeVersion(raw)
  }

  private static let invisibleChars = CharacterSet(
    charactersIn: "\u{200B}\u{200C}\u{200D}\u{200E}\u{200F}\u{FEFF}\u{00A0}")
  private static let allowedLocalChars = CharacterSet(
    charactersIn:
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.!#$%&'*+/=?^_`{|}~-")
  private static let allowedDomainChars = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-")

  public static func normalizeEmail(_ raw: String) -> String {
    let filtered = raw.unicodeScalars.filter { !invisibleChars.contains($0) }
    return String(String.UnicodeScalarView(filtered))
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Returns `nil` when `raw` is a valid email address safe for `mailto:`, or a localized error.
  public static func validateEmail(_ raw: String) -> String? {
    let email = normalizeEmail(raw)
    if email.isEmpty {
      return L10n.tr(.fbErrEmailEmpty)
    }
    let invalidMsg = L10n.tr(.fbErrEmailInvalid)
    if email.count > 254 { return invalidMsg }
    for sc in email.unicodeScalars {
      if sc.properties.isWhitespace || sc.value < 0x20 || sc.value == 0x7F {
        return invalidMsg
      }
    }
    let parts = email.split(separator: "@", omittingEmptySubsequences: false)
    guard parts.count == 2 else { return invalidMsg }
    let local = String(parts[0])
    let domain = String(parts[1])
    if local.isEmpty || local.count > 64 || local.hasPrefix(".") || local.hasSuffix(".")
      || local.contains("..")
    {
      return invalidMsg
    }
    if !local.unicodeScalars.allSatisfy({ allowedLocalChars.contains($0) }) {
      return invalidMsg
    }
    if domain.isEmpty || domain.count > 253 || domain.hasPrefix(".") || domain.hasSuffix(".")
      || domain.contains("..")
    {
      return invalidMsg
    }
    let labels = domain.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    guard labels.count >= 2 else { return invalidMsg }
    for label in labels {
      if label.isEmpty || label.count > 63 || label.hasPrefix("-") || label.hasSuffix("-") {
        return invalidMsg
      }
      if !label.unicodeScalars.allSatisfy({ allowedDomainChars.contains($0) }) {
        return invalidMsg
      }
    }
    guard let tld = labels.last, tld.count >= 2, !tld.allSatisfy(\.isNumber) else {
      return invalidMsg
    }
    return nil
  }

  public static func isValidEmail(_ raw: String) -> Bool {
    validateEmail(raw) == nil
  }

  public static func normalizeVersion(_ version: String) -> String {
    var clean = version.trimmingCharacters(in: .whitespacesAndNewlines)
    if clean.hasPrefix("v") || clean.hasPrefix("V") { clean.removeFirst() }
    clean = clean.trimmingCharacters(in: .whitespacesAndNewlines)
    return (clean.isEmpty || clean == "0.0.0") ? defaultAppVersion : clean
  }

  public static func normalizeTitle(_ title: String) -> String {
    let replaced = String(
      String.UnicodeScalarView(
        title.unicodeScalars.map { invisibleChars.contains($0) ? UnicodeScalar(0x20)! : $0 }))
    let collapsed = collapseWhitespace(replaced)
    if collapsed.count <= maxTitleChars { return collapsed }
    let prefix = String(collapsed.prefix(maxTitleChars - 1))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return prefix + "…"
  }

  public static func normalizeAttachmentName(_ name: String?) -> String? {
    guard let name else { return nil }
    let afterSlash = name.components(separatedBy: "/").last ?? name
    let leaf = afterSlash.components(separatedBy: "\\").last ?? afterSlash
    let sanitizedScalars = leaf.unicodeScalars.map { sc -> UnicodeScalar in
      if sc.value < 0x20 || sc.value == 0x7F || invisibleChars.contains(sc) {
        return UnicodeScalar(0x20)!
      }
      return sc
    }
    let clean = collapseWhitespace(String(String.UnicodeScalarView(sanitizedScalars)))
    guard !clean.isEmpty else { return nil }
    if clean.count <= maxAttachmentNameChars { return clean }
    let prefix = String(clean.prefix(maxAttachmentNameChars - 1))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return prefix + "…"
  }

  public static func extractSummary(
    feedbackText: String,
    summaryOverride: String = "",
    maxChars: Int = maxSummaryChars
  ) -> String {
    let trimmedOverride = summaryOverride.trimmingCharacters(in: .whitespacesAndNewlines)
    let candidate: String
    if !trimmedOverride.isEmpty {
      candidate = trimmedOverride
    } else {
      candidate =
        feedbackText
        .components(separatedBy: .newlines)
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .first(where: { !$0.isEmpty }) ?? ""
    }
    let collapsed = collapseWhitespace(candidate)
    if collapsed.isEmpty { return defaultSummary }
    let cap = max(8, maxChars)
    if collapsed.count <= cap { return collapsed }
    let prefix = String(collapsed.prefix(cap - 1)).trimmingCharacters(in: .whitespacesAndNewlines)
    return prefix + "…"
  }

  /// Builds subject `"wa2port: [vX.Y.Z] <title>"`.
  public static func buildSubject(
    feedbackText: String,
    summaryOverride: String = "",
    version: String = defaultAppVersion,
    title: String = ""
  ) -> String {
    let v = normalizeVersion(version)
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let summary = extractSummary(
      feedbackText: feedbackText,
      summaryOverride: cleanTitle.isEmpty ? summaryOverride : cleanTitle)
    return "\(appAlias): [v\(v)] \(summary)"
  }

  /// Convenience overload accepting `title:` first.
  public static func buildSubject(
    title: String,
    feedbackText: String = "",
    version: String = defaultAppVersion
  ) -> String {
    buildSubject(feedbackText: feedbackText, summaryOverride: "", version: version, title: title)
  }

  public static func buildBody(
    feedbackText: String,
    version: String = defaultAppVersion,
    deviceInfo: String? = nil,
    gameContext: FeedbackGameContext? = nil,
    title: String = "",
    attachmentName: String? = nil
  ) -> String {
    let v = normalizeVersion(version)
    let normTitle = normalizeTitle(title)
    let normAttachment = normalizeAttachmentName(attachmentName)
    let normFeedback =
      feedbackText
      .replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\r", with: "\n")
      .trimmingCharacters(in: .whitespacesAndNewlines)

    var out = ""
    if !normTitle.isEmpty {
      out += "Title: \(normTitle)\n\n"
    }
    if !normFeedback.isEmpty {
      out += "\(normFeedback)\n\n"
    }
    out += "---\n"
    out += "Project: \(appAlias)\n"
    out += "App: \(appAlias) v\(v)\n"
    if let dev = deviceInfo?.trimmingCharacters(in: .whitespacesAndNewlines), !dev.isEmpty {
      out += "Device: \(dev)\n"
    }
    if let normAttachment {
      out += "Attachment: \(normAttachment)\n"
    }
    if let ctx = gameContext, !ctx.scene.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      let sceneDisplay =
        ctx.sceneTitle?.trimmingCharacters(in: .whitespacesAndNewlines).ifEmpty(ctx.scene)
        ?? ctx.scene
      out += "Scene: \(sceneDisplay)\(ctx.inReplayMode ? " [Scene Replay]" : "")\n"

      var lineParts: [String] = []
      if let ln = ctx.lineNo { lineParts.append("#\(ln)") }
      if let tok = ctx.token { lineParts.append("token=\(tok)") }
      if let vf = ctx.voiceFile, !vf.isEmpty { lineParts.append("voice=\(vf)") }
      if !lineParts.isEmpty {
        out += "Line: \(lineParts.joined(separator: " "))\n"
      }

      var displayParts: [String] = []
      if let wm = ctx.windowMode, !wm.isEmpty { displayParts.append(wm) }
      if let dl = ctx.displayLang, !dl.isEmpty { displayParts.append("lang=\(dl)") }
      if let sc = ctx.textScalePercent { displayParts.append("scale=\(sc)%") }
      if !displayParts.isEmpty {
        out += "Display: \(displayParts.joined(separator: ", "))\n"
      }

      if let spk = ctx.speaker, !spk.isEmpty {
        out += "Speaker: \(spk)\n"
      }
      if let jp = ctx.textJp, !jp.isEmpty {
        out += "JP: \(jp.replacingOccurrences(of: "\n", with: " "))\n"
      }
      if let cn = ctx.textCn, !cn.isEmpty {
        out += "CN: \(cn.replacingOccurrences(of: "\n", with: " "))\n"
      }
    }
    return out.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Builds RFC 6068 `mailto:` URI using `%20` percent-encoding (never `+`).
  public static func buildMailtoUri(email: String, subject: String, body: String) -> String? {
    guard validateEmail(email) == nil else { return nil }
    let cleanEmail = normalizeEmail(email)
    let cleanSubject =
      subject
      .replacingOccurrences(of: "\r", with: "")
      .replacingOccurrences(of: "\n", with: " ")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanBody =
      body
      .replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\r", with: "\n")
    return
      "mailto:\(cleanEmail)?subject=\(percentEncode(cleanSubject))&body=\(percentEncode(cleanBody))"
  }

  public static func prepareMail(
    email: String,
    feedbackText: String,
    summaryOverride: String = "",
    version: String = defaultAppVersion,
    deviceInfo: String? = nil,
    gameContext: FeedbackGameContext? = nil,
    title: String = "",
    attachmentName: String? = nil
  ) -> AgentFeedbackMail? {
    guard validateEmail(email) == nil else { return nil }
    let cleanEmail = normalizeEmail(email)
    let subject = buildSubject(
      feedbackText: feedbackText, summaryOverride: summaryOverride, version: version, title: title)
    let body = buildBody(
      feedbackText: feedbackText, version: version, deviceInfo: deviceInfo,
      gameContext: gameContext, title: title, attachmentName: attachmentName)
    guard let uri = buildMailtoUri(email: cleanEmail, subject: subject, body: body) else {
      return nil
    }
    return AgentFeedbackMail(
      toEmail: cleanEmail, subject: subject, body: body, mailtoUri: uri,
      attachmentName: normalizeAttachmentName(attachmentName))
  }

  /// Builds a unified `VibeFeedbackPayload` bundling optional screenshot JPEG data and the optional
  /// 10-minute diagnostic log `.txt` attachment (including active `FeedbackGameContext`).
  public static func buildVibePayload(
    email: String,
    feedbackText: String,
    version: String = defaultAppVersion,
    build: String = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "42",
    deviceInfo: String? = nil,
    gameContext: FeedbackGameContext? = nil,
    title: String = "",
    attachmentName: String? = nil,
    imageJPEGData: Data? = nil,
    includeRecentLogs: Bool = true,
    diagnosticLog: VibeDiagnosticLog = .shared,
    includeOSLog: Bool = true
  ) async -> VibeFeedbackPayload? {
    guard
      let mail = prepareMail(
        email: email,
        feedbackText: feedbackText,
        version: version,
        deviceInfo: deviceInfo,
        gameContext: gameContext,
        title: title,
        attachmentName: imageJPEGData != nil ? (attachmentName ?? "screenshot.jpg") : nil
      )
    else { return nil }

    var attachments: [VibeFeedbackAttachment] = []
    if let jpeg = imageJPEGData, !jpeg.isEmpty {
      let rawName = mail.attachmentName ?? "screenshot.jpg"
      let lower = rawName.lowercased()
      let fileName =
        (lower.hasSuffix(".jpg") || lower.hasSuffix(".jpeg")) ? rawName : "\(rawName).jpg"
      attachments.append(
        VibeFeedbackAttachment(
          data: jpeg,
          mimeType: UTType.jpeg.preferredMIMEType ?? "image/jpeg",
          fileName: fileName
        )
      )
    }

    if includeRecentLogs {
      var stateLines: [String] = []
      if let ctx = gameContext, !ctx.scene.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        stateLines.append("Scene: \(ctx.scene)\(ctx.inReplayMode ? " [Scene Replay]" : "")")
        if let ln = ctx.lineNo { stateLines.append("Line: #\(ln)") }
        if let wm = ctx.windowMode { stateLines.append("WindowMode: \(wm)") }
        if let dl = ctx.displayLang { stateLines.append("DisplayLang: \(dl)") }
      }
      let exportContext = VibeDiagnosticExportContext(
        appName: "WA2 Port",
        appSlug: appAlias,
        projectAlias: appAlias,
        appVersion: normalizeVersion(version),
        appBuild: build,
        subject: mail.subject,
        userTitle: title,
        userDescription: feedbackText,
        stateLines: stateLines
      )
      let logText = await diagnosticLog.exportRecentLogAsync(
        context: exportContext,
        includeOSLog: includeOSLog
      )
      attachments.append(
        VibeFeedbackAttachment(
          data: Data(logText.utf8),
          mimeType: UTType.plainText.preferredMIMEType ?? "text/plain",
          fileName: VibeDiagnosticLog.makeLogFileName(appSlug: appAlias)
        )
      )
    }

    return VibeFeedbackPayload(
      recipient: mail.toEmail,
      projectAlias: appAlias,
      subject: mail.subject,
      body: mail.body,
      attachments: attachments
    )
  }

  static func percentEncode(_ value: String) -> String {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "-._~")
    return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
  }

  private static func collapseWhitespace(_ s: String) -> String {
    s.components(separatedBy: .whitespacesAndNewlines)
      .filter { !$0.isEmpty }
      .joined(separator: " ")
  }
}

// MARK: - UIKit Photo Library Image Picker (zero extra framework deps)

private struct PhotoLibraryPicker: UIViewControllerRepresentable {
  let onPicked: (UIImage, String) -> Void
  @Environment(\.dismiss) private var dismiss

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  func makeUIViewController(context: Context) -> UIImagePickerController {
    let picker = UIImagePickerController()
    picker.sourceType = .photoLibrary
    picker.delegate = context.coordinator
    return picker
  }

  func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

  final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate
  {
    let parent: PhotoLibraryPicker
    init(parent: PhotoLibraryPicker) { self.parent = parent }

    func imagePickerController(
      _ picker: UIImagePickerController,
      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
      if let img = info[.originalImage] as? UIImage {
        let name =
          (info[.imageURL] as? URL)?.lastPathComponent
          ?? "screenshot_\(Int(Date().timeIntervalSince1970)).jpg"
        parent.onPicked(img, name)
      }
      parent.dismiss()
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
      parent.dismiss()
    }
  }
}

// MARK: - AgentFeedbackDialog

public struct AgentFeedbackDialog: View {
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  let onDismiss: () -> Void
  let currentVersion: String
  var session: GameSession?

  @State private var titleText = ""
  @State private var feedbackText = ""
  @State private var attachedImage: UIImage? = nil
  @State private var attachedImageName: String? = nil
  @State private var includeGameContext = true
  @State private var includeRecentLogs = true
  @State private var isSending = false
  @State private var showPhotoPicker = false
  @State private var showFileImageImporter = false
  @State private var statusBanner: (message: String, isError: Bool)? = nil

  public init(
    settingsStore: SettingsStore,
    onDismiss: @escaping () -> Void,
    currentVersion: String = AgentFeedbackHelper.defaultAppVersion,
    session: GameSession? = nil
  ) {
    self.settingsStore = settingsStore
    self.onDismiss = onDismiss
    self.currentVersion = AgentFeedbackHelper.normalizeVersion(currentVersion)
    self.session = session
  }

  private var email: String { settingsStore.settings.agentFeedbackEmail }
  private var emailError: String? { AgentFeedbackHelper.validateEmail(email) }
  private var gameContext: FeedbackGameContext? {
    guard let session else { return nil }
    let ctx = FeedbackGameContext.fromSession(session)
    return ctx.scene.isEmpty ? nil : ctx
  }
  private var hasDraft: Bool {
    !titleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || !feedbackText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || attachedImage != nil
  }

  private var willUseShareSheet: Bool {
    !VibeFeedbackPresenter.shared.canSendMail && (attachedImage != nil || includeRecentLogs)
  }

  public var body: some View {
    let resolvedVersion = AgentFeedbackHelper.normalizeVersion(currentVersion)
    let previewSubject = AgentFeedbackHelper.buildSubject(
      feedbackText: feedbackText, version: resolvedVersion, title: titleText)

    ZStack {
      Color.black.opacity(0.68)
        .ignoresSafeArea()
        .onTapGesture {
          if !hasDraft { onDismiss() }
        }

      VStack(alignment: .leading, spacing: 10) {
        HStack {
          Text(L10n.tr(.fbDialogTitle))
            .font(.system(size: 19, weight: .bold))
            .foregroundStyle(.white)
          Spacer()
          Button(action: onDismiss) {
            Image(systemName: "xmark")
              .font(.system(size: 14, weight: .bold))
              .foregroundStyle(.white.opacity(0.85))
              .frame(width: 34, height: 34)
              .background(Circle().fill(Color.white.opacity(0.12)))
          }
          .buttonStyle(.plain)
          .accessibilityLabel(L10n.tr(.close))
        }

        Text(L10n.tr(.fbPrefixHint, resolvedVersion))
          .font(.caption)
          .foregroundStyle(.white.opacity(0.68))

        ScrollView {
          VStack(alignment: .leading, spacing: 10) {
            // Email field
            VStack(alignment: .leading, spacing: 4) {
              Text(L10n.tr(.fbEmailLabel)).font(.caption.bold()).foregroundStyle(Theme.accent)
              TextField(
                AgentFeedbackHelper.placeholderEmail,
                text: Binding(
                  get: { settingsStore.settings.agentFeedbackEmail },
                  set: { next in
                    statusBanner = nil
                    let normalized = AgentFeedbackHelper.normalizeEmail(next)
                    settingsStore.update { $0.agentFeedbackEmail = normalized }
                  })
              )
              .textFieldStyle(.roundedBorder)
              .keyboardType(.emailAddress)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()

              Text(
                email.isEmpty
                  ? L10n.tr(.fbEmailEmptyHint, AgentFeedbackHelper.placeholderEmail)
                  : (emailError == nil ? L10n.tr(.fbEmailSavedHint, email) : "✗ \(emailError!)")
              )
              .font(.caption2)
              .foregroundStyle(
                email.isEmpty
                  ? .white.opacity(0.55)
                  : (emailError == nil
                    ? Color(red: 0.56, green: 0.83, blue: 0.66) : Theme.danger))
            }

            // Title field
            VStack(alignment: .leading, spacing: 4) {
              Text(L10n.tr(.fbTitleLabel)).font(.caption.bold()).foregroundStyle(Theme.accent)
              TextField(
                L10n.tr(.fbTitlePlaceholder),
                text: Binding(
                  get: { titleText },
                  set: {
                    statusBanner = nil
                    titleText = $0.replacingOccurrences(of: "\n", with: " ")
                      .replacingOccurrences(of: "\r", with: " ")
                  })
              )
              .textFieldStyle(.roundedBorder)
            }

            // Description field
            VStack(alignment: .leading, spacing: 4) {
              Text(L10n.tr(.fbDescLabel)).font(.caption.bold()).foregroundStyle(Theme.accent)
              TextField(
                L10n.tr(.fbDescPlaceholder),
                text: Binding(
                  get: { feedbackText },
                  set: {
                    statusBanner = nil
                    feedbackText = $0
                  }),
                axis: .vertical
              )
              .textFieldStyle(.roundedBorder)
              .lineLimit(3...7)
            }

            // Image attachment
            VStack(alignment: .leading, spacing: 6) {
              WrapLayout(spacing: 8, lineSpacing: 6) {
                if UIImagePickerController.isSourceTypeAvailable(.photoLibrary) {
                  Button(attachedImage == nil ? L10n.tr(.fbAddImage) : L10n.tr(.fbChangeImage)) {
                    showPhotoPicker = true
                  }
                  .buttonStyle(.bordered)
                }
                Button(L10n.tr(.fbPickImageFile)) {
                  showFileImageImporter = true
                }
                .buttonStyle(.bordered)
                if attachedImage != nil {
                  Button(L10n.tr(.fbRemoveImage), role: .destructive) {
                    attachedImage = nil
                    attachedImageName = nil
                    statusBanner = nil
                  }
                  .buttonStyle(.bordered)
                }
              }
              if let img = attachedImage {
                HStack(spacing: 8) {
                  Image(uiImage: img)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 56, height: 36)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                  Text("🖼 \(attachedImageName ?? "image.jpg")")
                    .font(.caption)
                    .foregroundStyle(.white)
                    .lineLimit(1)
                }
              }
            }

            // Optional active game context toggle
            if let ctx = gameContext {
              Toggle(isOn: $includeGameContext) {
                VStack(alignment: .leading, spacing: 2) {
                  Text(L10n.tr(.fbIncludeContext))
                    .font(.subheadline)
                    .foregroundStyle(.white)
                  Text(ctx.summaryBadge())
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                }
              }
              .tint(Theme.accent)
            }

            // Default-ON 10-minute diagnostic log toggle
            Toggle(isOn: $includeRecentLogs) {
              VStack(alignment: .leading, spacing: 2) {
                Text(L10n.tr(.fbIncludeRecentLogs))
                  .font(.subheadline)
                  .foregroundStyle(.white)
                Text(L10n.tr(.fbIncludeRecentLogsHint))
                  .font(.caption2)
                  .foregroundStyle(.white.opacity(0.62))
              }
            }
            .tint(Theme.accent)

            if statusBanner == nil && willUseShareSheet {
              HStack(alignment: .top, spacing: 8) {
                Image(systemName: "envelope.badge.shield.half.filled")
                  .foregroundStyle(Theme.accent)
                  .padding(.top, 2)
                Text(L10n.tr(.fbGmailPreShareNote))
                  .font(.caption)
                  .foregroundStyle(.white.opacity(0.78))
                  .fixedSize(horizontal: false, vertical: true)
              }
              .padding(10)
              .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .fill(Color.white.opacity(0.08))
              )
            }

            Text(L10n.tr(.fbSubjectPreview, previewSubject))
              .font(.caption2)
              .foregroundStyle(.white.opacity(0.65))
          }
        }
        .frame(maxHeight: 380)

        if let banner = statusBanner {
          Text((banner.isError ? "✗ " : "✓ ") + banner.message)
            .font(.caption)
            .foregroundStyle(
              banner.isError ? Theme.danger : Color(red: 0.56, green: 0.83, blue: 0.66)
            )
            .fixedSize(horizontal: false, vertical: true)
        }

        WrapLayout(spacing: 8, lineSpacing: 6) {
          Button {
            Task { await sendFeedback() }
          } label: {
            if isSending {
              ProgressView().controlSize(.small)
            } else {
              Text(attachedImage != nil ? L10n.tr(.fbSendWithImage) : L10n.tr(.fbSend))
            }
          }
          .buttonStyle(.borderedProminent)
          .disabled(isSending)

          Button(L10n.tr(.fbCopyMail)) {
            copyMailToClipboard(fallbackReason: nil)
          }
          .buttonStyle(.bordered)

          if hasDraft {
            Button(L10n.tr(.clear)) {
              titleText = ""
              feedbackText = ""
              attachedImage = nil
              attachedImageName = nil
              statusBanner = nil
            }
            .buttonStyle(.bordered)
          }

          Button(L10n.tr(.close), action: onDismiss)
            .buttonStyle(.bordered)
        }
      }
      .padding(18)
      .frame(maxWidth: 620)
      .background(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .fill(Theme.panel.opacity(0.98))
          .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
              .stroke(Theme.accent.opacity(0.35), lineWidth: 1))
      )
      .padding(.horizontal, 16)
    }
    .sheet(isPresented: $showPhotoPicker) {
      PhotoLibraryPicker { img, name in
        attachedImage = img
        attachedImageName = AgentFeedbackHelper.normalizeAttachmentName(name) ?? "image.jpg"
        statusBanner = nil
      }
    }
    .fileImporter(isPresented: $showFileImageImporter, allowedContentTypes: [.image]) { result in
      if case .success(let url) = result {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        if let data = try? Data(contentsOf: url), let img = UIImage(data: data) {
          attachedImage = img
          attachedImageName =
            AgentFeedbackHelper.normalizeAttachmentName(url.lastPathComponent) ?? "image.jpg"
          statusBanner = nil
        } else {
          statusBanner = (L10n.tr(.fbErrReadImage), true)
        }
      }
    }
  }

  private func buildCurrentMail() -> AgentFeedbackMail? {
    let dev = UIDevice.current
    let deviceInfo = "\(dev.systemName) \(dev.systemVersion) (\(dev.model))"
    return AgentFeedbackHelper.prepareMail(
      email: email,
      feedbackText: feedbackText,
      version: currentVersion,
      deviceInfo: deviceInfo,
      gameContext: includeGameContext ? gameContext : nil,
      title: titleText,
      attachmentName: attachedImage != nil ? (attachedImageName ?? "image.jpg") : nil
    )
  }

  private func sendFeedback() async {
    if let emailError {
      statusBanner = (emailError, true)
      return
    }
    if !hasDraft {
      statusBanner = (L10n.tr(.fbErrEmptyDraft), true)
      return
    }
    isSending = true
    defer { isSending = false }

    let dev = UIDevice.current
    let deviceInfo = "\(dev.systemName) \(dev.systemVersion) (\(dev.model))"
    let jpegData: Data?
    if let img = attachedImage {
      jpegData = await Task.detached(priority: .userInitiated) {
        img.jpegData(compressionQuality: 0.82)
      }.value
    } else {
      jpegData = nil
    }

    guard
      let payload = await AgentFeedbackHelper.buildVibePayload(
        email: email,
        feedbackText: feedbackText,
        version: currentVersion,
        deviceInfo: deviceInfo,
        gameContext: includeGameContext ? gameContext : nil,
        title: titleText,
        attachmentName: attachedImageName,
        imageJPEGData: jpegData,
        includeRecentLogs: includeRecentLogs
      )
    else {
      statusBanner = (L10n.tr(.fbErrMailto), true)
      return
    }

    if !VibeFeedbackPresenter.shared.canSendMail && !payload.attachments.isEmpty {
      statusBanner = (L10n.tr(.fbGmailShareHint), false)
    }

    let result = await VibeFeedbackPresenter.shared.present(payload)
    switch result {
    case .mailSent:
      statusBanner = (L10n.tr(.fbSentSuccess), false)
      onDismiss()
    case .mailSavedDraft:
      statusBanner = (L10n.tr(.fbSavedDraft), false)
    case .mailCancelled:
      break
    case .mailFailed:
      statusBanner = (L10n.tr(.fbSendFailed), true)
    case .sharedViaActivitySheet:
      statusBanner = (L10n.tr(.fbGmailShareHint), false)
    case .openedGmailCompose, .openedMailto:
      statusBanner = (L10n.tr(.fbOpenedMail, payload.recipient), false)
    case .noEmailAppAvailable:
      statusBanner = (L10n.tr(.fbNoMailApp), true)
    case .invalidRecipient:
      statusBanner = (L10n.tr(.fbErrEmailInvalid), true)
    }
  }

  private func copyMailToClipboard(fallbackReason: String?) {
    if let emailError {
      statusBanner = (emailError, true)
      return
    }
    if titleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && feedbackText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    {
      statusBanner = (L10n.tr(.fbErrEmptyDraft), true)
      return
    }
    guard let mail = buildCurrentMail() else { return }
    let formatted = "To: \(mail.toEmail)\nSubject: \(mail.subject)\n\n\(mail.body)"
    UIPasteboard.general.string = formatted
    statusBanner = (fallbackReason ?? L10n.tr(.fbCopiedSuccess), false)
  }
}

// MARK: - Live 1:1 `FontPreviewCard`

public struct FontPreviewCard: View {
  @ObservedObject private var l10n = L10nStore.shared
  let percent: Int
  let windowOpacity: Int
  let lang: DisplayLang
  let furiganaMode: FuriganaMode
  @State private var previewRevealed: Set<Int> = [5]

  public static let previewSpeaker = "雪菜"
  public static let previewCn = "「……啊，下雪了呢。今年的冬天，好像也会很冷吧。」"
  public static let previewJp = "「……あ、雪だね。今年の冬も、きっと寒くなるね」"
  public static let previewFuriganaSpans: [WA2ScriptRuby] = [
    WA2ScriptRuby(start: 5, end: 6, reading: "ゆき"),
    WA2ScriptRuby(start: 9, end: 11, reading: "ことし"),
    WA2ScriptRuby(start: 12, end: 13, reading: "ふゆ"),
    WA2ScriptRuby(start: 18, end: 19, reading: "さむ"),
  ]

  private static let deckScale: CGFloat = 412.0 / 720.0
  private static let windowColor = Color(red: 10.0 / 255, green: 20.0 / 255, blue: 40.0 / 255)
  private static let nameplateColor = Color(red: 22.0 / 255, green: 40.0 / 255, blue: 74.0 / 255)

  public init(
    percent: Int, windowOpacity: Int, lang: DisplayLang, furiganaMode: FuriganaMode = .all
  ) {
    self.percent = TextScale.clamp(percent)
    self.windowOpacity = min(max(windowOpacity, 20), 100)
    self.lang = lang
    self.furiganaMode = furiganaMode
  }

  public var body: some View {
    // Read the screen bounds once per render and share them with the preview.
    let screenBounds = UIScreen.main.bounds
    let isPortrait = screenBounds.height > screenBounds.width
    Group {
      if isPortrait {
        portraitPreview(screenWidth: screenBounds.width)
      } else {
        landscapePreview(screenWidth: screenBounds.width)
      }
    }
    .onChange(of: furiganaMode) {
      previewRevealed = [5]
    }
  }

  @ViewBuilder
  private func previewJpView(size: CGFloat) -> some View {
    let attr = RichTextBuilder.japanese(
      segments: [],
      fallback: Self.previewJp,
      autoSpans: Self.previewFuriganaSpans,
      size: size,
      color: .white,
      mode: furiganaMode,
      revealedRubyStarts: previewRevealed)
    RichText(attr, shadowed: false)
      .onTapCharacter(
        furiganaMode == .tap
          ? { charIdx in
            if let u16 = FuriganaOverlay.sentenceUtf16Offset(
              displayText: Self.previewJp, charIndex: charIdx),
              let spanStart = FuriganaOverlay.autoSpanStart(
                atSentenceUtf16: u16, segments: [], fallback: Self.previewJp,
                autoSpans: Self.previewFuriganaSpans)
            {
              if previewRevealed.contains(spanStart) {
                previewRevealed.remove(spanStart)
              } else {
                previewRevealed.insert(spanStart)
              }
            }
          } : nil,
        onMiss: {}
      )
  }

  private func landscapePreview(screenWidth: CGFloat) -> some View {
    let t = TextScale.factor(percent)
    let twoCol = (lang == .both)
    let textStage = (twoCol ? 28.0 : 30.0) * t
    let avail = twoCol ? WA2Layout.advColumnWidth(forScale: t) : WA2Layout.advSingleWidth()
    let capChars = Int(
      WA2Layout.lineCap(forAvail: avail, size: textStage, maxChars: twoCol ? 19.0 : 34.0))
    let lines = twoCol ? 4 : 3
    let topFrac = WA2Layout.advTop(forScale: t, twoColumn: twoCol)
    let windowFrac = 0.975 - topFrac
    let nameHStage = 25.0 * t * 1.5
    let nameAboveStage = nameHStage * 0.55
    let totalStageH = windowFrac * 720.0 + nameAboveStage
    let presetSuffix = TextScale.presetLabel(percent).map { " · \($0)" } ?? ""
    let opacityFrac = Double(windowOpacity) / 100.0

    return VStack(alignment: .leading, spacing: 6) {
      Text(L10n.tr(.previewLandscapeTitle))
        .font(.caption).foregroundStyle(.secondary)

      GeometryReader { geo in
        let cardW = max(120, min(geo.size.width, 720))
        let k = cardW / (0.90 * 1280.0)
        let pad = CGFloat(22.0) * k
        let textPt = max(9, CGFloat(textStage) * k)
        let lineSpacingPt = max(2, textPt * 0.42)
        let nameH = CGFloat(nameHStage) * k
        let nameAbove = CGFloat(nameAboveStage) * k
        let colGap = CGFloat(WA2Layout.advColumnGap(forScale: t)) * k

        ZStack(alignment: .topLeading) {
          RoundedRectangle(cornerRadius: 14 * k)
            .fill(Self.windowColor.opacity(opacityFrac))
            .overlay(
              RoundedRectangle(cornerRadius: 14 * k)
                .stroke(Theme.accent.opacity(0.45), lineWidth: 1)
            )
            .overlay(alignment: .topLeading) {
              Group {
                if twoCol {
                  HStack(alignment: .top, spacing: 0) {
                    Text(Self.previewCn)
                      .font(.system(size: textPt))
                      .lineSpacing(lineSpacingPt)
                      .foregroundStyle(.white)
                      .frame(maxWidth: .infinity, alignment: .leading)
                    Rectangle()
                      .fill(Theme.accent.opacity(0.32))
                      .frame(width: 1)
                      .padding(.horizontal, max(4, colGap / 2))
                    previewJpView(size: textPt)
                      .frame(maxWidth: .infinity, alignment: .leading)
                  }
                } else if lang == .jp {
                  previewJpView(size: textPt)
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                  Text(Self.previewCn)
                    .font(.system(size: textPt))
                    .lineSpacing(lineSpacingPt)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
              }
              .padding(.horizontal, pad)
              .padding(.top, pad * 1.25)
              .padding(.bottom, pad * 0.5)
            }
            .padding(.top, nameAbove)

          Text(Self.previewSpeaker)
            .font(.system(size: max(9, CGFloat(25.0 * t) * k), weight: .semibold))
            .foregroundStyle(Theme.gold)
            .padding(.horizontal, pad)
            .frame(height: nameH)
            .background(
              RoundedRectangle(cornerRadius: 8 * k)
                .fill(Self.nameplateColor)
                .overlay(
                  RoundedRectangle(cornerRadius: 8 * k)
                    .stroke(Theme.accent.opacity(0.45), lineWidth: 1))
            )
            .padding(.leading, pad)
        }
        .frame(width: cardW, height: CGFloat(totalStageH) * k, alignment: .topLeading)
      }
      .frame(
        height: max(
          84, CGFloat(totalStageH) * (min(screenWidth - 56, 720) / (0.90 * 1280.0))))

      Text(
        L10n.tr(
          .previewLandscapeMeta, percent, presetSuffix, lines, capChars, windowOpacity,
          Int((windowFrac * 100).rounded()))
      )
      .font(.caption2)
      .foregroundStyle(.secondary)
    }
    .padding(.top, 4)
  }

  private func portraitPreview(screenWidth: CGFloat) -> some View {
    let t = TextScale.factor(percent)
    let s = Double(Self.deckScale)
    let bilingual = (lang == .both)
    let pad = CGFloat(22.0 * s)
    let approxDeckW = Double(max(240, screenWidth - 56))
    let textW = approxDeckW - 2.0 * 22.0 * s
    let em = (bilingual ? 28.0 : 30.0) * s * t
    let colGap = WA2Layout.advColumnGap(forScale: t) * s
    let twoCol = bilingual && WA2Layout.deckUsesTwoColumns(forTextWidth: textW, scale: t)
    let capChars: Int = {
      if twoCol {
        return Int(WA2Layout.lineCap(forAvail: (textW - colGap) / 2.0, size: em, maxChars: 19.0))
      }
      return Int(WA2Layout.deckLineCap(forTextWidth: textW, em: em))
    }()
    let lines = (bilingual && !twoCol) ? 6 : 3
    let nameH = CGFloat(25.0 * s * t * 1.5)
    let nameAbove = nameH * 0.55
    let textPt = CGFloat(em)
    let lineSpacingPt = max(2, textPt * 0.42)
    let presetSuffix = TextScale.presetLabel(percent).map { " · \($0)" } ?? ""
    let opacityFrac = Double(windowOpacity) / 100.0

    return VStack(alignment: .leading, spacing: 6) {
      Text(L10n.tr(.previewPortraitTitle))
        .font(.caption).foregroundStyle(.secondary)

      ZStack(alignment: .topLeading) {
        VStack(alignment: .leading, spacing: 0) {
          if twoCol {
            HStack(alignment: .top, spacing: 0) {
              Text(Self.previewCn)
                .font(.system(size: textPt))
                .lineSpacing(lineSpacingPt)
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, alignment: .leading)
              Rectangle()
                .fill(Theme.accent.opacity(0.35))
                .frame(width: 1)
                .padding(.horizontal, CGFloat(colGap / 2))
              previewJpView(size: textPt)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
          } else if bilingual {
            Text(Self.previewCn)
              .font(.system(size: textPt))
              .lineSpacing(lineSpacingPt)
              .foregroundStyle(.white)
            Rectangle()
              .fill(Theme.accent.opacity(0.35))
              .frame(height: 1)
              .padding(.vertical, 9)
            previewJpView(size: textPt)
              .frame(maxWidth: .infinity, alignment: .leading)
          } else if lang == .jp {
            previewJpView(size: textPt)
              .frame(maxWidth: .infinity, alignment: .leading)
          } else {
            Text(Self.previewCn)
              .font(.system(size: textPt))
              .lineSpacing(lineSpacingPt)
              .foregroundStyle(.white)
          }
        }
        .padding(.horizontal, pad)
        .padding(.top, pad * 1.25)
        .padding(.bottom, pad * 0.65)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
          RoundedRectangle(cornerRadius: CGFloat(14.0 * s))
            .fill(Self.windowColor.opacity(opacityFrac))
            .overlay(
              RoundedRectangle(cornerRadius: CGFloat(14.0 * s))
                .stroke(Theme.accent.opacity(0.45), lineWidth: 1))
        )
        .padding(.top, nameAbove)

        Text(Self.previewSpeaker)
          .font(.system(size: CGFloat(25.0 * s * t), weight: .semibold))
          .foregroundStyle(Theme.gold)
          .padding(.horizontal, pad)
          .frame(height: nameH)
          .background(
            RoundedRectangle(cornerRadius: CGFloat(8.0 * s))
              .fill(Self.nameplateColor)
              .overlay(
                RoundedRectangle(cornerRadius: CGFloat(8.0 * s))
                  .stroke(Theme.accent.opacity(0.45), lineWidth: 1))
          )
          .padding(.leading, pad)
      }

      Text(
        L10n.tr(
          .previewPortraitMeta, percent, presetSuffix, lines, capChars,
          twoCol
            ? L10n.tr(.previewLayoutTwoCol)
            : (bilingual ? L10n.tr(.previewLayoutStacked) : L10n.tr(.previewLayoutSingle)),
          windowOpacity)
      )
      .font(.caption2)
      .foregroundStyle(.secondary)
    }
    .padding(.top, 4)
  }
}

// MARK: - Main ConfigView

public struct ConfigView: View {
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject var ai: AiLearningController
  @ObservedObject private var l10n = L10nStore.shared
  private var syncManager: CloudSyncManager?
  private var explicitSession: GameSession?

  @State private var category: ConfigCategory
  @State private var showFeedbackDialog = false

  public init(
    settingsStore: SettingsStore,
    ai: AiLearningController,
    syncManager: CloudSyncManager? = nil,
    session: GameSession? = nil,
    initialCategory: ConfigCategory = .all
  ) {
    self.settingsStore = settingsStore
    self.ai = ai
    self.syncManager = syncManager
    self.explicitSession = session
    self._category = State(initialValue: initialCategory)
  }

  private var effectiveSession: GameSession? {
    explicitSession ?? ai.activeSession
  }

  private func binding<T>(_ kp: WritableKeyPath<AppSettings, T>) -> Binding<T> {
    Binding(
      get: { settingsStore.settings[keyPath: kp] },
      set: { v in settingsStore.update { $0[keyPath: kp] = v } })
  }

  private func intSlider(
    _ kp: WritableKeyPath<AppSettings, Int>, _ range: ClosedRange<Double>, step: Double
  ) -> some View {
    Slider(
      value: Binding(
        get: { Double(settingsStore.settings[keyPath: kp]) },
        set: { v in settingsStore.update { $0[keyPath: kp] = Int(v.rounded()) } }),
      in: range, step: step
    )
    .tint(Theme.accent)
  }

  public var body: some View {
    let s = settingsStore.settings
    ZStack {
      VStack(spacing: 0) {
        // Sticky top category filter tabs
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(ConfigCategory.allCases) { tab in
              let selected = (category == tab)
              Button {
                category = tab
              } label: {
                Text(tab.label)
                  .font(.system(size: 13, weight: selected ? .semibold : .regular))
                  .foregroundStyle(selected ? Color.black : .white)
                  .padding(.horizontal, 14)
                  .padding(.vertical, 8)
                  .frame(minHeight: 38)
                  .background(
                    Capsule()
                      .fill(selected ? Theme.accent : Color.white.opacity(0.08))
                      .overlay(
                        Capsule().stroke(
                          selected ? Theme.accent : Theme.accent.opacity(0.32), lineWidth: 1))
                  )
              }
              .buttonStyle(.plain)
            }
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 8)
        }
        .background(Theme.bgTop.opacity(0.95))

        Divider().overlay(Color.white.opacity(0.12))

        ScrollViewReader { proxy in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
              Color.clear.frame(height: 0).id("config-top")

              if category == .all || category == .textDisplay {
                textAndDisplayCard(s)
                fontSizeCard(s)
                windowAndGalleryCard(s)
              }

              if category == .all || category == .audio {
                audioCard
              }

              if category == .all || category == .ai {
                aiLearningSection(s)
              }

              if let syncManager, category == .all || category == .cloudSync {
                CloudSyncSettingsSection(syncManager: syncManager, settingsStore: settingsStore)
              }

              if category == .all || category == .about {
                aboutCard
                agentFeedbackCard(s)
              }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
          }
          .onChange(of: category) {
            proxy.scrollTo("config-top", anchor: .top)
          }
        }
      }

      if showFeedbackDialog {
        AgentFeedbackDialog(
          settingsStore: settingsStore,
          onDismiss: { showFeedbackDialog = false },
          currentVersion: AgentFeedbackHelper.currentVersion,
          session: effectiveSession
        )
      }
    }
    .preferredColorScheme(.dark)
  }

  // MARK: - Text & Display Sections

  private func textAndDisplayCard(_ s: AppSettings) -> some View {
    configCard(title: L10n.tr(.cfgCardTextReading)) {
      VStack(alignment: .leading, spacing: 6) {
        Text(L10n.tr(.appLanguageTitle)).font(.subheadline).foregroundStyle(.white)
        WrapLayout(spacing: 8, lineSpacing: 8) {
          ForEach(AppLanguage.allCases) { choice in
            let selected = (s.appLanguage == choice)
            Button {
              settingsStore.update { $0.appLanguage = choice }
            } label: {
              Text(choice.displayName(in: l10n.resolved))
                .font(.system(size: 13, weight: selected ? .semibold : .regular))
                .foregroundStyle(selected ? Color.black : .white)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(
                  Capsule()
                    .fill(selected ? Theme.accent : Color.white.opacity(0.08))
                    .overlay(
                      Capsule().stroke(
                        selected ? Theme.accent : Theme.accent.opacity(0.32), lineWidth: 1))
                )
            }
            .buttonStyle(.plain)
          }
        }
      }

      VStack(alignment: .leading, spacing: 4) {
        Text(
          L10n.tr(
            .cfgTextSpeed,
            s.instantText
              ? L10n.tr(.cfgTextSpeedInstant)
              : L10n.tr(.cfgTextSpeedRate, s.textSpeed))
        )
        .font(.subheadline).foregroundStyle(.white)
        intSlider(\.textSpeed, 5...Double(AppSettings.textSpeedInstant), step: 5)
      }

      VStack(alignment: .leading, spacing: 4) {
        Text(L10n.tr(.cfgAutoDelay, String(format: "%.1f", Double(s.autoDelayMs) / 1000)))
          .font(.subheadline).foregroundStyle(.white)
        intSlider(\.autoDelayMs, 300...6000, step: 100)
      }

      Toggle(L10n.tr(.cfgSkipUnread), isOn: binding(\.skipAll))
        .tint(Theme.accent)

      VStack(alignment: .leading, spacing: 6) {
        Text(L10n.tr(.cfgScriptLang)).font(.subheadline).foregroundStyle(.white)
        Picker(L10n.tr(.cfgScriptLang), selection: binding(\.lang)) {
          ForEach(DisplayLang.allCases, id: \.self) {
            Text($0.longLabel).tag($0)
          }
        }
        .pickerStyle(.segmented)
      }

      VStack(alignment: .leading, spacing: 6) {
        Text(L10n.tr(.cfgFurigana)).font(.subheadline).foregroundStyle(.white)
        Picker(L10n.tr(.cfgFurigana), selection: binding(\.furiganaMode)) {
          ForEach(FuriganaMode.allCases, id: \.self) {
            Text($0.label).tag($0)
          }
        }
        .pickerStyle(.segmented)
        Text(L10n.tr(.cfgFuriganaDesc))
          .font(.caption2).foregroundStyle(.secondary)
      }

      VStack(alignment: .leading, spacing: 6) {
        Text(L10n.tr(.cfgWindowMode)).font(.subheadline).foregroundStyle(.white)
        Picker(L10n.tr(.cfgWindowMode), selection: binding(\.windowMode)) {
          Text(L10n.tr(.windowModeAdv)).tag(WindowMode.adv)
          Text(L10n.tr(.windowModeNovel)).tag(WindowMode.novel)
        }
        .pickerStyle(.segmented)
      }
    }
  }

  private func fontSizeCard(_ s: AppSettings) -> some View {
    let p = s.textScale
    let label = TextScale.presetLabel(p) ?? ""
    return configCard(title: L10n.tr(.cfgCardFontSize)) {
      Text(L10n.tr(.cfgFontScaleValue, p, label.isEmpty ? "" : " · \(label)"))
        .font(.subheadline.weight(.medium)).foregroundStyle(.white)

      // Presets: 85% / 100% / 115% / 130% / 145%
      HStack(spacing: 6) {
        ForEach(AppSettings.textScalePresets, id: \.0) { preset, name in
          let active = (p == preset)
          Button {
            settingsStore.update {
              $0.textScale = preset
              $0.deckTextScale = preset
            }
          } label: {
            Text("\(preset)% \(name)")
              .font(.system(size: 12, weight: .semibold))
              .lineLimit(1)
              .minimumScaleFactor(0.75)
              .foregroundStyle(active ? Color.black : .white)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 7)
              .background(
                Capsule()
                  .fill(active ? Theme.accent : Color.white.opacity(0.08))
                  .overlay(
                    Capsule().stroke(Theme.accent.opacity(active ? 0 : 0.3), lineWidth: 1))
              )
          }
          .buttonStyle(.plain)
        }
      }

      // [-] [Slider 70..150] [+]
      HStack(spacing: 10) {
        stepButton("−", enabled: p > TextScale.min) {
          settingsStore.update {
            let next = WA2Layout.textScaleStep($0.textScale, up: false)
            $0.textScale = next
            $0.deckTextScale = next
          }
        }
        Slider(
          value: Binding(
            get: { Double(settingsStore.settings.textScale) },
            set: { v in
              let stepped = Int((v / Double(TextScale.step)).rounded()) * TextScale.step
              settingsStore.update {
                $0.textScale = stepped
                $0.deckTextScale = stepped
              }
            }),
          in: Double(TextScale.min)...Double(TextScale.max),
          step: Double(TextScale.step)
        )
        .tint(Theme.accent)
        stepButton("+", enabled: p < TextScale.max) {
          settingsStore.update {
            let next = WA2Layout.textScaleStep($0.textScale, up: true)
            $0.textScale = next
            $0.deckTextScale = next
          }
        }
      }

      FontPreviewCard(
        percent: s.textScale, windowOpacity: s.windowOpacity, lang: s.lang,
        furiganaMode: s.furiganaMode)
    }
  }

  private func windowAndGalleryCard(_ s: AppSettings) -> some View {
    configCard(title: L10n.tr(.cfgCardWindowOrientation)) {
      VStack(alignment: .leading, spacing: 8) {
        Text(L10n.tr(.cfgWindowOpacity, s.windowOpacity))
          .font(.subheadline).foregroundStyle(.white)
        HStack(spacing: 8) {
          ForEach(
            [
              (85, L10n.tr(.opacityClear)),
              (70, L10n.tr(.opacityOriginal)),
              (50, L10n.tr(.opacityTranslucent)),
            ], id: \.0
          ) { preset in
            let active = s.windowOpacity == preset.0
            Button {
              settingsStore.update { $0.windowOpacity = preset.0 }
            } label: {
              Text("\(preset.1) \(preset.0)%")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(active ? Color.black : .white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 7)
                .background(
                  Capsule().fill(active ? Theme.accent : Color.white.opacity(0.08)))
            }
            .buttonStyle(.plain)
          }
        }
        intSlider(\.windowOpacity, 20...100, step: 5)
      }

      VStack(alignment: .leading, spacing: 6) {
        Text(L10n.tr(.cfgOrientation)).font(.subheadline).foregroundStyle(.white)
        Picker(L10n.tr(.cfgOrientation), selection: binding(\.orientation)) {
          ForEach(OrientationMode.allCases, id: \.self) { Text($0.label).tag($0) }
        }
        .pickerStyle(.segmented)
        Text(L10n.tr(.cfgOrientationHint))
          .font(.caption2).foregroundStyle(.secondary)
      }

      Toggle(L10n.tr(.cfgGalleryShowAll), isOn: binding(\.galleryShowAll))
        .tint(Theme.accent)
    }
  }

  // MARK: - Audio Section

  private var audioCard: some View {
    configCard(title: L10n.tr(.cfgCardAudio)) {
      volumeRow(L10n.tr(.audioBgm), \.bgmVolume)
      volumeRow(L10n.tr(.audioSe), \.seVolume)
      volumeRow(L10n.tr(.audioVoice), \.voiceVolume)
    }
  }

  private func volumeRow(_ title: String, _ kp: WritableKeyPath<AppSettings, Int>) -> some View {
    HStack {
      Text(title).font(.subheadline).foregroundStyle(.white).frame(width: 92, alignment: .leading)
      intSlider(kp, 0...100, step: 1)
      Text("\(settingsStore.settings[keyPath: kp])")
        .font(.subheadline.monospacedDigit())
        .foregroundStyle(.secondary)
        .frame(width: 36, alignment: .trailing)
    }
  }

  // MARK: - AI Learning Section

  private func aiLearningSection(_ s: AppSettings) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      OfflinePackCard(controller: ai)

      configCard(title: L10n.tr(.cfgCardAiInGame)) {
        Toggle(
          isOn: Binding(
            get: { settingsStore.settings.aiTapToAnalyze },
            set: { v in settingsStore.update { $0.aiTapToAnalyze = v } })
        ) {
          VStack(alignment: .leading, spacing: 2) {
            Text(L10n.tr(.cfgTapToAnalyze))
              .font(.subheadline).foregroundStyle(.white)
            Text(L10n.tr(.cfgTapToAnalyzeDesc))
              .font(.caption2).foregroundStyle(.secondary)
          }
        }
        .tint(Theme.accent)

        Toggle(
          isOn: Binding(
            get: { settingsStore.settings.aiPrefetchEnabled || ai.aiPrefetchEnabled },
            set: { v in
              ai.aiPrefetchEnabled = v
              settingsStore.update { $0.aiPrefetchEnabled = v }
            })
        ) {
          VStack(alignment: .leading, spacing: 2) {
            Text(L10n.tr(.cfgPrefetchTitle))
              .font(.subheadline).foregroundStyle(.white)
            Text(L10n.tr(.cfgPrefetchDesc, ai.prefetchedCount, ai.prefetchHitCount))
              .font(.caption2).foregroundStyle(.secondary)
          }
        }
        .tint(Theme.accent)
      }

      // Online AI provider & Persona cards (from AiSettingsSection without duplicating OfflinePackCard)
      AiOnlineAndPersonaCards(controller: ai)
    }
  }

  // MARK: - About & Agent Feedback Section

  private var aboutCard: some View {
    configCard(title: L10n.tr(.aboutSectionTitle)) {
      Text(L10n.tr(.aboutCurrentVersion, AgentFeedbackHelper.currentVersion))
        .font(.subheadline)
        .foregroundStyle(.white)
    }
  }

  private func agentFeedbackCard(_ s: AppSettings) -> some View {
    let email = s.agentFeedbackEmail
    let err = email.isEmpty ? nil : AgentFeedbackHelper.validateEmail(email)
    return configCard(title: L10n.tr(.cfgCardFeedback)) {
      HStack {
        VStack(alignment: .leading, spacing: 3) {
          Text(L10n.tr(.cfgFeedbackSubtitle))
            .font(.subheadline.weight(.medium)).foregroundStyle(.white)
          Text(
            email.isEmpty
              ? L10n.tr(.cfgFeedbackEmailNotSet)
              : (err == nil ? "✓ \(email)" : L10n.tr(.cfgFeedbackEmailInvalid))
          )
          .font(.caption)
          .foregroundStyle(
            email.isEmpty
              ? .secondary
              : (err == nil ? Color(red: 0.56, green: 0.83, blue: 0.66) : Theme.danger)
          )
          .lineLimit(1)
        }
        Spacer()
        Button(L10n.tr(.cfgFeedbackComposeBtn)) {
          showFeedbackDialog = true
        }
        .buttonStyle(.borderedProminent)
      }
    }
  }

  // MARK: - Card & Button Helpers

  private func configCard<Content: View>(
    title: String, @ViewBuilder content: () -> Content
  ) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(title)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(.white)
      content()
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(
      RoundedRectangle(cornerRadius: 14)
        .fill(Theme.panel.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.white.opacity(0.10), lineWidth: 1))
    )
  }

  private func stepButton(_ label: String, enabled: Bool, action: @escaping () -> Void) -> some View
  {
    Button(action: action) {
      Text(label)
        .font(.system(size: 20, weight: .semibold))
        .foregroundStyle(enabled ? .white : .white.opacity(0.3))
        .frame(width: 44, height: 44)
        .background(
          RoundedRectangle(cornerRadius: 10)
            .fill(Color.white.opacity(enabled ? 0.10 : 0.04))
            .overlay(
              RoundedRectangle(cornerRadius: 10)
                .stroke(Theme.accent.opacity(enabled ? 0.4 : 0.12), lineWidth: 1))
        )
    }
    .buttonStyle(.plain)
    .disabled(!enabled)
  }
}

/// Online AI provider + Persona cards rendered below `OfflinePackCard` in `ConfigView`.
private struct AiOnlineAndPersonaCards: View {
  @ObservedObject var controller: AiLearningController
  @ObservedObject private var l10n = L10nStore.shared

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      VStack(alignment: .leading, spacing: 10) {
        Text(L10n.tr(.aiOnlineTitle))
          .font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)

        Picker(L10n.tr(.aiProviderLabel), selection: $controller.settings.providerType) {
          Text("Gemini API").tag(AiProviderSettings.providerGemini)
          Text("Vertex AI").tag(AiProviderSettings.providerVertex)
          Text(L10n.tr(.aiProviderOpenAI)).tag(AiProviderSettings.providerOpenAI)
        }
        .pickerStyle(.segmented)

        HStack(spacing: 6) {
          ForEach(AiProviderSettings.modelPresets, id: \.self) { m in
            Button {
              controller.settings.model = m
            } label: {
              Text(m)
                .font(.caption.weight(.semibold))
                .foregroundStyle(controller.settings.model == m ? Color.black : .white)
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(
                  Capsule().fill(
                    controller.settings.model == m ? Theme.accent : Color.white.opacity(0.08)))
            }
            .buttonStyle(.plain)
          }
        }

        TextField(L10n.tr(.aiModelPlaceholder), text: $controller.settings.model)
          .textFieldStyle(.roundedBorder)
          .textInputAutocapitalization(.never).autocorrectionDisabled()

        TextField(L10n.tr(.aiBaseUrlPlaceholder), text: $controller.settings.customBaseUrl)
          .textFieldStyle(.roundedBorder)
          .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)

        switch controller.settings.providerType {
        case AiProviderSettings.providerVertex:
          Picker(L10n.tr(.aiAuthLabel), selection: $controller.settings.vertexAuthMode) {
            Text("Access Token").tag(AiProviderSettings.vertexAccessToken)
            Text("Express Key").tag(AiProviderSettings.vertexExpress)
            Text(L10n.tr(.aiVertexSaJson)).tag(AiProviderSettings.vertexServiceAccount)
          }
          .pickerStyle(.segmented)
          TextField(L10n.tr(.aiProjectPlaceholder), text: $controller.settings.vertexProject)
            .textFieldStyle(.roundedBorder).textInputAutocapitalization(.never)
          TextField(L10n.tr(.aiLocationPlaceholder), text: $controller.settings.vertexLocation)
            .textFieldStyle(.roundedBorder).textInputAutocapitalization(.never)
          if controller.settings.vertexAuthMode == AiProviderSettings.vertexAccessToken {
            SecureField("Access Token", text: $controller.settings.vertexAccessTokenValue)
              .textFieldStyle(.roundedBorder)
          } else if controller.settings.vertexAuthMode == AiProviderSettings.vertexExpress {
            SecureField("Express API Key", text: $controller.settings.vertexApiKey)
              .textFieldStyle(.roundedBorder)
          } else {
            TextField(
              L10n.tr(.aiVertexSaJson), text: $controller.settings.vertexServiceAccountJson,
              axis: .vertical
            )
            .textFieldStyle(.roundedBorder)
            .lineLimit(3...6).font(.caption.monospaced())
          }
        case AiProviderSettings.providerOpenAI:
          SecureField("API Key (Bearer)", text: $controller.settings.openAIApiKey)
            .textFieldStyle(.roundedBorder)
        default:
          SecureField("Gemini API Key", text: $controller.settings.geminiApiKey)
            .textFieldStyle(.roundedBorder)
          Picker(L10n.tr(.aiProxyAuthLabel), selection: $controller.settings.proxyAuthStyle) {
            Text("x-goog-api-key").tag(AiProviderSettings.authHeader)
            Text("Bearer").tag(AiProviderSettings.authBearer)
            Text("?key=").tag(AiProviderSettings.authQuery)
          }
          .pickerStyle(.segmented)
        }

        TextField(
          L10n.tr(.aiExtraHeadersPlaceholder), text: $controller.settings.extraHeaders,
          axis: .vertical
        )
        .textFieldStyle(.roundedBorder)
        .lineLimit(1...4).font(.caption.monospaced()).textInputAutocapitalization(.never)

        Text(
          "Endpoint: \(AiEndpoints.redactURL(AiEndpoints.generateContentURL(controller.settings)))"
        )
        .font(.caption2).foregroundStyle(.secondary).lineLimit(2)

        Stepper(
          L10n.tr(
            .aiThinkingStepper,
            controller.settings.thinkingBudget < 0
              ? L10n.tr(.defaultLabel) : "\(controller.settings.thinkingBudget)"),
          value: $controller.settings.thinkingBudget, in: -1...8192, step: 256)
        Toggle(L10n.tr(.aiCacheToggle), isOn: $controller.settings.cacheEnabled)
          .tint(Theme.accent)

        WrapLayout(spacing: 8, lineSpacing: 6) {
          Button(L10n.tr(.aiTestBtn)) { controller.testConnection() }
            .buttonStyle(.borderedProminent)
          Button(L10n.tr(.aiSampleBtn)) { controller.openSample(session: controller.activeSession) }
            .buttonStyle(.bordered)
        }
        if let r = controller.connectionResult {
          Text(r).font(.caption)
            .foregroundStyle(
              r.hasPrefix("✅") ? Color(red: 0.56, green: 0.83, blue: 0.66) : Theme.danger)
        }
        if let err = controller.settings.validationError {
          Text("ℹ " + err).font(.caption).foregroundStyle(.orange)
        }
      }
      .padding(14)
      .background(
        RoundedRectangle(cornerRadius: 14)
          .fill(Theme.panel.opacity(0.9))
          .overlay(
            RoundedRectangle(cornerRadius: 14).stroke(Color.white.opacity(0.10), lineWidth: 1))
      )

      VStack(alignment: .leading, spacing: 10) {
        Text(L10n.tr(.aiPersonaCardTitle))
          .font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
        Picker(L10n.tr(.aiPersonaLabel), selection: $controller.settings.personaId) {
          ForEach(AiPersona.presets) { p in
            Text(p.id == "custom" ? L10n.tr(.custom) : p.localizedShortName).tag(p.id)
          }
        }
        .pickerStyle(.segmented)
        if controller.settings.personaId == "custom" {
          TextField(
            L10n.tr(.aiPersonaNamePlaceholder), text: $controller.settings.customPersonaName
          )
          .textFieldStyle(.roundedBorder)
          TextField(
            L10n.tr(.aiPersonaSoulPlaceholder), text: $controller.settings.customPersonaSoul,
            axis: .vertical
          )
          .textFieldStyle(.roundedBorder)
          .lineLimit(2...5)
        } else {
          Text(controller.settings.persona.soul).font(.caption).foregroundStyle(.secondary)
        }
        Button(L10n.tr(.aiClearCacheBtn, controller.cache.count)) {
          controller.cache.clear()
        }
        .buttonStyle(.bordered)
      }
      .padding(14)
      .background(
        RoundedRectangle(cornerRadius: 14)
          .fill(Theme.panel.opacity(0.9))
          .overlay(
            RoundedRectangle(cornerRadius: 14).stroke(Color.white.opacity(0.10), lineWidth: 1))
      )
    }
  }
}
