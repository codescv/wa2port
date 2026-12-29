// Copyright 2026 Google LLC
//
// The game screen. One GameSession drives both layouts; the layout is chosen
// from the measured window (`height > width` = portrait Split-Stage Theater,
// else landscape 16:9 letterboxed stage with the ADV window / NOVEL page), so
// rotating never resets the VM, the audio or a running transition.

import SwiftUI

public struct GameScreen: View {
  @ObservedObject var session: GameSession
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject var ai: AiLearningController
  @ObservedObject private var l10n = L10nStore.shared
  let assets: WA2Assets
  let syncManager: CloudSyncManager?

  public init(
    session: GameSession, settingsStore: SettingsStore, ai: AiLearningController, assets: WA2Assets,
    syncManager: CloudSyncManager? = nil
  ) {
    self.session = session
    self.settingsStore = settingsStore
    self.ai = ai
    self.assets = assets
    self.syncManager = syncManager
  }

  public var body: some View {
    GeometryReader { geo in
      let insets = geo.safeAreaInsets
      let full = CGSize(
        width: geo.size.width + insets.leading + insets.trailing,
        height: geo.size.height + insets.top + insets.bottom)
      let portrait = full.height > full.width
      ZStack(alignment: .topLeading) {
        Color.black
        if portrait {
          portraitLayout(full: full, insets: insets)
        } else {
          landscapeLayout(full: full)
        }
        overlays(full: full, insets: insets, portrait: portrait)
      }
      .frame(width: full.width, height: full.height)
      .ignoresSafeArea()
    }
    .background(Color.black.ignoresSafeArea())
    .statusBarHidden(true)
    .persistentSystemOverlays(.hidden)
  }

  private var gestures: some View {
    GameGestureLayer(
      onTap: { session.onTap() },
      onTwoFingerTap: {
        guard session.overlay == .none else { return }
        session.windowHidden.toggle()
      },
      onSwipeUp: {
        if session.overlay == .none && !session.windowHidden { session.overlay = .backlog }
      },
      onSwipeDown: {
        if session.overlay != .none {
          session.overlay = .none
        } else if session.windowHidden {
          session.windowHidden = false
        }
      },
      onHold: { held in session.holdSkip(held) }
    )
  }

  // MARK: - Landscape

  @ViewBuilder
  private func landscapeLayout(full: CGSize) -> some View {
    let sw = min(full.width, full.height * 16 / 9)
    let sh = sw * 9 / 16
    let stageSize = CGSize(width: sw, height: sh)
    let ox = (full.width - sw) / 2
    let oy = (full.height - sh) / 2
    let k = sw / 1280
    let s = settingsStore.settings
    gestures.frame(width: full.width, height: full.height)
    ZStack(alignment: .topLeading) {
      StageLayer(session: session, size: stageSize).allowsHitTesting(false)
      if s.windowMode == .novel {
        NovelPage(session: session, settingsStore: settingsStore, stageSize: stageSize)
      } else {
        AdvMessageWindow(session: session, settingsStore: settingsStore, stageSize: stageSize)
      }
      if !session.choices.isEmpty && !session.windowHidden {
        StageChoices(session: session, settingsStore: settingsStore, stageSize: stageSize)
      }
      if !session.windowHidden {
        // Top-right HUD of the 16:9 stage: clear of the ADV window's `✨ AI解读` / `🔊 重听`
        // rim pills and of the top-left mode indicators, with a >= 32pt key height.
        let keyH = max(32, 34 * k)
        QuickBar(session: session, settingsStore: settingsStore, portrait: false, height: keyH)
          .padding(.trailing, max(12, 16 * k))
          .frame(width: sw, alignment: .trailing)
          .offset(x: 0, y: max(8, 8 * k))
      }
    }
    .frame(width: sw, height: sh, alignment: .topLeading)
    .offset(x: ox, y: oy)
  }

  // MARK: - Portrait Split-Stage Theater

  @ViewBuilder
  private func portraitLayout(full: CGSize, insets: EdgeInsets) -> some View {
    let f = WA2Layout.portraitFrame(
      forWidth: full.width, height: full.height, insetTop: insets.top, insetBottom: insets.bottom)
    let v: (String) -> CGFloat = { CGFloat(f[$0]?.doubleValue ?? 0) }
    let stageSize = CGSize(width: v("stageW"), height: v("stageH"))
    let deckSize = CGSize(width: v("deckW"), height: max(60, v("deckH")))
    ZStack(alignment: .topLeading) {
      gestures.frame(width: full.width, height: v("hudY"))
      StageLayer(session: session, size: stageSize)
        .allowsHitTesting(false)
        .offset(x: v("stageX"), y: v("stageY"))
      if settingsStore.settings.windowMode == .novel {
        PortraitNovelDeck(session: session, settingsStore: settingsStore, size: deckSize)
          .offset(x: v("deckX"), y: v("deckY"))
          .opacity(session.windowHidden ? 0 : 1)
          .allowsHitTesting(!session.windowHidden)
      } else {
        ReadingDeck(session: session, settingsStore: settingsStore, size: deckSize)
          .offset(x: v("deckX"), y: v("deckY"))
          .opacity(session.windowHidden ? 0 : 1)
          .allowsHitTesting(!session.windowHidden)
      }
      HStack(spacing: 0) {
        QuickBar(session: session, settingsStore: settingsStore, portrait: true, height: v("hudH"))
      }
      .frame(width: full.width, height: v("hudH"))
      .background(alignment: .top) {
        Rectangle().fill(Color(red: 0.04, green: 0.05, blue: 0.09).opacity(0.96))
          .frame(height: v("hudH") + insets.bottom)
          .overlay(alignment: .top) { Rectangle().fill(Color.white.opacity(0.12)).frame(height: 1) }
      }
      .offset(x: 0, y: v("hudY"))
      .opacity(session.windowHidden ? 0 : 1)
      .allowsHitTesting(!session.windowHidden)
    }
    .frame(width: full.width, height: full.height, alignment: .topLeading)
  }

