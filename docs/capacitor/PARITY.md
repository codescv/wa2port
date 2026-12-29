# Kotlin ↔ TypeScript Golden Parity (`@wa2port/engine`)

This document describes how the v2.0.0 TypeScript engine (`packages/engine`) is proven
semantically identical to the legacy Android Kotlin `:core` module across the whole game, and how
to regenerate the goldens at any time — including after `core/` has been removed from the tree.

> [!IMPORTANT]
> Traces contain game text and are therefore **never committed**. They are written to the
> gitignored `resource/parity/` directory. The only committed artifact is the hash-only
> [`packages/engine/test/parity/scene-manifest.json`](../../packages/engine/test/parity/scene-manifest.json).

## What is compared

For every one of the **187** `.bnr` scenes, both engines run the same deterministic headless
playthrough and emit one NDJSON trace:

| Phase | Scope | Determinism |
|---|---|---|
| **Scenes** | each scene standalone, `stayIn = scene`, until the scene ends / leaves | `chooser = step % n`, 16 ms frames, engine clock `0` |
| **Story** | multi-scene playthroughs from `1001` and `2001` (3 chooser seeds each), plus one `skipMode = ALL` run from `1001` that records every auto-advanced message | same |
| **Replay** | Scene Replay slots `1..24` through the `9999.bnr` dispatcher | same |
| **Cross-load** | Kotlin save → TS load + 50 lines → TS save → Kotlin load + 50 lines (incl. iOS-shaped saves) | same |

Each trace record is one of `meta`, `line` (JP/CN plain text, speaker, voice, `LineRef`, plus
`stageSha256` — the SHA-256 of the **full canonical `StageState`** at that stop: sprite
position/scale/brightness/order, transitions, tints, flashes, calendar card, BMP layers…),
`event` (the `EngineEvent` stream), `choice`, `system` (`SystemData` JSON), `save`
(checkpoint `SaveData` JSON) and `stats` (statement count, unknown / unhandled opcode histogram).

**Randomness**: neither engine is seeded — the legacy Kotlin VM calls `Math.random()` directly.
Parity is deterministic because none of these runs executes the RNG opcode; the harness counts
TypeScript RNG calls (`randomCalls` in the summary) and fails the run if any occur.

**Normalization** (`scripts/golden-parity.mjs`): every record is re-serialized with sorted object
keys (`system` / `save` JSON payloads are parsed and canonicalized too) so that only semantic
differences count. In addition, the raw `SaveData` JSON strings are compared **byte for byte**
(the TS encoder reproduces kotlinx.serialization field order, Java `HashMap` iteration order,
`Float.toString()`, `WaitState` FQCN `type` tags and Java `BitSet.toByteArray()` Base64).

## Pass criteria

All of the following make `scripts/golden-parity.mjs` exit non-zero:

* any unknown opcode, any unhandled opcode, or any RNG call;
* with Kotlin goldens: any normalized-trace difference (187 scenes, 7 story runs, 24 replay
  slots, every cross-load hop) or any raw `SaveData` JSON that is not byte-identical;
* without Kotlin goldens (after M3): any scene, story **or** replay `traceSha256` that differs
  from the committed manifest.

**Asset fingerprint**: the hashes cover per-install details (e.g. the `missingAssets` list and the
engine log), so they are only comparable on the same WA2 asset set. The manifest stores
`assetFingerprint` (SHA-256 over the sorted `relative/path:size` list of the install — no file
contents, no text). On an install with a different fingerprint the manifest comparison is
reported as skipped instead of failing; the opcode / RNG gates still apply.

## Latest result

| Check | Result |
|---|---|
| Scenes (normalized traces identical) | **187 / 187** |
| Story playthroughs (incl. `skipMode = ALL`) | **7 / 7** |
| Scene Replay slots | **24 / 24** |
| Bidirectional SaveData cross-load | **18 / 18** |
| Raw SaveData JSON byte-exact | **236 / 236** |
| Unknown / unhandled opcodes, RNG calls | **0 / 0, 0** |
| Manifest-mode hashes checked (scenes + story + replay) | **218 / 218** |
| Totals (scene phase) | 94 151 dialogue lines, 1 205 420 statements |

## Manifest schema (`scene-manifest.json`, schema 2)

```jsonc
{
  "schema": 2,
  "generator": "scripts/golden-parity.mjs",
  "note": "Hash-only parity manifest …",
  "assetFingerprint": "…",      // SHA-256 of the sorted install listing (paths + sizes)
  "sceneCount": 187,
  "totals": { "lines": 0, "statements": 0, "unknownOps": 0 },
  "scenes": [
    {
      "scene": "1001",            // .bnr name only
      "lineCount": 0,
      "statementCount": 0,
      "unknownOpCount": 0,
      "traceSha256": "…",         // SHA-256 of the whole normalized trace
      "eventsSha256": "…",        // EngineEvent records only
      "systemSha256": "…"         // SystemData snapshot records only
    }
  ],
  "story": [ { "run": "1001_seed0", "lineCount": 0, "traceSha256": "…" }, /* … */ { "run": "1001_skipAll", … } ],
  "replay": [ { "slot": 1, "lineCount": 0, "traceSha256": "…" } ]
}
```

