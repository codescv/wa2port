// Copyright 2026 Google LLC
//
// Movie playback for `PlayMovie(stem)`: user-converted MP4/M4V/MOV via AVPlayer
// (first views need a second tap within 2.2 s to skip via `MovieSkipGate`),
// native in-place MS-ASF (`mv*0.pak`: WMV3 + WMAv2) decoding & A/V synchronized
// playback via `WA2MovieDecoder` + `AVAudioEngine`, or an ASF-probed notice card
// fallback when no playable movie exists.

@preconcurrency import AVFoundation
import AVKit
import CoreGraphics
import SwiftUI
import UIKit

/// "Tap again to skip" guard for movies seen for the first time.
/// While `isFirstView` is true, the first skip request only arms `hintToken`;
/// a second request while `hintVisible` is true skips immediately.
public final class MovieSkipGate: ObservableObject {
  public static let hintMs: Int64 = 2200

  public let isFirstView: Bool
  @Published public private(set) var hintToken: Int64 = 0
  private var seq: Int64 = 0

  public var hintVisible: Bool { hintToken != 0 }

  public init(isFirstView: Bool) {
    self.isFirstView = isFirstView
  }

  public convenience init(viewed: Bool) {
    self.init(isFirstView: !viewed)
  }

  /// Returns `true` when the movie should skip now, or `false` when the first-view
  /// hint pill should be shown instead.
  @discardableResult
  public func requestSkip() -> Bool {
    if !isFirstView || hintVisible {
      return true
    }
    seq += 1
    hintToken = seq
    return false
  }

  /// Hides the hint pill if `token` is still the active hint token.
  public func expireHint(_ token: Int64) {
    if hintToken == token {
      hintToken = 0
    }
  }

  public func expireHint(token: Int64) {
    expireHint(token)
  }
}

/// Structured view over `-[WA2Assets probeMovieInfo:]`.
public struct WA2ProbedMovieInfo: Equatable, Sendable {
  public let exists: Bool
  public let width: Int
  public let height: Int
  public let durationMs: Int64
  public let videoCodec: String
  public let audioCodec: String
  public let sampleRate: Int
  public let channels: Int
  public let pakPath: String

  public init(dictionary dict: [String: Any]) {
    self.exists = (dict["exists"] as? NSNumber)?.boolValue ?? false
    self.width = (dict["width"] as? NSNumber)?.intValue ?? 0
    self.height = (dict["height"] as? NSNumber)?.intValue ?? 0
    self.durationMs = (dict["durationMs"] as? NSNumber)?.int64Value ?? 0
    self.videoCodec = (dict["videoCodec"] as? String) ?? ""
    self.audioCodec = (dict["audioCodec"] as? String) ?? ""
    self.sampleRate = (dict["sampleRate"] as? NSNumber)?.intValue ?? 0
    self.channels = (dict["channels"] as? NSNumber)?.intValue ?? 0
    self.pakPath = (dict["pakPath"] as? String) ?? ""
  }

  public var durationLabel: String {
    let totalSec = max(0, Int((Double(durationMs) / 1000.0).rounded()))
    let mins = totalSec / 60
    let secs = totalSec % 60
    return String(format: "%d:%02d", mins, secs)
  }

  /// Formatted metadata string: `"1280×720 · WMV3 + WMAv2 · m:ss"`.
  public var metadataLine: String {
    var parts: [String] = []
    if width > 0 && height > 0 {
      parts.append("\(width)×\(height)")
    }
    if !videoCodec.isEmpty && !audioCodec.isEmpty {
      parts.append("\(videoCodec) + \(audioCodec)")
    } else if !videoCodec.isEmpty {
      parts.append(videoCodec)
    } else if !audioCodec.isEmpty {
      parts.append(audioCodec)
    }
    if durationMs > 0 {
      parts.append(durationLabel)
    }
    return parts.joined(separator: " · ")
  }
}

// MARK: - Native ASF Playback Clock & Controller

private final class MovieClock: @unchecked Sendable {
  private let lock = NSLock()
  private var paused = false
  private var started = false
  private var anchorMs: Int64 = 0
  private var anchorNs: UInt64 = DispatchTime.now().uptimeNanoseconds

  var isPaused: Bool {
    lock.lock()
    defer { lock.unlock() }
    return paused
  }

  func reset() {
    lock.lock()
    paused = false
    started = false
    anchorMs = 0
    anchorNs = DispatchTime.now().uptimeNanoseconds
    lock.unlock()
  }

  func startIfNeeded() {
    lock.lock()
    if !started {
      started = true
      anchorNs = DispatchTime.now().uptimeNanoseconds
    }
    lock.unlock()
  }

