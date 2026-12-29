import type { AiErrorCode, RegisterTag } from '../ai/ai-model.js';
import type { ConflictReason } from '../sync/cloud-sync-core.js';
import { resolvedLanguageFromLocale, resolveAppLanguage, type ResolvedLanguage } from './app-language.js';
import type { AppLanguage } from '../text/types.js';
import { Wa2StringsEn } from './strings-en.js';
import { Wa2StringsJa } from './strings-ja.js';
import { Wa2StringsZh } from './strings-zh.js';

/**
 * Complete single-language UI string contract for WA2Port (port of `Wa2Strings.kt`). Every UI
 * chrome string lives here so the compiler enforces 100% key parity across ZH / EN / JA.
 */
export interface Wa2Strings {
  readonly language: ResolvedLanguage;

  // ---- Common
  readonly commonOk: string;
  readonly commonCancel: string;
  readonly commonClose: string;
  readonly commonBack: string;
  readonly commonSave: string;
  readonly commonDelete: string;
  readonly commonClear: string;
  readonly commonRemove: string;
  readonly commonRetry: string;
  readonly commonAll: string;
  readonly commonOn: string;
  readonly commonOff: string;
  readonly commonLoading: string;
  readonly commonDefault: string;
  readonly commonCustom: string;
  readonly commonReset: string;
  readonly commonConfirm: string;
  readonly commonUse: string;
  readonly commonPause: string;
  readonly commonLocked: string;
  readonly commonAssetNotFound: string;
  readonly commonNarration: string;
  readonly commonNoLine: string;

  // ---- Language / Orientation / Script Language / Window / Scale / Opacity
  readonly langSystemDefault: string;
  readonly orientationPortrait: string;
  readonly orientationLandscape: string;
  readonly orientationAuto: string;
  readonly scriptLangBoth: string;
  readonly scriptLangCn: string;
  readonly scriptLangJp: string;
  readonly furiganaModeAll: string;
  readonly furiganaModeTap: string;
  readonly furiganaModeOff: string;
  readonly windowModeAdv: string;
  readonly windowModeNovel: string;
  readonly textScaleSmall: string;
  readonly textScaleNormal: string;
  readonly textScaleLarge: string;
  readonly textScaleXLarge: string;
  readonly textScaleXXLarge: string;
  readonly opacityPresetClear: string;
  readonly opacityPresetOriginal: string;
  readonly opacityPresetTranslucent: string;

  textScalePresetLabel(percent: number): string | null;

  // ---- TitleScreen
  titleSubtitle(version: string): string;
  readonly titleLandscapePill: string;
  readonly titlePortraitPill: string;
  /** Title hero: one-tap cloud save sync button (replaces the retired learning-record entry). */
  readonly titleSyncSaves: string;
  /** Sync button subtitle: newest local save time (already formatted, e.g. `12-03 17:20`). */
  titleSyncLatest(time: string): string;
  readonly titleSyncNoSaves: string;
  readonly titleSyncSyncing: string;
  /** Hint shown when the sync button is tapped before any provider is connected. */
  readonly titleSyncNeedSetup: string;
  titleSyncDone(summary: string): string;
  titleSyncFailed(error: string): string;
  titleAssetsReady(path: string): string;
  readonly titleAssetsMissing: string;
  readonly titleContinue: string;
  titleContinueSub(scene: string, relTime: string): string;
  readonly titleIc: string;
  readonly titleIcSub: string;
  readonly titleCc: string;
  readonly titleCcSub: string;
  readonly titleLoad: string;
  readonly titleSceneReplay: string;
  readonly titleCgGallery: string;
  readonly titleBgmGallery: string;
  readonly titleConfig: string;
  readonly titleAssets: string;

