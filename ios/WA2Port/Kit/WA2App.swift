// Copyright 2026 Google LLC
//
// App model (game folder, system data, audio, AI controller,
// navigation, the active GameSession, orientation) and the root view that
// routes between the title, preflight, game, galleries, config and load
// screens.

import Combine
import Foundation
import SwiftUI
import UIKit

public enum AppRoute: Equatable, Sendable {
  case preflight
  case title
  case game
  case cgGallery
  case bgmGallery
  case sceneReplay
  case config
  case load
}

/// Orientation lock read by the app delegate.
@MainActor
public enum OrientationLock {
  public static var mask: UIInterfaceOrientationMask = .portrait

  public static func apply(_ mode: OrientationMode) {
    let m: UIInterfaceOrientationMask
    switch mode {
    case .portrait: m = .portrait
    case .landscape: m = .landscape
    case .auto: m = UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    }
    mask = m
    for scene in UIApplication.shared.connectedScenes {
      guard let ws = scene as? UIWindowScene else { continue }
      for w in ws.windows { w.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations() }
      ws.requestGeometryUpdate(.iOS(interfaceOrientations: m)) { _ in }
    }
  }
}

/// UIApplicationDelegate providing the dynamic orientation mask.
public final class WA2AppDelegate: NSObject, UIApplicationDelegate {
  public func application(
    _ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?
  ) -> UIInterfaceOrientationMask {
    MainActor.assumeIsolated { OrientationLock.mask }
  }
}

@MainActor
public final class AppModel: ObservableObject {
  public let settingsStore: SettingsStore
  public let saves: SaveStore
  public let folders: GameFolderManager
  public let audio: AudioEngine
  public let ai: AiLearningController
  public let syncManager: CloudSyncManager
  /// Title 「同步存档」 one-tap sync button state.
  public let titleSync: TitleSyncCoordinator
  public let system: WA2SystemData

  @Published public var route: AppRoute = .title
  /// Tab ConfigView opens on the next time `route` becomes `.config`.
  @Published public private(set) var configInitialCategory: ConfigCategory = .all
  @Published public private(set) var assets: WA2Assets?
  @Published public private(set) var source: GameFolderSource?
  @Published public private(set) var preflightRows: [PreflightRow] = []
  @Published public private(set) var aiPackStatus = L10n.tr(.checking)
  @Published public private(set) var aiPackPresent = false
  @Published public private(set) var session: GameSession?
  @Published public private(set) var continueMeta: SlotMeta?
  @Published public var alert: String?
  @Published public private(set) var scanning = false

  private var compositor: WA2Compositor?
  private var cancellables: Set<AnyCancellable> = []
  private lazy var cnCells: String? = Self.bundleText("cn_cells", "tsv")
  private lazy var cnRemap: String? = Self.bundleText("cn_render_remap", "tsv")

