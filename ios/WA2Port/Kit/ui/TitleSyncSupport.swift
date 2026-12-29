// Copyright 2026 Google LLC
//
// Title screen one-tap 「同步存档 Sync Saves」: latest local save timestamp
// resolution / formatting, provider readiness dispatch (Google Drive or WebDAV
// -> immediate `syncNow()`, unconfigured -> Config ▸ Cloud Sync), post-sync /
// post-conflict save refresh, non-blocking result feedback, and the hero pill.

import Foundation
import SwiftUI

/// What a tap on the title 「同步存档」 button does.
public enum TitleSyncAction: Equatable, Sendable {
  /// The active provider (Google Drive or WebDAV) is connected: sync immediately in place.
  case syncNow
  /// No provider is connected yet: open Config directly on the Cloud Sync tab.
  case openCloudSyncSettings
  /// A sync or conflict resolution is already running: ignore duplicate taps.
  case busy
}

/// Non-blocking result banner shown on the title screen after a one-tap sync.
public struct TitleSyncFeedback: Equatable, Sendable {
  public let message: String
  public let isError: Bool

  public init(message: String, isError: Bool) {
    self.message = message
    self.isError = isError
  }
}

/// Pure helpers behind the title 「同步存档」 button.
public enum TitleSyncSupport {
  /// Resolves the tap action from the active provider's readiness.
  public static func action(isConnected: Bool, isBusy: Bool) -> TitleSyncAction {
    if isBusy { return .busy }
    return isConnected ? .syncNow : .openCloudSyncSettings
  }

  /// Resolves the tap action for `manager`'s active provider (Google Drive or WebDAV).
  @MainActor
  public static func action(for manager: CloudSyncManager, extraBusy: Bool = false)
    -> TitleSyncAction
  {
    action(
      isConnected: manager.isConnected,
      isBusy: extraBusy || manager.isSyncing || manager.isResolvingConflict)
  }

  /// Timestamp (ms) of the newest local save among `auto`, `quick` and slots `1...36` — the same
  /// save the title 「继续 Continue」 button targets. Falls back to the file modification time when the
  /// save JSON carries no timestamp. `nil` when there are no local saves.
  public static func latestSaveTimestampMs(in store: SaveStore) -> Int64? {
    latestSaveTimestampMs(meta: store.latestContinuable(), store: store)
  }

  /// Resolves the display timestamp (ms) of an already-loaded latest `meta` (e.g.
  /// `AppModel.continueMeta`), falling back to the save file modification time.
  public static func latestSaveTimestampMs(meta: SlotMeta?, store: SaveStore) -> Int64? {
    guard let meta else { return nil }
    if meta.timestamp > 0 { return meta.timestamp }
    let attrs = try? FileManager.default.attributesOfItem(atPath: store.url(meta.slot).path)
    if let date = attrs?[.modificationDate] as? Date {
      let ms = Int64((date.timeIntervalSince1970 * 1000).rounded())
      if ms > 0 { return ms }
    }
    return 0
  }

  /// Concise local-time stamp: `MM-dd HH:mm` within the current year, `yyyy-MM-dd HH:mm` otherwise.
  public static func formatSaveTime(
    _ timestampMs: Int64, now: Date = Date(), timeZone: TimeZone = .current
  ) -> String {
    let date = Date(timeIntervalSince1970: Double(timestampMs) / 1000)
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = timeZone
    let sameYear = cal.component(.year, from: date) == cal.component(.year, from: now)
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = cal
    f.timeZone = timeZone
    f.dateFormat = sameYear ? "MM-dd HH:mm" : "yyyy-MM-dd HH:mm"
    return f.string(from: date)
  }

  /// Button subtitle: `最新 12-03 17:20` / `Latest 12-03 17:20` / `最新 12-03 17:20`, or `暂无存档` /
  /// `No saves` / `セーブなし` when there are no local saves.
  public static func latestSaveLabel(
    timestampMs: Int64?, now: Date = Date(), timeZone: TimeZone = .current,
    lang: ResolvedLanguage? = nil
  ) -> String {
    guard let timestampMs else { return L10n.tr(.titleSyncNoSaves, lang: lang) }
    let stamp =
      timestampMs > 0
      ? formatSaveTime(timestampMs, now: now, timeZone: timeZone)
      : L10n.tr(.syncTimeUnknown, lang: lang)
    return L10n.tr(.titleSyncLatest, lang: lang, stamp)
  }