  func setPaused(_ p: Bool) {
    lock.lock()
    if p == paused {
      lock.unlock()
      return
    }
    anchorMs = lockedMs()
    paused = p
    anchorNs = DispatchTime.now().uptimeNanoseconds
    lock.unlock()
  }

  func ms() -> Int64 {
    lock.lock()
    defer { lock.unlock() }
    return lockedMs()
  }

  private func lockedMs() -> Int64 {
    if !started {
      return 0
    }
    if paused {
      return anchorMs
    }
    let elapsedNs = DispatchTime.now().uptimeNanoseconds &- anchorNs
    return anchorMs + Int64(elapsedNs / 1_000_000)
  }
}

/// Minimal audio output seam over `AVAudioEngine` + `AVAudioPlayerNode` for `AsfAudioGate`.
public protocol AsfAudioOutput: AnyObject, Sendable {
  var isEngineRunning: Bool { get }
  var isNodePlaying: Bool { get }
  func scheduleBuffer(_ buffer: AVAudioPCMBuffer)
  func playNode()
  func pauseNode()
  func stopNode()
  func prepareAndStartEngine() -> Bool
  func pauseEngine()
  func stopEngine()
}

private final class AVAudioEngineOutput: AsfAudioOutput, @unchecked Sendable {
  let engine: AVAudioEngine
  let node: AVAudioPlayerNode

  init(engine: AVAudioEngine, node: AVAudioPlayerNode) {
    self.engine = engine
    self.node = node
  }

  var isEngineRunning: Bool { engine.isRunning }
  var isNodePlaying: Bool { node.isPlaying }
  func scheduleBuffer(_ buffer: AVAudioPCMBuffer) {
    node.scheduleBuffer(buffer, completionHandler: nil)
  }
  func playNode() { node.play() }
  func pauseNode() { node.pause() }
  func stopNode() { node.stop() }
  func pauseEngine() { engine.pause() }
  func stopEngine() { engine.stop() }

  func prepareAndStartEngine() -> Bool {
    if !engine.isRunning {
      engine.prepare()
      try? engine.start()
    }
    return engine.isRunning
  }
}

public enum AsfAudioScheduleResult: Equatable, Sendable {
  case scheduled, paused, stopped
}

/// Leaf-lock gate serializing all `AVAudioEngine` / `AVAudioPlayerNode` operations. Never held
/// across `DispatchGroup.wait()`, FFmpeg decode/close, or audio-session IPC.
public final class AsfAudioGate: @unchecked Sendable {
  private let lock = NSLock()
  private let activateSession: @Sendable () -> Void
  private var output: AsfAudioOutput?
  private var stopped = false
  private var paused = false
  private var interrupted = false
  private var stateGeneration: UInt64 = 0

  public init(
    output: AsfAudioOutput? = nil,
    activateSession: @escaping @Sendable () -> Void = {
      try? AVAudioSession.sharedInstance().setActive(true)
    }
  ) {
    self.output = output
    self.activateSession = activateSession
  }

  public var isStopped: Bool { lock.withLock { stopped } }
  public var isPaused: Bool { lock.withLock { paused || interrupted } }
  public var hasOutput: Bool { lock.withLock { output != nil && !stopped } }

  @discardableResult
  public func attach(_ output: AsfAudioOutput) -> Bool {
    lock.withLock {
      guard !stopped else { return false }
      self.output = output
      return true
    }
  }

  @discardableResult
  public func markStopped() -> Bool {
    lock.withLock {
      guard !stopped else { return false }
      stopped = true
      stateGeneration &+= 1
      return true
    }
  }

  public func teardown() {
    let released: AsfAudioOutput? = lock.withLock {
      stopped = true
      stateGeneration &+= 1
      let out = output
      output = nil
      out?.stopNode()
      out?.stopEngine()
      return out
    }
    _ = released
  }

  public func scheduleBuffer(_ buffer: AVAudioPCMBuffer) -> AsfAudioScheduleResult {
    lock.withLock {
      guard !stopped else { return .stopped }
      if paused || interrupted { return .paused }
      guard let out = output else { return .stopped }
      out.scheduleBuffer(buffer)
      if !out.isNodePlaying && out.isEngineRunning { out.playNode() }
      return .scheduled
    }
  }

  public func scheduleBufferWhenActive(
    _ buffer: AVAudioPCMBuffer, pollInterval: TimeInterval = 0.015
  ) -> Bool {
    while !isStopped {
      switch scheduleBuffer(buffer) {
      case .scheduled: return true
      case .paused: Thread.sleep(forTimeInterval: pollInterval)
      case .stopped: return false
      }
    }
    return false
  }