  public init() {
    AppPaths.ensureDocumentFolders()
    settingsStore = SettingsStore()
    saves = SaveStore()
    folders = GameFolderManager()
    let audioEngine = AudioEngine()
    audio = audioEngine
    ai = AiLearningController()
    syncManager = CloudSyncManager(saveStore: saves, settingsStore: settingsStore)
    titleSync = TitleSyncCoordinator(syncManager: syncManager)
    system = WA2SystemData()
    ai.onPlayVoice = { [weak audioEngine] v in audioEngine?.playVoice(v) }
    if let d = SystemDataMerger.readFile(at: AppPaths.systemFile),
      let json = String(data: d, encoding: .utf8)
    {
      try? system.loadJSON(json)
    }
    syncManager.onBeforeSync = { [weak self] in
      self?.saves.flushPendingAutoSave(suppressMutationNotification: true)
      self?.persistSystemNow()
    }
    syncManager.onSyncCompleted = { [weak self] savesChanged, systemChanged in
      guard let self else { return }
      if systemChanged {
        self.reloadSystemSafely()
      }
      // Always re-read saves (sync, one-tap title sync, or a resolved conflict) so the title
      // latest-save stamp and 「继续」 reflect downloaded / merged saves.
      self.titleSync.handleSyncCompleted(savesChanged: savesChanged, systemChanged: systemChanged)
    }
    titleSync.onRefreshSaves = { [weak self] in
      self?.refreshContinue()
    }
    titleSync.onOpenCloudSyncSettings = { [weak self] in
      self?.openConfig(.cloudSync)
    }
    saves.didChange
      .debounce(for: .milliseconds(250), scheduler: DispatchQueue.main)
      .sink { [weak self] in
        guard let self, self.route == .title else { return }
        self.refreshContinue()
      }
      .store(in: &cancellables)
    saves.onUserMutation = { [weak syncManager] in
      DispatchQueue.main.async {
        syncManager?.triggerAutoSync(reason: .saveMutated)
      }
    }
    let s = settingsStore.settings
    ai.aiPrefetchEnabled = s.aiPrefetchEnabled
    ai.aiPrefetchDailyLimit = s.aiPrefetchDailyLimit
    audio.setVolumes(bgm: s.bgmVolume, se: s.seVolume, voice: s.voiceVolume)
    settingsStore.$settings
      .sink { [weak self] s in
        guard let self else { return }
        self.audio.setVolumes(bgm: s.bgmVolume, se: s.seVolume, voice: s.voiceVolume)
        if self.ai.aiPrefetchEnabled != s.aiPrefetchEnabled {
          self.ai.aiPrefetchEnabled = s.aiPrefetchEnabled
        }
        if self.ai.aiPrefetchDailyLimit != s.aiPrefetchDailyLimit {
          self.ai.aiPrefetchDailyLimit = s.aiPrefetchDailyLimit
        }
      }
      .store(in: &cancellables)
    settingsStore.$settings
      .map(\.orientation)
      .removeDuplicates()
      .sink { mode in DispatchQueue.main.async { OrientationLock.apply(mode) } }
      .store(in: &cancellables)
    settingsStore.$settings
      .map(\.appLanguage)
      .removeDuplicates()
      .dropFirst()
      .sink { [weak self] _ in
        guard let self else { return }
        self.preflightRows = GameFolderManager.preflightRows(self.assets)
        self.refreshAiPack()
        self.ai.reloadPack()
      }
      .store(in: &cancellables)
    OrientationLock.mask = Self.mask(for: s.orientation)
    rescan()
    route = .title
    refreshContinue()
    syncManager.triggerAutoSync(reason: .appLaunch)
  }

  /// Flushes in-memory `WA2SystemData` to `AppPaths.systemFile` via locked disk union-merge before
  /// Cloud Sync reads disk.
  public func persistSystemNow() {
    Self.persistSystem(system, to: AppPaths.systemFile)
  }

  /// Atomically union-merges `system` with any on-disk `system.json` at `systemFile` under the
  /// shared `system.json` file lock so stale in-memory state can never regress newer disk unlocks.
  public static func persistSystem(_ system: WA2SystemData, to systemFile: URL) {
    let json = system.jsonString()
    guard !json.isEmpty else { return }
    _ = try? SystemDataMerger.mergeAndWrite(inMemoryData: Data(json.utf8), to: systemFile)
  }

  /// Safely reloads `AppPaths.systemFile` into `WA2SystemData`, union-merging any in-memory
  /// progress acquired while sync was in flight.
  public func reloadSystemSafely() {
    Self.reloadSystemSafely(system, from: AppPaths.systemFile)
  }

  /// Safely reloads `systemFile` into `system`, union-merging any in-memory progress acquired while
  /// sync was in flight and atomically persisting the union back to disk under the shared
  /// `system.json` file lock whenever disk lacked in-memory progress.
  public static func reloadSystemSafely(_ system: WA2SystemData, from systemFile: URL) {
    let memData = Data(system.jsonString().utf8)
    guard
      let merged = SystemDataMerger.mergeDiskAndPersistIfChanged(
        inMemoryData: memData, at: systemFile),
      let mergedStr = String(data: merged, encoding: .utf8)
    else { return }
    try? system.loadJSON(mergedStr)
  }

  private static func mask(for mode: OrientationMode) -> UIInterfaceOrientationMask {
    switch mode {
    case .portrait: return .portrait
    case .landscape: return .landscape
    case .auto: return .allButUpsideDown
    }
  }

  private static func bundleText(_ name: String, _ ext: String) -> String? {
    if let u = Bundle.main.url(forResource: name, withExtension: ext),
      let s = try? String(contentsOf: u, encoding: .utf8)
    {
      return s
    }
    for path in Bundle.main.paths(forResourcesOfType: ext, inDirectory: nil)
    where (path as NSString).lastPathComponent == "\(name).\(ext)" {
      return try? String(contentsOfFile: path, encoding: .utf8)
    }
    return nil
  }

