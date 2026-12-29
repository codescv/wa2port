---
feature: title-and-assets
watches:
  - packages/ui/src/spike/**
  - packages/ui/src/features/title/**
  - packages/ui/src/features/assets/**
  - packages/host-web/**
---

# Title, Assets & M0 Spike

## Key Selectors

- `data-testid="spike-table"` — M0 platform capability verification table (default landing view during scaffold)
- `data-testid="spike-row-module_worker"`
- `data-testid="spike-row-range_fetch"`
- `data-testid="spike-row-audio_worklet"`
- `data-testid="spike-row-webgl2_lut"`
- `data-testid="spike-row-worker_direct_fetch"` (non-gating informational row)
- `window.__wa2SpikeRerun()` — deterministic re-run hook for automated native/web spike verification
