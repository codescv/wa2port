# wa2port — White Album 2 (PC + CK-GAL CHS) for Android

Clean-room re-implementation of Leaf's AVG engine (`WA2.exe` / `WA2_chs.exe`) in Kotlin and C (JNI).
The APK ships **engine only** (Bring Your Own Assets); players supply their own PC install (`IC/`,
`script.pak`, `ck-gal.pak`, `fnt.pak`, `fon.pak`, `bak.pak`, `char.pak`, `grp.pak`, `BGM.PAK`,
`SE.PAK`, `VOICE.PAK`, `mv*0.pak`).

## Highlights

- **Side-by-Side Bilingual Display (`中/日 双` / `中文` / `日本語`)**:
  - Instant runtime toggle between **Left-CN / Right-JP two-column bilingual layout** (with 18-char balanced line wrapping, sentence-boundary reflow, and 6-step adaptive font sizing so long sentences never clip), **Simplified Chinese**, and **Japanese** (with `<R漢字|かな>` furigana ruby) in both **ADV Window** and **Novel Full-Screen** modes.
  - **Font Size Adjustment (`字号` 70%–150%)**: one-tap presets (`小 85%` · `标准 100%` · `大 115%` · `特大 130%` · `超大 145%`), `−`/`+` 5% steps, a fine slider and a live `实时预览 Preview` card in Config, plus an in-game `字号100%` quick-bar button cycling `100 → 115 → 130 → 145 → 85`. Line caps shrink to what each column holds (`min(18, ⌊colW/size⌋)`, no orphan double-wraps) and the ADV window grows upwards so 3 lines render at the chosen size; NOVEL pages, choices and the Backlog scale too.
  - Pixel-accurate glyph rendering straight from `fon.pak` (`本体80.tga` + `袋影80.tga`, covering all 3,602 CK-GAL extended kanji cells `748..4349` + off-by-one remap `4320..4350`) and `fnt.pak` via `WA2.exe`'s exact 59-range Shift-JIS / GBK cell map (`7,655` cells).
- **1280×720 Hardware-Accelerated Stage & Faithful Visuals**:
  - Premultiplied-alpha character sprites (`char.pak` `bpp=0` header repair + α=2 edge cleanup), backgrounds with time-of-day fallback, event CGs, and `f0%03d.bmp` soft-threshold (`add_x4`) pattern dissolves.
  - Exe-accurate dual-table `.AMP` color grading (`T0[Tc[c]]` with separate background/CG and sprite LUT slots) and `FB`/`F` vertex brightness modulation (`(v - 128) * 2`, neutral at `128`).
  - Frame-accurate blocking vs. asynchronous transitions (`.fnc` `flag & 0x100`: blocking `C`/`CR`/`B`/`BC`/`V`/`H`/`F`/`FB`/`SetShake` vs. non-blocking `CW`/`CRW`), screen shake, and procedural snow particle field.
- **Native ASF (`WMV3` + `WMAv2`) Movie & Gapless `LAC\0` Audio**:
  - Plays original `mv*0.pak` (`1280×720` WMV3 + WMAv2 in ASF containers) directly via a minimal LGPLv2.1 FFmpeg 7.0.2 JNI decoder (`libwa2movie.so` for `arm64-v8a` and `x86_64`) with tap-to-skip.
  - Streams `BGM.PAK`, `SE.PAK`, and `VOICE.PAK` directly from `LAC\0` byte slices with zero temp-file extraction and gapless `BGM_%03d_A.OGG` (intro) → `BGM_%03d_B.OGG` (loop) chaining.
- **Complete Extras Suite (`CG 鉴赏` · `音乐鉴赏` · `场景回想`)**:
  - **CG Gallery (`CG 鉴赏模式`)**: Backed by `WA2.exe` `.data 0x4c01b0` (`149` cards / `272` variations across `IC` and `CC/Coda`), chapter filters, `Show All` toggle, and full-screen pinch-to-zoom (`1×..4×`) variation viewer.
  - **BGM Gallery (`音乐鉴赏模式`)**: All `63` tracks in `.data 0x4c1dd0` display order with titles & singer/composer credits, `A→B` gapless intro+loop playback, `#25` Campus Fes `BGM_021`/`035` switching, `#31` Full Version auto-unlock, and transport bar.
  - **Scene Replay (`场景回想模式`)**: All `24` replay slots from `.data 0x4c1bf0` (`1` IC, `13` CC, `10` Coda) with pre-baked `tv%06d.tga` thumbnails, bilingual titles, `9999.bnr` + `GetReplayMode()` (`op 222`) script dispatch, and automatic return to the replay gallery on completion.
