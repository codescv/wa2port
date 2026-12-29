// Copyright 2026 Google LLC
//
// AVAudioEngine host for the WA2 audio events: three buses (BGM / SE / Voice)
// into the main mixer, payloads decoded off the main thread through
// `WA2AudioDecoder` (Ogg Vorbis / WAV -> int16) and converted to 44.1 kHz stereo
// float. BGM schedules the `_A` intro once, then the `_B` loop with `.loops`
// (gapless); SE channels hold one sound each (0..3 ambient loops), channel 8 is
// an overlapping one-shot pool; the voice channel reports completion for AUTO.

@preconcurrency import AVFoundation
import Combine
import Foundation

@MainActor
public final class AudioEngine: ObservableObject {
  /// One-shot SE channel (sounds may overlap).
  public static let oneShotChannel = 8

  @Published public private(set) var isVoicePlaying = false
  /// Loop file of the BGM currently playing (or loading), "" when silent.
  @Published public private(set) var currentBgm = ""
  /// Called on the main actor when a voice clip finishes playing (not when stopped).
  public var onVoiceFinished: (() -> Void)?

  private let engine = AVAudioEngine()
  private let bgmBus = AVAudioMixerNode()
  private let seBus = AVAudioMixerNode()
  private let voiceBus = AVAudioMixerNode()
  private let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2)!
  private let decodeQueue = DispatchQueue(label: "wa2.audio.decode", qos: .userInitiated)

  private var assets: WA2Assets?
  private var bgm: Track?
  private var bgmToken = 0
  private var fadingOut: [Track] = []
  private var seChannels: [Int: Track] = [:]
  private var seTokens: [Int: Int] = [:]
  private var oneShots: [Track] = []
  private var voice: Track?
  private var voiceToken = 0
  private var fadeTimer: Timer?
  private var paused = false
  private var observers: [NSObjectProtocol] = []
  private let seCache = NSCache<NSString, AVAudioPCMBuffer>()

  /// A playing sound: player node + fade envelope (level 0...1).
  private final class Track: @unchecked Sendable {
    let key: String
    let node: AVAudioPlayerNode
    var level: Float = 1
    var fadeFrom: Float = 1
    var fadeTarget: Float = 1
    var fadeStart: CFTimeInterval = 0
    var fadeMs: Double = 0
    var fadeDone: (() -> Void)?

    init(key: String, node: AVAudioPlayerNode) {
      self.key = key
      self.node = node
    }

    var isFading: Bool { fadeMs > 0 }
  }

  public init() {
    seCache.countLimit = 48
    engine.attach(bgmBus)
    engine.attach(seBus)
    engine.attach(voiceBus)
    engine.connect(bgmBus, to: engine.mainMixerNode, format: format)
    engine.connect(seBus, to: engine.mainMixerNode, format: format)
    engine.connect(voiceBus, to: engine.mainMixerNode, format: format)
    configureSession()
    let nc = NotificationCenter.default
    observers.append(
      nc.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) {
        [weak self] _ in
        MainActor.assumeIsolated { self?.restartAfterInterruption() }
      })
    observers.append(
      nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) {
        [weak self] note in
        let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        MainActor.assumeIsolated {
          if raw == AVAudioSession.InterruptionType.ended.rawValue {
            self?.restartAfterInterruption()
          }
        }
      })
  }

  deinit {
    observers.forEach { NotificationCenter.default.removeObserver($0) }
  }

  public func attach(assets: WA2Assets?) {
    stopAll()
    self.assets = assets
    seCache.removeAllObjects()
  }

  /// Master volumes, 0...100 each.
  public func setVolumes(bgm: Int, se: Int, voice: Int) {
    bgmBus.outputVolume = Float(min(max(bgm, 0), 100)) / 100
    seBus.outputVolume = Float(min(max(se, 0), 100)) / 100
    voiceBus.outputVolume = Float(min(max(voice, 0), 100)) / 100
  }

  // MARK: - Engine events

  /// Dispatches one engine audio event. While skipping, voices are not started.
  public func handle(_ e: WA2Event, skipping: Bool) {
    switch e.kind {
    case .playBgm:
      playBgm(intro: e.intro, loop: e.name, volume: e.volume, fadeMs: e.fadeMs)
    case .stopBgm:
      stopBgm(fadeMs: e.fadeMs)
    case .playSe:
      playSe(name: e.name, channel: e.channel, loop: e.loop, volume: e.volume, fadeMs: e.fadeMs)
    case .stopSe:
      stopSe(channel: e.channel, fadeMs: e.fadeMs)
    case .seVolume:
      seChannels[e.channel].map { fade($0, to: Self.level(e.volume), ms: e.fadeMs) }
    case .playVoice:
      if skipping { stopVoice() } else { playVoice(e.name) }
    case .stopVoice:
      stopVoice()
    default:
      break
    }
  }

  private static func level(_ v: Int) -> Float { Float(min(max(v, 0), 255)) / 255 }

  // MARK: - BGM

  /// Plays [loop] (gapless after [intro] when non-empty). Same loop = volume change only.
  public func playBgm(intro: String, loop: String, volume: Int = 255, fadeMs: Int = 0) {
    let target = Self.level(volume)
    if currentBgm == loop, let cur = bgm {
      fade(cur, to: target, ms: fadeMs)
      return
    }
    if let cur = bgm { fadeOutAndRelease(cur, ms: fadeMs) }
    bgm = nil
    bgmToken += 1
    let token = bgmToken
    currentBgm = loop
    guard let assets, !loop.isEmpty else { return }
    let fmt = format
    decodeQueue.async { [weak self] in
      let introBuf =
        intro.isEmpty ? nil : Self.decode(assets: assets, group: "BGM", name: intro, format: fmt)
      let loopBuf = Self.decode(assets: assets, group: "BGM", name: loop, format: fmt)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self, token == self.bgmToken else { return }
          guard let loopBuf else {
            self.currentBgm = ""
            return
          }
          let t = self.makeTrack(key: loop, bus: self.bgmBus)
          if let introBuf {
            t.node.scheduleBuffer(introBuf, at: nil, options: [], completionHandler: nil)
          }
          t.node.scheduleBuffer(loopBuf, at: nil, options: .loops, completionHandler: nil)
          t.level = fadeMs > 0 ? 0 : target
          t.node.volume = t.level
          self.bgm = t
          self.start(t)
          if fadeMs > 0 { self.fade(t, to: target, ms: fadeMs) }
        }
      }
    }
  }

  public func stopBgm(fadeMs: Int = 0) {
    bgmToken += 1
    currentBgm = ""
    if let cur = bgm { fadeOutAndRelease(cur, ms: fadeMs) }
    bgm = nil
  }

  // MARK: - SE

  public func playSe(name: String, channel: Int, loop: Bool, volume: Int, fadeMs: Int) {
    guard let assets, !name.isEmpty else { return }
    let target = Self.level(volume)
    let oneShot = channel == Self.oneShotChannel
    if !oneShot, let old = seChannels.removeValue(forKey: channel) { release(old) }
    let token = (seTokens[channel] ?? 0) + 1
    seTokens[channel] = token
    let fmt = format
    let cached = seCache.object(forKey: name as NSString)
    let finish: (AVAudioPCMBuffer?) -> Void = { [weak self] buf in
      guard let self, let buf else { return }
      if !oneShot && self.seTokens[channel] != token { return }
      self.seCache.setObject(buf, forKey: name as NSString)
      let t = self.makeTrack(key: name, bus: self.seBus)
      t.level = fadeMs > 0 ? 0 : target
      t.node.volume = t.level
      if oneShot {
        self.oneShots.append(t)
        t.node.scheduleBuffer(buf, at: nil, options: [], completionCallbackType: .dataPlayedBack) {
          [weak self] _ in
          DispatchQueue.main.async {
            MainActor.assumeIsolated {
              guard let self, let i = self.oneShots.firstIndex(where: { $0 === t }) else { return }
              self.oneShots.remove(at: i)
              self.release(t)
            }
          }
        }
      } else {
        self.seChannels[channel] = t
        if loop {
          t.node.scheduleBuffer(buf, at: nil, options: .loops, completionHandler: nil)
        } else {
          t.node.scheduleBuffer(buf, at: nil, options: [], completionCallbackType: .dataPlayedBack)
          { [weak self] _ in
            DispatchQueue.main.async {
              MainActor.assumeIsolated {
                guard let self, self.seChannels[channel] === t else { return }
                self.seChannels.removeValue(forKey: channel)
                self.release(t)
              }
            }
          }
        }
      }
      self.start(t)
      if fadeMs > 0 { self.fade(t, to: target, ms: fadeMs) }
    }
    if let cached {
      finish(cached)
      return
    }
    decodeQueue.async {
      let buf = Self.decode(assets: assets, group: "SE", name: name, format: fmt)
      DispatchQueue.main.async { MainActor.assumeIsolated { finish(buf) } }
    }
  }

  public func stopSe(channel: Int, fadeMs: Int) {
    seTokens[channel] = (seTokens[channel] ?? 0) + 1
    if channel == Self.oneShotChannel {
      oneShots.forEach { release($0) }
      oneShots.removeAll()
      return
    }
    if let t = seChannels.removeValue(forKey: channel) { fadeOutAndRelease(t, ms: fadeMs) }
  }

  // MARK: - Voice

  /// Plays a voice clip from VOICE.PAK (a new voice stops the previous one).
  public func playVoice(_ name: String) {
    stopVoice()
    guard let assets, !name.isEmpty else { return }
    voiceToken += 1
    let token = voiceToken
    isVoicePlaying = true
    let fmt = format
    decodeQueue.async { [weak self] in
      let buf = Self.decode(assets: assets, group: "VOICE", name: name, format: fmt)
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          guard let self, token == self.voiceToken else { return }
          guard let buf else {
            self.isVoicePlaying = false
            return
          }
          let t = self.makeTrack(key: name, bus: self.voiceBus)
          t.node.scheduleBuffer(buf, at: nil, options: [], completionCallbackType: .dataPlayedBack)
          { [weak self] _ in
            DispatchQueue.main.async {
              MainActor.assumeIsolated {
                guard let self, token == self.voiceToken, self.voice === t else { return }
                self.voice = nil
                self.isVoicePlaying = false
                self.release(t)
                self.onVoiceFinished?()
              }
            }
          }
          self.voice = t
          if !self.start(t) {
            // Could not start: never leave AUTO waiting on a silent voice.
            self.voice = nil
            self.isVoicePlaying = false
            self.release(t)
            self.onVoiceFinished?()
          }
        }
      }
    }
  }

  public func stopVoice() {
    voiceToken += 1
    if let v = voice { release(v) }
    voice = nil
    isVoicePlaying = false
  }

  // MARK: - Lifecycle

  /// Stops all sound immediately (return to title / new session).
  public func stopAll() {
    bgmToken += 1
    voiceToken += 1
    for k in seTokens.keys { seTokens[k] = (seTokens[k] ?? 0) + 1 }
    allTracks().forEach { release($0) }
    bgm = nil
    voice = nil
    fadingOut.removeAll()
    seChannels.removeAll()
    oneShots.removeAll()
    currentBgm = ""
    isVoicePlaying = false
  }

  /// Pauses output (app backgrounded).
  public func pause() {
    paused = true
    allTracks().forEach { $0.node.pause() }
    engine.pause()
  }

  public func resume() {
    paused = false
    // AVAudioPlayerNode.play() raises NSInternalInconsistencyException when
    // the engine is not running: only play once the engine really started.
    guard startEngineIfNeeded() else { return }
    allTracks().forEach { $0.node.play() }
  }

  private func restartAfterInterruption() {
    guard !paused else { return }
    try? AVAudioSession.sharedInstance().setActive(true)
    guard startEngineIfNeeded() else { return }
    allTracks().forEach { if !$0.node.isPlaying { $0.node.play() } }
  }

  private func configureSession() {
    let s = AVAudioSession.sharedInstance()
    try? s.setCategory(.playback, mode: .default, options: [])
    try? s.setActive(true)
  }

  /// Starts the engine if needed; returns whether it is running.
  @discardableResult
  private func startEngineIfNeeded() -> Bool {
    if !engine.isRunning {
      engine.prepare()
      do {
        try engine.start()
      } catch {
        return false
      }
    }
    return engine.isRunning
  }

  // MARK: - Tracks

  private func allTracks() -> [Track] {
    [bgm, voice].compactMap { $0 } + fadingOut + Array(seChannels.values) + oneShots
  }

  private func makeTrack(key: String, bus: AVAudioMixerNode) -> Track {
    let node = AVAudioPlayerNode()
    engine.attach(node)
    engine.connect(node, to: bus, format: format)
    return Track(key: key, node: node)
  }

  /// Starts playback of `t`; false when the engine could not be started
  /// (e.g. transient audio-session conflict), in which case nothing plays.
  @discardableResult
  private func start(_ t: Track) -> Bool {
    guard startEngineIfNeeded() else { return false }
    if !paused { t.node.play() }
    return true
  }

  private func release(_ t: Track) {
    t.fadeDone = nil
    t.fadeMs = 0
    t.node.stop()
    if t.node.engine != nil { engine.detach(t.node) }
  }

  private func fadeOutAndRelease(_ t: Track, ms: Int) {
    if ms <= 0 || paused {
      release(t)
      return
    }
    fadingOut.append(t)
    fade(t, to: 0, ms: ms) { [weak self] in
      guard let self else { return }
      self.fadingOut.removeAll { $0 === t }
      self.release(t)
    }
  }

  private func fade(_ t: Track, to target: Float, ms: Int, done: (() -> Void)? = nil) {
    let prev = t.fadeDone
    t.fadeDone = nil
    prev?()
    if ms <= 0 {
      t.level = target
      t.node.volume = target
      t.fadeMs = 0
      done?()
      return
    }
    t.fadeFrom = t.level
    t.fadeTarget = target
    t.fadeStart = CACurrentMediaTime()
    t.fadeMs = Double(ms)
    t.fadeDone = done
    ensureFadeTimer()
  }

  private func ensureFadeTimer() {
    guard fadeTimer == nil else { return }
    let timer = Timer(timeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.stepFades() }
    }
    RunLoop.main.add(timer, forMode: .common)
    fadeTimer = timer
  }

  private func stepFades() {
    let now = CACurrentMediaTime()
    var any = false
    for t in allTracks() where t.isFading {
      let f = Float(min(1, (now - t.fadeStart) * 1000 / t.fadeMs))
      t.level = t.fadeFrom + (t.fadeTarget - t.fadeFrom) * f
      t.node.volume = t.level
      if f >= 1 {
        t.fadeMs = 0
        let d = t.fadeDone
        t.fadeDone = nil
        d?()
      } else {
        any = true
      }
    }
    if !any {
      fadeTimer?.invalidate()
      fadeTimer = nil
    }
  }

  // MARK: - Decoding (background)

  /// Reads + decodes `group/name` and converts it to [format] (44.1 kHz stereo float).
  nonisolated static func decode(
    assets: WA2Assets, group: String, name: String, format: AVAudioFormat
  )
    -> AVAudioPCMBuffer?
  {
    guard let data = assets.audioData(inGroup: group, name: name) else { return nil }
    do {
      let pcm = try WA2AudioDecoder.decode(data)
      return convert(pcm, to: format)
    } catch {
      VibeDiagnosticLog.shared.log(
        "AUDIO", "decode failed group=\(group) name=\(name) error=\(error.localizedDescription)")
      return nil
    }
  }

  nonisolated static func convert(_ pcm: WA2PCM, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
    let channels = max(1, pcm.channels)
    let frames = pcm.frames
    guard frames > 0, pcm.sampleRate > 0,
      let srcFmt = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: Double(pcm.sampleRate),
        channels: AVAudioChannelCount(channels), interleaved: true),
      let src = AVAudioPCMBuffer(pcmFormat: srcFmt, frameCapacity: AVAudioFrameCount(frames)),
      let dst16 = src.int16ChannelData
    else { return nil }
    let byteCount = min(pcm.samples.count, frames * channels * 2)
    pcm.samples.withUnsafeBytes { raw in
      if let base = raw.baseAddress { memcpy(dst16[0], base, byteCount) }
    }
    src.frameLength = AVAudioFrameCount(byteCount / (channels * 2))
    guard let conv = AVAudioConverter(from: srcFmt, to: format) else { return nil }
    if channels == 1 { conv.channelMap = [0, 0] }
    let ratio = format.sampleRate / Double(pcm.sampleRate)
    let cap = AVAudioFrameCount(Double(src.frameLength) * ratio) + 4096
    guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: cap) else { return nil }
    var fed = false
    var err: NSError?
    let status = conv.convert(to: out, error: &err) { _, outStatus in
      if fed {
        outStatus.pointee = .endOfStream
        return nil
      }
      fed = true
      outStatus.pointee = .haveData
      return src
    }
    if status == .error || out.frameLength == 0 { return nil }
    return out
  }
}
