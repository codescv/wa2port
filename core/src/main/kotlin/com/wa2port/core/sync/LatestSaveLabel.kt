package com.wa2port.core.sync

import com.wa2port.core.i18n.Wa2Strings
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Title-screen 「同步存档 / Sync Saves」 button subtitle: the newest local save time (auto, quick and
 * manual slots — the same set as the title 「继续 / Continue」), `同步中…` while a sync runs, or
 * `暂无存档` when there is no save at all.
 */
object LatestSaveLabel {
    private val SAME_YEAR: DateTimeFormatter = DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.ROOT)
    private val OTHER_YEAR: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.ROOT)

    /** Newest positive timestamp of [timestamps] (null / non-positive entries are empty slots), or null. */
    fun latestTimestamp(timestamps: Iterable<Long?>): Long? = timestamps.filterNotNull().filter { it > 0L }.maxOrNull()

    /**
     * `MM-dd HH:mm` in [zone], with the year prefixed (`yyyy-MM-dd HH:mm`) when [timestampMs] does
     * not fall in the same calendar year as [nowMs].
     */
    fun formatTime(timestampMs: Long, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        val t = Instant.ofEpochMilli(timestampMs).atZone(zone)
        val now = Instant.ofEpochMilli(nowMs).atZone(zone)
        return (if (t.year == now.year) SAME_YEAR else OTHER_YEAR).format(t)
    }

    /** Localized subtitle for the sync button. */
    fun subtitle(
        latestSaveMs: Long?,
        nowMs: Long,
        strings: Wa2Strings,
        syncing: Boolean = false,
        zone: ZoneId = ZoneId.systemDefault(),
    ): String = when {
        syncing -> strings.titleSyncSyncing
        latestSaveMs == null || latestSaveMs <= 0L -> strings.titleSyncNoSaves
        else -> strings.titleSyncLatest(formatTime(latestSaveMs, nowMs, zone))
    }
}
