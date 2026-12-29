package com.wa2port.core.parity

import com.wa2port.core.TestAssets
import com.wa2port.core.engine.ChoiceOption
import com.wa2port.core.engine.EngineEvent
import com.wa2port.core.engine.JSON
import com.wa2port.core.engine.SaveData
import com.wa2port.core.engine.SkipMode
import com.wa2port.core.engine.StageState
import com.wa2port.core.engine.SystemData
import com.wa2port.core.engine.Wa2Engine
import com.wa2port.core.script.ScenarioStore
import com.wa2port.core.script.WaitState
import com.wa2port.core.text.TextLang
import java.security.MessageDigest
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
            val runner = ParityRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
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
                val runner = ParityRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else (k + seed) % opts.size }
                val ok = engine.start(start)
                val lines = if (ok) runner.run(maxLines = 4000, maxFrames = 4_000_000) else 0
                writeTrace(File(storyDir, "${start}_seed$seed.ndjson"), start, ok, lines, engine, runner)
            }
        }
        // Skip-mode story run: SkipMode.ALL from 1001, recording every auto-advanced message.
        run {
            val engine = Wa2Engine(assets, store, SystemData())
            engine.skipMode = SkipMode.ALL
            var step = 0
            val runner = ParityRunner(engine, 16, recordAutoAdvanced = true) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
            val ok = engine.start("1001")
            val lines = if (ok) runner.run(maxLines = 4000, maxFrames = 4_000_000) else 0
            writeTrace(File(storyDir, "1001_skipAll.ndjson"), "1001", ok, lines, engine, runner)
        }
        // Scene replay slots 1..24.
        val replayDir = File(dir, "replay").apply { mkdirs() }
        for (slot in 1..24) {
            val engine = Wa2Engine(assets, store, SystemData())
            var step = 0
            val runner = ParityRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
            val ok = engine.startReplay(slot)
            val lines = if (ok) runner.run(maxLines = 3000, maxFrames = 3_000_000) else 0
            writeTrace(File(replayDir, "slot_%02d.ndjson".format(slot)), "replay$slot", ok, lines, engine, runner)
        }
        // Save checkpoints: run N lines, save (A), then fresh engine loads A and steps 50 lines.
        val saveDir = File(dir, "saves").apply { mkdirs() }
        for ((scene, n) in CHECKPOINTS) {
            val engine = Wa2Engine(assets, store, SystemData())
            var step = 0
            val runner = ParityRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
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
        val runner = ParityRunner(engine, 16) { opts -> val k = step++; if (opts.isEmpty()) 0 else k % opts.size }
        engine.load(save)
        val lines = runner.run(maxLines = 50, maxFrames = 2_000_000)
        writeTrace(file, label, true, lines, engine, runner)
    }

    // ------------------------------------------------------------------------------------------

    private fun writeTrace(file: File, label: String, ok: Boolean, lines: Int, engine: Wa2Engine, runner: ParityRunner) {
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
                    "stageSha256" to s(t.stageSha256),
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

/** One recorded stop: `HeadlessRunner.TraceLine` + SHA-256 of the canonical `StageState` JSON. */
data class ParityTraceLine(
    val scene: String,
    val lineNo: Int,
    val speakerJp: String,
    val speakerCn: String,
    val jp: String,
    val cn: String,
    val voice: String?,
    val bg: String?,
    val cg: String?,
    val sprites: List<String>,
    val lut: String?,
    val stageSha256: String,
)

/**
 * Line-for-line copy of `HeadlessRunner.run` (kept here so `core/src/main` stays untouched) that
 * additionally hashes the full stage at every recorded stop and can record messages that skip mode
 * advances automatically. Mirrors `packages/engine/src/engine/headless-runner.ts`.
 */
class ParityRunner(
    val engine: Wa2Engine,
    private val frameMs: Long = 16,
    private val recordAutoAdvanced: Boolean = false,
    private val chooser: (List<ChoiceOption>) -> Int = { 0 },
) {
    val trace = ArrayList<ParityTraceLine>()
    val events = ArrayList<EngineEvent>()
    val choicesSeen = ArrayList<List<String>>()
    val scenesVisited = LinkedHashSet<String>()

    fun run(maxLines: Int = Int.MAX_VALUE, maxFrames: Int = 2_000_000, stayIn: String? = null): Int {
        var frames = 0
        var lines = 0
        while (frames < maxFrames) {
            val w = engine.update(frameMs)
            frames++
            scenesVisited += engine.scene
            events += engine.drainEvents()
            if (stayIn != null && !engine.scene.equals(stayIn, true) && engine.scene != "") {
                if (!engine.scene.lowercase().startsWith("catch")) break
            }
            when (w) {
                WaitState.Click -> {
                    if (engine.willAutoAdvance) {
                        if (recordAutoAdvanced) {
                            record()
                            lines++
                            if (lines >= maxLines) return lines
                        }
                        continue
                    }
                    record()
                    lines++
                    if (lines >= maxLines) return lines
                    engine.advance()
                }
                WaitState.Choice -> {
                    choicesSeen += engine.choices.map { engine.plain(it.jp, TextLang.JP) }
                    engine.choose(chooser(engine.choices).coerceIn(0, (engine.choices.size - 1).coerceAtLeast(0)))
                }
                is WaitState.Movie -> engine.movieFinished()
                WaitState.Ended -> break
                else -> {}
            }
        }
        return lines
    }

    private fun record() {
        val l = engine.currentLine ?: return
        val st = engine.stage
        trace += ParityTraceLine(
            scene = l.ref.scene,
            lineNo = l.ref.lineNo,
            speakerJp = engine.plain(l.speakerJp, TextLang.JP),
            speakerCn = engine.plain(l.speakerCn, TextLang.CN),
            jp = engine.plain(l.jp, TextLang.JP),
            cn = engine.plain(l.cn, TextLang.CN),
            voice = l.ref.voice?.file,
            bg = st.bg,
            cg = st.cg,
            sprites = st.sprites.map { it.image },
            lut = st.lut,
            stageSha256 = stageSha256(st),
        )
    }

    companion object {
        fun stageSha256(stage: StageState): String {
            val bytes = JSON.encodeToString(StageState.serializer(), stage).toByteArray(Charsets.UTF_8)
            return MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        }
    }
}