  public func pause() {
    lock.withLock {
      guard !stopped else { return }
      paused = true
      stateGeneration &+= 1
      output?.pauseNode()
      output?.pauseEngine()
    }
  }

  @discardableResult
  public func resume() -> Bool {
    recoverOutput(
      precheck: { self.stopped ? nil : (self.stateGeneration, self.output != nil) },
      commit: {
        self.paused = false
        self.interrupted = false
        self.stateGeneration &+= 1
        if let out = self.output { _ = self.startOutputLocked(out) }
        return true
      })
  }

  @discardableResult
  public func handleInterruptionBegan() -> Bool {
    lock.withLock {
      guard !stopped else { return false }
      interrupted = true
      stateGeneration &+= 1
      output?.pauseNode()
      output?.pauseEngine()
      return true
    }
  }

  @discardableResult
  public func handleInterruptionEnded() -> Bool {
    recoverOutput(
      precheck: {
        guard !self.stopped else { return nil }
        if self.paused {
          self.interrupted = false
          return nil
        }
        return (self.stateGeneration, self.output != nil)
      },
      commit: {
        guard !self.paused else { return false }
        self.interrupted = false
        self.stateGeneration &+= 1
        if let out = self.output { _ = self.startOutputLocked(out) }
        return true
      })
  }

  @discardableResult
  public func handleConfigurationChange() -> Bool {
    recoverOutput(
      precheck: {
        guard !self.stopped, !self.paused, !self.interrupted, self.output != nil else { return nil }
        return (self.stateGeneration, true)
      },
      commit: {
        guard !self.paused, !self.interrupted, let out = self.output else { return false }
        return self.startOutputLocked(out)
      })
  }

  private func recoverOutput(
    precheck: () -> (gen: UInt64, hasOutput: Bool)?,
    commit: () -> Bool
  ) -> Bool {
    guard let info = lock.withLock(precheck) else { return false }
    if info.hasOutput { activateSession() }
    return lock.withLock {
      guard !stopped, stateGeneration == info.gen else { return false }
      return commit()
    }
  }

  @discardableResult
  private func startOutputLocked(_ out: AsfAudioOutput) -> Bool {
    guard out.prepareAndStartEngine(), out.isEngineRunning else { return false }
    if !out.isNodePlaying { out.playNode() }
    return true
  }
}

private final class ObserverBag: @unchecked Sendable {
  private let lock = NSLock()
  private var tokens: [NSObjectProtocol] = []

  func add(_ token: NSObjectProtocol) { lock.withLock { tokens.append(token) } }

  func removeAll() {
    let current = lock.withLock { () -> [NSObjectProtocol] in
      let snapshot = tokens
      tokens.removeAll()
      return snapshot
    }
    for t in current { NotificationCenter.default.removeObserver(t) }
  }

  deinit { removeAll() }
}

/// Synchronized native ASF (`WMV3` + `WMAv2`) movie playback controller backed by
/// `WA2MovieDecoder`, `AVAudioEngine`, and a `CGImage` video pump.
@MainActor
public final class AsfMovieController: ObservableObject {
  @Published public private(set) var currentFrame: CGImage?
  @Published public private(set) var displayAspect: Double

  private let decoder: WA2MovieDecoder
  private let volume: Int
  private let onFinish: () -> Void
  private let clock = MovieClock()
  private let state = AsfAudioGate()
  private let observers = ObserverBag()
  private let completionGroup = DispatchGroup()

  private var started = false
  private var finished = false

  public init(decoder: WA2MovieDecoder, volume: Int, onFinish: @escaping () -> Void) {
    self.decoder = decoder
    self.volume = volume
    self.onFinish = onFinish
    let aspect = decoder.displayAspect
    self.displayAspect = (aspect.isFinite && aspect > 0.05) ? aspect : (16.0 / 9.0)
  }

  deinit {
    observers.removeAll()
    if state.markStopped() {
      Self.dispatchTeardown(gate: state, decoder: decoder, group: completionGroup)
    }
  }

