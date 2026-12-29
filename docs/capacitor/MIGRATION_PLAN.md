# WA2Port v2.0.0 Capacitor Migration Plan (Minimal Native + Web)

- **Target Version**: `2.0.0` (Android `versionCode = 200`, iOS `CURRENT_PROJECT_VERSION = 200`)
- **Integration Branch**: `feat/capacitor-v2` (branched from `main` @ `c4b8dc5`)
- **Platforms**: Android (Capacitor 8, `minSdk = 26`, `minWebViewVersion = 91`), iOS (Custom zero-CocoaPods Swift Capacitor Host, iOS `17.0+`), Web (Vite Static PWA deployed via `gh-pages`)
- **Semantic Engine Reference**: Android Kotlin `:core` (`core/src/main/kotlin/com/wa2port/core/`)
- **UI/UX Design Baseline**: Android Jetpack Compose UI (`app/src/main/java/com/wa2port/android/{ui,game,render}/`)

---

## Locked Architectural Decisions

1. **Pure TypeScript Engine (`packages/engine`)**: Direct semantic port of Android Kotlin `:core` (archive parsers, LSCR VM, 187-scene scenario store, bilingual text/font-map/furigana/deck layout, TGA/BMP/AMP image codecs, galleries, AI explainer/offline pack reader, cloud sync core, i18n, diagnostics). Zero DOM or Node runtime dependencies in `packages/engine`. Uses `fflate` for inflate/deflate and a small pure-TS RFC 1321 MD5 implementation. `AiPackTool.kt` is **not** ported (remains at commit `c4b8dc5` `core/src/main/kotlin/com/wa2port/core/ai/AiPackTool.kt`).
2. **Android Jetpack Compose UI as Design Baseline**: All 8 screens, adaptive layout modes, touch gestures, bottom sheets, dialogs, and visual tokens match the current Android Compose app (`Settings.kt:44-115` schema verbatim), while absorbing iOS additions (`openai-compatible` 3rd AI provider, local `.wa2ai` import via standard file picker, and live PAK preflight checklist). No title snow backdrop (Android `TitleScreen.kt:83` uses a dusk vertical gradient only).
3. **WebGL2 + Streaming WebAudio + TS ASF Demuxer + Decode-Only FFmpeg 7.0.2 WASM**:
   - **Stage Renderer**: WebGL2 `1280×720` premultiplied-alpha pipeline (premultiply in decode worker, upload `ArrayBufferView`), exact `StageComposer.kt` draw order (layers before CG), GPU AMP LUTs (`256`/`768`/`1280`-byte layouts), `0.25` softness mask transitions, `FB`/`F` brightness/flash, snow weather (`weather != null`), and YUV420p movie blitting (`<= 128 MB` textures; `<= 96 MB` active on iOS).
   - **Audio Engine**: All Ogg Vorbis decoded by WASM (`ios/Native/wa2_core/ogg_vorbis.{h,cc}` streaming `Open/Decode/Rewind`) inside an audio Worker (no `decodeAudioData` Vorbis probe path); RIFF WAV parsed in TS. Clips `> 10 s` (all BGM & long SE) stream through an `AudioWorklet` ring-buffer player per channel fed in Range chunks; short clips (`<= 10 s`) decode to `AudioBufferSourceNode` (`<= 32 MB` PCM LRU). Combined audio budget `<= 48 MB` (total media budget: textures `<= 128 MB` + audio `<= 48 MB`).
   - **Movie Decoder (`packages/movie-wasm`)**: Pure TypeScript ASF demuxer (handling all 32 actual `mv*.pak` files including single/multi-payload packets, compressed payloads `replicatedDataLength == 1`, and `3000 ms` preroll) fed via the unified **main-thread I/O proxy** + **decode-only** single-threaded non-SIMD FFmpeg 7.0.2 WASM (`libavcodec` + `libavutil` only; NO `libavformat`, NO `swscale`, NO `swresample`, NO `ASYNCIFY`, NO `SharedArrayBuffer`/COOP).
   - **Unified Main-Thread I/O Proxy (All Platforms)**: `ResourceSource` lives exclusively on the main thread (Android: `fetch(baseUrl + rel + '?start=<n>&end=<m>')` with no `Range:` header on the wire to avoid `AndroidStreamReaderURLLoader`'s `>2 GiB` `skip()`/`available()` bug; iOS: `fetch(baseUrl + rel, { headers: { Range } })` to `capacitor://localhost/_wa2_asset_/`; web: `File.slice`). Workers never fetch assets directly; they issue bounded `{ type: 'read', id, path, offset, length }` requests (`<= 4` in-flight per worker, `<= 8 MiB` each) and receive transferred `ArrayBuffer` replies. Native builds never register the PWA Service Worker, and Android `ServiceWorkerClient` returns `403` for `/_wa2_asset_/`.
4. **Minimal Native Plugin Surface**:
   - Standard/confined Capacitor plugins: `App`, `Filesystem` (jailed to app data root minus `vibe_ota`), `Console`. (`CapacitorHttp` fetch patching is **disabled** on Android and **removed** from `host-ios`.)
   - Custom `Wa2Native` plugin — **exact 15 methods (nothing else)**: `importGameFolder`, `getResourceRoot`, `listResources`, `setKeepAwake`, `setOrientation`, `setImmersive`, `authSession`, `secureGet`, `secureSet`, `secureRemove`, `legacyExport`, `markLegacyMigrated`, `httpRequest`, `downloadFile`, `cancelDownload`.
   - Custom `Wa2PortOta` plugin: ECDSA P-256 signed Web OTA updater (`VibeOtaKit` on iOS, `Wa2PortOtaPlugin` on Android) — **passive status line only** on both mobile platforms (no manual OTA check button).
   - Platform-specific plugins: Android-only `Wa2AndroidUpdater` (APK download/signature check/install for `wa2port-v*-release.apk`) & `Wa2Feedback` (Android email intent + logcat; iOS `VibeFeedbackKit` sheet + `OSLogStore`). **No manual update check on iOS.**
5. **Identity, Signing & OAuth Continuity**:
   - Android `applicationId = "com.wa2port.android"`, signing SHA-1 `F5:D0:CC:CF:DA:49:44:0B:BB:54:22:CB:88:0F:C8:C6:81:66:A6:54`.
   - iOS `PRODUCT_BUNDLE_IDENTIFIER = com.wa2port.ios`.
   - Preserve existing Google OAuth Client IDs:
     - Android: `304560912778-cnl01d27bu8jrunpdf5rjfuj3blh9v9a.apps.googleusercontent.com`
     - iOS: `304560912778-avj1tcj585kv0sv7o7f282o3mnvhudc2.apps.googleusercontent.com`
     - Web: Build-time `VITE_WA2_WEB_CLIENT_ID` (default `""`) + user-configurable setting (must belong to Cloud project `304560912778` for Drive `drive.file` parity; GIS access token kept **in memory only**).
6. **Web PWA Distribution (`packages/host-web`)**: Static Vite build with `base: '/wa2port/'`, shell-only Service Worker (auto-updates on next launch, no manual button, never caches PAKs), zero-copy game folder access (File System Access API / `<input webkitdirectory>`, **no OPFS copy of game data**), deployed via `scripts/deploy-gh-pages.mjs` (no `.github/workflows/`).

---

## (a) Complete Feature-Parity Checklist

### a.1 Screens & Navigation (`AppViewModel.kt`, `MainActivity.kt`)

| # | Screen / Route | Android Source Reference | Required v2.0.0 Behavior | Web Adaptation |
|---|---|---|---|---|
| 1 | **TitleScreen** | `app/.../ui/TitleScreen.kt:71-120`, `app/.../sync/TitleSyncController.kt` | Vertical dusk gradient (`TitleScreen.kt:83`, no snow particles), compact responsive layout (`CompactTest.kt`), top utility bar: **Sync Saves** button (status + latest save time + conflict badge), **Orientation pill** (`PORTRAIT` / `LANDSCAPE` / `AUTO`), **Update pill** (Android-only when newer APK available → `UpdateDialog`), **Continue** hero card (`LatestSaveLabel.kt`: scene, slot, relative time, preview, `320×180` thumbnail), 2-column grid (**New Game (IC)** → `1001`, **New Game (CC)** → `2001`, **Load**, **CG Gallery**, **BGM Gallery**, **Scene Replay**, **Config**, **Assets / Setup**), footer version (`v2.0.0`) + **Feedback** entry. Auto-triggers cloud sync on launch/return when `cloudSyncAutoEnabled` is true (`TitleSyncController.kt`). | Omits APK Update pill; Orientation pill hidden when Screen Orientation API is unavailable; shows Web storage persistence hint when folder is mounted. |
| 2 | **AssetSetupScreen** | `app/.../ui/AssetSetupScreen.kt`, `app/.../data/AssetLocator.kt`, `app/.../data/SafImporter.kt`, `ios/.../ui/TitleScreen.swift` (Preflight) | Shown on first run when `Wa2Assets.isValid` is false (and reachable from Title/Config). Displays live **PAK Preflight Checklist** (adopted from iOS `PreflightScreen`): required archives (`script.pak`, `ck-gal.pak`, `bak.pak`, `grp.pak`, `char.pak`, `BGM.PAK`, `SE.PAK`, `fnt.pak`/`fon.pak`) + optional (`VOICE.PAK`, `IC/*.pak`, `mv*.pak`). Android: shows natively resolved candidate status in `AssetLocator.candidates` order — (1) legacy `settings.assetPath` read natively from `filesDir/settings.json` (honored only if absolute, outside app data dir, and valid), (2) `externalFilesDir/wa2`, (3) `/data/local/tmp/wa2` — plus resumable **SAF folder importer** (`SafImporter.kt`: progress bytes/files, skip matching-size files, `.part` atomic rename, cancel via `cancelDownload`). v2 drops the manual path text field; SAF import and `adb push` remain. iOS: **Pick Game Folder** (`UIDocumentPickerViewController` security-scoped bookmark, preserving legacy `wa2port.gameFolderBookmark`) or `Files` app `On My iPhone/WA2Port/wa2` (`Documents/wa2`) auto-detection. | Zero-copy **Open Game Folder** via File System Access API (`showDirectoryPicker`, persisted handle in IndexedDB) or `<input type="file" webkitdirectory>` session fallback (NO OPFS copy of multi-GB game data). |
| 3 | **GameScreen** | `app/.../game/GameScreen.kt`, `GameSession.kt`, `GameLayout.kt`, `StageView.kt`, `StageComposer.kt` | Hosts `1280×720` WebGL2 stage (`StageCanvas`), adaptive layout (`GameLayout.kt`: landscape letterbox/pillarbox vs portrait reading deck), `MessageWindow`, `NamePlate`, `AdvPills`, `QuickBar`, `Overlays`, `AiBreakdownOverlay`, `MovieOverlay`, `CalendarCard`, `QuickLoadUndoToast`, `Gestures`, and per-line/per-page `FuriganaMode.TAP` reveal state (`GameScreen.kt:289-310`). Keeps screen awake (`setKeepAwake(true)`), enables immersive bars (`setImmersive(true)`), enforces orientation setting, writes `auto.json` on scene change / exit / background. | Fullscreen toggle in menu; `navigator.wakeLock` best-effort; keyboard bindings (`Space`/`Enter` advance, `Ctrl` hold-skip, `A` auto, `S` skip, `H` hide window, `L` backlog, `Esc` menu, `F5`/`F9` quick save/load). |
| 4 | **SaveLoadScreen** | `app/.../ui/SaveLoadScreen.kt`, `app/.../data/SaveStore.kt` | Dual-mode (`SAVE` / `LOAD`): 36 numbered slots (`slot_01`..`slot_36`) + **Auto** (`auto.json`, load-only) + **Quick** (`quick.json`). Card shows `320×180` JPEG q80 thumbnail (`SaveStore.kt:187-196`), scene ID, timestamp, JP/CN preview, and **Lock** toggle (`locks.json` + `.lock` parity — blocks overwrite, delete, and remote cloud auto-overwrite). Overwrite/delete confirmation dialog + conflict banner. | Identical UI; thumbnails captured via `canvas.toDataURL('image/jpeg', 0.8)` at `320×180`. |
| 5 | **ConfigScreen** | `app/.../ui/ConfigScreen.kt`, `AiSettingsSection.kt`, `CloudSyncSection.kt`, `OfflinePackCards.kt`, `UpdateSection.kt` | Grouped settings matching Android: **Display & Reading** (`lang`, `windowMode`, `orientation`, `appLanguage`, `textScale` presets `85/100/115/130/145` + ±5 slider `70..150`, `windowOpacity` %, `textSpeed` with instant `>=120`, `autoDelayMs`, `skipAll`, `furiganaMode` `ALL/TAP/OFF`, `aiTapToAnalyze`, `galleryShowAll`, `movieQuality`), **Audio** (`bgmVolume`, `seVolume`, `voiceVolume` 0..100), **AI Learning** (`AiSettingsSection` + `OfflinePackCards`), **Cloud Sync** (`CloudSyncSection`), **Game Data & Diagnostics** (folder status/re-import, diagnostic log viewer/copy, Feedback trigger), **Version & Updates** (Android: manual APK check/download/install + passive Web OTA status line; iOS: passive Web OTA status line ONLY — **no manual update/OTA check button**; Web: version info only, SW updates on next launch). | Identical grouped UI; hides native-only controls via `PlatformCapabilities`. |
| 6 | **CgGalleryScreen** | `app/.../ui/CgGalleryScreen.kt`, `core/.../gallery/CgGallery.kt`, `app/.../ui/PullDismiss.kt` | Grid of event CG cards from `cg_cards.tsv`, respects `galleryShowAll` (spoiler-safe default `false`), unlock count, variation badge (`1/N`). Full-screen **CG Viewer**: tap next variation, horizontal swipe, pinch zoom (`1x..4x`) & clamped pan (`ClampPanTest.kt`), double-tap reset, pull-down dismiss (`PullDismiss.kt`). | Identical + mouse wheel zoom & arrow keys. |
| 7 | **BgmGalleryScreen** | `app/.../ui/BgmGalleryScreen.kt`, `core/.../gallery/BgmGallery.kt` | WA2 BGM list respecting `galleryShowAll`, unlock via `system.gflags[100 + id]` & `system.bgmFlags`, Play/Pause/Stop, Prev/Next, Loop One / Loop All / Shuffle. Streams via WebAudio `AudioWorklet` + `wa2vorbis.wasm` with gapless intro→loop stitching. | Identical. |
| 8 | **SceneReplayScreen** | `app/.../ui/SceneReplayScreen.kt`, `core/.../gallery/SceneReplayGallery.kt` | 24 Scene Replay slots (`1..24`, unlocked via `system.gflags`, respects `galleryShowAll`). Calls `engine.startReplay(slotNumber)` (sets `replayMode = slotNumber`, starts `"9999"` dispatcher with fallback). Clean exit without overwriting story `auto.json`. | Identical. |

### a.2 In-Game Components, Overlays & Dialogs

| Component | Source Reference | Detailed Requirements |
|---|---|---|
| **MessageWindow & NamePlate** | `app/.../game/{MessageWindow,NamePlate,RevealPlan,RubyFlowModel}.kt`, `core/.../text/{DeckLayout,MessageLayout}.kt`, `app/.../render/GlyphAtlasText.kt` | ADV (anchored bottom box + detached `NamePlate`) & NOVEL (cumulative page flow) in both Landscape and Portrait Deck (`DeckLayout.kt`). Language modes: `BOTH` (`双`, two-column CN left / JP right per `MessageLayout.kt:23-27`), `CN` (`中`), `JP` (`日`). Typewriter reveal (`RevealPlan.kt`, instant when `textSpeed >= 120`). CN bitmap atlas rendering (`fnt.pak`/`fon.pak`, `cn_cells.tsv`, `cn_render_remap.tsv`, 7655 cells incl. `0x??7F`) with system CJK fallback. JP ruby (`RubyFlowModel.kt` + `wa2_furigana.bin` + `<Rbase\|reading>`), supporting all three `FuriganaMode` states (`ALL`, `TAP` per-group reveal per `GameScreen.kt:289-310`, `OFF`), Japanese kinsoku rules (`GlyphAtlasTextKinsokuTest.kt`), and `GlyphHit` character-offset hit-testing. Direct vertical drag scrolls overflowing ADV/portrait-NOVEL text without advancing. |
| **AdvPills** | `app/.../game/AdvPills.kt` | Compact floating pills: Voice Replay, AI Breakdown (`✨`, showing cached/offline/loading state), Quick Language Switch (`日⇄双` calling `toggleJpBoth()`). |
| **QuickBar (Adaptive 4-Mode)** | `app/.../game/QuickBar.kt`, `GameLayout.kt` | Exact port of `BarPlacement`: `SIDE` (wide pillarbox `>= 60dp`), `TOP` (tall letterbox `>= 56dp`), `OVERLAY` (collapsible `☰` after 3s idle), `PORTRAIT_BAR` (bottom thumb bar with `fitScale`: `LOG · AUTO · SKIP · ✨ AI · 日⇄双 · Q.SAVE · MENU`), plus quick text-scale preset cycling (`Settings.nextTextScale()`). |
| **Game Overlays** | `app/.../game/Overlays.kt` | Backlog sheet (per-line Voice Replay + AI Breakdown + pull-dismiss), Choice overlay (`ChoiceOption[]`), In-Game Menu sheet (Save, Load, Q.Save, Q.Load, Backlog, Config, Hide Window, Title w/ confirm), Quick-Load Undo Toast (`undo.json` / `quick.prev.json`), `CalendarCard` overlay (`stage.calendar`), reusable Confirm Dialog. |
| **AI Breakdown Overlay** | `app/.../game/AiBreakdownOverlay.kt`, `app/.../ai/AiLearningController.kt`, `core/.../ai/*` | Triggered by `✨`, `aiTapToAnalyze` JP tap (`GlyphHit.kt`), or Backlog button. Displays aligned ruby + clickable semantic chunks (`SpanAlign.kt`, `RubyBuilder.kt`, 📘 textbook vs 🔥 spoken evolution + 1..5 formality bar), vocab/grammar cards, source badge (`Offline Pack` / `Cached` / `Online`), follow-up chat thread persisted in `ai_cache/` using active tutor persona (`kazusa` / `setsuna` / `custom`), `◀ Prev / Next ▶` live line navigation (`AiPrefetchAndNavTest.kt`), Regenerate, and 10-line study-burst background prefetch (`aiPrefetchEnabled`, `aiPrefetchDailyLimit = 300`). |
| **AI Settings & Offline Pack** | `app/.../ui/AiSettingsSection.kt`, `app/.../ai/{OfflinePackCards,AiPackController}.kt`, `ios/.../ai/AiClient.swift:12-46` | 3 providers: `gemini-api`, `vertex-ai`, `openai-compatible` (adopted from iOS). Full config parity: `geminiApiVersion`, `customBaseUrl`, `proxyAuthStyle` (`x-goog-api-key` / `bearer` / `query-key`), `vertexProject` (default `""`), `vertexLocation`, `vertexAuthMode` (`service-account` / `access-token` / `express-api-key`), `model` (default `gemini-3.5-flash-lite`), `temperature`, `thinkingBudget`, `timeoutMs`, `cacheEnabled`, tutor persona fields, `Test Connection` (`AiSampleExplanation.kt`), `Clear AI Cache`. **Offline Pack Card**: on native (Android/iOS), download/resume/cancel/verify/delete `wa2-ai-pack-v1.wa2ai` (`36,144,480` bytes, SHA-256 `783fcdda595de728620dec6fe595c51bed26b9541de1ca4e2c4f96398965e259`) via `Wa2Native.downloadFile` (follows `<= 5` HTTPS-only redirects when no credential headers are present), plus **Import local `.wa2ai` file** via standard `<input type="file" accept=".wa2ai">` (works on Android WebView, iOS WKWebView, and Web with zero extra plugin method). On **Web**, **local `.wa2ai` import** into OPFS is the documented offline-pack path (no GitHub Release direct download on Web due to CORS). |
| **Cloud Sync UI & Conflict Overlay** | `app/.../ui/{CloudSyncSection,CloudSyncConflictOverlay}.kt`, `app/.../sync/{CloudSyncManager,CloudSyncEngine}.kt` | Provider tabs: **Google Drive** & **WebDAV**. Auto-sync toggle (`cloudSyncAutoEnabled`, default `true`), Sync Now, last sync timestamp/status. Interactive `CloudSyncConflictOverlay`: side-by-side local vs cloud comparison (`320×180` thumbnail, scene, timestamp, preview, lock badge) with `Keep Local` / `Use Cloud`, batch `Keep All Local` / `Use All Cloud`, and `Handle Later`. On Web, Drive tab explains same-project (`304560912778`) Web Client ID requirement and highlights WebDAV as portable option. |
| **Updates & Feedback UI** | `app/.../ui/UpdateSection.kt`, `app/.../update/UpdateController.kt`, `core/.../update/{AgentFeedbackHelper,FeedbackEmailTargetResolver}.kt`, `ios/.../VibeFeedbackKit/*` | **Android**: Manual APK check (`UpdatePill` + `UpdateDialog` + `UpdateSection`), unknown-sources permission handoff & post-death restore (`DirectInstallCoordinator`), passive Web OTA status line, and `AgentFeedbackDialog` → `Wa2Feedback.sendFeedbackEmail` (explicit email app + `FileProvider` attachments + 10m redacted logs). **iOS**: Passive Web OTA status line ONLY (**no manual update or OTA check button**); Feedback button opens native `Wa2Feedback.presentFeedbackSheet` (`VibeFeedbackKit`). **Web**: Version display only (SW updates next launch, no button); Feedback downloads redacted diagnostic `.txt` + opens `mailto:`. |
| **Movie Overlay & Skip Gate** | `app/.../movie/AsfMoviePlayer.kt:106-150`, `app/src/test/.../MovieSkipGateTest.kt` | Letterboxed 16:9 presentation on black backdrop, pauses BGM/SE/Voice cleanly. Plays `mvNN0.pak` (HD) or `mvNN1.pak` (SD per `movieQuality`) via TS ASF demuxer + decode-only FFmpeg 7.0.2 WASM, or user-supplied `mvNN.mp4` via `<video>`. **Skip Gate (`AsfMoviePlayer.kt:106-121, 133`)**: while `isFirstView` (stem not in `viewedMovies`), first tap/Back shows bottom-right `"Tap again to skip ▶▶"` pill (`MovieSkipPill`) for `HINT_MS = 2200 ms`; second tap/Back while visible skips. Already-watched stems skip on first tap; stem is added to `viewedMovies` on completion or skip. |

### a.3 Complete Settings Matrix (`Settings.kt:44-115` Verbatim + iOS Migration Map)

Settings v2 preserves Android v1.4.23 `settings.json` field names, types, units, and defaults verbatim (except all secrets are moved to the native secure store and never serialized to `settings.json`):

| Canonical v2 Field (`SettingsV2`) | Type & Range | Default | Android (`Settings.kt:46-101`) | iOS (`AppSettings.swift:87-122`, `AiClient.swift:24-46`) |
|---|---|---|---|---|
| `textSpeed` | `number` (glyphs/s; `>= 120` = instant) | `45` | `textSpeed = 45` (`TEXT_SPEED_INSTANT = 120`, L46, L115) | `textSpeed = 45` (`textSpeedInstant = 120`, L89, L124) |
| `autoDelayMs` | `number` (ms) | `1500` | `autoDelayMs = 1500` (L48) | `autoDelayMs = 1500` (L91) |
| `bgmVolume` | `number` (Int `0..100`) | `70` | `bgmVolume = 70` (L49) | `bgmVolume = 70` (L92) |
| `seVolume` | `number` (Int `0..100`) | `80` | `seVolume = 80` (L50) | `seVolume = 80` (L93) |
| `voiceVolume` | `number` (Int `0..100`) | `100` | `voiceVolume = 100` (L51) | `voiceVolume = 100` (L94) |
| `skipAll` | `boolean` | `false` | `skipAll = false` (L53) | `skipAll = true` (L96 — preserved on migration!) |
| `appLanguage` | `'SYSTEM' \| 'ZH' \| 'EN' \| 'JA'` | `'SYSTEM'` | `appLanguage = SYSTEM` (L55) | `appLanguage` (`system`/`zh`/`en`/`ja`, L122) |
| `lang` | `'BOTH' \| 'CN' \| 'JP'` | `'BOTH'` | `lang = BOTH` (L56) | `lang` (`both`/`cn`/`jp`, L97) |
| `furiganaMode` | `'ALL' \| 'TAP' \| 'OFF'` | `'ALL'` | `furiganaMode = ALL` (L58) | `furiganaMode` (`all`/`tap`/`off`, L98) |
| `windowMode` | `'ADV' \| 'NOVEL'` | `'ADV'` | `windowMode = ADV` (L59) | `windowMode` (`adv`/`novel`, L99) |
| `windowOpacity` | `number` (Int %, presets `85/70/50`) | `70` | `windowOpacity = 70` (L61) | `windowOpacity = 70` (L101) |
| `textScale` | `number` (Int `70..150`, step `5`, presets `85/100/115/130/145`) | `100` | `textScale = 100` (L66, `MessageLayout.kt:153-199`) | `textScale = 100`, `deckTextScale = 100` (L103, L105) |
| `deckTextScale` | `number` (Int `70..150`, synced w/ `textScale` unless customized) | `100` | *(defaults to `textScale`)* | `deckTextScale = 100` (L105) |
| `assetPath` | `string \| null` *(read-only legacy metadata; native-resolved only)* | `null` | `assetPath = null` (L68) | `UserDefaults["wa2port.gameFolderBookmark"]` |
| `importTreeUri` | `string \| null` | `null` | `importTreeUri = null` (L70) | N/A |
| `ai` | `AiProviderConfig` *(secret-free)* | `providerType: 'gemini-api'`, `model: 'gemini-3.5-flash-lite'`, `vertexProject: ''` | `ai: AiProviderSettings` (L72; `AiProviderSettings.kt:16-46` — **secrets & `extraHeaders` lifted to secure store!**) | `ai_settings.json` (`AiClient.swift:24-46`: `timeoutSeconds*1000` → `timeoutMs`, **`extraHeaders` lifted to secure store!**) |
| `aiPersonaId` | `'kazusa' \| 'setsuna' \| 'custom'` | `'custom'` | `aiPersonaId = "custom"` (L74) | `ai_settings.json["personaId"]` (`AiClient.swift:44`) |
| `aiCustomPersonaName` | `string` | default custom name | `aiCustomPersonaName` (L76) | `ai_settings.json["customPersonaName"]` (`AiClient.swift:45`) |
| `aiCustomPersonaSoul` | `string` | default custom soul | `aiCustomPersonaSoul` (L78) | `ai_settings.json["customPersonaSoul"]` (`AiClient.swift:46`) |
| `aiTapToAnalyze` | `boolean` | `false` | `aiTapToAnalyze = false` (L80) | `settings.json["aiTapToAnalyze"]` (L112) + `UserDefaults["wa2.aiTapToAnalyze"]` |
| `galleryShowAll` | `boolean` | `false` | `galleryShowAll = false` (L82) | `galleryShowAll = false` (L107) |
| `viewedMovies` | `string[]` (lowercased stems) | `[]` | `viewedMovies = emptySet()` (L84) | `viewedMovies = []` (L109) |
| `aiPrefetchEnabled` | `boolean` | `false` | `aiPrefetchEnabled = false` (L86) | `settings.json["aiPrefetchEnabled"]` (L114) + `ai_controller_prefs.json` |
| `aiPrefetchDailyLimit` | `number` | `300` | `aiPrefetchDailyLimit = 300` (L88) | `settings.json["aiPrefetchDailyLimit"]` (L116) + `ai_controller_prefs.json` |
| `agentFeedbackEmail` | `string` | `""` | `agentFeedbackEmail = ""` (L90) + prefs mirror | `settings.json["agentFeedbackEmail"]` (L118) + `UserDefaults["wa2.agentFeedbackEmail"]` |
| `cloudSyncAutoEnabled` | `boolean` | `true` | `cloudSyncAutoEnabled = true` (L92) | `cloudAutoSync = true` (L120) |
| `orientation` | `'PORTRAIT' \| 'LANDSCAPE' \| 'AUTO'` | `'PORTRAIT'` | `orientation = PORTRAIT` (L94) | `orientation` (`portrait`/`landscape`/`auto`, L110) |
| `portraitDefaultMigrated` | `boolean` | `true` | `portraitDefaultMigrated = true` (L101) | *(set `true` on migration)* |
| `movieQuality` | `'AUTO' \| 'HD' \| 'SD'` *(v2 addition)* | `'AUTO'` | *(implicit HD)* | *(implicit HD)* |
| `movieAutoSdResolved` | `boolean \| null` *(persisted one-time benchmark)* | `null` | N/A | N/A |
| `webGoogleClientId` | `string` *(Web-only override)* | `""` | N/A | N/A |

> **No `masterVolume` or `voiceCut`**: Neither `Settings.kt` nor `AppSettings.swift` has `masterVolume` or `voiceCut`; v2 matches Android's 3 exact 0..100 sliders (`bgmVolume`, `seVolume`, `voiceVolume`) and engine-driven `EngineEvent.StopVoice` (`AudioEngine.kt:61, 193-197`).

### a.4 Gestures & Touch Interactions (Exact Source Citations)

| Gesture / Input | Android Baseline Citation | iOS Difference | v2.0.0 Resolution |
|---|---|---|---|
| **Single Tap** | `Gestures.kt:94`: completes reveal or calls `advance()`, unhides window, exits AUTO/SKIP; under `FuriganaMode.TAP`, tapping a kanji group toggles its ruby (`GameScreen.kt:289-310`); under `aiTapToAnalyze`, tapping JP glyph opens AI breakdown (`GlyphHit.kt`). | Same | Exact Android behavior |
| **Long Press (Hold-Skip)** | `Gestures.kt:47-58, 100`: `LONG_PRESS_MS = 350L` → enters fast skip until pointer up or gesture cancellation. | `450 ms` | **`350 ms`** (`Gestures.kt:100`) |
| **Swipe Up (Backlog)** | `Gestures.kt:33, 75-79`: `-d.y > 64.dp && abs(d.y) > abs(d.x) * 1.5f` when `!inScrollableWindow && !edge`. Edge shields (`GameScreen.kt:282-284`): `edgeSide = 24.dp`, `edgeTop = 32.dp`, `edgeBottom = 56.dp`. | Opens Backlog | Exact Android threshold & edge shields (`Gestures.kt:33,76`, `GameScreen.kt:282-284`) |
| **Two-Finger Tap** | `Gestures.kt:93, 101`: `maxPointers >= 2 && duration < 450L` → toggles `windowVisible`. | Same | Exact Android behavior (`Gestures.kt:93,101`) |
| **Direct Overflow Scroll** | `Gestures.kt:66-74`: vertical drag inside overflowing ADV / portrait-NOVEL window consumes scroll delta without advancing or opening backlog. | ScrollView | Exact Android scroll arbitration |
| **Pull-to-Dismiss & CG Viewer** | `PullDismiss.kt`, `CgGalleryScreen.kt`, `ClampPanTest.kt`: pinch `1x..4x`, clamped pan, double-tap reset, swipe variation, pull-down dismiss. | Also swipe-down unhide | Exact Android + optional swipe-down unhide when window hidden |
| **Movie Skip Gate** | `AsfMoviePlayer.kt:106-121, 133`: first-view tap/Back reveals bottom-right pill (`HINT_MS = 2200L`); 2nd tap/Back skips. | Same | Exact `AsfMoviePlayer.kt:106-121, 133` |

### a.5 Android vs iOS Behavior Diffs & Explicit Resolutions

| Area | Android v1.4.23 | iOS v1.4.33 | v2.0.0 Resolution |
|---|---|---|---|
| **AI Providers** | `gemini-api`, `vertex-ai` (`AiProviderSettings.kt:16-46`, had hardcoded `vertexProject` default) | Adds `openai-compatible` (`AiClient.swift:12-45`) + local `.wa2ai` import | Support all 3 providers + `<input type="file" accept=".wa2ai">` import; `vertexProject` defaults to `""` (legacy default reset via SHA-256 match only, never embedding literal) |
| **AI Secrets & `extraHeaders`** | Plaintext inside `filesDir/settings.json` | 5 API keys in Keychain (`com.wa2port.ios.ai`); **`extraHeaders` plaintext in `ai_settings.json`** | Move ALL 5 API keys **AND `extraHeaders`** into `Wa2Native.secureSet` on both platforms; `legacyExport()` migrates & redacts |
| **`skipAll` Default** | `false` (`Settings.kt:54`) | `true` (`AppSettings.swift:96`) | Default `false` for fresh installs; preserve migrated user value |
| **Title Backdrop** | Dusk vertical gradient (`TitleScreen.kt:83`) | 30 FPS snow | Dusk vertical gradient only (Android baseline; no title snow) |
| **Asset Setup UI** | Candidate paths + SAF importer | Live PAK preflight table + bookmark picker | Live PAK preflight table on all platforms + native/web folder picker |
| **Updates UI** | Manual APK updater (`UpdatePill`/`Dialog`/`Section`) | None | Android: manual APK updater + passive OTA status; iOS: **passive OTA status only (no manual update/OTA check button)**; Web: SW auto-updates on next launch |
| **Feedback Delivery** | Explicit email intent + FileProvider + logcat | `VibeFeedbackKit` (Mail / Share / Gmail) + `OSLogStore` | Platform-native `Wa2Feedback` plugin (Android email intent; iOS `VibeFeedbackKit`; Web download log + `mailto:`) |
| **Game Ended** | Returns directly to Title | `EndCard` overlay | Return directly to Title (Android baseline) after saving `system.json` |
| **Sync Baseline Schema** | `entries: Map<String, SyncBaselineEntry>` (`SyncModels.kt:60-78`) | `files: [String: SyncFileBaseline]` (`CloudSyncEngine.swift:77-83`) | Canonical Android `entries` schema; `legacyMigration` normalizes iOS `files` → `entries` in step 4 |

---

## (b) Exact Monorepo Package & File Tree

Legacy `core/`, `app/`, and `ios/` remain untouched on `feat/capacitor-v2` until the 187-scene golden parity gate and upgrade tests pass, then are removed in a final cleanup commit.

```text
wa2port/
├── package.json                          # pnpm workspace root, scripts (dev, build, test, e2e, ios:prepare, ota:release, web:deploy)
├── pnpm-workspace.yaml                   # packages: ['packages/*']
├── tsconfig.base.json                    # Strict TS 5.8+, ES2022, bundler moduleResolution
├── vitest.config.ts                      # Workspace unit-test config
├── playwright.config.ts                  # E2E harness config (desktop + mobile portrait/landscape viewports)
├── .gitignore                            # Includes resource/parity/ (full NDJSON traces NEVER committed)
├── docs/
│   └── capacitor/
│       ├── MIGRATION_PLAN.md             # This document
│       └── PARITY.md                     # Text-free guide to regenerate goldens from commit c4b8dc5 in a temp worktree
├── scripts/
│   ├── bump-version.mjs                  # Bumps version & build across package.json, host-android/build.gradle, host-ios/WA2Port.xcconfig
│   ├── build-wasm.sh                     # Reproducible emsdk 3.1.64 build for wa2movie.wasm (FFmpeg 7.0.2 decode-only) & wa2vorbis.wasm
│   ├── prepare-ios.mjs                   # Copies host-android/www -> host-ios/WebBundle/www + Vendor/native-bridge.js
│   ├── build-ios.sh                      # macOS xcodebuild archive + exportArchive (.ipa)
│   ├── release-ota.mjs                   # Deterministic ZIP + ECDSA P-256 manifest signer + gh release upload (ota-latest)
│   ├── deploy-gh-pages.mjs               # Builds host-web (base /wa2port/) and deploys dist/ to gh-pages branch
│   ├── select-features.mjs               # Minimal reverse-import feature selector for scoped E2E verification
│   └── golden-parity.mjs                 # Orchestrates 187-scene Kotlin-vs-TS parity diff + hash manifest verification
├── .agents/
│   └── skills/
│       └── verify-wa2port/               # Minimal 4-feature map verified by feature-map.freshness.test.ts
│           ├── SKILL.md
│           └── references/
│               ├── README.md
│               └── features/
│                   ├── title-and-assets.md
│                   ├── gameplay-and-media.md
│                   ├── saveload-sync-and-galleries.md
│                   └── ai-and-settings.md
├── e2e/
│   ├── fixtures/
│   │   └── synthetic-pak.ts              # Builds tiny valid KCAP/LAC/TGA/BMP/BNR/WAV/OGG fixtures (zero game text/assets)
│   ├── helpers/
│   │   └── wa2port.ts
│   ├── title-and-assets.spec.ts
│   ├── gameplay-and-gestures.spec.ts
│   ├── save-load-and-locks.spec.ts
│   ├── galleries-and-replay.spec.ts
│   ├── ai-breakdown-and-pack.spec.ts
│   ├── cloud-sync-conflicts.spec.ts
│   ├── settings-and-i18n.spec.ts
│   └── movie-skip-gate.spec.ts           # UI skip-gate & player lifecycle tests (real WMV3 decode verified by WA2_RESOURCE_DIR test)
└── packages/
    ├── engine/                           # @wa2port/engine — Pure TS port of Kotlin :core (deps: fflate only; zero DOM/Node deps)
    │   ├── package.json
    │   ├── tsconfig.json
    │   ├── data/                         # Copied verbatim from core/src/main/resources/wa2/ (1.4 MB)
    │   │   ├── cg_cards.tsv              # 2.8 KB
    │   │   ├── cn_cells.tsv              # 167 KB
    │   │   ├── cn_render_remap.tsv       # 404 B
    │   │   ├── sjis_rows.txt             # 2.0 KB
    │   │   └── wa2_furigana.bin          # 1.2 MB (lazy-loaded on demand)
    │   ├── test/
    │   │   └── parity/
    │   │       └── scene-manifest.json   # Committed hash-only manifest (per-scene SHA-256, stmt count, unknown-op count; ZERO text)
    │   └── src/
    │       ├── index.ts
    │       ├── archive/
    │       │   ├── resource-source.ts    # ResourceSource interface + MemoryResourceSource
    │       │   ├── asset-index.ts        # Synchronous in-memory index of all KCAP/LAC/loose/patch entries built at open()
    │       │   ├── okumura-lzss.ts       # OkumuraLzss.kt
    │       │   ├── kcap-archive.ts       # KcapArchive.kt
    │       │   ├── lac-archive.ts        # LacArchive.kt
    │       │   └── wa2-assets.ts         # Wa2Assets.kt (sync exists/audio lookup via AssetIndex; async readRange for media)
    │       ├── script/
    │       │   ├── value.ts              # Value.kt
    │       │   ├── function-table.ts     # FunctionTable.kt
    │       │   ├── lscr-program.ts       # LscrProgram.kt
    │       │   ├── lscr-vm.ts            # LscrVm.kt (100% synchronous RPN VM, WaitState, snapshot/restore)
    │       │   └── scenario-store.ts     # ScenarioStore.kt (preloads script.pak + ck-gal.pak whole ~10 MB at session start)
    │       ├── engine/
    │       │   ├── stage-state.ts        # StageState.kt, Stage constants, EngineEvent
    │       │   ├── save-data.ts          # SaveData.kt, SystemData, ReadTracker (Java BitSet Base64), cross-platform normalizer
    │       │   ├── wa2-engine.ts         # Wa2Engine.kt (100% synchronous update/advance/choose/opcodes 128..238)
    │       │   └── headless-runner.ts    # HeadlessRunner.kt
    │       ├── text/
    │       │   ├── cp932.ts              # Deterministic CP932 table (matching Java MS932 anchors)
    │       │   ├── wa2-font-map.ts       # Wa2FontMap.kt (7655 cells, 0x??7F support)
    │       │   ├── bilingual-text.ts     # BilingualText.kt, ScenarioTextParser
    │       │   ├── furigana-pack.ts      # FuriganaPack.kt
    │       │   ├── deck-layout.ts        # DeckLayout.kt
    │       │   └── message-layout.ts     # MessageLayout.kt, TextScale, FuriganaMode, RevealPlan, RubyFlowModel, Kinsoku
    │       ├── image/
    │       │   ├── wa2-image.ts          # Wa2Image premultiply/unpremultiply helpers
    │       │   ├── tga-decoder.ts        # TgaDecoder.kt
    │       │   ├── bmp-decoder.ts        # BmpDecoder.kt
    │       │   └── amp-lut.ts            # AmpLut.kt (256/768/1280-byte layouts, toRgbaStrip 256x1)
    │       ├── gallery/
    │       │   ├── cg-gallery.ts
    │       │   ├── bgm-gallery.ts
    │       │   └── scene-replay.ts
    │       ├── ai/
    │       │   ├── ai-types.ts           # AiTypes.kt, AiProviderConfig, AiPersonaSettings
    │       │   ├── ai-endpoints.ts       # Gemini, Vertex, OpenAI-compatible URL builders + HTTPS/cleartext validator
    │       │   ├── explain-json-codec.ts
    │       │   ├── explain-cache.ts
    │       │   ├── japanese-text.ts
    │       │   ├── glyph-hit.ts
    │       │   ├── span-align.ts
    │       │   ├── ruby-builder.ts
    │       │   ├── wa2-explain-prompts.ts
    │       │   ├── service-account-jwt.ts# WebCrypto RS256 PKCS#8
    │       │   ├── ai-client.ts          # Gemini + Vertex + OpenAI-compatible over HttpTransport
    │       │   ├── offline-ai-pack.ts    # OfflineAiPack.kt + OfflineExplainer.kt (uses fflate; reader-only, no AiPackTool)
    │       │   ├── ai-pack-downloader.ts
    │       │   └── ai-sample.ts
    │       ├── sync/
    │       │   ├── md5.ts                # Small pure-TS MD5 with RFC 1321 unit tests
    │       │   ├── cloud-sync-core.ts    # CloudSyncCore.kt
    │       │   └── latest-save-label.ts
    │       ├── diag/
    │       │   ├── diagnostic-log.ts
    │       │   └── log-redactor.ts
    │       └── i18n/
    │           ├── app-language.ts
    │           ├── strings.ts
    │           ├── strings-zh.ts
    │           ├── strings-en.ts
    │           └── strings-ja.ts
    │
    ├── movie-wasm/                       # @wa2port/movie-wasm — TS ASF demuxer + decode-only FFmpeg 7.0.2 & Ogg Vorbis WASM
    │   ├── package.json
    │   ├── COPYING.LGPLv2.1              # Mandatory LGPL v2.1+ notice for FFmpeg 7.0.2
    │   ├── LICENSE.vorbis-wasm           # Permissive license for wa2vorbis.wasm
    │   ├── README.md                     # Exact pinned emsdk + FFmpeg 7.0.2 rebuild/relink instructions
    │   ├── csrc/
    │   │   ├── wa2movie_decode.c         # Decode-only FFmpeg 7.0.2 wrapper (libavcodec + libavutil ONLY; no AVIO/Asyncify)
    │   │   └── wa2vorbis_wasm.cc         # Streaming Open/Decode/Rewind wrapper over ios/Native/wa2_core/ogg_vorbis.{h,cc}
    │   ├── dist/                         # Dynamically fetched .wasm artifacts (never inlined into JS bundle)
    │   │   ├── wa2movie.js
    │   │   ├── wa2movie.wasm             # Single-threaded non-SIMD -O3 decode-only (~900 KB-1.2 MB raw, ~380 KB brotli)
    │   │   ├── wa2vorbis.js
    │   │   └── wa2vorbis.wasm            # ~60-80 KB permissive streaming Ogg Vorbis decoder
    │   └── src/
    │       ├── index.ts
    │       ├── asf/
    │       │   ├── asf-guids.ts          # Header, FileProps, StreamProps, Data, SimpleIndex GUIDs
    │       │   ├── asf-header.ts         # BITMAPINFOHEADER / WAVEFORMATEX extradata, preroll, packetSize
    │       │   ├── asf-demuxer.ts        # Main-thread-proxied Range packet reader: EC 0x82, single/multi-payload + padding, compressed repLen==1, fragment reassembly, keyframe flag
    │       │   └── asf-demuxer.test.ts   # Synthetic ASF unit tests + WA2_RESOURCE_DIR 32-file ffprobe parity test
    │       ├── protocol.ts               # Shared WorkerIoRead proxy + movie/audio worker message protocols
    │       ├── movie-worker.ts           # Dedicated worker: TS ASF demuxer + wa2movie.wasm (main-thread I/O proxy, zero direct fetch)
    │       ├── movie-benchmark.ts        # One-time ~30-frame off-screen HD benchmark for AUTO -> SD selection
    │       └── vorbis-stream.ts          # Streaming Ogg Vorbis WASM wrapper (Open/Decode/Rewind) + TS RIFF WAV stream parser
    │
    ├── platform/                         # @wa2port/platform — PlatformServices + Capacitor / Web / Mock adapters
    │   ├── package.json
    │   ├── tsconfig.json
    │   └── src/
    │       ├── index.ts
    │       ├── contracts.ts              # Complete TS contracts (PlatformServices, Wa2Native, Wa2PortOta, Wa2AndroidUpdater, Wa2Feedback, SettingsV2, etc.)
    │       ├── settings-store.ts         # SettingsV2 persistence (Android schema verbatim, zero secrets)
    │       ├── save-store.ts             # SaveStore (auto, quick, quick.prev, undo, slot_01..36, locks.json, conflicts)
    │       ├── legacy-migration.ts       # Crash-safe 6-step idempotent migrator + sync_state normalizer + SHA-256 legacy vertexProject reset
    │       ├── http-policy.ts            # Shared HTTPS-only / localhost cleartext / no-auth-redirect / size-cap guard
    │       ├── sync/
    │       │   ├── cloud-sync-engine.ts
    │       │   ├── google-drive-client.ts
    │       │   ├── webdav-client.ts      # Uses PlatformServices.http (followRedirects: false); XXE-safe XML parser
    │       │   ├── oauth-manager.ts      # Native PKCE authSession + Web in-memory-only GIS Token Client
    │       │   └── cloud-sync-manager.ts
    │       ├── capacitor/
    │       │   ├── cap-platform.ts
    │       │   ├── cap-resource-source.ts# Range fetch over /_wa2_asset_/ (Android) & capacitor:// (iOS) + Wa2Native.listResources
    │       │   ├── cap-plugins.ts        # registerPlugin for Wa2Native, Wa2PortOta, Wa2AndroidUpdater, Wa2Feedback
    │       │   └── cap-http-transport.ts # Wraps Wa2Native.httpRequest (no CapacitorHttp)
    │       ├── web/
    │       │   ├── web-platform.ts       # IDB/OPFS app-data storage (saves/settings/ai_pack), fetch, in-memory GIS OAuth, mailto feedback
    │       │   ├── fsa-resource-source.ts# Zero-copy File System Access API (FileSystemDirectoryHandle -> File.slice)
    │       │   ├── filelist-source.ts    # Zero-copy <input webkitdirectory> FileList fallback
    │       │   └── web-app-storage.ts    # IndexedDB/OPFS for small app data only (never game PAKs)
    │       └── mock/
    │           └── mock-platform.ts      # Deterministic in-memory PlatformServices for Vitest & Playwright E2E
    │
    ├── ui/                               # @wa2port/ui — React 19 UI + WebGL2 Renderer + Streaming WebAudio Engine
    │   ├── package.json
    │   ├── tsconfig.json
    │   ├── vite.config.ts
    │   ├── dev/
    │   │   ├── index.html
    │   │   └── main.tsx
    │   └── src/
    │       ├── index.ts
    │       ├── app/
    │       │   ├── App.tsx
    │       │   ├── AppState.tsx
    │       │   └── Theme.css             # Color/typography/spacing tokens from app/.../ui/Theme.kt
    │       ├── render/
    │       │   ├── stage-renderer.ts     # WebGL2 1280x720 premultiplied-alpha renderer + LRU <= 128 MB (96 MB iOS)
    │       │   ├── shaders.ts            # GLSL ES 3.00 (LUT straight-alpha mix, 0.25 mask transition, FB/F tint, snow, YUV420p)
    │       │   ├── decode-worker.ts      # KCAP/LZSS + TGA/BMP premultiply + AMP 256/768/1280 parser + font atlas
    │       │   ├── texture-lru.ts
    │       │   ├── glyph-atlas.ts
    │       │   └── StageCanvas.tsx
    │       ├── audio/
    │       │   ├── audio-engine.ts       # WebAudio 3-bus engine (BGM, SE, Voice) matching AudioEngine.kt verbatim
    │       │   ├── audio-decode-worker.ts# Runs wa2vorbis.wasm streaming Open/Decode/Rewind & TS WAV parser
    │       │   ├── stream-worklet.ts     # AudioWorkletProcessor ring-buffer sink (loaded via URL w/ Blob fallback)
    │       │   └── pcm-lru.ts            # Short-clip (<= 10 s) decoded PCM cache <= 32 MB
    │       ├── features/
    │       │   ├── title/                # TitleScreen (gradient only), UpdatePill, UpdateDialog
    │       │   ├── assets/               # AssetSetupScreen, PakPreflightTable, ImportProgressModal
    │       │   ├── game/                 # GameScreen, GameLayout, Gestures, MessageWindow, NamePlate, AdvPills,
    │       │   │                         # QuickBar, Overlays, BacklogSheet, CalendarCard, MovieOverlay, MovieSkipGate, RubyText
    │       │   ├── saveload/             # SaveLoadScreen, SaveSlotCard, LockToggle
    │       │   ├── gallery/              # CgGalleryScreen, CgViewer, BgmGalleryScreen, SceneReplayScreen
    │       │   ├── ai/                   # AiBreakdownOverlay, AiFollowUpThread, AiSettingsSection, OfflinePackCards
    │       │   ├── sync/                 # CloudSyncSection, CloudSyncConflictOverlay
    │       │   └── config/               # ConfigScreen, UpdateSection, FeedbackDialog, DiagLogModal
    │       ├── components/               # PullDismissSheet, ConfirmDialog, Slider, Toggle, Toast
    │       └── feature-map.freshness.test.ts
    │
    ├── host-web/                         # @wa2port/host-web — Vite Static PWA (base /wa2port/)
    │   ├── package.json
    │   ├── vite.config.ts
    │   ├── index.html
    │   ├── public/
    │   │   ├── manifest.webmanifest
    │   │   ├── sw.js                     # Shell-only SW (caches shell + wasm; auto-updates on next launch; never caches PAKs/API)
    │   │   └── icons/
    │   └── src/
    │       └── main.tsx
    │
    ├── host-android/                     # @wa2port/host-android — Capacitor 8 Android shell
    │   ├── package.json
    │   ├── capacitor.config.ts           # appId: 'com.wa2port.android', webDir: 'www', android.minWebViewVersion: 91, CapacitorHttp.enabled: false
    │   ├── ota-config.json               # appId: 'com.wa2port.android', nativeBridgeVersion: 1, ECDSA P-256 SPKI pubkey
    │   ├── vite.config.ts                # Builds shared native web bundle into www/ (reused by host-ios)
    │   ├── index.html
    │   ├── src/
    │   │   └── main.tsx
    │   └── android/
    │       ├── build.gradle
    │       ├── settings.gradle
    │       └── app/
    │           ├── build.gradle          # applicationId "com.wa2port.android", minSdk 26, versionCode 200, versionName "2.0.0", OkHttp dep
    │           └── src/
    │               ├── main/
    │               │   ├── AndroidManifest.xml
    │               │   ├── res/xml/
    │               │   │   ├── file_paths.xml
    │               │   │   └── network_security_config.xml
    │               │   └── java/com/wa2port/android/
    │               │       ├── MainActivity.java           # Registers plugins + /_wa2_asset_/ interceptor + SW guard + file guard
    │               │       ├── Wa2FileAccessGuard.java     # Confines /_capacitor_file_ strictly to filesDir minus vibe_ota
    │               │       ├── Wa2AssetRangeHandler.java   # GET/HEAD-only FileChannel 206 Range handler on /_wa2_asset_/ (native-resolved root only, rejects dataDir/ancestors, symlink-checked, no ACAO:*)
    │               │       ├── Wa2FilesystemPlugin.java    # Confined Filesystem (filesDir minus vibe_ota)
    │               │       ├── Wa2FilesystemOps.java
    │               │       ├── Wa2NativePlugin.java        # Exact 15 Wa2Native methods (OkHttp httpRequest w/ redirect/cleartext policy, resumable downloadFile, SAF import, listResources, Keystore secureKV, legacyExport/markLegacyMigrated)
    │               │       ├── Wa2LegacyMigrator.java      # Read-only legacyExport + post-verify markLegacyMigrated cleanup
    │               │       ├── Wa2PortOtaPlugin.java       # ECDSA P-256 Web OTA
    │               │       ├── Wa2AndroidUpdaterPlugin.java# APK download/verify/install + DirectInstallCoordinator
    │               │       ├── ApkUpdaterSupport.java
    │               │       ├── ApkSignatureValidator.java  # Signing cert SHA-256 verification against installed APK
    │               │       ├── Wa2FeedbackPlugin.java      # FeedbackEmailTargetResolver + FileProvider + redacted logcat
    │               │       └── OAuthRedirectActivity.java
    │               └── test/java/com/wa2port/android/      # JUnit tests (Updater, SignatureValidator, FileAccessGuard, RangeHandler, LegacyMigrator, HttpPolicy, FeedbackResolver, LogcatReader)
    │
    └── host-ios/                         # Zero-CocoaPods Swift Capacitor Host (iOS 17.0+)
        ├── README.md
        ├── WA2Port.xcodeproj/
        ├── ExportOptions.plist
        ├── Config/
        │   ├── WA2Port.xcconfig          # PRODUCT_BUNDLE_IDENTIFIER=com.wa2port.ios, MARKETING_VERSION=2.0.0, CURRENT_PROJECT_VERSION=200, IPHONEOS_DEPLOYMENT_TARGET=17.0
        │   ├── Info.plist                # Existing iOS OAuth URL scheme, UIFileSharingEnabled=YES, LSSupportsOpeningDocumentsInPlace=YES
        │   └── Signing.local.xcconfig.example
        ├── Vendor/
        │   └── native-bridge.js
        ├── WebBundle/                    # Generated by pnpm ios:prepare
        └── Sources/
            ├── AppDelegate.swift
            ├── SceneDelegate.swift
            ├── Wa2WebViewController.swift# WKWebView host, orientation/status bar, jetsam termination recovery
            ├── CapacitorBridge.swift     # Custom Swift Capacitor bridge (suppresses logging of sensitive plugin payloads)
            ├── CapacitorCorePlugins.swift# App, Console, Filesystem (mounted at Application Support/WA2Port minus vibe_ota; NO CapacitorHttp)
            ├── CapacitorSchemeHandler.swift # capacitor://localhost + HTTP 206 Range + symlink-resolved trailing-slash allowlist (dataRoot-vibe_ota, Documents/wa2, active bookmark) + GET/HEAD only + NO ACAO:*
            ├── Wa2NativePlugin.swift     # Exact 15 Wa2Native methods (URLSession delegate httpRequest w/ redirect=false & cleartext policy, resumable downloadFile, UIDocumentPicker bookmark, listResources, ASWebAuthenticationSession, Keychain secureKV, legacyExport/markLegacyMigrated)
            ├── Wa2LegacyMigrator.swift   # Read-only legacyExport (19 Keychain keys, 3 UserDefaults, 3 split JSONs) + post-verify markLegacyMigrated cleanup
            ├── Wa2PortOtaPlugin.swift    # Bridges Wa2PortOta -> VibeOtaKit
            ├── Wa2FeedbackPlugin.swift   # Bridges Wa2Feedback.presentFeedbackSheet -> VibeFeedbackKit
            ├── VibeOtaKit/               # ECDSA P-256 CryptoKit manifest verifier + atomic swap + crash rollback
            └── VibeFeedbackKit/          # Reused directly from ios/WA2Port/Kit/VibeFeedbackKit/
```

---

## (c) Complete TypeScript Contracts

Every interface referenced across packages is defined explicitly below so parallel **M2 Engine/UI/Media/Platform** coders can implement against frozen types.

### c.1 Core Value, Script, Text & Save Types (`@wa2port/engine`)

```ts
export type TextLang = 'JP' | 'CN';
export type DisplayLang = 'BOTH' | 'CN' | 'JP';
export type WindowMode = 'ADV' | 'NOVEL';
export type FuriganaMode = 'ALL' | 'TAP' | 'OFF';
export type OrientationMode = 'PORTRAIT' | 'LANDSCAPE' | 'AUTO';
export type AppLanguage = 'SYSTEM' | 'ZH' | 'EN' | 'JA';
export type SkipMode = 'OFF' | 'READ_ONLY' | 'ALL';
export type TransitionKind = 'CUT' | 'FADE' | 'MASK';

export type TextItem =
  | { readonly kind: 'run'; readonly codes: Int32Array; readonly size: number; readonly style: string }
  | { readonly kind: 'ruby'; readonly base: Int32Array; readonly reading: Int32Array; readonly size: number; readonly auto: boolean }
  | { readonly kind: 'newline' }
  | { readonly kind: 'pageBreak' }
  | { readonly kind: 'wait'; readonly value: number; readonly lower: boolean };

export interface RichText {
  readonly items: readonly TextItem[];
  readonly isEmpty: boolean;
  baseCodes(): Int32Array;
}

export type Value =
  | { readonly type: 'i'; readonly v: number }
  | { readonly type: 'f'; readonly v: number }
  | { readonly type: 't'; readonly token: number }
  | { readonly type: 's'; readonly s: string }
  | { readonly type: 'g'; readonly index: number }
  | { readonly type: 'la'; readonly index: number }
  | { readonly type: 'lr'; readonly index: number; readonly elem: number };

export type WaitState =
  | { readonly type: 'com.wa2port.core.script.WaitState.Click' }
  | { readonly type: 'com.wa2port.core.script.WaitState.Frame' }
  | { readonly type: 'com.wa2port.core.script.WaitState.Until'; readonly untilMs: number; readonly skippable: boolean }
  | { readonly type: 'com.wa2port.core.script.WaitState.Choice' }
  | { readonly type: 'com.wa2port.core.script.WaitState.Movie'; readonly name: string }
  | { readonly type: 'com.wa2port.core.script.WaitState.Ended' };

export interface CallFrame {
  readonly script: string;
  readonly returnPc: number;
}

export interface SwitchFrame {
  readonly end: number;
}

export interface VmSnapshot {
  readonly script: string;
  readonly pc: number;
  readonly callStack: readonly CallFrame[];
  readonly switchStack: readonly SwitchFrame[];
  readonly globals: readonly Value[];
  readonly locals: Readonly<Record<number, Readonly<Record<number, Value>>>>;
  readonly wait: WaitState | null;
}

export interface SpriteState {
  readonly charId: number;
  readonly prefix: string;
  readonly number: number;
  readonly position: number;
  readonly image: string;
  readonly order: number;
  readonly scale: number;   // 256 = 100%
  readonly bright: number;  // 128 = neutral
}

export interface BmpLayer {
  readonly slot: number;
  readonly image: string;
  readonly dir: string;
  readonly layer: number;
  readonly visible: boolean;
  readonly alpha: number;
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly params: Readonly<Record<number, number>>;
}

export interface Transition {
  readonly kind: TransitionKind;
  readonly durationMs: number;
  readonly mask: string | null;
  readonly reverse: boolean;
  readonly flipX: boolean;
  readonly flipY: boolean;
}

export interface CalendarCard {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export interface StageState {
  readonly bg: string | null;
  readonly bgDir: string;
  readonly spriteLut: string | null;
  readonly cg: string | null;
  readonly sprites: readonly SpriteState[];
  readonly layers: readonly BmpLayer[];
  readonly lut: string | null;
  readonly spriteEffectLut: string | null;
  readonly chroma: number;
  readonly timeMode: number;
  readonly weather: number | null;
  readonly overlayColor: number;
  readonly overlayFadeMs: number;
  readonly tint: number;                  // 0xRRGGBB, default 0x808080
  readonly tintFadeMs: number;
  readonly flashSerial: number;
  readonly flashColor: number;
  readonly flashInMs: number;
  readonly flashOutMs: number;
  readonly shake: number;
  readonly transition: Transition;
  readonly serial: number;
  readonly windowVisible: boolean;
  readonly novelMode: boolean;
  readonly calendar: CalendarCard | null;
}

export interface VoiceRef { readonly file: string; readonly charId: number; }

export interface LineRef {
  readonly scene: string;
  readonly token: number;
  readonly lineNo: number;
  readonly speakerToken: number;
  readonly voice: VoiceRef | null;
}

export interface DialogueLine {
  readonly ref: LineRef;
  readonly jp: RichText;
  readonly cn: RichText | null;
  readonly speakerJp: RichText | null;
  readonly speakerCn: RichText | null;
  readonly read: boolean;
}

export interface ChoiceOption {
  readonly token: number;
  readonly jp: RichText;
  readonly cn: RichText | null;
}

export interface AudioState {
  readonly bgmTrack: number;
  readonly bgmVolume: number;
  /** Canonical Android kotlinx.serialization wire format: channel -> { first: name, second: vol }. */
  readonly loops: Readonly<Record<number, { readonly first: string; readonly second: number }>>;
}

export interface SaveData {
  readonly version: number;               // 1
  readonly timestamp: number;             // epoch ms
  readonly scene: string;
  readonly previewJp: string;
  readonly previewCn: string;
  readonly vm: VmSnapshot;
  readonly stage: StageState;
  readonly audio: AudioState;
  readonly message: LineRef | null;
  readonly voiceScene: number;
  readonly speakerToken: number;
  readonly pendingChoices: readonly number[];
  readonly backlog: readonly LineRef[];
  readonly thumbnail: string | null;      // Base64 JPEG 320x180 q80 (NO_WRAP)
}

export interface SystemDataJson {
  readonly gflags: readonly number[];     // 1024 i32s
  readonly read: Readonly<Record<string, string>>; // scene.toLowerCase() -> Base64(Java BitSet.toByteArray())
  readonly cgFlags: readonly string[];
  readonly bgmFlags: readonly number[];
}

export interface ReadTracker {
  isRead(scene: string, line: number): boolean;
  markRead(scene: string, line: number): void;
  readCount(scene: string): number;
  totalRead(): number;
  export(): Record<string, string>;
  import(data: Readonly<Record<string, string>>): void;
}

export interface SystemData {
  readonly gflags: Int32Array;            // length 1024
  readonly read: ReadTracker;
  readonly cgFlags: Set<string>;
  readonly bgmFlags: Set<number>;
  toJson(): string;
  loadJson(text: string): void;
}

export type EngineEvent =
  | { readonly kind: 'PlayBgm'; readonly track: number; readonly intro: string | null; readonly loop: string; readonly fadeMs: number; readonly volume: number }
  | { readonly kind: 'StopBgm'; readonly fadeMs: number }
  | { readonly kind: 'PlaySe'; readonly channel: number; readonly name: string; readonly loop: boolean; readonly volume: number; readonly fadeMs: number }
  | { readonly kind: 'StopSe'; readonly channel: number; readonly fadeMs: number }
  | { readonly kind: 'SeVolume'; readonly channel: number; readonly volume: number; readonly fadeMs: number }
  | { readonly kind: 'PlayVoice'; readonly voice: VoiceRef }
  | { readonly kind: 'StopVoice' }
  | { readonly kind: 'PlayMovie'; readonly stem: string }
  | { readonly kind: 'SceneChanged'; readonly scene: string }
  | { readonly kind: 'GameEnded' };
```

### c.2 Synchronous Engine & Sync-Indexed Asset Contracts (`@wa2port/engine`)

Because `Wa2Engine.kt` calls `assets.exists()` and `assets.audio()` synchronously inside VM opcodes (`Wa2Engine.kt:400, 573-596, 612-666, 706, 723`), `Wa2Assets.open(source)` builds a synchronous in-memory `AssetIndex` (scanning directory listings + reading all KCAP/LAC TOCs once at startup) and preloads `script.pak` + `ck-gal.pak` whole (~10 MB total). Consequently, **`Wa2Engine` is 100% synchronous** with zero `"LoadingScene"` yields:

```ts
export interface ResourceEntry {
  readonly name: string;
  readonly lowerName: string;
  readonly isDirectory: boolean;
  readonly size: number;
}

export interface ResourceSlice {
  readonly relPath: string;               // e.g. "VOICE.PAK" or "IC/BGM.PAK" or "BGM/BGM_001.ogg"
  readonly offset: number;                // safe int <= 2^53-1 (supports >4 GB)
  readonly length: number;
  readonly name: string;
}

/**
 * Lives ONLY on the main thread across all platforms:
 * - Android: `fetch(baseUrl + relPath + '?start=<n>&end=<m>')` against `https://localhost/_wa2_asset_/`
 *   with NO `Range:` header on the wire (M0 Android WebView finding: `AndroidStreamReaderURLLoader`
 *   rejects HTTP `Range:` on `>2 GiB` streams because it calls `skip(start)` + 32-bit `available()`,
 *   closing the stream early; `Wa2AssetRangeHandler` returns `206 Partial Content` + `Content-Range`
 *   backed by 64-bit `FileChannel.position(start)`, while also honoring standard `Range:` headers
 *   for direct callers).
 * - iOS: `fetch(baseUrl + relPath, { headers: { Range: 'bytes=<n>-<m>' } })` against `capacitor://localhost/_wa2_asset_/`.
 * - Web: `File.slice(offset, offset + length).arrayBuffer()`.
 * Workers never call `fetch` or hold `ResourceSource`; they request ranges through the main-thread I/O proxy.
 */
export interface ResourceSource {
  readonly kind: 'capacitor-android' | 'capacitor-ios' | 'web-fsa' | 'web-filelist' | 'memory';
  readonly displayLabel: string;
  listDir(relDir: string): Promise<readonly ResourceEntry[]>;
  stat(relPath: string): Promise<{ size: number } | null>;
  readRange(relPath: string, offset: number, length: number): Promise<Uint8Array>;
  /** Main-thread-only URL for native `<video>` playback of loose `mvNN.mp4` files (never used from Workers). */
  toRangeUrl?(relPath: string): string | null;
  close(): Promise<void>;
}

export interface Wa2AssetsApi {
  readonly isValid: boolean;
  /** Synchronous lookups backed by in-memory AssetIndex built during Wa2Assets.open(). */
  exists(dir: string, name: string): boolean;
  audio(group: string, name: string): ResourceSlice | null;
  movie(stem: string, variant?: 0 | 1): { relPath: string; size: number } | null;
  looseMovieMp4(stem: string): { relPath: string; size: number } | null;
  allPakFiles(): readonly { relPath: string; size: number }[];
  /** Async byte payload reads (uses readRange; never buffers whole multi-GB PAKs). */
  read(dir: string, name: string): Promise<Uint8Array | null>;
  readRange(relPath: string, offset: number, length: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface Wa2EngineApi {
  start(sceneName: string): boolean;
  startReplay(slotNumber: number, fallbackScript?: string): boolean;
  update(deltaMs: number): WaitState | null;
  advance(): void;
  choose(index: number): void;
  movieFinished(): void;
  drainEvents(): EngineEvent[];
  resolve(ref: LineRef): DialogueLine;
  plain(text: RichText | null, lang: TextLang, ruby?: boolean): string;
  save(thumbnailBase64?: string | null): SaveData;
  load(data: SaveData): void;

  readonly scene: string;
  readonly stage: StageState;
  readonly currentLine: DialogueLine | null;
  readonly choices: readonly ChoiceOption[];
  readonly backlog: readonly LineRef[];
  readonly wait: WaitState | null;
  readonly isEnded: boolean;
  readonly willAutoAdvance: boolean;
  skipMode: SkipMode;
  skipUnread: boolean;
  replayMode: number;
  eroMode: number;
  readonly system: SystemData;
}
```

### c.3 Settings, AI Config, HTTP Transport & Feedback Contracts (`@wa2port/engine`, `@wa2port/platform`)

```ts
export type AiProviderType = 'gemini-api' | 'vertex-ai' | 'openai-compatible';
export type ProxyAuthStyle = 'x-goog-api-key' | 'bearer' | 'query-key';
export type VertexAuthMode = 'service-account' | 'access-token' | 'express-api-key';

/** Persisted inside settings.json — strictly ZERO secrets (API keys & extraHeaders live in secure store). */
export interface AiProviderConfig {
  readonly providerType: AiProviderType;       // default 'gemini-api'
  readonly geminiApiVersion: 'v1beta' | 'v1';  // default 'v1beta'
  readonly customBaseUrl: string;              // default ''
  readonly proxyAuthStyle: ProxyAuthStyle;     // default 'x-goog-api-key'
  readonly vertexProject: string;              // default ''
  readonly vertexLocation: string;             // default 'global'
  readonly vertexAuthMode: VertexAuthMode;     // default 'service-account'
  readonly model: string;                      // default 'gemini-3.5-flash-lite'
  readonly temperature: number;                // default 0.2
  readonly thinkingBudget: number;             // default -1 (-1 dynamic, 0 off, >0 tokens)
  readonly timeoutMs: number;                  // default 60_000
  readonly cacheEnabled: boolean;              // default true
}

/** Canonical v2 settings.json schema (Android Settings.kt:46-101 verbatim + v2 additions; zero secrets). */
export interface SettingsV2 {
  readonly textSpeed: number;                  // 45 (>=120 instant)
  readonly autoDelayMs: number;                // 1500
  readonly bgmVolume: number;                  // 70 (0..100)
  readonly seVolume: number;                   // 80 (0..100)
  readonly voiceVolume: number;                // 100 (0..100)
  readonly skipAll: boolean;                   // false
  readonly appLanguage: AppLanguage;           // 'SYSTEM'
  readonly lang: DisplayLang;                  // 'BOTH'
  readonly furiganaMode: FuriganaMode;         // 'ALL'
  readonly windowMode: WindowMode;             // 'ADV'
  readonly windowOpacity: number;              // 70 (Int %)
  readonly textScale: number;                  // 100 (70..150)
  readonly deckTextScale: number;              // 100 (70..150)
  readonly assetPath: string | null;           // read-only display label
  readonly importTreeUri: string | null;
  readonly ai: AiProviderConfig;
  readonly aiPersonaId: string;                // 'kazusa' | 'setsuna' | 'custom'
  readonly aiCustomPersonaName: string;
  readonly aiCustomPersonaSoul: string;
  readonly aiTapToAnalyze: boolean;            // false
  readonly galleryShowAll: boolean;            // false
  readonly viewedMovies: readonly string[];
  readonly aiPrefetchEnabled: boolean;         // false
  readonly aiPrefetchDailyLimit: number;       // 300
  readonly agentFeedbackEmail: string;         // ''
  readonly cloudSyncAutoEnabled: boolean;      // true
  readonly orientation: OrientationMode;       // 'PORTRAIT'
  readonly portraitDefaultMigrated: boolean;   // true
  readonly movieQuality: 'AUTO' | 'HD' | 'SD'; // 'AUTO'
  readonly movieAutoSdResolved: boolean | null;// persisted benchmark outcome
  readonly webGoogleClientId: string;          // '' (overridden by VITE_WA2_WEB_CLIENT_ID if blank)
}

export interface HttpRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PROPFIND' | 'MKCOL' | 'HEAD';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly followRedirects?: boolean;          // default false; forced false when auth/credentials present
  readonly timeoutMs?: number;                 // default 60_000
  readonly maxResponseBytes?: number;          // default 33_554_432 (32 MiB)
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>; // lowercased keys
  readonly bodyBytes: Uint8Array;
  readonly bodyText: string;                   // lazily UTF-8 decoded
}

export interface HttpTransport {
  send(req: HttpRequest, signal?: AbortSignal): Promise<HttpResponse>;
}

export interface FeedbackPayload {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly diagnosticLog: string;
  readonly attachmentDataUrls?: readonly string[];
}

export interface LegacyMigrationReport {
  readonly performed: boolean;
  readonly fromPlatform: 'android' | 'ios' | 'none';
  readonly migratedSecretCount: number;
  readonly syncStatesNormalized: number;
  readonly legacyVertexProjectReset: boolean;
  readonly error?: string;
}

export interface ApkReleaseCheckResult {
  readonly hasUpdate: boolean;
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly releaseNotes: string;
  readonly htmlUrl: string;
  readonly apkUrl: string | null;
  readonly apkName: string | null;
  readonly apkSize: number;
  readonly expectedSha256: string | null;      // parsed from SHA256SUMS.txt asset if published
}

export interface Wa2PortOtaClient {
  getStatus(): Promise<OtaStatus>;
  confirmBootHealthy(): Promise<void>;
  applyPendingUpdate(): Promise<{ applied: boolean }>;
  resetToBundled(): Promise<void>;
}

export interface OtaStatus {
  readonly bundledVersion: string;
  readonly activeWebVersion: string;
  readonly pendingWebVersion: string | null;
  readonly nativeBridgeVersion: number;
  readonly state: 'bundled' | 'active-ota' | 'pending-restart' | 'rolled-back';
  readonly lastError: string | null;
}

export interface AndroidApkUpdaterClient {
  checkForUpdate(customUpdateUrl?: string): Promise<ApkReleaseCheckResult>;
  downloadAndVerifyApk(
    release: ApkReleaseCheckResult,
    onProgress?: (bytes: number, totalBytes: number) => void,
  ): Promise<{ path: string; sha256: string }>;
  installApk(path: string): Promise<{ status: 'launched' | 'needs_permission' }>;
  getPendingInstall(): Promise<{ path: string | null; version: string | null }>;
}
```

### c.4 Exact Native Plugin Contracts (`Wa2Native` — 15 Methods, Nothing Else)

```ts
export interface FolderImportProgress {
  readonly transferId: string;                 // 'game-folder-import'
  readonly phase: 'scanning' | 'copying' | 'verifying' | 'done' | 'cancelled';
  readonly currentFile: string;
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly bytesDone: number;
  readonly bytesTotal: number;
}

export interface DownloadProgressEvent {
  readonly transferId: string;
  readonly bytes: number;
  readonly totalBytes: number;
}

export interface ResourceRootInfo {
  readonly available: boolean;
  readonly displayLabel: string | null;
  readonly baseUrl: string | null;             // Android: https://localhost/_wa2_asset_/ ; iOS: capacitor://localhost/_capacitor_file_<encoded>/
  readonly source: 'legacy-asset-path' | 'external-files' | 'local-tmp' | 'documents' | 'bookmark' | 'none';
}

export interface LegacyExportResult {
  readonly platform: 'android' | 'ios';
  readonly hasLegacyData: boolean;
  readonly settingsJson: string | null;
  readonly aiSettingsJson: string | null;      // iOS ai_settings.json
  readonly aiControllerPrefsJson: string | null;// iOS ai_controller_prefs.json
  /** Normalized canonical secret key -> plaintext secret. NEVER logged anywhere. */
  readonly secrets: Readonly<Record<string, string>>;
  readonly prefs: {
    readonly agentFeedbackEmail?: string;
    readonly aiTapToAnalyze?: boolean;
    readonly hasGameFolderBookmark?: boolean;
    readonly gameFolderDisplayName?: string;
  };
}

/** Exact 15-method cross-platform custom plugin surface (no additional methods). */
export interface Wa2NativePlugin {
  importGameFolder(): Promise<ResourceRootInfo>;
  getResourceRoot(): Promise<ResourceRootInfo>;
  /** Jailed strictly to native-resolved resource root; rejects .. / symlinks escaping root. */
  listResources(options?: { subdir?: string }): Promise<{ entries: readonly ResourceEntry[] }>;

  setKeepAwake(options: { enabled: boolean }): Promise<void>;
  setOrientation(options: { mode: OrientationMode }): Promise<void>;
  setImmersive(options: { enabled: boolean }): Promise<void>;

  authSession(options: { url: string; callbackScheme: string }): Promise<{ callbackUrl: string }>;

  secureGet(options: { key: string }): Promise<{ value: string | null }>;
  secureSet(options: { key: string; value: string }): Promise<void>;
  secureRemove(options: { key: string }): Promise<void>;

  /** Strictly read-only export of v1.x files, Keystore/Keychain secrets, and native prefs. */
  legacyExport(): Promise<LegacyExportResult>;
  /** Deletes legacy plaintext secrets / Keychain / SharedPreferences copies AFTER TS verify+commit. */
  markLegacyMigrated(): Promise<void>;

  /** Native HTTP (OkHttp on Android, URLSession delegate on iOS). Replaces CapacitorHttp. */
  httpRequest(options: {
    method: HttpRequest['method'];
    url: string;
    headers?: Record<string, string>;
    bodyBase64?: string;
    followRedirects?: boolean;                 // default false
    timeoutMs?: number;
    maxResponseBytes?: number;
  }): Promise<{ status: number; headers: Record<string, string>; bodyBase64: string }>;

  /**
   * Streaming resumable .part download jailed to app data root (e.g. ai_pack/wa2-ai-pack-v1.wa2ai).
   * Follows <= 5 HTTPS-only redirects ONLY when no credential headers are present (AppUpdater.kt:24).
   */
  downloadFile(options: {
    transferId: string;
    url: string;
    destRelPath: string;
    resume: boolean;
    expectedSize?: number;
    sha256?: string;
    headers?: Record<string, string>;
  }): Promise<{ size: number; sha256: string }>;

  /** Cancels an active downloadFile transfer OR active SAF importGameFolder ('game-folder-import'). */
  cancelDownload(options: { transferId: string }): Promise<{ cancelled: boolean }>;

  addListener(eventName: 'importProgress', cb: (ev: FolderImportProgress) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'downloadProgress', cb: (ev: DownloadProgressEvent) => void): Promise<PluginListenerHandle>;
}

/** Signed Web OTA plugin (Android + iOS; background check at launch, passive UI status only). */
export interface Wa2PortOtaPlugin {
  getStatus(): Promise<OtaStatus>;
  checkAndDownload(): Promise<{ status: 'up-to-date' | 'downloaded' | 'requires-native-update' | 'error'; webVersion?: string; error?: string }>;
  applyPendingUpdate(): Promise<{ applied: boolean }>;
  confirmBootHealthy(): Promise<void>;
  resetToBundled(): Promise<void>;
}

/** Android-only APK updater plugin (not registered on iOS). */
export interface Wa2AndroidUpdaterPlugin {
  downloadAndVerifyApk(options: {
    url: string;
    version: string;
    expectedSize: number;
    expectedSha256?: string;
  }): Promise<{ path: string; sha256: string }>;
  installApk(options: { path: string }): Promise<{ status: 'launched' | 'needs_permission' }>;
  getPendingApkInstall(): Promise<{ path: string | null; version: string | null }>;
  addListener(eventName: 'apkDownloadProgress', cb: (ev: { bytes: number; totalBytes: number }) => void): Promise<PluginListenerHandle>;
}

/** Platform-native feedback & native log collector plugin. */
export interface Wa2FeedbackPlugin {
  collectNativeLogs(options?: { minutes?: number }): Promise<{ text: string }>;
  /** Android only: FeedbackEmailTargetResolver + FileProvider cacheDir/feedback/. */
  sendFeedbackEmail?(options: { to: string; subject: string; body: string; logText: string; attachmentDataUrls?: string[] }): Promise<{ launched: boolean; channel: string }>;
  /** iOS only: VibeFeedbackKit native modal sheet (Mail / Share / Gmail). */
  presentFeedbackSheet?(options: { appVersion: string; defaultRecipient?: string; diagnosticLog: string }): Promise<{ launched: boolean; channel: string }>;
}
```

### c.5 `PlatformServices`, Renderer, Audio & Movie Worker Contracts

```ts
export interface PlatformCapabilities {
  readonly platform: 'android' | 'ios' | 'web';
  readonly supportsNativeOta: boolean;           // android: true, ios: true, web: false
  readonly supportsApkUpdate: boolean;           // android: true, ios: false, web: false
  readonly supportsOrientationLock: boolean;     // android: true, ios: true, web: false
  readonly supportsImmersiveMode: boolean;       // android: true, ios: true, web: fullscreen
  readonly supportsNativeFeedbackSheet: boolean; // ios: true
  readonly supportsNativeFeedbackEmail: boolean; // android: true
  readonly supportsCorsBypassHttp: boolean;      // android/ios: true (Wa2Native.httpRequest), web: false
  readonly defaultGoogleClientId: string;        // android/ios: existing ID; web: VITE_WA2_WEB_CLIENT_ID || ''
}

export interface PlatformServices {
  readonly capabilities: PlatformCapabilities;
  readonly appVersion: string;                   // "2.0.0"
  readonly buildNumber: number;                  // 200
  readonly http: HttpTransport;

  readTextFile(relPath: string): Promise<string | null>;
  writeTextFileAtomic(relPath: string, content: string): Promise<void>;
  readBinaryFile(relPath: string): Promise<Uint8Array | null>;
  writeBinaryFileAtomic(relPath: string, data: Uint8Array): Promise<void>;
  deleteFile(relPath: string): Promise<void>;
  listFiles(relDir: string): Promise<string[]>;
  statFile(relPath: string): Promise<{ size: number; mtimeMs: number } | null>;
  downloadFileWithResume(opts: {
    transferId: string;
    url: string;
    destRelPath: string;
    expectedSize?: number;
    sha256?: string;
    headers?: Record<string, string>;
    onProgress?: (bytes: number, totalBytes: number) => void;
    signal?: AbortSignal;
  }): Promise<{ size: number; sha256: string }>;

  getResourceSource(): Promise<ResourceSource | null>;
  pickOrImportGameFolder(onProgress?: (p: FolderImportProgress) => void): Promise<ResourceSource | null>;
  cancelFolderImport(): Promise<void>;

  secureGet(key: string): Promise<string | null>;
  secureSet(key: string, value: string): Promise<void>;
  secureRemove(key: string): Promise<void>;
  runLegacyMigrationIfNeeded(): Promise<LegacyMigrationReport>;

  openAuthSession(url: string, callbackScheme: string): Promise<{ callbackUrl: string }>;
  setKeepAwake(enabled: boolean): Promise<void>;
  setOrientation(mode: OrientationMode): Promise<void>;
  setImmersive(enabled: boolean): Promise<void>;
  onLifecycleChange(cb: (state: 'active' | 'background') => void): () => void;
  onHardwareBack(cb: () => boolean): () => void;

  readonly ota?: Wa2PortOtaClient;
  readonly apkUpdater?: AndroidApkUpdaterClient;
  collectDiagnosticLog(maxMinutes?: number): Promise<string>;
  submitFeedback(payload: FeedbackPayload): Promise<{ launched: boolean; channel: string }>;
}

export interface StageRenderer {
  attach(canvas: HTMLCanvasElement): void;
  detach(): void;
  setStage(stage: StageState): Promise<void>;
  renderFrame(nowMs: number): void;
  renderMovieFrame(frame: Yuv420Frame): void;
  clearMovieFrame(): void;
  /** Returns 320x180 JPEG q80 Base64 (SaveStore.kt:187-196). */
  captureThumbnail(): string | null;
  trimMemory(targetBytes: number): void;
  getMemoryStats(): { gpuBytes: number; cpuBytes: number; budgetBytes: number; textureCount: number };
}

export interface Wa2AudioEngine {
  unlock(): Promise<void>;
  /** Volumes are 0..100 Ints matching SettingsV2 (AudioEngine.kt:79-85 scales to 0..1). */
  setVolumes(bgm: number, se: number, voice: number): void;
  handle(event: EngineEvent): void;
  replayVoice(ref: VoiceRef): void;
  readonly isVoicePlaying: boolean;
  pause(): void;
  resume(): void;
  stopAll(): void;
  getMemoryStats(): { pcmLruBytes: number; streamRingBytes: number; budgetBytes: number };
  dispose(): void;
}

export interface Yuv420Frame {
  readonly width: number;
  readonly height: number;
  readonly sarNum: number;        // 1 (HD) or 40 (SD)
  readonly sarDen: number;        // 1 (HD) or 33 (SD)
  readonly ptsMs: number;
  readonly yStride: number;
  readonly uvStride: number;
  readonly y: Uint8Array;
  readonly u: Uint8Array;
  readonly v: Uint8Array;
}

/**
 * Shared main-thread I/O proxy protocol used by ALL workers (image decode, audio decode, movie demux/decode).
 * Workers NEVER fetch `/_wa2_asset_/` or read files directly.
 * Per-worker backpressure bounds enforced by the main-thread proxy:
 *   - MAX_INFLIGHT_READS_PER_WORKER = 4
 *   - MAX_READ_BYTES = 8 * 1024 * 1024 (8 MiB)
 */
export const WORKER_IO_MAX_INFLIGHT = 4;
export const WORKER_IO_MAX_READ_BYTES = 8 * 1024 * 1024;

export type WorkerIoErrorCode =
  | 'NOT_FOUND'
  | 'OUT_OF_RANGE'
  | 'LIMIT_EXCEEDED'
  | 'ABORTED'
  | 'IO_ERROR';

// Worker -> Main Thread
export interface WorkerIoReadRequest {
  readonly type: 'read';
  readonly id: number;
  readonly path: string;          // relative path under WA2 resource root
  readonly offset: number;        // safe int <= 2^53-1 (supports >4 GiB)
  readonly length: number;        // 1 .. WORKER_IO_MAX_READ_BYTES
}

// Main Thread -> Worker (`buffer` transferred via postMessage transferList)
export type WorkerIoReadReply =
  | { readonly type: 'readResult'; readonly id: number; readonly buffer: ArrayBuffer }
  | { readonly type: 'readError'; readonly id: number; readonly code: WorkerIoErrorCode };

// Main Thread -> Movie Worker (NO direct Worker fetch, NO Asyncify!)
export type MovieWorkerCommand =
  | { type: 'open'; id: number; path: string; fileSize: number }
  | { type: 'pull'; targetPtsMs: number; skipToNextKeyframe: boolean }
  | { type: 'benchmark'; path: string; fileSize: number; maxFrames: number }
  | { type: 'close' }
  | WorkerIoReadReply;

export type MovieWorkerMessage =
  | { type: 'opened'; id: number; width: number; height: number; sarNum: number; sarDen: number; durationMs: number; sampleRate: number; channels: number }
  | { type: 'videoFrame'; frame: Yuv420Frame; decodeMs: number; isKeyframe: boolean }
  | { type: 'audioChunk'; ptsMs: number; sampleRate: number; channels: number; pcmInterleavedF32: Float32Array }
  | { type: 'benchmarkResult'; framesDecoded: number; avgMs: number; p95Ms: number; recommendSd: boolean }
  | { type: 'eof' }
  | { type: 'error'; message: string }
  | WorkerIoReadRequest;
```

---

## (d) Storage & Data-Migration Matrix

### d.1 Exact Storage Inventory Across All Platforms

| Data Category | Android v1.4.23 (`com.wa2port.android`) | iOS v1.4.33 (`com.wa2port.ios`) | v2.0.0 Native (Android / iOS) | v2.0.0 Web (`host-web`) |
|---|---|---|---|---|
| **App Settings** | `filesDir/settings.json` *(UPPERCASE enums; **contains plaintext AI keys & `extraHeaders`**)* | `Application Support/WA2Port/settings.json` *(lowercase enums + `cloudAutoSync` + `aiTapToAnalyze`/`aiPrefetch*`)* + `ai_settings.json` *(contains plaintext `extraHeaders`, `timeoutSeconds`, `personaId`)* + `ai_controller_prefs.json` | `filesDir/settings.json` (Android) / `Application Support/WA2Port/settings.json` (iOS) — **Android `Settings.kt` v2 schema, ZERO secrets** | IDB/OPFS app-data `settings.json` |
| **Global System State** | `filesDir/system.json` | `Application Support/WA2Port/system.json` | **Same path in-place** (zero copy) | IDB/OPFS `system.json` |
| **Save Slots & Locks** | `filesDir/saves/{auto,quick,quick.prev,undo,slot_01..36}.json`, `locks.json`, `*.lock` | `Application Support/WA2Port/saves/{...}` | **Same path in-place** (zero copy) | IDB/OPFS `saves/*` |
| **Conflict Backups** | `filesDir/saves_conflicts/` | `Application Support/WA2Port/saves_conflicts/` | **Same path in-place** | IDB/OPFS `saves_conflicts/` |
| **Cloud Sync Baselines** | `filesDir/sync_state.json`, `sync_state_webdav.json` (`entries{}` per `SyncModels.kt:60-78`) | `Application Support/WA2Port/sync_state*.json` (`files{}` + `schemaVersion` per `CloudSyncEngine.swift:77-83`) | **Normalized in-place to canonical `entries{}` schema** during step 4 of migration | IDB/OPFS `sync_state*.json` |
| **AI Cache** | `filesDir/ai_cache/` | `Library/Caches/explain/ex_<sha256>.json` | Android: `filesDir/ai_cache/`; iOS: `Application Support/WA2Port/ai_cache/` *(ephemeral cache)* | IndexedDB `wa2port_ai_cache` |
| **Offline AI Pack** | `filesDir/ai_pack/wa2-ai-pack-v1.wa2ai` + `pack-info.json` + `.part` | `Documents/ai_pack/wa2-ai-pack-v1.wa2ai` + `pack-info.json` + `.part` | **Same paths preserved** | OPFS `/wa2port/ai_pack/wa2-ai-pack-v1.wa2ai` *(populated via local `.wa2ai` file import; no GitHub download on Web due to CORS)* |
| **Game PAK Folder** | `settings.assetPath` (optional legacy custom path), `getExternalFilesDir(null)/wa2` (SAF target), fallback `/data/local/tmp/wa2` | `UserDefaults["wa2port.gameFolderBookmark"]` (security-scoped bookmark) or `Documents/wa2/` (`UIFileSharingEnabled=true`) | **Same paths & bookmark preserved in-place (ZERO copying; resolved natively in `AssetLocator.candidates` order — legacy `settings.assetPath` validated outside app data dir, then `externalFilesDir/wa2`, then `/data/local/tmp/wa2`; never JS-settable)** | Zero-copy FSA `FileSystemDirectoryHandle` in IDB or session `FileList` (**no OPFS copy of game data**) |
| **Sync & AI Secrets** | `SharedPreferences("wa2port_gdrive_sync_secrets")["oauth_credentials_v1"]` = Base64(`12B IV \|\| ciphertext`) via **Keystore alias `wa2port_gdrive_sync_aes_gcm_v1`**; AI keys & `extraHeaders` plaintext in `settings.json` | **Keychain** (`kSecClassGenericPassword`, `AfterFirstUnlockThisDeviceOnly`):<br>• `com.wa2port.ios.ai` (5 keys): `geminiApiKey`, `vertexServiceAccountJson`, `vertexAccessToken`, `vertexApiKey`, `openAIApiKey`<br>• `com.wa2port.ios.gdrive-sync` (14 keys): `clientId`, `clientSecret`, `accessToken`, `refreshToken`, `expiresAtMs`, `accountEmail`, `accountName`, `syncProvider`, `webdavUrl`, `webdavUsername`, `webdavPassword`, `webdavConnected`, `webdavETagTrustScope`, `webdavETagTrustValue`<br>+ plaintext `extraHeaders` in `ai_settings.json` | Unified `Wa2Native.secureGet/Set/Remove`:<br>• Android: Keystore alias `wa2port_v2_secrets_aes_gcm_v1` in `SharedPreferences("wa2port_v2_secrets")`<br>• iOS: Keychain service `com.wa2port.ios.v2` (`AfterFirstUnlockThisDeviceOnly`) | AI & WebDAV secrets in IDB (browser-scoped notice); **Google GIS OAuth access token in memory ONLY** (never persisted) |
| **Misc Native Prefs** | `SharedPreferences("wa2port_agent_feedback")["agent_feedback_email"]`; `SharedPreferences("wa2port_update")["pending_install_after_permission"]` | `UserDefaults.standard`: `wa2port.gameFolderBookmark`, `wa2.aiTapToAnalyze`, `wa2.agentFeedbackEmail` | Migrated to v2 `settings.json` (`wa2port.gameFolderBookmark` stays natively managed by `Wa2NativePlugin.swift`) | `settings.json` |
| **APK Updates & Feedback Staging** | `cacheDir/updates/wa2port-<ver>.apk`, `cacheDir/feedback/` (`FileProvider`) | `tmp/feedback/` (24h lazy purge), `Application Support/WA2Port/diag/last_crash.txt` | **Same paths preserved** | N/A |
| **Web OTA Bundles** | N/A | N/A | Android: `filesDir/vibe_ota/`; iOS: `Application Support/WA2Port/vibe_ota/` (strictly blocked from `Filesystem` & `/_capacitor_file_`) | SW Cache Storage (`wa2port-shell-v2.0.0`) |

### d.2 Is `legacyExport()` Needed? — **YES (Mandatory on Both iOS and Android, Strictly Crash-Safe)**

- **iOS**: Mandatory — JS cannot read the 19 Keychain keys across `com.wa2port.ios.ai` and `com.wa2port.ios.gdrive-sync`, cannot resolve `UserDefaults["wa2port.gameFolderBookmark"]` or `wa2.aiTapToAnalyze`/`wa2.agentFeedbackEmail`, and must merge `settings.json`, `ai_settings.json` (lifting plaintext `extraHeaders`!), and `ai_controller_prefs.json` plus normalize `sync_state*.json` (`files{}` → `entries{}`). Mounting iOS `Directory.Data` at `Application Support/WA2Port/` preserves all saves and `system.json` in place.
- **Android**: Mandatory — JS cannot decrypt `wa2port_gdrive_sync_secrets`/`oauth_credentials_v1` (Keystore alias `wa2port_gdrive_sync_aes_gcm_v1`) or read `wa2port_agent_feedback`, and must lift plaintext AI keys & `extraHeaders` out of `filesDir/settings.json` into Keystore-backed `Wa2Native.secureSet`.

#### Crash-Safe, Idempotent 6-Step Migration Protocol (`packages/platform/src/legacy-migration.ts`)

If the process crashes at ANY step `1..5`, re-launching replays cleanly with **zero secret loss** because legacy data is NEVER deleted until Step 6:

1. **Read-Only Native Export**: Check `migration_v2.json` sentinel (`schema === 2 && completed === true`). If absent, call `Wa2Native.legacyExport()` — strictly **read-only** on both Android and iOS (zero file/Keychain/Keystore/SharedPreferences mutations).
2. **Secure Write + Read-Back Verify**: For every non-empty secret in `export.secrets` (`ai.geminiApiKey`, `ai.vertexServiceAccountJson`, `ai.vertexAccessToken`, `ai.vertexApiKey`, `ai.openAIApiKey`, `ai.extraHeaders`, `sync.oauthCredentialsJson`, `sync.webdavCredentialsJson`), call `Wa2Native.secureSet(k, v)` followed immediately by `Wa2Native.secureGet(k)` asserting exact byte/string equality. On any failure or mismatch, abort migration and retry next launch (legacy copies remain untouched).
3. **Normalize & Atomically Write Secret-Free `settings.json`**:
   - Parse Android `settings.json` or merge iOS `settings.json` + `ai_settings.json` + `ai_controller_prefs.json` + `UserDefaults`/`SharedPreferences` mirrors (`cloudAutoSync` → `cloudSyncAutoEnabled`, lowercase enums → UPPERCASE, `timeoutSeconds * 1000` → `timeoutMs`, preserve iOS `skipAll` & `deckTextScale`, honor `portraitDefaultMigrated`).
   - **Legacy `vertexProject` Reset Rule**: Compute `sha256(vertexProject.trim().toLowerCase())`; if and only if it equals `669f0876c372d3cb4896bc947fe6fb2f5ad67ceb6aa01327d29d4b233b92ab67`, reset `vertexProject` to `""` (never embedding the legacy string literal in v2 source code).
   - Atomically write secret-free `SettingsV2` JSON to `settings.json`.
4. **Normalize `sync_state.json` & `sync_state_webdav.json`**:
   - If either file uses iOS `CloudSyncEngine.swift:77-83` shape (`files: Record<string, SyncFileBaseline>`, `schemaVersion`), transform atomically to canonical Android `SyncModels.kt:60-78` shape (`version: 1`, `entries: Record<string, SyncBaselineEntry>`, preserving `serverUrl`, `rootFolderId`, `savesFolderId`).
5. **Commit Migration Sentinel**: Atomically write `migration_v2.json` (`{ schema: 2, completed: true, fromPlatform, migratedAtMs }`).
6. **Cleanup Legacy Copies (`Wa2Native.markLegacyMigrated()`)**: Only after Steps 2–5 succeed and commit, invoke `markLegacyMigrated()` to delete legacy Keychain items (`com.wa2port.ios.ai`, `com.wa2port.ios.gdrive-sync`), legacy SharedPreferences (`wa2port_gdrive_sync_secrets`, `wa2port_agent_feedback`), legacy iOS `ai_settings.json` / `ai_controller_prefs.json` / `wa2.aiTapToAnalyze` / `wa2.agentFeedbackEmail` (keeping `wa2port.gameFolderBookmark` active for `Wa2NativePlugin.swift`).

> **Zero-Leak Logging Rule**: Native bridge dispatchers (`CapacitorBridge.swift`, Android plugin layer), `Wa2DiagLog`, and `Wa2Feedback` log collectors MUST NEVER log arguments or return payloads of `legacyExport`, `secureGet`/`secureSet`/`secureRemove`, `authSession`, or `httpRequest` headers/bodies. Verified by dedicated unit tests on both TS and native sides.

### d.3 Exact Android Updater Asset, Checksum & Signature Expectations

Extracted directly from `core/src/main/kotlin/com/wa2port/core/update/{AppUpdater,ReleaseInfo,UpdateEndpointConfig,DirectInstallCoordinator}.kt` and `app/src/main/java/com/wa2port/android/update/UpdateController.kt`:

1. **What v1.4.23 (in the wild) checks when auto-updating to v2.0.0**:
   - Endpoint (`UpdateEndpointConfig.kt:13-22`): empty → `https://api.github.com/repos/codescv/wa2port/releases/latest`; ending in `/` → proxy prefix prepended to API + asset URLs; anything else → full URL of a GitHub-compatible latest-release JSON (asset URLs used verbatim — this full-URL mode is what local mock tests use!).
   - Asset selection (`ReleaseJson.pickApk`): Priority 1 `^wa2port-.*-release\.apk$` (case-insensitive) → **MUST publish `wa2port-v2.0.0-release.apk`** (Priority 2: `app-release.apk`; Priority 3: first `.apk`).
   - **No `.sha256` sidecar in v1.4.23**: `AppUpdater.downloadApk` checks: `Accept-Encoding: identity`, HTTP `200`, `Content-Type` NOT `text/html*`, `<= 5` redirects, no HTTPS→HTTP downgrade, 512 MiB cap, exact byte match vs HTTP `Content-Length` (if >0) AND GitHub asset `size` (`expectedSize`, if >0), ZIP magic `PK\x03\x04`, complete `ZipFile` containing `AndroidManifest.xml`, atomic `.tmp` → `cacheDir/updates/wa2port-2.0.0.apk`.
   - `UpdateController.validateApk`: `PackageManager.getPackageArchiveInfo` succeeds, `packageName == "com.wa2port.android"`, `versionCode > installedVersionCode` (`200 > 32`).
   - Android OS `PackageInstaller` enforces signing certificate match: SHA-1 `F5:D0:CC:CF:DA:49:44:0B:BB:54:22:CB:88:0F:C8:C6:81:66:A6:54`.
   - `DirectInstallCoordinator`: `canRequestPackageInstalls()` handoff via `wa2port_update/pending_install_after_permission` + post-death restore.
2. **What v2.0.0's `Wa2AndroidUpdaterPlugin` adds**:
   - Release JSON fetch uses `Wa2Native.httpRequest`; download + validation runs natively in `Wa2AndroidUpdaterPlugin` + `ApkUpdaterSupport.java` + `ApkSignatureValidator.java` (verifies downloaded APK's signing cert SHA-256 equals currently installed app's cert BEFORE launching installer, plus verifies `SHA256SUMS.txt` when published alongside `wa2port-v2.0.0-release.apk`).

### d.4 Cloud-Sync Wire Compatibility (`WA2Port Sync/`) & Web Drive Scope

1. **Remote Layout (100% compatible with v1.4.23 Android & v1.4.33 iOS)**:
   - `WA2Port Sync/system.json` (union merge: `gflags[1024]` max/non-zero wins, `read` Base64 Java `BitSet.toByteArray()` bitwise OR, `cgFlags` sorted union, `bgmFlags` sorted union + `gflags[100+id]=1`).
   - `WA2Port Sync/saves/{auto,quick,slot_01..36,locks}.json` (`locks.json`: `{"version":1,"updatedAtMs":...,"lockedSlots":[...]}`; `>= 5000 ms` newer wins, else sorted union).
   - Never synced: `undo.json`, `quick.prev.json`, `*.lock`, `*.tmp`, `*.bak`, `saves_conflicts/*`, `settings.json`, `ai_cache/*`.
2. **Conflict Policy & `SaveData` Wire Stability (`CloudSyncCore.kt`, `SaveData.kt`)**:
   - `TIMESTAMP_TIE_GUARD_MS = 5000`; locked local slots never auto-overwritten by remote.
   - TS `SaveData.fromJson` ports `normalizeCrossPlatformSaveJson()` verbatim (`SaveData.kt:125-321`), accepting both Android and legacy iOS C++ saves; TS `SaveData.toJson` writes canonical Android `kotlinx.serialization` JSON (`WaitState` FQCN `type`, `Value` `type`, `audio.loops` `{ "<ch>": { "first": ..., "second": ... } }`).
3. **Google Drive on Web (`DRIVE_SCOPE = https://www.googleapis.com/auth/drive.file`, `SyncModels.kt:19`)**:
   - Because `drive.file` isolates app-created files **per Google Cloud project**, Web Drive sync can ONLY see and sync the mobile `WA2Port Sync/` folder when configured with a Web OAuth Client ID belonging to the **same Cloud project (`304560912778`)** with authorized JavaScript origins `https://codescv.github.io` and `http://localhost:5173`.
   - Ship build-time `VITE_WA2_WEB_CLIENT_ID` (default `""`) + Settings override; UI clearly explains the same-project requirement and positions **WebDAV** as the portable Web sync backend (noting CORS requirements on the user's WebDAV server).
   - **Web GIS Token Lifetime**: GIS access tokens are kept **in memory only** (never written to OPFS, `localStorage`, or IndexedDB). On expiry, attempt a silent re-request (`prompt: ''`); if that fails, transition UI to `"Sign in again"`. Auto-sync runs only while a valid in-memory token is present.
4. **Native HTTP & Download Security Policy (`http-policy.ts`, `Wa2NativePlugin.java`, `Wa2NativePlugin.swift`)**:
   - Applied uniformly across AI clients, Drive, WebDAV, offline pack downloads, and APK update checks:
     - **HTTPS only**; cleartext `http://` permitted ONLY for `localhost`, `127.0.0.1`, `10.0.2.2` (matching `network_security_config.xml` and `WebDavDriveClient.kt:84,126-131`).
     - **`Wa2Native.httpRequest` keeps `followRedirects = false` by default** (matching `WebDavDriveClient.kt:110-111`), and **hard-forbids redirects** whenever `Authorization`, `x-goog-api-key`, `api-key`, or `Cookie` headers are present (prevents credential exfiltration via 30x redirects).
     - **`Wa2Native.downloadFile` and Android `Wa2AndroidUpdater.downloadAndVerifyApk` follow `<= 5` HTTPS-only redirects ONLY when no credential headers are present** (matching `AppUpdater.kt:24`, required for GitHub Releases 302 asset redirects).
     - Strict `maxResponseBytes` ceiling (default 32 MiB for `httpRequest`); zero header/body logging.

---

## (e) Detailed Renderer, Audio, and FFmpeg/Vorbis WASM Movie Design

### e.1 Thread & Worker Split (Unified Main-Thread I/O Proxy)

> **Why Main-Thread I/O Proxy on All Platforms**: The M0 Android emulator spike proved that dedicated-Worker `fetch()` calls to `/_wa2_asset_/` bypass `WebViewClient.shouldInterceptRequest` on Android WebView (and that Android WebView's `AndroidStreamReaderURLLoader` breaks HTTP `Range:` headers on `>2 GiB` streams). Keeping `ResourceSource` exclusively on the main thread (Android: `?start=<n>&end=<m>` query params on `/_wa2_asset_/` with no `Range:` header; iOS: standard `Range:` header on `capacitor://localhost/_wa2_asset_/`; web: `File.slice`) gives **one unified worker I/O contract across Web, Android, and iOS**. Workers never fetch assets directly: they send `{ type: 'read', id, path, offset, length }` and receive `{ type: 'readResult', id, buffer }` (zero-copy transferred `ArrayBuffer`) or `{ type: 'readError', id, code }`. Each worker is bounded to **`<= 4` in-flight reads** and **`<= 8 MiB` per read**; movie and BGM streams prefetch ahead through this proxy to hide message-hop latency. Native builds never register the PWA Service Worker, and Android's `ServiceWorkerClient` continues returning `403` for `/_wa2_asset_/`.

| Thread / Worker | Owns | Rationale |
|---|---|---|
| **Main Thread** | React UI, synchronous `Wa2Engine` VM ticks, **`ResourceSource` & Worker I/O proxy**, WebGL2 draw (`StageRenderer`), WebAudio graph (`Wa2AudioEngine`), gesture arbitration | Sub-ms tap/reveal latency; zero async VM yield; guarantees Android/iOS WebView interception on `/_wa2_asset_/` and uniform Web `File.slice` handling. |
| **Image Decode Worker (`decode-worker.ts`)** | KCAP/Okumura LZSS + TGA/BMP decoding + **straight-to-premultiplied RGBA conversion** + AMP LUT parsing (`256`/`768`/`1280` B) + CN glyph atlas extraction + `wa2_furigana.bin` parsing (reads bytes via main-thread I/O proxy) | Keeps heavy 1280×720 LZSS+TGA decode off UI thread; transfers premultiplied `Uint8Array` (`ArrayBufferView`) directly for `gl.texImage2D`. |
| **Audio Decode Worker (`audio-decode-worker.ts`) + `AudioWorklet` (`stream-worklet.ts`)** | `wa2vorbis.wasm` streaming (`Open/Decode/Rewind` from `ios/Native/wa2_core/ogg_vorbis.{h,cc}`) + pure-TS RIFF WAV parser; prefetches Range chunks via main-thread I/O proxy (`<= 4` in-flight, `<= 8 MiB` each); feeds `AudioWorklet` ring buffers for clips `> 10 s` and decodes short clips `<= 10 s` | Eliminates ~139 MB single-BGM Float32 RAM spikes and 53 MB WAV spikes; unifies Android/iOS/Web on one exact Vorbis + I/O path. |
| **Movie Worker (`movie-worker.ts`)** | Pure-TS ASF demuxer (`packages/movie-wasm/src/asf/`) prefetching Range windows via main-thread I/O proxy + decode-only FFmpeg 7.0.2 WASM (`wa2movie.wasm`, no `libavformat`, no `AVIOContext`, no `ASYNCIFY`) | Zero direct Worker fetch, zero blocking sync I/O, zero `SharedArrayBuffer`/COOP requirement; transfers YUV420p planes + Float32 PCM cleanly. |

### e.2 WebGL2 `1280×720` Premultiplied-Alpha Renderer (`<= 128 MB` Textures)

1. **Exact `StageComposer.kt` & `StageView.kt` Draw Order and Rules**:
   - Premultiply RGBA in `decode-worker.ts` and upload as `Uint8Array` (`ArrayBufferView`) with `gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)` (never relying on `ImageBitmap` premultiply flags). Composite using `gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)`.
   - Offscreen `1280×720` `RGBA8` FBOs (`fboCurrent`, `fboPrevious`). Inside `fboCurrent`:
     1. Clear opaque black `(0, 0, 0, 1)` (`StageComposer.kt:55`).
     2. **Background** (`stage.bg` from `stage.bgDir`), centered if smaller than `1280×720` (`StageComposer.kt:89-93`), graded by `stage.lut` (`StageComposer.kt:44`).
     3. **Standing Sprites**: `stage.sprites.sortedBy(order).takeLast(8)` (`StageComposer.kt:30, 39`), bottom-aligned at `Stage.HEIGHT` & horizontally centered at `640 + POSITION_X[position]`, scaled by `max(1, scale) / 256` (`StageComposer.kt:59-64`), brightness-multiplied by `clamp(bright, 0, 255) / 128` (`StageComposer.kt:65-69`), graded sequentially by `stage.spriteLut` then `stage.spriteEffectLut` (`StageComposer.kt:45`).
     4. **Script Bitmap Layers** *(BEFORE CG — `StageComposer.kt:40, 74-82`)*: filtered by `visible && alpha > 0`, sorted by `(layer, slot)`, drawn at `(x, y)` with `zoom` and `alpha / 255`, graded by `stage.lut`.
     5. **Event CG** *(AFTER layers — `StageComposer.kt:83`)*: `stage.cg` from `grp`, centered if smaller than `1280×720`, graded by `stage.lut`.
   - Presentation pass (`fboPrevious` → `fboCurrent` onto screen canvas):
     - **Transitions**: `CUT`, `FADE` (`mix(prev, curr, p)`), and **`MASK`** (`StageView.kt:341-347, 448`): `MASK_SOFTNESS = 0.25`:
       - Normal (dark-first): `alpha = clamp((p * (1.0 + 0.25) - grey) / 0.25, 0.0, 1.0)`
       - Reverse (bright-first): `alpha = clamp((grey - 1.0 + p * (1.0 + 0.25)) / 0.25, 0.0, 1.0)`
       - Reaches `0.0` at `p = 0` and `1.0` for all `grey ∈ [0, 1]` at `p = 1`; honors `flipX` / `flipY`.
     - **Stage Tint & Flash (`FB` / `F`, `StageView.kt:314-334`)**: Applied to stage picture only (never message window), per channel `v ∈ [0..255]`: `mul = min(1.0, 2.0 * v / 255.0)`, `add = clamp((2.0 * v - 256.0) / 255.0, 0.0, 1.0)`, `out = clamp(c * mul + add, 0.0, 1.0)`.
     - **Snow Weather (`StageView.kt:271, 412-444`)**: Active whenever **`stage.weather != null`** (160 flakes, seeded PRNG, parallax fall + sinusoidal drift).
     - **Stage Shake**: Offset capped at `MAX_SHAKE_PX = 24` (`StageView.kt:449`).

2. **AMP LUT Semantics (`AmpLut.kt:6-55`)**:
   - Parser supports all 3 file layouts (`AmpLut.kt:6-10, 20-29`):
     - `1280` B (`>= 4` tables): `T0` master curve folded after channel curve (`red[i] = T0[T1[i]]`, `green[i] = T0[T2[i]]`, `blue[i] = T0[T3[i]]`).
     - `768` B (`3` tables): direct `R, G, B`.
     - `256` B (`1` table): `T0` applied to all 3 channels.
   - Packed into a `256×1 RGBA8` LUT texture (`AmpLut.kt:46-55`).
   - **Semi-transparent pixel blending (`AmpLut.kt:33-43`)**: In `StageBlitShader`, un-premultiply `straight = tex.rgb / max(tex.a, 1e-5)`, look up `graded = vec3(lutR, lutG, lutB)`, blend by alpha on straight color `mixed = mix(straight, graded, tex.a)` (leaving `a == 0` untouched and `a == 1` fully graded), apply sprite `bright / 128`, then re-premultiply by `tex.a * uLayerAlpha`.

3. **Memory Budget**:
   - Hard ceiling: **textures `<= 128 MB`** on Android/Web (**`<= 96 MB`** active on iOS WKWebView, trimmed to `24 MB` immediately on background/visibility-hidden) + **audio `<= 48 MB`** (`<= 32 MB` short-clip PCM LRU + `<= 16 MB` stream ring buffers & decode scratch).

### e.3 Streaming WebAudio 3-Bus Engine (`<= 48 MB` Audio Budget)

Measured against the real WA2 archives: `BGM.PAK` contains 108 entries with the longest track running `361.8 s` at 48 kHz stereo (`~139 MB` uncompressed Float32 if decoded whole!), and `SE.PAK` contains 967/1132 RIFF WAV clips up to `53 MB`. Therefore:

1. **Unified Decode Pipeline (No `decodeAudioData` Vorbis Probe)**:
   - **Ogg Vorbis**: All `.ogg` clips decode through `wa2vorbis.wasm` compiled from `ios/Native/wa2_core/ogg_vorbis.{h,cc}` using its streaming `OggVorbisDecoder` (`Open` / `Decode` / `Rewind`) inside `audio-decode-worker.ts`.
   - **RIFF WAV**: Pure-TS streaming parser reads `fmt ` + `data` chunks directly in Range slices (supports PCM 8/16/24/32-bit & IEEE float32).
2. **Tiered Playback by Clip Duration (`10 s` Threshold)**:
   - **Long clips (`> 10 s` — all BGM tracks & long ambient SE)**: `audio-decode-worker.ts` prefetches `64 KiB` Range chunks ahead through the **main-thread I/O proxy** (`{ type: 'read' }` → transferred `ArrayBuffer`, `<= 4` in-flight, `<= 8 MiB` max) and feeds decoded `4096`-frame Float32 chunks into a per-channel `AudioWorklet` ring buffer (`~1.5 s` buffered ≈ `576 KB` per active channel). On `capacitor://`, load `stream-worklet.ts` via same-origin module URL with automatic `Blob` URL fallback (validated in **M0 Spike**).
   - **Short clips (`<= 10 s` — voice lines & short SE)**: Read via main-thread `ResourceSource.readRange`, decoded via `audio-decode-worker.ts` to `AudioBuffer`, played via `AudioBufferSourceNode`, and cached in `pcm-lru.ts` capped strictly at **`<= 32 MB`**.
3. **Exact `AudioEngine.kt` Semantics**:
   - **BGM (`AudioEngine.kt:136-158`)**: If `cur.key === e.loop`, only fade volume (`fadeTo(volume, e.fadeMs)`); otherwise fade out old track (`fadeOutAndRelease`) and start new track: when `e.intro != null`, stream `e.intro` (`BGM_nnn_A`) once and transition at the exact sample boundary to `e.loop` (`BGM_nnn_B`) looping seamlessly via `Rewind()` on EOF (zero gap, zero double-buffering whole tracks).
   - **SE (`AudioEngine.kt:160-175`)**: Channel `8` (`SE_ONESHOT_CHANNEL`) with `!e.loop` overlaps multiple one-shots and self-releases on EOF; all other channels (`0..3`, etc.) replace any active sound on that channel and loop seamlessly when `e.loop === true`. `SeVolume` ramps gain smoothly (`fadeMs`).
   - **Voice (`AudioEngine.kt:177-197`)**: Single active voice channel; new `PlayVoice` or `StopVoice` stops previous immediately; `isVoicePlaying` updates synchronously on start/stop/EOF for AUTO mode pacing.
   - **Volumes & Lifecycle (`AudioEngine.kt:79-103`)**: 3 buses (`bgm`, `se`, `voice`, scaled `0..100` → `0..1` multiplied by per-track script `0..255` gain), `pause()`/`resume()` preserving active streams across app backgrounding.

### e.4 Movie Architecture: Pure-TS ASF Demuxer + Decode-Only FFmpeg 7.0.2 WASM

#### Complete Real `mv*.pak` Corpus Profile (All 32 Actual Files Probed)

All 32 files (16 HD `mv*0.pak` + 16 SD `mv*1.pak` twins; uppercase names in `IC/MV070..091.pak` require case-insensitive lookup) share `fixed=True` packet sizes, a mix of **single-payload and multi-payload packets** (e.g., `mv200.pak` has single-payload packets in 385 of its first 600 packets), `preroll = 3000 ms`, `EC byte = 0x82` (2-byte error correction prefix), and **`has_b_frames = 0` (I/P frames only, GOP ~1 s)**:

| Files (Exact Relative Path) | Size | Res & SAR | Video Bitrate | FPS / Timebase | Audio | ASF Pkt / RepLen / Compressed |
|---|---|---|---|---|---|---|
| `mv000.pak` | 1.4 MB | 1280×720 (1:1) | 0.47 Mbps | 359/12, 1/1000 | **44.1 kHz** | 11920 B, `rep=[1,8]`, **comp=true** |
| `IC/mv010.pak` | 5.5 MB | 1280×720 (1:1) | 0.71 Mbps | VFR `0/0`, 1/1000 | **44.1 kHz** | 11920 B, `rep=[1,8]`, **comp=true** |
| `IC/mv020.pak` | **219.3 MB** | 1280×720 (1:1) | **13.34 Mbps** | VFR `0/0`, 1/1000 | 48 kHz | 8223 B, `rep=[1,8]`, **comp=true** |
| `IC/MV070.pak` | 15.8 MB | 1280×720 (1:1) | 2.14 Mbps | VFR `0/0`, 1/1000 | 48 kHz | 10954 B, `rep=[1,8]`, **comp=true** |
| `IC/MV080.pak` | **176.4 MB** | 1280×720 (1:1) | **9.91 Mbps** | 1000/33, 1/1000 | 48 kHz | 8223 B, `rep=[1,8]`, **comp=true** |
| `IC/MV090.pak` | 148.5 MB | 1280×720 (1:1) | 4.00 Mbps | 30/1, 1/1000 | 48 kHz | 16000 B, `rep=[8,10]`, comp=false |
| `mv100.pak` | 82.6 MB | 1280×720 (1:1) | 6.00 Mbps | 24/1, 1/1000 | 48 kHz | 16000 B, `rep=[8,10]`, comp=false |
| `mv200.pak` | **184.6 MB** | 1280×720 (1:1) | **11.11 Mbps** | 30000/1001, 1/1000 | 48 kHz | 8223 B, `rep=[1,8]`, **comp=true** |
| `mv110..140.pak`, `mv210..240.pak` (8 HD) | 116.6–**231.1 MB** | 1280×720 (1:1) | 4.00 Mbps | 30/1, 1/1000 | 48 kHz | 16000 B, `rep=[8,10]`, comp=false |
| **16 SD Twins** (`mv001`, `IC/mv011`, `IC/mv021`, `IC/MV071`, `IC/MV081`, `IC/MV091`, `mv101..141`, `mv201..241`) | 0.5–52.6 MB | **704×480 (SAR 40:33 → 16:9)** | 0.12–2.93 Mbps | 24 / 29.97 / 30 fps | 48 kHz | 5493 / 8223 / 16000 B, `rep=[8,10]` or `[8,12]`, comp=false |

#### Pure-TS ASF Demuxer Spec (`packages/movie-wasm/src/asf/`)
- **Unified Main-Thread I/O Proxy (No Direct Worker Fetch, No `ASYNCIFY`, No Sync XHR, No `AVIOContext`)**: `movie-worker.ts` never calls `fetch` or `File.slice` directly. It prefetches `256 KiB` aligned windows (~16–46 ASF packets) ahead via `{ type: 'read', id, path, offset, length }` to the main-thread `ResourceSource` (which executes HTTP Range `fetch` against `/_wa2_asset_/` on Android/iOS or `File.slice` on Web) and receives zero-copy transferred `ArrayBuffer`s (`<= 4` in-flight reads, `<= 8 MiB` max).
- **Mandatory ASF Features Verified Against Corpus**:
  1. Header Object (`30 B` header + child objects): `File Properties` (`minPacketSize`, `maxPacketSize`, `dataPacketCount`, `prerollMs = 3000`), `Stream Properties` (video `BITMAPINFOHEADER` + WMV3 extradata; audio `WAVEFORMATEX` + WMAv2 extradata).
  2. Data Object (`50 B` header) → sequential fixed-size data packets.
  3. Error Correction header (`b0 & 0x80` → skip `b0 & 0x0f` bytes; all 32 files have `0x82` = 2 EC bytes).
  4. **Single-Payload, Multi-Payload & Padding Parsing**:
     - Parse `lengthTypeFlags` (`packetLength`, `sequence`, `paddingLength` via bits `5..6`, `1..2`, `3..4`) and `propertyFlags` (variable integer widths for `mediaObjectNumber`, `offsetIntoMediaObject`, `replicatedDataLength`), stream number (`raw & 0x7f`), and keyframe flag (`(raw & 0x80) !== 0`).
     - **Single-payload packets (`(lengthTypeFlags & 0x01) === 0`)**: No explicit payload-length field is present; `payloadLength = packetSize - parsedHeaderBytes - paddingLength` (must handle trailing `paddingLength` bytes cleanly — e.g. `mv200.pak` contains hundreds of single-payload packets).
     - **Multi-payload packets (`(lengthTypeFlags & 0x01) !== 0`)**: Read `payloadFlags` (`count = flags & 0x3f`, `lenType = (flags >> 6) & 3`) and iterate `count` explicit length-prefixed payloads, skipping trailing `paddingLength` bytes at packet end.
  5. **Compressed Payloads (`replicatedDataLength == 1`)** — **CRITICAL** (used by 6 HD files including `IC/mv020.pak`, `IC/MV080.pak`, `mv200.pak`, on the video stream with sub-payloads `<= 255 B`): `offsetIntoMediaObject` holds `basePtsMs`, replicated byte 0 holds `ptsDeltaMs`, and payload body contains sequential `[uint8 subLen][subBytes]` complete packets with `pts = basePtsMs + idx * ptsDeltaMs - prerollMs`.
  6. Standard payloads (`replicatedDataLength` in `{8, 10, 12}`): bytes `0..3` = `mediaObjectSize`, bytes `4..7` = `ptsMs`, skip remaining `repLen - 8` extended bytes; reassemble multi-packet media objects per `(streamId, mediaObjectNumber)` until `receivedBytes === mediaObjectSize`; emit `(streamId, ptsMs - prerollMs, isKeyframe, payloadBytes)`.
  7. Trailing `Simple Index Object` (`33000890-e5b1-11cf-89f4-00a0c90349cb`) parsed to locate mid-file keyframes for the `AUTO` benchmark (falling back to mid-file packet scan if absent), while normal playback stops cleanly at `packetIndex >= dataPacketCount`.

#### Decode-Only FFmpeg 7.0.2 WASM Build Spec (`scripts/build-wasm.sh`)
- **Pinned Emscripten SDK**: `emsdk 3.1.64`.
- **Pinned FFmpeg Source**: `ffmpeg-7.0.2.tar.xz`, SHA-256 `8646515b638a3ad303e23af6a3587734447cb8fc0a0c064ecdb8e95c4fd8b389`.
- **Exact Configure Flags (Decode-Only, Non-SIMD Default, LGPL v2.1+ Only)**:
  ```bash
  emconfigure ./configure \
    --target-os=none --arch=x86_32 --enable-cross-compile \
    --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
    --disable-everything --disable-gpl --disable-nonfree \
    --disable-programs --disable-doc --disable-network \
    --disable-pthreads --disable-w32threads --disable-os2threads \
    --disable-asm --disable-inline-asm --disable-stripping \
    --disable-avdevice --disable-avfilter --disable-avformat \
    --disable-postproc --disable-swscale --disable-swresample \
    --enable-avcodec --enable-avutil \
    --enable-decoder=wmv3,vc1,wmav2,h263 \
    --enable-parser=vc1 \
    --extra-cflags="-O3 -fno-exceptions"
  ```
  - `h263` is required in FFmpeg 7.0.x so `vc1`'s `intrax8`/`msmpeg4data` symbols link cleanly.
  - **Single non-SIMD `-O3` build by default** (since `--disable-asm` limits `-msimd128` to compiler auto-vectorization; an optional `-msimd128` build behind `WebAssembly.validate` detection will only be added if benchmarking demonstrates `>= 20%` speedup).
  - **Emscripten Link Flags**: `-O3 -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker -sUSE_PTHREADS=0 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16777216 -sMAXIMUM_MEMORY=67108864` (NO `ASYNCIFY`!).
  - **Exported C Functions (`wa2movie_decode.c`)**: `video_init(codecTag, w, h, extradata, len)`, `video_decode(pkt, len, ptsMs) -> YUV420p pointers/strides`, `video_flush()`, `audio_init(codecTag, sampleRate, channels, blockAlign, bitRate, extradata, len)`, `audio_decode(pkt, len, ptsMs) -> Float32 PCM`, `audio_flush()`.
- **A/V Sync, Catch-Up & `AUTO` Quality Benchmark**:
  - Video renders strictly on `ptsMs` against WebAudio's playback clock; WebAudio natively resamples `44.1 kHz` (`mv000`, `IC/mv010`) and `48 kHz` audio chunks.
  - **Keyframe Catch-Up**: Because all 32 streams have `has_b_frames = 0` (I/P-only, GOP ~1 s), when video lags audio by `> 100 ms`, the worker skips decoding video packets until the next packet with `isKeyframe === true`, calls `video_flush()`, and resumes immediately.
  - **`movieQuality = 'AUTO'` One-Time Benchmark**: Before the first movie plays, `movie-benchmark.ts` seeks to a **mid-file keyframe** (via the ASF Simple Index Object, avoiding cheap opening black/fade frames), decodes 30 HD frames off-screen, and persists `settings.movieAutoSdResolved = (avgMs > 25 || p95Ms > 33)`. When `true`, `AUTO` automatically plays the SD twin (`mvNN1.pak`, `704×480` SAR `40:33` → 16:9).
- **LGPL v2.1+ Compliance**: `wa2movie.wasm` + `wa2movie.js` remain isolated in `packages/movie-wasm/dist/`, dynamically fetched at runtime, accompanied by `COPYING.LGPLv2.1` and rebuild/relink docs. `wa2vorbis.wasm` is compiled independently with zero FFmpeg headers or linkage.

---

## (f) Test & Verification Plan

### f.0 M0 Spike — Early Risk-Retirement Prototype (Gate Before M1 Scaffold / M2 Engine/UI/Media/Platform)

Before building full UI/engine screens, execute a focused 1-day native+web prototype verifying all 4 platform boundaries on **Android Emulator** and **iOS Simulator**:
1. ES module Worker (`type: 'module'`) loads and runs under `https://localhost` (Android) and `capacitor://localhost` (iOS).
2. Main-thread HTTP `Range` (`206 Partial Content`) fetch of a multi-GB / `> 4 GB` sparse test file through `/_wa2_asset_/` (Android & iOS) or `File.slice`/`Blob.slice` (Web), transferring the `ArrayBuffer` to the ES module Worker via `postMessage(..., [buf])` for exact byte verification (plus an informational, non-gating `worker_direct_fetch` row; Android `ServiceWorkerClient` continues returning `403` for `/_wa2_asset_/`).
3. `AudioWorklet.addModule` loads and outputs silence/sine cleanly (testing direct module URL + `Blob` URL fallback under `capacitor://`).
4. WebGL2 context (`webgl2`) creates cleanly, uploads premultiplied `Uint8Array` textures + `256×1` LUT texture, and renders non-black pixels.

### f.1 Complete Mapping of All 36 Kotlin `:core` Test Files → Vitest / Android JUnit

Every file in `core/src/test/kotlin/com/wa2port/core/` (34 test suites + 2 shared helpers = 36 files):

| # | Legacy Kotlin File (`core/src/test/kotlin/com/wa2port/core/`) | v2.0.0 Target File | Runner | Notes |
|---|---|---|---|---|
| 1 | `TestAssets.kt` *(helper)* | `packages/engine/src/__tests__/test-assets.ts` | Vitest | Resolves optional `WA2_RESOURCE_DIR` |
| 2 | `ArchiveTest.kt` | `packages/engine/src/archive/archive.test.ts` | Vitest | KCAP/LAC/Okumura LZSS + `AssetIndex` sync lookups |
| 3 | `ImageTest.kt` | `packages/engine/src/image/image.test.ts` | Vitest | TGA, BMP, AMP LUT `256/768/1280` B + alpha-blend semantics |
| 4 | `ScenarioTest.kt` | `packages/engine/src/script/scenario.test.ts` | Vitest | `Wa2FontMap` 7655 anchors, CP932, SJIS markup, 187 scenes alignment |
| 5 | `VmTest.kt` | `packages/engine/src/script/vm.test.ts` | Vitest | LSCR VM ops, control flow, blocking resume, snapshot/restore, opcodes |
| 6 | `BgmAndReplayTest.kt` | `packages/engine/src/gallery/bgm-and-replay.test.ts` | Vitest | BGM unlock bit sync (`gflags[100+id]`), Scene Replay `1..24` + `"9999"` |
| 7 | `CgGalleryTest.kt` | `packages/engine/src/gallery/cg-gallery.test.ts` | Vitest | `cg_cards.tsv`, variation unlock counts |
| 8 | `DeckLayoutTest.kt` | `packages/engine/src/text/deck-layout.test.ts` | Vitest | Portrait deck layout metrics |
| 9 | `FontScaleTest.kt` | `packages/engine/src/text/font-scale.test.ts` | Vitest | `TextScale` `70..150`, presets `85/100/115/130/145`, `MessageLayout` |
| 10 | `text/FuriganaPackTest.kt` | `packages/engine/src/text/furigana-pack.test.ts` | Vitest | `wa2_furigana.bin` binary parser |
| 11 | `i18n/Wa2I18nTest.kt` | `packages/engine/src/i18n/wa2-i18n.test.ts` | Vitest | ZH/EN/JA key parity |
| 12 | `diag/DiagnosticLogTest.kt` | `packages/engine/src/diag/diagnostic-log.test.ts` | Vitest | Ring buffer + secret/header/body redaction invariants |
| 13 | `sync/CloudSyncCoreTest.kt` | `packages/engine/src/sync/cloud-sync-core.test.ts` | Vitest | Union merge, `BitSet` OR, `locks.json`, 5000ms tie guard, `SaveData` normalizer, RFC 1321 MD5 |
| 14 | `sync/LatestSaveLabelTest.kt` | `packages/engine/src/sync/latest-save-label.test.ts` | Vitest | Continue label & timestamp formatting |
| 15 | `ai/FakeTransport.kt` *(helper)* | `packages/engine/src/ai/__tests__/fake-transport.ts` | Vitest | Mock `HttpTransport` |
| 16 | `ai/AiEndpointsTest.kt` | `packages/engine/src/ai/ai-endpoints.test.ts` | Vitest | Gemini, Vertex, OpenAI-compatible URLs + cleartext checks |
| 17 | `ai/AiPackCorpusTest.kt` | `packages/engine/src/ai/ai-pack-corpus.test.ts` | Vitest | Offline `.wa2ai` corpus lookups (reader-only) |
| 18 | `ai/AiPackDownloaderTest.kt` | `packages/engine/src/ai/ai-pack-downloader.test.ts` | Vitest | Resumable `.part` download & SHA-256 verification |
| 19 | `ai/AiSampleExplanationTest.kt` | `packages/engine/src/ai/ai-sample.test.ts` | Vitest | Built-in sample explanation validation |
| 20 | `ai/ExplainCacheTest.kt` | `packages/engine/src/ai/explain-cache.test.ts` | Vitest | Cache hashing, follow-up persistence |
| 21 | `ai/ExplainJsonCodecTest.kt` | `packages/engine/src/ai/explain-json-codec.test.ts` | Vitest | JSON parser & repair tolerance |
| 22 | `ai/GeminiAiClientTest.kt` | `packages/engine/src/ai/ai-client.test.ts` | Vitest | Gemini, Vertex, OpenAI-compatible client tests |
| 23 | `ai/GeminiAiClientThinkingTest.kt` | `packages/engine/src/ai/ai-client-thinking.test.ts` | Vitest | Thinking budget config & HTTP 400 fallback |
| 24 | `ai/GlyphHitTest.kt` | `packages/engine/src/ai/glyph-hit.test.ts` | Vitest | UTF-16 char hit-testing |
| 25 | `ai/HttpTransportIntegrationTest.kt` | `packages/platform/src/capacitor/http-policy.test.ts` | Vitest | Loopback HTTP + redirect/cleartext/size-cap policy tests |
| 26 | `ai/OfflineAiPackTest.kt` | `packages/engine/src/ai/offline-ai-pack.test.ts` | Vitest | `.wa2ai` binary reader (`fflate`) |
| 27 | `ai/RubyBuilderTest.kt` | `packages/engine/src/ai/ruby-builder.test.ts` | Vitest | Kanji/kana ruby alignment |
| 28 | `ai/SentenceTextTest.kt` | `packages/engine/src/ai/sentence-text.test.ts` | Vitest | Japanese sentence normalization |
| 29 | `ai/ServiceAccountJwtTest.kt` | `packages/engine/src/ai/service-account-jwt.test.ts` | Vitest | WebCrypto RS256 JWT signing |
| 30 | `ai/SpanAlignTest.kt` | `packages/engine/src/ai/span-align.test.ts` | Vitest | Surface span alignment |
| 31 | `ai/Wa2ExplainPromptsTest.kt` | `packages/engine/src/ai/wa2-explain-prompts.test.ts` | Vitest | Prompt & persona builder |
| 32 | `ai/Wa2KotoriQaVerificationTest.kt` | `packages/engine/src/ai/qa-verification.test.ts` | Vitest | Breakdown schema & ruby QA invariants |
| 33 | `update/AgentFeedbackHelperTest.kt` | `packages/platform/src/feedback/feedback-helper.test.ts` | Vitest | Subject/body formatting & log redaction |
| 34 | `update/AppUpdaterTest.kt` | `packages/host-android/.../test/.../ApkUpdaterSupportTest.java` | Android JUnit | GitHub JSON, `wa2port-*-release.apk`, ZIP/size/SHA-256 + `ApkSignatureValidatorTest` |
| 35 | `update/DirectInstallCoordinatorTest.kt` | `packages/host-android/.../test/.../DirectInstallCoordinatorTest.java` | Android JUnit | Unknown-sources permission handoff & restore |
| 36 | `update/FeedbackEmailTargetResolverTest.kt` | `packages/host-android/.../test/.../FeedbackEmailTargetResolverTest.java` | Android JUnit | Email app intent resolution & `mailto:` fallback |

### f.2 Complete Mapping of All 26 Kotlin `:app` Test Files

All **26 files** in `app/src/test/java/com/wa2port/android/` (25 test suites + `MockWebDavServer.kt`):
- **Data/Settings/Diag (4)**: `OrientationModeTest`, `SaveStoreTest`, `SettingsStoreTest`, `AndroidLogcatReaderTest` → `packages/platform/src/{settings-store,save-store,legacy-migration}.test.ts` + Android JUnit `AndroidLogcatReaderTest`.
- **Sync/OAuth/WebDAV (8)**: `CloudSyncEngineTest`, `GoogleAndroidOAuthTest`, `GoogleAndroidOAuthAdversarialTest`, `TitleSyncControllerTest`, `WebDavDriveClientTest`, `WebDavCloudSyncTest`, `WebDavAdversarialTest`, `MockWebDavServer.kt` → `packages/platform/src/sync/*.test.ts` + Node `mock-webdav-server.ts`.
- **AI UI/Prefetch (2)**: `AiOfflinePackTest`, `AiPrefetchAndNavTest` → `packages/ui/src/features/ai/*.test.tsx`.
- **Game Layout/Text/Gestures/Movie/UI (12)**: `AdvHitBoxPortraitTest`, `AdvPillsTest`, `GameLayoutTest`, `NamePlateTest`, `QuickBarLayoutTest`, `RubyFlowTest`, `MovieSkipGateTest`, `GlyphAtlasTextFuriganaTest`, `GlyphAtlasTextKinsokuTest`, `ClampPanTest`, `CompactTest`, `PullDismissLogicTest` → `packages/ui/src/{features/game,render,components}/*.test.tsx`.

### f.3 187-Scene Kotlin-vs-TypeScript Golden Parity Harness (`scripts/golden-parity.mjs`)

1. **Trace Generation & Privacy Hygiene**:
   - Full per-scene NDJSON traces (containing `TraceLine` JP/CN text, `EngineEvent` stream, `choicesSeen`, `SystemData`, and checkpoint `SaveData` JSON) are written strictly to **gitignored `resource/parity/`** (zero game text ever committed).
   - **Committed Artifact**: Only `packages/engine/test/parity/scene-manifest.json` is committed — holding per-scene `{ scene, lineCount, statementCount, unknownOpCount, traceSha256, eventsSha256, systemSha256 }` (zero text).
   - **Regeneration Guide (`docs/capacitor/PARITY.md`)**: Text-free doc explaining how to regenerate fresh goldens anytime from commit `c4b8dc5` via a temporary `git worktree add` + Gradle `:core` runner even after `core/` is removed from `main`.
2. **Pass Criteria (0 Diffs)**:
   - All **187 scenes** standalone (`stayIn = scene`, deterministic `chooser = step % n`), plus multi-seed story playthroughs from `1001` & `2001` and Scene Replay slots `1..24`: **0 hash diffs**.
   - **Bidirectional `SaveData` Cross-Load**: Kotlin saves → TS loads & steps 50 lines → TS saves → Kotlin loads & steps 50 lines → **0 trace diffs**; plus legacy iOS `SaveData` fixture load test.

### f.4 Movie Demuxer + WASM Decode Tests & M3 Integration & Verification Hard Gate

- **Unit Tests (Zero Game Assets)**: `packages/movie-wasm/src/asf/asf-demuxer.test.ts` feeds handcrafted synthetic ASF byte streams exercising fixed packets, EC `0x82`, single-payload packets with padding, multi-payload packets, compressed payloads (`replicatedDataLength == 1`), fragmented media objects, `3000 ms` preroll subtraction, Simple Index parsing, and keyframe flags. (No synthetic WMV3 video clip — FFmpeg has no WMV3 encoder.)
- **Real-Asset-Gated Suite (`WA2_RESOURCE_DIR`)**:
  1. Asserts TS ASF demuxer packet `(stream, ptsMs, size, isKeyframe)` matches `ffprobe -show_packets` across **all 32 `mv*.pak` files**.
  2. Runs end-to-end `wa2movie.wasm` decode of video + audio frames across representative HD (compressed + uncompressed, 44.1 kHz + 48 kHz) and SD files.
- **Hard Gate Before M3 Integration & Verification Sign-Off (M4 Release)**:
  - Linux x86_64 headless Chrome WASM decode of `IC/mv020.pak` HD achieves **`avg <= 15 ms/frame`** and **`p95 <= 30 ms/frame`**.
  - Movies play to completion with synchronized A/V on **Android Emulator** and **iOS Simulator**.
  - If this gate fails, halt and re-plan movie decode before M4 Release. *(Note: real physical mobile phone performance remains unverified until on-device testing, mitigated by the `AUTO` mid-file 30-frame benchmark -> `avg > 25 ms || p95 > 33 ms` SD twin fallback.)*

### f.5 Playwright E2E Suite & Feature Map Freshness

Runs against `@wa2port/ui` dev harness + `host-web` build using `e2e/fixtures/synthetic-pak.ts` (zero copyrighted game assets):
1. `title-and-assets.spec.ts` (PAK preflight checklist, folder mount, TitleScreen Continue/New Game/Orientation/Sync badge; zero title snow).
2. `gameplay-and-gestures.spec.ts` (WebGL2 render, layers-before-CG visual check, ADV/NOVEL, `FuriganaMode` `ALL/TAP/OFF`, 350ms hold-skip, 64dp swipe-up backlog + 24/32/56dp edge shields, two-finger hide, adaptive QuickBar across Desktop/Mobile viewports).
3. `save-load-and-locks.spec.ts` (`320×180` JPEG q80 thumbnail, lock toggle, Q.Save/Q.Load + Undo toast, reload persistence).
4. `galleries-and-replay.spec.ts` (`galleryShowAll`, CG Viewer zoom/clamped pan/pull-dismiss, BGM streaming player, Scene Replay).
5. `ai-breakdown-and-pack.spec.ts` (`aiTapToAnalyze`, Gemini/Vertex/OpenAI mock breakdown, personas, follow-up thread, prev/next nav, `.wa2ai` offline pack + `<input type="file">` import).
6. `cloud-sync-conflicts.spec.ts` (WebDAV + Drive conflict overlay, locked-slot protection, `system.json` union merge, in-memory Web GIS token expiry handling).
7. `settings-and-i18n.spec.ts` (ZH/EN/JA instant switch, `textScale` presets `85/100/115/130/145`, `bgm/se/voice` 0..100 sliders, diagnostic log redaction check, feedback dialog).
8. `movie-skip-gate.spec.ts` (`MovieSkipGate` `2200 ms` tap-again pill on first view vs instant skip on viewed stems).
9. `packages/ui/src/feature-map.freshness.test.ts` (verifies `.agents/skills/verify-wa2port/` `data-testid`s, paths, and globs).

### f.6 Android Signing & v1.4.23 → v2.0.0 Upgrade Verification

1. **Signing & Package Metadata**:
   - `apksigner verify --print-certs wa2port-v2.0.0-release.apk` → SHA-1 == `F5:D0:CC:CF:DA:49:44:0B:BB:54:22:CB:88:0F:C8:C6:81:66:A6:54`.
   - `aapt2 dump badging` → `package: name='com.wa2port.android' versionCode='200' versionName='2.0.0'`.
   - `SHA256SUMS.txt` matches `sha256sum wa2port-v2.0.0-release.apk`.
2. **In-Place Upgrade Test (v1.4.23 → v2.0.0)**:
   - Seed v1.4.23 (`versionCode 32`): PAKs in `externalFilesDir/wa2`, manual saves + locked slot 1, `system.json` flags, connected WebDAV/Drive (Keystore `wa2port_gdrive_sync_aes_gcm_v1`), dummy Gemini key + `extraHeaders` (plaintext in `settings.json`), custom `textScale`/`furiganaMode=TAP`/`bgmVolume=45`, feedback email.
   - Upgrade via **both**:
     1. In-app v1.4.23 `AppUpdater` pointed in **full-URL mode** (`UpdateEndpointConfig.kt:13-22`) at `http://10.0.2.2:<port>/latest.json` (emulator) or `http://127.0.0.1:<port>/latest.json` (via `adb reverse`) — matching `network_security_config.xml`'s cleartext allowlist — serving `wa2port-v2.0.0-release.apk`.
     2. Direct `adb install -r wa2port-v2.0.0-release.apk`.
   - Verify: zero PAK re-import, all settings preserved identically (including `furiganaMode=TAP`, `textScale`, volumes), saves & locks intact, cloud sync stays signed in, AI key & `extraHeaders` migrated to Keystore & absent from `settings.json`, `migration_v2.json` written, legacy secrets purged, Web OTA passive status works & rolls back on simulated broken bundle, `Wa2NativePlugin` logs contain zero secrets.

### f.7 iOS Single-Module Compile Parity & Simulator Cold Launch

1. **Compile Parity & XCTests (macOS + Xcode 16+, iOS `17.0+`)**:
   - `pnpm ios:prepare` → `xcodebuild -project packages/host-ios/WA2Port.xcodeproj -scheme WA2Port -destination 'generic/platform=iOS Simulator,name=iPhone 16' build` (0 warnings/errors).
   - XCTests covering:
     - `CapacitorSchemeHandler` HTTP `206` Range across `Documents/wa2` + mocked security-scoped bookmark, rejecting symlinks escaping root, missing trailing-slash boundary attacks, `..`, `vibe_ota`, non-GET/HEAD methods, and asserting **no `Access-Control-Allow-Origin: *` header**.
     - `Wa2LegacyMigrator` read-only `legacyExport()` (all 19 Keychain keys, 3 `UserDefaults`, 3 split JSONs including `ai_settings.json` `extraHeaders`) + crash-safe `markLegacyMigrated()` cleanup.
     - `Wa2NativePlugin.httpRequest` rejecting redirects when `followRedirects=false` or `Authorization` present, and rejecting non-localhost cleartext `http://`.
     - `VibeOtaKit` ECDSA P-256 signature verification & crash rollback.
2. **Simulator Cold Launch & Smoke Check**:
   - Seed synthetic PAKs into `Documents/wa2/`, launch in iOS Simulator.
   - Confirm TitleScreen renders with **NO manual update/OTA check button** (passive OTA status line in Config only), WebGL2 stage draws cleanly, Ogg Vorbis streams via `AudioWorklet` + `wa2vorbis.wasm`, movie plays with A/V sync, `VibeFeedbackKit` sheet opens, and background/foreground RSS stays `< 180 MB`.

---

## (g) Concrete Risks, Edge Cases & Mitigations

| # | Risk / Edge Case | Why It Matters in WA2Port | Concrete Mitigation |
|---|---|---|---|
| 1 | **Multi-GB PAK Range Serving, Worker Interception, Android `>2 GiB` Range Bug & Path-Jail Security (`/_wa2_asset_/` & `CapacitorSchemeHandler`)** | PAKs (`VOICE.PAK`, `char.pak`, `mv210.pak` up to 231 MB+, and sparse/large files `>2 GiB`) live outside `filesDir` (`externalFilesDir/wa2` or legacy `settings.assetPath` on Android; `Documents/wa2` or security-scoped bookmark on iOS). Making root JS-settable or shipping `Access-Control-Allow-Origin: *` risks arbitrary file read / cross-origin exfiltration. Moreover, M0 Android WebView testing verified two Chromium/WebView traps: (1) dedicated-Worker `fetch()` bypasses `WebViewClient.shouldInterceptRequest`, and (2) `AndroidStreamReaderURLLoader` rejects HTTP `Range:` headers on `>2 GiB` streams because it invokes `skip(start)` + 32-bit `available()`, closing the stream early. | **All Platforms**: Keep `ResourceSource` exclusively on the main thread and proxy all Worker asset reads via bounded `{ type: 'read' }` → transferable `{ type: 'readResult', buffer }` messages (`<= 4` in-flight, `<= 8 MiB` each); native builds never register the PWA Service Worker.<br>**Android**: `ResourceSource` queries `https://localhost/_wa2_asset_/<relPath>?start=<n>&end=<m>` with **no `Range:` header on the wire**; `Wa2AssetRangeHandler` returns `206 Partial Content` + `Content-Range` backed by 64-bit `FileChannel.position(start)` (while still honoring standard `Range:` headers for direct callers), resolves `assetRoot` **natively only** in `AssetLocator.candidates` order — (1) legacy `settings.assetPath` read natively from `filesDir/settings.json` (used ONLY if absolute, canonicalized outside `context.dataDir`/`filesDir`/`vibe_ota`, and a valid PAK set), (2) `getExternalFilesDir(null)/wa2`, (3) `/data/local/tmp/wa2` — enforces `GET`/`HEAD` only, canonicalizes symlinks with trailing-slash prefix check, omits `Access-Control-Allow-Origin: *`, and `ServiceWorkerClient` returns `403` for `/_wa2_asset_/`.<br>**iOS**: `CapacitorSchemeHandler` honors standard `Range:` headers on `capacitor://localhost/_wa2_asset_/<relPath>` with `Int64` offsets, serves `GET`/`HEAD` only, omits `Access-Control-Allow-Origin: *`, resolves symlinks (`resolvingSymlinksInPath()`) with trailing-slash prefix checks against `dataRoot` (minus `vibe_ota`), `Documents/wa2`, and active security-scoped bookmark (preserving legacy `wa2port.gameFolderBookmark` + `startAccessingSecurityScopedResource` lifecycle). |
| 2 | **Long BGM (361.8 s → 139 MB PCM) & 53 MB WAV SE OOM** | Whole-clip `decodeAudioData` blows mobile/WKWebView memory on a single BGM track or large WAV SE. | Stream every clip `> 10 s` via `audio-decode-worker.ts` (`wa2vorbis.wasm` streaming `Open/Decode/Rewind` + TS WAV parser) → `AudioWorklet` ring buffer (`~576 KB`/channel); cap short-clip PCM LRU at `<= 32 MB` and total audio memory at `<= 48 MB`. |
| 3 | **Compressed ASF Payloads (`repLen == 1`) & Movie WASM Performance** | 6 of 16 HD movies (`mv000`, `IC/mv010`, `IC/mv020` 13.3 Mbps, `IC/MV070`, `IC/MV080` 9.9 Mbps, `mv200` 11.1 Mbps) use compressed ASF payloads; files mix single- and multi-payload packets with padding; all 32 have `preroll = 3000 ms`, EC `0x82`, `has_b_frames = 0`, mixed 44.1/48 kHz audio; real-phone single-threaded WASM speed on 13.3 Mbps is tight. | TS ASF demuxer explicitly implements single-payload + padding, multi-payload, compressed payload unpacking (`repLen == 1`), `3000 ms` preroll subtraction, and Simple Index lookup, verified packet-for-packet against `ffprobe` on all 32 files. Decode-only FFmpeg 7.0.2 WASM (`libavcodec`+`libavutil`, no `ASYNCIFY`/`swscale`/`swresample`) + GPU `Yuv420pMovieShader` + `> 100 ms` skip-to-next-keyframe catch-up + one-time `AUTO` mid-file 30-frame HD benchmark (`avg > 25 ms || p95 > 33 ms` → automatic SD `mvNN1.pak` twin). M3 Integration & Verification hard gate (`avg <= 15 ms`, `p95 <= 30 ms` on x86_64 headless Chrome). |
| 4 | **Android `CapacitorHttp` Rejects WebDAV `PROPFIND`/`MKCOL` & Redirect Leakage** | `HttpURLConnection` in `@capacitor/android` rejects custom WebDAV verbs and lacks safe redirect suppression for `Authorization` headers. | Replace `CapacitorHttp` completely with `Wa2Native.httpRequest` (Android OkHttp, iOS `URLSession` delegate) enforcing `followRedirects = false` by default (hard-forbidden on credential headers), HTTPS-only (cleartext only `localhost`/`127.0.0.1`/`10.0.2.2`), `maxResponseBytes`, and zero header/body logging; allow `<= 5` HTTPS-only credential-free redirects only on `downloadFile` and Android APK downloads. |
| 5 | **Crash Mid-Migration Losing Legacy Secrets** | Redacting Android `settings.json` or deleting iOS Keychain items before v2 secrets commit would permanently lose OAuth/API credentials. | Strictly ordered 6-step crash-safe sequence: read-only `legacyExport()` → `secureSet` + `secureGet` verify → atomic secret-free `settings.json` → atomic `sync_state*.json` normalization → `migration_v2.json` sentinel → `markLegacyMigrated()` cleanup. |
| 6 | **Web Workers, `AudioWorklet`, & `.wasm` Under `capacitor://` & Android WebView** | Wrong MIME types break `WebAssembly.instantiateStreaming`, module Workers, or `AudioWorklet.addModule`; older Android WebViews lack modern JS/WASM features. | Explicit MIME map (`.wasm -> application/wasm`, `.js/.mjs -> text/javascript`), `minWebViewVersion: 91` on Android, `Blob` URL fallback for `AudioWorklet.addModule`, `ArrayBuffer` fallback for `WebAssembly.instantiate`, all verified in the **M0 Spike**. |
| 7 | **iOS WKWebView Jetsam Termination & WebAudio Interruption** | Background/memory spikes can terminate WKWebView or leave `AudioContext` `'interrupted'`. | `96 MB` iOS active texture cap (trimmed to `24 MB` on background) + `48 MB` audio cap, `gl.deleteTexture()` on eviction, `webViewWebContentProcessDidTerminate` auto-reload restoring `auto.json`, and gesture/lifecycle `AudioContext.resume()`. |
| 8 | **Google Drive `drive.file` Per-Project Isolation on Web** | A third-party Web OAuth Client ID cannot see mobile `WA2Port Sync/` created under Cloud project `304560912778`. | Support build-time `VITE_WA2_WEB_CLIENT_ID` + settings override with clear UI guidance on the same-project (`304560912778`) requirement; keep Web GIS tokens strictly in memory; position WebDAV as the portable cross-project Web sync backend. |
| 9 | **Shift-JIS / CP932 & Custom CN `0x??7F` Text Edge Cases** | Browser `TextDecoder('shift_jis')` differs from Java `MS932` on vendor extensions (`0x8160`, `0x8740`) and rejects ~6,564 CN `0x??7F` private atlas codes; `0x5C`/`0x7C` trail bytes occur adjacent to markup. | Deterministic `packages/engine/src/text/cp932.ts` lookup table + raw-byte Shift-JIS-aware `ScenarioTextParser` + exact `Wa2FontMap` (7655 cells) + `cn_cells.tsv`/`cn_render_remap.tsv`, locked by 187-scene golden parity. |
| 10 | **OTA Bundle Hygiene & Platform Constraints** | Bundling `native-bridge.js` inside an OTA zip breaks native bridges; manual update buttons violate iOS review/UX rules. | `release-ota.mjs` strips `native-bridge.js`, signs manifest with ECDSA P-256 (`minNativeBridgeVersion` enforced); iOS UI displays passive OTA status line only with zero manual update/OTA check buttons. |