  // ---- ConfigScreen
  readonly configTitle: string;
  readonly configTabAll: string;
  readonly configTabTextDisplay: string;
  readonly configTabAudio: string;
  readonly configTabCloudSync: string;
  readonly configTabAi: string;
  readonly configTabUpdate: string;
  readonly configSectionText: string;
  readonly configTextSpeed: string;
  readonly configTextSpeedInstant: string;
  readonly configAutoDelay: string;
  readonly configFontPresets: string;
  readonly configFontSize: string;
  readonly configWindowOpacityPresets: string;
  readonly configWindowOpacity: string;
  readonly configSectionDisplay: string;
  readonly configAppLanguage: string;
  readonly configOrientation: string;
  readonly configOrientationHint: string;
  readonly configScriptLanguage: string;
  readonly configFurigana: string;
  readonly configFuriganaHint: string;
  readonly configWindowMode: string;
  readonly configSkip: string;
  readonly configSkipReadOnly: string;
  readonly configSkipAll: string;
  readonly configSectionVolume: string;
  readonly configVolumeBgm: string;
  readonly configVolumeSe: string;
  readonly configVolumeVoice: string;
  readonly configPreviewTitle: string;
  readonly configPreviewPortraitTitle: string;
  configPreviewCaptionLandscape(percent: number, preset: string | null, lines: number, capChars: number, windowPercent: number): string;
  configPreviewCaptionPortrait(percent: number, preset: string | null, layoutMode: string, capChars: number): string;
  readonly configPreviewLayoutTwoCol: string;
  readonly configPreviewLayoutStacked: string;
  readonly configPreviewLayoutSingle: string;

  // ---- SaveLoadScreen
  readonly saveTitle: string;
  readonly loadTitle: string;
  readonly saveBackToGame: string;
  readonly saveOverwrite: string;
  saveOverwriteConfirm(slot: string): string;
  saveDeleteConfirm(slot: string): string;
  readonly saveTagQuick: string;
  readonly saveTagAuto: string;
  readonly saveTagLocked: string;
  readonly saveTagJustSaved: string;
  readonly saveSlotEmpty: string;
  readonly saveStatusLockedSuffix: string;
  readonly timeJustNow: string;
  timeMinutesAgo(m: number): string;
  timeHoursAgo(h: number): string;
  timeDaysAgo(d: number): string;
  sceneLabelIc(scene: string): string;
  sceneLabelCc(scene: string): string;
  sceneLabelCoda(scene: string): string;

  // ---- AssetSetupScreen / AssetLocator / SafImporter
  readonly assetsTitle: string;
  assetsGuide(importPath: string): string;
  readonly assetsSectionSearch: string;
  readonly assetsLabelCustom: string;
  readonly assetsLabelAppStorage: string;
  readonly assetsLabelAdb: string;
  readonly assetsStatusInUse: string;
  readonly assetsStatusValid: string;
  readonly assetsStatusMissingPak: string;
  readonly assetsStatusNotFound: string;
  readonly assetsImportBtn: string;
  readonly assetsImportSub: string;
  readonly assetsResumeBtn: string;
  readonly assetsResumeSub: string;
  readonly assetsPauseSub: string;
  readonly assetsRescanBtn: string;
  readonly assetsSectionCustomPath: string;
  readonly importPhaseScanning: string;
  importPhaseCopying(done: number, total: number, doneGb: string, totalGb: string): string;
  importPhaseDone(files: number, totalGb: string): string;
  readonly importPhaseFailed: string;
  readonly importPhaseCancelled: string;
  importErrNotEnoughSpace(needGb: string, freeGb: string): string;
  readonly importPausedMsg: string;
  readonly importErrNoScriptPak: string;

  // ---- Galleries (CG / BGM / Scene Replay)
  readonly galleryShowAllOn: string;
  readonly galleryShowAllOff: string;
  readonly galleryShowAllShortOn: string;
  readonly galleryShowAllShortOff: string;
  readonly cgTitle: string;
  cgCountSummary(total: number, unlocked: number): string;
  readonly cgFilterAll: string;
  readonly cgFilterIc: string;
  readonly cgFilterCc: string;
  readonly cgCategoryOther: string;
  readonly cgLockedVariant: string;
  readonly cgViewerLockedShort: string;
  readonly cgViewerLockedTag: string;
  readonly bgmTitle: string;
  bgmCountSummary(unlocked: number, total: number, visible: number): string;
  bgmFilterAll(total: number): string;
  bgmFilterPage1(count: number): string;
  bgmFilterPage2(count: number): string;
  readonly bgmPage1Label: string;
  readonly bgmPage2Label: string;
  readonly bgmLockedTitle: string;
  readonly bgmLockedHint: string;
  readonly bgmLoopSeamless: string;
  readonly bgmLoopSingle: string;
  readonly bgmStatePaused: string;
  readonly bgmStatePlaying: string;
  readonly bgmStateStopped: string;
  readonly bgmDefaultSubtitle: string;
  readonly bgmPrev: string;
  readonly bgmPlay: string;
  readonly bgmResume: string;
  readonly bgmPause: string;
  readonly bgmStop: string;
  readonly bgmNext: string;
  readonly replayTitle: string;
  replayCountSummary(unlocked: number, total: number, visible: number): string;
  replayFilterAll(total: number): string;
  replayFilterIc(count: number): string;
  replayFilterCc(count: number): string;
  replayFilterCoda(count: number): string;
  readonly replayCategoryIc: string;
  readonly replayCategoryCc: string;
  readonly replayCategoryCoda: string;
  readonly replayLockedTitle: string;
  replayScriptFlag(script: string, flagId: number): string;