  public func start() {
    guard !started, !state.isStopped else { return }
    started = true
    installLifecycleObservers()
    clock.reset()

    if decoder.hasAudio && decoder.sampleRate > 0 {
      _ = startAudioEngine(sampleRate: decoder.sampleRate)
    }

    if decoder.hasAudio {
      completionGroup.enter()
      let dec = self.decoder
      let audioGate = self.state
      let movieClock = self.clock
      let rate = decoder.sampleRate
      let group = self.completionGroup
      let audioThread = Thread {
        defer { group.leave() }
        Self.runAudioLoop(
          decoder: dec, sampleRate: rate, audioGate: audioGate, clock: movieClock)
      }
      audioThread.name = "wa2.movie.asf.audio"
      audioThread.stackSize = 4 * 1024 * 1024
      audioThread.qualityOfService = .userInitiated
      audioThread.start()
    }

    completionGroup.enter()
    let dec = self.decoder
    let playbackState = self.state
    let movieClock = self.clock
    let group = self.completionGroup
    let videoThread = Thread { [weak self] in
      defer { group.leave() }
      Self.runVideoLoop(decoder: dec, clock: movieClock, state: playbackState) { cgImage in
        DispatchQueue.main.async { [weak self] in
          guard let self, !self.state.isStopped else { return }
          self.currentFrame = cgImage
        }
      }
      if !playbackState.isStopped {
        DispatchQueue.main.async { [weak self] in
          MainActor.assumeIsolated { self?.handleNaturalCompletion() }
        }
      }
    }
    videoThread.name = "wa2.movie.asf.video"
    videoThread.stackSize = 4 * 1024 * 1024
    videoThread.qualityOfService = .userInteractive
    videoThread.start()

    completionGroup.notify(queue: .main) { [weak self] in
      MainActor.assumeIsolated {
        self?.handleNaturalCompletion()
      }
    }
  }

  public func stop() {
    guard state.markStopped() else { return }
    observers.removeAll()
    Self.dispatchTeardown(gate: state, decoder: decoder, group: completionGroup)
  }

  private nonisolated static func dispatchTeardown(
    gate: AsfAudioGate, decoder: WA2MovieDecoder, group: DispatchGroup
  ) {
    DispatchQueue.global(qos: .utility).async {
      gate.teardown()
      group.wait()
      decoder.close()
    }
  }

  private func handleNaturalCompletion() {
    guard !finished, !state.isStopped else { return }
    finished = true
    stop()
    onFinish()
  }