- **✨ AI Japanese Learning (Kotori-style breakdown)**:
  - `✨ AI解读` pill on the landscape message-window rim (immediately left of `🔊 重听`, also on unvoiced narration), a `✨ AI` key in the portrait bottom thumb bar (ADV and NOVEL; the portrait reading-deck rim keeps only `🔊 重听`), `✨ AI` next to every Backlog entry (and in the Quick Bar in landscape NOVEL mode, which has no rim pill); optional **点词解析 tap-to-analyze** on the ADV window's Japanese column (off by default).
  - Breakdown sheet (slides up from the bottom when it opens — 260 ms, scrim fading in with it, not replayed by `◀` / `▶` / `↻` or rotation; pull down on the handle / header, or from the top of either list, to return — fling momentum never closes it, and `✕` / Back slide it down the same way; compact portrait adds a thumb-zone `[◀ 上一句] [🔊 原声] [下一句 ▶]` bar): interactive furigana sentence (tap a character → its chunk, 0 ms), `▶ 原声` voice replay, register/tone badges, AI / literal / official CK-GAL translation with 对照说明, **📘 课本标准 vs 🔥 口语演变** chunk cards with a formality bar, vocabulary (JLPT, pitch accent, conjugation) and grammar cards, and multi-turn follow-up Q&A with tutor personas (小鳥 / 冬马和纱 / 小木曾雪菜).
  - Providers: **Gemini API key** or **Vertex AI** (service account JSON / access token / Express key), plus **自定义服务器地址** (custom base URL / reverse proxy, with `x-goog-api-key` / Bearer / `?key=` auth styles and extra headers). Explanations are cached (SHA-256 keyed) in app-private storage; `示例预览` and an offline phrase split work without any key.
  - **📦 全剧本离线 AI 解读包 (Offline AI Pack, no API key)**: one tap in `设置 → AI 学习` (or right inside the AI sheet when no key is configured / the network fails) downloads `wa2-ai-pack-v1.wa2ai` from the fixed GitHub Release tag [`ai-pack-v1`](https://github.com/codescv/wa2port/releases/tag/ai-pack-v1) (REST API with direct-CDN fallback when rate-limited, resumable `.part`, SHA-256 + structure verification). It contains pre-generated breakdowns for **every playable line of all 187 scenes** (71,173 lines / 58,913 distinct sentences), so `✨ AI` breakdowns, `点词`, `▶ 原声` and `◀ / ▶` stepping work **100 % offline in airplane mode**. Lookup order: your cached online regenerations → offline pack → online model (if configured). The pack is **clean-room**: it stores only AI-written Chinese, furigana spans and character offsets — never the script, CK-GAL text or speaker names; those are re-sliced from your own `script.pak` / `ck-gal.pak` at runtime.
  - Privacy: API keys and the explained lines are sent only to the endpoint you configure; settings (including secrets) live in the app-private `settings.json`.
- **Portrait Mode (`竖屏模式`, `竖屏 / 横屏 / 自动`)**:
  - Switch live from the title `⟳` pill, the in-game MENU Quick Controls or Config → 显示 (portrait by default since v1.4.13; upgrades from the old landscape default switch once, an explicit 横屏 / 自动 choice made later is kept). The layout follows the measured window (`height > width`), so foldables, tablets and split-screen work even when the system ignores the orientation request.
  - "Split-stage theater", tuned for one-handed play: the full uncropped 16:9 stage under the punch-hole, and a reading deck below with CN-above-JP stacked bilingual text at the same glyph size as the phone held sideways (`DeckLayout`, 70%–150%), in-deck scrolling, a `[🔊 重听]` pill on the deck rim for voiced lines, 点词 tap-to-analyze, choice prompt + cards side by side, and NOVEL pages inside the deck, with a 7-key thumb bar `LOG · AUTO · SKIP · ✨ AI · 日⇄双 · Q.SAVE · MENU` on the bottom gesture inset (`✨ AI` = 1-tap AI breakdown of the current line — voiced or not — in the centre slot; ≥ 48 dp touch cells even on a 360 dp phone, labels measured with the real font against the pixel-exact key width — `✨ AI` / `结束回想` shorten to `✨AI` / `退出` only when they would not fit, while `Q.SAVE` always stays English like every other key and shrinks its glyphs instead (narrow phones, wide OEM fonts such as ColorOS OPlusSans), never clipped; side padding and inset strip never leak taps into the stage). Choice cards hug the bottom of the deck, the in-game MENU is a pull-to-dismiss bottom sheet, the Backlog has `[↓ 最新 Latest] [✕ 关闭 Close]` at the bottom, and the undo pill / toasts sit right above the bar. Rotation keeps the typewriter, transitions, movies and AI drafts.
  - Every screen and overlay gets compact phone layouts with cutout / gesture-bar / keyboard-safe padding.
- **Mobile Touch Controls & Save System**:
  - Tap to reveal/advance, long-press (`≥350 ms`) to fast-skip, swipe-up for bilingual Backlog with `▶` voice replay, two-finger tap to hide window, 24 save slots + Quick Save/Load with stage thumbnails, and persistent `既読` bitsets + 1024-entry `GFLAG` system data.

## Project Structure

```text
:core  Pure Kotlin/JVM 17 — KCAP/LZSS & LAC archives, TGA/BMP/.AMP decoders, 59-range font map,
       bilingual scenario parser, LSCR bytecode VM, engine state machine, CG/BGM/Replay catalogs,
       and 31 JUnit 5 tests verified against the full 187-scene PC corpus in seconds.
:app   Android (minSdk 26, target/compileSdk 35) — Jetpack Compose UI, 1280×720 StageView/StageComposer,
       dual-pass glyph-atlas text renderer, AudioEngine, JNI FFmpeg movie player, and SAF asset importer.
```

## Build & Test

Requires **JDK 21** and **Android SDK 35** (with NDK `27.0.12077973` and CMake `3.22.1`):

```bash
export JAVA_HOME=/path/to/jdk21
export ANDROID_HOME=/path/to/Android/Sdk

# Run desktop JVM unit & full-corpus regression tests (auto-skips asset tests if WA2 install is absent)
./gradlew :core:test -Dwa2.root=/path/to/WA2

# Build Debug APK -> app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:assembleDebug

# Build Signed Release APK -> app/build/outputs/apk/release/app-release.apk
./gradlew :app:assembleRelease
```

### Installing Game Assets on Device

Copy your PC installation directory (including `IC/`, `script.pak`, `ck-gal.pak`, `fon.pak`, `fnt.pak`,
`bak.pak`, `char.pak`, `grp.pak`, `BGM.PAK`, `SE.PAK`, `VOICE.PAK`, and `mv*0.pak`) to:

```text
/sdcard/Android/data/com.wa2port.android/files/wa2/
```

Or open **资源文件夹 Asset Folder** on the Title Screen and select your game folder via the Android
Storage Access Framework (SAF) picker.

## Architecture Overview

### `:app` (`com.wa2port.android`)

| Package | Contents |
|---|---|
| (root), `ui/`, `data/` | `MainActivity`, `AppViewModel`, `TitleScreen`, `CgGalleryScreen`, `BgmGalleryScreen`, `SceneReplayScreen`, `SaveLoadScreen`, `ConfigScreen`, `AssetSetupScreen` (path scan + SAF import), `SaveStore`, `SettingsStore` |
| `game/` | `GameSession` (frame-driven engine loop, typewriter, auto/skip, quick/slot saves, replay mode guards), `GameScreen` + pure `GameLayout` (landscape letterbox / portrait split-stage geometry), two-column (landscape) / stacked portrait-deck bilingual `AdvWindow` & `NovelPage` with the rim pills — landscape `[✨ AI解读] [🔊 重听]`, portrait deck `[🔊 重听]` only (pure `AdvPills` geometry: ≥ 48 dp non-overlapping touch targets, nameplate fit), choices, `BacklogOverlay` with per-line `✨` AI breakdown and `▶` voice replay, `QuickBar` / portrait bottom 7-key `QuickBarFill` (with `✨ AI`), touch gestures |
| `render/` | `StageView` / `StageComposer` (1280×720 letterboxed compositor: `bg → sprites → layers → CG`, `.amp` LUTs, crossfade + `f0%03d.bmp` mask dissolve, `FB`/`F` brightness, snow), `AssetImageCache`, `GlyphAtlasText`, `MoviePlayer` |
| `audio/` | `AudioEngine` (BGM `_A`→`_B` gapless loop via `setNextMediaPlayer`, 4 ambient SE channels + one-shots, voice) streaming directly from `LAC\0` archive slices |
| `movie/` + `src/main/cpp` | `NativeMovieDecoder` / `AsfMoviePlayer`: plays original `mvNN0.pak` ASF (`WMV3` + `WMAv2`) via minimal LGPL FFmpeg 7.0.2 (`build_ffmpeg.sh`, prebuilt `.so` for `arm64-v8a` / `x86_64`) |
| `ai/` | `AiLearningController` (offline-first explain: cache → `OfflineAiPack` → online; follow-ups, prefetch that skips pack-covered lines), `AiPackController` (📦 download / resume / cancel / update check / delete, hot-plugs the pack), `OfflinePackCards` (settings card + in-sheet download card) |

### `:core` (`com.wa2port.core`)

| Package | Contents |
|---|---|
| `archive` | `KcapArchive` (`OkumuraLzss`; decompresses `raw[8:size]` to `usize`, handling the CK-GAL `csize` quirk), `LacArchive` (`XOR 0xFF` names), `Wa2Assets` (loose → `patch.pak` → `<dir>.pak` → `IC/<dir>.pak`, case-insensitive) |
| `image` | `TgaDecoder` (`bpp=0` repair, premultiplied alpha, 8-bpp indexed atlases), `BmpDecoder` (dissolve masks), `AmpLut` (`T0[Tc[c]]`) |
| `text` | `Wa2FontMap` (59-range Table B, `7,655` cells), `ScenarioTextParser` (SJIS-aware, trail `0x7F`, `<R…\|…>`, `<F..>`, `<W..>`, `\n`, `\k`), `BilingualTextDecoder`, `CnCellTable` (`cn_cells.tsv` + `cn_render_remap.tsv`) |
| `script` | `LscrProgram` (`.bnr`), `FunctionTable` (`.fnc` signatures + defaults + `0x100` yielding flag), `LscrVm` (RPN expressions, `if/elif/else`, `for`, `switch`, `call`/`SCall`/`SLoad`, statement-boundary resumable blocking calls), `ScenarioStore` (1:1 aligned JP `script.pak` & CN `ck-gal.pak`) |
| `engine` | `Wa2Engine` (engine functions → `StageState`, dialogue, choices, `EngineEvent`s, `replayMode`), `SaveData` / `SystemData` (JSON; `既読` bitsets, 1024-int `gflags`, `cgFlags`, `bgmFlags`), `HeadlessRunner` |
| `gallery` | `CgGallery` (`cg_cards.tsv`, 149 cards / 272 variants), `BgmGallery` (63 tracks), `SceneReplayGallery` (24 replay slots) |
| `ai` | Kotori-style breakdown (`GeminiAiClient`, `ExplainJsonCodec`, `SpanAlign`, `RubyBuilder`, `ExplainCache`) and the **offline AI pack**: `OfflineAiPack` (`.wa2ai` reader/writer: `WA2AIPK1` header, `(scene, token)` + `sha256_64(sentence)` binary-search indices, 64-entry DEFLATE blocks, 4-block LRU, clean-room re-hydration over the request), `AiPackDownloader` / `AiPackEndpointConfig` (release `ai-pack-v1`), `AiPackCorpus` / `AiPackTool` (corpus extract → compact-JSONL validate → compile + full verify/leak audit; `./gradlew :core:runAiPackTool --args="…"` or `:core:installAiPackTool`) |

## Documentation

Comprehensive reverse-engineering and architecture documentation (in Simplified Chinese) is available under [`docs/`](docs/README.md):

- **[`docs/README.md`](docs/README.md)** — Documentation index & system overview diagram
- **[`docs/reverse-engineering.md`](docs/reverse-engineering.md)** — Full reverse-engineering specification (`KCAP`/LZSS, `LAC\0`, TGA/BMP, `.AMP` dual-table LUTs, `FB`/`F` brightness, 59-range font map & CK-GAL tables, `.bnr` LSCR bytecode VM, engine opcodes, CG/BGM/Replay binary tables)
- **[`docs/architecture.md`](docs/architecture.md)** — Architecture & runtime design (`:core` / `:app` modules, unidirectional data flow, resumable VM statements, save/load & `既読` tracking, threading model, two-column bilingual layout)
- **[`docs/build-and-test.md`](docs/build-and-test.md)** — Build, test, FFmpeg rebuild, and Android deployment guide
- **[`docs/WA2_LSCR_Spec.md`](docs/WA2_LSCR_Spec.md)** — English quick-reference sheet for the LSCR bytecode VM and font range tables

## iOS

The native iOS Xcode project lives under [`ios/`](ios/README.md) (`com.wa2port.ios`, Swift 5, iOS 17+, independent version line `ios-vX.Y.Z`). It shares the portable C++20 engine core, Objective-C++ bridge, embedded LGPL FFmpeg 7.0.2 ASF decoder subset, Metal stage renderer, `AVAudioEngine` mixer, cloud save sync, and AI Japanese learning overlay.

## License

- Engine source code (`:core` and `:app`): **[MIT License](LICENSE)**.
- Bundled minimal FFmpeg 7.0.2 shared libraries (`app/src/main/cpp/ffmpeg/`): **[GNU LGPL v2.1](app/src/main/cpp/ffmpeg/COPYING.LGPLv2.1)** (dynamically linked; built with `app/src/main/cpp/build_ffmpeg.sh`).
- **No copyrighted game assets** are distributed in this repository or its releases.