  // ---- In-Game (GameScreen / GameSession / Overlays / AdvPills / MessageWindow / Movie / AppViewModel)
  readonly advPillAi: string;
  readonly advPillAiShort: string;
  readonly advPillVoice: string;
  readonly quickBarExitReplay: string;
  readonly quickBarExitReplayShort: string;
  readonly gameTapAnalyzeBadge: string;
  readonly gameTapAnalyzeOffToast: string;
  readonly toastLangBilingual: string;
  readonly toastLangJapanese: string;
  readonly toastSaved: string;
  readonly toastSaveFailed: string;
  readonly toastLoaded: string;
  readonly toastLoadFailed: string;
  readonly toastPersonaSwitched: string;
  readonly toastUndoBtn: string;
  readonly toastLoadUndone: string;
  readonly toastNothingToUndo: string;
  readonly toastSaveDisabledReplay: string;
  readonly toastQuickSlotLocked: string;
  readonly toastQuickSaved: string;
  readonly toastQuickSaveUndone: string;
  readonly toastLoadDisabledReplay: string;
  readonly toastNoQuickSave: string;
  readonly toastQuickLoaded: string;
  readonly backlogTitle: string;
  readonly backlogLatestBtn: string;
  readonly menuHeader: string;
  readonly menuExitReplay: string;
  readonly menuReturnTitle: string;
  readonly menuReturnTitleConfirm: string;
  menuChipWindow(mode: string): string;
  menuChipFont(percent: number): string;
  readonly menuChipTapOn: string;
  readonly menuChipTapOff: string;
  readonly menuChipHideWindow: string;
  readonly menuSave: string;
  readonly menuLoad: string;
  readonly menuQuickLoad: string;
  readonly menuLog: string;
  readonly menuConfig: string;
  readonly menuResume: string;
  readonly movieTapAgainToSkip: string;
  readonly movieUnavailableTitle: string;
  movieUnavailableDetail(stem: string): string;
  movieStubUnavailable(stem: string): string;
  readonly vmLoading: string;
  readonly vmLoadingReplay: string;
  vmCannotStartScene(scene: string): string;
  vmCannotStartReplay(slot: number): string;
  vmStartFailed(detail: string): string;
  readonly vmSaveUnreadable: string;
  vmLoadFailed(detail: string): string;
  vmEngineError(detail: string): string;

