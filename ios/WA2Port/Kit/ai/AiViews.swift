// Copyright 2026 Google LLC
//
// SwiftUI views of the AI learning module: the ✨ AI breakdown sheet
// (2-column landscape & stacked portrait with thumb-zone 3-slot bottom bar,
// interactive 0ms character/chunk ruby header, 📘 textbook vs 🔥 spoken
// evolution + 5-pill formality bar, 📦 OfflinePackOfferCard, pull-down-to-dismiss),
// OfflinePackCard + AiSettingsSection.

import SwiftUI
import UIKit
import UniformTypeIdentifiers

private enum AiPalette {
  static let scrim = Color(red: 0.024, green: 0.043, blue: 0.094)
  static let card = Color(red: 0.067, green: 0.102, blue: 0.180)
  static let cardActive = Color(red: 0.090, green: 0.149, blue: 0.290)
  static let textbook = Color(red: 0.561, green: 0.827, blue: 0.659)
  static let evolved = Color(red: 1.0, green: 0.639, blue: 0.420)
  static let error = Color(red: 1.0, green: 0.541, blue: 0.502)
  static let packTag = Color(red: 0.718, green: 0.612, blue: 1.0)
}

/// Wrapping ruby (furigana) text: ruby-bearing tokens stay grouped with reading centered above
/// base; ruby-less runs split into flowable character cells so long kana lines wrap cleanly and
/// every character is individually tappable.
///
/// Fast path: when the text is display-only (no `onSelectChar`, `highlight` or `focusCharIndex` —
/// every chunk / vocab card), tokens render directly as one `VStack(ruby, base)` per token with no
/// per-character cells, backgrounds or overlays, which keeps long breakdown lists scrolling at full
/// frame rate.
public struct RubyFlowText: View {
  let tokens: [RubyToken]
  let size: CGFloat
  let highlight: CharSpan?
  let focusCharIndex: Int?
  let onSelectChar: ((Int) -> Void)?

  private static let jaLocale = Locale(identifier: "ja")

  public init(
    tokens: [RubyToken],
    size: CGFloat = 22,
    highlight: CharSpan? = nil,
    focusCharIndex: Int? = nil,
    onSelectChar: ((Int) -> Void)? = nil
  ) {
    self.tokens = tokens
    self.size = size
    self.highlight = highlight
    self.focusCharIndex = focusCharIndex
    self.onSelectChar = onSelectChar
  }

  private struct FlowUnit: Identifiable {
    let id: Int
    let ruby: String?
    let chars: [(text: String, utf16Start: Int, utf16End: Int)]
  }

  /// True for display-only cards (no tap / highlight / focus decoration).
  var isStatic: Bool { onSelectChar == nil && highlight == nil && focusCharIndex == nil }

  private var rubySize: CGFloat { max(9, size * 0.44) }

  private func buildUnits() -> [FlowUnit] {
    var result: [FlowUnit] = []
    var nextId = 0
    for t in tokens {
      var charSlices: [(String, Int, Int)] = []
      var pos = t.span.start
      for ch in t.base {
        let s = String(ch)
        let len = s.utf16.count
        charSlices.append((s, pos, pos + len))
        pos += len
      }
      if let r = t.ruby, !r.isEmpty {
        result.append(FlowUnit(id: nextId, ruby: r, chars: charSlices))
        nextId += 1
      } else {
        for slice in charSlices {
          result.append(FlowUnit(id: nextId, ruby: nil, chars: [slice]))
          nextId += 1
        }
      }
    }
    return result
  }

  public var body: some View {
    let hasAnyRuby = tokens.contains { ($0.ruby ?? "").isEmpty == false }
    if isStatic {
      staticBody(hasAnyRuby: hasAnyRuby)
        .environment(\.locale, Self.jaLocale)
    } else {
      interactiveBody(hasAnyRuby: hasAnyRuby)
        .environment(\.locale, Self.jaLocale)
    }
  }

  // MARK: Fast display-only path

  @ViewBuilder
  private func staticBody(hasAnyRuby: Bool) -> some View {
    if tokens.count <= 2 {
      HStack(alignment: .bottom, spacing: 0) {
        ForEach(Array(tokens.enumerated()), id: \.offset) { _, t in
          staticToken(t, hasAnyRuby: hasAnyRuby)
        }
      }
    } else {
      WrapLayout(spacing: 0, lineSpacing: 4) {
        ForEach(Array(tokens.enumerated()), id: \.offset) { _, t in
          staticToken(t, hasAnyRuby: hasAnyRuby)
        }
      }
    }
  }

  private func staticToken(_ t: RubyToken, hasAnyRuby: Bool) -> some View {
    let ruby = t.ruby ?? ""
    return VStack(spacing: 1) {
      if hasAnyRuby {
        Text(ruby.isEmpty ? " " : ruby)
          .font(.system(size: rubySize))
          .foregroundStyle(.secondary)
          .lineLimit(1)
          .fixedSize()
          .opacity(ruby.isEmpty ? 0 : 1)
      }
      Text(t.base)
        .font(.system(size: size, weight: .medium))
        .foregroundStyle(.white)
        .padding(.horizontal, 0.5)
        .padding(.bottom, 2)
    }
    .padding(.horizontal, ruby.isEmpty ? 0 : 1.5)
  }

  // MARK: Interactive sentence header path

  private func interactiveBody(hasAnyRuby: Bool) -> some View {
    WrapLayout(spacing: 0, lineSpacing: 4) {
      ForEach(buildUnits()) { u in
        VStack(spacing: 1) {
          if hasAnyRuby {
            Text(u.ruby ?? " ")
              .font(.system(size: rubySize))
              .foregroundStyle(.secondary)
              .lineLimit(1)
              .fixedSize()
              .opacity(u.ruby == nil ? 0 : 1)
          }
          HStack(spacing: 0) {
            ForEach(Array(u.chars.enumerated()), id: \.offset) { _, c in
              let inChunk =
                highlight.map { !$0.isEmpty && c.utf16Start < $0.end && $0.start < c.utf16End }
                ?? false
              let isFocus =
                focusCharIndex.map { $0 >= c.utf16Start && $0 < c.utf16End } ?? false
              if let onSelectChar {
                Button {
                  onSelectChar(c.utf16Start)
                } label: {
                  charCell(c.text, inChunk: inChunk, isFocus: isFocus)
                }
                .buttonStyle(.plain)
              } else {
                charCell(c.text, inChunk: inChunk, isFocus: isFocus)
              }
            }
          }
        }
        .padding(.horizontal, u.ruby != nil ? 1.5 : 0)
      }
    }
  }

  @ViewBuilder
  private func charCell(_ text: String, inChunk: Bool, isFocus: Bool) -> some View {
    let cell = Text(text)
      .font(.system(size: size, weight: .medium))
      .foregroundStyle(.white)
      .padding(.horizontal, 0.5)
      .padding(.bottom, 2)
    if inChunk || isFocus {
      cell
        .background(
          RoundedRectangle(cornerRadius: 4)
            .fill(inChunk ? Theme.accent.opacity(0.28) : Color.clear)
        )
        .overlay(alignment: .bottom) {
          if isFocus {
            Rectangle().fill(Theme.gold).frame(height: 2.5)
          }
        }
    } else {
      cell
    }
  }
}

/// Simple flow layout (iOS 16+ Layout protocol) with a per-pass size cache so
/// each subview is measured once per layout instead of twice per scroll frame.
public struct WrapLayout: Layout {
  var spacing: CGFloat
  var lineSpacing: CGFloat

  public init(spacing: CGFloat = 6, lineSpacing: CGFloat = 6) {
    self.spacing = spacing
    self.lineSpacing = lineSpacing
  }

