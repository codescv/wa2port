// Copyright 2026 Google LLC
//
// One play session: drives WA2Engine from a CADisplayLink, dispatches engine
// events to audio / movie, owns the typewriter + NOVEL page state, AUTO / SKIP,
// overlays, quick save / load, autosave and the 「撤销 Undo」 pill. A single
// session survives orientation changes (layouts only observe it).

import Combine
import Foundation
import QuartzCore
import UIKit

/// Overlays drawn above the game (the engine is paused while one is open).
public enum GameOverlay: Equatable, Sendable {
  case none
  case menu
  case backlog
  case save
  case load
  case config
}

/// A short-lived 「撤销 Undo」 offer.
public struct UndoOffer: Identifiable {
  public let id: Int
  public let message: String
  let perform: () -> Void
}

private final class DisplayLinkProxy: NSObject {
  weak var session: GameSession?
  @objc func tick(_ link: CADisplayLink) {
    MainActor.assumeIsolated { session?.frame(link) }
  }
}

@MainActor
public final class GameSession: ObservableObject {
  public let engine: WA2Engine
  public let renderer: StageRenderer
  public let audio: AudioEngine
  public let saves: SaveStore
  public let settingsStore: SettingsStore
  public let ai: AiLearningController
  private let system: WA2SystemData
  private let systemFile: URL

  // Published UI state.
  @Published public private(set) var stage: WA2StageSnapshot
  @Published public private(set) var line: WA2Line?
  @Published public private(set) var lineSerial = 0
  @Published public private(set) var page: [WA2Line] = []
  @Published public private(set) var choices: [WA2Choice] = []
  @Published public private(set) var visibleJp = 0
  @Published public private(set) var visibleCn = 0
  @Published public private(set) var revealDone = true
  @Published public private(set) var waitKind: WA2WaitKind = .none
  @Published public var autoMode = false
  @Published public var skipToggle = false
  @Published public private(set) var skipHeld = false
  /// True while an explicit SKIP tap should also fast-forward unread lines, even when
  /// `settings.skipAll` is off (e.g. an older saved `settings.json`).
  @Published public private(set) var forceSkipUnread = false
  @Published public var windowHidden = false
  @Published public var overlay: GameOverlay = .none
  @Published public private(set) var movie: String?
  @Published public private(set) var ended = false
  @Published public private(set) var toast: String?
  @Published public private(set) var undo: UndoOffer?
  /// True while running a Scene Replay (save / load disabled).
  @Published public private(set) var inReplay = false
  /// UTF-16 `spanStart` offsets of auto-furigana spans revealed by tapping in `.tap` mode.
  @Published public var revealedRubyStarts: Set<Int> = []

  /// Lines that fit one NOVEL page (set by the NOVEL view from its measured frame).
  public var novelCapacity = 8
  /// Paused by the app lifecycle (background).
  public var paused = false
  /// Called when the session wants to leave: `true` = back to Scene Replay list.
  public var onExit: ((Bool) -> Void)?

  private static let bundledFuriganaPack: WA2FuriganaPack? = {
    if let path = Bundle.main.path(forResource: "wa2_furigana", ofType: "bin"),
      let pack = try? WA2FuriganaPack.openFile(path)
    {
      return pack
    }
    for path in Bundle.main.paths(forResourcesOfType: "bin", inDirectory: nil)
    where (path as NSString).lastPathComponent == "wa2_furigana.bin" {
      if let pack = try? WA2FuriganaPack.openFile(path) { return pack }
    }
    return nil
  }()

  private let furiganaPack: WA2FuriganaPack?
  private var furiganaLookupCache: [String: [WA2ScriptRuby]] = [:]
  private static let furiganaLookupCacheLimit = 64
  private var cancellables: Set<AnyCancellable> = []

  private var link: CADisplayLink?
  private var lastTimestamp: CFTimeInterval = 0
  private var lastLineKey = ""
  private var revealMs: Double = 0
  private var autoWaitMs: Double = 0
  private var weSetSkip = false
  private var skipSuppressed = false
  private var pendingAutosave = false
  private var undoSeq = 0
  private var toastSeq = 0
  private var startedAsReplay = false
  private var needsStageFeed = true
  /// True while the display link runs at the low idle rate (UI overlay open).
  private var linkThrottled = false
  private var autoSaveGeneration: UInt64

