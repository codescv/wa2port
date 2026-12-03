package com.wa2port.android.sync

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.wa2port.core.i18n.Wa2I18n
import com.wa2port.core.i18n.Wa2Strings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** What a tap on the title 「同步存档 / Sync Saves」 button did. */
enum class TitleSyncTap {
    /** A cloud sync was started right on the title screen. */
    STARTED,

    /** A sync (manual, automatic or a conflict resolution) is already running; the tap is ignored. */
    IGNORED_BUSY,

    /** No provider is connected yet: Settings → Cloud Sync was opened instead. */
    OPENED_SETTINGS,
}

/** Transient, non-blocking result pill shown on the title screen after a one-tap sync. */
data class TitleSyncFeedback(val id: Long, val message: String, val isError: Boolean)

/**
 * One-tap cloud save sync from the title screen (Google Drive or WebDAV, whichever is active in
 * [CloudSyncManager]).
 *
 * - Connected: [onTap] runs [sync] immediately (no confirmation, no navigation), then
 *   [refreshLocalSaves] so the button's newest-save time and 「继续 / Continue」 reflect downloaded or
 *   merged saves at once, then posts a [feedback] pill (summary, or the error).
 * - Not connected: [onTap] calls [openCloudSyncSettings] with a short hint.
 * - Busy ([syncing] or [isExternallyBusy], e.g. an auto-sync in flight): duplicate taps are ignored.
 *
 * Conflict choices made in `CloudSyncConflictOverlay` go through [resolveConflict] /
 * [resolveAllConflicts] so the title state is refreshed after every resolution as well.
 *
 * Compose state; [onTap] and the resolve calls are made from the main thread.
 */
class TitleSyncController(
    private val scope: CoroutineScope,
    private val isConnected: () -> Boolean,
    private val isExternallyBusy: () -> Boolean,
    private val sync: suspend () -> SyncResult,
    private val refreshLocalSaves: suspend () -> Unit,
    private val openCloudSyncSettings: (hint: String) -> Unit,
    private val resolveOne: suspend (SyncConflict, ConflictChoice) -> Boolean = { _, _ -> false },
    private val resolveAll: suspend (ConflictChoice) -> Unit = {},
    private val strings: () -> Wa2Strings = { Wa2I18n.s },
) {
    /** True while a sync started from the title button is running. */
    var syncing by mutableStateOf(false)
        private set

    /** Latest result pill, cleared by [consumeFeedback]. */
    var feedback by mutableStateOf<TitleSyncFeedback?>(null)
        private set

    private var nextFeedbackId = 0L

    /** True when the button must show its spinner and ignore taps. */
    val isBusy: Boolean get() = syncing || isExternallyBusy()

    fun onTap(): TitleSyncTap {
        if (isBusy) return TitleSyncTap.IGNORED_BUSY
        if (!isConnected()) {
            openCloudSyncSettings(strings().titleSyncNeedSetup)
            return TitleSyncTap.OPENED_SETTINGS
        }
        syncing = true
        feedback = null
        val job = scope.launch {
            val result = try {
                sync()
            } catch (c: CancellationException) {
                syncing = false
                throw c
            } catch (t: Throwable) {
                SyncResult(errors = listOf(t.message ?: t.javaClass.simpleName))
            }
            try {
                refreshSaves()
            } finally {
                syncing = false
            }
            post(result)
        }
        // Cancelled before / while running (e.g. the owning scope was cleared): never stay spinning.
        job.invokeOnCompletion { cause -> if (cause != null) syncing = false }
        return TitleSyncTap.STARTED
    }

    /** Resolves one conflict, then refreshes the title's newest-save time / Continue state. */
    fun resolveConflict(conflict: SyncConflict, choice: ConflictChoice) {
        scope.launch {
            try {
                resolveOne(conflict, choice)
            } finally {
                refreshSaves()
            }
        }
    }

    /** Resolves every pending conflict with [choice], then refreshes the title state. */
    fun resolveAllConflicts(choice: ConflictChoice) {
        scope.launch {
            try {
                resolveAll(choice)
            } finally {
                refreshSaves()
            }
        }
    }

    /** Clears [feedback] if it is still the pill [id] (the title's auto-hide timer / a tap on it). */
    fun consumeFeedback(id: Long) {
        if (feedback?.id == id) feedback = null
    }

    private suspend fun refreshSaves() {
        try {
            refreshLocalSaves()
        } catch (c: CancellationException) {
            throw c
        } catch (_: Throwable) {
            // A failed re-scan keeps the previous title state; the next return to the title retries.
        }
    }

    private fun post(result: SyncResult) {
        val s = strings()
        val failed = isFailure(result)
        val message = if (failed) s.titleSyncFailed(result.errors.first()) else s.titleSyncDone(result.summaryText(s))
        feedback = TitleSyncFeedback(++nextFeedbackId, message, isError = failed)
    }

    companion object {
        /** A sync that moved nothing and only produced errors (partial successes report their summary). */
        fun isFailure(result: SyncResult): Boolean =
            result.hasErrors && result.uploaded == 0 && result.downloaded == 0 &&
                result.deletedLocal == 0 && result.deletedRemote == 0 && !result.hasPendingConflicts
    }
}
