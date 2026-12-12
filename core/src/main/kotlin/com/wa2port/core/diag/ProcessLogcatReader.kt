package com.wa2port.core.diag

import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * Injectable seam for collecting recent per-process Android `logcat` output so JVM unit tests
 * never exec `logcat`.
 */
fun interface ProcessLogcatReader {
    fun readRecent(
        pid: Int,
        windowMs: Long,
        maxLines: Int,
        timeoutMs: Long,
    ): List<String>

    companion object {
        const val DEFAULT_WINDOW_MS = 600_000L
        const val DEFAULT_MAX_LINES = 500
        const val DEFAULT_TIMEOUT_MS = 2_000L
        const val MAX_OUTPUT_BYTES = 64 * 1024

        val NOOP = ProcessLogcatReader { _, _, _, _ -> emptyList() }
    }
}

/**
 * Pure-JVM parser & filter for `logcat -d -v threadtime` lines.
 *
 * `threadtime` lines omit the year (`MM-dd HH:mm:ss.SSS ...`). We infer the year against [nowMs]
 * in [zoneId]: if the parsed timestamp lands > 24 hours in the future, subtract 1 year to handle
 * Dec 31 → Jan 1 rollover cleanly. Unparseable continuation lines (e.g. stack frames) immediately
 * following a kept line are preserved. Output is redacted and newest-preservingly capped to
 * [maxBytes] UTF-8 bytes.
 */
object LogcatThreadtimeParser {
    private const val FUTURE_ROLLOVER_THRESHOLD_MS = 24L * 60L * 60L * 1000L

    private val THREADTIME_PREFIX = Regex(
        """^(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})\s+.*$""",
    )

    private val LOGCAT_SECTION_BANNER = Regex("""^-{5,}\s+beginning of\b.*$""")

    /**
     * Parses the `MM-dd HH:mm:ss.SSS` prefix of a `threadtime` line into epoch millis, handling
     * Jan 1 year rollover. Returns `null` when [line] does not start with a `threadtime` timestamp.
     */
    fun parseTimestampMs(
        line: String,
        nowMs: Long,
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): Long? {
        val m = THREADTIME_PREFIX.matchEntire(line) ?: return null
        val month = m.groupValues[1].toIntOrNull() ?: return null
        val day = m.groupValues[2].toIntOrNull() ?: return null
        val hour = m.groupValues[3].toIntOrNull() ?: return null
        val minute = m.groupValues[4].toIntOrNull() ?: return null
        val second = m.groupValues[5].toIntOrNull() ?: return null
        val millis = m.groupValues[6].toIntOrNull() ?: return null
        if (month !in 1..12 || day !in 1..31 || hour !in 0..23 || minute !in 0..59 || second !in 0..59) {
            return null
        }

        val currentYear = Instant.ofEpochMilli(nowMs).atZone(zoneId).year
        val primary = buildEpochMs(currentYear, month, day, hour, minute, second, millis, zoneId)
        if (primary != null && primary <= nowMs + FUTURE_ROLLOVER_THRESHOLD_MS) {
            return primary
        }
        val prevYear = buildEpochMs(currentYear - 1, month, day, hour, minute, second, millis, zoneId)
        return prevYear ?: primary
    }

    private fun buildEpochMs(
        year: Int,
        month: Int,
        day: Int,
        hour: Int,
        minute: Int,
        second: Int,
        millis: Int,
        zoneId: ZoneId,
    ): Long? = runCatching {
        val ldt = LocalDateTime.of(year, month, day, hour, minute, second, millis * 1_000_000)
        ZonedDateTime.of(ldt, zoneId).toInstant().toEpochMilli()
    }.getOrNull()

    /**
     * Filters [rawLines] to entries within `[nowMs - windowMs, ∞)` (plus immediate continuation
     * lines), redacts every kept line, and applies newest-preserving UTF-8 truncation at [maxBytes].
     */
    fun filterAndRedact(
        rawLines: List<String>,
        nowMs: Long,
        windowMs: Long = ProcessLogcatReader.DEFAULT_WINDOW_MS,
        zoneId: ZoneId = ZoneId.systemDefault(),
        maxBytes: Int = ProcessLogcatReader.MAX_OUTPUT_BYTES,
    ): List<String> {
        if (rawLines.isEmpty() || maxBytes <= 0) return emptyList()
        val cutoffMs = nowMs - windowMs.coerceAtLeast(0L)
        val kept = ArrayList<String>()
        var lastKept = false
        for (raw in rawLines) {
            val line = raw.trimEnd('\r')
            if (line.isEmpty()) continue
            if (LOGCAT_SECTION_BANNER.matches(line)) {
                lastKept = false
                continue
            }
            val ts = parseTimestampMs(line, nowMs, zoneId)
            if (ts != null) {
                lastKept = ts >= cutoffMs
                if (lastKept) {
                    kept += DiagnosticLogRedactor.redact(line)
                }
            } else if (lastKept) {
                kept += DiagnosticLogRedactor.redact(line)
            }
        }
        return capNewestLinesUtf8(kept, maxBytes)
    }

    /** Retains the newest lines whose newline-joined UTF-8 size does not exceed [maxBytes]. */
    internal fun capNewestLinesUtf8(lines: List<String>, maxBytes: Int): List<String> {
        if (lines.isEmpty() || maxBytes <= 0) return emptyList()
        var total = 0
        var startIdx = lines.size
        for (i in lines.indices.reversed()) {
            val lineBytes = lines[i].toByteArray(Charsets.UTF_8).size
            val sep = if (startIdx < lines.size) 1 else 0
            if (total + lineBytes + sep > maxBytes) {
                break
            }
            total += lineBytes + sep
            startIdx = i
        }
        return if (startIdx == 0) lines else lines.subList(startIdx, lines.size)
    }
}
