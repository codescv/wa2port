# wa2port — White Album 2 (PC + CK-GAL CHS) for Android, iOS & Web

Clean-room re-implementation of Leaf's AVG engine (`WA2.exe` / `WA2_chs.exe`) in pure TypeScript,
WebGL2, WebAudio, and decode-only WebAssembly, packaged as a unified **Capacitor 8** monorepo for
**Android**, **iOS**, and **static Web PWA**.

The app ships **engine only** (Bring Your Own Assets); players supply their own PC install (`IC/`,
`script.pak`, `ck-gal.pak`, `fnt.pak`, `fon.pak`, `bak.pak`, `char.pak`, `grp.pak`, `BGM.PAK`,
`SE.PAK`, `VOICE.PAK`, `mv*0.pak`).

## Highlights

- **Single Shared UI & Engine Across Android, iOS & Web**:
  - React 19 UI + WebGL2 `1280×720` stage + streaming WebAudio 3-bus engine + pure-TS `:core` port verified against all **187 scenes** (94,151 lines, 1,205,420 statements, per-line `stageSha256`, and 236/236 byte-exact SaveData JSONs).
- **Side-by-Side Bilingual Display (`中/日 双` / `中文` / `日本語`)**:
  - Instant runtime toggle between bilingual stacked/two-column layout, Simplified Chinese, and Japanese (with `<R漢字|かな>` furigana ruby) in both **ADV Window** and **Novel Full-Screen** modes.
  - **Font Size Adjustment (`字号` 70%–150%)** with one-tap presets (`85% / 100% / 115% / 130% / 145%`), live preview, and responsive portrait layout.
- **1280×720 WebGL2 Stage & Faithful Visuals**:
  - Premultiplied-alpha sprites, backgrounds with time-of-day fallback, event CGs, soft-threshold (`f0%03d.bmp`) pattern dissolves, `.AMP` dual-table LUT grading, `FB`/`F` brightness modulation, blocking vs. non-blocking transitions, screen shake, and procedural snow.
- **ASF (`WMV3` + `WMAv2`) Movie & Gapless `LAC\0` Audio**:
  - Pure-TS ASF demuxer + standalone LGPL v2.1 decode-only FFmpeg 7.0.2 WebAssembly (`wa2movie.{js,wasm}`) with YUV420p WebGL2 blit and tap-to-skip gate.
  - Clean-room MIT Ogg Vorbis WebAssembly (`wa2vorbis.{js,wasm}`) streaming `BGM.PAK`, `SE.PAK`, and `VOICE.PAK` with gapless `A→B` loop chaining and AudioWorklet sample-rate resampling (`22.05 kHz / 44.1 kHz / 48 kHz`).
- **Complete Extras Suite (`CG 鉴赏` · `音乐鉴赏` · `场景回想`)**:
  - 149 CG cards (272 variations), 63 BGM tracks, and 24 Scene Replay slots.
- **AI Japanese Learning & Offline AI Pack**:
  - Kotori-style interactive furigana breakdown, Gemini / Vertex AI / custom proxy support, plus clean-room `.wa2ai` offline pack (`ai-pack-v1`).
- **Cloud Save Sync (Google Drive & WebDAV)**:
  - Cross-platform save & system data sync with conflict resolution, Keystore/Keychain secret storage on mobile, and in-memory-only OAuth on Web.
- **Zero-Copy Large Asset Streaming (>2 GiB PAKs)**:
  - Main-thread I/O proxy keeps Workers isolated from raw asset URLs across all 3 platforms:
    - **Android**: `?start=&end=` 64-bit `FileChannel` Range handler.
    - **iOS**: `capacitor://localhost/_wa2_asset_/` 64-bit HTTP Range handler.
    - **Web**: File System Access API (`File.slice`) / `webkitdirectory` + OPFS atomic saves.
