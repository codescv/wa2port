// Copyright 2026 Google LLC
//
// Game input: UIKit gesture layer (1-tap advance, 2-finger tap hide window,
// swipe up backlog, swipe down, long-press hold-to-skip) and the quick bar /
// portrait thumb dock.

import SwiftUI
import UIKit

/// Transparent UIKit view with the game gestures. Put it below interactive UI.
struct GameGestureLayer: UIViewRepresentable {
  var onTap: () -> Void
  var onTwoFingerTap: () -> Void
  var onSwipeUp: () -> Void
  var onSwipeDown: () -> Void
  var onHold: (Bool) -> Void

  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    var parent: GameGestureLayer
    init(_ p: GameGestureLayer) { parent = p }

    @objc func tap(_ g: UITapGestureRecognizer) { if g.state == .ended { parent.onTap() } }
    @objc func twoTap(_ g: UITapGestureRecognizer) {
      if g.state == .ended { parent.onTwoFingerTap() }
    }
    @objc func swipeUp(_ g: UISwipeGestureRecognizer) { parent.onSwipeUp() }
    @objc func swipeDown(_ g: UISwipeGestureRecognizer) { parent.onSwipeDown() }
    @objc func hold(_ g: UILongPressGestureRecognizer) {
      switch g.state {
      case .began: parent.onHold(true)
      case .ended, .cancelled, .failed: parent.onHold(false)
      default: break
      }
    }

    func gestureRecognizer(
      _ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith o: UIGestureRecognizer
    ) -> Bool {
      false
    }
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UIView {
    let v = UIView()
    v.backgroundColor = .clear
    v.isMultipleTouchEnabled = true
    let c = context.coordinator
    let tap = UITapGestureRecognizer(target: c, action: #selector(Coordinator.tap(_:)))
    tap.numberOfTouchesRequired = 1
    let two = UITapGestureRecognizer(target: c, action: #selector(Coordinator.twoTap(_:)))
    two.numberOfTouchesRequired = 2
    let up = UISwipeGestureRecognizer(target: c, action: #selector(Coordinator.swipeUp(_:)))
    up.direction = .up
    let down = UISwipeGestureRecognizer(target: c, action: #selector(Coordinator.swipeDown(_:)))
    down.direction = .down
    let hold = UILongPressGestureRecognizer(target: c, action: #selector(Coordinator.hold(_:)))
    hold.minimumPressDuration = 0.45
    hold.allowableMovement = 24
    tap.require(toFail: two)
    [tap, two, up, down, hold].forEach {
      $0.delegate = c
      v.addGestureRecognizer($0)
    }
    return v
  }

  func updateUIView(_ uiView: UIView, context: Context) {
    context.coordinator.parent = self
  }
}

/// Actions bound to the quick-bar labels provided by `WA2Layout.quickBarKeys…`.
enum QuickKey: String {
  case log = "LOG"
  case auto = "AUTO"
  case skip = "SKIP"
  case ai = "✨ AI"
  case voice = "🔊"
  case lang = "日⇄双"
  case quickSave = "Q.SAVE"
  case menu = "MENU"
}

struct QuickBar: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  let portrait: Bool
  /// Key height (points); the dock uses 48.
  let height: CGFloat
  var compactWidth: CGFloat? = nil

  private var keys: [QuickKey] {
    let novel = !portrait && settingsStore.settings.windowMode == .novel
    let labels = WA2Layout.quickBarKeysPortrait(portrait, novel: novel, hasVoice: session.hasVoice)
    let mapped = labels.compactMap { QuickKey(rawValue: $0) }
    var keys: [QuickKey] =
      mapped.count == labels.count && !mapped.isEmpty
      ? mapped
      : portrait
        ? [.log, .auto, .skip, .ai, .lang, .quickSave, .menu]
        : [.auto, .skip, .log, .lang, .quickSave, .menu]
    if novel {
      // Landscape NOVEL: `… LOG, ✨ AI, 🔊, 日⇄双 …` (showsAiKey / showsVoiceKey / rowOrder).
      keys.removeAll { $0 == .ai || $0 == .voice }
      var extra: [QuickKey] = [.ai]
      if session.hasVoice { extra.append(.voice) }
      let at = keys.firstIndex(of: .lang) ?? keys.firstIndex(of: .quickSave) ?? keys.count
      keys.insert(contentsOf: extra, at: at)
    }
    return keys
  }

  var body: some View {
    HStack(spacing: portrait ? 0 : 4) {
      ForEach(keys, id: \.rawValue) { key in
        Button {
          perform(key)
        } label: {
          Text(label(key))
            .font(
              .system(size: portrait ? 13 : max(10, height * 0.42), weight: .bold, design: .rounded)
            )
            .minimumScaleFactor(0.6)
            .lineLimit(1)
            .foregroundStyle(
              active(key)
                ? Color(red: 1, green: 0.85, blue: 0.45)
                : .white.opacity(enabled(key) ? 0.95 : 0.35)
            )
            .frame(maxWidth: portrait ? .infinity : nil)
            .padding(.horizontal, portrait ? 2 : height * 0.32)
            .frame(height: height)
            .background(
              Group {
                if !portrait {
                  Capsule().fill(Color.black.opacity(active(key) ? 0.65 : 0.42))
                    .overlay(
                      Capsule().stroke(Color.white.opacity(active(key) ? 0.6 : 0.2), lineWidth: 1))
                }
              }
            )
            // Visible capsule stays `height` tall; the hit target is at least 38pt.
            .frame(maxWidth: portrait ? .infinity : nil, minHeight: max(height, 38))
            .contentShape(Rectangle())
        }
        .buttonStyle(PressScaleStyle())
        .accessibilityLabel(label(key))
      }
    }
    .frame(width: compactWidth)
  }

  /// Key label: in Scene Replay `Q.SAVE` becomes 「结束回想」 (「退出」 in the narrow portrait dock);
  /// in normal play it stays strictly `Q.SAVE`.
  private func label(_ k: QuickKey) -> String {
    if k == .quickSave && session.inReplay {
      return portrait ? L10n.tr(.quickBarExitShort) : L10n.tr(.quickBarExitReplay)
    }
    return k.rawValue
  }

  private func active(_ k: QuickKey) -> Bool {
    switch k {
    case .auto: return session.autoMode
    case .skip: return session.skipping
    default: return false
    }
  }

  private func enabled(_ k: QuickKey) -> Bool {
    switch k {
    case .quickSave: return true
    case .voice: return session.hasVoice
    default: return true
    }
  }

  private func perform(_ k: QuickKey) {
    switch k {
    case .log: session.overlay = .backlog
    case .auto: session.toggleAuto()
    case .skip: session.toggleSkip()
    case .ai: session.openAi()
    case .voice: session.replayVoice()
    case .lang: settingsStore.update { $0.lang = $0.lang.toggledJpBoth() }
    case .quickSave:
      if session.inReplay {
        session.overlay = .none
        session.exitToTitle()
      } else {
        session.quickSave()
      }
    case .menu: session.overlay = .menu
    }
  }
}