  public struct Cache {
    var sizes: [CGSize] = []
  }

  public func makeCache(subviews: Subviews) -> Cache {
    Cache(sizes: subviews.map { $0.sizeThatFits(.unspecified) })
  }

  public func updateCache(_ cache: inout Cache, subviews: Subviews) {
    cache.sizes = subviews.map { $0.sizeThatFits(.unspecified) }
  }

  /// Size of subview `idx`, clamped so an item wider than the line wraps
  /// within the available width instead of overflowing it.
  private func size(
    of idx: Int, subviews: Subviews, maxWidth: CGFloat, cache: Cache
  ) -> CGSize {
    let s = subviews[idx]
    let ideal = idx < cache.sizes.count ? cache.sizes[idx] : s.sizeThatFits(.unspecified)
    if maxWidth.isFinite && ideal.width > maxWidth {
      return s.sizeThatFits(ProposedViewSize(width: maxWidth, height: nil))
    }
    return ideal
  }

  public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache)
    -> CGSize
  {
    let maxW = proposal.width ?? .infinity
    var x: CGFloat = 0
    var y: CGFloat = 0
    var lineH: CGFloat = 0
    var widest: CGFloat = 0
    for idx in subviews.indices {
      let sz = size(of: idx, subviews: subviews, maxWidth: maxW, cache: cache)
      if x > 0 && x + sz.width > maxW {
        y += lineH + lineSpacing
        x = 0
        lineH = 0
      }
      x += sz.width + spacing
      widest = max(widest, x)
      lineH = max(lineH, sz.height)
    }
    return CGSize(width: min(widest, maxW), height: y + lineH)
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache
  ) {
    var x = bounds.minX
    var y = bounds.minY
    var lineH: CGFloat = 0
    for idx in subviews.indices {
      let sz = size(of: idx, subviews: subviews, maxWidth: bounds.width, cache: cache)
      if x > bounds.minX && x + sz.width > bounds.maxX {
        y += lineH + lineSpacing
        x = bounds.minX
        lineH = 0
      }
      subviews[idx].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(sz))
      x += sz.width + spacing
      lineH = max(lineH, sz.height)
    }
  }
}

struct FormalityBar: View {
  let level: Int
  var body: some View {
    HStack(spacing: 3) {
      ForEach(1...5, id: \.self) { i in
        Capsule().fill(i <= level ? AiPalette.evolved : Color.white.opacity(0.18))
          .frame(width: 16, height: 6)
      }
    }
    .accessibilityLabel(L10n.tr(.aiFormalityA11y, level))
  }
}

struct Chip: View {
  let text: String
  var color: Color = Theme.accent
  var body: some View {
    Text(text).font(.caption2.weight(.semibold))
      .padding(.horizontal, 7).padding(.vertical, 3)
      .background(color.opacity(0.18), in: Capsule())
      .foregroundStyle(color)
  }
}

private func formatPackProgress(done: Int64, total: Int64) -> String {
  let doneMb = Double(max(0, done)) / 1_048_576
  if total > 0 {
    let totalMb = Double(total) / 1_048_576
    let pct = min(100, max(0, Int((Double(done) * 100.0 / Double(total)).rounded())))
    return L10n.tr(.aiPackProgressFormat, doneMb, totalMb, pct)
  }
  return L10n.tr(.aiPackProgressUnknownFormat, doneMb)
}

/// Top card of AI Learning settings: installed coverage, resumable download progress, or 1-tap
/// download/delete.
public struct OfflinePackCard: View {
  @ObservedObject var controller: AiLearningController
  @ObservedObject private var l10n = L10nStore.shared
  @State private var showPackImporter = false
  @State private var confirmDelete = false

  public init(controller: AiLearningController) {
    self.controller = controller
  }

  public var body: some View {
    let partial = controller.partialPackBytes
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text(L10n.tr(.aiPackCardTitle))
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(.white)
        Spacer()
        if controller.packInstalled {
          Chip(text: L10n.tr(.aiPackInstalledBadge), color: AiPalette.textbook)
        }
      }

      if let p = controller.downloadProgress {
        Text(L10n.tr(controller.packInstalled ? .aiPackUpdating : .aiPackDownloading))
          .font(.caption).foregroundStyle(Theme.accent)
        ProgressView(value: p).tint(Theme.accent)
        Text(
          formatPackProgress(
            done: controller.downloadedBytes, total: controller.totalDownloadBytes)
        )
        .font(.caption2).foregroundStyle(.secondary)
      } else if controller.packInstalled {
        Text("✓ " + controller.packSummary)
          .font(.subheadline.weight(.medium))
          .foregroundStyle(AiPalette.textbook)
        Text(L10n.tr(.aiPackOfflineBenefit))
          .font(.caption).foregroundStyle(.secondary)
        if controller.checkingPackUpdate {
          HStack(spacing: 6) {
            ProgressView()
              .controlSize(.small)
              .tint(Theme.accent)
            Text(L10n.tr(.aiPackCheckingUpdate))
              .font(.caption).foregroundStyle(Theme.accent)
          }
        } else if let u = controller.packUpdateInfo {
          if u.sizeBytes > 0 {
            Text(L10n.tr(.aiPackUpdateAvailableSize, Double(u.sizeBytes) / 1_048_576))
              .font(.caption.weight(.medium))
              .foregroundStyle(Theme.gold)
          } else {
            Text(L10n.tr(.aiPackUpdateAvailable))
              .font(.caption.weight(.medium))
              .foregroundStyle(Theme.gold)
          }
        } else if controller.packUpdateChecked && controller.packError == nil {
          Text("✓ " + L10n.tr(.aiPackUpToDate))
            .font(.caption).foregroundStyle(.secondary)
        }
      } else {
        Text(L10n.tr(.aiPackDownloadIntro, AiPackRelease.bytes / 1_048_576))
          .font(.caption).foregroundStyle(.secondary)
        if partial > 0 {
          Text(L10n.tr(.aiPackResumeHint, Double(partial) / 1_048_576))
            .font(.caption).foregroundStyle(Theme.gold)
        }
      }

      if let err = controller.packError {
        Text("✗ " + err).font(.caption).foregroundStyle(AiPalette.error)
        if controller.packInstalled && controller.downloadProgress == nil {
          Text(L10n.tr(.aiPackStillUsingInstalled))
            .font(.caption2).foregroundStyle(.secondary)
        }
      }

      WrapLayout(spacing: 8, lineSpacing: 6) {
        if controller.downloadProgress != nil || controller.checkingPackUpdate {
          Button(
            L10n.tr(controller.checkingPackUpdate ? .cancel : .aiPackCancelDownload)
          ) {
            controller.cancelDownload()
          }
          .buttonStyle(.bordered)
        } else if controller.packInstalled {
          if !confirmDelete {
            if controller.packUpdateInfo != nil {
              Button(L10n.tr(.aiPackUpdateBtn)) {
                controller.downloadPack()
              }
              .buttonStyle(.borderedProminent)
            }
            Button(L10n.tr(.aiPackCheckUpdateBtn)) {
              controller.checkPackUpdate()
            }
            .buttonStyle(.bordered)
            Button(L10n.tr(.aiPackDelete), role: .destructive) { confirmDelete = true }
              .buttonStyle(.bordered)
          } else {
            Button(L10n.tr(.aiPackConfirmDelete), role: .destructive) {
              confirmDelete = false
              controller.deletePack()
            }
            .buttonStyle(.borderedProminent)
            Button(L10n.tr(.cancel)) { confirmDelete = false }
              .buttonStyle(.bordered)
          }
        } else {
          Button(partial > 0 ? L10n.tr(.aiPackResumeBtn) : L10n.tr(.aiPackDownloadBtn)) {
            controller.downloadPack()
          }
          .buttonStyle(.borderedProminent)
          Button(L10n.tr(.aiPackImportBtn)) { showPackImporter = true }
            .buttonStyle(.bordered)
        }
      }
    }
    .padding(12)
    .background(
      RoundedRectangle(cornerRadius: 12)
        .fill(AiPalette.card)
        .overlay(
          RoundedRectangle(cornerRadius: 12)
            .stroke(
              controller.packInstalled
                ? AiPalette.textbook.opacity(0.55) : Theme.accent.opacity(0.35), lineWidth: 1))
    )
    .fileImporter(isPresented: $showPackImporter, allowedContentTypes: [.data]) { result in
      if case .success(let url) = result { controller.importPack(from: url) }
    }
  }
}

