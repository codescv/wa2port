// Copyright 2026 Google LLC
//
// Title screen: version line (`白色相簿2 · ホワイトアルバム2 · vX.Y.Z`), hero pills
// (one-tap `同步存档 Sync Saves` with latest save time, `⟳ 横屏/竖屏`), New Game
// IC (1001) / CC (2001), 继续 Continue (latest save), Load, CG / BGM / Scene
// Replay galleries, Config, resource preflight link, sync result banner, and
// in-layout `AgentFeedbackDialog`.

import SwiftUI
import UniformTypeIdentifiers

/// Gentle falling-snow backdrop (title only). Runs at a smooth, low-CPU 30 FPS
/// and stops ticking while a modal dialog covers the title.
struct SnowBackdrop: View {
  var paused: Bool = false

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: paused)) { tl in
      Canvas { ctx, size in
        let t = tl.date.timeIntervalSinceReferenceDate
        for i in 0..<70 {
          let seed = Double(i) * 12.9898
          let speed = 18 + (sin(seed) * 0.5 + 0.5) * 30
          let x0 = (sin(seed * 3.1) * 0.5 + 0.5) * size.width
          let y =
            (t * speed + Double(i) * 37).truncatingRemainder(dividingBy: Double(size.height + 20))
            - 10
          let x = x0 + sin(t * 0.6 + seed) * 18
          let r = 1.2 + (cos(seed) * 0.5 + 0.5) * 2.4
          ctx.fill(
            Path(ellipseIn: CGRect(x: x, y: y, width: r * 2, height: r * 2)),
            with: .color(.white.opacity(0.25 + 0.45 * (r / 3.6))))
        }
      }
    }
    .ignoresSafeArea()
    .allowsHitTesting(false)
  }
}

struct TitleScreen: View {
  @ObservedObject var model: AppModel
  @ObservedObject var settingsStore: SettingsStore
  @ObservedObject private var l10n = L10nStore.shared
  @State private var showFeedbackDialog = false