  public init(
    engine: WA2Engine, renderer: StageRenderer, audio: AudioEngine, saves: SaveStore,
    settingsStore: SettingsStore, ai: AiLearningController, system: WA2SystemData, systemFile: URL,
    furiganaPack: WA2FuriganaPack? = nil
  ) {
    self.engine = engine
    self.renderer = renderer
    self.audio = audio
    self.saves = saves
    self.settingsStore = settingsStore
    self.ai = ai
    self.system = system
    self.systemFile = systemFile
    self.stage = engine.stage
    self.furiganaPack = furiganaPack ?? Self.bundledFuriganaPack
    self.autoSaveGeneration = saves.beginAutoSaveGeneration()
    settingsStore.$settings
      .map(\.furiganaMode)
      .removeDuplicates()
      .dropFirst()
      .sink { [weak self] _ in
        guard let self, !self.revealedRubyStarts.isEmpty else { return }
        self.revealedRubyStarts.removeAll()
      }
      .store(in: &cancellables)
    ai.$packInstalled
      .removeDuplicates()
      .dropFirst()
      .sink { [weak self] _ in
        self?.furiganaLookupCache.removeAll()
      }
      .store(in: &cancellables)
  }

  private var settings: AppSettings { settingsStore.settings }

  public var skipping: Bool { (skipHeld || skipToggle) && !skipSuppressed }
  public var hasVoice: Bool { line?.voiceFile != nil }
  public var isPausedForUI: Bool {
    paused || overlay != .none || movie != nil || ended || ai.isPresented
  }

  // MARK: - Lifecycle

  public func startNew(scene: String) -> Bool {
    resetUi()
    startedAsReplay = false
    let ok = engine.startScene(scene)
    VibeDiagnosticLog.shared.log("ENGINE", "startNew scene=\(scene) ok=\(ok)")
    afterStart()
    return ok
  }

  public func startReplay(slot: Int) -> Bool {
    resetUi()
    startedAsReplay = true
    let ok = engine.startReplaySlot(slot)
    VibeDiagnosticLog.shared.log("ENGINE", "startReplay slot=\(slot) ok=\(ok)")
    afterStart()
    return ok
  }

  /// Loads a save JSON as the session start (title 「继续」 / Load).
  public func startFromSave(json: String) -> Bool {
    resetUi()
    startedAsReplay = false
    do {
      try engine.loadJSON(json)
      VibeDiagnosticLog.shared.log("ENGINE", "startFromSave ok scene=\(engine.scene)")
    } catch {
      VibeDiagnosticLog.shared.log("ENGINE", "startFromSave error=\(error.localizedDescription)")
      return false
    }
    afterStart()
    completeLine()
    return true
  }

  private func afterStart() {
    inReplay = engine.replayMode != 0 || startedAsReplay
    syncWaitAndEvents()
    sync()
    startLink()
  }

  private func syncWaitAndEvents() {
    setWaitKind(engine.waitKind)
    dispatchEvents()
    if waitKind == .movie && movie == nil {
      let stem = engine.waitMovie
      if stem.isEmpty { engine.movieFinished() } else { beginMovie(stem) }
    }
  }

  private func beginMovie(_ stem: String) {
    let clean = stem.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty else {
      engine.movieFinished()
      return
    }
    if movie == nil {
      audio.pause()
    }
    movie = clean
  }

  private func resetUi() {
    audio.stopAll()
    renderer.reset()
    needsStageFeed = true
    lastLineKey = ""
    line = nil
    page = []
    choices = []
    if !revealedRubyStarts.isEmpty { revealedRubyStarts.removeAll() }
    furiganaLookupCache.removeAll()
    autoMode = false
    skipToggle = false
    skipHeld = false
    skipSuppressed = false
    forceSkipUnread = false
    windowHidden = false
    overlay = .none
    movie = nil
    ended = false
    undo = nil
    pendingAutosave = false
    revealDone = true
    engine.skipMode = .off
    weSetSkip = false
    autoSaveGeneration = saves.beginAutoSaveGeneration()
  }

