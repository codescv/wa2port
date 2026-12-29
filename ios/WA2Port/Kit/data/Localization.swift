// Copyright 2026 Google LLC
//
// Reactive single-language UI localization for WA2Port iOS (System Default,
// Simplified Chinese, English, Japanese). Instant live switching with zero app
// restart, immune to Bazel `.lproj` stripping.

import Combine
import Foundation
import SwiftUI

/// Concrete resolved UI language.
public enum ResolvedLanguage: String, Codable, CaseIterable, Hashable, Sendable {
  case zh
  case en
  case ja
}

/// User-selectable UI language preference persisted in `settings.json`.
public enum AppLanguage: String, Codable, CaseIterable, Identifiable, Hashable, Sendable {
  case system
  case zh
  case en
  case ja

  public var id: String { rawValue }

  /// Resolves `choice` against `preferredLanguages` (`zh*` -> `.zh`, `ja*` -> `.ja`, else `.en`).
  public static func resolve(
    _ choice: AppLanguage,
    preferredLanguages: [String] = Locale.preferredLanguages
  ) -> ResolvedLanguage {
    switch choice {
    case .zh: return .zh
    case .en: return .en
    case .ja: return .ja
    case .system:
      guard let first = preferredLanguages.first?.lowercased() else { return .en }
      if first.hasPrefix("zh") { return .zh }
      if first.hasPrefix("ja") { return .ja }
      return .en
    }
  }

  public var resolved: ResolvedLanguage {
    Self.resolve(self)
  }

  /// Display name shown in the Settings language picker. Explicit languages always use their native
  /// autonym; `.system` follows the active language.
  public func displayName(in lang: ResolvedLanguage? = nil) -> String {
    switch self {
    case .system: return L10n.tr(.langSystemDefault, lang: lang)
    case .zh: return "中文"
    case .en: return "English"
    case .ja: return "日本語"
    }
  }
}

/// Observable store notifying SwiftUI views on `@MainActor` whenever the UI language changes.
@MainActor
public final class L10nStore: ObservableObject {
  public static let shared = L10nStore()

  @Published public private(set) var language: AppLanguage
  @Published public private(set) var resolved: ResolvedLanguage

  private init() {
    let choice = L10n.currentChoice
    self.language = choice
    self.resolved = AppLanguage.resolve(choice)
  }

  fileprivate func sync(choice: AppLanguage, resolved: ResolvedLanguage) {
    if self.language != choice { self.language = choice }
    if self.resolved != resolved { self.resolved = resolved }
  }
}

private struct AppLanguageEnvironmentKey: EnvironmentKey {
  static let defaultValue: ResolvedLanguage = L10n.currentLanguage
}

extension EnvironmentValues {
  public var appLanguage: ResolvedLanguage {
    get { self[AppLanguageEnvironmentKey.self] }
    set { self[AppLanguageEnvironmentKey.self] = newValue }
  }
}

/// All localized UI chrome keys.
public enum L10nKey: String, CaseIterable, Sendable {
  // Common
  case ok
  case cancel
  case close
  case back
  case retry
  case delete
  case clear
  case copy
  case stop
  case custom
  case defaultLabel
  case alertTitle
  case checking
  case processing
  case unknown

  // App Language Selector
  case appLanguageTitle
  case langSystemDefault

  // Title & Preflight & GameFolder
  case titleSubtitle
  case titleAssetsBtn
  case titleFeedbackBtn
  case titleToPortrait
  case titleToLandscape
  case titleAssetsReady
  case titleAssetsReadyFallback
  case titleAssetsMissing
  case titleContinue
  case titleIc
  case titleCc
  case titleLoad
  case titleReplay
  case titleCgGallery
  case titleBgmGallery
  case titleConfig
  case titleAssetsCheck
  case titleSyncSaves
  case titleSyncLatest
  case titleSyncNoSaves
  case titleSyncDone
  case titleSyncFailed
  case preflightTitle
  case preflightSubtitle
  case preflightEnterTitle
  case preflightBackTitle
  case preflightGameFolderSection
  case preflightNotSet
  case preflightPickFolder
  case preflightUseSandbox
  case preflightRescan
  case preflightFolderHint
  case preflightMissingRequired
  case preflightArchivesSection
  case preflightScriptsLabel
  case preflightScriptJpOk
  case preflightScriptJpMissing
  case preflightScriptCnOk
  case preflightScriptCnMissing
  case preflightAiPackSection
  case preflightRecheck
  case preflightPickFailed
  case folderPickedLabel
  case folderSandboxLabel
  case pakMissing
  case pakOptionalMissing
  case pakDetailFormat
  case pakIcFound
  case pakDescScriptJp
  case pakDescScriptCn
  case pakDescBak
  case pakDescGrp
  case pakDescChar
  case pakDescBgm
  case pakDescSe
  case pakDescFont
  case pakDescVoice
  case pakDescMovies
  case pakDescIc

  // AppModel Headers & Alerts
  case headerConfig
  case headerLoad
  case headerSave
  case alertFolderAccessFailed
  case alertFolderInvalid
  case alertGameDataInvalid
  case alertStartSceneFailed
  case alertSaveMissing
  case alertSaveIncompatible
  case alertReplayFailed
  case aiPackStatusInstalled
  case aiPackStatusReadError
  case aiPackStatusNotInstalled

  // Save / Load
  case slotAuto
  case slotQuick
  case saveConfirmOverwriteTitle
  case saveConfirmOverwriteAction
  case saveConfirmDeleteTitle
  case saveEmptyBadge
  case saveNoThumb
  case saveTapToSave
  case saveEmptyRow
  case saveUnlock
  case saveLock

  // Galleries
  case cgGalleryTitle
  case galleryShowAll
  case galleryChapterPicker
  case galleryAll
  case galleryCatIc
  case galleryCatCcCoda
  case galleryCatCc
  case galleryCatCoda
  case galleryCatOther
  case bgmGalleryTitle
  case bgmPagePicker
  case bgmPage1
  case bgmPage2
  case bgmMissingTrack
  case replayGalleryTitle
  case replayLocked

  // Config Screen
  case cfgTabAll
  case cfgTabTextDisplay
  case cfgTabAudio
  case cfgTabAi
  case cfgTabCloudSync
  case cfgTabAbout
  case cfgCardTextReading
  case cfgTextSpeed
  case cfgTextSpeedInstant
  case cfgTextSpeedRate
  case cfgAutoDelay
  case cfgSkipUnread
  case cfgScriptLang
  case scriptLangBoth
  case scriptLangCn
  case scriptLangJp
  case cfgFurigana
  case furiganaAll
  case furiganaTap
  case furiganaOff
  case cfgFuriganaDesc
  case cfgWindowMode
  case windowModeAdv
  case windowModeNovel
  case cfgCardFontSize
  case cfgFontScaleValue
  case scaleSmall
  case scaleStandard
  case scaleMedium
  case scaleLarge
  case scaleXLarge
  case previewLandscapeTitle
  case previewLandscapeMeta
  case previewPortraitTitle
  case previewPortraitMeta
  case previewLayoutTwoCol
  case previewLayoutStacked
  case previewLayoutSingle
  case cfgCardWindowOrientation
  case cfgWindowOpacity
  case opacityClear
  case opacityOriginal
  case opacityTranslucent
  case cfgOrientation
  case orientPortrait
  case orientLandscape
  case orientAuto
  case cfgOrientationHint
  case cfgGalleryShowAll
  case cfgCardAudio
  case audioBgm
  case audioSe
  case audioVoice
  case cfgCardAiInGame
  case cfgTapToAnalyze
  case cfgTapToAnalyzeDesc
  case cfgPrefetchTitle
  case cfgPrefetchDesc
  case cfgCardFeedback
  case cfgFeedbackSubtitle
  case cfgFeedbackEmailNotSet
  case cfgFeedbackEmailInvalid
  case cfgFeedbackComposeBtn

  // About
  case aboutSectionTitle
  case aboutCurrentVersion

  // Agent Feedback Dialog
  case fbDialogTitle
  case fbPrefixHint
  case fbEmailLabel
  case fbEmailEmptyHint
  case fbEmailSavedHint
  case fbErrEmailEmpty
  case fbErrEmailInvalid
  case fbTitleLabel
  case fbTitlePlaceholder
  case fbDescLabel
  case fbDescPlaceholder
  case fbAddImage
  case fbChangeImage
  case fbPickImageFile
  case fbRemoveImage
  case fbIncludeContext
  case fbIncludeRecentLogs
  case fbIncludeRecentLogsHint
  case fbGmailShareHint
  case fbGmailPreShareNote
  case fbSentSuccess
  case fbSavedDraft
  case fbSendFailed
  case fbNoMailApp
  case fbReplayTag
  case fbSubjectPreview
  case fbSendWithImage
  case fbSend
  case fbCopyMail
  case fbErrReadImage
  case fbErrEmptyDraft
  case fbErrMailto
  case fbOpenedMailWithImage
  case fbOpenedMail
  case fbCopiedFallback
  case fbCopiedSimulatorFallback
  case fbCopiedSuccess

  // In-Game Overlays, HUD, Session, Movie
  case backlogTitle
  case backlogLatest
  case backlogLatestBtn
  case backlogCloseBtn
  case backlogPlayVoice
  case gameMenuTitle
  case gameMenuConfirmTitleMsg
  case gameMenuReturnTitle
  case gameMenuFontScale
  case gameMenuHideWindow
  case gameMenuTapAnalyzeOn
  case gameMenuTapAnalyzeOff
  case gameMenuQuickLoad
  case gameMenuSave
  case gameMenuLoad
  case gameMenuBacklog
  case gameMenuConfig
  case gameMenuExitReplay
  case gameMenuResume
  case endCardText
  case quickBarExitShort
  case quickBarExitReplay
  case rimAiLabel
  case rimAiShortLabel
  case rimVoiceLabel
  case toastTapAnalyzeOff
  case chipTapAnalyze
  case chipTapAnalyzeA11y
  case toastUndoAction
  case toastSkipStoppedUnread
  case toastNoLineToAnalyze
  case toastNoJapaneseText
  case toastSaveDisabledReplay
  case toastSlotLocked
  case toastCannotSaveNow
  case toastSaveFailed
  case toastLoaded
  case toastLoadDisabledReplay
  case toastSaveUnreadable
  case toastLoadUndone
  case toastNothingToUndo
  case toastQuickSlotLocked
  case toastQuickSaved
  case toastQuickSaveUndone
  case toastNoQuickSave
  case toastQuickLoaded
  case toastLoadFailed
  case movieSkipBtn
  case movieTapAgainToSkip
  case movieCannotPlay
  case movieRawPakHint
  case movieMissingHint
  case movieCopiedFfmpeg
  case movieCopyFfmpeg
  case movieSkipMovieBtn