- **Updates**:
  - **Android**: manual GitHub Releases APK updater (`wa2port-v*-release.apk`) + passive ECDSA-signed Web OTA (`ota-latest`).
  - **iOS**: passive-only Web OTA (`ota-latest`, next-launch activation; no manual update check button).
  - **Web**: static PWA deployed to `gh-pages` (Service Worker updates on next launch).

## Monorepo Structure

```text
packages/engine         Pure-TS WA2 engine (archives, image decoders, CP932/CN text, LSCR VM, save/AI/i18n)
packages/movie-wasm     Pure-TS ASF demuxer + decode-only FFmpeg 7.0.2 (LGPL) & Vorbis (MIT) WASM modules
packages/platform       PlatformServices interface, Web/Capacitor adapters, Cloud Sync, Settings/Save stores
packages/ui             Shared React 19 UI, WebGL2 stage, WebAudio streaming engine, I/O proxy & workers
packages/host-web       Static Web PWA shell (Vite, base: '/wa2port/')
packages/host-android   Capacitor 8 Android shell (com.wa2port.android, Java plugins, OTA & APK updater)
packages/host-ios       Single-target Xcode iOS Capacitor shell (com.wa2port.ios, Swift 6, passive OTA)
```

*(The legacy Kotlin/Android/iOS native tree was removed after v2.0.0 parity sign-off. The last commit containing `core/` and the temporary Kotlin parity dumper is `06a15ca0453d766df6d527b97b0ff3b55f87c3ea` — see [`docs/capacitor/PARITY.md`](docs/capacitor/PARITY.md).)*

## Build & Test

Requires **Node >= 22.13**, **pnpm >= 10.26**, **JDK 21** + **Android SDK 35** (for Android builds), and **Xcode** (for iOS builds on macOS).

```bash
pnpm install --frozen-lockfile

# Typecheck & unit tests (set WA2_RESOURCE_DIR for real-asset corpus tests)
pnpm typecheck
WA2_RESOURCE_DIR=/path/to/WA2 pnpm test
pnpm run check:native

# Manifest-only engine parity (no Kotlin / JDK required)
WA2_RESOURCE_DIR=/path/to/WA2 pnpm --filter @wa2port/engine parity

# Web PWA static build (packages/host-web/dist/)
pnpm web:build

# Android Capacitor sync & APK builds (packages/host-android/android/app/build/outputs/apk/)
pnpm build:apk:debug
pnpm build:apk

# Prepare iOS WebBundle (packages/host-ios/WebBundle/) for Xcode
pnpm ios:prepare
```

See [`docs/build-and-test.md`](docs/build-and-test.md) for signing, `gh-pages` deployment, OTA releases, and WASM rebuild instructions.

## Documentation

- **[`docs/README.md`](docs/README.md)** — Documentation index
- **[`docs/build-and-test.md`](docs/build-and-test.md)** — Build, test, release, OTA, and deployment guide
- **[`docs/capacitor/PARITY.md`](docs/capacitor/PARITY.md)** — 187-scene Kotlin↔TS parity harness & provenance
- **[`docs/reverse-engineering.md`](docs/reverse-engineering.md)** — WA2 reverse-engineering specification (Chinese)
- **[`docs/WA2_LSCR_Spec.md`](docs/WA2_LSCR_Spec.md)** — LSCR bytecode VM & font range quick reference
- **[`THIRD_PARTY.md`](THIRD_PARTY.md)** — LGPL v2.1 FFmpeg 7.0.2 & MIT Vorbis WASM notices

## License

- Engine, UI, platform, and host code: **[MIT License](LICENSE)**.
- Standalone decode-only FFmpeg 7.0.2 WASM (`packages/movie-wasm/dist/wa2movie.{js,wasm}`): **[GNU LGPL v2.1](packages/movie-wasm/COPYING.LGPLv2.1)** (dynamically loaded; rebuilt via `packages/movie-wasm/build.sh`).
- **No copyrighted game assets** are distributed in this repository or its releases.