  private func startLink() {
    guard link == nil else { return }
    let proxy = DisplayLinkProxy()
    proxy.session = self
    let l = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.tick(_:)))
    l.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
    l.add(to: .main, forMode: .common)
    link = l
    lastTimestamp = 0
  }

  /// Stops the frame loop and all audio, invalidating pending autosaves and persisting system data.
  public func dispose() {
    link?.invalidate()
    link = nil
    audio.stopAll()
    saves.invalidateAutoSaveGeneration(autoSaveGeneration)
    persistSystem()
  }

  // MARK: - Frame loop

  fileprivate func frame(_ l: CADisplayLink) {
    let now = l.timestamp
    let dt = lastTimestamp == 0 ? 1.0 / 60.0 : min(0.1, max(0, now - lastTimestamp))
    lastTimestamp = now
    // While an overlay / AI sheet / movie / pause owns the screen the engine does
    // no work, so drop the display link to a low idle rate (it only has to notice
    // the overlay closing) and leave the main thread to the overlay's scrolling.
    let pausedUI = isPausedForUI
    if pausedUI != linkThrottled {
      linkThrottled = pausedUI
      l.preferredFrameRateRange =
        pausedUI
        ? CAFrameRateRange(minimum: 10, maximum: 20, preferred: 20)
        : CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
      renderer.setUIPaused(pausedUI)
    }
    if pausedUI { return }
    tick(dtMs: dt * 1000)
  }

  public func tick(dtMs: Double) {
    if isPausedForUI { return }
    applySkip()
    runAuto(dtMs)
    // Publish waitKind only when it changes so a static line doesn't re-render
    // every session observer 60 times per second.
    setWaitKind(engine.update(Int(dtMs.rounded())))
    if weSetSkip && engine.skipMode == .off {
      if waitKind == .choice || !engine.choices.isEmpty {
        // The engine cancelled skipping at a choice.
        weSetSkip = false
        skipToggle = false
        forceSkipUnread = false
        skipSuppressed = skipHeld
      } else {
        // A script request (LSCR 219 / 237 during scene setup) cleared the engine's skip
        // mode: keep the user's SKIP alive instead of silently turning it off.
        applySkip()
      }
    }
    pumpAfterUpdate()
    advanceReveal(dtMs)
    if skipToggle && waitKind == .choice {
      // Toggled SKIP stops at choices (held SKIP keeps going after the pick).
      skipToggle = false
      forceSkipUnread = false
      applySkip()
    }
    if skipping && !skipAllEffective && waitKind == .click && line?.read == false {
      skipToggle = false
      forceSkipUnread = false
      if skipHeld { skipSuppressed = true }
      applySkip()
      showToast(L10n.tr(.toastSkipStoppedUnread))
    }
    if engine.isEnded || waitKind == .ended { handleEnded() }
  }

  private func setWaitKind(_ wk: WA2WaitKind) {
    if waitKind != wk { waitKind = wk }
  }

  /// Dispatches engine events, starts a pending movie and syncs UI state after `engine.update`.
  private func pumpAfterUpdate() {
    dispatchEvents()
    if waitKind == .movie && movie == nil {
      let stem = engine.waitMovie
      if stem.isEmpty { engine.movieFinished() } else { beginMovie(stem) }
    }
    sync()
  }

  /// Whether skipping should fast-forward unread lines too.
  private var skipAllEffective: Bool {
    settings.skipAll || forceSkipUnread || skipHeld || inReplay
  }

  private func applySkip() {
    if skipping {
      let all = skipAllEffective
      engine.skipMode = all ? .all : .readOnly
      engine.skipUnread = all
      weSetSkip = true
    } else if weSetSkip {
      engine.skipMode = .off
      engine.skipUnread = false
      weSetSkip = false
    }
    renderer.instantTransitions = skipping
  }

  private func runAuto(_ dtMs: Double) {
    let ready =
      autoMode && !skipping && choices.isEmpty && revealDone && !audio.isVoicePlaying
      && waitKind == .click
    guard ready else {
      autoWaitMs = 0
      return
    }
    autoWaitMs += dtMs
    if autoWaitMs >= Double(settings.autoDelayMs) {
      autoWaitMs = 0
      proceed()
    }
  }

  private func dispatchEvents() {
    for e in engine.drainEvents() {
      switch e.kind {
      case .playMovie:
        if !e.name.isEmpty { beginMovie(e.name) } else { engine.movieFinished() }
      case .gameEnded:
        handleEnded()
      case .sceneChanged:
        if !inReplay { pendingAutosave = true }
      default:
        audio.handle(e, skipping: skipping)
      }
    }
  }

  private static func key(_ l: WA2Line?) -> String {
    guard let l else { return "" }
    return "\(l.scene)|\(l.token)|\(l.lineNo)|\(l.jp.count)|\(l.cn.count)"
  }

  private func sync() {
    let st = engine.stage
    if needsStageFeed || st.serial != stage.serial || st.pictureKey != stage.pictureKey {
      needsStageFeed = false
      stage = st
      renderer.update(snapshot: st)
    }
    let cl = engine.currentLine
    let k = Self.key(cl)
    if k != lastLineKey {
      lastLineKey = k
      onNewLine(cl)
    }
    if waitKind == .choice || engine.waitKind == .choice {
      let ch = engine.choices
      if ch.map(\.index) != choices.map(\.index) || ch.count != choices.count { choices = ch }
    } else if !choices.isEmpty {
      choices = []
    }
    if pendingAutosave && line != nil && !inReplay {
      pendingAutosave = false
      autoSave()
    }
  }

  private func onNewLine(_ cl: WA2Line?) {
    let prevLine = line
    line = cl
    lineSerial += 1
    if !revealedRubyStarts.isEmpty { revealedRubyStarts.removeAll() }
    if let next = cl, prevLine?.token != next.token || prevLine?.scene != next.scene {
      ai.onLineChanged(session: self, line: next)
    }
    guard let cl else {
      page = []
      revealDone = true
      return
    }
    if page.count >= max(1, novelCapacity) || (page.last.map { $0.scene != cl.scene } ?? false) {
      page = [cl]
    } else {
      page.append(cl)
    }
    revealMs = 0
    if visibleJp != 0 { visibleJp = 0 }
    if visibleCn != 0 { visibleCn = 0 }
    revealDone = false
    if skipping || settings.instantText { completeLine() }
  }

  private func advanceReveal(_ dtMs: Double) {
    guard let l = line, !revealDone else { return }
    if settings.instantText || skipping {
      completeLine()
      return
    }
    revealMs += dtMs
    let s = settings
    let jpN = l.jp.count
    let cnN = l.cn.count
    let n = max(s.lang.showJp ? jpN : 0, s.lang.showCn ? cnN : 0, 1)
    let dur = Double(n) / Double(max(1, s.textSpeed)) * 1000
    let f = dur <= 0 ? 1 : min(1, revealMs / dur)
    // Only publish real changes: assigning an equal value to a @Published
    // property still fires objectWillChange and re-renders the message window.
    let newJp = Int((Double(jpN) * f).rounded(.up))
    let newCn = Int((Double(cnN) * f).rounded(.up))
    if visibleJp != newJp { visibleJp = newJp }
    if visibleCn != newCn { visibleCn = newCn }
    if f >= 1 { completeLine() }
  }

  public func completeLine() {
    guard let l = line else {
      revealDone = true
      return
    }
    let jpN = l.jp.count
    let cnN = l.cn.count
    if visibleJp != jpN { visibleJp = jpN }
    if visibleCn != cnN { visibleCn = cnN }
    if !revealDone { revealDone = true }
  }

  // MARK: - Input

  /// Tap on the stage: restore window / stop skip / stop auto / finish reveal / advance.
  public func onTap() {
    if overlay != .none { return }
    if windowHidden {
      windowHidden = false
    } else if skipToggle {
      skipToggle = false
      forceSkipUnread = false
      applySkip()
    } else if autoMode {
      autoMode = false
    } else if !choices.isEmpty {
      return
    } else {
      proceed()
    }
  }

  public func proceed() {
    if line != nil && !revealDone {
      completeLine()
    } else {
      engine.advance()
      autoWaitMs = 0
      syncWaitAndEvents()
      sync()
    }
  }

  public func choose(_ c: WA2Choice) {
    engine.choose(c.index)
    choices = []
    syncWaitAndEvents()
    sync()
  }

  public func holdSkip(_ held: Bool) {
    skipHeld = held
    if !held { skipSuppressed = false }
    if held { autoMode = false }
    // Held SKIP always fast-forwards everything (see `skipAllEffective`).
    applySkip()
  }

  /// SKIP button: turning it on fast-forwards immediately (the tap itself advances the current
  /// line / wait); an explicit tap on an unread line skips unread lines too.
  public func toggleSkip() {
    if skipToggle {
      skipToggle = false
      forceSkipUnread = false
      applySkip()
      return
    }
    skipToggle = true
    skipSuppressed = false
    autoMode = false
    forceSkipUnread = settings.skipAll || inReplay || line == nil || line?.read == false
    applySkip()
    guard !isPausedForUI, waitKind == .click || waitKind == .until else { return }
    completeLine()
    engine.advance()
    autoWaitMs = 0
    setWaitKind(engine.update(0))
    pumpAfterUpdate()
  }

  public func toggleAuto() {
    autoMode.toggle()
    if autoMode {
      skipToggle = false
      forceSkipUnread = false
      applySkip()
    }
  }

  /// 🔊 重听: replays the current line's voice.
  public func replayVoice() {
    if let v = line?.voiceFile { audio.playVoice(v) }
  }

  public func playVoice(of l: WA2Line) {
    if let v = l.voiceFile { audio.playVoice(v) }
  }

  public func backlog() -> [WA2Line] { engine.backlog(withLimit: 500) }

  /// Up to [n] backlog lines before [target] (oldest first), for AI context.
  public func context(before target: WA2Line, n: Int = 3) -> [WA2Line] {
    let bl = backlog()
    let k = Self.key(target)
    let idx = bl.lastIndex { Self.key($0) == k } ?? bl.count
    return Array(bl[max(0, idx - n)..<idx])
  }

  /// Opens the AI breakdown for [line] (default: the current line), optionally focused on a
  /// chunk or on the tapped character ([focusCharIndex] = index into `WA2Line.jp`).
  public func openAi(line l: WA2Line? = nil, focusChunk: String? = nil, focusCharIndex: Int? = nil)
  {
    guard let target = l ?? line else {
      showToast(L10n.tr(.toastNoLineToAnalyze))
      return
    }
    ai.open(
      session: self, line: target, focusChunk: focusChunk, focusCharIndex: focusCharIndex,
      slideIn: true)
  }

  /// Whether a tap on a Japanese glyph opens 「✨ 点词」 (tap-to-analyze on, no choice pending).
  public var tapToAnalyzeActive: Bool {
    settings.aiTapToAnalyze && choices.isEmpty && overlay == .none
  }

  /// Whether tapping Japanese glyphs should intercept character hits (either `✨ 点词` or Kotori-style
  /// `.tap` furigana reveal).
  public var japaneseTapInteractive: Bool {
    guard choices.isEmpty, overlay == .none else { return false }
    return settings.aiTapToAnalyze || settings.furiganaMode == .tap
  }

  /// Looks up auto-furigana spans for a plain Japanese sentence (bundled `wa2_furigana.bin`,
  /// falling back to the installed offline AI pack when present), with bounded in-memory caching.
  public func furiganaSpans(for jpSentence: String) -> [WA2ScriptRuby] {
    let clean = jpSentence.replacingOccurrences(of: "\n", with: "")
    guard !clean.isEmpty else { return [] }
    let cacheKey = "s|\(clean)"
    if let hit = furiganaLookupCache[cacheKey] { return hit }
    let spans: [WA2ScriptRuby]
    if let pack = furiganaPack, let hit = Optional(pack.lookupSentence(clean)), !hit.isEmpty {
      spans = hit
    } else {
      spans = ai.offlinePackRubySpans(scene: nil, token: nil, sentence: clean)
    }
    cacheFuriganaSpans(spans, forKey: cacheKey)
    return spans
  }

  /// Looks up auto-furigana spans for `targetLine`, caching both the current line and prior NOVEL
  /// paragraphs in a bounded dictionary (invalidated on reset or offline-pack reload).
  public func furiganaSpans(for targetLine: WA2Line) -> [WA2ScriptRuby] {
    let sentence = targetLine.jpSentence
    guard !sentence.isEmpty else { return [] }
    let cacheKey = "l|\(targetLine.scene)|\(targetLine.token)|\(sentence)"
    if let hit = furiganaLookupCache[cacheKey] { return hit }
    let spans: [WA2ScriptRuby]
    if let pack = furiganaPack, let hit = Optional(pack.lookupSentence(sentence)), !hit.isEmpty {
      spans = hit
    } else {
      spans = ai.offlinePackRubySpans(
        scene: targetLine.scene, token: targetLine.token, sentence: sentence)
    }
    cacheFuriganaSpans(spans, forKey: cacheKey)
    return spans
  }

  private func cacheFuriganaSpans(_ spans: [WA2ScriptRuby], forKey key: String) {
    if furiganaLookupCache.count >= Self.furiganaLookupCacheLimit {
      furiganaLookupCache.removeAll(keepingCapacity: true)
    }
    furiganaLookupCache[key] = spans
  }

  /// Handles a glyph tap at Swift `Character` index `charIndex` in `targetLine.jp`. In `.tap`
  /// furigana mode, tapping an unrevealed kanji span reveals its furigana in place (and consumes
  /// the tap when `✨ 点词` is off, or also opens AI breakdown when `✨ 点词` is on). Returns `true` if a
  /// previously hidden auto-ruby span was newly revealed.
  @discardableResult
  public func handleJapaneseCharacterTap(_ charIndex: Int, of targetLine: WA2Line) -> Bool {
    if overlay != .none { return false }
    if windowHidden || skipToggle || autoMode || (line != nil && !revealDone) {
      onTap()
      return false
    }
    let isCurrentLine =
      (line === targetLine)
      || (line?.scene == targetLine.scene && line?.token == targetLine.token
        && line?.lineNo == targetLine.lineNo)
    if settings.furiganaMode == .tap, isCurrentLine,
      let u16Offset = FuriganaOverlay.sentenceUtf16Offset(
        displayText: targetLine.jp, charIndex: charIndex)
    {
      let spans = furiganaSpans(for: targetLine)
      if let spanStart = FuriganaOverlay.autoSpanStart(
        atSentenceUtf16: u16Offset, segments: targetLine.jpSegments, fallback: targetLine.jp,
        autoSpans: spans),
        !revealedRubyStarts.contains(spanStart)
      {
        revealedRubyStarts.insert(spanStart)
        if tapToAnalyzeActive {
          openAi(line: targetLine, focusCharIndex: charIndex)
        }
        return true
      }
    }
    if tapToAnalyzeActive {
      openAi(line: targetLine, focusCharIndex: charIndex)
    } else {
      onTap()
    }
    return false
  }

  /// 「✨ 点词」 glyph tap on [l]: finishes a running reveal first, then opens the AI focused there.
  public func tapCharacter(_ index: Int, of l: WA2Line? = nil) {
    if overlay != .none { return }
    if windowHidden || skipToggle || autoMode || (line != nil && !revealDone) {
      onTap()
      return
    }
    openAi(line: l, focusCharIndex: index)
  }

  // MARK: - Movies

  public func movieFinished() {
    guard let m = movie else { return }
    movie = nil
    audio.resume()
    let stem = m.lowercased()
    if !settings.viewedMovies.contains(stem) {
      settingsStore.update { $0.viewedMovies.append(stem) }
    }
    engine.movieFinished()
    // Advance the script to the post-movie scene on this very frame (no extra tick needed).
    if !isPausedForUI {
      setWaitKind(engine.update(0))
      pumpAfterUpdate()
    } else {
      syncWaitAndEvents()
      sync()
    }
    if engine.isEnded || waitKind == .ended { handleEnded() }
  }

  public func isMovieViewed(_ stem: String) -> Bool {
    settings.viewedMovies.contains(stem.lowercased())
  }

  // MARK: - End

  private func handleEnded() {
    guard !ended else { return }
    ended = true
    autoMode = false
    skipToggle = false
    forceSkipUnread = false
    persistSystem()
    if startedAsReplay || inReplay {
      audio.stopAll()
      onExit?(true)
    }
  }

  /// Leaves the game (synchronously flushing autosave unless in replay).
  public func exitToTitle() {
    if !inReplay { autoSave(synchronous: true) }
    persistSystem()
    onExit?(inReplay)
  }

  // MARK: - Save / load

  private static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

  @discardableResult
  public func save(to slot: Int) -> Bool {
    if inReplay {
      showToast(L10n.tr(.toastSaveDisabledReplay))
      return false
    }
    if slot >= 0 && saves.isLocked(slot) {
      showToast(L10n.tr(.toastSlotLocked))
      return false
    }
    guard line != nil else {
      showToast(L10n.tr(.toastCannotSaveNow))
      return false
    }
    let json = engine.saveJSON(withTimestamp: Self.nowMs(), thumbnail: renderer.thumbnailBase64())
    guard saves.write(slot, json: json) else {
      VibeDiagnosticLog.shared.log("ENGINE", "save slot=\(slot) write failed")
      showToast(L10n.tr(.toastSaveFailed))
      return false
    }
    VibeDiagnosticLog.shared.log("ENGINE", "save slot=\(slot) ok scene=\(engine.scene)")
    persistSystem()
    return true
  }

  /// Loads [slot] in-session; unless [isUndo], the current state goes to undo.json first.
  @discardableResult
  public func load(from slot: Int, isUndo: Bool = false, message: String? = nil) -> Bool {
    if inReplay {
      showToast(L10n.tr(.toastLoadDisabledReplay))
      return false
    }
    if slot == SaveStore.autoSlot {
      saves.flushPendingAutoSave()
    }
    guard let json = saves.read(slot) else {
      VibeDiagnosticLog.shared.log("ENGINE", "load slot=\(slot) missing")
      return false
    }
    var backedUp = false
    if !isUndo && line != nil {
      backedUp = saves.write(
        SaveStore.undoSlot, json: engine.saveJSON(withTimestamp: Self.nowMs(), thumbnail: nil))
    }
    resetUi()
    do {
      try engine.loadJSON(json)
      VibeDiagnosticLog.shared.log("ENGINE", "load slot=\(slot) ok scene=\(engine.scene)")
    } catch {
      VibeDiagnosticLog.shared.log(
        "ENGINE", "load slot=\(slot) error=\(error.localizedDescription)")
      showToast(L10n.tr(.toastSaveUnreadable))
      return false
    }
    inReplay = engine.replayMode != 0
    dispatchEvents()
    sync()
    completeLine()
    if backedUp {
      offerUndo(message ?? L10n.tr(.toastLoaded)) { [weak self] in
        guard let self else { return }
        if self.load(from: SaveStore.undoSlot, isUndo: true) {
          self.showToast(L10n.tr(.toastLoadUndone))
        } else {
          self.showToast(L10n.tr(.toastNothingToUndo))
        }
      }
    }
    return true
  }

  public func quickSave() {
    if inReplay {
      showToast(L10n.tr(.toastSaveDisabledReplay))
      return
    }
    if saves.isLocked(SaveStore.quickSlot) {
      showToast(L10n.tr(.toastQuickSlotLocked))
      return
    }
    if save(to: SaveStore.quickSlot) {
      offerUndo(L10n.tr(.toastQuickSaved)) { [weak self] in
        self?.saves.restoreQuickPrev()
        self?.showToast(L10n.tr(.toastQuickSaveUndone))
      }
    }
  }

  public func quickLoad() {
    if inReplay {
      showToast(L10n.tr(.toastLoadDisabledReplay))
      return
    }
    if !saves.exists(SaveStore.quickSlot) {
      showToast(L10n.tr(.toastNoQuickSave))
      return
    }
    if !load(from: SaveStore.quickSlot, message: L10n.tr(.toastQuickLoaded)) {
      showToast(L10n.tr(.toastLoadFailed))
    }
  }

  /// Writes the autosave (never in replay, before the first line, during movies or after the end).
  /// Pass `synchronous: true` on lifecycle boundaries (`exitToTitle`, app backgrounding) so
  /// `auto.json` is flushed onto disk before returning.
  public func autoSave(synchronous: Bool = false) {
    guard !inReplay else { return }
    guard line != nil, !ended, movie == nil else {
      if synchronous {
        saves.flushPendingAutoSave()
      }
      return
    }
    let json = engine.saveJSON(withTimestamp: Self.nowMs(), thumbnail: renderer.thumbnailBase64())
    if synchronous {
      saves.writeAutoSaveSync(json, generation: autoSaveGeneration)
    } else {
      saves.enqueueAutoSave(json, generation: autoSaveGeneration)
    }
    persistSystem()
  }

  public func persistSystem() {
    let json = system.jsonString()
    guard !json.isEmpty else { return }
    _ = try? SystemDataMerger.mergeAndWrite(inMemoryData: Data(json.utf8), to: systemFile)
  }

  // MARK: - Toast / undo

  public func showToast(_ text: String) {
    toastSeq += 1
    let seq = toastSeq
    toast = text
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.4) { [weak self] in
      guard let self, self.toastSeq == seq else { return }
      self.toast = nil
    }
  }

  private func offerUndo(_ message: String, perform: @escaping () -> Void) {
    toast = nil
    undoSeq += 1
    let id = undoSeq
    undo = UndoOffer(id: id, message: message, perform: perform)
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
      guard let self, self.undo?.id == id else { return }
      self.undo = nil
    }
  }

  public func performUndo() {
    guard let u = undo else { return }
    undo = nil
    u.perform()
  }
}
