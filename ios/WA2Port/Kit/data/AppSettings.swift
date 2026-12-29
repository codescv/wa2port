// Copyright 2026 Google LLC
//
// User preferences (JSON in Application Support) and the display enums shared
// by the game screen, the config screen and the galleries.

import Combine
import Foundation

/// Which language(s) the message window, choices and backlog show (日 / 中 / 双).
public enum DisplayLang: String, Codable, CaseIterable, Sendable {
  case both
  case cn
  case jp

  public var showCn: Bool { self != .jp }
  public var showJp: Bool { self != .cn }

  public var label: String {
    switch self {
    case .both: return "双"
    case .cn: return "中"
    case .jp: return "日"
    }
  }

  public var longLabel: String {
    switch self {
    case .both: return L10n.tr(.scriptLangBoth)
    case .cn: return L10n.tr(.scriptLangCn)
    case .jp: return L10n.tr(.scriptLangJp)
    }
  }

  /// 3-way cycle 双 → 中 → 日 → 双.
  public func next() -> DisplayLang {
    switch self {
    case .both: return .cn
    case .cn: return .jp
    case .jp: return .both
    }
  }

  /// Primary quick-bar `日⇄双` toggle: 2-state JP ⇄ BOTH (CN → BOTH).
  public func toggledJpBoth() -> DisplayLang { self == .both ? .jp : .both }
}

/// ADV = bottom message window; NOVEL = full-screen page that accumulates lines.
public enum WindowMode: String, Codable, CaseIterable, Sendable {
  case adv
  case novel

  public var label: String { self == .adv ? "ADV" : "NOVEL" }
  public func next() -> WindowMode { self == .adv ? .novel : .adv }
}

/// Japanese kanji furigana display mode (All / Tap-to-reveal / Off).
public enum FuriganaMode: String, Codable, CaseIterable, Sendable {
  case all
  case tap
  case off

  public var label: String {
    switch self {
    case .all: return L10n.tr(.furiganaAll)
    case .tap: return L10n.tr(.furiganaTap)
    case .off: return L10n.tr(.furiganaOff)
    }
  }
}

/// Requested interface orientation. Layout always follows the measured window.
public enum OrientationMode: String, Codable, CaseIterable, Sendable {
  case portrait
  case landscape
  case auto

  public var label: String {
    switch self {
    case .portrait: return L10n.tr(.orientPortrait)
    case .landscape: return L10n.tr(.orientLandscape)
    case .auto: return L10n.tr(.orientAuto)
    }
  }
}

/// User preferences. Every field has a default so older / hand-edited files load.
public struct AppSettings: Codable, Equatable, Sendable {
  /// Typewriter speed in glyphs per second; `>= textSpeedInstant` = instant.
  public var textSpeed: Int = 45
  /// AUTO: delay after the line is fully shown (and the voice ended).
  public var autoDelayMs: Int = 1500
  public var bgmVolume: Int = 70
  public var seVolume: Int = 80
  public var voiceVolume: Int = 100
  /// false = skip only read lines (既読スキップ); true = skip everything.
  public var skipAll: Bool = true
  public var lang: DisplayLang = .both
  public var furiganaMode: FuriganaMode = .all
  public var windowMode: WindowMode = .adv
  /// Message window background opacity, percent (清晰 85 / 原作 70 / 通透 50).
  public var windowOpacity: Int = 70
  /// Landscape message window / NOVEL font scale, percent (70..150).
  public var textScale: Int = 100
  /// Portrait reading-deck font scale, percent (70..150).
  public var deckTextScale: Int = 100
  /// Galleries show locked entries too (spoilers). Off by default.
  public var galleryShowAll: Bool = false
  /// Lower-case movie stems watched at least once (first views need 2 taps to skip).
  public var viewedMovies: [String] = []
  public var orientation: OrientationMode = .portrait
  /// ADV: tapping a Japanese glyph opens the AI breakdown at that character (off by default).
  public var aiTapToAnalyze: Bool = false
  /// AI: prefetch explanations of upcoming unread lines during a 10-line study burst.
  public var aiPrefetchEnabled: Bool = false
  /// AI: maximum background prefetch requests per day.
  public var aiPrefetchDailyLimit: Int = 300
  /// Locally configured Agent feedback email address (stored on device only; default empty).
  public var agentFeedbackEmail: String = ""
  /// Cloud Sync: automatically sync saves & system data when signed in (default ON).
  public var cloudAutoSync: Bool = true
  /// UI chrome language preference (defaults to System Default).
  public var appLanguage: AppLanguage = .system

