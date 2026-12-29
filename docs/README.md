# White Album 2 跨平台移植版开发文档 (Documentation Index)

欢迎查阅 `wa2port` v2.0.0（《白色相簿2 / White Album 2》PC 原版 + 澄空学园 CK-GAL 汉化版洁净室重实现引擎）开发文档。项目采用 **Capacitor 8 + React 19 + WebGL2 + WebAudio + WebAssembly** 单仓架构，在不打包任何版权资源（BYOA）的前提下统一支持 **Android**、**iOS** 与 **Web PWA**。

## 文档导航 (Contents)

| 文档 | 核心内容 |
|---|---|
| **[`build-and-test.md`](./build-and-test.md)** | Node/pnpm、Android Gradle、iOS Xcode、WASM 重编译、Web `gh-pages` 部署与 OTA 发布指南 |
| **[`capacitor/PARITY.md`](./capacitor/PARITY.md)** | 187 场景 Kotlin↔TS 黄金对齐验证、逐行 `stageSha256`、`skipAll` 与历史基线 `06a15ca` 溯源 |
| **[`reverse-engineering.md`](./reverse-engineering.md)** | 针对 `WA2.exe` / `WA2_chs.exe` 及全部数据包的完整逆向工程规范（容器、图像、字库、LSCR VM、鉴赏表） |
| **[`architecture.md`](./architecture.md)** | 早期架构设计参考（注：原生 `:core` / `:app` / `ios/` 已在 v2.0.0 迁移完成后移除） |
| **[`WA2_LSCR_Spec.md`](./WA2_LSCR_Spec.md)** | LSCR 字节码 VM 与字库区间英文速查表 |

## 系统总览 (v2.0.0 Architecture)

```mermaid
flowchart LR
    subgraph Assets["PC 游戏资源 (BYOA, 8.0 GB)"]
        PAK["KCAP / LAC / ASF\n(.pak / .PAK)"]
    end

    subgraph WebLayer["共享 TypeScript 层"]
        ENG["@wa2port/engine\n归档 / 文本 / LSCR VM / 存档 / AI"]
        WASM["@wa2port/movie-wasm\nASF Demux + wa2movie / wa2vorbis"]
        UI["@wa2port/ui\nReact 19 / WebGL2 / WebAudio / I/O Proxy"]
        PLAT["@wa2port/platform\nPlatformServices / Cloud Sync / Stores"]
    end

    subgraph Hosts["三大宿主"]
        WEB["host-web\nStatic PWA (File.slice + OPFS)"]
        AND["host-android\nCapacitor 8 (?start=&end= Range + OTA + APK Updater)"]
        IOS["host-ios\nXcode Capacitor (capacitor:// Range + Passive OTA)"]
    end

    PAK --> PLAT
    PLAT --> UI
    ENG --> UI
    WASM --> UI
    UI --> WEB & AND & IOS
```
