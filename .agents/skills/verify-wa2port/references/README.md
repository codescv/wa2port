---
full_sweep_triggers:
  - packages/engine/src/**
  - packages/platform/src/**
  - packages/movie-wasm/src/**
  - packages/ui/src/app/App.tsx
  - packages/ui/src/app/Theme.css
  - packages/ui/package.json
  - packages/ui/vite.config.ts
  - pnpm-lock.yaml
---

# WA2Port UI Feature Map Index

Master index for `scripts/select-features.mjs`. Any change matching `full_sweep_triggers` forces `mode: "full"`.

## Features

| Feature | Map | Scope |
| --- | --- | --- |
| `title-and-assets` | [title-and-assets.md](./features/title-and-assets.md) | TitleScreen, AssetSetupScreen, PAK preflight, M0 Spike harness |
| `gameplay-and-media` | [gameplay-and-media.md](./features/gameplay-and-media.md) | GameScreen, WebGL2 stage renderer, streaming WebAudio, movies, gestures |
| `saveload-sync-and-galleries` | [saveload-sync-and-galleries.md](./features/saveload-sync-and-galleries.md) | Save/Load slots & locks, Cloud Sync & conflicts, CG/BGM/Replay galleries |
| `ai-and-settings` | [ai-and-settings.md](./features/ai-and-settings.md) | AI breakdown overlay, offline `.wa2ai` pack, ConfigScreen, updates & feedback |
