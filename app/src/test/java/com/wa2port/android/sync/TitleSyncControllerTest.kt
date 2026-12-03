package com.wa2port.android.sync

import com.wa2port.core.i18n.Wa2Strings
import com.wa2port.core.i18n.Wa2StringsEn
import com.wa2port.core.i18n.Wa2StringsZh
import com.wa2port.core.sync.ConflictReason
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

class TitleSyncControllerTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Ordered log of side effects (sync / refresh / settings / resolve). */
    private val events: MutableList<String> = Collections.synchronizedList(mutableListOf())

    @AfterEach
    fun tearDown() {
        scope.cancel()
    }

    private fun waitFor(timeoutMs: Long = 3_000, cond: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!cond()) {
            check(System.currentTimeMillis() < deadline) { "timed out; events=$events" }
            Thread.sleep(5)
        }
    }

    private fun controller(
        connected: Boolean = true,
        externallyBusy: () -> Boolean = { false },
        sync: suspend () -> SyncResult = { SyncResult() },
        refresh: suspend () -> Unit = {},
        lang: Wa2Strings = Wa2StringsZh,
    ) = TitleSyncController(
        scope = scope,
        isConnected = { connected },
        isExternallyBusy = externallyBusy,
        sync = {
            events += "sync"
            sync()
        },
        refreshLocalSaves = {
            refresh()
            events += "refresh"
        },
        openCloudSyncSettings = { hint -> events += "settings:$hint" },
        resolveOne = { c, choice ->
            events += "resolve:${c.relativePath}:$choice"
            true
        },
        resolveAll = { choice -> events += "resolveAll:$choice" },
        strings = { lang },
    )

    @Test
    fun connectedTapSyncsImmediatelyThenRefreshesSavesThenReports() {
        // Simulates the downloaded save becoming visible only after the post-sync refresh.
        var latestSave: Long? = 100L
        val c = controller(
            sync = { SyncResult(downloaded = 2, savesUpdated = true, syncedAtMs = 1L) },
            refresh = { latestSave = 999L },
        )
        assertEquals(TitleSyncTap.STARTED, c.onTap())
        waitFor { c.feedback != null }
        assertEquals(listOf("sync", "refresh"), events.toList())
        assertEquals(999L, latestSave)
        assertFalse(c.syncing)
        val fb = c.feedback!!
        assertFalse(fb.isError)
        assertEquals(Wa2StringsZh.titleSyncDone(Wa2StringsZh.syncSummaryDownloaded(2)), fb.message)
    }

    @Test
    fun duplicateTapsWhileSyncingAreIgnored() {
        val gate = CompletableDeferred<Unit>()
        val syncCalls = AtomicInteger()
        val c = controller(sync = {
            syncCalls.incrementAndGet()
            gate.await()
            SyncResult()
        })
        assertEquals(TitleSyncTap.STARTED, c.onTap())
        assertTrue(c.syncing)
        assertTrue(c.isBusy)
        assertEquals(TitleSyncTap.IGNORED_BUSY, c.onTap())
        assertEquals(TitleSyncTap.IGNORED_BUSY, c.onTap())
        gate.complete(Unit)
        waitFor { c.feedback != null }
        assertEquals(1, syncCalls.get())
        assertFalse(c.syncing)
        assertEquals(Wa2StringsZh.titleSyncDone(Wa2StringsZh.syncSummaryUpToDate), c.feedback!!.message)
    }

    @Test
    fun tapIsIgnoredWhileAnAutoSyncOrConflictResolutionRuns() {
        var busy = true
        val c = controller(externallyBusy = { busy })
        assertTrue(c.isBusy)
        assertEquals(TitleSyncTap.IGNORED_BUSY, c.onTap())
        assertTrue(events.isEmpty())
        busy = false
        assertEquals(TitleSyncTap.STARTED, c.onTap())
        waitFor { c.feedback != null }
    }

    @Test
    fun unconfiguredTapOpensCloudSyncSettingsWithHintAndNeverSyncs() {
        val c = controller(connected = false, lang = Wa2StringsEn)
        assertEquals(TitleSyncTap.OPENED_SETTINGS, c.onTap())
        assertEquals(listOf("settings:${Wa2StringsEn.titleSyncNeedSetup}"), events.toList())
        assertFalse(c.syncing)
        assertNull(c.feedback)
    }

    @Test
    fun failedSyncReportsErrorAndStillRefreshes() {
        val c = controller(sync = { SyncResult(errors = listOf("HTTP 401")) }, lang = Wa2StringsEn)
        c.onTap()
        waitFor { c.feedback != null }
        assertEquals(listOf("sync", "refresh"), events.toList())
        val fb = c.feedback!!
        assertTrue(fb.isError)
        assertEquals("Sync failed: HTTP 401", fb.message)
        assertFalse(c.syncing)
    }

    @Test
    fun thrownSyncExceptionBecomesErrorFeedback() {
        val c = controller(sync = { throw IllegalStateException("boom") }, lang = Wa2StringsEn)
        c.onTap()
        waitFor { c.feedback != null }
        assertTrue(c.feedback!!.isError)
        assertEquals("Sync failed: boom", c.feedback!!.message)
        assertFalse(c.syncing)
    }

    @Test
    fun failingRefreshDoesNotLeaveTheButtonSpinning() {
        val c = controller(refresh = { throw IllegalStateException("disk") })
        c.onTap()
        waitFor { c.feedback != null }
        assertFalse(c.syncing)
        assertFalse(c.feedback!!.isError)
    }

    @Test
    fun conflictsAreReportedAsResultNotFailure() {
        val conflict = sampleConflict("saves/slot_01.json")
        val result = SyncResult(uploaded = 1, pendingConflicts = listOf(conflict), errors = listOf("partial"))
        assertFalse(TitleSyncController.isFailure(result))
        val c = controller(sync = { result })
        c.onTap()
        waitFor { c.feedback != null }
        assertFalse(c.feedback!!.isError)
        assertEquals(Wa2StringsZh.titleSyncDone(Wa2StringsZh.syncSummaryConflicts(1, 0, 1)), c.feedback!!.message)
    }

    @Test
    fun resolvingConflictsRefreshesTitleState() {
        val c = controller()
        val conflict = sampleConflict("saves/auto.json")
        c.resolveConflict(conflict, ConflictChoice.USE_CLOUD)
        waitFor { events.size == 2 }
        assertEquals(listOf("resolve:saves/auto.json:USE_CLOUD", "refresh"), events.toList())

        events.clear()
        c.resolveAllConflicts(ConflictChoice.KEEP_LOCAL)
        waitFor { events.size == 2 }
        assertEquals(listOf("resolveAll:KEEP_LOCAL", "refresh"), events.toList())
    }

    @Test
    fun consumeFeedbackOnlyClearsTheMatchingPill() {
        val c = controller()
        c.onTap()
        waitFor { c.feedback != null }
        val first = c.feedback!!
        c.consumeFeedback(first.id + 1)
        assertNotNull(c.feedback)
        c.consumeFeedback(first.id)
        assertNull(c.feedback)

        // A second sync posts a new pill with a new id.
        c.onTap()
        waitFor { c.feedback != null }
        assertTrue(c.feedback!!.id > first.id)
    }

    @Test
    fun failureClassification() {
        assertTrue(TitleSyncController.isFailure(SyncResult(errors = listOf("x"))))
        assertFalse(TitleSyncController.isFailure(SyncResult()))
        assertFalse(TitleSyncController.isFailure(SyncResult(downloaded = 1, errors = listOf("x"))))
        assertFalse(TitleSyncController.isFailure(SyncResult(deletedLocal = 1, errors = listOf("x"))))
    }

    @Test
    fun cancelledScopeStopsSpinning() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val c = controller(sync = {
            gate.await()
            SyncResult()
        })
        c.onTap()
        assertTrue(c.syncing)
        scope.cancel()
        withTimeout(3_000) { while (c.syncing) delay(5) }
        assertNull(c.feedback)
    }

    private fun sampleConflict(path: String): SyncConflict =
        SyncConflict(
            relativePath = path,
            slot = null,
            reason = ConflictReason.entries.first(),
            local = ConflictSideInfo(exists = true),
            remote = ConflictSideInfo(exists = true),
            remoteFileId = null,
            remoteModifiedMs = 0L,
            parentFolderId = "root",
        )
}