/// In-sheet offer card shown inside `AiBreakdownOverlay` when no offline pack is installed and AI
/// is unconfigured or fails with network/timeout.
public struct OfflinePackOfferCard: View {
  @ObservedObject var controller: AiLearningController
  @ObservedObject private var l10n = L10nStore.shared
  @Binding var showPackImporter: Bool

  public init(controller: AiLearningController, showPackImporter: Binding<Bool>) {
    self.controller = controller
    self._showPackImporter = showPackImporter
  }

  public var body: some View {
    if controller.packInstalled {
      EmptyView()
    } else {
      let partial = controller.partialPackBytes
      VStack(alignment: .leading, spacing: 8) {
        Text(L10n.tr(.aiPackOfferTitle))
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(.white)
        Text(L10n.tr(.aiPackOfferDesc, AiPackRelease.bytes / 1_048_576))
          .font(.caption).foregroundStyle(.white.opacity(0.75))

        if let p = controller.downloadProgress {
          ProgressView(value: p).tint(Theme.accent)
          Text(
            formatPackProgress(
              done: controller.downloadedBytes, total: controller.totalDownloadBytes)
          )
          .font(.caption2).foregroundStyle(.white.opacity(0.7))
        } else if partial > 0 {
          Text(L10n.tr(.aiPackOfferResumeHint, Double(partial) / 1_048_576))
            .font(.caption).foregroundStyle(Theme.gold)
        }

        if let err = controller.packError {
          Text("✗ " + err).font(.caption).foregroundStyle(AiPalette.error)
        }

        WrapLayout(spacing: 8, lineSpacing: 6) {
          if controller.downloadProgress != nil {
            Button(L10n.tr(.cancel)) { controller.cancelDownload() }
              .buttonStyle(.bordered)
          } else {
            Button(partial > 0 ? L10n.tr(.aiPackOfferResumeBtn) : L10n.tr(.aiPackOfferDownloadBtn))
            {
              controller.downloadPack()
            }
            .buttonStyle(.borderedProminent)
            Button(L10n.tr(.aiPackOfferImportBtn)) { showPackImporter = true }
              .buttonStyle(.bordered)
          }
        }
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(
        RoundedRectangle(cornerRadius: 12)
          .fill(AiPalette.card)
          .overlay(
            RoundedRectangle(cornerRadius: 12).stroke(Theme.accent.opacity(0.55), lineWidth: 1))
      )
    }
  }
}

// MARK: - Pull-to-dismiss from the breakdown scroll views (v1.4.22)

/// Pure thresholds and math for dismissing the ✨ AI breakdown sheet by pulling
/// past either end of its content scroll view (Android `PullDismiss.kt` parity):
/// pull down past the top, or keep pulling up past the bottom ("下拉到底部继续下拉").
///
/// All overscroll amounts are in `UIScrollView` rubber-banded points (≈ half the
/// finger travel), and velocities use UIKit's sign convention (`y > 0` = finger
/// moving down, `y < 0` = finger moving up).
public enum AiSheetPullDismissLogic {
  /// Rubber-banded top overscroll that dismisses on release (≈ 115pt finger drag).
  public static let topOverscrollDismissPt: CGFloat = 56
  /// Minimum top overscroll for a fast downward flick to dismiss.
  public static let topMinTravelForVelocityPt: CGFloat = 24
  /// Downward finger velocity (pt/s) that dismisses a short top pull.
  public static let topVelocityDismissPtPerSec: CGFloat = 700
  /// Rubber-banded bottom overscroll that dismisses when the drag started at the bottom.
  public static let bottomOverscrollDismissPt: CGFloat = 56
  /// Deeper bottom overscroll required when the drag started mid-list, so fast
  /// reading that runs into the end never closes the sheet by accident.
  public static let bottomContinuousOverscrollDismissPt: CGFloat = 72
  /// Minimum bottom overscroll for a fast upward flick to dismiss.
  public static let bottomMinTravelForVelocityPt: CGFloat = 30
  /// Upward finger velocity (pt/s, negative) that dismisses a short bottom pull.
  public static let bottomVelocityDismissPtPerSec: CGFloat = -700
  /// A drag that begins within this distance of the max offset "started near bottom".
  public static let nearBottomStartTolerancePt: CGFloat = 32
  /// A drag that begins within this distance of the resting top "started near top".
  public static let nearTopStartTolerancePt: CGFloat = 12

  /// Largest in-bounds offset, measured from the resting top (`contentOffset.y +
  /// adjustedContentInset.top`); `0` for content shorter than the container.
  public static func maxScrollOffsetY(
    contentHeight: CGFloat, containerHeight: CGFloat, insetTop: CGFloat = 0,
    insetBottom: CGFloat = 0
  ) -> CGFloat {
    max(0, contentHeight + insetBottom - (containerHeight - insetTop))
  }

  /// How far a raw `contentOffset.y` is pulled down past the resting top.
  public static func topOverscroll(offsetY: CGFloat, insetTop: CGFloat = 0) -> CGFloat {
    max(0, -(offsetY + insetTop))
  }

  /// How far `offsetY` (same coordinate space as `maxScrollOffsetY`, i.e. raw
  /// `contentOffset.y` when `insetTop == 0`) is pushed up past the max offset.
  public static func bottomOverscroll(
    offsetY: CGFloat, contentHeight: CGFloat, containerHeight: CGFloat, insetTop: CGFloat = 0,
    insetBottom: CGFloat = 0
  ) -> CGFloat {
    let maxY = maxScrollOffsetY(
      contentHeight: contentHeight, containerHeight: containerHeight, insetTop: insetTop,
      insetBottom: insetBottom)
    return max(0, offsetY - maxY)
  }

  public static func shouldDismissFromTopOverscroll(
    overscrollPt: CGFloat, velocityY: CGFloat, startedNearTop: Bool
  ) -> Bool {
    if overscrollPt >= topOverscrollDismissPt { return true }
    return startedNearTop && overscrollPt >= topMinTravelForVelocityPt
      && velocityY >= topVelocityDismissPtPerSec
  }

  public static func shouldDismissFromBottomOverscroll(
    overscrollPt: CGFloat, velocityY: CGFloat, startedNearBottom: Bool
  ) -> Bool {
    if overscrollPt >= bottomThreshold(startedNearBottom: startedNearBottom) { return true }
    return startedNearBottom && overscrollPt >= bottomMinTravelForVelocityPt
      && velocityY <= bottomVelocityDismissPtPerSec
  }

  /// `0...1` fill of the bottom "release to dismiss" pill.
  public static func bottomPullProgress(overscrollPt: CGFloat, startedNearBottom: Bool) -> CGFloat {
    let threshold = bottomThreshold(startedNearBottom: startedNearBottom)
    return min(1, max(0, overscrollPt / max(1, threshold)))
  }