  // MARK: - Game folder

  /// Re-resolves the game folder (picked bookmark first, then Documents/wa2).
  public func rescan() {
    if let (src, a) = folders.firstValid() {
      source = src
      assets = a
    } else {
      source = folders.candidates().first
      assets = source.map { WA2Assets(rootPath: $0.url.path) }
    }
    compositor = assets.map { WA2Compositor(assets: $0) }
    preflightRows = GameFolderManager.preflightRows(assets)
    audio.attach(assets: assets)
    ai.attach(assets: assets?.isValid == true ? assets : nil)
    VibeDiagnosticLog.shared.log(
      "APP", "rescan dataValid=\(assets?.isValid == true) source=\(source?.label ?? "none")")
    refreshAiPack()
  }

  public func pickedFolder(_ url: URL) {
    guard folders.remember(pickedURL: url) else {
      alert = L10n.tr(.alertFolderAccessFailed)
      return
    }
    rescan()
    if assets?.isValid != true {
      alert = L10n.tr(.alertFolderInvalid)
    }
  }

  public func forgetPickedFolder() {
    folders.forgetBookmark()
    rescan()
  }

  public func refreshAiPack() {
    let path = AppPaths.aiPackFile.path
    aiPackStatus = L10n.tr(.checking)
    DispatchQueue.global(qos: .utility).async { [weak self] in
      var status: String
      var present = false
      if FileManager.default.fileExists(atPath: path) {
        do {
          let pack = try WA2AiPack.openPath(path)
          let size = ByteCountFormatter.string(fromByteCount: pack.fileBytes, countStyle: .file)
          status = L10n.tr(
            .aiPackStatusInstalled, pack.packVersion, pack.modelLabel, pack.entryCount,
            pack.sceneCount, size)
          present = true
        } catch {
          status = L10n.tr(
            .aiPackStatusReadError, L10n.localizedAiPackError(error.localizedDescription))
        }
      } else {
        status = L10n.tr(.aiPackStatusNotInstalled)
      }
      DispatchQueue.main.async {
        self?.aiPackStatus = status
        self?.aiPackPresent = present
      }
    }
  }

  public func refreshContinue() {
    let store = saves
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let m = store.latestContinuable()
      DispatchQueue.main.async { self?.continueMeta = m }
    }
  }

  // MARK: - Sessions

  private func makeSession() -> GameSession? {
    guard let assets, assets.isValid, let compositor else {
      alert = L10n.tr(.alertGameDataInvalid)
      route = .preflight
      return nil
    }
    session?.dispose()
    audio.stopAll()
    let engine = WA2Engine(assets: assets, system: system, cnCellsTSV: cnCells, cnRemapTSV: cnRemap)
    let s = GameSession(
      engine: engine, renderer: StageRenderer(compositor: compositor), audio: audio, saves: saves,
      settingsStore: settingsStore, ai: ai, system: system, systemFile: AppPaths.systemFile)
    ai.attachSession(s)
    s.onExit = { [weak self] toReplay in self?.endSession(toReplay: toReplay) }
    return s
  }

  public func newGame(scene: String) {
    guard let s = makeSession() else { return }
    if s.startNew(scene: scene) {
      session = s
      route = .game
    } else {
      s.dispose()
      ai.attachSession(nil)
      alert = L10n.tr(.alertStartSceneFailed, scene)
    }
  }

  public func continueGame() {
    guard let meta = continueMeta else { return }
    load(slot: meta.slot)
  }

  public func load(slot: Int) {
    guard let json = saves.read(slot) else {
      alert = L10n.tr(.alertSaveMissing)
      return
    }
    guard let s = makeSession() else { return }
    if s.startFromSave(json: json) {
      session = s
      route = .game
    } else {
      s.dispose()
      ai.attachSession(nil)
      alert = L10n.tr(.alertSaveIncompatible)
    }
  }

  public func launchReplay(slot: Int) {
    guard let s = makeSession() else { return }
    if s.startReplay(slot: slot) {
      session = s
      route = .game
    } else {
      s.dispose()
      ai.attachSession(nil)
      alert = L10n.tr(.alertReplayFailed, slot)
    }
  }

  private func endSession(toReplay: Bool) {
    session?.dispose()
    session = nil
    ai.attachSession(nil)
    ai.close()
    route = toReplay ? .sceneReplay : .title
    refreshContinue()
  }

  // MARK: - Lifecycle

  public func scenePhaseChanged(_ phase: ScenePhase) {
    switch phase {
    case .background:
      if let session {
        session.autoSave(synchronous: true)
        session.persistSystem()
        session.paused = true
        session.holdSkip(false)
      } else {
        saves.flushPendingAutoSave()
      }
      audio.pause()
    case .inactive:
      session?.paused = true
    case .active:
      session?.paused = false
      audio.resume()
      if route == .title {
        refreshContinue()
      }
      syncManager.triggerAutoSync(reason: .foregroundResume)
    @unknown default:
      break
    }
  }

  /// Opens Config on `category` (e.g. `.cloudSync` from the title 「同步存档」 button).
  public func openConfig(_ category: ConfigCategory = .all) {
    configInitialCategory = category
    route = .config
  }

  public func toggleOrientation() {
    settingsStore.update { $0.orientation = $0.orientation == .landscape ? .portrait : .landscape }
  }
}