  public static let textSpeedInstant = 120
  public static let tapToAnalyzeDefaultsKey = "wa2.aiTapToAnalyze"
  public static let agentFeedbackEmailDefaultsKey = "wa2.agentFeedbackEmail"

  /// Named font-scale presets: 85%, 100%, 115%, 130%, 145% (localized).
  public static var textScalePresets: [(Int, String)] {
    [
      (85, L10n.tr(.scaleSmall)),
      (100, L10n.tr(.scaleStandard)),
      (115, L10n.tr(.scaleMedium)),
      (130, L10n.tr(.scaleLarge)),
      (145, L10n.tr(.scaleXLarge)),
    ]
  }

  public init() {}

  public var instantText: Bool { textSpeed >= Self.textSpeedInstant }

  /// Unified font scale alias syncing `textScale` and `deckTextScale`.
  public var textScalePercent: Int {
    get { textScale }
    set {
      let clamped = TextScale.clamp(newValue)
      textScale = clamped
      deckTextScale = clamped
    }
  }

  /// Cycles through `[85, 100, 115, 130, 145]` (off-preset jumps to the next preset up, wrapping to 85).
  public func nextTextScalePreset() -> Int {
    Self.nextTextScalePreset(after: textScale)
  }

  public static func nextTextScalePreset(after current: Int) -> Int {
    for (preset, _) in textScalePresets where preset > current {
      return preset
    }
    return textScalePresets[0].0
  }

  private enum CodingKeys: String, CodingKey {
    case textSpeed, autoDelayMs, bgmVolume, seVolume, voiceVolume, skipAll, lang, furiganaMode
    case windowMode, windowOpacity, textScale, deckTextScale, galleryShowAll, viewedMovies
    case orientation, aiTapToAnalyze, aiPrefetchEnabled, aiPrefetchDailyLimit, agentFeedbackEmail
    case cloudAutoSync, appLanguage
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let d = AppSettings()
    textSpeed = (try? c.decodeIfPresent(Int.self, forKey: .textSpeed)) ?? d.textSpeed
    autoDelayMs = (try? c.decodeIfPresent(Int.self, forKey: .autoDelayMs)) ?? d.autoDelayMs
    bgmVolume = (try? c.decodeIfPresent(Int.self, forKey: .bgmVolume)) ?? d.bgmVolume
    seVolume = (try? c.decodeIfPresent(Int.self, forKey: .seVolume)) ?? d.seVolume
    voiceVolume = (try? c.decodeIfPresent(Int.self, forKey: .voiceVolume)) ?? d.voiceVolume
    skipAll = (try? c.decodeIfPresent(Bool.self, forKey: .skipAll)) ?? d.skipAll
    lang = (try? c.decodeIfPresent(DisplayLang.self, forKey: .lang)) ?? d.lang
    furiganaMode =
      (try? c.decodeIfPresent(FuriganaMode.self, forKey: .furiganaMode)) ?? d.furiganaMode
    windowMode = (try? c.decodeIfPresent(WindowMode.self, forKey: .windowMode)) ?? d.windowMode
    windowOpacity = (try? c.decodeIfPresent(Int.self, forKey: .windowOpacity)) ?? d.windowOpacity
    textScale = (try? c.decodeIfPresent(Int.self, forKey: .textScale)) ?? d.textScale
    deckTextScale = (try? c.decodeIfPresent(Int.self, forKey: .deckTextScale)) ?? d.deckTextScale
    galleryShowAll =
      (try? c.decodeIfPresent(Bool.self, forKey: .galleryShowAll)) ?? d.galleryShowAll
    viewedMovies = (try? c.decodeIfPresent([String].self, forKey: .viewedMovies)) ?? d.viewedMovies
    orientation =
      (try? c.decodeIfPresent(OrientationMode.self, forKey: .orientation)) ?? d.orientation
    aiTapToAnalyze =
      (try? c.decodeIfPresent(Bool.self, forKey: .aiTapToAnalyze)) ?? d.aiTapToAnalyze
    aiPrefetchEnabled =
      (try? c.decodeIfPresent(Bool.self, forKey: .aiPrefetchEnabled)) ?? d.aiPrefetchEnabled
    aiPrefetchDailyLimit =
      (try? c.decodeIfPresent(Int.self, forKey: .aiPrefetchDailyLimit)) ?? d.aiPrefetchDailyLimit
    agentFeedbackEmail =
      (try? c.decodeIfPresent(String.self, forKey: .agentFeedbackEmail)) ?? d.agentFeedbackEmail
    cloudAutoSync =
      (try? c.decodeIfPresent(Bool.self, forKey: .cloudAutoSync)) ?? d.cloudAutoSync
    appLanguage =
      (try? c.decodeIfPresent(AppLanguage.self, forKey: .appLanguage)) ?? d.appLanguage
    normalize()
  }