  private static func bottomThreshold(startedNearBottom: Bool) -> CGFloat {
    startedNearBottom ? bottomOverscrollDismissPt : bottomContinuousOverscrollDismissPt
  }
}

/// Bottom-pill state, isolated in its own object so the per-step pill updates
/// re-render only `AiBottomDismissFooter`, never the whole breakdown body.
@MainActor
final class AiSheetPullState: ObservableObject {
  @Published private(set) var bottomPullProgress: CGFloat = 0
  @Published private(set) var bottomPullReady = false

  func update(progress: CGFloat, ready: Bool) {
    if progress != bottomPullProgress { bottomPullProgress = progress }
    if ready != bottomPullReady { bottomPullReady = ready }
  }
}

/// Zero-size probe placed in a breakdown `ScrollView`'s content. It finds the
/// enclosing `UIScrollView` and, without replacing its delegate or adding a
/// competing SwiftUI `DragGesture`, piggybacks on its pan recognizer + a
/// `contentOffset` KVO to detect overscroll while the finger is down. In-bounds
/// scrolling and momentum/bounce produce zero SwiftUI state updates.
struct ScrollViewPullDismissAttachment: UIViewRepresentable {
  /// Sheet translation (positive = slide down from a top pull, negative = lift from a bottom pull).
  var onSheetOffset: (CGFloat) -> Void
  /// Bottom pill progress (`0...1`, quantized) and whether release will dismiss.
  var onBottomPull: (CGFloat, Bool) -> Void
  /// Finger lifted after an overscroll; `true` means dismiss the sheet.
  var onRelease: (Bool) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  func makeUIView(context: Context) -> ProbeView {
    let view = ProbeView()
    view.isUserInteractionEnabled = false
    view.backgroundColor = .clear
    view.coordinator = context.coordinator
    return view
  }

  func updateUIView(_ uiView: ProbeView, context: Context) {
    context.coordinator.parent = self
    uiView.coordinator = context.coordinator
  }

  static func dismantleUIView(_ uiView: ProbeView, coordinator: Coordinator) {
    coordinator.detach()
  }

  final class ProbeView: UIView {
    weak var coordinator: Coordinator?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard window != nil else {
        coordinator?.detach()
        return
      }
      attachToEnclosingScrollView()
      if coordinator?.isAttached == false {
        // SwiftUI may finish parenting the platform view on the next run loop turn.
        DispatchQueue.main.async { [weak self] in
          MainActor.assumeIsolated { self?.attachToEnclosingScrollView() }
        }
      }
    }

    private func attachToEnclosingScrollView() {
      guard window != nil else { return }
      var node = superview
      while let current = node {
        if let scrollView = current as? UIScrollView {
          coordinator?.attach(to: scrollView)
          return
        }
        node = current.superview
      }
    }
  }

  @MainActor
  final class Coordinator: NSObject {
    var parent: ScrollViewPullDismissAttachment
    private weak var scrollView: UIScrollView?
    private var offsetObservation: NSKeyValueObservation?
    private var tracking = false
    private var startedNearTop = false
    private var startedNearBottom = false
    private var didHaptic = false
    private var reportedOffset: CGFloat = 0
    private var reportedProgress: CGFloat = 0
    private var reportedReady = false
    private var haptic: UIImpactFeedbackGenerator?

    init(parent: ScrollViewPullDismissAttachment) { self.parent = parent }

    var isAttached: Bool { scrollView != nil }

    func attach(to sv: UIScrollView) {
      guard sv !== scrollView else { return }
      detach()
      scrollView = sv
      sv.alwaysBounceVertical = true
      sv.panGestureRecognizer.addTarget(self, action: #selector(handlePan(_:)))
      offsetObservation = sv.observe(\.contentOffset, options: [.new]) { [weak self] sv, _ in
        MainActor.assumeIsolated { self?.contentOffsetChanged(sv) }
      }
    }

    func detach() {
      offsetObservation?.invalidate()
      offsetObservation = nil
      scrollView?.panGestureRecognizer.removeTarget(self, action: #selector(handlePan(_:)))
      scrollView = nil
      tracking = false
    }

    @objc func handlePan(_ pan: UIPanGestureRecognizer) {
      guard let sv = scrollView else { return }
      switch pan.state {
      case .began:
        begin(sv)
        update(sv)
      case .changed:
        if !tracking { begin(sv) }
        update(sv)
      case .ended, .cancelled, .failed:
        if tracking { release(pan, sv) }
      default:
        break
      }
    }

    private func contentOffsetChanged(_ sv: UIScrollView) {
      // Momentum / bounce-back after the finger lifts never updates state or dismisses.
      let state = sv.panGestureRecognizer.state
      guard tracking, state == .began || state == .changed else { return }
      update(sv)
    }

    /// Offsets in "resting-top" space (`0` == fully scrolled to the top).
    private func metrics(
      _ sv: UIScrollView
    ) -> (y: CGFloat, maxY: CGFloat, top: CGFloat, bottom: CGFloat) {
      let inset = sv.adjustedContentInset
      let y = sv.contentOffset.y + inset.top
      let maxY = AiSheetPullDismissLogic.maxScrollOffsetY(
        contentHeight: sv.contentSize.height, containerHeight: sv.bounds.height,
        insetTop: inset.top, insetBottom: inset.bottom)
      let top = AiSheetPullDismissLogic.topOverscroll(
        offsetY: sv.contentOffset.y, insetTop: inset.top)
      let bottom = AiSheetPullDismissLogic.bottomOverscroll(
        offsetY: y, contentHeight: sv.contentSize.height, containerHeight: sv.bounds.height,
        insetTop: inset.top, insetBottom: inset.bottom)
      return (y, maxY, top, bottom)
    }

    private func begin(_ sv: UIScrollView) {
      tracking = true
      sv.alwaysBounceVertical = true
      let m = metrics(sv)
      startedNearTop = m.y <= AiSheetPullDismissLogic.nearTopStartTolerancePt
      startedNearBottom = m.y >= m.maxY - AiSheetPullDismissLogic.nearBottomStartTolerancePt
      didHaptic = false
      if startedNearBottom {
        let generator = UIImpactFeedbackGenerator(style: .light)
        generator.prepare()
        haptic = generator
      } else {
        haptic = nil
      }
    }

    private func update(_ sv: UIScrollView) {
      let m = metrics(sv)
      if m.top <= 0 && m.bottom <= 0 {
        // Normal in-bounds scrolling: zero SwiftUI state updates once settled.
        reportOffset(0)
        reportBottom(progress: 0, ready: false)
        return
      }
      if m.top > 0 {
        reportOffset((min(180, m.top * 0.6)).rounded())
        reportBottom(progress: 0, ready: false)
        return
      }
      let raw = AiSheetPullDismissLogic.bottomPullProgress(
        overscrollPt: m.bottom, startedNearBottom: startedNearBottom)
      let ready = raw >= 1
      let progress = ready ? 1 : (raw / 0.04).rounded(.down) * 0.04
      if ready && !reportedReady && !didHaptic {
        didHaptic = true
        (haptic ?? UIImpactFeedbackGenerator(style: .light)).impactOccurred()
      }
      reportBottom(progress: progress, ready: ready)
      reportOffset(-(min(36, m.bottom * 0.35)).rounded())
    }

    private func release(_ pan: UIPanGestureRecognizer, _ sv: UIScrollView) {
      tracking = false
      haptic = nil
      let m = metrics(sv)
      let velocityY = pan.velocity(in: sv.window).y
      let dismiss =
        pan.state == .ended
        && (AiSheetPullDismissLogic.shouldDismissFromTopOverscroll(
          overscrollPt: m.top, velocityY: velocityY, startedNearTop: startedNearTop)
          || AiSheetPullDismissLogic.shouldDismissFromBottomOverscroll(
            overscrollPt: m.bottom, velocityY: velocityY, startedNearBottom: startedNearBottom))
      let hadPull = reportedOffset != 0 || reportedProgress != 0 || reportedReady
      reportedOffset = 0
      reportedProgress = 0
      reportedReady = false
      if dismiss || hadPull { parent.onRelease(dismiss) }
    }

    private func reportOffset(_ value: CGFloat) {
      guard value != reportedOffset,
        abs(value - reportedOffset) >= 1 || value == 0
      else { return }
      reportedOffset = value
      parent.onSheetOffset(value)
    }

    private func reportBottom(progress: CGFloat, ready: Bool) {
      guard progress != reportedProgress || ready != reportedReady else { return }
      reportedProgress = progress
      reportedReady = ready
      parent.onBottomPull(progress, ready)
    }
  }
}

/// Bottom-of-content hint pill.
struct AiBottomDismissFooter: View {
  @ObservedObject var pull: AiSheetPullState
  @ObservedObject private var l10n = L10nStore.shared