  private func installLifecycleObservers() {
    let nc = NotificationCenter.default
    observers.add(
      nc.addObserver(
        forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.pauseForBackground() }
      })
    observers.add(
      nc.addObserver(
        forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.resumeFromBackground() }
      })
    observers.add(
      nc.addObserver(
        forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
      ) { [weak self] note in
        let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        MainActor.assumeIsolated {
          guard let self, let raw,
            let type = AVAudioSession.InterruptionType(rawValue: raw)
          else { return }
          switch type {
          case .began: self.handleAudioInterruptionBegan()
          case .ended: self.handleAudioInterruptionEnded()
          @unknown default: break
          }
        }
      })
  }

  private func pauseForBackground() {
    guard !state.isStopped, !finished else { return }
    state.pause()
    clock.setPaused(true)
  }

  private func resumeFromBackground() {
    guard !state.isStopped, !finished else { return }
    if state.resume() { clock.setPaused(false) }
  }

  private func handleAudioConfigurationChange() {
    guard !state.isStopped, !finished else { return }
    state.handleConfigurationChange()
  }

  private func handleAudioInterruptionBegan() {
    guard !state.isStopped, !finished else { return }
    if state.handleInterruptionBegan() { clock.setPaused(true) }
  }

  private func handleAudioInterruptionEnded() {
    guard !state.isStopped, !finished else { return }
    if state.handleInterruptionEnded() { clock.setPaused(false) }
  }

  private func startAudioEngine(sampleRate: Int) -> Bool {
    guard
      let format = AVAudioFormat(
        standardFormatWithSampleRate: Double(sampleRate), channels: 2)
    else { return false }

    let engine = AVAudioEngine()
    let node = AVAudioPlayerNode()
    engine.attach(node)
    engine.connect(node, to: engine.mainMixerNode, format: format)
    engine.mainMixerNode.outputVolume = Float(min(max(volume, 0), 100)) / 100.0

    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .default, options: [])
    try? session.setActive(true)

    let output = AVAudioEngineOutput(engine: engine, node: node)
    guard output.prepareAndStartEngine() else { return false }
    guard state.attach(output) else {
      output.stopNode()
      output.stopEngine()
      return false
    }

    observers.add(
      NotificationCenter.default.addObserver(
        forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.handleAudioConfigurationChange() }
      })
    return true
  }

  private nonisolated static func runAudioLoop(
    decoder: WA2MovieDecoder,
    sampleRate: Int,
    audioGate: AsfAudioGate,
    clock: MovieClock
  ) {
    guard audioGate.hasOutput, sampleRate > 0,
      let format = AVAudioFormat(standardFormatWithSampleRate: Double(sampleRate), channels: 2)
    else {
      // Drain audio packets so the shared demuxer does not buffer them endlessly.
      while !audioGate.isStopped && decoder.readAudioSamples(withMaxFrames: 4096) != nil {}
      return
    }

    let maxFramesPerChunk = 4096
    let scale: Float = 1.0 / 32768.0
    var scheduledFrames: Int64 = 0

    while !audioGate.isStopped {
      if clock.isPaused || audioGate.isPaused {
        Thread.sleep(forTimeInterval: 0.015)
        continue
      }
      let scheduledMs = (scheduledFrames * 1000) / Int64(max(sampleRate, 1))
      while !audioGate.isStopped && !clock.isPaused && !audioGate.isPaused
        && (scheduledMs - clock.ms()) > 450
      {
        Thread.sleep(forTimeInterval: 0.015)
      }
      if audioGate.isStopped { break }
      if clock.isPaused || audioGate.isPaused { continue }

      guard let pcmData = decoder.readAudioSamples(withMaxFrames: maxFramesPerChunk) else {
        break
      }
      let shortCount = pcmData.count / MemoryLayout<Int16>.size
      let frameCount = shortCount / 2
      guard frameCount > 0,
        let pcmBuffer = AVAudioPCMBuffer(
          pcmFormat: format, frameCapacity: AVAudioFrameCount(frameCount)),
        let channels = pcmBuffer.floatChannelData
      else { continue }

      let left = channels[0]
      let right = channels[1]
      pcmData.withUnsafeBytes { raw in
        guard let src = raw.bindMemory(to: Int16.self).baseAddress else { return }
        for i in 0..<frameCount {
          left[i] = Float(src[i * 2]) * scale
          right[i] = Float(src[i * 2 + 1]) * scale
        }
      }
      pcmBuffer.frameLength = AVAudioFrameCount(frameCount)

      guard audioGate.scheduleBufferWhenActive(pcmBuffer) else { break }
      clock.startIfNeeded()
      scheduledFrames += Int64(frameCount)
    }
  }

  private nonisolated static func runVideoLoop(
    decoder: WA2MovieDecoder,
    clock: MovieClock,
    state: AsfAudioGate,
    publish: @escaping (CGImage) -> Void
  ) {
    let w = max(decoder.width, 1)
    let h = max(decoder.height, 1)
    let byteCount = w * h * 4
    guard let rgbaData = NSMutableData(length: byteCount) else { return }
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGBitmapInfo(
      rawValue: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)

    var firstFrame = true
    while !state.isStopped {
      if clock.isPaused {
        Thread.sleep(forTimeInterval: 0.015)
        continue
      }
      let dropBeforeMs = firstFrame ? Int64.min : (clock.ms() - 50)
      let pts = decoder.decodeNextVideoFrame(
        into: rgbaData, width: w, height: h, dropBeforeMs: dropBeforeMs)
      if pts < 0 { break }

      if firstFrame {
        clock.startIfNeeded()
      }

      let snapshot = Data(bytes: rgbaData.bytes, count: byteCount) as CFData
      let cgImage: CGImage? = CGDataProvider(data: snapshot).flatMap { provider in
        CGImage(
          width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4,
          space: colorSpace, bitmapInfo: bitmapInfo, provider: provider, decode: nil,
          shouldInterpolate: true, intent: .defaultIntent)
      }

      if !firstFrame {
        while !state.isStopped {
          if clock.isPaused {
            Thread.sleep(forTimeInterval: 0.015)
            continue
          }
          let waitMs = pts - clock.ms()
          if waitMs <= 2 { break }
          Thread.sleep(forTimeInterval: Double(min(waitMs, 10)) / 1000.0)
        }
      }
      if state.isStopped { break }

      if let cgImage {
        publish(cgImage)
      }
      firstFrame = false
    }
  }
}

// MARK: - AVPlayer Surface

final class PlayerLayerView: UIView {
  override static var layerClass: AnyClass { AVPlayerLayer.self }
  var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
}

struct PlayerSurface: UIViewRepresentable {
  let player: AVPlayer

  func makeUIView(context: Context) -> PlayerLayerView {
    let v = PlayerLayerView()
    v.backgroundColor = .black
    v.playerLayer.videoGravity = .resizeAspect
    v.playerLayer.player = player
    return v
  }

  func updateUIView(_ uiView: PlayerLayerView, context: Context) {
    if uiView.playerLayer.player !== player { uiView.playerLayer.player = player }
  }
}

// MARK: - MovieOverlay

struct MovieOverlay: View {
  let stem: String
  let assets: WA2Assets
  let viewed: Bool
  let volume: Int
  /// Safe-area insets from `GameScreen` (whose root ignores the safe area).
  let insets: EdgeInsets
  let onFinish: () -> Void