  /// Maps a finished `syncNow()` into a banner. `nil` when the sync was cancelled / superseded
  /// without an error (e.g. the provider was switched mid-flight).
  public static func feedback(
    result: CloudSyncResult?, lastError: String?, lang: ResolvedLanguage? = nil
  ) -> TitleSyncFeedback? {
    let err = lastError?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard let result else {
      if err.isEmpty { return nil }
      return TitleSyncFeedback(message: L10n.tr(.titleSyncFailed, lang: lang, err), isError: true)
    }
    if !result.errors.isEmpty {
      let detail = result.errors.joined(separator: "\n")
      return TitleSyncFeedback(
        message: L10n.tr(.titleSyncFailed, lang: lang, detail), isError: true)
    }
    return TitleSyncFeedback(
      message: L10n.tr(.titleSyncDone, lang: lang, result.summaryText), isError: false)
  }
}

/// Drives the title 「同步存档」 button: dispatches taps, runs `syncNow()` in place, refreshes local save
/// state after every sync / conflict resolution, and publishes a transient result banner.
@MainActor
public final class TitleSyncCoordinator: ObservableObject {
  /// How long the result banner stays visible.
  nonisolated public static let feedbackDisplaySeconds: TimeInterval = 4

  public let syncManager: CloudSyncManager
  @Published public private(set) var isRunning = false
  @Published public private(set) var feedback: TitleSyncFeedback?

  /// Re-reads local saves (latest save timestamp + 「继续 Continue」).
  public var onRefreshSaves: (() -> Void)?
  /// Opens Config directly on the Cloud Sync tab.
  public var onOpenCloudSyncSettings: (() -> Void)?

  private let feedbackDisplayNs: UInt64
  private var feedbackGeneration = 0

  public init(
    syncManager: CloudSyncManager,
    feedbackDisplaySeconds: TimeInterval = TitleSyncCoordinator.feedbackDisplaySeconds
  ) {
    self.syncManager = syncManager
    self.feedbackDisplayNs = UInt64(max(0, feedbackDisplaySeconds) * 1_000_000_000)
  }

  /// Whether the button should show the spinner and reject taps.
  public var isBusy: Bool {
    isRunning || syncManager.isSyncing || syncManager.isResolvingConflict
  }

  /// The action a tap would take right now.
  public var pendingAction: TitleSyncAction {
    TitleSyncSupport.action(for: syncManager, extraBusy: isRunning)
  }

  /// Handles a tap: starts an immediate sync, opens Cloud Sync settings, or ignores the tap.
  @discardableResult
  public func tap() -> TitleSyncAction {
    let action = pendingAction
    switch action {
    case .busy:
      break
    case .openCloudSyncSettings:
      onOpenCloudSyncSettings?()
    case .syncNow:
      isRunning = true
      Task { [weak self] in
        await self?.performSync()
      }
    }
    return action
  }

  /// Runs one sync against the active provider, refreshes local saves, and posts feedback.
  @discardableResult
  public func performSync() async -> TitleSyncFeedback? {
    isRunning = true
    let result = await syncManager.syncNow()
    isRunning = false
    onRefreshSaves?()
    let fb = TitleSyncSupport.feedback(result: result, lastError: syncManager.lastError)
    show(fb)
    return fb
  }

  /// Called from `CloudSyncManager.onSyncCompleted` (auto-sync, one-tap sync, or a resolved
  /// conflict) so the title latest-save stamp and 「继续」 reflect downloaded / merged saves.
  public func handleSyncCompleted(savesChanged: Bool, systemChanged: Bool) {
    onRefreshSaves?()
  }

  public func dismissFeedback() {
    feedbackGeneration += 1
    feedback = nil
  }