  var body: some View {
    Group {
      if pull.bottomPullReady {
        HStack(spacing: 6) {
          Image(systemName: "checkmark.circle.fill")
          Text(L10n.tr(.aiPullReady))
        }
        .font(.caption.weight(.bold))
        .foregroundStyle(Theme.gold)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(Capsule().fill(Theme.accent.opacity(0.22)))
        .overlay(Capsule().stroke(Theme.gold.opacity(0.7), lineWidth: 1))
      } else if pull.bottomPullProgress > 0.05 {
        HStack(spacing: 6) {
          Image(systemName: "arrow.up.circle")
          Text(L10n.tr(.aiPulling))
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(Theme.accent.opacity(0.85))
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(
          Capsule().fill(Theme.accent.opacity(0.10 * Double(pull.bottomPullProgress)))
        )
        .overlay(
          Capsule().stroke(
            Theme.accent.opacity(0.25 + 0.5 * Double(pull.bottomPullProgress)), lineWidth: 1))
      } else {
        HStack(spacing: 6) {
          Image(systemName: "chevron.compact.up")
          Text(L10n.tr(.aiPullHint))
        }
        .font(.caption2)
        .foregroundStyle(.white.opacity(0.38))
        .padding(.vertical, 8)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.top, 6)
    .accessibilityHidden(true)
  }
}

/// ✨ AI breakdown overlay: 2-column landscape (>= 640pt & width > height) or stacked portrait
/// with pull-down-to-dismiss (header drag > 80pt, or overscrolling either end of the content
/// scroll views) and thumb-zone 3-slot bottom bar.
public struct AiBreakdownOverlay: View {
  @ObservedObject var controller: AiLearningController
  @ObservedObject private var l10n = L10nStore.shared
  let onPlayVoice: (String) -> Void
  @State private var question = ""
  @State private var offsetY: CGFloat = 0
  @State private var showPackImporter = false
  @StateObject private var pullState = AiSheetPullState()

  private var quickQuestions: [String] {
    [L10n.tr(.aiQuickQ1), L10n.tr(.aiQuickQ2), L10n.tr(.aiQuickQ3)]
  }
  private static let packOfferCodes: Set<AiErrorCode> = [.notConfigured, .network, .timeout]

  public init(controller: AiLearningController, onPlayVoice: @escaping (String) -> Void) {
    self.controller = controller
    self.onPlayVoice = onPlayVoice
  }

  private var shouldShowPackOffer: Bool {
    guard !controller.packInstalled else { return false }
    if case .failed(let code, _, _) = controller.status {
      return Self.packOfferCodes.contains(code) || !controller.settings.isConfigured
    }
    return !controller.settings.isConfigured && controller.currentExplanation == nil
  }

  public var body: some View {
    GeometryReader { geo in
      let wideLandscape = geo.size.width >= 640 && geo.size.width > geo.size.height
      let compactPortrait = !wideLandscape
      ZStack(alignment: .bottom) {
        Color.black.opacity(0.62 * min(1, max(0, 1 - offsetY / 360)))
          .ignoresSafeArea()
          .onTapGesture { controller.close() }

        VStack(spacing: 0) {
          sheetHeader(wideLandscape: wideLandscape)
          Divider().overlay(Color.white.opacity(0.12))

          if wideLandscape {
            HStack(alignment: .top, spacing: 14) {
              ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                  leftSummaryColumn
                }
                .padding(.vertical, 12)
                .background(pullDismissProbe)
              }
              .frame(width: min(440, (min(geo.size.width, 1080) - 46) * 0.42))

              Divider().overlay(Color.white.opacity(0.10))

              ScrollViewReader { proxy in
                ScrollView {
                  LazyVStack(alignment: .leading, spacing: 10) {
                    rightDetailColumn
                    bottomDismissFooter
                  }
                  .padding(.vertical, 12)
                  .background(pullDismissProbe)
                }
                .frame(maxWidth: .infinity)
                .onChange(of: controller.focusFromSentence) {
                  if let id = controller.activeChunk?.id {
                    withAnimation(.easeInOut(duration: 0.22)) {
                      proxy.scrollTo("chunk-\(id)", anchor: .top)
                    }
                  }
                }
              }
            }
            .padding(.horizontal, 16)
          } else {
            ScrollViewReader { proxy in
              ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                  leftSummaryColumn
                  rightDetailColumn
                  bottomDismissFooter
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(pullDismissProbe)
              }
              .onChange(of: controller.focusFromSentence) {
                if let id = controller.activeChunk?.id {
                  withAnimation(.easeInOut(duration: 0.22)) {
                    proxy.scrollTo("chunk-\(id)", anchor: .center)
                  }
                }
              }
            }
            if compactPortrait {
              portraitThumbBottomBar
            }
          }
        }
        .frame(maxWidth: wideLandscape ? 1080 : 760)
        .frame(height: geo.size.height * (wideLandscape ? 0.92 : 0.86))
        .background(
          RoundedRectangle(cornerRadius: 18, style: .continuous)
            .fill(AiPalette.scrim.opacity(0.98))
            .overlay(
              RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(Color.white.opacity(0.14), lineWidth: 1))
        )
        .offset(y: offsetY)
        .transition(controller.slideIn ? .move(edge: .bottom) : .identity)
      }
    }
    .fileImporter(isPresented: $showPackImporter, allowedContentTypes: [.data]) { result in
      if case .success(let url) = result { controller.importPack(from: url) }
    }
  }

  // MARK: - Scroll-View Pull-to-Dismiss (top pull-down / bottom keep-pulling)