  @State private var player: AVPlayer?
  @State private var endObserver: NSObjectProtocol?
  @State private var asfController: AsfMovieController?
  @StateObject private var skipGate: MovieSkipGate
  @ObservedObject private var l10n = L10nStore.shared
  @State private var finished = false
  @State private var tornDown = false
  @State private var resolving = false
  @State private var asfPath: String?
  @State private var probeInfo: WA2ProbedMovieInfo?
  @State private var copiedCmd = false
  @State private var resolved = false

  init(
    stem: String, assets: WA2Assets, viewed: Bool, volume: Int,
    insets: EdgeInsets = EdgeInsets(),
    onFinish: @escaping () -> Void
  ) {
    self.stem = stem
    self.assets = assets
    self.viewed = viewed
    self.volume = volume
    self.insets = insets
    self.onFinish = onFinish
    _skipGate = StateObject(wrappedValue: MovieSkipGate(isFirstView: !viewed))
  }

  /// Safe-area insets to keep the skip controls out of the Dynamic Island / status bar /
  /// Control Center pull-down zone: max of the SwiftUI insets (the parent ignores the safe
  /// area), the key window's UIKit insets and a minimum margin.
  private var effectiveInsets: EdgeInsets {
    let w =
      UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
      .first { $0.isKeyWindow }?.safeAreaInsets ?? .zero
    return EdgeInsets(
      top: max(insets.top, w.top, 20),
      leading: max(insets.leading, w.left, 16),
      bottom: max(insets.bottom, w.bottom, 20),
      trailing: max(insets.trailing, w.right, 16))
  }

  private var showsSkip: Bool { !resolved || player != nil || asfController != nil }

  var body: some View {
    ZStack {
      Color.black.ignoresSafeArea()
      if let player {
        PlayerSurface(player: player).ignoresSafeArea().allowsHitTesting(false)
      } else if let asfController {
        AsfFrameStage(controller: asfController).allowsHitTesting(false)
      } else if !resolved {
        ProgressView()
          .tint(.white)
          .scaleEffect(1.1)
          .allowsHitTesting(false)
      } else {
        notice
      }
      if showsSkip {
        // Background tap layer (first tap shows the hint, second skips), BEHIND the buttons so
        // it never competes with the `跳过 Skip` button's own tap.
        Color.white.opacity(0.001)
          .ignoresSafeArea()
          .contentShape(Rectangle())
          .onTapGesture { if showsSkip { tapSkip() } }
        skipHintOverlay(effectiveInsets)
          .zIndex(10)
      }
    }
    .onAppear(perform: start)
    .onDisappear(perform: teardown)
  }

  private func skipHintOverlay(_ inset: EdgeInsets) -> some View {
    VStack(spacing: 0) {
      HStack {
        Spacer()
        Button(action: finish) {
          HStack(spacing: 6) {
            Text(L10n.tr(.movieSkipBtn))
              .font(.system(size: 15, weight: .bold))
              .foregroundStyle(.white)
            Image(systemName: "forward.end.fill")
              .font(.system(size: 13, weight: .bold))
              .foregroundStyle(Theme.gold)
          }
          .padding(.horizontal, 18)
          .padding(.vertical, 10)
          .frame(minWidth: 112, minHeight: 48)
          .background(
            Capsule()
              .fill(Color(red: 0.14, green: 0.16, blue: 0.26).opacity(0.92))
              .overlay(Capsule().stroke(Theme.gold.opacity(0.85), lineWidth: 1.5))
          )
          .shadow(color: .black.opacity(0.45), radius: 6)
          .contentShape(Capsule())
        }
        .buttonStyle(PressScaleStyle())
        .accessibilityLabel(L10n.tr(.movieSkipBtn))
      }
      .padding(.top, inset.top + 10)
      .padding(.trailing, inset.trailing + 16)

      Spacer()
      if skipGate.hintVisible {
        Button(action: finish) {
          ToastPill(text: L10n.tr(.movieTapAgainToSkip))
            .frame(minHeight: 48)
            .contentShape(Capsule())
        }
        .buttonStyle(PressScaleStyle())
        .accessibilityLabel(L10n.tr(.movieSkipBtn))
        .padding(.bottom, inset.bottom + 20)
      }
    }
  }