  /// Clamps every numeric field into its valid range and strips paste artifacts from email.
  public mutating func normalize() {
    textSpeed = min(max(textSpeed, 5), Self.textSpeedInstant)
    autoDelayMs = min(max(autoDelayMs, 300), 6000)
    bgmVolume = min(max(bgmVolume, 0), 100)
    seVolume = min(max(seVolume, 0), 100)
    voiceVolume = min(max(voiceVolume, 0), 100)
    windowOpacity = min(max(windowOpacity, 20), 100)
    textScale = TextScale.clamp(textScale)
    deckTextScale = TextScale.clamp(deckTextScale)
    aiPrefetchDailyLimit = min(max(aiPrefetchDailyLimit, 0), 10_000)
    agentFeedbackEmail = Self.cleanEmail(agentFeedbackEmail)
  }

  private static func cleanEmail(_ raw: String) -> String {
    let invisible = CharacterSet(
      charactersIn: "\u{200B}\u{200C}\u{200D}\u{200E}\u{200F}\u{FEFF}\u{00A0}")
    let scalars = raw.unicodeScalars.filter { !invisible.contains($0) }
    return String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

/// Font scale helpers (70..150 %, presets 85/100/115/130/145).
public enum TextScale {
  public static let min = 70
  public static let max = 150
  public static let step = 5
  public static let presets: [Int] = [85, 100, 115, 130, 145]

  public static func clamp(_ p: Int) -> Int { Swift.min(Swift.max(p, min), max) }
  public static func factor(_ p: Int) -> Double { Double(clamp(p)) / 100.0 }
  public static func presetLabel(_ p: Int) -> String? {
    AppSettings.textScalePresets.first { $0.0 == p }?.1
  }
}

/// Loads / saves `settings.json` and publishes changes.
@MainActor
public final class SettingsStore: ObservableObject {
  @Published public var settings: AppSettings {
    didSet {
      if settings.appLanguage != oldValue.appLanguage {
        L10n.setLanguage(settings.appLanguage)
      }
      if settings != oldValue { save() }
    }
  }

  private let url: URL
  private let syncUserDefaults: Bool

  public init(url: URL = AppPaths.settingsFile) {
    self.url = url
    self.syncUserDefaults = (url == AppPaths.settingsFile)
    if let data = try? Data(contentsOf: url),
      let s = try? JSONDecoder().decode(AppSettings.self, from: data)
    {
      settings = s
    } else {
      var initial = AppSettings()
      if syncUserDefaults {
        let d = UserDefaults.standard
        if d.object(forKey: AppSettings.tapToAnalyzeDefaultsKey) != nil {
          initial.aiTapToAnalyze = d.bool(forKey: AppSettings.tapToAnalyzeDefaultsKey)
        }
        if let email = d.string(forKey: AppSettings.agentFeedbackEmailDefaultsKey) {
          initial.agentFeedbackEmail = email
        }
        initial.normalize()
      }
      settings = initial
    }
    if syncUserDefaults {
      L10n.setLanguage(settings.appLanguage)
    }
  }

  public var aiTapToAnalyze: Bool {
    get { settings.aiTapToAnalyze }
    set { update { $0.aiTapToAnalyze = newValue } }
  }

  public var agentFeedbackEmail: String {
    get { settings.agentFeedbackEmail }
    set { update { $0.agentFeedbackEmail = newValue } }
  }

  public func nextTextScalePreset() -> Int {
    settings.nextTextScalePreset()
  }

  public func update(_ mutate: (inout AppSettings) -> Void) {
    var s = settings
    mutate(&s)
    s.normalize()
    settings = s
  }

  private func save() {
    if syncUserDefaults {
      let d = UserDefaults.standard
      d.set(settings.aiTapToAnalyze, forKey: AppSettings.tapToAnalyzeDefaultsKey)
      d.set(settings.agentFeedbackEmail, forKey: AppSettings.agentFeedbackEmailDefaultsKey)
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    guard let data = try? encoder.encode(settings) else { return }
    try? data.write(to: url, options: .atomic)
  }
}