  // Cloud Sync
  case syncTitle
  case syncSignOutConfirmTitle
  case syncSignOutAction
  case syncBadgeSyncing
  case syncBadgeConnected
  case syncBadgeDisconnected
  case syncSignedOutDesc
  case syncSigningIn
  case syncConnectBtn
  case syncSignOutShort
  case syncSyncNow
  case syncLastSynced
  case syncNotYetSynced
  case syncResultPrefix
  case syncAutoSyncTitle
  case syncAutoSyncDesc
  case syncAdvancedToggle
  case syncClientIdHint
  case syncRedirectUri
  case syncResetDefault
  case syncConflictTitle
  case syncLocalCardTitle
  case syncCloudCardTitle
  case syncLockedBadge
  case syncSceneLabel
  case syncLocalDeleted
  case syncCloudDeleted
  case syncKeepLocal
  case syncUseCloud
  case syncKeepAllLocal
  case syncUseAllCloud
  case syncHandleLater
  case syncTimeUnknown
  case syncFileTime
  case syncCloudTime
  case syncReasonTimestampTie
  case syncReasonMissingTimestamp
  case syncReasonLockedLocal
  case syncReasonModifyVsDelete
  case syncReasonUnparseableSystem
  case syncSlotSystemData
  case syncSlotLocks
  case syncSlotAuto
  case syncSlotQuick
  case syncSlotNumbered
  case syncSummaryUploaded
  case syncSummaryDownloaded
  case syncSummaryAutoResolved
  case syncSummaryMergedSystem
  case syncSummaryDeleted
  case syncSummaryConflicts
  case syncSummaryUpToDate
  case syncLocalSystemPreview
  case syncCloudSystemPreview
  case syncErrNotSignedIn
  case syncErrMissingClientId
  case syncErrUnauthorized
  case syncErrCancelled
  case syncErrHttp
  case syncErrBadResponse
  case syncErrIo
  case syncProviderLabel
  case syncWebDavDesc
  case syncWebDavServerUrlLabel
  case syncWebDavUsernameLabel
  case syncWebDavUsernamePlaceholder
  case syncWebDavPasswordLabel
  case syncWebDavPasswordPlaceholder
  case syncWebDavPasswordSavedPlaceholder
  case syncWebDavTestConnectBtn
  case syncWebDavTesting
  case syncWebDavDisconnectShort
  case syncWebDavDisconnectConfirmTitle
  case syncWebDavDisconnectAction
  case syncWebDavEditConfigToggle
  case syncWebDavErrInvalidUrl
  case syncWebDavErrNotConfigured
  case syncWebDavErrUnauthorized
  case syncWebDavErrNotFound
  case syncWebDavErrHttp
  case syncWebDavErrBadResponse
  case syncWebDavErrNetwork

  // AI Module
  case regPolite
  case regPlain
  case regCasual
  case regRough
  case regHonorific
  case regHumble
  case regDialect
  case regLiterary
  case posNoun
  case posPronoun
  case posVerb
  case posIAdj
  case posNaAdj
  case posAdverb
  case posParticle
  case posAuxiliary
  case posConjunction
  case posInterjection
  case posPrefix
  case posSuffix
  case posCounter
  case posExpression
  case posOnomatopoeia
  case posProperNoun
  case personaKazusa
  case personaSetsuna
  case aiSampleSceneHint
  case aiSrcCache
  case aiSrcOffline
  case aiSrcOnline
  case aiPackRegenerateNotice
  case aiPackFollowUpNotice
  case aiFollowUpNeedsOnline
  case aiNotConfiguredSuffix
  case aiErrEmptyModel
  case aiErrEmptyBaseUrl
  case aiErrEmptyVertexKey
  case aiErrEmptyVertexProject
  case aiErrEmptyAccessToken
  case aiErrEmptyServiceAccount
  case aiErrEmptyGeminiKey
  case aiErrNotConfigured
  case aiErrInvalidSaJson
  case aiErrInvalidPrivateKey
  case aiErrJwtSignFailed
  case aiErrInvalidTokenUri
  case aiErrTokenExchangeFailed
  case aiErrInvalidUrl
  case aiErrTimeout
  case aiErrCancelled
  case aiErrNetwork
  case aiErrNotJson
  case aiErrEmptyResponse
  case aiErrSafetyBlocked
  case aiErrOutputNotObject
  case aiErrMissingTranslation
  case aiTestTesting
  case aiTestSuccess
  case aiPackNotInstalled
  case aiPackSummaryFormat
  case aiPackCorrupt
  case aiPackPartialFormat
  case aiPackEmpty
  case aiPackInvalidHttp
  case aiPackReturnedHtml
  case aiPackDownloadHttpErr
  case aiPackDownloadIncomplete
  case aiPackShaMismatch
  case aiPackInvalidDownloadUrl
  case aiPackErrCannotOpen
  case aiPackErrFileTooSmall
  case aiPackErrBadMagic
  case aiPackErrUnsupportedVersion
  case aiPackErrBadMetaLength
  case aiPackErrBadMetaJson
  case aiPackErrBadIndex
  case aiPackErrBlockOutOfFile
  case aiPackCardTitle
  case aiPackInstalledBadge
  case aiPackDownloading
  case aiPackUpdating
  case aiPackCheckingUpdate
  case aiPackUpdateAvailable
  case aiPackUpdateAvailableSize
  case aiPackUpToDate
  case aiPackCheckFailed
  case aiPackStillUsingInstalled
  case aiPackCheckUpdateBtn
  case aiPackUpdateBtn
  case aiPackProgressFormat
  case aiPackProgressUnknownFormat
  case aiPackOfflineBenefit
  case aiPackDownloadIntro
  case aiPackResumeHint
  case aiPackCancelDownload
  case aiPackDelete
  case aiPackConfirmDelete
  case aiPackResumeBtn
  case aiPackDownloadBtn
  case aiPackImportBtn
  case aiPackOfferTitle
  case aiPackOfferDesc
  case aiPackOfferResumeHint
  case aiPackOfferResumeBtn
  case aiPackOfferDownloadBtn
  case aiPackOfferImportBtn
  case aiPullReady
  case aiPulling
  case aiPullHint
  case aiSheetTitle
  case aiSampleBadge
  case aiPrevLine
  case aiNextLine
  case aiRegenerate
  case aiSamplePreview
  case aiNarration
  case aiOriginalVoice
  case aiAnalyzing
  case aiRegisterChip
  case aiToneChip
  case aiTranslationLabel
  case aiLiteralLabel
  case aiOfficialCnLabel
  case aiCompareNotePrefix
  case aiChunksOverview
  case aiChunksDetailTitle
  case aiTextbookFormPrefix
  case aiSpokenEvolutionPrefix
  case aiNuancePrefix
  case aiFormalityA11y
  case aiVocabTitle
  case aiConjugationPrefix
  case aiNotePrefix
  case aiGrammarTitle
  case aiErrorCardTitle
  case aiQaTitle
  case aiQuickQ1
  case aiQuickQ2
  case aiQuickQ3
  case aiQaPlaceholder
  case aiQaNeedsOnlineHint
  case aiThumbVoice
  case aiThumbRetry
  case aiOnlineTitle
  case aiProviderLabel
  case aiProviderOpenAI
  case aiModelPlaceholder
  case aiBaseUrlPlaceholder
  case aiAuthLabel
  case aiVertexSaJson
  case aiProjectPlaceholder
  case aiLocationPlaceholder
  case aiLocationPlaceholderWithHint
  case aiProxyAuthLabel
  case aiExtraHeadersPlaceholder
  case aiThinkingStepper
  case aiCacheToggle
  case aiTestBtn
  case aiSampleBtn
  case aiPersonaCardTitle
  case aiPersonaLabel
  case aiPersonaNamePlaceholder
  case aiPersonaSoulPlaceholder
  case aiClearCacheBtn
}

/// Thread-safe localization lookup across Simplified Chinese (`zh`), English (`en`), and Japanese
/// (`ja`).
public enum L10n {
  private static let lock = NSLock()
  private static var _choice: AppLanguage = .system
  private static var _resolved: ResolvedLanguage = AppLanguage.resolve(.system)
  private static let posixLocale = Locale(identifier: "en_US_POSIX")

  public static var currentChoice: AppLanguage {
    lock.withLock { _choice }
  }

  public static var currentLanguage: ResolvedLanguage {
    lock.withLock { _resolved }
  }

  public static func setLanguage(
    _ choice: AppLanguage,
    preferredLanguages: [String] = Locale.preferredLanguages
  ) {
    let resolved = AppLanguage.resolve(choice, preferredLanguages: preferredLanguages)
    lock.withLock {
      _choice = choice
      _resolved = resolved
    }
    if Thread.isMainThread {
      MainActor.assumeIsolated {
        L10nStore.shared.sync(choice: choice, resolved: resolved)
      }
    } else {
      DispatchQueue.main.async {
        L10nStore.shared.sync(choice: choice, resolved: resolved)
      }
    }
  }

  public static func tr(_ key: L10nKey, lang: ResolvedLanguage? = nil) -> String {
    let l = lang ?? currentLanguage
    let entry = table[key]!
    switch l {
    case .zh: return entry.zh
    case .en: return entry.en
    case .ja: return entry.ja
    }
  }

  public static func tr(
    _ key: L10nKey, lang: ResolvedLanguage? = nil, _ args: CVarArg...
  ) -> String {
    let format = tr(key, lang: lang)
    return String(format: format, locale: posixLocale, arguments: args)
  }

  /// Localizes C++ `core/aipack.cc` stable error strings (`AIPACK_*`) for UI display.
  public static func localizedAiPackError(_ raw: String, lang: ResolvedLanguage? = nil) -> String {
    if raw.hasPrefix("AIPACK_CANNOT_OPEN:") {
      let detail = raw.dropFirst("AIPACK_CANNOT_OPEN:".count)
        .trimmingCharacters(in: .whitespaces)
      return tr(.aiPackErrCannotOpen, lang: lang, detail)
    }
    if raw == "AIPACK_FILE_TOO_SMALL" { return tr(.aiPackErrFileTooSmall, lang: lang) }
    if raw == "AIPACK_BAD_MAGIC" { return tr(.aiPackErrBadMagic, lang: lang) }
    if raw.hasPrefix("AIPACK_UNSUPPORTED_VERSION:") {
      let detail = raw.dropFirst("AIPACK_UNSUPPORTED_VERSION:".count)
        .trimmingCharacters(in: .whitespaces)
      return tr(.aiPackErrUnsupportedVersion, lang: lang, detail)
    }
    if raw == "AIPACK_BAD_META_LENGTH" { return tr(.aiPackErrBadMetaLength, lang: lang) }
    if raw.hasPrefix("AIPACK_BAD_META_JSON:") {
      let detail = raw.dropFirst("AIPACK_BAD_META_JSON:".count)
        .trimmingCharacters(in: .whitespaces)
      return tr(.aiPackErrBadMetaJson, lang: lang, detail)
    }
    if raw == "AIPACK_BAD_INDEX" || raw.hasPrefix("AIPACK_BAD_INDEX_INFLATE:") {
      return tr(.aiPackErrBadIndex, lang: lang)
    }
    if raw.hasPrefix("AIPACK_BLOCK_OUT_OF_FILE:") {
      return tr(.aiPackErrBlockOutOfFile, lang: lang)
    }
    return raw
  }

  /// Localizes C++ `WA2ReplayEntry.category` (`0 = IC, 1 = CC, 2 = Coda`).
  public static func replayCategoryLabel(_ category: Int, lang: ResolvedLanguage? = nil) -> String {
    switch category {
    case 0: return tr(.galleryCatIc, lang: lang)
    case 1: return tr(.galleryCatCc, lang: lang)
    case 2: return tr(.galleryCatCoda, lang: lang)
    default: return ""
    }
  }

  /// Localizes C++ `WA2CgCard.category` (`0 = IC, 1 = CC/Coda, 2 = other`).
  public static func cgCategoryLabel(_ category: Int, lang: ResolvedLanguage? = nil) -> String {
    switch category {
    case 0: return tr(.galleryCatIc, lang: lang)
    case 1: return tr(.galleryCatCcCoda, lang: lang)
    default: return tr(.galleryCatOther, lang: lang)
    }
  }

