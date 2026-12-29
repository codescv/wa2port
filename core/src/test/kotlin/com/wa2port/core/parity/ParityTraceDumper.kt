package com.wa2port.core.parity

import com.wa2port.core.TestAssets
import com.wa2port.core.engine.EngineEvent
import com.wa2port.core.engine.HeadlessRunner
import com.wa2port.core.engine.SaveData
import com.wa2port.core.engine.SystemData
import com.wa2port.core.engine.Wa2Engine
import com.wa2port.core.script.ScenarioStore
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Test
import java.io.File

/**
 * TEMPORARY golden-trace dumper for the v2.0.0 Capacitor migration (Kotlin-vs-TypeScript parity).
 *
 * Owned by the M2 engine port; removed together with `core/` in M3. Only runs when the environment
 * variable `WA2_PARITY_OUT` points at a (gitignored) output directory, so the regular `:core:test`
 * suite is unaffected. See `docs/capacitor/PARITY.md` and `scripts/golden-parity.mjs`.
 *
 * Modes (`WA2_PARITY_MODE`):
 *  - `golden`  : per-scene standalone traces, story playthroughs, scene replay, save checkpoints (K1).
 *  - `crossload`: loads TS-written saves from `<out>/ts-saves/` and steps 50 lines each (K2).
 *
 * Every record is one JSON object per line (NDJSON). Never commit the output.
 */
class ParityTraceDumper {
    private val out: File? = System.getenv("WA2_PARITY_OUT")?.takeIf { it.isNotBlank() }?.let { File(it) }
    private val mode: String = System.getenv("WA2_PARITY_MODE") ?: "golden"

    @Test
    fun dump() {
        assumeTrue(out != null, "WA2_PARITY_OUT not set")
        val assets = TestAssets.require()
        val dir = File(out!!, "kotlin").apply { mkdirs() }
        val store = ScenarioStore(assets)
        when (mode) {
            "golden" -> golden(assets, store, dir)
            "crossload" -> crossload(assets, store, dir)
            else -> error("unknown mode $mode")
        }
    }

    // ------------------------------------------------------------------------------------------