  private func show(_ fb: TitleSyncFeedback?) {
    feedbackGeneration += 1
    feedback = fb
    guard fb != nil, feedbackDisplayNs > 0 else { return }
    let gen = feedbackGeneration
    let delay = feedbackDisplayNs
    Task { [weak self] in
      try? await Task.sleep(nanoseconds: delay)
      guard let self, self.feedbackGeneration == gen else { return }
      self.feedback = nil
    }
  }
}

/// Title hero pill: SF Symbol + 「同步存档」 + latest save time (spinner + 「同步中…」 while busy).
struct TitleSyncSavesButton: View {
  @ObservedObject var coordinator: TitleSyncCoordinator
  /// Observed directly so auto-sync / conflict-resolution progress updates the spinner too.
  @ObservedObject var syncManager: CloudSyncManager
  @ObservedObject private var l10n = L10nStore.shared
  /// Latest local save timestamp (ms); `nil` when there are no local saves.
  let latestSaveMs: Int64?

  var body: some View {
    let busy = coordinator.isBusy
    let subtitle =
      busy
      ? L10n.tr(.syncBadgeSyncing) : TitleSyncSupport.latestSaveLabel(timestampMs: latestSaveMs)
    Button {
      coordinator.tap()
    } label: {
      HStack(spacing: 8) {
        ZStack {
          if busy {
            ProgressView().controlSize(.small).tint(Theme.accent)
          } else {
            Image(systemName: "arrow.triangle.2.circlepath")
              .font(.system(size: 14, weight: .semibold))
          }
        }
        .frame(width: 18, height: 18)
        VStack(alignment: .leading, spacing: 1) {
          Text(L10n.tr(.titleSyncSaves))
            .font(.system(size: 13, weight: .semibold))
          Text(subtitle)
            .font(.system(size: 10.5, weight: .medium).monospacedDigit())
            .opacity(0.78)
        }
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
      }
      .foregroundStyle(Theme.accent)
      .padding(.leading, 12)
      .padding(.trailing, 14)
      .padding(.vertical, 5)
      .frame(minHeight: 36)
      .background(
        Capsule()
          .fill(Theme.accent.opacity(0.16))
          .overlay(Capsule().stroke(Theme.accent.opacity(0.65), lineWidth: 1))
      )
    }
    .buttonStyle(.plain)
    .disabled(busy)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(L10n.tr(.titleSyncSaves)), \(subtitle)")
  }
}

/// Transient, non-blocking result banner for the title one-tap sync.
struct TitleSyncFeedbackBanner: View {
  let feedback: TitleSyncFeedback
  let onDismiss: () -> Void

  var body: some View {
    let tint = feedback.isError ? Theme.danger : Theme.accent
    Button(action: onDismiss) {
      HStack(alignment: .top, spacing: 8) {
        Image(
          systemName: feedback.isError
            ? "exclamationmark.triangle.fill" : "checkmark.icloud.fill"
        )
        .foregroundStyle(tint)
        Text(feedback.message)
          .font(.system(size: 13, weight: .medium))
          .foregroundStyle(.white)
          .multilineTextAlignment(.leading)
          .lineLimit(4)
          .fixedSize(horizontal: false, vertical: true)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .background(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .fill(Color.black.opacity(0.82))
          .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
              .stroke(tint.opacity(0.55), lineWidth: 1))
      )
      .shadow(color: .black.opacity(0.4), radius: 6)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(.isStaticText)
  }
}

/// Bottom-anchored host for `TitleSyncFeedbackBanner` (never blocks title interaction).
struct TitleSyncFeedbackOverlay: View {
  @ObservedObject var coordinator: TitleSyncCoordinator

  var body: some View {
    VStack {
      Spacer()
      if let fb = coordinator.feedback {
        TitleSyncFeedbackBanner(feedback: fb) { coordinator.dismissFeedback() }
          .padding(.horizontal, 24)
          .padding(.bottom, 18)
          .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .frame(maxWidth: .infinity)
    .animation(.easeOut(duration: 0.22), value: coordinator.feedback)
  }
}
