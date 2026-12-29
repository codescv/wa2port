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
| **Scenes** | each scene standalone, `stayIn = scene`, until the scene ends / leaves | `chooser = step % n`, 16 ms frames, `random = 0` |
| **Story** | multi-scene playthroughs from `1001` and `2001` (3 chooser seeds each) | same |
| **Replay** | Scene Replay slots `1..24` through the `9999.bnr` dispatcher | same |
| **Cross-load** | Kotlin save → TS load + 50 lines → TS save → Kotlin load + 50 lines (incl. iOS-shaped saves) | same |

Each trace record is one of `meta`, `line` (JP/CN plain text, speaker, voice, `LineRef`),
`event` (the `EngineEvent` stream), `choice`, `system` (`SystemData` JSON), `save`
(checkpoint `SaveData` JSON) and `stats` (statement count, unknown / unhandled opcode histogram).

**Normalization** (`scripts/golden-parity.mjs`): every record is re-serialized with sorted object
keys (`system` / `save` JSON payloads are parsed and canonicalized too) so that only semantic
differences count. In addition, the raw `SaveData` JSON strings are compared **byte for byte**
(the TS encoder reproduces kotlinx.serialization field order, Java `HashMap` iteration order,
`Float.toString()`, `WaitState` FQCN `type` tags and Java `BitSet.toByteArray()` Base64).

## Pass criteria

* 0 unknown opcodes and 0 unhandled opcodes in every scene.
* 100 % identical normalized traces for all 187 scenes, all story seeds, all 24 replay slots and
  every cross-load hop.
* Raw `SaveData` JSON byte-identical for every checkpoint.
* Without Kotlin goldens (e.g. after M3), every TS scene hash must match the committed manifest.

## Latest result

| Check | Result |
|---|---|
| Scenes (normalized traces identical) | **187 / 187** |
| Story playthroughs | **6 / 6** |
| Scene Replay slots | **24 / 24** |
| Bidirectional SaveData cross-load | **18 / 18** |
| Raw SaveData JSON byte-exact | **235 / 235** |
| Unknown / unhandled opcodes | **0 / 0** |
| Totals (scene phase) | 94 151 dialogue lines, 1 205 420 statements |

## Manifest schema (`scene-manifest.json`, schema 1)

```jsonc
{
  "schema": 1,
  "generator": "scripts/golden-parity.mjs",
  "note": "Hash-only parity manifest …",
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
  "story": [ { "run": "1001_seed0", "lineCount": 0, "traceSha256": "…" } ],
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

# Full Kotlin-vs-TS comparison (regenerates Kotlin goldens first):
JAVA_HOME=/path/to/jdk21 ANDROID_HOME=/path/to/Android/Sdk \
  scripts/dev-env.sh node scripts/golden-parity.mjs --kotlin

# After an intentional engine change that keeps Kotlin parity, refresh the manifest:
JAVA_HOME=… ANDROID_HOME=… scripts/dev-env.sh node scripts/golden-parity.mjs --kotlin --write-manifest
```

Flags: `--resource <dir>`, `--out <dir>`, `--kotlin`, `--write-manifest` (refused unless Kotlin
goldens are present and every trace is identical), `--no-crossload`. The script exits `0` and
prints `SKIP` when no WA2 install is found, so CI without game data stays green. The vitest
real-asset suites (`archive`, `image`, `scenario`, `vm`, `gallery`, `deck-layout`,
`furigana-pack`, `ai-pack-corpus`, `qa-verification`) skip the same way when
`WA2_RESOURCE_DIR` is unset.

## Regenerating goldens after `core/` is removed (M3+)

The Kotlin side is produced by a **temporary** JUnit dumper,
`core/src/test/kotlin/com/wa2port/core/parity/ParityTraceDumper.kt` (env-gated by
`WA2_PARITY_OUT`; a no-op in the regular `:core:test` run). It is deleted together with `core/` in
M3. To regenerate fresh goldens later, check out the last commit that still contains `core/` and
the dumper in a temporary worktree and point the harness at it:

```bash
git worktree add /tmp/wa2-legacy <last-commit-with-core-and-dumper>   # e.g. the M2 engine merge
( cd /tmp/wa2-legacy && JAVA_HOME=… ANDROID_HOME=… \
    WA2_ROOT="$WA2_RESOURCE_DIR" WA2_PARITY_OUT="$WA2_PARITY_DIR" WA2_PARITY_MODE=golden \
    ./gradlew --offline :core:test --tests com.wa2port.core.parity.ParityTraceDumper --rerun-tasks )
scripts/dev-env.sh node scripts/golden-parity.mjs        # compares TS against $WA2_PARITY_DIR/kotlin
git worktree remove /tmp/wa2-legacy
```

The Kotlin `:core` sources are identical to the pre-migration baseline `c4b8dc5`; the dumper only
adds the test file above.

## Provenance of generated tables

* `packages/engine/src/text/cp932-table.ts` — the complete JDK `windows-31j` (MS932) decode and
  one-way encode table, generated once from the JDK charset and stored deflated + Base64. It was
  verified byte-exact against the JDK for all 65 536 two-byte sequences and all single bytes.
  Browser `TextDecoder('shift_jis')` is intentionally not used (it differs on vendor extensions
  and rejects the custom CN `0x??7F` atlas codes).
* `packages/engine/data/*` — verbatim copies of `core/src/main/resources/wa2/`
  (`cn_cells.tsv`, `cn_render_remap.tsv`, `cg_cards.tsv`, `sjis_rows.txt`, `wa2_furigana.bin`),
  injected by the host via `installEngineData()`; `wa2_furigana.bin` is loaded lazily.