No field contains game text: only scene names, counts and SHA-256 digests.

## Running the harness

Prerequisites: `pnpm install`, your own WA2 install (the directory containing `script.pak` /
`ck-gal.pak`), and — only for regenerating Kotlin goldens — a JDK 17–21 plus the Android SDK
(the Gradle build configures `:app`).

```bash
export WA2_RESOURCE_DIR=/path/to/WA2            # never committed
export WA2_PARITY_DIR=$PWD/resource/parity      # gitignored (default)

# TS-only check against the committed manifest (works without core/ and without a JDK):
scripts/dev-env.sh node scripts/golden-parity.mjs
# (same via the package script)
scripts/dev-env.sh pnpm --filter @wa2port/engine parity

# Full Kotlin-vs-TS comparison (regenerates Kotlin goldens first):
JAVA_HOME=/path/to/jdk21 ANDROID_HOME=/path/to/Android/Sdk \
  scripts/dev-env.sh node scripts/golden-parity.mjs --kotlin

# After an intentional engine change that keeps Kotlin parity, refresh the manifest:
JAVA_HOME=… ANDROID_HOME=… scripts/dev-env.sh node scripts/golden-parity.mjs --kotlin --write-manifest
```

Flags: `--resource <dir>`, `--out <dir>`, `--kotlin`, `--write-manifest` (refused unless Kotlin
goldens are present and every pass criterion holds), `--no-crossload`. The script exits `0` and
prints `SKIP` when no WA2 install is found, so CI without game data stays green. The vitest
real-asset suites (`archive`, `image`, `scenario`, `vm`, `gallery`, `deck-layout`,
`furigana-pack`, `ai-pack-corpus`, `qa-verification`) skip the same way when
`WA2_RESOURCE_DIR` is unset.

## Regenerating goldens after `core/` is removed (M3+)

The Kotlin side is produced by a **temporary** JUnit dumper,
`core/src/test/kotlin/com/wa2port/core/parity/ParityTraceDumper.kt` (env-gated by
`WA2_PARITY_OUT`; a no-op in the regular `:core:test` run). It is deleted together with `core/` in
M3. **Before** the commit that deletes `core/`, tag the last commit that still contains `core/`
and the dumper so it stays reachable even if branches are squashed (and push the tag together
with the release branch):

```bash
git tag -a wa2port-parity-golden-v2 <last-commit-with-core> -m "Kotlin :core + ParityTraceDumper (parity goldens)"
```

To regenerate fresh goldens later, check out that tag in a temporary worktree and point the
harness at it:

```bash
git worktree add /tmp/wa2-legacy wa2port-parity-golden-v2
( cd /tmp/wa2-legacy && JAVA_HOME=… ANDROID_HOME=… \
    WA2_ROOT="$WA2_RESOURCE_DIR" WA2_PARITY_OUT="$WA2_PARITY_DIR" WA2_PARITY_MODE=golden \
    ./gradlew --offline :core:test --tests com.wa2port.core.parity.ParityTraceDumper --rerun-tasks )
scripts/dev-env.sh node scripts/golden-parity.mjs        # compares TS against $WA2_PARITY_DIR/kotlin
git worktree remove /tmp/wa2-legacy
```

The Kotlin `:core` sources are identical to the pre-migration baseline `c4b8dc5`; the dumper only
adds the test file above (including `ParityRunner`, a line-for-line copy of `HeadlessRunner.run`
that also hashes the stage and can record skipped messages, so `core/src/main` stays untouched).

## Web platform floor

`packages/engine/src/diag/log-redactor.ts` compiles regexes with lookbehind and Unicode property
escapes (`\p{L}`) at import time. The native WebView floors (Android WebView 91+, iOS 17+)
support both; on the Web this means Safari **16.4+** (older Safari fails at engine import).

## Provenance of generated tables

* `packages/engine/src/text/cp932-table.ts` — the complete JDK `windows-31j` (MS932) decode and
  one-way encode table, generated once from the JDK charset and stored deflated + Base64. It was
  verified byte-exact against the JDK for all 65 536 two-byte sequences and all single bytes.
  Browser `TextDecoder('shift_jis')` is intentionally not used (it differs on vendor extensions
  and rejects the custom CN `0x??7F` atlas codes).
* `packages/engine/data/*` — verbatim copies of `core/src/main/resources/wa2/`
  (`cn_cells.tsv`, `cn_render_remap.tsv`, `cg_cards.tsv`, `sjis_rows.txt`, `wa2_furigana.bin`),
  injected by the host via `installEngineData()`; `wa2_furigana.bin` is loaded lazily.