  /// Zero-size UIKit probe that hooks the enclosing `UIScrollView`'s overscroll.
  private var pullDismissProbe: some View {
    ScrollViewPullDismissAttachment(
      onSheetOffset: { y in
        if y != offsetY { offsetY = y }
      },
      onBottomPull: { progress, ready in
        pullState.update(progress: progress, ready: ready)
      },
      onRelease: { dismiss in
        pullState.update(progress: 0, ready: false)
        if dismiss {
          // Keep the current offset so the removal transition continues from where the
          // finger left the sheet; the overlay's @State is recreated on next open.
          controller.close()
        } else if offsetY != 0 {
          withAnimation(.spring(response: 0.26, dampingFraction: 0.86)) { offsetY = 0 }
        }
      }
    )
    .frame(width: 0, height: 0)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  /// Hint pill at the very end of the scrollable content.
  private var bottomDismissFooter: some View {
    AiBottomDismissFooter(pull: pullState)
  }

  // MARK: - Sheet Handle + Header (Pull-down > 80pt to dismiss)

  private func sheetHeader(wideLandscape: Bool) -> some View {
    VStack(spacing: 6) {
      sheetDragHandleAndTitle(wideLandscape: wideLandscape)

      if !wideLandscape {
        personaStrip
      }
    }
    .padding(.bottom, wideLandscape ? 6 : 0)
  }

  /// Pull-down-to-dismiss lives ONLY on the drag handle + title bar, and only
  /// tracks clearly vertical drags, so the horizontal persona strip and the
  /// vertical content scroll views never compete with sheet dismissal.
  private func sheetDragHandleAndTitle(wideLandscape: Bool) -> some View {
    VStack(spacing: 6) {
      Capsule()
        .fill(Color.white.opacity(0.35))
        .frame(width: 40, height: 5)
        .padding(.top, 8)

      HStack(spacing: 8) {
        Text(L10n.tr(.aiSheetTitle, controller.settings.persona.localizedShortName))
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(.white)
          .lineLimit(1)

        if case .ready(_, let src) = controller.status {
          Chip(
            text: controller.isSample ? L10n.tr(.aiSampleBadge) : src.label,
            color: src == .offlinePack ? AiPalette.packTag : Theme.accent)
        }

        Spacer(minLength: 4)

        if wideLandscape {
          if !controller.isSample {
            headerChip(L10n.tr(.aiPrevLine), enabled: controller.canStepPrev) {
              controller.stepLine(delta: -1)
            }
            headerChip(L10n.tr(.aiNextLine), enabled: controller.canStepNext) {
              controller.stepLine(delta: 1)
            }
          }
          ForEach(AiPersona.presets) { p in
            let label = p.id == "custom" ? L10n.tr(.custom) : p.localizedShortName
            headerChip(label, selected: controller.settings.personaId == p.id) {
              controller.settings.personaId = p.id
            }
          }
          headerChip(L10n.tr(.aiRegenerate)) { controller.retry(force: true) }
        }

        Button {
          controller.close()
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 14, weight: .bold))
            .foregroundStyle(.white.opacity(0.85))
            .frame(width: 34, height: 34)
            .background(Circle().fill(Color.white.opacity(0.12)))
        }
        .accessibilityLabel(L10n.tr(.close))
      }
      .padding(.horizontal, 16)
    }
    .contentShape(Rectangle())
    .gesture(
      DragGesture(minimumDistance: 10)
        .onChanged { v in
          let dy = v.translation.height
          guard dy > abs(v.translation.width) * 1.2 else { return }
          let next = max(0, dy)
          if abs(next - offsetY) >= 0.5 { offsetY = next }
        }
        .onEnded { v in
          let vertical = v.translation.height > abs(v.translation.width) * 1.2
          if vertical
            && (v.translation.height > 80 || v.predictedEndTranslation.height > 240)
          {
            controller.close()
          }
          if offsetY != 0 {
            withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) { offsetY = 0 }
          }
        }
    )
  }

  private var personaStrip: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        ForEach(AiPersona.presets) { p in
          let label = p.id == "custom" ? L10n.tr(.custom) : p.localizedShortName
          headerChip(label, selected: controller.settings.personaId == p.id) {
            controller.settings.personaId = p.id
          }
        }
        headerChip(L10n.tr(.aiRegenerate)) { controller.retry(force: true) }
        headerChip(L10n.tr(.aiSamplePreview)) {
          controller.openSample(session: controller.activeSession)
        }
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 6)
    }
  }

  private func headerChip(
    _ label: String, selected: Bool = false, enabled: Bool = true, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Text(label)
        .font(.system(size: 12, weight: selected ? .bold : .medium))
        .foregroundStyle(selected ? Color.black : (enabled ? .white : .white.opacity(0.35)))
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
          Capsule().fill(selected ? Theme.accent : Color.white.opacity(0.08))
            .overlay(Capsule().stroke(Theme.accent.opacity(selected ? 0 : 0.35), lineWidth: 1))
        )
    }
    .buttonStyle(.plain)
    .disabled(!enabled)
  }

  // MARK: - Left Column (Sentence Ruby Header, Speaker, Translations, Chunk Pills, Pack Offer)

  private var shownExplanation: SentenceExplanation? {
    switch controller.status {
    case .ready(let e, _): return e
    case .loading(let s), .failed(_, _, let s): return s
    case .idle: return nil
    }
  }

  @ViewBuilder
  private var leftSummaryColumn: some View {
    if let e = shownExplanation {
      sentenceRubyCard(e)
    }
    if let notice = controller.notice {
      Text("ℹ " + notice)
        .font(.caption)
        .foregroundStyle(Theme.accent)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8).fill(Theme.accent.opacity(0.12)))
    }
    if case .ready(let e, _) = controller.status {
      badgesRow(e)
      translationCard(e)
      chunkPillsStrip(e)
    } else if let s = shownExplanation, s.officialCnTranslation != nil {
      translationCard(s)
    }
    if shouldShowPackOffer {
      OfflinePackOfferCard(controller: controller, showPackImporter: $showPackImporter)
    }
  }

  private func sentenceRubyCard(_ e: SentenceExplanation) -> some View {
    let spkJp = (e.speakerJp ?? "").trimmingCharacters(in: .whitespaces)
    let spkCn = (e.speakerCn ?? "").trimmingCharacters(in: .whitespaces)
    let speakerLabel: String = {
      if !spkJp.isEmpty && !spkCn.isEmpty && spkJp != spkCn { return "\(spkJp) · \(spkCn)" }
      if !spkJp.isEmpty { return spkJp }
      if !spkCn.isEmpty { return spkCn }
      return L10n.tr(.aiNarration)
    }()
    let activeSpan = controller.activeChunk?.span

    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text(speakerLabel)
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(spkJp.isEmpty && spkCn.isEmpty ? .white.opacity(0.55) : Theme.gold)
        Spacer()
        if let voice = controller.currentRequest?.voiceFile, !voice.isEmpty {
          Button {
            onPlayVoice(voice)
          } label: {
            Label(L10n.tr(.aiOriginalVoice), systemImage: "speaker.wave.2.fill")
              .font(.system(size: 12, weight: .semibold))
              .foregroundStyle(Theme.accent)
              .padding(.horizontal, 10).padding(.vertical, 5)
              .background(
                Capsule().fill(Theme.accent.opacity(0.16))
                  .overlay(Capsule().stroke(Theme.accent.opacity(0.45), lineWidth: 1)))
          }
          .buttonStyle(.plain)
        }
      }

      RubyFlowText(
        tokens: e.ruby,
        size: 22,
        highlight: activeSpan,
        focusCharIndex: controller.focusCharIndex,
        onSelectChar: { idx in controller.selectChar(idx) }
      )

      if case .loading = controller.status {
        HStack(spacing: 8) {
          ProgressView().tint(Theme.accent)
          Text(L10n.tr(.aiAnalyzing, controller.settings.persona.localizedShortName))
            .font(.caption).foregroundStyle(.secondary)
        }
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(
      RoundedRectangle(cornerRadius: 12)
        .fill(AiPalette.card)
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.white.opacity(0.10), lineWidth: 1))
    )
  }

  private func badgesRow(_ e: SentenceExplanation) -> some View {
    WrapLayout(spacing: 6, lineSpacing: 5) {
      if let r = e.register {
        Chip(text: L10n.tr(.aiRegisterChip, r.labelCn), color: AiPalette.packTag)
      }
      if let t = e.tone { Chip(text: L10n.tr(.aiToneChip, t), color: AiPalette.evolved) }
      if e.isFromOfflinePack {
        Chip(text: L10n.tr(.aiSrcOffline), color: AiPalette.packTag)
      } else if !e.model.isEmpty && e.model != AiSampleExplanation.model {
        Chip(text: e.model, color: .white.opacity(0.75))
      }
    }
  }

  private func translationCard(_ e: SentenceExplanation) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      if !e.translation.isEmpty {
        Text(L10n.tr(.aiTranslationLabel)).font(.caption2.bold()).foregroundStyle(Theme.accent)
        Text(e.translation).font(.system(size: 16, weight: .semibold)).foregroundStyle(.white)
      }
      if let lit = e.literalTranslation, !lit.isEmpty {
        Text(L10n.tr(.aiLiteralLabel)).font(.caption2.bold()).foregroundStyle(.secondary)
        Text(lit).font(.subheadline).foregroundStyle(.white.opacity(0.78))
      }
      if let off = e.officialCnTranslation, !off.isEmpty {
        Text(L10n.tr(.aiOfficialCnLabel)).font(.caption2.bold()).foregroundStyle(Theme.gold)
        Text(off).font(.subheadline).foregroundStyle(.white.opacity(0.88))
      }
      if let note = e.officialTranslationNote, !note.isEmpty {
        Text(L10n.tr(.aiCompareNotePrefix, note))
          .font(.footnote)
          .foregroundStyle(.white.opacity(0.92))
          .padding(8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(RoundedRectangle(cornerRadius: 8).fill(Theme.gold.opacity(0.14)))
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(RoundedRectangle(cornerRadius: 12).fill(AiPalette.card))
  }

  @ViewBuilder
  private func chunkPillsStrip(_ e: SentenceExplanation) -> some View {
    if !e.chunks.isEmpty {
      let activeId = controller.activeChunk?.id
      VStack(alignment: .leading, spacing: 6) {
        Text(L10n.tr(.aiChunksOverview))
          .font(.caption.bold())
          .foregroundStyle(Theme.accent)
        WrapLayout(spacing: 6, lineSpacing: 6) {
          ForEach(e.chunks) { c in
            let selected = activeId == c.id
            let tint = c.isEvolved ? AiPalette.evolved : Theme.accent
            Button {
              controller.selectChunk(c, scrollToCard: true)
            } label: {
              Text(c.surface)
                .font(.system(size: 13, weight: selected ? .bold : .medium))
                .foregroundStyle(selected ? Color.black : .white)
                .padding(.horizontal, 11).padding(.vertical, 6)
                .background(
                  Capsule().fill(selected ? tint : AiPalette.card)
                    .overlay(Capsule().stroke(tint.opacity(selected ? 0 : 0.45), lineWidth: 1))
                )
            }
            .buttonStyle(.plain)
          }
        }
      }
    }
  }

  // MARK: - Right Column (Active Chunk Detail, Textbook vs Spoken, Vocab, Grammar, Q&A)

  @ViewBuilder
  private var rightDetailColumn: some View {
    switch controller.status {
    case .idle:
      EmptyView()
    case .loading:
      ForEach(0..<3, id: \.self) { i in
        RoundedRectangle(cornerRadius: 12)
          .fill(AiPalette.card.opacity(0.75 - Double(i) * 0.15))
          .frame(height: 76)
      }
    case .failed(let code, let message, _):
      errorDetailCard(code: code, message: message)
    case .ready(let e, _):
      chunksDetailBlock(e)
      vocabBlock(e)
      grammarBlock(e)
      followUpBlock(e)
    }
  }

  private func errorDetailCard(code: AiErrorCode, message: String) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Label(L10n.tr(.aiErrorCardTitle), systemImage: "exclamationmark.triangle.fill")
        .font(.subheadline.bold())
        .foregroundStyle(AiPalette.error)
      Text(message)
        .font(.footnote)
        .foregroundStyle(.white.opacity(0.85))
      WrapLayout(spacing: 8, lineSpacing: 6) {
        if code != .notConfigured {
          Button(L10n.tr(.retry)) { controller.retry(force: true) }
            .buttonStyle(.borderedProminent)
        }
        Button(L10n.tr(.aiSampleBtn)) { controller.openSample(session: controller.activeSession) }
          .buttonStyle(.bordered)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(
      RoundedRectangle(cornerRadius: 12)
        .fill(AiPalette.card)
        .overlay(
          RoundedRectangle(cornerRadius: 12).stroke(AiPalette.error.opacity(0.5), lineWidth: 1))
    )
  }

  private func chunksDetailBlock(_ e: SentenceExplanation) -> some View {
    let activeId = controller.activeChunk?.id
    return VStack(alignment: .leading, spacing: 8) {
      if !e.chunks.isEmpty {
        Text(L10n.tr(.aiChunksDetailTitle)).font(.headline).foregroundStyle(.white).padding(.top, 4)
      }
      ForEach(Array(e.chunks.enumerated()), id: \.element.id) { idx, c in
        let isActive = activeId == c.id
        VStack(alignment: .leading, spacing: 6) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("\(idx + 1)")
              .font(.caption.bold())
              .foregroundStyle(isActive ? Color.black : Theme.accent)
              .frame(width: 22, height: 22)
              .background(Circle().fill(isActive ? Theme.accent : Theme.accent.opacity(0.18)))
            RubyFlowText(
              tokens: c.ruby.isEmpty ? [RubyToken(base: c.surface, span: c.span)] : c.ruby,
              size: 18
            )
            if !c.reading.isEmpty && c.reading != c.surface {
              Text("【\(c.reading)】").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if !c.role.isEmpty {
              Chip(text: c.role, color: Theme.accent)
            }
          }

          HStack(alignment: .top, spacing: 8) {
            Text(L10n.tr(.aiTextbookFormPrefix, c.textbookForm))
              .font(.subheadline)
              .foregroundStyle(AiPalette.textbook)
          }

          if let evo = c.spokenEvolution {
            VStack(alignment: .leading, spacing: 3) {
              HStack(spacing: 8) {
                Text(L10n.tr(.aiSpokenEvolutionPrefix, evo.kind))
                  .font(.subheadline.weight(.semibold))
                  .foregroundStyle(AiPalette.evolved)
                FormalityBar(level: evo.formalityLevel)
              }
              Text(evo.derivation)
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.78))
            }
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 8).fill(AiPalette.evolved.opacity(0.10)))
          }

          Text(c.meaning).font(.subheadline).foregroundStyle(.white)
          if let n = c.nuance, !n.isEmpty {
            Text(L10n.tr(.aiNuancePrefix, n)).font(.footnote).foregroundStyle(.white.opacity(0.68))
          }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
          RoundedRectangle(cornerRadius: 12)
            .fill(isActive ? AiPalette.cardActive : AiPalette.card)
            .overlay(
              RoundedRectangle(cornerRadius: 12)
                .stroke(
                  isActive ? Theme.accent : Color.white.opacity(0.08),
                  lineWidth: isActive ? 1.5 : 1))
        )
        .contentShape(Rectangle())
        .onTapGesture { controller.selectChunk(c, scrollToCard: false) }
        .id("chunk-\(c.id)")
      }
    }
  }

  private func vocabBlock(_ e: SentenceExplanation) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if !e.vocab.isEmpty {
        Text(L10n.tr(.aiVocabTitle)).font(.headline).foregroundStyle(.white).padding(.top, 8)
      }
      ForEach(e.vocab) { v in
        VStack(alignment: .leading, spacing: 5) {
          HStack(alignment: .center, spacing: 6) {
            WrapLayout(spacing: 6, lineSpacing: 4) {
              RubyFlowText(
                tokens: v.lemmaRuby.isEmpty
                  ? [RubyToken(base: v.lemma, span: v.span)] : v.lemmaRuby, size: 17)
              Chip(text: partOfSpeechLabel(v.partOfSpeech), color: Theme.accent)
              if let j = v.jlpt { Chip(text: j, color: AiPalette.textbook) }
              if let p = v.pitchAccent { Chip(text: "[\(p)]", color: .white.opacity(0.7)) }
            }
            Spacer(minLength: 4)
          }
          Text(v.meaning).font(.subheadline).foregroundStyle(.white)
          if let c = v.conjugation, !c.isEmpty {
            Text(L10n.tr(.aiConjugationPrefix, c)).font(.footnote).foregroundStyle(
              .white.opacity(0.68))
          }
          if let n = v.notes, !n.isEmpty {
            Text(L10n.tr(.aiNotePrefix, n)).font(.footnote).foregroundStyle(.white.opacity(0.68))
          }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 12).fill(AiPalette.card))
        .id("vocab-\(v.id)")
      }
    }
  }

  private func grammarBlock(_ e: SentenceExplanation) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if !e.grammar.isEmpty {
        Text(L10n.tr(.aiGrammarTitle)).font(.headline).foregroundStyle(.white).padding(.top, 8)
      }
      ForEach(e.grammar) { g in
        VStack(alignment: .leading, spacing: 5) {
          HStack(spacing: 6) {
            Text(g.pattern)
              .font(.system(size: 15, weight: .semibold))
              .foregroundStyle(.white)
            if let j = g.jlpt { Chip(text: j, color: AiPalette.textbook) }
            Spacer()
          }
          Text(g.explanation).font(.footnote).foregroundStyle(.white.opacity(0.88))
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12).fill(AiPalette.card))
        .contentShape(Rectangle())
        .onTapGesture {
          if let cid = g.chunkIds.first, let chunk = e.chunks.first(where: { $0.id == cid }) {
            controller.selectChunk(chunk, scrollToCard: true)
          }
        }
        .id("grammar-\(g.id)")
      }
    }
  }

  private func followUpBlock(_ e: SentenceExplanation) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(L10n.tr(.aiQaTitle, controller.settings.persona.localizedShortName))
        .font(.headline).foregroundStyle(.white).padding(.top, 8)

      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          ForEach(quickQuestions, id: \.self) { preset in
            Button {
              controller.ask(preset)
            } label: {
              Text(preset)
                .font(.caption)
                .foregroundStyle(Theme.accent)
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(
                  Capsule().fill(Theme.accent.opacity(0.12))
                    .overlay(Capsule().stroke(Theme.accent.opacity(0.35), lineWidth: 1)))
            }
            .buttonStyle(.plain)
            .disabled(controller.asking)
          }
        }
      }

      ForEach(controller.thread) { m in
        Text(.init(m.text))
          .font(.subheadline)
          .foregroundStyle(.white)
          .padding(10)
          .frame(maxWidth: .infinity, alignment: m.role == "user" ? .trailing : .leading)
          .background(
            RoundedRectangle(cornerRadius: 10)
              .fill(m.role == "user" ? Theme.accent.opacity(0.22) : AiPalette.card)
          )
      }

      HStack(spacing: 8) {
        TextField(L10n.tr(.aiQaPlaceholder), text: $question, axis: .vertical)
          .textFieldStyle(.roundedBorder)
          .submitLabel(.send)
          .onSubmit(send)
        Button(action: send) {
          if controller.asking {
            ProgressView().frame(width: 32, height: 32)
          } else {
            Image(systemName: "paperplane.fill")
              .foregroundStyle(.white)
              .frame(width: 36, height: 36)
              .background(Circle().fill(Theme.accent.opacity(0.5)))
          }
        }
        .buttonStyle(.plain)
        .disabled(
          controller.asking || question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }

      if !controller.settings.isConfigured {
        Text(L10n.tr(.aiQaNeedsOnlineHint))
          .font(.caption).foregroundStyle(.secondary)
      }
    }
  }

  private func send() {
    let q = question
    question = ""
    controller.ask(q)
  }

  // MARK: - Portrait Thumb-Zone 3-Slot Bottom Bar (`48pt` height)

  private var portraitThumbBottomBar: some View {
    let voice = controller.currentRequest?.voiceFile.flatMap { $0.isEmpty ? nil : $0 }
    let isFailed: Bool = {
      if case .failed = controller.status { return true }
      return false
    }()

    return HStack(spacing: 8) {
      thumbSlotButton(
        title: L10n.tr(.aiPrevLine),
        enabled: controller.canStepPrev
      ) {
        controller.stepLine(delta: -1)
      }

      if let voice, !isFailed {
        thumbSlotButton(title: L10n.tr(.aiThumbVoice), enabled: true) {
          onPlayVoice(voice)
        }
      } else {
        thumbSlotButton(title: L10n.tr(.aiThumbRetry), enabled: true) {
          controller.retry(force: true)
        }
      }

      thumbSlotButton(
        title: L10n.tr(.aiNextLine),
        enabled: controller.canStepNext
      ) {
        controller.stepLine(delta: 1)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .frame(minHeight: 48)
    .background(
      AiPalette.scrim.overlay(alignment: .top) {
        Rectangle().fill(Color.white.opacity(0.12)).frame(height: 1)
      }
    )
  }

  private func thumbSlotButton(
    title: String, enabled: Bool, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Text(title)
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(enabled ? .white : .white.opacity(0.32))
        .frame(maxWidth: .infinity)
        .frame(height: 44)
        .background(
          RoundedRectangle(cornerRadius: 12)
            .fill(enabled ? AiPalette.card : AiPalette.card.opacity(0.45))
            .overlay(
              RoundedRectangle(cornerRadius: 12)
                .stroke(
                  enabled ? Theme.accent.opacity(0.45) : Color.white.opacity(0.08), lineWidth: 1))
        )
    }
    .buttonStyle(.plain)
    .disabled(!enabled)
  }
}