  // ---- AI Settings / Breakdown / Offline Pack
  readonly aiSectionTitle: string;
  readonly aiProviderLabel: string;
  readonly aiCustomBaseUrlLabel: string;
  readonly aiCustomBaseUrlHelper: string;
  readonly aiApiVersionLabel: string;
  aiPastedVersionWins(v: string): string;
  readonly aiProxyAuthLabel: string;
  readonly aiProxyAuthHeader: string;
  readonly aiProxyAuthBearer: string;
  readonly aiProxyAuthQuery: string;
  readonly aiVertexProjectLabel: string;
  readonly aiVertexLocationLabel: string;
  readonly aiVertexLocationCustomLabel: string;
  readonly aiVertexAuthLabel: string;
  readonly aiVertexAuthSa: string;
  readonly aiVertexAuthToken: string;
  readonly aiVertexAuthExpress: string;
  readonly aiVertexTokenHelper: string;
  aiVertexBaseDefault(host: string): string;
  readonly aiVertexBaseProxyHint: string;
  aiEndpointPrefix(url: string): string;
  readonly aiModelLabel: string;
  readonly aiCustomModelLabel: string;
  readonly aiPersonaLabel: string;
  aiPersonaCustomChip(name: string): string;
  readonly aiCustomNameLabel: string;
  readonly aiCustomSoulLabel: string;
  readonly aiPersonaKazusaName: string;
  readonly aiPersonaSetsunaName: string;
  readonly aiPersonaKazusaDesc: string;
  readonly aiPersonaSetsunaDesc: string;
  readonly aiTapToAnalyzeLabel: string;
  readonly aiTapToAnalyzeOn: string;
  readonly aiCacheLabel: string;
  readonly aiPrefetchLabel: string;
  aiPrefetchHint(prefetched: number, hits: number): string;
  readonly aiTemperatureLabel: string;
  readonly aiThinkingLabel: string;
  readonly aiThinkingOff: string;
  readonly aiTimeoutLabel: string;
  readonly aiTestingBtn: string;
  readonly aiTestBtn: string;
  readonly aiClearCacheBtn: string;
  aiCacheStats(entries: number, kb: number): string;
  readonly aiPreviewBtn: string;
  readonly aiClearCacheConfirm: string;
  readonly aiSecretHide: string;
  readonly aiSaJsonLabel: string;
  readonly aiExtraHeadersToggle: string;
  readonly aiExtraHeadersFieldLabel: string;
  aiExtraHeadersValidCount(valid: number, total: number): string;

  aiBreakdownTitle(persona: string): string;
  readonly aiPrevLine: string;
  readonly aiNextLine: string;
  readonly aiVoiceBtn: string;
  readonly aiRegenerateBtn: string;
  readonly aiSampleBtn: string;
  aiAnalyzing(persona: string): string;
  aiRegisterTag(label: string): string;
  aiToneTag(tone: string): string;
  readonly aiSampleTag: string;
  readonly aiOfflinePackTag: string;
  readonly aiOfflineTag: string;
  readonly aiCachedTag: string;
  readonly aiChunksHeader: string;
  readonly aiTranslationLabel: string;
  readonly aiLiteralLabel: string;
  readonly aiOfficialCnLabel: string;
  readonly aiNoOfficialCn: string;
  readonly aiOfficialNoteLabel: string;
  readonly aiContextLabel: string;
  readonly aiNotConfiguredHint: string;
  readonly aiGoSettingsBtn: string;
  readonly aiOfflineSplitBtn: string;
  readonly aiFollowUpWaitLoading: string;
  readonly aiFollowUpLockedOffline: string;
  readonly aiSkeletonLoading: string;
  readonly aiChunkBreakdownHeader: string;
  aiVocabHeader(count: number): string;
  aiGrammarHeader(count: number): string;
  readonly aiTextbookLabel: string;
  aiSpokenEvoHeader(kind: string): string;
  readonly aiUnalignedWarning: string;
  readonly aiVocabLabel: string;
  readonly aiGrammarLabel: string;
  readonly aiFormalityCasual: string;
  readonly aiFormalityFormal: string;
  aiConjugationPrefix(v: string): string;
  aiNotesPrefix(v: string): string;
  aiGrammarSeenPrefix(surfaces: string): string;
  aiFollowUpHeader(persona: string): string;
  aiThinkingStatus(persona: string): string;
  aiFollowUpPlaceholder(persona: string): string;
  readonly aiSendBtn: string;
  readonly aiQuickQuestions: readonly string[];

  readonly aiNoJapaneseText: string;
  readonly aiSampleSceneHint: string;
  readonly aiPackRegenerateNotice: string;
  readonly aiPackFollowUpNotice: string;
  readonly aiFollowUpNeedConfig: string;
  readonly aiFollowUpOfflineUnsupported: string;
  readonly aiRequestTimedOut: string;
  aiRequestTimedOutAfter(sec: number): string;
  aiErrorText(code: AiErrorCode): string;
  readonly aiOfflineChunkRole: string;
  readonly aiOfflineChunkMeaning: string;
  readonly aiOfflineTranslationFallback: string;
  registerLabel(tag: RegisterTag): string;
  posLabel(pos: string): string;

