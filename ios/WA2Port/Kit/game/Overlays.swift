// Copyright 2026 Google LLC
//
// In-game overlays: backlog (voice replay ▶ / ✨ AI per line, jump to latest,
// portrait thumb-zone bar), the game menu (orientation, language, ADV⇄NOVEL,
// 字号 presets, hide window, ✨ 点词 toggle, Q.LOAD, save/load,
// config, title / 结束回想; a pull-down bottom sheet in portrait) and the end card.

import SwiftUI

struct BacklogView: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  @State private var lines: [WA2Line] = []

  var body: some View {
    let lang = settingsStore.settings.lang
    GeometryReader { geo in
      let portrait = geo.size.height > geo.size.width
      OverlayPanel(title: L10n.tr(.backlogTitle), onClose: { session.overlay = .none }) {
        ScrollViewReader { proxy in
          VStack(spacing: 0) {
            ZStack(alignment: .bottomTrailing) {
              ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                  ForEach(Array(lines.enumerated()), id: \.offset) { idx, l in
                    row(l, lang: lang)
                      .id(idx)
                    Divider().overlay(Color.white.opacity(0.08))
                  }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, portrait ? 12 : 70)
              }
              if !lines.isEmpty && !portrait {
                Button {
                  scrollToLatest(proxy, animated: true)
                } label: {
                  Label(L10n.tr(.backlogLatest), systemImage: "arrow.down.to.line")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(
                      Capsule().fill(Theme.accent.opacity(0.35)).overlay(
                        Capsule().stroke(.white.opacity(0.3))))
                }
                .padding(18)
              }
            }
            if portrait {
              // Thumb-zone bar (Android Overlays.kt BacklogOverlay portrait).
              HStack(spacing: 12) {
                PillButton(L10n.tr(.backlogLatestBtn), tint: Theme.accent) {
                  scrollToLatest(proxy, animated: true)
                }
                PillButton(L10n.tr(.backlogCloseBtn)) { session.overlay = .none }
              }
              .frame(minHeight: MessageMetrics.minTouch)
              .padding(.horizontal, 16)
              .padding(.top, 10)
              .padding(.bottom, max(12, geo.safeAreaInsets.bottom))
              .background(Theme.panel.opacity(0.98))
              .overlay(alignment: .top) {
                Rectangle().fill(Color.white.opacity(0.12)).frame(height: 1)
              }
            }
          }
          .onAppear {
            lines = session.backlog()
            DispatchQueue.main.async { scrollToLatest(proxy, animated: false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
              scrollToLatest(proxy, animated: false)
            }
          }
        }
      }
    }
  }

  private func scrollToLatest(_ proxy: ScrollViewProxy, animated: Bool) {
    guard !lines.isEmpty else { return }
    if animated {
      withAnimation { proxy.scrollTo(lines.count - 1, anchor: .bottom) }
    } else {
      proxy.scrollTo(lines.count - 1, anchor: .bottom)
    }
  }

  @ViewBuilder
  private func row(_ l: WA2Line, lang: DisplayLang) -> some View {
    let name = LineText.speaker(l, lang: lang)
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        if !name.isEmpty {
          Text(name).font(.system(size: 14, weight: .bold, design: .serif)).foregroundStyle(
            Theme.accent)
        }
        Spacer()
        if l.voiceFile != nil {
          Button {
            session.playVoice(of: l)
          } label: {
            Image(systemName: "play.fill").font(.system(size: 13))
              .foregroundStyle(.white).frame(width: 34, height: 28)
              .background(Capsule().fill(Color.white.opacity(0.12)))
          }
          .accessibilityLabel(L10n.tr(.backlogPlayVoice))
        }
        Button {
          session.overlay = .none
          session.openAi(line: l)
        } label: {
          Text("✨ AI").font(.system(size: 12, weight: .bold)).foregroundStyle(.white)
            .frame(width: 50, height: 28)
            .background(Capsule().fill(Color.purple.opacity(0.35)))
        }
      }
      if LineText.showsCn(l, lang: lang) {
        Text(l.cn).font(.system(size: 16)).foregroundStyle(.white).fixedSize(
          horizontal: false, vertical: true)
      }
      if LineText.showsJp(l, lang: lang) {
        RichText(
          RichTextBuilder.japanese(
            segments: l.jpSegments, fallback: l.jp, size: 15, color: UIColor(white: 0.85, alpha: 1)),
          shadowed: false)
      }
    }
    .padding(.vertical, 10)
  }
}

