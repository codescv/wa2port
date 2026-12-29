# 构建、测试与发布指南 (Build, Test & Release Guide)

本项目为 `wa2port` v2.0.0 Capacitor 8 + Web PWA Monorepo（纯 TypeScript 引擎 + WebGL2 + WebAudio + decode-only WebAssembly）。

## 1. 环境要求

| 工具 | 版本要求 | 用途 |
|---|---|---|
| **Node.js** | `>= 22.13.0` | 构建、测试与发布脚本 |
| **pnpm** | `>= 10.26.0` | Workspace 包管理 |
| **JDK** | **21** | Android Gradle 构建 |
| **Android SDK** | **API 35** | Android APK 构建与单元测试 |
| **Xcode** | **16+ / macOS** | `packages/host-ios/WA2Port.xcodeproj` 打包 |
| **Emscripten SDK** | **3.1.64**（可选） | 仅重编译 `wa2movie.{js,wasm}` / `wa2vorbis.{js,wasm}` 时需要 |

若 Node/pnpm 不在默认 `PATH`，可通过 `scripts/dev-env.sh` 包装运行：

```bash
scripts/dev-env.sh pnpm install --frozen-lockfile
```

## 2. 类型检查、测试与对齐验证

```bash
# 全仓 TypeScript 类型检查
pnpm typecheck

# 单元测试（未设置 WA2_RESOURCE_DIR 时自动跳过真实资源测试）
pnpm test

# 带真实 WA2 PC 资源目录的全量测试
WA2_RESOURCE_DIR=/path/to/WA2 pnpm test

# 检查运行时依赖不含原生 Node Addon
pnpm run check:native

# 引擎 187 场景 manifest-only 对齐校验（无需 JDK 或旧 Kotlin 目录）
WA2_RESOURCE_DIR=/path/to/WA2 pnpm --filter @wa2port/engine parity
```

关于历史 Kotlin `:core` 基线及重新生成黄金追踪的方式，参见 [`capacitor/PARITY.md`](capacitor/PARITY.md)。

## 3. Web PWA 构建与部署

```bash
# 静态构建输出到 packages/host-web/dist/（base: '/wa2port/'）
pnpm web:build

# 发布到 gh-pages 分支（可先加 --dry-run 预览）
pnpm web:deploy -- --dry-run
pnpm web:deploy
```

- Web 版使用零拷贝 `File.slice` / `webkitdirectory` 流式读取本地游戏目录，存档与设置存于 OPFS。
- Service Worker 仅缓存应用外壳与静态资源（绝不缓存游戏 `.pak`、`?start=` 或 `Authorization` 请求），并在下次启动时自动更新。
- 如需在 Web 端启用 Google Drive OAuth，可在构建时注入 `VITE_WA2_WEB_CLIENT_ID`。

## 4. Android APK 构建与签名

```bash
export JAVA_HOME=/path/to/jdk21
export ANDROID_HOME=/path/to/Android/Sdk

# 同步 Web 资源并运行 Android JUnit 测试
pnpm --filter @wa2port/host-android cap:sync
(cd packages/host-android/android && ./gradlew testDebugUnitTest)

# 构建 Debug APK -> packages/host-android/android/app/build/outputs/apk/debug/app-debug.apk
pnpm build:apk:debug

# 构建 Release APK -> packages/host-android/android/app/build/outputs/apk/release/app-release.apk
pnpm build:apk
```

Release 签名可通过环境变量 `WA2_KEYSTORE_PATH`、`WA2_KEYSTORE_PASSWORD`、`WA2_KEY_ALIAS`、`WA2_KEY_PASSWORD` 指定；未设置时回退到 `~/.android/debug.keystore`。发布前可用 `apksigner verify --print-certs` 校验证书 SHA-1 与既有版本一致。

应用内游戏资源可通过 Android SAF 选择文件夹导入，或置于：

```text
/sdcard/Android/data/com.wa2port.android/files/wa2/
```

## 5. iOS (Xcode) 打包

```bash
# 构建共享 Web 资源并写入 packages/host-ios/WebBundle/（自动添加 JS 格式化保护头，绝不修改 .wasm/.bin）
pnpm ios:prepare
```

随后在 macOS 上打开 `packages/host-ios/WA2Port.xcodeproj`（或运行 `pnpm build:ipa`）进行签名打包。iOS 仅启用被动 Web OTA（启动时后台静默同步、下次启动生效，UI 不提供手动更新检查按钮）。

## 6. Web OTA 发布

```bash
# 需要预先配置 ECDSA P-256 私钥，绝不要将私钥提交到仓库
node scripts/release-ota.mjs --help
```

OTA manifest 经 ECDSA P-256 签名，并在客户端逐字段验签、校验 SHA-256 与路径安全后才允许解压应用。

## 7. 重编译 WebAssembly 解码模块（可选）

仅在修改 `packages/movie-wasm/csrc/` 或升级 FFmpeg 时需要运行：

```bash
packages/movie-wasm/build.sh
```

完整构建参数与 LGPL v2.1 声明见 [`../THIRD_PARTY.md`](../THIRD_PARTY.md)。