  var body: some View {
    GeometryReader { geo in
      let landscape = geo.size.width > geo.size.height
      ZStack {
        Theme.background
        SnowBackdrop(paused: showFeedbackDialog)

        if landscape {
          HStack(spacing: 28) {
            heroSection(landscape: true)
              .frame(maxWidth: .infinity, alignment: .leading)
            ScrollView(showsIndicators: false) {
              menu.padding(.vertical, 18)
            }
            .frame(width: min(380, geo.size.width * 0.45))
          }
          .padding(.horizontal, 28)
        } else {
          VStack(spacing: 18) {
            Spacer(minLength: 16)
            heroSection(landscape: false)
              .padding(.horizontal, 20)
            ScrollView(showsIndicators: false) {
              menu.padding(.horizontal, 24).padding(.bottom, 20)
            }
          }
        }

        // Top bar quick access
        VStack {
          HStack {
            Button {
              model.route = .preflight
            } label: {
              Label(L10n.tr(.titleAssetsBtn), systemImage: "folder")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.white.opacity(0.88))
                .padding(.horizontal, 12).padding(.vertical, 7)
                .background(Capsule().fill(Color.white.opacity(0.10)))
            }
            Spacer()
            Button {
              showFeedbackDialog = true
            } label: {
              Label(L10n.tr(.titleFeedbackBtn), systemImage: "envelope")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.white.opacity(0.88))
                .padding(.horizontal, 12).padding(.vertical, 7)
                .background(Capsule().fill(Color.white.opacity(0.10)))
            }
          }
          Spacer()
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)

        TitleSyncFeedbackOverlay(coordinator: model.titleSync)

        if showFeedbackDialog {
          AgentFeedbackDialog(
            settingsStore: settingsStore,
            onDismiss: { showFeedbackDialog = false },
            currentVersion: AgentFeedbackHelper.currentVersion,
            session: model.session
          )
        }
      }
    }
    .onAppear { model.refreshContinue() }
  }

  private func heroSection(landscape: Bool) -> some View {
    let valid = model.assets?.isValid == true
    let orientationLabel: String = {
      switch settingsStore.settings.orientation {
      case .landscape: return L10n.tr(.titleToPortrait)
      case .portrait: return L10n.tr(.titleToLandscape)
      case .auto: return landscape ? L10n.tr(.titleToPortrait) : L10n.tr(.titleToLandscape)
      }
    }()

    return VStack(alignment: landscape ? .leading : .center, spacing: 8) {
      Text("WHITE ALBUM 2")
        .font(.system(size: landscape ? 36 : 32, weight: .light, design: .serif))
        .tracking(4)
        .foregroundStyle(.white)

      Text(L10n.tr(.titleSubtitle, AgentFeedbackHelper.currentVersion))
        .font(.system(size: 15, weight: .medium, design: .serif))
        .foregroundStyle(Theme.accent)

      // Hero action pills: one-tap Sync Saves (latest save time) + orientation toggle
      WrapLayout(spacing: 8, lineSpacing: 8) {
        TitleSyncSavesButton(
          coordinator: model.titleSync, syncManager: model.syncManager,
          latestSaveMs: TitleSyncSupport.latestSaveTimestampMs(
            meta: model.continueMeta, store: model.saves))
        heroPill(orientationLabel) {
          model.toggleOrientation()
        }
      }
      .padding(.top, 4)

      Button {
        model.route = .preflight
      } label: {
        Text(
          valid
            ? L10n.tr(
              .titleAssetsReady, model.source?.label ?? L10n.tr(.titleAssetsReadyFallback))
            : L10n.tr(.titleAssetsMissing)
        )
        .font(.system(size: 12))
        .foregroundStyle(valid ? .white.opacity(0.55) : Color(red: 1.0, green: 0.69, blue: 0.63))
        .lineLimit(2)
      }
      .buttonStyle(.plain)
      .padding(.top, 2)
    }
    .multilineTextAlignment(landscape ? .leading : .center)
  }

  private func heroPill(_ label: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(label)
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(Theme.accent)
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .frame(minHeight: 36)
        .background(
          Capsule()
            .fill(Theme.accent.opacity(0.16))
            .overlay(Capsule().stroke(Theme.accent.opacity(0.65), lineWidth: 1))
        )
    }
    .buttonStyle(.plain)
  }

  private var menu: some View {
    let valid = model.assets?.isValid == true
    return VStack(spacing: 10) {
      if let meta = model.continueMeta {
        Button(action: model.continueGame) {
          HStack(spacing: 10) {
            if let img = meta.thumbnail {
              Image(uiImage: img).resizable().aspectRatio(16 / 9, contentMode: .fill)
                .frame(width: 80, height: 45).clipShape(RoundedRectangle(cornerRadius: 5))
            }
            VStack(alignment: .leading, spacing: 2) {
              Text(L10n.tr(.titleContinue)).font(.system(size: 16, weight: .bold))
                .foregroundStyle(.black)
              Text(meta.previewCn.isEmpty ? meta.previewJp : meta.previewCn)
                .font(.system(size: 11)).foregroundStyle(.black.opacity(0.7)).lineLimit(1)
            }
            Spacer(minLength: 0)
            Image(systemName: "play.fill").foregroundStyle(.black)
          }
          .padding(.horizontal, 14).padding(.vertical, 9)
          .background(Capsule().fill(Theme.gold))
        }
        .buttonStyle(PressScaleStyle())
      }
      HStack(spacing: 10) {
        PillButton(
          L10n.tr(.titleIc), systemImage: "snowflake", tint: valid ? Theme.accent : .gray
        ) {
          model.newGame(scene: "1001")
        }
        PillButton(
          L10n.tr(.titleCc), systemImage: "sparkles", tint: valid ? Theme.accent : .gray
        ) {
          model.newGame(scene: "2001")
        }
      }
      HStack(spacing: 10) {
        PillButton(L10n.tr(.titleLoad), systemImage: "tray.and.arrow.up") { model.route = .load }
        PillButton(L10n.tr(.titleReplay), systemImage: "film.stack") {
          if valid {
            model.route = .sceneReplay
          } else {
            model.route = .preflight
          }
        }
      }
      HStack(spacing: 10) {
        PillButton(L10n.tr(.titleCgGallery), systemImage: "photo.on.rectangle") {
          if valid {
            model.route = .cgGallery
          } else {
            model.route = .preflight
          }
        }
        PillButton(L10n.tr(.titleBgmGallery), systemImage: "music.note") {
          if valid {
            model.route = .bgmGallery
          } else {
            model.route = .preflight
          }
        }
      }
      HStack(spacing: 10) {
        PillButton(L10n.tr(.titleConfig), systemImage: "gearshape") { model.openConfig() }
        PillButton(L10n.tr(.titleAssetsCheck), systemImage: "folder") { model.route = .preflight }
      }
    }
  }
}

