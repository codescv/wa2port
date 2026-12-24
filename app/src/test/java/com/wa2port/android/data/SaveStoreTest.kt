package com.wa2port.android.data

import com.wa2port.core.engine.AudioState
import com.wa2port.core.engine.SaveData
import com.wa2port.core.engine.StageState
import com.wa2port.core.script.VmSnapshot
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

class SaveStoreTest {
    @TempDir
    lateinit var dir: File

    private fun data(ts: Long, scene: String = "1001") = SaveData(
        timestamp = ts,
        scene = scene,
        vm = VmSnapshot(scene, 0, emptyList(), emptyList(), emptyList(), emptyMap(), null),
        stage = StageState(),
        audio = AudioState(),
    )

    @Test
    fun reservedSlotsMapToTheirOwnFiles() {
        val store = SaveStore(dir)
        assertEquals("auto.json", store.file(SaveStore.AUTO_SLOT).name)
        assertEquals("undo.json", store.file(SaveStore.UNDO_SLOT).name)
        assertEquals("quick.json", store.file(SaveStore.QUICK_SLOT).name)
        assertEquals("slot_07.json", store.file(7).name)
    }

    @Test
    fun latestContinuableIgnoresUndoEvenWhenNewest() = runBlocking {
        val store = SaveStore(dir)
        assertNull(store.latestContinuable())
        store.write(3, data(100))
        store.write(SaveStore.AUTO_SLOT, data(300, "2001"))
        store.write(SaveStore.QUICK_SLOT, data(200))
        store.write(SaveStore.UNDO_SLOT, data(999))
        val latest = store.latestContinuable()
        assertEquals(SaveStore.AUTO_SLOT, latest?.slot)
        assertEquals("2001", latest?.scene)
        assertEquals(SaveStore.AUTO_SLOT, store.readAuto()?.slot)
        assertFalse(SaveStore.UNDO_SLOT in store.listMeta())
    }

    @Test
    fun latestContinuablePicksManualSlotWhenNewer() = runBlocking {
        val store = SaveStore(dir)
        store.write(SaveStore.AUTO_SLOT, data(100))
        store.write(12, data(500))
        assertEquals(12, store.latestContinuable()?.slot)
    }

    @Test
    fun latestContinuableTimestampFollowsAutoQuickAndManualSlots() = runBlocking {
        // The title 「同步存档」 time and 「继续」 share this resolution: newest of auto / quick / 1..36.
        val store = SaveStore(dir)
        assertNull(store.latestContinuable()?.timestamp)
        store.write(SaveStore.AUTO_SLOT, data(1_000))
        assertEquals(1_000L, store.latestContinuable()?.timestamp)
        store.write(SaveStore.QUICK_SLOT, data(2_000))
        assertEquals(SaveStore.QUICK_SLOT, store.latestContinuable()?.slot)
        assertEquals(2_000L, store.latestContinuable()?.timestamp)
        store.write(SaveStore.SLOT_COUNT, data(3_000))
        assertEquals(SaveStore.SLOT_COUNT, store.latestContinuable()?.slot)
        assertEquals(3_000L, store.latestContinuable()?.timestamp)
        // A cloud-downloaded newer autosave (written straight to disk) wins on the next re-scan.
        store.write(SaveStore.AUTO_SLOT, data(4_000, "2001"))
        assertEquals(SaveStore.AUTO_SLOT, store.latestContinuable()?.slot)
        assertEquals(4_000L, store.latestContinuable()?.timestamp)
        // Deleting it falls back to the next newest.
        store.delete(SaveStore.AUTO_SLOT)
        assertEquals(3_000L, store.latestContinuable()?.timestamp)
    }

    @Test
    fun quickSaveKeepsPreviousForUndo() = runBlocking {
        val store = SaveStore(dir)
        store.write(SaveStore.QUICK_SLOT, data(1, "1001"))
        store.write(SaveStore.QUICK_SLOT, data(2, "1002"))
        assertEquals("1002", store.read(SaveStore.QUICK_SLOT)?.scene)
        val restored = store.restoreQuickPrev()
        assertEquals("1001", restored?.scene)
        assertEquals("1001", store.read(SaveStore.QUICK_SLOT)?.scene)
        assertFalse(File(dir, "quick.prev.json").exists())
    }

    @Test
    fun undoingTheFirstQuickSaveRemovesIt() = runBlocking {
        val store = SaveStore(dir)
        store.write(SaveStore.QUICK_SLOT, data(1))
        assertTrue(store.exists(SaveStore.QUICK_SLOT))
        assertNull(store.restoreQuickPrev())
        assertFalse(store.exists(SaveStore.QUICK_SLOT))
    }