  private var notice: some View {
    VStack(spacing: 14) {
      Image(systemName: "film").font(.system(size: 38)).foregroundStyle(Theme.accent)
      Text(L10n.tr(.movieCannotPlay, stem)).font(.headline).foregroundStyle(.white)
      if let info = probeInfo, info.exists, !info.metadataLine.isEmpty {
        Text(info.metadataLine)
          .font(.system(size: 13, weight: .semibold, design: .monospaced))
          .foregroundStyle(Theme.gold)
          .padding(.horizontal, 12)
          .padding(.vertical, 5)
          .background(
            Capsule().fill(Color.white.opacity(0.08))
              .overlay(Capsule().stroke(Theme.gold.opacity(0.35), lineWidth: 1))
          )
      }
      Text(
        hasRawPak
          ? L10n.tr(.movieRawPakHint, asfName, ffmpegCommand)
          : L10n.tr(.movieMissingHint, stem, stem)
      )
      .font(.system(size: 13))
      .foregroundStyle(.white.opacity(0.82))
      .multilineTextAlignment(.center)
      .textSelection(.enabled)

      if hasRawPak {
        PillButton(
          copiedCmd ? L10n.tr(.movieCopiedFfmpeg) : L10n.tr(.movieCopyFfmpeg),
          systemImage: copiedCmd ? "checkmark.circle.fill" : "doc.on.doc",
          tint: Theme.accent,
          filled: false,
          action: copyFfmpegCommand
        )
        .frame(maxWidth: 340)
      }

      PillButton(
        L10n.tr(.movieSkipMovieBtn),
        systemImage: "forward.end.fill",
        tint: Theme.gold,
        filled: true,
        action: finish
      )
      .frame(maxWidth: 260)
    }
    .padding(26)
    .frame(maxWidth: 540)
    .background(
      RoundedRectangle(cornerRadius: 18).fill(Theme.panel).overlay(
        RoundedRectangle(cornerRadius: 18).stroke(.white.opacity(0.15)))
    )
    .padding(24)
  }

  private var hasRawPak: Bool {
    (probeInfo?.exists == true) || asfPath != nil
  }

  private var asfName: String {
    if let p = probeInfo?.pakPath, !p.isEmpty {
      return (p as NSString).lastPathComponent
    }
    if let p = asfPath, !p.isEmpty {
      return (p as NSString).lastPathComponent
    }
    return "\(stem).pak"
  }

  private var ffmpegCommand: String {
    "ffmpeg -i \(asfName) -c:v libx264 -crf 20 -c:a aac \(stem).mp4"
  }

  private func copyFfmpegCommand() {
    UIPasteboard.general.string = ffmpegCommand
    copiedCmd = true
  }

  /// Searches `dir`, `dir/IC`, `dir/movies`, `dir/movie`, and `Documents/wa2assets/movies`
  /// for `<stem>.mp4/.m4v/.mov` (or `<stem>0.mp4/.m4v/.mov`).
  static func resolveConvertedMoviePath(stem: String, assets: WA2Assets) -> String? {
    if let p = assets.convertedMoviePath(forStem: stem), !p.isEmpty {
      return p
    }
    let fm = FileManager.default
    let root = URL(fileURLWithPath: assets.rootPath, isDirectory: true)
    let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first
    var dirs: [URL] = [
      root,
      root.appendingPathComponent("IC", isDirectory: true),
      root.appendingPathComponent("movies", isDirectory: true),
      root.appendingPathComponent("movie", isDirectory: true),
    ]
    if let docs {
      dirs.append(docs.appendingPathComponent("wa2assets/movies", isDirectory: true))
      dirs.append(docs.appendingPathComponent("wa2/movies", isDirectory: true))
      dirs.append(docs.appendingPathComponent("wa2/movie", isDirectory: true))
    }

    let cleanStem: String = {
      let lower = stem.lowercased()
      if lower.hasSuffix(".pak") {
        return String(stem.dropLast(4))
      }
      return stem
    }()
    let exts = [".mp4", ".m4v", ".mov"]
    let targetNames: [String] = exts.flatMap { ext in
      ["\(cleanStem)\(ext)".lowercased(), "\(cleanStem)0\(ext)".lowercased()]
    }

    for dir in dirs {
      guard let items = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else {
        continue
      }
      for target in targetNames {
        if let match = items.first(where: { $0.lastPathComponent.lowercased() == target }) {
          return match.path
        }
      }
    }
    return nil
  }