struct TrailingIconLabel: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 4) {
      configuration.title
      configuration.icon
    }
  }
}

/// AI settings section (reusable inside Form / ScrollView).
public struct AiSettingsSection: View {
  @ObservedObject var controller: AiLearningController
  @ObservedObject private var l10n = L10nStore.shared

  public init(controller: AiLearningController) { self.controller = controller }

  public var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      OfflinePackCard(controller: controller)
      onlineProviderCard
      personaAndCacheCard
    }
  }

  private var onlineProviderCard: some View {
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
          .textFieldStyle(.roundedBorder)
          .textInputAutocapitalization(.never)
        TextField(
          L10n.tr(.aiLocationPlaceholderWithHint), text: $controller.settings.vertexLocation
        )
        .textFieldStyle(.roundedBorder)
        .textInputAutocapitalization(.never)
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

      WrapLayout(spacing: 8, lineSpacing: 6) {
        Button(L10n.tr(.aiTestBtn)) { controller.testConnection() }
          .buttonStyle(.borderedProminent)
        Button(L10n.tr(.aiSampleBtn)) { controller.openSample(session: controller.activeSession) }
          .buttonStyle(.bordered)
      }
      if let r = controller.connectionResult {
        Text(r).font(.caption).foregroundStyle(
          r.hasPrefix("✅") ? AiPalette.textbook : AiPalette.error)
      }
      if let err = controller.settings.validationError {
        Text("ℹ " + err).font(.caption).foregroundStyle(.orange)
      }
    }
    .padding(12)
    .background(
      RoundedRectangle(cornerRadius: 12)
        .fill(AiPalette.card)
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.white.opacity(0.10), lineWidth: 1))
    )
  }

  private var personaAndCacheCard: some View {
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
        TextField(L10n.tr(.aiPersonaNamePlaceholder), text: $controller.settings.customPersonaName)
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
    .padding(12)
    .background(
      RoundedRectangle(cornerRadius: 12)
        .fill(AiPalette.card)
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.white.opacity(0.10), lineWidth: 1))
    )
  }
}