  readonly packSettingsTitle: string;
  readonly packInstalled: string;
  packCoverage(scenes: number, lines: number, mb: string): string;
  readonly packInstalledHint: string;
  readonly packUpdateAvailable: string;
  packUpdateAvailableSize(mb: string): string;
  readonly packUpToDate: string;
  readonly packDownloading: string;
  readonly packChecking: string;
  packProgressKnown(doneMb: string, totalMb: string, pct: number): string;
  packProgressUnknown(doneMb: string): string;
  packResumableHint(mb: string): string;
  packStillUsingInstalled(coverage: string): string;
  readonly packNotInstalledDesc: string;
  packSizeLabel(mb: string): string;
  packPartialResumeHint(mb: string): string;
  readonly packUpdateBtn: string;
  readonly packCheckUpdateBtn: string;
  readonly packDeleteBtn: string;
  readonly packConfirmDeleteBtn: string;
  packFreeSpaceSub(mb: string): string;
  readonly packRetryBtn: string;
  readonly packResumeDownloadBtn: string;
  readonly packDownloadBtn: string;
  readonly packOfferTitle: string;
  readonly packOfferDesc: string;
  readonly packOfferBtn: string;

  // ---- Update & Agent Feedback
  readonly updateDialogTitle: string;
  updateCurrentVersion(v: string): string;
  readonly updateSendFeedbackBtn: string;
  readonly updatePillCheck: string;
  readonly updatePillChecking: string;
  readonly updatePillUpToDate: string;
  updatePillAvailable(v: string): string;
  updatePillDownloading(progress: string): string;
  updatePillInstall(v: string): string;
  readonly updateIdleHint: string;
  readonly updateCheckBtn: string;
  readonly updateCheckingHint: string;
  updateUpToDateMsg(v: string): string;
  updateLatestRelease(tag: string): string;
  readonly updateCheckAgainBtn: string;
  readonly updateOpenGithubBtn: string;
  updateNewVersion(v: string): string;
  readonly updateNoApk: string;
  readonly updateDownloadInstallBtn: string;
  readonly updateDownloadInstallNowBtn: string;
  readonly updateOpenBrowserBtn: string;
  readonly updateLaterBtn: string;
  updateDownloadingLine(v: string, progress: string): string;
  readonly updateCancelDownloadBtn: string;
  updateDownloadedMsg(v: string): string;
  readonly updateDownloadedHint: string;
  readonly updateReinstallBtn: string;
  readonly updateRedownloadBtn: string;
  readonly updateSectionTitle: string;
  readonly updateVersionRow: string;
  readonly updateCheckUpdateBtn: string;
  updatePublishedAt(date: string): string;
  readonly updatePreRelease: string;
  updateToastCheckFailed(detail: string): string;
  readonly updateToastUnknownApps: string;
  updateToastCannotOpenSettings(detail: string): string;
  updateErrCannotStartInstaller(detail: string): string;
  updateToastNoBrowser(url: string): string;
  updateToastCannotOpenUrl(url: string): string;
  readonly updateErrApkMissing: string;
  readonly updateErrApkCorrupt: string;
  updateErrApkWrongPackage(pkg: string): string;
  updateErrApkNotNewer(v1: string, c1: number, v2: string, c2: number): string;