struct GameMenuView: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  @State private var confirmTitle = false
  @State private var drag: CGFloat = 0

  /// Pull distance (points) that dismisses the portrait sheet.
  private static let dismissPull: CGFloat = 72

  var body: some View {
    GeometryReader { geo in
      if geo.size.height > geo.size.width {
        portraitSheet(geo)
      } else {
        OverlayPanel(title: L10n.tr(.gameMenuTitle), onClose: close) {
          ScrollView { menuContent.padding(18) }
        }
      }
    }
    .confirmationDialog(
      L10n.tr(.gameMenuConfirmTitleMsg), isPresented: $confirmTitle, titleVisibility: .visible
    ) {
      Button(L10n.tr(.gameMenuReturnTitle), role: .destructive) {
        session.overlay = .none
        session.exitToTitle()
      }
      Button(L10n.tr(.cancel), role: .cancel) {}
    }
  }

  private func close() { session.overlay = .none }

  /// Portrait: bottom-anchored sheet with a drag handle; pull down > 72 pt to dismiss.
  @ViewBuilder
  private func portraitSheet(_ geo: GeometryProxy) -> some View {
    let pull = DragGesture(minimumDistance: 4)
      .onChanged { v in drag = max(0, v.translation.height) }
      .onEnded { v in
        if v.translation.height > Self.dismissPull {
          close()
        }
        withAnimation(.spring(response: 0.3)) { drag = 0 }
      }
    ZStack(alignment: .bottom) {
      Color.black.opacity(0.5).ignoresSafeArea()
        .onTapGesture(perform: close)
      VStack(spacing: 0) {
        VStack(spacing: 8) {
          Capsule().fill(Color.white.opacity(0.4)).frame(width: 40, height: 5)
            .padding(.top, 8)
          HStack {
            Text(L10n.tr(.gameMenuTitle)).font(.headline).foregroundStyle(.white)
            Spacer()
            Button(action: close) {
              Image(systemName: "xmark").font(.system(size: 15, weight: .bold))
                .foregroundStyle(.white.opacity(0.85))
                .frame(width: 34, height: 34)
                .background(Circle().fill(Color.white.opacity(0.12)))
                .frame(width: MessageMetrics.minTouch, height: MessageMetrics.minTouch)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(L10n.tr(.close))
          }
          .padding(.horizontal, 12)
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
        .gesture(pull)
        Divider().overlay(Color.white.opacity(0.15))
        ScrollView { menuContent.padding(.horizontal, 18).padding(.vertical, 14) }
          .frame(maxHeight: geo.size.height * 0.8)
          .fixedSize(horizontal: false, vertical: true)
      }
      .padding(.bottom, geo.safeAreaInsets.bottom)
      .background(
        UnevenRoundedRectangle(topLeadingRadius: 22, topTrailingRadius: 22, style: .continuous)
          .fill(Theme.panel.opacity(0.98))
          .overlay(
            UnevenRoundedRectangle(topLeadingRadius: 22, topTrailingRadius: 22, style: .continuous)
              .stroke(Color.white.opacity(0.12))
          )
          .ignoresSafeArea(edges: .bottom)
      )
      .offset(y: drag)
    }
    .transition(.move(edge: .bottom).combined(with: .opacity))
  }

  @ViewBuilder
  private var menuContent: some View {
    let s = settingsStore.settings
    VStack(alignment: .leading, spacing: 18) {
      VStack(alignment: .leading, spacing: 8) {
        Text(L10n.tr(.cfgOrientation)).font(.caption).foregroundStyle(.white.opacity(0.6))
        Picker(
          L10n.tr(.cfgOrientation),
          selection: Binding(
            get: { s.orientation }, set: { v in settingsStore.update { $0.orientation = v } })
        ) {
          Text(OrientationMode.portrait.label).tag(OrientationMode.portrait)
          Text(OrientationMode.landscape.label).tag(OrientationMode.landscape)
          Text(OrientationMode.auto.label).tag(OrientationMode.auto)
        }
        .pickerStyle(.segmented)
      }
      VStack(alignment: .leading, spacing: 8) {
        Text(L10n.tr(.cfgScriptLang)).font(.caption).foregroundStyle(.white.opacity(0.6))
        Picker(
          L10n.tr(.cfgScriptLang),
          selection: Binding(
            get: { s.lang }, set: { v in settingsStore.update { $0.lang = v } })
        ) {
          Text(DisplayLang.jp.longLabel).tag(DisplayLang.jp)
          Text(DisplayLang.cn.longLabel).tag(DisplayLang.cn)
          Text(DisplayLang.both.longLabel).tag(DisplayLang.both)
        }
        .pickerStyle(.segmented)
      }
      VStack(alignment: .leading, spacing: 8) {
        Text(L10n.tr(.cfgFurigana)).font(.caption).foregroundStyle(.white.opacity(0.6))
        Picker(
          L10n.tr(.cfgFurigana),
          selection: Binding(
            get: { s.furiganaMode }, set: { v in settingsStore.update { $0.furiganaMode = v } })
        ) {
          ForEach(FuriganaMode.allCases, id: \.self) {
            Text($0.label).tag($0)
          }
        }
        .pickerStyle(.segmented)
      }
      LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
        PillButton(
          "\(s.windowMode == .adv ? "ADV → NOVEL" : "NOVEL → ADV")",
          systemImage: "text.alignleft"
        ) {
          settingsStore.update { $0.windowMode = $0.windowMode.next() }
        }
        PillButton(
          L10n.tr(.gameMenuFontScale, fontLabel(s.textScale)), systemImage: "textformat.size"
        ) {
          settingsStore.update {
            $0.textScale = $0.nextTextScalePreset()
            $0.deckTextScale = $0.textScale
          }
        }
        PillButton(L10n.tr(.gameMenuHideWindow)) {
          session.overlay = .none
          session.windowHidden = true
        }
        PillButton(
          s.aiTapToAnalyze ? L10n.tr(.gameMenuTapAnalyzeOn) : L10n.tr(.gameMenuTapAnalyzeOff),
          tint: s.aiTapToAnalyze ? RimPalette.ai : .white, filled: s.aiTapToAnalyze
        ) {
          settingsStore.update { $0.aiTapToAnalyze.toggle() }
        }
        if !session.inReplay {
          PillButton(L10n.tr(.gameMenuQuickLoad), systemImage: "bolt.fill") {
            session.overlay = .none
            session.quickLoad()
          }
        }
      }
      Divider().overlay(Color.white.opacity(0.15))
      LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
        if !session.inReplay {
          PillButton(
            L10n.tr(.gameMenuSave), systemImage: "square.and.arrow.down", tint: Theme.accent
          ) {
            session.overlay = .save
          }
          PillButton(L10n.tr(.gameMenuLoad), systemImage: "square.and.arrow.up", tint: Theme.accent)
          {
            session.overlay = .load
          }
        }
        PillButton(L10n.tr(.gameMenuBacklog), systemImage: "text.bubble") {
          session.overlay = .backlog
        }
        PillButton(L10n.tr(.gameMenuConfig), systemImage: "gearshape") {
          session.overlay = .config
        }
        if session.inReplay {
          PillButton(L10n.tr(.gameMenuExitReplay), systemImage: "house", tint: Theme.danger) {
            session.overlay = .none
            session.exitToTitle()
          }
        } else {
          PillButton(L10n.tr(.gameMenuReturnTitle), systemImage: "house", tint: Theme.danger) {
            confirmTitle = true
          }
        }
        PillButton(
          L10n.tr(.gameMenuResume), systemImage: "play.fill", tint: Theme.gold, filled: true
        ) {
          session.overlay = .none
        }
      }
    }
  }

  private func fontLabel(_ p: Int) -> String {
    if let l = TextScale.presetLabel(p) {
      return "\(l) \(p)%"
    }
    return "\(p)%"
  }
}

/// Shown when the main story ends.
struct EndCard: View {
  @ObservedObject private var l10n = L10nStore.shared
  let onTitle: () -> Void

  var body: some View {
    ZStack {
      Color.black.opacity(0.75).ignoresSafeArea()
      VStack(spacing: 22) {
        Text(L10n.tr(.endCardText)).font(.system(size: 34, weight: .semibold, design: .serif))
          .foregroundStyle(.white)
        PillButton(
          L10n.tr(.gameMenuReturnTitle), systemImage: "house", tint: Theme.gold, filled: true,
          action: onTitle
        )
        .frame(width: 220)
      }
    }
  }
}