    private fun golden(assets: com.wa2port.core.archive.Wa2Assets, store: ScenarioStore, dir: File) {
        val scenes = store.sceneNames
        File(dir, "scenes.json").writeText(JsonArray(scenes.map { JsonPrimitive(it) }).toString())
        val sceneDir = File(dir, "scenes").apply { mkdirs() }
        for (scene in scenes) {
            val engine = Wa2Engine(assets, store, SystemData())
            var step = 0
            val runner = HeadlessRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
            val ok = engine.start(scene)
            val lines = if (ok) runner.run(maxLines = Int.MAX_VALUE, maxFrames = 2_000_000, stayIn = scene) else 0
            writeTrace(File(sceneDir, "$scene.ndjson"), scene, ok, lines, engine, runner)
        }
        // Story playthroughs (multi-seed) from 1001 and 2001.
        val storyDir = File(dir, "story").apply { mkdirs() }
        for (start in listOf("1001", "2001")) {
            for (seed in 0 until 3) {
                val engine = Wa2Engine(assets, store, SystemData())
                var step = 0
                val runner = HeadlessRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else (k + seed) % opts.size }
                val ok = engine.start(start)
                val lines = if (ok) runner.run(maxLines = 4000, maxFrames = 4_000_000) else 0
                writeTrace(File(storyDir, "${start}_seed$seed.ndjson"), start, ok, lines, engine, runner)
            }
        }
        // Scene replay slots 1..24.
        val replayDir = File(dir, "replay").apply { mkdirs() }
        for (slot in 1..24) {
            val engine = Wa2Engine(assets, store, SystemData())
            var step = 0
            val runner = HeadlessRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
            val ok = engine.startReplay(slot)
            val lines = if (ok) runner.run(maxLines = 3000, maxFrames = 3_000_000) else 0
            writeTrace(File(replayDir, "slot_%02d.ndjson".format(slot)), "replay$slot", ok, lines, engine, runner)
        }
        // Save checkpoints: run N lines, save (A), then fresh engine loads A and steps 50 lines.
        val saveDir = File(dir, "saves").apply { mkdirs() }
        for ((scene, n) in CHECKPOINTS) {
            val engine = Wa2Engine(assets, store, SystemData())
            var step = 0
            val runner = HeadlessRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
            if (!engine.start(scene)) continue
            runner.run(maxLines = n, maxFrames = 2_000_000)
            val save = engine.save(null).copy(timestamp = 0L)
            val name = "${scene}_$n"
            File(saveDir, "$name.json").writeText(save.toJson())
            stepAfterLoad(assets, store, SaveData.fromJson(save.toJson()), File(saveDir, "$name.after.ndjson"), name)
        }
    }

    private fun crossload(assets: com.wa2port.core.archive.Wa2Assets, store: ScenarioStore, dir: File) {
        val inDir = File(out!!, "ts-saves")
        val outDir = File(dir, "crossload").apply { mkdirs() }
        val files = inDir.listFiles { f -> f.name.endsWith(".json") }?.sortedBy { it.name } ?: emptyList()
        for (f in files) {
            val name = f.name.removeSuffix(".json")
            stepAfterLoad(assets, store, SaveData.fromJson(f.readText()), File(outDir, "$name.after.ndjson"), name)
        }
    }

    private fun stepAfterLoad(
        assets: com.wa2port.core.archive.Wa2Assets,
        store: ScenarioStore,
        save: SaveData,
        file: File,
        label: String,
    ) {
        val engine = Wa2Engine(assets, store, SystemData())
        var step = 0
        val runner = HeadlessRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
        engine.load(save)
        val lines = runner.run(maxLines = 50, maxFrames = 2_000_000)
        writeTrace(file, label, true, lines, engine, runner)
    }

    // ------------------------------------------------------------------------------------------

    private fun writeTrace(file: File, label: String, ok: Boolean, lines: Int, engine: Wa2Engine, runner: HeadlessRunner) {
        val sb = StringBuilder()
        fun emit(obj: Map<String, JsonElement>) {
            sb.append(JsonObject(obj).toString()).append('\n')
        }
        emit(mapOf("rec" to s("meta"), "label" to s(label), "started" to JsonPrimitive(ok), "lines" to JsonPrimitive(lines)))
        for (t in runner.trace) {
            emit(
                mapOf(
                    "rec" to s("line"), "scene" to s(t.scene), "lineNo" to JsonPrimitive(t.lineNo),
                    "speakerJp" to s(t.speakerJp), "speakerCn" to s(t.speakerCn), "jp" to s(t.jp), "cn" to s(t.cn),
                    "voice" to s(t.voice), "bg" to s(t.bg), "cg" to s(t.cg),
                    "sprites" to JsonArray(t.sprites.map { s(it) }), "lut" to s(t.lut),
                ),
            )
        }
        for (e in runner.events) emit(mapOf("rec" to s("event")) + eventJson(e))
        for (c in runner.choicesSeen) emit(mapOf("rec" to s("choices"), "options" to JsonArray(c.map { s(it) })))
        emit(mapOf("rec" to s("scenes"), "visited" to JsonArray(runner.scenesVisited.map { s(it) })))
        emit(mapOf("rec" to s("system"), "json" to s(engine.system.toJson())))
        val save = engine.save(null).copy(timestamp = 0L)
        emit(mapOf("rec" to s("save"), "json" to s(save.toJson())))
        emit(
            mapOf(
                "rec" to s("stats"),
                "statements" to JsonPrimitive(engine.vm.statementsExecuted),
                "unknownOps" to JsonObject(engine.vm.unknownOps.toSortedMap().mapValues { JsonPrimitive(it.value) }),
                "unhandledOps" to JsonObject(engine.unhandledOps.toSortedMap().mapKeys { it.key.toString() }.mapValues { JsonPrimitive(it.value) }),
                "missingAssets" to JsonArray(engine.missingAssets.map { s(it) }),
                "log" to JsonArray(engine.logLines.map { s(it) }),
                "nowMs" to JsonPrimitive(engine.nowMs),
                "wait" to s(engine.wait?.let { it::class.simpleName }),
                "scene" to s(engine.scene),
            ),
        )
        file.writeText(sb.toString())
    }

    private fun s(v: String?): JsonElement = if (v == null) JsonNull else JsonPrimitive(v)

    private fun eventJson(e: EngineEvent): Map<String, JsonElement> = when (e) {
        is EngineEvent.PlayBgm -> mapOf("kind" to s("PlayBgm"), "track" to JsonPrimitive(e.track), "intro" to s(e.intro), "loop" to s(e.loop), "fadeMs" to JsonPrimitive(e.fadeMs), "volume" to JsonPrimitive(e.volume))
        is EngineEvent.StopBgm -> mapOf("kind" to s("StopBgm"), "fadeMs" to JsonPrimitive(e.fadeMs))
        is EngineEvent.PlaySe -> mapOf("kind" to s("PlaySe"), "channel" to JsonPrimitive(e.channel), "name" to s(e.name), "loop" to JsonPrimitive(e.loop), "volume" to JsonPrimitive(e.volume), "fadeMs" to JsonPrimitive(e.fadeMs))
        is EngineEvent.StopSe -> mapOf("kind" to s("StopSe"), "channel" to JsonPrimitive(e.channel), "fadeMs" to JsonPrimitive(e.fadeMs))
        is EngineEvent.SeVolume -> mapOf("kind" to s("SeVolume"), "channel" to JsonPrimitive(e.channel), "volume" to JsonPrimitive(e.volume), "fadeMs" to JsonPrimitive(e.fadeMs))
        is EngineEvent.PlayVoice -> mapOf("kind" to s("PlayVoice"), "voice" to JsonObject(mapOf("file" to s(e.voice.file), "charId" to JsonPrimitive(e.voice.charId))))
        EngineEvent.StopVoice -> mapOf("kind" to s("StopVoice"))
        is EngineEvent.PlayMovie -> mapOf("kind" to s("PlayMovie"), "stem" to s(e.stem))
        is EngineEvent.SceneChanged -> mapOf("kind" to s("SceneChanged"), "scene" to s(e.scene))
        EngineEvent.GameEnded -> mapOf("kind" to s("GameEnded"))
    }

    companion object {
        /** (scene, lines before the checkpoint save). */
        val CHECKPOINTS: List<Pair<String, Int>> = listOf(
            "1001" to 30, "1002" to 80, "1012" to 120, "2001" to 40, "2031" to 150, "3001" to 60,
        )
    }
}