  readonly feedbackSectionTitle: string;
  readonly feedbackEmailNotSet: string;
  readonly feedbackEmailInvalid: string;
  readonly feedbackRowLabel: string;
  readonly feedbackWriteBtn: string;
  readonly feedbackDialogTitle: string;
  feedbackDialogHint(v: string): string;
  readonly feedbackEmailFieldLabel: string;
  feedbackEmailHelperEmpty(placeholder: string): string;
  feedbackEmailHelperSaved(email: string): string;
  readonly feedbackTitleFieldLabel: string;
  readonly feedbackTitlePlaceholder: string;
  readonly feedbackDescFieldLabel: string;
  readonly feedbackDescPlaceholder: string;
  readonly feedbackAddImage: string;
  readonly feedbackChangeImage: string;
  readonly feedbackNoImagePicker: string;
  readonly feedbackSceneContextLabel: string;
  readonly feedbackIncludeLogsLabel: string;
  readonly feedbackIncludeLogsHint: string;
  readonly feedbackAttachOn: string;
  readonly feedbackAttachOff: string;
  readonly feedbackReplayTag: string;
  feedbackSubjectPreview(subject: string): string;
  readonly feedbackPreparingBtn: string;
  readonly feedbackSendWithImageBtn: string;
  readonly feedbackSendWithAttachmentsBtn: string;
  readonly feedbackSendBtn: string;
  readonly feedbackErrEnterContent: string;
  feedbackErrShareImage(detail: string): string;
  feedbackErrReadImage(detail: string): string;
  feedbackErrWriteLog(detail: string): string;
  readonly feedbackErrCreateCacheDir: string;
  readonly feedbackErrOpenImage: string;
  feedbackOpenedEmail(to: string): string;
  feedbackOpenedImageEmail(to: string): string;
  feedbackOpenedAttachmentsEmail(to: string): string;
  readonly feedbackNoEmailApp: string;
  feedbackCannotOpenEmail(detail: string): string;
  readonly feedbackShareChooserTitle: string;
  readonly feedbackOpenedShareSheet: string;
  readonly feedbackValidateEmpty: string;
  readonly feedbackValidateInvalid: string;

  // ---- Cloud Sync
  readonly syncSectionTitle: string;
  readonly syncProviderLabel: string;
  readonly syncConnected: string;
  readonly syncSyncing: string;
  syncLastSynced(time: string): string;
  readonly syncDirInfo: string;
  readonly syncSigningIn: string;
  readonly syncNotSignedIn: string;
  readonly syncSignInDesc: string;
  readonly syncCancelSignInBtn: string;
  readonly syncSignInBtn: string;
  readonly syncNoBrowserErr: string;
  readonly syncSyncingBtn: string;
  readonly syncSyncNowBtn: string;
  readonly syncSignOutBtn: string;
  readonly syncConfirmSignOutBtn: string;
  readonly syncWebDavConnected: string;
  readonly syncWebDavNotConnected: string;
  readonly syncWebDavTesting: string;
  readonly syncWebDavDesc: string;
  readonly syncWebDavDirInfo: string;
  readonly syncWebDavUrlLabel: string;
  readonly syncWebDavUsernameLabel: string;
  readonly syncWebDavPasswordLabel: string;
  readonly syncWebDavPasswordSavedHint: string;
  readonly syncWebDavConnectBtn: string;
  readonly syncWebDavTestSaveBtn: string;
  readonly syncWebDavTestingBtn: string;
  readonly syncWebDavDisconnectBtn: string;
  readonly syncWebDavConfirmDisconnectBtn: string;
  readonly syncWebDavSavedNotice: string;
  readonly syncWebDavCleartextWarn: string;
  readonly syncAutoLabel: string;
  readonly syncAutoDesc: string;
  readonly syncAdvancedToggle: string;
  readonly syncAdvancedDesc: string;
  readonly syncClientIdInvalidWarn: string;
  syncManifestSchemeWarn(scheme: string): string;
  readonly syncSaveConfigBtn: string;
  readonly syncSavedNotice: string;
  readonly syncResetNotice: string;
  readonly syncConflictTitle: string;
  readonly syncLocalSaveTitle: string;
  readonly syncCloudSaveTitle: string;
  readonly syncResolving: string;
  readonly syncKeepLocal: string;
  readonly syncKeepLocalUpload: string;
  readonly syncKeepLocalDeleteCloud: string;
  readonly syncUseCloud: string;
  readonly syncUseCloudDownload: string;
  readonly syncUseCloudDeleteLocal: string;
  syncKeepAllLocal(n: number): string;
  syncUseAllCloud(n: number): string;
  readonly syncHandleLater: string;
  readonly syncNewerTag: string;
  readonly syncDeletedOrEmpty: string;
  syncUnreliableTs(formatted: string): string;
  readonly syncNoTimestamp: string;
  syncSummaryConflicts(up: number, down: number, conflicts: number): string;
  readonly syncSummaryUpToDate: string;
  syncSummaryUploaded(n: number): string;
  syncSummaryDownloaded(n: number): string;
  syncSummaryDeleted(n: number): string;
  syncSummaryMerged(n: number): string;
  readonly syncPathSystem: string;
  readonly syncPathLocks: string;
  readonly syncPathAuto: string;
  readonly syncPathQuick: string;
  syncPathSlot(slot: number): string;
  syncConflictReason(reason: ConflictReason): string;
  readonly syncProgressStart: string;
  readonly syncProgressConnecting: string;
  readonly syncProgressConnectingWebDav: string;
  readonly syncProgressSystem: string;
  syncProgressSlot(i: number, total: number): string;
  readonly syncProgressLocks: string;
  syncSystemLocalSummary(bytes: number): string;
  syncSystemCloudSummary(bytes: number): string;
  syncErrSaveOAuth(detail: string): string;
  readonly syncErrMissingClientId: string;
  readonly syncErrSignInFailed: string;
  readonly syncErrNotSignedIn: string;
  readonly syncErrSessionExpired: string;
  readonly syncErrWebDavNotConfigured: string;
  readonly syncErrWebDavInvalidUrl: string;
  syncErrWebDavAuth(status: number): string;
  syncErrWebDavForbidden(status: number): string;
  syncErrWebDavTestFailed(detail: string): string;