  // MARK: - Mode indicators

  /// Top-left mode row: `SKIP ▶▶` / `AUTO ▶` plus the tappable 「✨ 点词 ×」 off-switch badge.
  @ViewBuilder
  private func modeIndicators(insets: EdgeInsets) -> some View {
    let s = settingsStore.settings
    let showTap =
      s.aiTapToAnalyze && s.windowMode != .novel && session.overlay == .none && !ai.isPresented
      && session.movie == nil
    HStack(spacing: 8) {
      if session.skipping {
        modeChip("SKIP ▶▶", color: Theme.gold)
      } else if session.autoMode {
        modeChip("AUTO ▶", color: Theme.accent)
      }
      if showTap {
        Button {
          settingsStore.update { $0.aiTapToAnalyze = false }
          session.showToast(L10n.tr(.toastTapAnalyzeOff))
        } label: {
          HStack(spacing: 4) {
            Text(L10n.tr(.chipTapAnalyze))
            Image(systemName: "xmark").font(.system(size: 10, weight: .heavy))
          }
          .font(.system(size: 13, weight: .heavy, design: .rounded))
          .foregroundStyle(RimPalette.ai)
          .padding(.horizontal, 10).padding(.vertical, 4)
          .background(
            Capsule().fill(Color.black.opacity(0.6))
              .overlay(Capsule().stroke(RimPalette.ai.opacity(0.6), lineWidth: 1))
          )
          .frame(minWidth: MessageMetrics.minTouch, minHeight: MessageMetrics.minTouch)
          .contentShape(Rectangle())
        }
        .buttonStyle(PressScaleStyle())
        .accessibilityLabel(L10n.tr(.chipTapAnalyzeA11y))
      }
    }
    .frame(minHeight: MessageMetrics.minTouch)
    .padding(.top, insets.top + 2)
    .padding(.leading, insets.leading + 12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func modeChip(_ text: String, color: Color) -> some View {
    Text(text).font(.system(size: 13, weight: .heavy, design: .rounded))
      .foregroundStyle(color)
      .padding(.horizontal, 10).padding(.vertical, 4)
      .background(Capsule().fill(Color.black.opacity(0.6)))
      .allowsHitTesting(false)
  }

  // MARK: - Overlays

  @ViewBuilder
  private func overlays(full: CGSize, insets: EdgeInsets, portrait: Bool) -> some View {
    let s = settingsStore.settings
    ZStack {
      VStack {
        if let undo = session.undo {
          ToastPill(text: undo.message, actionTitle: L10n.tr(.toastUndoAction)) {
            session.performUndo()
          }
            .transition(.move(edge: .top).combined(with: .opacity))
        } else if let t = session.toast {
          ToastPill(text: t).transition(.move(edge: .top).combined(with: .opacity))
        }
        Spacer()
      }
      .padding(.top, insets.top + 12)
      .animation(.easeInOut(duration: 0.2), value: session.undo?.id)
      .animation(.easeInOut(duration: 0.2), value: session.toast)
      .allowsHitTesting(session.undo != nil)

      modeIndicators(insets: insets)

      Group {
        switch session.overlay {
        case .none:
          EmptyView()
        case .menu:
          GameMenuView(session: session, settingsStore: settingsStore)
        case .backlog:
          BacklogView(session: session, settingsStore: settingsStore)
        case .save, .load:
          OverlayPanel(
            title: session.overlay == .save ? L10n.tr(.headerSave) : L10n.tr(.headerLoad),
            onClose: { session.overlay = .none }
          ) {
            SaveLoadView(
              saves: session.saves, mode: session.overlay == .save ? .save : .load,
              onSave: { slot in session.save(to: slot) },
              onLoad: { slot in
                session.overlay = .none
                session.load(from: slot)
              })
          }
        case .config:
          OverlayPanel(title: L10n.tr(.headerConfig), onClose: { session.overlay = .none }) {
            ConfigView(settingsStore: settingsStore, ai: ai, syncManager: syncManager)
          }
        }
      }
      .padding(.top, insets.top)
      .padding(.leading, insets.leading)
      .padding(.trailing, insets.trailing)
      .animation(.easeOut(duration: 0.22), value: session.overlay)

      if ai.isPresented {
        AiBreakdownOverlay(controller: ai, onPlayVoice: { v in session.audio.playVoice(v) })
          .padding(.top, insets.top)
          .padding(.bottom, insets.bottom)
          .transition(.move(edge: .bottom))
      }

      if let stem = session.movie {
        MovieOverlay(
          stem: stem, assets: assets, viewed: session.isMovieViewed(stem), volume: s.bgmVolume,
          insets: insets,
          onFinish: { session.movieFinished() }
        )
        .id(stem)
      }

      if session.ended && !session.inReplay {
        EndCard { session.exitToTitle() }
      }
    }
    .frame(width: full.width, height: full.height)
  }
}