/// Resource check: game folder source, archive checklist, AI pack status.
struct PreflightScreen: View {
  @ObservedObject var model: AppModel
  @ObservedObject private var l10n = L10nStore.shared
  @State private var importing = false

  var body: some View {
    let missingRequired = model.preflightRows.filter { $0.required && !$0.present }
    let valid = model.assets?.isValid == true
    VStack(spacing: 0) {
      HStack {
        VStack(alignment: .leading, spacing: 2) {
          Text(L10n.tr(.preflightTitle)).font(.system(size: 22, weight: .bold, design: .serif))
            .foregroundStyle(.white)
          Text(L10n.tr(.preflightSubtitle, AgentFeedbackHelper.currentVersion))
            .font(.caption).foregroundStyle(.white.opacity(0.6))
        }
        Spacer()
        if valid {
          Button(L10n.tr(.preflightEnterTitle)) { model.route = .title }
            .font(.system(size: 15, weight: .bold))
            .buttonStyle(.borderedProminent)
        } else {
          Button(L10n.tr(.preflightBackTitle)) { model.route = .title }
            .font(.system(size: 14, weight: .semibold))
            .buttonStyle(.bordered)
        }
      }
      .padding(16)
      List {
        Section(L10n.tr(.preflightGameFolderSection)) {
          VStack(alignment: .leading, spacing: 4) {
            Text(model.source?.label ?? L10n.tr(.preflightNotSet)).font(.subheadline.bold())
            Text(model.source?.url.path ?? "").font(.caption2).foregroundStyle(.secondary)
              .textSelection(.enabled)
          }
          Button {
            importing = true
          } label: {
            Label(L10n.tr(.preflightPickFolder), systemImage: "folder.badge.plus")
          }
          if model.folders.hasBookmark {
            Button(role: .destructive) {
              model.forgetPickedFolder()
            } label: {
              Label(L10n.tr(.preflightUseSandbox), systemImage: "arrow.uturn.backward")
            }
          }
          Button {
            model.rescan()
          } label: {
            Label(L10n.tr(.preflightRescan), systemImage: "arrow.clockwise")
          }
          Text(L10n.tr(.preflightFolderHint))
            .font(.caption).foregroundStyle(.secondary)
        }
        if !missingRequired.isEmpty {
          Section {
            ForEach(missingRequired) { r in
              Label(
                L10n.tr(.preflightMissingRequired, r.title),
                systemImage: "exclamationmark.triangle.fill"
              )
              .foregroundStyle(Theme.danger)
            }
          }
        }
        Section(L10n.tr(.preflightArchivesSection)) {
          ForEach(model.preflightRows) { r in
            HStack(alignment: .top, spacing: 10) {
              Image(
                systemName: r.present
                  ? "checkmark.circle.fill" : (r.required ? "xmark.octagon.fill" : "minus.circle")
              )
              .foregroundStyle(r.present ? .green : (r.required ? Theme.danger : .secondary))
              VStack(alignment: .leading, spacing: 2) {
                Text(r.title).font(.subheadline)
                Text(r.detail).font(.caption).foregroundStyle(.secondary)
              }
            }
          }
          if let a = model.assets {
            HStack {
              Text(L10n.tr(.preflightScriptsLabel))
              Spacer()
              Text(
                "\(a.hasJapaneseScript ? L10n.tr(.preflightScriptJpOk) : L10n.tr(.preflightScriptJpMissing))  \(a.hasChineseScript ? L10n.tr(.preflightScriptCnOk) : L10n.tr(.preflightScriptCnMissing))"
              )
              .foregroundStyle(.secondary)
            }
          }
        }
        Section(L10n.tr(.preflightAiPackSection)) {
          HStack(alignment: .top, spacing: 10) {
            Image(systemName: model.aiPackPresent ? "brain.head.profile" : "tray")
              .foregroundStyle(model.aiPackPresent ? Theme.accent : .secondary)
            Text(model.aiPackStatus).font(.caption)
          }
          Button {
            model.refreshAiPack()
          } label: {
            Label(L10n.tr(.preflightRecheck), systemImage: "arrow.clockwise")
          }
        }
      }
      .scrollContentBackground(.hidden)
    }
    .fileImporter(
      isPresented: $importing, allowedContentTypes: [.folder], allowsMultipleSelection: false
    ) { result in
      if case .success(let urls) = result, let u = urls.first {
        model.pickedFolder(u)
      } else if case .failure(let e) = result {
        model.alert = L10n.tr(.preflightPickFailed, e.localizedDescription)
      }
    }
  }
}