  /// Searches `info.pakPath`, `assets.asfMoviePath(forStem:)`, and case-insensitively
  /// searches `root`, `root/IC`, `root/movies`, `root/movie`, `Documents/wa2assets`,
  /// `Documents/wa2assets/IC`, `Documents/wa2assets/movies` for `<stem>0.pak`,
  /// `<stem>.pak`, `<stem>1.pak`.
  static func resolveAsfMoviePath(
    stem: String, assets: WA2Assets, probeInfo: WA2ProbedMovieInfo? = nil
  ) -> String? {
    let fm = FileManager.default
    if let p = probeInfo?.pakPath, !p.isEmpty, fm.fileExists(atPath: p) {
      return p
    }
    if let p = assets.asfMoviePath(forStem: stem), !p.isEmpty, fm.fileExists(atPath: p) {
      return p
    }

    let cleanStem: String = {
      let lower = stem.lowercased()
      if lower.hasSuffix(".pak") {
        return String(stem.dropLast(4))
      }
      return stem
    }()
    guard !cleanStem.isEmpty else { return nil }

    let root = URL(fileURLWithPath: assets.rootPath, isDirectory: true)
    let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first
    var dirs: [URL] = [
      root,
      root.appendingPathComponent("IC", isDirectory: true),
      root.appendingPathComponent("movies", isDirectory: true),
      root.appendingPathComponent("movie", isDirectory: true),
    ]
    if let docs {
      dirs.append(docs.appendingPathComponent("wa2assets", isDirectory: true))
      dirs.append(docs.appendingPathComponent("wa2assets/IC", isDirectory: true))
      dirs.append(docs.appendingPathComponent("wa2assets/movies", isDirectory: true))
      dirs.append(docs.appendingPathComponent("wa2/movies", isDirectory: true))
      dirs.append(docs.appendingPathComponent("wa2/movie", isDirectory: true))
    }

    let targetNames = [
      "\(cleanStem)0.pak".lowercased(),
      "\(cleanStem).pak".lowercased(),
      "\(cleanStem)1.pak".lowercased(),
    ]

    for dir in dirs {
      guard let items = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else {
        continue
      }
      for target in targetNames {
        if let match = items.first(where: { $0.lastPathComponent.lowercased() == target }) {
          return match.path
        }
      }
    }
    return nil
  }

  private func start() {
    guard player == nil, asfController == nil, !resolved, !resolving else { return }
    tornDown = false
    resolving = true
    let stem = self.stem
    let assets = self.assets
    DispatchQueue.global(qos: .userInitiated).async {
      if let path = Self.resolveConvertedMoviePath(stem: stem, assets: assets) {
        DispatchQueue.main.async {
          MainActor.assumeIsolated {
            self.resolving = false
            if self.tornDown || self.finished { return }
            let p = AVPlayer(url: URL(fileURLWithPath: path))
            p.volume = Float(min(max(self.volume, 0), 100)) / 100
            self.endObserver = NotificationCenter.default.addObserver(
              forName: .AVPlayerItemDidPlayToEndTime, object: p.currentItem, queue: .main
            ) { _ in
              MainActor.assumeIsolated { self.finish() }
            }
            self.player = p
            self.resolved = true
            p.play()
          }
        }
        return
      }

      let infoDict = assets.probeMovieInfo(stem)
      let info = WA2ProbedMovieInfo(dictionary: infoDict)
      let candidatePak = Self.resolveAsfMoviePath(stem: stem, assets: assets, probeInfo: info)
      let decoder = candidatePak.flatMap { WA2MovieDecoder(path: $0) }

      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          self.resolving = false
          self.probeInfo = info
          self.asfPath = candidatePak
          if self.tornDown || self.finished {
            decoder?.close()
            return
          }
          if let decoder, decoder.width > 0 && decoder.height > 0 {
            VibeDiagnosticLog.shared.log(
              "MOVIE", "asf start stem=\(self.stem) size=\(decoder.width)x\(decoder.height)")
            let controller = AsfMovieController(
              decoder: decoder, volume: self.volume, onFinish: { self.finish() })
            self.asfController = controller
            self.resolved = true
            controller.start()
          } else {
            VibeDiagnosticLog.shared.log(
              "MOVIE", "asf decode unavailable stem=\(self.stem) pak=\(candidatePak != nil)")
            decoder?.close()
            self.resolved = true
          }
        }
      }
    }
  }

  private func tapSkip() {
    if skipGate.requestSkip() {
      finish()
      return
    }
    let token = skipGate.hintToken
    DispatchQueue.main.asyncAfter(
      deadline: .now() + .milliseconds(Int(MovieSkipGate.hintMs))
    ) {
      skipGate.expireHint(token)
    }
  }

  private func finish() {
    guard !finished else { return }
    finished = true
    teardown()
    onFinish()
  }

  private func teardown() {
    tornDown = true
    player?.pause()
    if let o = endObserver { NotificationCenter.default.removeObserver(o) }
    endObserver = nil
    asfController?.stop()
    asfController = nil
  }
}

private struct AsfFrameStage: View {
  @ObservedObject var controller: AsfMovieController

  var body: some View {
    if let frame = controller.currentFrame {
      Image(decorative: frame, scale: 1.0)
        .resizable()
        .aspectRatio(CGFloat(controller.displayAspect), contentMode: .fit)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .ignoresSafeArea()
    } else {
      ProgressView()
        .tint(.white)
        .scaleEffect(1.1)
    }
  }
}