  // ---- Core Network / Validation / Parsing Errors
  readonly errCheckUpdateFailed: string;
  readonly errDownloadFailed: string;
  readonly errPackQueryFailed: string;
  readonly errPackDownloadFailed: string;
  readonly errServerReturnedWebPageApk: string;
  readonly errServerReturnedWebPagePack: string;
  errCannotSaveFile(name: string): string;
  errCannotSavePack(name: string): string;
  errDownloadInterrupted(written: number, total: string, detail: string): string;
  errDownloadLarger(written: number, total: number): string;
  errDownloadTooLarge(mib: number): string;
  errIncompleteDownload(written: number, total: number): string;
  errIncompleteDownloadResumable(written: number, total: number): string;
  errSizeMismatch(actual: number, expected: number): string;
  readonly errNotValidApk: string;
  readonly errDownloadCorrupt: string;
  readonly errNotApkMissingManifest: string;
  errInvalidUrl(url: string): string;
  errRedirectMissingLocation(status: number): string;
  readonly errTooManyRedirects: string;
  errInvalidRedirect(loc: string): string;
  readonly errInsecureRedirectHttps: string;
  errInsecureRedirectScheme(proto: string): string;
  errUnsupportedScheme(proto: string): string;
  errUrlNoHost(url: string): string;
  errRateLimitedWithHint(status: number): string;
  errRateLimited(status: number): string;
  readonly errNoReleaseFound404: string;
  readonly errPackNotFound404: string;
  readonly errCancelled: string;
  errTimedOutMs(ms: number, where: string): string;
  errCleartextBlocked(where: string): string;
  errUnknownHost(where: string): string;
  errNetworkError(where: string, detail: string): string;
  errInvalidArg(where: string, detail: string): string;
  errStorageWrite(detail: string): string;
  readonly errResponseTooLarge: string;
  readonly errInvalidReleaseJson: string;
  readonly errNoReleaseFound: string;
  readonly errReleaseJsonNotObject: string;
  readonly errReleaseJsonNoTag: string;
  readonly errUrlMustStartHttp: string;
  readonly errUrlNoSpaces: string;
  readonly errUrlMissingHost: string;
  readonly errPackInvalidReleaseJson: string;
  errPackAssetMissing(name: string): string;
  errPackConnectionDropped(written: number, total: string): string;
  readonly errPackDownloadMissing: string;
  errPackSha256Mismatch(got: string, want: string): string;
  readonly errPackEmpty: string;
  readonly errPackCorruptFirstBlock: string;
  readonly errPackCorruptLastBlock: string;
  errPackInvalid(detail: string): string;
  readonly errPackTooSmall: string;
  readonly errPackBadMagic: string;
  errPackUnsupportedVersion(v: number): string;
  readonly errPackBadMeta: string;
  readonly errPackBadIndex: string;
  errPackBlockOutOfBounds(b: number): string;
  readonly errAiModelEmpty: string;
  readonly errAiMissingGeminiKey: string;
  /** v2 addition (iOS `openai-compatible` provider): base URL is required. */
  readonly errAiMissingOpenAiBaseUrl: string;
  readonly errAiMissingVertexExpressKey: string;
  readonly errAiMissingVertexProject: string;
  readonly errAiInvalidVertexLocation: string;
  readonly errAiMissingVertexToken: string;
  readonly errAiMissingVertexSaJson: string;
  readonly errAiCleartextWarning: string;
  readonly errSaNotValidJson: string;
  errSaWrongType(type: string): string;
  readonly errSaMissingEmail: string;
  readonly errSaMissingPrivateKey: string;
  readonly errSaNotPem: string;
  readonly errSaTokenUriNotHttps: string;
  readonly errPackBlockTooLarge: string;
  readonly errSaPkcs1NotSupported: string;
  readonly errSaBadBase64Pem: string;
  errSaCannotImportKey(detail: string): string;
  readonly errSaProxyHint: string;
  errSaTokenEndpointUnreachable(host: string, detail: string, hint: string): string;
  readonly errSaCheckClockHint: string;
  errSaTokenExchangeFailed(status: number, body: string, hint: string): string;
  readonly errSaTokenNonJson: string;
  readonly errSaTokenMissingAccessToken: string;
  errAiTimedOutMs(ms: number, where: string): string;
  errAiInvalidRequest(where: string, detail: string): string;
  errAiUnparseableContent(detail: string): string;
  readonly errAiTruncatedMaxTokens: string;
  errAiCannotAssemble(detail: string): string;
  readonly errAiEmptyQuestion: string;
  readonly errAiEmptyAnswer: string;
  readonly errAiEmptyModelOutput: string;
  errAiInvalidModelJson(detail: string): string;
  readonly errAiOutputNotObject: string;
  readonly errAiOutputMissingTranslation: string;
  errAiNonJsonBody(body: string): string;
  readonly errAiNoCandidates: string;
}