  /// Short English month name for in-game calendar card when UI language is English.
  public static func englishMonthAbbrev(_ month: Int) -> String {
    let names = [
      "Jan", "Feb", "Mar", "Apr", "May", "Jun",
      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    guard month >= 1 && month <= 12 else { return "\(month)" }
    return names[month - 1]
  }

  private struct Entry {
    let zh: String
    let en: String
    let ja: String
    init(_ zh: String, _ en: String, _ ja: String) {
      self.zh = zh
      self.en = en
      self.ja = ja
    }
  }

  private static let table: [L10nKey: Entry] = [
    // Common
    .ok: Entry("好", "OK", "OK"),
    .cancel: Entry("取消", "Cancel", "キャンセル"),
    .close: Entry("关闭", "Close", "閉じる"),
    .back: Entry("返回", "Back", "戻る"),
    .retry: Entry("重试", "Retry", "再試行"),
    .delete: Entry("删除", "Delete", "削除"),
    .clear: Entry("清空", "Clear", "クリア"),
    .copy: Entry("复制", "Copy", "コピー"),
    .stop: Entry("停止", "Stop", "停止"),
    .custom: Entry("自定义", "Custom", "カスタム"),
    .defaultLabel: Entry("默认", "Default", "既定"),
    .alertTitle: Entry("提示", "Notice", "お知らせ"),
    .checking: Entry("检查中…", "Checking…", "確認中…"),
    .processing: Entry("处理中…", "Processing…", "処理中…"),
    .unknown: Entry("未知", "Unknown", "不明"),

    // App Language Selector
    .appLanguageTitle: Entry("界面语言", "App Language", "表示言語"),
    .langSystemDefault: Entry("跟随系统", "System Default", "システムに従う"),

    // Title & Preflight & GameFolder
    .titleSubtitle: Entry("白色相簿2 · v%@", "v%@", "ホワイトアルバム2 · v%@"),
    .titleAssetsBtn: Entry("资源", "Assets", "リソース"),
    .titleFeedbackBtn: Entry("反馈", "Feedback", "フィードバック"),
    .titleToPortrait: Entry("⟳ 竖屏", "⟳ Portrait", "⟳ 縦画面"),
    .titleToLandscape: Entry("⟳ 横屏", "⟳ Landscape", "⟳ 横画面"),
    .titleAssetsReady: Entry("资源就绪：%@", "Assets ready: %@", "リソース準備完了：%@"),
    .titleAssetsReadyFallback: Entry("已就绪", "Ready", "準備完了"),
    .titleAssetsMissing: Entry(
      "未找到游戏资源 — 点击进入「资源检查」导入游戏目录",
      "Game assets not found — tap to open Asset Setup",
      "ゲームデータが見つかりません — タップしてリソース確認を開く"),
    .titleContinue: Entry("继续", "Continue", "つづきから"),
    .titleIc: Entry("序章 IC", "Introductory (IC)", "序章 IC"),
    .titleCc: Entry("终章 CC", "Closing (CC)", "終章 CC"),
    .titleLoad: Entry("读档", "Load", "ロード"),
    .titleReplay: Entry("回想", "Scene Replay", "回想モード"),
    .titleCgGallery: Entry("CG 图鉴", "CG Gallery", "CG モード"),
    .titleBgmGallery: Entry("BGM 音乐", "BGM Gallery", "音楽モード"),
    .titleConfig: Entry("设置", "Config", "コンフィグ"),
    .titleAssetsCheck: Entry("资源检查", "Assets", "リソース確認"),
    .titleSyncSaves: Entry("同步存档", "Sync Saves", "セーブ同期"),
    .titleSyncLatest: Entry("最新 %@", "Latest %@", "最新 %@"),
    .titleSyncNoSaves: Entry("暂无存档", "No saves", "セーブなし"),
    .titleSyncDone: Entry("同步完成：%@", "Sync complete: %@", "同期完了：%@"),
    .titleSyncFailed: Entry("同步失败：%@", "Sync failed: %@", "同期失敗：%@"),
    .preflightTitle: Entry("资源检查", "Asset Setup", "リソース確認"),
    .preflightSubtitle: Entry(
      "WHITE ALBUM 2 PC 版数据（可选 CK-GAL 汉化） · v%@",
      "WHITE ALBUM 2 PC data (optional CK-GAL patch) · v%@",
      "WHITE ALBUM 2 PC版データ（CK-GAL パッチ任意） · v%@"),
    .preflightEnterTitle: Entry("进入标题", "Continue", "タイトルへ"),
    .preflightBackTitle: Entry("返回标题", "Back", "タイトルへ戻る"),
    .preflightGameFolderSection: Entry("游戏文件夹", "Game Folder", "ゲームフォルダ"),
    .preflightNotSet: Entry("未设置", "Not set", "未設定"),
    .preflightPickFolder: Entry("选择文件夹…", "Choose Folder…", "フォルダを選択…"),
    .preflightUseSandbox: Entry(
      "改用 文稿/wa2（忘记所选文件夹）",
      "Use Documents/wa2 (forget picked folder)",
      "Documents/wa2 を使用（選択解除）"),
    .preflightRescan: Entry("重新扫描", "Rescan", "再スキャン"),
    .preflightFolderHint: Entry(
      "也可以通过「文件」App 或 Finder 文件共享，把游戏目录内容复制到 本机/WA2Port/wa2/。",
      "You can also copy the game files into On My iPhone/WA2Port/wa2/ via the Files app or Finder.",
      "「ファイル」アプリや Finder 経由で このiPhone内/WA2Port/wa2/ にゲームデータをコピーすることもできます。"),
    .preflightMissingRequired: Entry(
      "缺少必需文件：%@",
      "Missing required file: %@",
      "必須ファイルが不足しています：%@"),
    .preflightArchivesSection: Entry("归档", "Archives", "アーカイブ"),
    .preflightScriptsLabel: Entry("剧本", "Scripts", "スクリプト"),
    .preflightScriptJpOk: Entry("日文 ✓", "JP ✓", "日本語 ✓"),
    .preflightScriptJpMissing: Entry("日文 ✗", "JP ✗", "日本語 ✗"),
    .preflightScriptCnOk: Entry("中文 ✓", "CN ✓", "中国語 ✓"),
    .preflightScriptCnMissing: Entry("中文 ✗", "CN ✗", "中国語 ✗"),
    .preflightAiPackSection: Entry("离线 AI 解析包", "Offline AI Pack", "オフライン AI パック"),
    .preflightRecheck: Entry("重新检查", "Recheck", "再確認"),
    .preflightPickFailed: Entry(
      "选择文件夹失败：%@",
      "Failed to select folder: %@",
      "フォルダの選択に失敗しました：%@"),
    .folderPickedLabel: Entry("已选择的文件夹", "Selected Folder", "選択済みフォルダ"),
    .folderSandboxLabel: Entry("文稿 (Documents/wa2)", "Documents/wa2", "書類 (Documents/wa2)"),
    .pakMissing: Entry("缺失", "Missing", "未検出"),
    .pakOptionalMissing: Entry("未找到（可选）", "Not found (optional)", "未検出（任意）"),
    .pakDetailFormat: Entry(
      "%@ · %ld 项 · %@%@",
      "%@ · %ld items · %@%@",
      "%@ · %ld 件 · %@%@"),
    .pakIcFound: Entry("已找到 %d 个归档", "Found %d archives", "%d 件のアーカイブを検出"),
    .pakDescScriptJp: Entry("日文剧本", "Japanese script", "日本語スクリプト"),
    .pakDescScriptCn: Entry("CK-GAL 中文剧本", "CK-GAL Chinese script", "CK-GAL 中国語スクリプト"),
    .pakDescBak: Entry("背景", "Backgrounds", "背景"),
    .pakDescGrp: Entry("CG / 系统图", "CG & System", "CG・システム画像"),
    .pakDescChar: Entry("立绘", "Sprites", "立ち絵"),
    .pakDescBgm: Entry("音乐", "BGM", "BGM"),
    .pakDescSe: Entry("音效", "SFX", "効果音"),
    .pakDescFont: Entry("字库", "Fonts", "フォント"),
    .pakDescVoice: Entry("语音", "Voices", "ボイス"),
    .pakDescMovies: Entry("片头/片尾动画", "OP/ED Movies", "OP/ED ムービー"),
    .pakDescIc: Entry("序章资源", "IC assets", "序章リソース"),

    // AppModel Headers & Alerts
    .headerConfig: Entry("设置", "Config", "コンフィグ"),
    .headerLoad: Entry("读档", "Load", "ロード"),
    .headerSave: Entry("存档", "Save", "セーブ"),
    .alertFolderAccessFailed: Entry(
      "无法访问所选文件夹，请重新选择。",
      "Unable to access the selected folder. Please choose again.",
      "選択したフォルダにアクセスできません。再度選択してください。"),
    .alertFolderInvalid: Entry(
      "所选文件夹中未找到 script.pak 或 ck-gal.pak。请选择 WHITE ALBUM 2 的安装目录。",
      "Neither script.pak nor ck-gal.pak was found in the selected folder. Please select the WHITE ALBUM 2 directory.",
      "選択したフォルダに script.pak または ck-gal.pak が見つかりません。WHITE ALBUM 2 のフォルダを選択してください。"),
    .alertGameDataInvalid: Entry(
      "游戏数据无效，请先在资源检查页选择游戏文件夹。",
      "Game data is invalid. Please select the game folder in Asset Setup first.",
      "ゲームデータが無効です。先にリソース確認画面でゲームフォルダを選択してください。"),
    .alertStartSceneFailed: Entry(
      "无法开始场景 %@。请检查 script.pak / ck-gal.pak。",
      "Failed to start scene %@. Please check script.pak / ck-gal.pak.",
      "シーン %@ を開始できません。script.pak / ck-gal.pak を確認してください。"),
    .alertSaveMissing: Entry(
      "存档不存在或已损坏。",
      "Save data is missing or corrupted.",
      "セーブデータが存在しないか破損しています。"),
    .alertSaveIncompatible: Entry(
      "读取存档失败（存档可能来自不兼容的版本）。",
      "Failed to load save (it may be from an incompatible version).",
      "セーブデータの読み込みに失敗しました（非互換バージョンの可能性があります）。"),
    .alertReplayFailed: Entry(
      "无法启动回想 #%d。",
      "Failed to launch Scene Replay #%d.",
      "回想 #%d を開始できません。"),
    .aiPackStatusInstalled: Entry(
      "%@ · %@ · %ld 条解析 · %ld 场景 · %@",
      "%@ · %@ · %ld entries · %ld scenes · %@",
      "%@ · %@ · %ld 件 · %ld シーン · %@"),
    .aiPackStatusReadError: Entry(
      "离线包无法读取：%@",
      "Unable to read offline pack: %@",
      "オフラインパックを読み込めません：%@"),
    .aiPackStatusNotInstalled: Entry(
      "未安装（可选）。可在「设置 → ✨ AI 学习」中一键下载，或将 wa2-ai-pack-v1.wa2ai 放入 文稿/ai_pack/",
      "Not installed (optional). Download in Config → ✨ AI Learning, or place wa2-ai-pack-v1.wa2ai in Documents/ai_pack/.",
      "未インストール（任意）。「コンフィグ → ✨ AI 学習」からダウンロードするか、Documents/ai_pack/ に wa2-ai-pack-v1.wa2ai を配置してください。"
    ),

    // Save / Load
    .slotAuto: Entry("自动", "AUTO", "オート"),
    .slotQuick: Entry("快速", "QUICK", "クイック"),
    .saveConfirmOverwriteTitle: Entry("覆盖此存档？", "Overwrite this save?", "このセーブデータを上書きしますか？"),
    .saveConfirmOverwriteAction: Entry("覆盖", "Overwrite", "上書き"),
    .saveConfirmDeleteTitle: Entry(
      "删除此存档？此操作无法撤销。",
      "Delete this save? This cannot be undone.",
      "このセーブデータを削除しますか？元に戻せません。"),
    .saveEmptyBadge: Entry("空", "Empty", "空き"),
    .saveNoThumb: Entry("无缩略图", "No preview", "画像なし"),
    .saveTapToSave: Entry("点击存档", "Tap to save", "タップしてセーブ"),
    .saveEmptyRow: Entry("— 空 —", "— Empty —", "— 空き —"),
    .saveUnlock: Entry("解锁", "Unlock", "ロック解除"),
    .saveLock: Entry("锁定", "Lock", "ロック"),

    // Galleries
    .cgGalleryTitle: Entry("CG 鉴赏", "CG Gallery", "CG モード"),
    .galleryShowAll: Entry("显示全部", "Show all", "すべて表示"),
    .galleryChapterPicker: Entry("章节", "Chapter", "チャプター"),
    .galleryAll: Entry("全部", "All", "すべて"),
    .galleryCatIc: Entry("IC 序章", "IC", "IC 序章"),
    .galleryCatCcCoda: Entry("CC 终章·Coda", "CC / Coda", "CC 終章・Coda"),
    .galleryCatCc: Entry("CC 终章", "CC", "CC 終章"),
    .galleryCatCoda: Entry("Coda", "Coda", "Coda"),
    .galleryCatOther: Entry("其他", "Other", "その他"),
    .bgmGalleryTitle: Entry("BGM 鉴赏", "BGM Gallery", "音楽モード"),
    .bgmPagePicker: Entry("分页", "Page", "ページ"),
    .bgmPage1: Entry("第 1 页 · IC", "Page 1 · IC", "Page 1 · IC"),
    .bgmPage2: Entry("第 2 页 · CC / Coda", "Page 2 · CC / Coda", "Page 2 · CC / Coda"),
    .bgmMissingTrack: Entry(
      "BGM.PAK 中缺少该曲目",
      "Track missing from BGM.PAK",
      "BGM.PAK にこの曲が見つかりません"),
    .replayGalleryTitle: Entry("场景回想", "Scene Replay", "回想モード"),
    .replayLocked: Entry("未解锁", "Locked", "未解放"),

    // Config Screen
    .cfgTabAll: Entry("全部", "All", "すべて"),
    .cfgTabTextDisplay: Entry("文字与显示", "Text & Display", "テキストと表示"),
    .cfgTabAudio: Entry("音频", "Audio", "オーディオ"),
    .cfgTabAi: Entry("✨ AI 学习", "✨ AI Learning", "✨ AI 学習"),
    .cfgTabCloudSync: Entry("☁️ 云端同步", "☁️ Cloud Sync", "☁️ クラウド同期"),
    .cfgTabAbout: Entry("关于与反馈", "About & Feedback", "概要とフィードバック"),
    .cfgCardTextReading: Entry("📖 文字与阅读", "📖 Text & Reading", "📖 テキストと表示"),
    .cfgTextSpeed: Entry("文字速度：%@", "Text speed: %@", "文字速度：%@"),
    .cfgTextSpeedInstant: Entry("瞬间", "Instant", "瞬間"),
    .cfgTextSpeedRate: Entry("%d 字/秒", "%d chars/s", "%d 文字/秒"),
    .cfgAutoDelay: Entry("自动速度：%@ 秒", "Auto delay: %@ s", "オート待機：%@ 秒"),
    .cfgSkipUnread: Entry("跳过未读文本", "Skip unread text", "未読テキストもスキップ"),
    .cfgScriptLang: Entry("剧本语言", "Script Language", "テキスト言語"),
    .scriptLangBoth: Entry("中/日双语", "CN + JP", "中日併記"),
    .scriptLangCn: Entry("中文", "Chinese", "中国語"),
    .scriptLangJp: Entry("日本語", "Japanese", "日本語"),
    .cfgFurigana: Entry("假名注音", "Furigana", "ふりがな"),
    .furiganaAll: Entry("全部", "All", "すべて"),
    .furiganaTap: Entry("点按", "Tap", "タップ"),
    .furiganaOff: Entry("关", "Off", "オフ"),
    .cfgFuriganaDesc: Entry(
      "在日文台词的汉字上方显示平假名注音（点按模式：点击汉字显示读音）",
      "Show hiragana readings above kanji in Japanese lines (Tap: tap kanji to reveal)",
      "日本語セリフの漢字にふりがなを表示（タップ：漢字をタップして表示）"),
    .cfgWindowMode: Entry("窗口模式", "Window Mode", "ウィンドウモード"),
    .windowModeAdv: Entry("ADV 对话框", "ADV Box", "ADV 枠"),
    .windowModeNovel: Entry("NOVEL 全屏", "NOVEL Full", "NOVEL 全画面"),
    .cfgCardFontSize: Entry("🔤 字号与实时预览", "🔤 Font Size & Preview", "🔤 文字サイズとプレビュー"),
    .cfgFontScaleValue: Entry("字号比例：%d%%%@", "Font scale: %d%%%@", "文字サイズ：%d%%%@"),
    .scaleSmall: Entry("小", "Small", "小"),
    .scaleStandard: Entry("标准", "Default", "標準"),
    .scaleMedium: Entry("中", "Medium", "中"),
    .scaleLarge: Entry("大", "Large", "大"),
    .scaleXLarge: Entry("超大", "XL", "特大"),
    .previewLandscapeTitle: Entry(
      "实时预览（横屏 ADV 对话框比例）",
      "Live Preview (Landscape ADV Box)",
      "リアルタイムプレビュー（横画面 ADV 枠比率）"),
    .previewLandscapeMeta: Entry(
      "%d%%%@ · %d行 × ≤%d字/行 · 窗口不透明度 %d%% · 窗口高度 %d%%",
      "%d%%%@ · %d lines × ≤%d chars · Opacity %d%% · Height %d%%",
      "%d%%%@ · %d行 × ≤%d字/行 · 不透明度 %d%% · 枠高さ %d%%"),
    .previewPortraitTitle: Entry(
      "实时预览 · 竖屏阅读面板实际大小 1:1",
      "Live Preview · Portrait Deck 1:1 Scale",
      "リアルタイムプレビュー · 縦画面デッキ 1:1"),
    .previewPortraitMeta: Entry(
      "%d%%%@ · %d行 × ≤%d字/行 · %@ · 不透明度 %d%%",
      "%d%%%@ · %d lines × ≤%d chars · %@ · Opacity %d%%",
      "%d%%%@ · %d行 × ≤%d字/行 · %@ · 不透明度 %d%%"),
    .previewLayoutTwoCol: Entry("双栏", "2-column", "2列"),
    .previewLayoutStacked: Entry("中日上下排", "Stacked", "上下併記"),
    .previewLayoutSingle: Entry("单语", "Single", "単一言語"),
    .cfgCardWindowOrientation: Entry("🪟 窗口与方向", "🪟 Window & Orientation", "🪟 ウィンドウと画面方向"),
    .cfgWindowOpacity: Entry("对话框不透明度 %d%%", "Window opacity %d%%", "ウィンドウ不透明度 %d%%"),
    .opacityClear: Entry("清晰", "Clear", "くっきり"),
    .opacityOriginal: Entry("原作", "Classic", "原作風"),
    .opacityTranslucent: Entry("通透", "Light", "透過"),
    .cfgOrientation: Entry("屏幕方向", "Orientation", "画面の向き"),
    .orientPortrait: Entry("竖屏", "Portrait", "縦"),
    .orientLandscape: Entry("横屏", "Landscape", "横"),
    .orientAuto: Entry("自动", "Auto", "自動"),
    .cfgOrientationHint: Entry(
      "竖屏（默认）：舞台保持 16:9 不裁剪，台词显示在下方阅读面板。",
      "Portrait (default): keeps the 16:9 stage uncropped with text in the reading deck below.",
      "縦画面（標準）：16:9 の画面を切らずに表示し、下部のパネルにテキストを表示します。"),
    .cfgGalleryShowAll: Entry(
      "图鉴显示未解锁内容（剧透）",
      "Show locked gallery items (spoilers)",
      "未解放のギャラリーも表示（ネタバレ注意）"),
    .cfgCardAudio: Entry("🔊 音频音量", "🔊 Audio Volume", "🔊 音量設定"),
    .audioBgm: Entry("背景音乐", "BGM", "BGM"),
    .audioSe: Entry("音效", "SFX", "効果音"),
    .audioVoice: Entry("语音", "Voice", "ボイス"),
    .cfgCardAiInGame: Entry(
      "✨ 游戏内 AI 交互与智能预解析", "✨ In-Game AI & Smart Prefetch", "✨ ゲーム内 AI と先読み解析"),
    .cfgTapToAnalyze: Entry("✨ 点词解析", "✨ Tap-to-Analyze", "✨ タップ解説"),
    .cfgTapToAnalyzeDesc: Entry(
      "开启后点击 ADV 日文单字可直接打开该词所在意群的 AI 解读。",
      "Tap any Japanese word in ADV mode to jump straight to its AI breakdown.",
      "有効にすると ADV モードの日本語をタップして AI 解説を開けます。"),
    .cfgPrefetchTitle: Entry(
      "⚡ 智能预解析（学习突发期 10 句内后台预取）",
      "⚡ Smart Prefetch (next 10 unread lines)",
      "⚡ スマート先読み（直後 10 行を事前解析）"),
    .cfgPrefetchDesc: Entry(
      "手动打开 AI 后的 10 句未读台词内自动后台预取（离线包已覆盖的台词不消耗在线配额）。本次会话预取 %d 句 · 命中 %d 次。",
      "Prefetches up to 10 unread lines after opening AI (offline-pack lines use zero API quota). Prefetched: %d · Hits: %d.",
      "AI 解説を開いた後、未読 10 行をバックグラウンドで先読みします（オフラインパック収録行は API 消費なし）。先読み %d 件 · ヒット %d 回。"),
    .cfgCardFeedback: Entry("✉️ Agent 反馈", "✉️ Agent Feedback", "✉️ Agent フィードバック"),
    .cfgFeedbackSubtitle: Entry(
      "反馈给 Vibe Coding Agent",
      "Send feedback to Vibe Coding Agent",
      "Vibe Coding Agent へフィードバック"),
    .cfgFeedbackEmailNotSet: Entry("未配置邮箱", "Email not configured", "メールアドレス未設定"),
    .cfgFeedbackEmailInvalid: Entry("✗ 邮箱无效", "✗ Invalid email", "✗ 無効なメールアドレス"),
    .cfgFeedbackComposeBtn: Entry("撰写反馈", "Compose", "作成"),

    // About
    .aboutSectionTitle: Entry("ℹ️ 关于", "ℹ️ About", "ℹ️ アプリ情報"),
    .aboutCurrentVersion: Entry("当前版本：v%@", "Current version: v%@", "現在のバージョン：v%@"),

    // Agent Feedback Dialog
    .fbDialogTitle: Entry("Agent 反馈", "Agent Feedback", "Agent フィードバック"),
    .fbPrefixHint: Entry(
      "邮件主题自动附带 wa2port: [v%@] 前缀；邮箱仅保存在本机。",
      "Subject automatically includes wa2port: [v%@]; email is stored locally only.",
      "件名に wa2port: [v%@] が自動付与されます。メールアドレスは端末内のみに保存されます。"),
    .fbEmailLabel: Entry("Agent 反馈邮箱", "Agent Feedback Email", "Agent フィードバック先メール"),
    .fbEmailEmptyHint: Entry(
      "仅保存在设备本地（默认留空，示例：%@）",
      "Stored locally only (empty by default, e.g. %@)",
      "端末内のみに保存されます（初期値は空欄、例：%@）"),
    .fbEmailSavedHint: Entry("✓ 已保存在本机：%@", "✓ Saved locally: %@", "✓ 端末に保存済み：%@"),
    .fbErrEmailEmpty: Entry(
      "请先填写 Agent 反馈邮箱",
      "Please configure the Agent feedback email",
      "Agent フィードバック先メールアドレスを入力してください"),
    .fbErrEmailInvalid: Entry("邮箱格式无效", "Invalid email address", "メールアドレスの形式が無効です"),
    .fbTitleLabel: Entry("标题", "Title", "タイトル"),
    .fbTitlePlaceholder: Entry(
      "一句话概括问题或新需求（留空则取描述首行）",
      "One-line summary (defaults to first line of description)",
      "問題や要望を一行で要約（空欄の場合は説明の1行目を使用）"),
    .fbDescLabel: Entry("问题描述", "Description", "詳細"),
    .fbDescPlaceholder: Entry(
      "复现步骤、排版异常，或希望 Agent 自动开发的新功能…",
      "Steps to reproduce, layout issues, or new feature ideas…",
      "再現手順、表示の不具合、追加してほしい機能など…"),
    .fbAddImage: Entry("添加图片", "Add Image", "画像を追加"),
    .fbChangeImage: Entry("更换图片", "Change Image", "画像を変更"),
    .fbPickImageFile: Entry("从文件选图…", "From Files…", "ファイルから選択…"),
    .fbRemoveImage: Entry("移除图片", "Remove", "画像を削除"),
    .fbIncludeContext: Entry("附带当前游戏场景信息", "Include current game context", "現在のゲームシーン情報を添付"),
    .fbIncludeRecentLogs: Entry(
      "附带最近约 10 分钟诊断日志",
      "Attach recent ~10 min diagnostic logs",
      "直近約10分間の診断ログを添付"),
    .fbIncludeRecentLogsHint: Entry(
      "日志仅暂存于内存，日常不写入磁盘；发送时会自动脱敏密钥与令牌。",
      "Logs stay in memory with zero routine disk writes; keys and tokens are automatically redacted.",
      "ログはメモリ内にのみ保持され通常時はディスクに書き込まれません。キーやトークンは自動的にマスクされます。"),
    .fbGmailShareHint: Entry(
      "已复制接收邮箱，请在分享面板中选择 Gmail，粘贴收件人并确认主题。",
      "Recipient email copied — select Gmail in the share sheet, paste To:, and confirm Subject.",
      "送信先メールアドレスをコピーしました。共有シートで Gmail を選び、宛先に貼り付けて件名を確認してください。"),
    .fbGmailPreShareNote: Entry(
      "未配置系统邮箱时将通过分享面板发送，点击发送后会自动复制接收邮箱，请在 Gmail 中粘贴收件人。",
      "Without Apple Mail configured, feedback opens via the share sheet and copies the recipient email for you to paste into Gmail.",
      "標準メール未設定のため共有シートから送信します。送信時に送信先メールアドレスをコピーしますので、Gmail の宛先に貼り付けてください。"),
    .fbSentSuccess: Entry("反馈已发送。", "Feedback sent.", "フィードバックを送信しました。"),
    .fbSavedDraft: Entry("反馈已保存为草稿。", "Feedback saved as draft.", "フィードバックを下書きに保存しました。"),
    .fbSendFailed: Entry(
      "邮件发送失败，请重试。",
      "Failed to send email. Please try again.",
      "メールの送信に失敗しました。もう一度お試しください。"),
    .fbNoMailApp: Entry(
      "未能打开邮件应用，请安装 Gmail 或配置系统邮箱。",
      "Could not open an email app. Please install Gmail or configure Apple Mail.",
      "メールアプリを開けませんでした。Gmail をインストールするか、標準メールを設定してください。"),
    .fbReplayTag: Entry("回想", "Replay", "回想"),
    .fbSubjectPreview: Entry("邮件主题：%@", "Subject: %@", "件名：%@"),
    .fbSendWithImage: Entry("发送反馈（含图片）", "Send Feedback (with image)", "フィードバックを送信（画像付き）"),
    .fbSend: Entry("发送反馈给 Agent", "Send Feedback", "フィードバックを送信"),
    .fbCopyMail: Entry("复制邮件到剪贴板", "Copy to Clipboard", "クリップボードにコピー"),
    .fbErrReadImage: Entry("无法读取所选图片", "Cannot read selected image", "選択した画像を読み込めません"),
    .fbErrEmptyDraft: Entry(
      "请先输入标题或问题描述", "Please enter a title or description", "タイトルまたは詳細を入力してください"),
    .fbErrMailto: Entry("无法生成邮件链接", "Invalid mailto URI", "メールリンクを生成できませんでした"),
    .fbOpenedMailWithImage: Entry(
      "已打开系统邮件客户端（图片已复制到剪贴板，可在邮件正文中粘贴）",
      "Opened Mail app (image copied to clipboard — paste it into the email body)",
      "メールアプリを開きました（画像はクリップボードにコピー済みです。本文に貼り付けてください）"),
    .fbOpenedMail: Entry(
      "已唤起邮件客户端发送至 %@",
      "Opened Mail app addressed to %@",
      "%@ 宛てにメールアプリを開きました"),
    .fbCopiedFallback: Entry(
      "系统未配置邮件客户端，已将完整反馈邮件复制到剪贴板",
      "No Mail app configured; copied the full feedback email to clipboard",
      "メールアプリが未設定のため、フィードバック本文をクリップボードにコピーしました"),
    .fbCopiedSimulatorFallback: Entry(
      "当前设备未配置邮件客户端，已将完整反馈邮件复制到剪贴板",
      "No Mail app available on this device; copied the full feedback email to clipboard",
      "この端末にメールアプリがないため、フィードバック本文をクリップボードにコピーしました"),
    .fbCopiedSuccess: Entry(
      "已复制完整反馈邮件（收件人、主题与正文）到剪贴板",
      "Copied full feedback email (recipient, subject, and body) to clipboard",
      "フィードバックメール（宛先・件名・本文）をクリップボードにコピーしました"),

    // In-Game Overlays, HUD, Session, Movie
    .backlogTitle: Entry("回想记录", "Backlog", "バックログ"),
    .backlogLatest: Entry("最新", "Latest", "最新へ"),
    .backlogLatestBtn: Entry("↓ 最新", "↓ Latest", "↓ 最新へ"),
    .backlogCloseBtn: Entry("✕ 关闭", "✕ Close", "✕ 閉じる"),
    .backlogPlayVoice: Entry("播放语音", "Play voice", "ボイス再生"),
    .gameMenuTitle: Entry("菜单", "Menu", "メニュー"),
    .gameMenuConfirmTitleMsg: Entry(
      "返回标题画面？（已自动存档）",
      "Return to title screen? (Progress auto-saved)",
      "タイトル画面に戻りますか？（オートセーブ済み）"),
    .gameMenuReturnTitle: Entry("返回标题", "Title Screen", "タイトルへ"),
    .gameMenuFontScale: Entry("字号 %@", "Text %@", "文字 %@"),
    .gameMenuHideWindow: Entry("👁 隐藏窗口", "👁 Hide UI", "👁 枠を隠す"),
    .gameMenuTapAnalyzeOn: Entry("✨ 点词：开", "✨ Tap-AI: ON", "✨ タップ解説：ON"),
    .gameMenuTapAnalyzeOff: Entry("✨ 点词：关", "✨ Tap-AI: OFF", "✨ タップ解説：OFF"),
    .gameMenuQuickLoad: Entry("快读", "Quick Load", "Q.ロード"),
    .gameMenuSave: Entry("保存", "Save", "セーブ"),
    .gameMenuLoad: Entry("读取", "Load", "ロード"),
    .gameMenuBacklog: Entry("回想", "Backlog", "バックログ"),
    .gameMenuConfig: Entry("设置", "Config", "コンフィグ"),
    .gameMenuExitReplay: Entry("结束回想", "Exit Replay", "回想を終了"),
    .gameMenuResume: Entry("继续游戏", "Resume", "ゲームに戻る"),
    .endCardText: Entry("— 完 —", "— Fin —", "— 完 —"),
    .quickBarExitShort: Entry("退出", "Exit", "終了"),
    .quickBarExitReplay: Entry("结束回想", "Exit Replay", "回想終了"),
    .rimAiLabel: Entry("AI解读", "AI", "AI解説"),
    .rimAiShortLabel: Entry("解读", "AI", "解説"),
    .rimVoiceLabel: Entry("重听", "Voice", "音声"),
    .toastTapAnalyzeOff: Entry("已关闭点词解析", "Tap-to-analyze turned off", "タップ解説をオフにしました"),
    .chipTapAnalyze: Entry("✨ 点词", "✨ Tap-AI", "✨ タップ解説"),
    .chipTapAnalyzeA11y: Entry("关闭点词解析", "Turn off tap-to-analyze", "タップ解説をオフにする"),
    .toastUndoAction: Entry("撤销", "Undo", "元に戻す"),
    .toastSkipStoppedUnread: Entry(
      "已停在未读台词（再次点击 SKIP 可跳过未读）",
      "Stopped at unread line (tap SKIP again to skip unread)",
      "未読行で停止しました（もう一度 SKIP で未読もスキップ）"),
    .toastNoLineToAnalyze: Entry("当前没有可解析的台词", "No dialogue line to analyze", "解説できるセリフがありません"),
    .toastNoJapaneseText: Entry("这一行没有日文", "No Japanese text on this line", "この行に日本語テキストがありません"),
    .toastSaveDisabledReplay: Entry(
      "回想模式下无法存档", "Saving is disabled in Replay mode", "回想モードではセーブできません"),
    .toastSlotLocked: Entry("该存档已锁定", "This save slot is locked", "このセーブスロットはロックされています"),
    .toastCannotSaveNow: Entry("当前无法存档", "Cannot save right now", "現在はセーブできません"),
    .toastSaveFailed: Entry("存档失败", "Save failed", "セーブに失敗しました"),
    .toastLoaded: Entry("已读取存档", "Save loaded", "ロードしました"),
    .toastLoadDisabledReplay: Entry(
      "回想模式下无法读档", "Loading is disabled in Replay mode", "回想モードではロードできません"),
    .toastSaveUnreadable: Entry("存档损坏", "Save data is corrupted", "セーブデータが破損しています"),
    .toastLoadUndone: Entry("已撤销读档", "Load undone", "ロードを取り消しました"),
    .toastNothingToUndo: Entry("无法撤销", "Nothing to undo", "取り消せません"),
    .toastQuickSlotLocked: Entry("快速存档已锁定", "Quick save slot is locked", "クイックセーブはロックされています"),
    .toastQuickSaved: Entry("已快速存档", "Quick saved", "クイックセーブしました"),
    .toastQuickSaveUndone: Entry("已撤销快速存档", "Quick save undone", "クイックセーブを取り消しました"),
    .toastNoQuickSave: Entry("没有快速存档", "No quick save found", "クイックセーブがありません"),
    .toastQuickLoaded: Entry("已快速读档", "Quick loaded", "クイックロードしました"),
    .toastLoadFailed: Entry("读档失败", "Load failed", "ロードに失敗しました"),
    .movieSkipBtn: Entry("跳过", "Skip", "スキップ"),
    .movieTapAgainToSkip: Entry("再次点击跳过", "Tap again to skip", "もう一度タップしてスキップ"),
    .movieCannotPlay: Entry("无法播放动画 %@", "Unable to play movie %@", "ムービー %@ を再生できません"),
    .movieRawPakHint: Entry(
      "检测到原版 WMV3/WMAv2 动画归档（%@），但未能打开解码器。可使用 ffmpeg 转换为 MP4 后放入游戏目录或 Documents/wa2assets/movies：\n`%@`",
      "Detected original WMV3/WMAv2 archive (%@), but the decoder could not open it. Convert to MP4 with ffmpeg and place it in the game folder or Documents/wa2assets/movies:\n`%@`",
      "元の WMV3/WMAv2 アーカイブ（%@）を検出しましたがデコーダを開けませんでした。ffmpeg で MP4 に変換し、ゲームフォルダまたは Documents/wa2assets/movies に配置してください：\n`%@`"
    ),
    .movieMissingHint: Entry(
      "未找到动画文件。可将原版 %@0.pak 或转换后的 %@.mp4 放入游戏文件夹（根目录、IC/、movies/ 或 Documents/wa2assets/movies/）。",
      "Movie file not found. Place the original %@0.pak or converted %@.mp4 in the game folder (root, IC/, movies/, or Documents/wa2assets/movies/).",
      "ムービーファイルが見つかりません。元の %@0.pak または変換済み %@.mp4 をゲームフォルダ（ルート、IC/、movies/、または Documents/wa2assets/movies/）に配置してください。"
    ),
    .movieCopiedFfmpeg: Entry("已复制转换命令", "Copied ffmpeg command", "ffmpeg コマンドをコピー済み"),
    .movieCopyFfmpeg: Entry("复制 ffmpeg 转换命令", "Copy ffmpeg command", "ffmpeg コマンドをコピー"),
    .movieSkipMovieBtn: Entry("跳过动画", "Skip Movie", "ムービーをスキップ"),

    // Cloud Sync
    .syncTitle: Entry("☁️ 云端同步", "☁️ Cloud Sync", "☁️ クラウド同期"),
    .syncSignOutConfirmTitle: Entry(
      "退出 Google Drive 同步？本地存档不会被删除。",
      "Sign out of Google Drive Sync? Local saves will not be deleted.",
      "Google Drive 同期からサインアウトしますか？ローカルセーブは削除されません。"),
    .syncSignOutAction: Entry("退出登录", "Sign Out", "サインアウト"),
    .syncBadgeSyncing: Entry("同步中…", "Syncing…", "同期中…"),
    .syncBadgeConnected: Entry("已连接", "Connected", "接続済み"),
    .syncBadgeDisconnected: Entry("未连接", "Not connected", "未接続"),
    .syncSignedOutDesc: Entry(
      "使用 Google Drive 在 iOS 与 Android 设备间双向同步全部存档、存档锁与系统已读进度（WA2Port Sync）。冲突时自动按时间保留较新存档，无法自动判断时弹窗二选一。",
      "Sync all saves, save locks, and read progress between iOS and Android via Google Drive (WA2Port Sync). Newer saves win automatically, with a two-choice dialog when manual resolution is needed.",
      "Google Drive（WA2Port Sync）で iOS と Android 間のセーブデータ、ロック状態、既読進行を双方向同期します。競合時は新しい方が優先され、自動判定できない場合は選択ダイアログが表示されます。"
    ),
    .syncSigningIn: Entry("正在登录 Google…", "Signing in to Google…", "Google にサインイン中…"),
    .syncConnectBtn: Entry(
      "连接 Google Drive 登录", "Sign in with Google Drive", "Google Drive にサインイン"),
    .syncSignOutShort: Entry("退出", "Sign Out", "サインアウト"),
    .syncSyncNow: Entry("立即同步", "Sync Now", "今すぐ同期"),
    .syncLastSynced: Entry("上次同步：%@", "Last synced: %@", "前回同期：%@"),
    .syncNotYetSynced: Entry("尚未同步", "Not synced yet", "未同期"),
    .syncResultPrefix: Entry("结果：%@", "Result: %@", "結果：%@"),
    .syncAutoSyncTitle: Entry("自动同步", "Auto-Sync", "自動同期"),
    .syncAutoSyncDesc: Entry(
      "启动、切回前台以及保存/自动存档后自动后台防抖同步。",
      "Automatically syncs in the background on launch, resume, and after saving.",
      "起動時、復帰時、セーブ/オートセーブ後に自動でバックグラウンド同期します。"),
    .syncAdvancedToggle: Entry(
      "高级设置（自定义 OAuth Client ID）",
      "Advanced (Custom OAuth Client ID)",
      "詳細設定（カスタム OAuth Client ID）"),
    .syncClientIdHint: Entry(
      "iOS OAuth Client ID（留空或重置将使用内置默认凭证）",
      "iOS OAuth Client ID (leave blank or reset to use built-in default)",
      "iOS OAuth Client ID（空欄またはリセットで既定値を使用）"),
    .syncRedirectUri: Entry("回调 URI：%@", "Redirect URI: %@", "リダイレクト URI：%@"),
    .syncResetDefault: Entry("恢复默认", "Reset Default", "既定に戻す"),
    .syncConflictTitle: Entry("存档冲突解决", "Save Conflict", "セーブデータの競合"),
    .syncLocalCardTitle: Entry("📱 本地存档", "📱 Local Save", "📱 ローカル"),
    .syncCloudCardTitle: Entry("☁️ 云端存档", "☁️ Cloud Save", "☁️ クラウド"),
    .syncLockedBadge: Entry("🔒 已锁定", "🔒 Locked", "🔒 ロック済み"),
    .syncSceneLabel: Entry("场景：%@", "Scene: %@", "シーン：%@"),
    .syncLocalDeleted: Entry("本地已删除此存档", "Deleted locally", "ローカルで削除済み"),
    .syncCloudDeleted: Entry("云端已删除此存档", "Deleted in cloud", "クラウドで削除済み"),
    .syncKeepLocal: Entry("保留本地", "Keep Local", "ローカルを保持"),
    .syncUseCloud: Entry("使用云端", "Use Cloud", "クラウドを使用"),
    .syncKeepAllLocal: Entry("全部保留本地", "Keep All Local", "すべてローカルを保持"),
    .syncUseAllCloud: Entry("全部使用云端", "Use All Cloud", "すべてクラウドを使用"),
    .syncHandleLater: Entry("稍后处理", "Later", "あとで処理"),
    .syncTimeUnknown: Entry("时间未知", "Unknown time", "日時不明"),
    .syncFileTime: Entry("文件时间", "file time", "ファイル日時"),
    .syncCloudTime: Entry("云端时间", "cloud time", "クラウド日時"),
    .syncReasonTimestampTie: Entry(
      "本地与云端存档时间接近（相差不足 5 秒），无法自动判断哪份更新。",
      "Local and cloud timestamps are within 5 seconds of each other.",
      "ローカルとクラウドの保存時刻が5秒以内のため、自動判定できません。"),
    .syncReasonMissingTimestamp: Entry(
      "存档缺少有效时间戳，无法自动判断先后顺序。",
      "Save file is missing a valid timestamp to determine which is newer.",
      "有効なタイムスタンプがないため、新旧を自動判定できません。"),
    .syncReasonLockedLocal: Entry(
      "本地该存档已锁定 🔒，云端有更新或删除操作，请手动确认。",
      "This local save is locked 🔒 while the cloud copy was updated or deleted.",
      "ローカルのセーブはロック中 🔒 です。クラウド側の変更を手動で確認してください。"),
    .syncReasonModifyVsDelete: Entry(
      "一端已修改而另一端已删除，请选择保留本地状态或采用云端状态。",
      "Modified on one side and deleted on the other. Choose which state to keep.",
      "片方で変更され、もう片方で削除されています。保持する状態を選択してください。"),
    .syncReasonUnparseableSystem: Entry(
      "系统数据格式无法自动合并，请选择保留本地或使用云端。",
      "System data could not be merged automatically. Choose local or cloud.",
      "システムデータを自動マージできませんでした。ローカルまたはクラウドを選択してください。"),
    .syncSlotSystemData: Entry("系统数据", "System Data", "システムデータ"),
    .syncSlotLocks: Entry("存档锁定状态", "Save Locks", "ロック状態"),
    .syncSlotAuto: Entry("自动存档", "Auto Save", "オートセーブ"),
    .syncSlotQuick: Entry("快速存档", "Quick Save", "クイックセーブ"),
    .syncSlotNumbered: Entry("存档 %02d", "Slot %02d", "スロット %02d"),
    .syncSummaryUploaded: Entry("上传 %d", "Uploaded %d", "アップロード %d"),
    .syncSummaryDownloaded: Entry("下载 %d", "Downloaded %d", "ダウンロード %d"),
    .syncSummaryAutoResolved: Entry("自动按时间解决 %d", "Auto-resolved %d", "自動解決 %d"),
    .syncSummaryMergedSystem: Entry("已合并系统数据", "Merged system data", "システムデータ統合済み"),
    .syncSummaryDeleted: Entry("同步删除 %d", "Deleted %d", "削除同期 %d"),
    .syncSummaryConflicts: Entry("待处理冲突 %d", "%d conflicts", "未解決の競合 %d"),
    .syncSummaryUpToDate: Entry("已是最新", "Up to date", "最新です"),
    .syncLocalSystemPreview: Entry(
      "本地系统数据（%d 字节）", "Local system data (%d bytes)", "ローカルシステムデータ（%d バイト）"),
    .syncCloudSystemPreview: Entry(
      "云端系统数据（%d 字节）", "Cloud system data (%d bytes)", "クラウドシステムデータ（%d バイト）"),
    .syncErrNotSignedIn: Entry(
      "未连接 Google Drive。", "Not signed in to Google Drive.", "Google Drive に未接続です。"),
    .syncErrMissingClientId: Entry(
      "请先填写 Google iOS OAuth Client ID。", "Please enter a Google iOS OAuth Client ID.",
      "Google iOS OAuth Client ID を入力してください。"),
    .syncErrUnauthorized: Entry(
      "Google Drive 授权已过期或已撤销，请重新登录。",
      "Google Drive authorization expired or was revoked. Please sign in again.",
      "Google Drive の認証が期限切れまたは取り消されました。再度サインインしてください。"),
    .syncErrCancelled: Entry(
      "已取消 Google 登录。", "Google sign-in cancelled.", "Google サインインをキャンセルしました。"),
    .syncErrHttp: Entry(
      "Google Drive 错误 (%d): %@", "Google Drive error (%d): %@", "Google Drive エラー (%d): %@"),
    .syncErrBadResponse: Entry(
      "Google Drive 返回异常：%@", "Invalid Google Drive response: %@", "Google Drive の応答エラー：%@"),
    .syncErrIo: Entry("本地文件错误：%@", "Local file error: %@", "ローカルファイルエラー：%@"),
    .syncProviderLabel: Entry("同步方式", "Sync Provider", "同期プロバイダ"),
    .syncWebDavDesc: Entry(
      "通过标准 WebDAV 服务器（兼容 Cloudflare R2、Nextcloud、坚果云等）在 iOS 与 Android 间双向同步存档、存档锁与系统已读进度（WA2Port Sync）。冲突时自动按时间保留较新存档，无法自动判断时弹窗二选一。",
      "Sync saves, save locks, and read progress between iOS and Android via a WebDAV server (WA2Port Sync; compatible with Cloudflare R2, Nextcloud, etc.). Newer saves win automatically, with a two-choice dialog when manual resolution is needed.",
      "標準 WebDAV サーバー（Cloudflare R2、Nextcloud など対応）経由で iOS と Android 間のセーブデータ、ロック状態、既読進行を双方向同期します（WA2Port Sync）。競合時は新しい方が優先され、自動判定できない場合は選択ダイアログが表示されます。"
    ),
    .syncWebDavServerUrlLabel: Entry("服务器地址", "Server URL", "サーバー URL"),
    .syncWebDavUsernameLabel: Entry("用户名", "Username", "ユーザー名"),
    .syncWebDavUsernamePlaceholder: Entry("输入用户名", "Enter username", "ユーザー名を入力"),
    .syncWebDavPasswordLabel: Entry("密码", "Password", "パスワード"),
    .syncWebDavPasswordPlaceholder: Entry(
      "输入密码或应用专用密码", "Enter password or app password", "パスワードまたはアプリパスワード"),
    .syncWebDavPasswordSavedPlaceholder: Entry(
      "已保存密码（留空保持不变）", "Password saved (leave blank to keep)", "パスワード保存済み（空欄で維持）"),
    .syncWebDavTestConnectBtn: Entry("测试并连接", "Test & Connect", "接続テストして保存"),
    .syncWebDavTesting: Entry("正在测试连接…", "Testing connection…", "接続テスト中…"),
    .syncWebDavDisconnectShort: Entry("断开", "Disconnect", "切断"),
    .syncWebDavDisconnectConfirmTitle: Entry(
      "断开 WebDAV 同步？已保存的密码将被清除，本地存档不会被删除。",
      "Disconnect WebDAV Sync? The saved password will be cleared; local saves will not be deleted.",
      "WebDAV 同期を切断しますか？保存済みパスワードは消去されますが、ローカルセーブは削除されません。"),
    .syncWebDavDisconnectAction: Entry("断开连接", "Disconnect", "切断する"),
    .syncWebDavEditConfigToggle: Entry("修改服务器配置", "Edit Server Settings", "サーバー設定を編集"),
    .syncWebDavErrInvalidUrl: Entry(
      "WebDAV 服务器地址无效，请输入 http:// 或 https:// 开头的完整地址。",
      "Invalid WebDAV server URL. Enter a full URL starting with http:// or https://.",
      "WebDAV サーバー URL が無効です。http:// または https:// で始まる完全な URL を入力してください。"),
    .syncWebDavErrNotConfigured: Entry(
      "未连接 WebDAV 服务器。", "WebDAV is not connected.", "WebDAV に未接続です。"),
    .syncWebDavErrUnauthorized: Entry(
      "WebDAV 认证失败 (%d)，请检查用户名、密码或目录权限。",
      "WebDAV authentication failed (%d). Check your username, password, or permissions.",
      "WebDAV 認証に失敗しました (%d)。ユーザー名・パスワード・権限を確認してください。"),
    .syncWebDavErrNotFound: Entry(
      "WebDAV 路径不存在：%@", "WebDAV path not found: %@", "WebDAV パスが見つかりません：%@"),
    .syncWebDavErrHttp: Entry(
      "WebDAV 错误 (%d)：%@", "WebDAV error (%d): %@", "WebDAV エラー (%d)：%@"),
    .syncWebDavErrBadResponse: Entry(
      "WebDAV 响应异常：%@", "Invalid WebDAV response: %@", "WebDAV の応答エラー：%@"),
    .syncWebDavErrNetwork: Entry(
      "WebDAV 网络错误：%@", "WebDAV network error: %@", "WebDAV ネットワークエラー：%@"),

    // AI Module
    .regPolite: Entry("丁宁体", "Polite", "丁寧体"),
    .regPlain: Entry("常体", "Plain", "常体"),
    .regCasual: Entry("随意", "Casual", "カジュアル"),
    .regRough: Entry("粗野", "Rough", "乱暴"),
    .regHonorific: Entry("尊敬语", "Honorific", "尊敬語"),
    .regHumble: Entry("谦让语", "Humble", "謙譲語"),
    .regDialect: Entry("方言", "Dialect", "方言"),
    .regLiterary: Entry("书面语", "Literary", "文語"),
    .posNoun: Entry("名词", "Noun", "名詞"),
    .posPronoun: Entry("代词", "Pronoun", "代名詞"),
    .posVerb: Entry("动词", "Verb", "動詞"),
    .posIAdj: Entry("い形容词", "i-Adj", "い形容詞"),
    .posNaAdj: Entry("な形容词", "na-Adj", "な形容詞"),
    .posAdverb: Entry("副词", "Adverb", "副詞"),
    .posParticle: Entry("助词", "Particle", "助詞"),
    .posAuxiliary: Entry("助动词", "Auxiliary", "助動詞"),
    .posConjunction: Entry("接续词", "Conjunction", "接続詞"),
    .posInterjection: Entry("感叹词", "Interjection", "感動詞"),
    .posPrefix: Entry("接头辞", "Prefix", "接頭辞"),
    .posSuffix: Entry("接尾辞", "Suffix", "接尾辞"),
    .posCounter: Entry("量词", "Counter", "助数詞"),
    .posExpression: Entry("惯用句", "Expression", "表現"),
    .posOnomatopoeia: Entry("拟声拟态", "Onomatopoeia", "オノマトペ"),
    .posProperNoun: Entry("专有名词", "Proper Noun", "固有名詞"),
    .personaKazusa: Entry("冬马和纱", "Kazusa", "冬馬かずさ"),
    .personaSetsuna: Entry("小木曾雪菜", "Setsuna", "小木曽雪菜"),
    .aiSampleSceneHint: Entry(
      "WHITE ALBUM 2 · 示例", "WHITE ALBUM 2 · Sample", "WHITE ALBUM 2 · サンプル"),
    .aiSrcCache: Entry("💾 缓存", "💾 Cache", "💾 キャッシュ"),
    .aiSrcOffline: Entry("📦 离线包", "📦 Offline Pack", "📦 オフライン"),
    .aiSrcOnline: Entry("✨ 在线", "✨ Online", "✨ オンライン"),
    .aiPackRegenerateNotice: Entry(
      "当前为离线解读包模式；配置 API Key 后可在线重新生成",
      "Using offline pack; configure an API Key to regenerate online",
      "オフラインパックで表示中。オンライン再生成には API Key の設定が必要です"),
    .aiPackFollowUpNotice: Entry(
      "离线解读包不含实时对话模型；配置 API Key 后可继续追问",
      "Offline pack does not include live Q&A; configure an API Key to ask follow-up questions",
      "オフラインパックでは追質問できません。API Key を設定してください"),
    .aiFollowUpNeedsOnline: Entry(
      "追问需要在线 AI：请在设置中配置 API Key 或自定义服务器。",
      "Follow-up Q&A requires online AI: configure an API Key or custom server in Config.",
      "追質問にはオンライン AI が必要です。コンフィグで API Key またはカスタムサーバーを設定してください。"),
    .aiNotConfiguredSuffix: Entry(
      "：可下载 📦 全剧本离线 AI 解读包，或在设置中填写 API Key / 自定义服务器。",
      ": Download the 📦 Offline AI Pack or configure an API Key / custom server in Config.",
      "：📦 オフライン AI パックをダウンロードするか、コンフィグで API Key を設定してください。"),
    .aiErrEmptyModel: Entry("未设置模型", "Model is empty", "モデルが未設定です"),
    .aiErrEmptyBaseUrl: Entry("未填写服务器地址", "Base URL is empty", "サーバー URL が未入力です"),
    .aiErrEmptyVertexKey: Entry(
      "未填写 Vertex Express API Key", "Vertex Express API Key is empty",
      "Vertex Express API Key が未入力です"),
    .aiErrEmptyVertexProject: Entry(
      "未填写 Vertex 项目", "Vertex Project is empty", "Vertex プロジェクトが未入力です"),
    .aiErrEmptyAccessToken: Entry(
      "未填写 Access Token", "Access Token is empty", "Access Token が未入力です"),
    .aiErrEmptyServiceAccount: Entry(
      "未填写服务账号 JSON", "Service account JSON is empty", "サービスアカウント JSON が未入力です"),
    .aiErrEmptyGeminiKey: Entry(
      "未填写 Gemini API Key", "Gemini API Key is empty", "Gemini API Key が未入力です"),
    .aiErrNotConfigured: Entry("未配置 AI", "AI not configured", "AI が未設定です"),
    .aiErrInvalidSaJson: Entry(
      "服务账号 JSON 无效", "Invalid service account JSON", "サービスアカウント JSON が無効です"),
    .aiErrInvalidPrivateKey: Entry("私钥无效", "Invalid private key", "秘密鍵が無効です"),
    .aiErrJwtSignFailed: Entry("JWT 签名失败", "JWT signing failed", "JWT 署名に失敗しました"),
    .aiErrInvalidTokenUri: Entry("token_uri 无效", "Invalid token URI", "token_uri が無効です"),
    .aiErrTokenExchangeFailed: Entry(
      "获取 Access Token 失败", "Token exchange failed", "Access Token の取得に失敗しました"),
    .aiErrInvalidUrl: Entry("服务器地址无效", "Invalid URL", "URL が無効です"),
    .aiErrTimeout: Entry("请求超时", "Request timed out", "リクエストがタイムアウトしました"),
    .aiErrCancelled: Entry("已取消", "Cancelled", "キャンセルされました"),
    .aiErrNetwork: Entry("网络错误：%@", "Network error: %@", "ネットワークエラー：%@"),
    .aiErrNotJson: Entry("响应不是有效 JSON", "Response is not valid JSON", "応答が有効な JSON ではありません"),
    .aiErrEmptyResponse: Entry("模型无输出", "Empty model response", "モデルからの出力が空です"),
    .aiErrSafetyBlocked: Entry(
      "内容被安全策略拦截 (%@)", "Blocked by safety filter (%@)", "安全フィルタによりブロックされました (%@)"),
    .aiErrOutputNotObject: Entry(
      "模型输出不是 JSON 对象", "Model output is not a JSON object", "モデルの出力が JSON オブジェクトではありません"),
    .aiErrMissingTranslation: Entry(
      "模型输出缺少 translation 字段", "Model output missing translation field",
      "モデルの出力に translation フィールドがありません"),
    .aiTestTesting: Entry("测试中…", "Testing…", "テスト中…"),
    .aiTestSuccess: Entry(
      "连接成功 %@ · %d ms · %@", "Connected %@ · %d ms · %@", "接続成功 %@ · %d ms · %@"),
    .aiPackNotInstalled: Entry("未安装", "Not installed", "未インストール"),
    .aiPackSummaryFormat: Entry(
      "覆盖 %ld 幕 · %ld 句 · %.1f MB (%@)", "%ld scenes · %ld lines · %.1f MB (%@)",
      "%ld シーン · %ld 行 · %.1f MB (%@)"),
    .aiPackCorrupt: Entry("离线包损坏", "Corrupt pack", "パック破損"),
    .aiPackPartialFormat: Entry(
      "未安装 · 已保留 %.1f MB 断点续传缓存", "Not installed · %.1f MB resumable download cached",
      "未インストール · %.1f MB のレジュームキャッシュあり"),
    .aiPackEmpty: Entry("离线包为空", "Offline pack is empty", "オフラインパックが空です"),
    .aiPackInvalidHttp: Entry("无效的 HTTP 响应", "Invalid HTTP response", "無効な HTTP 応答です"),
    .aiPackReturnedHtml: Entry(
      "服务器返回了网页而不是离线包", "Server returned HTML instead of pack", "サーバーがパックではなく HTML を返しました"),
    .aiPackDownloadHttpErr: Entry(
      "下载离线包失败 (HTTP %d)", "Failed to download pack (HTTP %d)", "パックのダウンロードに失敗しました (HTTP %d)"),
    .aiPackDownloadIncomplete: Entry(
      "下载未完成，可重试断点续传 (%lld/%lld 字节)", "Download incomplete; retry to resume (%lld/%lld bytes)",
      "ダウンロード未完了です。再試行で再開できます (%lld/%lld バイト)"),
    .aiPackShaMismatch: Entry("SHA-256 校验失败", "SHA-256 checksum mismatch", "SHA-256 チェックサムが一致しません"),
    .aiPackInvalidDownloadUrl: Entry("离线包下载地址无效", "Invalid download URL", "ダウンロード URL が無効です"),
    .aiPackErrCannotOpen: Entry("无法打开离线包：%@", "Cannot open offline pack: %@", "オフラインパックを開けません：%@"),
    .aiPackErrFileTooSmall: Entry(
      "文件过小，不是离线解读包", "File too small to be an offline AI pack", "ファイルが小さすぎるためオフラインパックではありません"),
    .aiPackErrBadMagic: Entry(
      "不是有效的 WA2 离线解读包", "Invalid WA2 offline AI pack signature", "有効な WA2 オフラインパックではありません"),
    .aiPackErrUnsupportedVersion: Entry(
      "不支持的离线包格式版本：%@", "Unsupported offline pack format version: %@", "未対応のオフラインパック形式バージョン：%@"),
    .aiPackErrBadMetaLength: Entry(
      "离线包头损坏", "Corrupt offline pack header", "オフラインパックのヘッダーが破損しています"),
    .aiPackErrBadMetaJson: Entry(
      "离线包元数据损坏：%@", "Corrupt offline pack metadata: %@", "オフラインパックのメタデータが破損しています：%@"),
    .aiPackErrBadIndex: Entry("离线包索引损坏", "Corrupt offline pack index", "オフラインパックのインデックスが破損しています"),
    .aiPackErrBlockOutOfFile: Entry(
      "离线包数据块越界", "Offline pack data block out of bounds", "オフラインパックのデータブロックが範囲外です"),
    .aiPackCardTitle: Entry("📦 全剧本离线 AI 解读包", "📦 Offline AI Breakdown Pack", "📦 オフライン AI 解説パック"),
    .aiPackInstalledBadge: Entry("已安装", "Installed", "導入済み"),
    .aiPackDownloading: Entry("正在下载离线解读包…", "Downloading offline pack…", "オフラインパックをダウンロード中…"),
    .aiPackUpdating: Entry("正在更新离线解读包…", "Updating offline pack…", "オフラインパックを更新中…"),
    .aiPackCheckingUpdate: Entry(
      "正在检查离线包更新…", "Checking for pack updates…", "オフラインパックの更新を確認中…"),
    .aiPackUpdateAvailable: Entry(
      "发现新版离线解读包，可在线更新", "A newer offline pack is available", "新しいオフラインパックが利用可能です"),
    .aiPackUpdateAvailableSize: Entry(
      "发现新版离线解读包（%.1f MB），可在线更新",
      "Newer offline pack available (%.1f MB)",
      "新しいオフラインパックあり（%.1f MB）"),
    .aiPackUpToDate: Entry("离线解读包已是最新", "Offline pack is up to date", "オフラインパックは最新です"),
    .aiPackCheckFailed: Entry(
      "检查离线包更新失败，请检查网络连接",
      "Failed to check for pack updates. Please check your network.",
      "オフラインパックの更新確認に失敗しました。通信状況を確認してください。"),
    .aiPackStillUsingInstalled: Entry(
      "当前仍在使用已安装的离线解读包",
      "Still using the currently installed offline pack",
      "現在インストール済みのオフラインパックを引き続き使用しています"),
    .aiPackCheckUpdateBtn: Entry("检查更新", "Check for Updates", "更新を確認"),
    .aiPackUpdateBtn: Entry("⬇ 更新离线包", "⬇ Update Pack", "⬇ パックを更新"),
    .aiPackProgressFormat: Entry(
      "已下载 %.1f / %.1f MB (%d%%)", "Downloaded %.1f / %.1f MB (%d%%)",
      "ダウンロード済み %.1f / %.1f MB (%d%%)"),
    .aiPackProgressUnknownFormat: Entry("已下载 %.1f MB", "Downloaded %.1f MB", "ダウンロード済み %.1f MB"),
    .aiPackOfflineBenefit: Entry(
      "无需 API Key：✨ AI 解析、点词与原声跟读均可全程离线使用。",
      "No API Key needed: AI breakdowns, tap-to-analyze, and voice replay work fully offline.",
      "API Key 不要：AI 解説・タップ解説・ボイス再生を完全オフラインで利用できます。"),
    .aiPackDownloadIntro: Entry(
      "一键下载全剧本 AI 逐句精讲数据包（覆盖 187 幕 · 71,173 句，约 %lld MB），免 API Key 离线畅玩。",
      "Download the full-script AI breakdown pack (187 scenes · 71,173 lines, ~%lld MB) for offline use without an API Key.",
      "全シナリオ AI 解説パック（187 シーン・71,173 行、約 %lld MB）をダウンロードし、API Key なしでオフライン利用できます。"),
    .aiPackResumeHint: Entry(
      "已保留 %.1f MB 进度，点击继续将自动断点续传",
      "%.1f MB cached — tap Resume to continue downloading",
      "%.1f MB ダウンロード済み。タップで続きから再開します"),
    .aiPackCancelDownload: Entry("取消下载", "Cancel Download", "ダウンロード中止"),
    .aiPackDelete: Entry("删除离线包", "Delete Pack", "パックを削除"),
    .aiPackConfirmDelete: Entry("确认删除", "Confirm Delete", "削除を確定"),
    .aiPackResumeBtn: Entry("⬇ 继续下载离线解读包", "⬇ Resume Download", "⬇ ダウンロードを再開"),
    .aiPackDownloadBtn: Entry("⬇ 一键下载离线解读包", "⬇ Download Offline Pack", "⬇ オフラインパックをダウンロード"),
    .aiPackImportBtn: Entry("从文件导入 .wa2ai…", "Import .wa2ai…", ".wa2ai をインポート…"),
    .aiPackOfferTitle: Entry(
      "📦 下载全剧本离线 AI 解读包", "📦 Download Offline AI Pack", "📦 オフライン AI パックをダウンロード"),
    .aiPackOfferDesc: Entry(
      "覆盖 187 幕 · 71,173 句，下载完成后无需 API Key、无需联网即可自动展示本句的完整逐词精讲。（%lld MB）",
      "Covers 187 scenes · 71,173 lines (%lld MB). Works completely offline with no API Key.",
      "187 シーン・71,173 行収録（%lld MB）。API Key・通信不要で詳しい解説を表示します。"),
    .aiPackOfferResumeHint: Entry(
      "已保留 %.1f MB，点击继续将断点续传",
      "%.1f MB cached — tap Resume to continue",
      "%.1f MB 保存済み — 再開で続きからダウンロード"),
    .aiPackOfferResumeBtn: Entry("⬇ 继续下载离线包", "⬇ Resume Download", "⬇ ダウンロードを再開"),
    .aiPackOfferDownloadBtn: Entry("⬇ 一键下载全剧本离线包", "⬇ Download Offline Pack", "⬇ オフラインパックをダウンロード"),
    .aiPackOfferImportBtn: Entry("从文件导入…", "Import…", "インポート…"),
    .aiPullReady: Entry("松手即可关闭 AI 解读", "Release to dismiss", "離して閉じる"),
    .aiPulling: Entry("继续上拉以关闭 AI 解读…", "Keep pulling to dismiss…", "そのまま引っ張って閉じる…"),
    .aiPullHint: Entry("拉到底部继续拖动可关闭解读", "Pull past the bottom to close", "最下部からさらに引くと閉じます"),
    .aiSheetTitle: Entry("✨ AI 解读 · %@", "✨ AI Breakdown · %@", "✨ AI 解説 · %@"),
    .aiSampleBadge: Entry("示例", "Sample", "サンプル"),
    .aiPrevLine: Entry("◀ 上一句", "◀ Prev", "◀ 前の行"),
    .aiNextLine: Entry("下一句 ▶", "Next ▶", "次の行 ▶"),
    .aiRegenerate: Entry("↻ 重新生成", "↻ Regenerate", "↻ 再生成"),
    .aiSamplePreview: Entry("示例预览", "Sample", "サンプル"),
    .aiNarration: Entry("（旁白 / 内心独白）", "(Narration / Monologue)", "（ナレーション / 心の声）"),
    .aiOriginalVoice: Entry("原声", "Voice", "音声"),
    .aiAnalyzing: Entry("%@正在解析句子结构…", "%@ is analyzing the sentence…", "%@が文構造を解析中…"),
    .aiRegisterChip: Entry("语体 · %@", "Register · %@", "文体 · %@"),
    .aiToneChip: Entry("语气 · %@", "Tone · %@", "口調 · %@"),
    .aiTranslationLabel: Entry("AI 译", "AI Translation", "AI 訳"),
    .aiLiteralLabel: Entry("直译", "Literal", "直訳"),
    .aiOfficialCnLabel: Entry("官方汉化 (CK-GAL)", "CK-GAL Translation", "CK-GAL 翻訳"),
    .aiCompareNotePrefix: Entry("💬 对照说明：%@", "💬 Comparison note: %@", "💬 翻訳メモ：%@"),
    .aiChunksOverview: Entry("意群速览（点击定位）", "Chunks (tap to jump)", "フレーズ一覧（タップで移動）"),
    .aiChunksDetailTitle: Entry("意群详解", "Breakdown", "フレーズ詳細"),
    .aiTextbookFormPrefix: Entry("📘 课本标准：%@", "📘 Standard form: %@", "📘 標準形：%@"),
    .aiSpokenEvolutionPrefix: Entry("🔥 口语演变 · %@", "🔥 Spoken form · %@", "🔥 口語変化 · %@"),
    .aiNuancePrefix: Entry("语感：%@", "Nuance: %@", "ニュアンス：%@"),
    .aiFormalityA11y: Entry("正式度 %d/5", "Formality %d/5", "丁寧度 %d/5"),
    .aiVocabTitle: Entry("生词", "Vocabulary", "語彙"),
    .aiConjugationPrefix: Entry("活用：%@", "Conjugation: %@", "活用：%@"),
    .aiNotePrefix: Entry("注：%@", "Note: %@", "注：%@"),
    .aiGrammarTitle: Entry("语法", "Grammar", "文法"),
    .aiErrorCardTitle: Entry(
      "无法获取在线 AI 解读", "Unable to fetch online AI breakdown", "オンライン AI 解説を取得できません"),
    .aiQaTitle: Entry("追问 · %@", "Q&A · %@", "質問 · %@"),
    .aiQuickQ1: Entry("这句为什么用这个说法？", "Why is this phrasing used here?", "なぜこの表現が使われていますか？"),
    .aiQuickQ2: Entry("换成敬体怎么说？", "How would this sound in polite form?", "丁寧体にするとどうなりますか？"),
    .aiQuickQ3: Entry("再举一个例句", "Give another example sentence", "別の例文を挙げてください"),
    .aiQaPlaceholder: Entry("问问这句话…", "Ask a follow-up…", "この文について質問…"),
    .aiQaNeedsOnlineHint: Entry(
      "追问需要在线 AI：请在设置中填写 API Key 或自定义服务器。",
      "Follow-up Q&A requires online AI: configure an API Key or custom server in Config.",
      "追質問にはオンライン AI が必要です。コンフィグで API Key を設定してください。"),
    .aiThumbVoice: Entry("🔊 原声", "🔊 Voice", "🔊 音声"),
    .aiThumbRetry: Entry("↻ 重试", "↻ Retry", "↻ 再試行"),
    .aiOnlineTitle: Entry("✨ 在线 AI 服务", "✨ Online AI Service", "✨ オンライン AI"),
    .aiProviderLabel: Entry("服务", "Provider", "プロバイダ"),
    .aiProviderOpenAI: Entry("OpenAI 兼容", "OpenAI Compatible", "OpenAI 互換"),
    .aiModelPlaceholder: Entry("模型", "Model", "モデル"),
    .aiBaseUrlPlaceholder: Entry("自定义服务器地址 / 代理", "Custom Base URL / Proxy", "カスタム URL / プロキシ"),
    .aiAuthLabel: Entry("认证", "Auth", "認証"),
    .aiVertexSaJson: Entry("服务账号 JSON", "Service Account JSON", "サービスアカウント JSON"),
    .aiProjectPlaceholder: Entry("项目", "Project", "プロジェクト"),
    .aiLocationPlaceholder: Entry("区域", "Location", "リージョン"),
    .aiLocationPlaceholderWithHint: Entry(
      "区域 (global / us-central1)", "Location (global / us-central1)", "リージョン (global / us-central1)"
    ),
    .aiProxyAuthLabel: Entry("代理鉴权", "Proxy Auth", "プロキシ認証"),
    .aiExtraHeadersPlaceholder: Entry(
      "额外请求头 (Name: value, {apiKey})", "Extra headers (Name: value, {apiKey})",
      "追加ヘッダー (Name: value, {apiKey})"),
    .aiThinkingStepper: Entry("思考预算：%@", "Thinking budget: %@", "思考予算：%@"),
    .aiCacheToggle: Entry("缓存解读结果", "Cache breakdowns", "解説結果をキャッシュ"),
    .aiTestBtn: Entry("测试连接", "Test Connection", "接続テスト"),
    .aiSampleBtn: Entry("示例预览", "Sample Preview", "サンプル表示"),
    .aiPersonaCardTitle: Entry("🎭 家教人设与缓存", "🎭 Tutor Persona & Cache", "🎭 講師ペルソナとキャッシュ"),
    .aiPersonaLabel: Entry("人设", "Persona", "ペルソナ"),
    .aiPersonaNamePlaceholder: Entry("名字", "Name", "名前"),
    .aiPersonaSoulPlaceholder: Entry("人设提示词", "Persona prompt", "ペルソナ設定"),
    .aiClearCacheBtn: Entry("清空解读缓存 (%d)", "Clear Cache (%d)", "キャッシュを削除 (%d)"),
  ]
}
