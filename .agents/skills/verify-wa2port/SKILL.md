---
name: verify-wa2port
description: Feature-map-driven real-browser verification for WA2Port UI. Use after editing `packages/ui/**` or `packages/host-web/**`.
---

# Verify WA2Port UI

Run deterministic feature selection from your diff before running Playwright E2E checks:

```bash
scripts/dev-env.sh pnpm verify:select
scripts/dev-env.sh pnpm typecheck
scripts/dev-env.sh pnpm test
scripts/dev-env.sh pnpm check:native
```

See [references/README.md](./references/README.md) for the master feature index and `full_sweep_triggers`.