/// Shows the AI breakdown outside the game (e.g. the sample preview).
struct AiOverlayHost: View {
  @ObservedObject var ai: AiLearningController
  let onPlayVoice: (String) -> Void

  var body: some View {
    if ai.isPresented {
      AiBreakdownOverlay(controller: ai, onPlayVoice: onPlayVoice)
    }
  }
}

/// Root view: routes between screens.
public struct WA2RootView: View {
  @StateObject private var model = AppModel()
  @ObservedObject private var l10n = L10nStore.shared
  @Environment(\.scenePhase) private var scenePhase

  public init() {}

  public var body: some View {
    ZStack {
      Theme.background
      switch model.route {
      case .preflight:
        PreflightScreen(model: model)
      case .title:
        TitleScreen(model: model, settingsStore: model.settingsStore)
      case .game:
        if let session = model.session, let assets = model.assets {
          GameScreen(
            session: session, settingsStore: model.settingsStore, ai: model.ai, assets: assets,
            syncManager: model.syncManager)
        } else {
          ProgressView().onAppear { model.route = .title }
        }
      case .cgGallery:
        if let assets = model.assets {
          CgGalleryScreen(assets: assets, system: model.system, settingsStore: model.settingsStore)
          {
            model.route = .title
          }
        }
      case .bgmGallery:
        if let assets = model.assets {
          BgmGalleryScreen(
            assets: assets, system: model.system, audio: model.audio,
            settingsStore: model.settingsStore
          ) { model.route = .title }
        }
      case .sceneReplay:
        if let assets = model.assets {
          SceneReplayScreen(
            assets: assets, system: model.system, settingsStore: model.settingsStore,
            onLaunch: { model.launchReplay(slot: $0) }, onClose: { model.route = .title })
        }
      case .config:
        VStack(spacing: 0) {
          GalleryHeader(
            title: L10n.tr(.headerConfig), subtitle: "", onClose: { model.route = .title }
          ) {
            EmptyView()
          }
          ConfigView(
            settingsStore: model.settingsStore, ai: model.ai,
            syncManager: model.syncManager, session: model.session,
            initialCategory: model.configInitialCategory)
        }
      case .load:
        VStack(spacing: 0) {
          GalleryHeader(
            title: L10n.tr(.headerLoad), subtitle: "", onClose: { model.route = .title }
          ) {
            EmptyView()
          }
          SaveLoadView(
            saves: model.saves, mode: .load, onSave: { _ in false },
            onLoad: { model.load(slot: $0) })
        }
      }
      if model.route != .game {
        AiOverlayHost(ai: model.ai) { v in model.audio.playVoice(v) }
      }
      CloudSyncConflictDialog(syncManager: model.syncManager)
    }
    .environment(\.appLanguage, l10n.resolved)
    .preferredColorScheme(.dark)
    .onChange(of: scenePhase) { model.scenePhaseChanged(scenePhase) }
    .alert(
      L10n.tr(.alertTitle),
      isPresented: Binding(get: { model.alert != nil }, set: { if !$0 { model.alert = nil } })
    ) {
      Button(L10n.tr(.ok), role: .cancel) { model.alert = nil }
    } message: {
      Text(model.alert ?? "")
    }
  }
}