/** A language bundle as authored (interface default methods are mixed in by [withDefaults]). */
export type Wa2StringsBundle = Omit<Wa2Strings, 'textScalePresetLabel'>;

/** Adds the Kotlin interface default methods to a bundle. */
function withDefaults(b: Wa2StringsBundle): Wa2Strings {
  return {
    ...b,
    textScalePresetLabel(percent: number): string | null {
      switch (percent) {
        case 85:
          return b.textScaleSmall;
        case 100:
          return b.textScaleNormal;
        case 115:
          return b.textScaleLarge;
        case 130:
          return b.textScaleXLarge;
        case 145:
          return b.textScaleXXLarge;
        default:
          return null;
      }
    },
  };
}

const BUNDLES: Readonly<Record<ResolvedLanguage, Wa2Strings>> = {
  ZH: withDefaults(Wa2StringsZh),
  EN: withDefaults(Wa2StringsEn),
  JA: withDefaults(Wa2StringsJa),
};

/** `Wa2Strings.forLanguage`. */
export function stringsForLanguage(lang: ResolvedLanguage): Wa2Strings {
  return BUNDLES[lang];
}

function defaultSystemLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return 'en';
  }
}

/**
 * Global runtime holder for the active UI language (port of `Wa2I18n`): non-UI engine modules
 * resolve user-facing strings in the active language without threading context.
 */
export const Wa2I18n = {
  currentLanguage: resolvedLanguageFromLocale(defaultSystemLocale()) as ResolvedLanguage,

  /** Active localized string bundle. */
  get s(): Wa2Strings {
    return BUNDLES[Wa2I18n.currentLanguage];
  },

  /** Resolves [preference] against [systemLocale], updates [currentLanguage], and returns it. */
  applyPreference(preference: AppLanguage, systemLocale: string = defaultSystemLocale()): ResolvedLanguage {
    const r = resolveAppLanguage(preference, systemLocale);
    Wa2I18n.currentLanguage = r;
    return r;
  },

  /** Executes [block] with [language] active, restoring the previous language afterwards. */
  withLanguage<T>(language: ResolvedLanguage, block: () => T): T {
    const prev = Wa2I18n.currentLanguage;
    Wa2I18n.currentLanguage = language;
    try {
      return block();
    } finally {
      Wa2I18n.currentLanguage = prev;
    }
  },
};