    @Test
    fun lockedSlotPreventsOverwriteAndDelete() = runBlocking {
        val store = SaveStore(dir)
        assertTrue(store.write(5, data(100, "1001")))
        assertFalse(store.isLocked(5))

        store.setLocked(5, true)
        assertTrue(store.isLocked(5))
        assertEquals("slot_05.lock", store.lockFile(5).name)
        assertEquals(true, store.listMeta()[5]?.locked)

        // Overwrite and delete are rejected while locked.
        assertFalse(store.write(5, data(200, "2001")))
        assertFalse(store.delete(5))
        assertEquals("1001", store.read(5)?.scene)

        // Quick slot also supports locking via quick.lock.
        assertTrue(store.write(SaveStore.QUICK_SLOT, data(150, "1002")))
        store.setLocked(SaveStore.QUICK_SLOT, true)
        assertEquals("quick.lock", store.lockFile(SaveStore.QUICK_SLOT).name)
        assertFalse(store.write(SaveStore.QUICK_SLOT, data(250, "2002")))
        assertFalse(store.delete(SaveStore.QUICK_SLOT))

        // Reserved negative slots ignore locking.
        store.setLocked(SaveStore.AUTO_SLOT, true)
        assertFalse(store.isLocked(SaveStore.AUTO_SLOT))
        assertTrue(store.write(SaveStore.AUTO_SLOT, data(300, "1003")))

        // Unlocking restores normal write and delete.
        store.setLocked(5, false)
        assertFalse(store.isLocked(5))
        assertTrue(store.write(5, data(400, "2001")))
        assertEquals("2001", store.read(5)?.scene)
        assertTrue(store.delete(5))
        assertFalse(store.exists(5))
    }

    @Test
    fun displayLangToggleJpBoth() {
        assertEquals(DisplayLang.JP, DisplayLang.BOTH.toggleJpBoth())
        assertEquals(DisplayLang.BOTH, DisplayLang.JP.toggleJpBoth())
        assertEquals(DisplayLang.BOTH, DisplayLang.CN.toggleJpBoth())
    }

    @Test
    fun atomicWriteNeverExposesMissingOrCorruptTargetUnderConcurrentWriters() {
        val target = File(dir, "slot_01.json")
        val initialPayload = data(1L, "1001").toJson()
        AtomicFileWriter.writeText(target, initialPayload)

        val threadCount = 8
        val iterations = 40
        val errors = java.util.concurrent.CopyOnWriteArrayList<Throwable>()
        val missingTargetCount = java.util.concurrent.atomic.AtomicInteger(0)
        val stopReader = java.util.concurrent.atomic.AtomicBoolean(false)

        // Concurrent reader asserts target never disappears (no pre-delete before rename) and is always valid JSON.
        val reader = Thread {
            while (!stopReader.get()) {
                if (!target.exists()) {
                    missingTargetCount.incrementAndGet()
                    continue
                }
                val text = runCatching { target.readText(Charsets.UTF_8) }.getOrNull()
                if (text == null || runCatching { SaveData.fromJson(text) }.isFailure) {
                    errors.add(AssertionError("Observed torn/corrupt target content: ${text?.take(80)}"))
                }
            }
        }.apply { start() }

        val startLatch = java.util.concurrent.CountDownLatch(1)
        val writers = (0 until threadCount).map { worker ->
            Thread {
                startLatch.await()
                for (i in 0 until iterations) {
                    runCatching {
                        val payload = data(1000L + worker * 100L + i, "10%02d".format(worker)).toJson()
                        AtomicFileWriter.writeText(target, payload)
                    }.onFailure { errors.add(it) }
                }
            }.apply { start() }
        }
        startLatch.countDown()
        writers.forEach { it.join() }
        stopReader.set(true)
        reader.join()

        assertEquals(0, missingTargetCount.get(), "Atomic write must never pre-delete target before rename")
        assertTrue(errors.isEmpty(), "Concurrent atomic writes must never fail or corrupt target: $errors")
        val finalSave = SaveData.fromJson(target.readText(Charsets.UTF_8))
        assertTrue(finalSave.timestamp >= 1000L)
        val strayTmps = dir.listFiles().orEmpty().filter { it.name.endsWith(".tmp") }
        assertTrue(strayTmps.isEmpty(), "No temporary files may remain after writes: $strayTmps")
    }

    @Test
    fun concurrentSaveStoreWritesToSameSlotNeverFailOrLeaveStrayTmpFiles() = runBlocking {
        val store = SaveStore(dir)
        val errors = java.util.concurrent.CopyOnWriteArrayList<Throwable>()
        val threads = (0 until 6).map { worker ->
            Thread {
                runBlocking {
                    for (i in 0 until 20) {
                        runCatching {
                            assertTrue(store.write(1, data(10_000L + worker * 100L + i, "20%02d".format(worker))))
                        }.onFailure { errors.add(it) }
                    }
                }
            }.apply { start() }
        }
        threads.forEach { it.join() }

        assertTrue(errors.isEmpty(), "Concurrent SaveStore.write must not race on shared .tmp: $errors")
        val readBack = store.read(1)
        assertTrue(readBack != null && readBack.timestamp >= 10_000L)
        val strayTmps = dir.listFiles().orEmpty().filter { it.name.endsWith(".tmp") }
        assertTrue(strayTmps.isEmpty(), "No temporary files may remain: $strayTmps")
    }
}
