package com.wa2port.core.diag

import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Pure in-memory circular diagnostic log buffer.
 *
 * Guarantees:
 * - **0 bytes written to disk** during normal operation.
 * - Strictly bounded by BOTH [maxEntries] (default 2000) AND [maxBytes] (default 256 KiB UTF-8).
 * - Thread-safe (`synchronized`).
 * - Redacts secrets BEFORE truncating messages at [MAX_MESSAGE_CHARS] (surrogate-safe).
 * - Formats timestamps in local time with explicit numeric UTC offset (`±HH:MM`, never `Z`).
 */
class DiagnosticRingBuffer(
    val maxEntries: Int = DEFAULT_MAX_ENTRIES,
    val maxBytes: Int = DEFAULT_MAX_BYTES,
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val zoneIdProvider: () -> ZoneId = ZoneId::systemDefault,
) {
    data class Entry(
        val epochMs: Long,
        val line: String,
        val utf8Bytes: Int,
    )

    data class Snapshot(
        val lines: List<String>,
        val bufferedCount: Int,
        val droppedCount: Long,
    )

    private val lock = Any()
    private val deque = ArrayDeque<Entry>(minOf(maxEntries.coerceAtLeast(1), 256))
    private var currentBytes = 0
    private var droppedCount = 0L

    /** Records one sanitized, redacted breadcrumb line into the in-memory ring buffer. */
    fun log(tag: String, message: String, epochMs: Long = clockMs()) {
        val cleanTag = sanitizeTag(tag)
        // Redact raw text BEFORE collapsing newlines and BEFORE truncating so secrets at the
        // start of any line are always caught and truncation can never split a secret token.
        val redacted = DiagnosticLogRedactor.redact(message)
        val collapsed = collapseNewlines(redacted)
        val boundedMsg = truncateCharsSafe(collapsed, MAX_MESSAGE_CHARS)
        val ts = formatIsoLocalOffset(epochMs, zoneIdProvider())
        var formatted = "$ts [$cleanTag] $boundedMsg"
        var bytes = formatted.toByteArray(Charsets.UTF_8).size + 1
        if (bytes > maxBytes && maxBytes > 1) {
            formatted = truncateUtf8Safe(formatted, maxBytes - 1)
            bytes = formatted.toByteArray(Charsets.UTF_8).size + 1
        }
        val entry = Entry(epochMs = epochMs, line = formatted, utf8Bytes = bytes)
        synchronized(lock) {
            while (deque.size >= maxEntries || (deque.isNotEmpty() && currentBytes + bytes > maxBytes)) {
                val evicted = deque.removeFirst()
                currentBytes -= evicted.utf8Bytes
                droppedCount++
            }
            if (bytes <= maxBytes) {
                deque.addLast(entry)
                currentBytes += bytes
            } else {
                droppedCount++
            }
        }
    }

    /** Returns entries within `[nowMs - windowMs, ∞)` alongside buffer counters. */
    fun snapshotRecent(
        windowMs: Long = DEFAULT_WINDOW_MS,
        nowMs: Long = clockMs(),
    ): Snapshot = synchronized(lock) {
        val cutoff = nowMs - windowMs.coerceAtLeast(0L)
        val lines = ArrayList<String>(deque.size)
        for (e in deque) {
            if (e.epochMs >= cutoff) {
                lines += e.line
            }
        }
        Snapshot(
            lines = lines,
            bufferedCount = deque.size,
            droppedCount = droppedCount,
        )
    }

    /** Returns up to the most recent [limit] formatted lines (used during crash capture). */
    fun recentLines(limit: Int = CRASH_RING_LINES): List<String> = synchronized(lock) {
        if (limit <= 0 || deque.isEmpty()) return emptyList()
        val takeCount = minOf(limit, deque.size)
        val out = ArrayList<String>(takeCount)
        val start = deque.size - takeCount
        for (i in start until deque.size) {
            out += deque[i].line
        }
        out
    }

    fun size(): Int = synchronized(lock) { deque.size }

    fun totalBytes(): Int = synchronized(lock) { currentBytes }

    fun droppedCount(): Long = synchronized(lock) { droppedCount }

    fun clear() = synchronized(lock) {
        deque.clear()
        currentBytes = 0
        droppedCount = 0L
    }

    companion object {
        const val DEFAULT_MAX_ENTRIES = 2000
        const val DEFAULT_MAX_BYTES = 256 * 1024
        const val DEFAULT_WINDOW_MS = 600_000L
        const val MAX_MESSAGE_CHARS = 4000
        const val MAX_EXPORT_BYTES = 192 * 1024
        const val APP_RING_BUDGET_BYTES = 112 * 1024
        const val SYSTEM_LOG_BUDGET_BYTES = 64 * 1024
        const val MAX_CRASH_BYTES = 32 * 1024
        const val CRASH_MAX_AGE_MS = 30L * 60L * 1000L
        const val STALE_FILE_MAX_AGE_MS = 24L * 60L * 60L * 1000L
        const val CRASH_RING_LINES = 40

        private val ISO_LOCAL_OFFSET_FORMATTER: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSSxxx", Locale.ROOT)

        private val FILENAME_TS_FORMATTER: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss", Locale.ROOT)

        /** Formats [epochMs] as `YYYY-MM-DDTHH:mm:ss.SSS±HH:MM` (explicit offset, never `Z`). */
        fun formatIsoLocalOffset(epochMs: Long, zoneId: ZoneId = ZoneId.systemDefault()): String =
            Instant.ofEpochMilli(epochMs).atZone(zoneId).format(ISO_LOCAL_OFFSET_FORMATTER)

        /** Formats the attachment filename `<slug>-android-diag-YYYYMMDD-HHmmss.txt`. */
        fun formatAttachmentFilename(
            slug: String,
            epochMs: Long,
            zoneId: ZoneId = ZoneId.systemDefault(),
        ): String {
            val ts = Instant.ofEpochMilli(epochMs).atZone(zoneId).format(FILENAME_TS_FORMATTER)
            return "$slug-android-diag-$ts.txt"
        }

        fun sanitizeTag(raw: String): String {
            val cleaned = buildString(raw.length) {
                for (ch in raw) {
                    val u = ch.uppercaseChar()
                    if (u in 'A'..'Z' || u in '0'..'9' || u == '_' || u == '-') {
                        append(u)
                    }
                }
            }
            return cleaned.ifEmpty { "APP" }
        }

        internal fun collapseNewlines(raw: String): String =
            raw.replace("\r\n", "\\n").replace("\r", "\\n").replace("\n", "\\n")

        /** Surrogate-pair-safe character truncation. */
        internal fun truncateCharsSafe(s: String, maxChars: Int): String {
            if (s.length <= maxChars) return s
            if (maxChars <= 1) return "\u2026".take(maxChars.coerceAtLeast(0))
            var cut = maxChars - 1
            if (cut > 0 && s[cut - 1].isHighSurrogate()) {
                cut--
            }
            return s.substring(0, cut) + "\u2026"
        }

        /** UTF-8 scalar-boundary-safe head truncation (never splits a multi-byte character). */
        internal fun truncateUtf8Safe(s: String, maxBytes: Int): String {
            if (maxBytes <= 0) return ""
            val bytes = s.toByteArray(Charsets.UTF_8)
            if (bytes.size <= maxBytes) return s
            var end = maxBytes
            // Walk back over UTF-8 continuation bytes (10xxxxxx) to land on a char boundary.
            while (end > 0 && (bytes[end].toInt() and 0xC0) == 0x80) {
                end--
            }
            return String(bytes, 0, end, Charsets.UTF_8)
        }

        /**
         * Newest-preserving UTF-8 truncation at clean newline boundaries with an explicit
         * `# … truncated <N> earlier bytes …\n` marker when earlier lines are dropped.
         */
        fun truncateNewestPreservingUtf8(lines: List<String>, maxBytes: Int): String {
            if (lines.isEmpty() || maxBytes <= 0) return ""
            val fullText = lines.joinToString("\n")
            val fullBytes = fullText.toByteArray(Charsets.UTF_8).size
            if (fullBytes <= maxBytes) return fullText

            // Walk backward from the newest line, accounting for the exact marker length.
            var keptBytes = 0
            var startIdx = lines.size
            for (i in lines.indices.reversed()) {
                val lineBytes = lines[i].toByteArray(Charsets.UTF_8).size
                val sep = if (startIdx < lines.size) 1 else 0
                val candidateKept = keptBytes + lineBytes + sep
                val dropped = (fullBytes - candidateKept).coerceAtLeast(0)
                val markerBytes = truncationMarker(dropped).toByteArray(Charsets.UTF_8).size
                if (markerBytes + candidateKept > maxBytes) {
                    break
                }
                keptBytes = candidateKept
                startIdx = i
            }

            if (startIdx >= lines.size) {
                // Even the single newest line + marker exceeds maxBytes; preserve its redacted tail safely.
                val dropped = fullBytes
                val marker = truncationMarker(dropped)
                val markerBytes = marker.toByteArray(Charsets.UTF_8).size
                if (markerBytes >= maxBytes) {
                    return truncateUtf8Safe(marker.trimEnd('\n'), maxBytes)
                }
                val remaining = maxBytes - markerBytes
                val newestTail = truncateUtf8Safe(lines.last(), remaining)
                return marker + newestTail
            }

            val keptText = lines.subList(startIdx, lines.size).joinToString("\n")
            val droppedBytes = (fullBytes - keptBytes).coerceAtLeast(1)
            return truncationMarker(droppedBytes) + keptText
        }

        private fun truncationMarker(earlierBytes: Int): String =
            "# \u2026 truncated $earlierBytes earlier bytes \u2026\n"
    }
}

/**
 * Pure-JVM crash file codec & stale-cache cleanup helper shared by Android crash capture and
 * feedback attachment staging.
 */
object CrashLogStorage {
    const val CRASH_SUBDIR = "diag"
    const val CRASH_FILENAME = "last_crash.txt"

    /** Formats, redacts, caps to ≤ 32 KiB UTF-8, and writes `last_crash.txt` synchronously. */
    fun writeCrashFile(
        crashFile: File,
        threadName: String,
        throwable: Throwable,
        recentRingLines: List<String>,
        nowMs: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        maxBytes: Int = DiagnosticRingBuffer.MAX_CRASH_BYTES,
    ): Boolean = runCatching {
        val sw = StringWriter()
        throwable.printStackTrace(PrintWriter(sw))
        val raw = buildString {
            append("time: ").append(DiagnosticRingBuffer.formatIsoLocalOffset(nowMs, zoneId)).append('\n')
            append("thread: ").append(threadName).append('\n')
            append(sw.toString().trimEnd()).append('\n')
            if (recentRingLines.isNotEmpty()) {
                append("--- recent ring buffer (last ").append(recentRingLines.size).append(") ---\n")
                for (line in recentRingLines) {
                    append(line).append('\n')
                }
            }
        }
        val redacted = DiagnosticLogRedactor.redact(raw)
        val capped = capHeadAtNewlineUtf8(redacted, maxBytes)
        crashFile.parentFile?.let { parent ->
            if (!parent.isDirectory) parent.mkdirs()
        }
        crashFile.writeText(capped, Charsets.UTF_8)
        true
    }.getOrDefault(false)

    /**
     * Reads [crashFile] ONLY if it exists and `nowMs - lastModified <= maxAgeMs` (30 min).
     * Lazily deletes files older than [staleDeleteAgeMs] (24 hours). Never touches disk when absent.
     */
    fun readRecentCrashIfFresh(
        crashFile: File,
        nowMs: Long = System.currentTimeMillis(),
        maxAgeMs: Long = DiagnosticRingBuffer.CRASH_MAX_AGE_MS,
        staleDeleteAgeMs: Long = DiagnosticRingBuffer.STALE_FILE_MAX_AGE_MS,
        maxBytes: Int = DiagnosticRingBuffer.MAX_CRASH_BYTES,
    ): String? {
        if (!crashFile.isFile) return null
        val ageMs = nowMs - crashFile.lastModified()
        if (ageMs > staleDeleteAgeMs) {
            runCatching { crashFile.delete() }
            return null
        }
        if (ageMs > maxAgeMs) return null
        val raw = runCatching { crashFile.readText(Charsets.UTF_8) }.getOrNull() ?: return null
        if (raw.isBlank()) return null
        val redacted = DiagnosticLogRedactor.redact(raw.trimEnd())
        return capHeadAtNewlineUtf8(redacted, maxBytes)
    }

    /**
     * Deletes ONLY files/directories inside [dir] whose `lastModified` is older than [maxAgeMs]
     * (default 24h), preserving fresh sibling staged files (such as a screenshot + `.txt` log).
     */
    fun purgeStaleFiles(
        dir: File,
        nowMs: Long = System.currentTimeMillis(),
        maxAgeMs: Long = DiagnosticRingBuffer.STALE_FILE_MAX_AGE_MS,
    ) {
        if (!dir.isDirectory) return
        val cutoff = nowMs - maxAgeMs.coerceAtLeast(0L)
        dir.listFiles()?.forEach { child ->
            if (child.lastModified() < cutoff) {
                runCatching { child.deleteRecursively() }
            }
        }
    }

    private fun capHeadAtNewlineUtf8(text: String, maxBytes: Int): String {
        val bytes = text.toByteArray(Charsets.UTF_8)
        if (bytes.size <= maxBytes) return text
        val suffix = "\n# \u2026 crash truncated \u2026"
        val suffixBytes = suffix.toByteArray(Charsets.UTF_8).size
        if (maxBytes <= suffixBytes) return DiagnosticRingBuffer.truncateUtf8Safe(text, maxBytes)
        val head = DiagnosticRingBuffer.truncateUtf8Safe(text, maxBytes - suffixBytes)
        val nl = head.lastIndexOf('\n')
        val cleanHead = if (nl > head.length / 2) head.substring(0, nl) else head
        return cleanHead + suffix
    }
}

/**
 * WA2Port process-wide diagnostic log singleton and 10-minute feedback export builder.
 *
 * Strictly zero disk I/O during normal operation; files are written only on uncaught crash or on
 * explicit user Feedback Send.
 */
object Wa2DiagLog {
    const val APP_NAME = "WA2Port"
    const val PROJECT_ALIAS = "wa2port"
    const val ATTACHMENT_SLUG = "wa2port"

    val processStartMs: Long = System.currentTimeMillis()
    val ring = DiagnosticRingBuffer()

    fun log(tag: String, message: String) {
        ring.log(tag, message)
    }

    fun formatAttachmentFilename(
        nowMs: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): String = DiagnosticRingBuffer.formatAttachmentFilename(ATTACHMENT_SLUG, nowMs, zoneId)

    /**
     * Assembles the self-contained ≤ 192 KiB UTF-8 diagnostic report for Feedback Send:
     * 1. Header (`Subject:`, `Project:`, user title/description, device/version/uptime/live state)
     * 2. `[PREVIOUS CRASH]` (if present and ≤ 30 min old, up to 32 KiB)
     * 3. `[APP RING BUFFER — last 10m]` (priority budget up to 112 KiB, newest-preserving)
     * 4. `[SYSTEM LOG — last 10m]` (remaining budget up to 64 KiB, newest-preserving)
     */
    fun buildExportReport(
        subject: String,
        versionName: String,
        versionCode: Int,
        osInfo: String,
        deviceInfo: String,
        locale: String,
        userTitle: String = "",
        userDescription: String = "",
        stateLines: List<String> = emptyList(),
        previousCrash: String? = null,
        systemLogLines: List<String> = emptyList(),
        ringBuffer: DiagnosticRingBuffer = ring,
        nowMs: Long = System.currentTimeMillis(),
        uptimeSec: Long = ((nowMs - processStartMs) / 1000L).coerceAtLeast(0L),
        windowMs: Long = DiagnosticRingBuffer.DEFAULT_WINDOW_MS,
        zoneId: ZoneId = ZoneId.systemDefault(),
        maxTotalBytes: Int = DiagnosticRingBuffer.MAX_EXPORT_BYTES,
    ): String {
        val snap = ringBuffer.snapshotRecent(windowMs = windowMs, nowMs = nowMs)
        val cleanSubject = DiagnosticLogRedactor.redact(subject.replace("\r", "").replace('\n', ' ').trim())
        val cleanTitle = DiagnosticLogRedactor.redact(userTitle.replace("\r", "").replace('\n', ' ').trim())
        val cleanDesc = DiagnosticLogRedactor.redact(userDescription.replace("\r\n", "\n").replace('\r', '\n').trim())

        val header = buildString {
            append("# ").append(APP_NAME).append(" Diagnostic Log\n")
            append("Subject: ").append(cleanSubject).append('\n')
            append("Project: ").append(PROJECT_ALIAS).append('\n')
            if (cleanTitle.isNotEmpty()) {
                append("User Title: ").append(cleanTitle).append('\n')
            }
            if (cleanDesc.isNotEmpty()) {
                append("User Description:\n").append(cleanDesc).append('\n')
            }
            append("# generated: ").append(DiagnosticRingBuffer.formatIsoLocalOffset(nowMs, zoneId)).append('\n')
            append("# app: ").append(PROJECT_ALIAS).append(' ').append(versionName).append(" (").append(versionCode).append(")\n")
            append("# os: ").append(DiagnosticLogRedactor.redact(osInfo)).append('\n')
            append("# device: ").append(DiagnosticLogRedactor.redact(deviceInfo)).append('\n')
            append("# locale: ").append(locale).append('\n')
            append("# uptime: ").append(uptimeSec).append("s\n")
            append("# window: ").append(windowMs / 60_000L).append("m\n")
            append("# ring: entries=").append(snap.bufferedCount).append(" dropped=").append(snap.droppedCount).append('\n')
            for (line in stateLines) {
                val redacted = DiagnosticLogRedactor.redact(line.replace("\r", "").replace('\n', ' ').trim())
                if (redacted.isNotEmpty()) {
                    append("# state: ").append(redacted).append('\n')
                }
            }
        }

        val crashSection = previousCrash?.trim()?.takeIf { it.isNotEmpty() }?.let { raw ->
            val redacted = DiagnosticLogRedactor.redact(raw)
            val prefix = "\n[PREVIOUS CRASH]\n"
            val maxCrashBody = (DiagnosticRingBuffer.MAX_CRASH_BYTES - prefix.toByteArray(Charsets.UTF_8).size)
                .coerceAtLeast(0)
            val capped = DiagnosticRingBuffer.truncateUtf8Safe(redacted, maxCrashBody)
            prefix + capped + "\n"
        }.orEmpty()

        val headerBytes = header.toByteArray(Charsets.UTF_8).size
        val crashBytes = crashSection.toByteArray(Charsets.UTF_8).size
        val remainingAfterFixed = (maxTotalBytes - headerBytes - crashBytes).coerceAtLeast(0)

        val ringHeader = "\n[APP RING BUFFER \u2014 last 10m]\n"
        val ringHeaderBytes = ringHeader.toByteArray(Charsets.UTF_8).size
        val ringBudget = minOf(
            DiagnosticRingBuffer.APP_RING_BUDGET_BYTES,
            (remainingAfterFixed - ringHeaderBytes - 1).coerceAtLeast(0),
        )
        val ringRedacted = snap.lines.map { DiagnosticLogRedactor.redact(it) }
        val ringBody = if (ringRedacted.isEmpty()) {
            "(no entries in last 10m)"
        } else {
            DiagnosticRingBuffer.truncateNewestPreservingUtf8(ringRedacted, ringBudget)
        }
        val ringSection = if (remainingAfterFixed > ringHeaderBytes + 4) {
            ringHeader + ringBody + "\n"
        } else {
            ""
        }

        val usedSoFar = headerBytes + crashBytes + ringSection.toByteArray(Charsets.UTF_8).size
        val remainingForSys = (maxTotalBytes - usedSoFar).coerceAtLeast(0)
        val sysHeader = "\n[SYSTEM LOG \u2014 last 10m]\n"
        val sysHeaderBytes = sysHeader.toByteArray(Charsets.UTF_8).size
        val sysBudget = minOf(
            DiagnosticRingBuffer.SYSTEM_LOG_BUDGET_BYTES,
            (remainingForSys - sysHeaderBytes - 1).coerceAtLeast(0),
        )
        val sysRedacted = systemLogLines.mapNotNull { raw ->
            val trimmed = raw.trimEnd('\r')
            if (trimmed.isEmpty()) null else DiagnosticLogRedactor.redact(trimmed)
        }
        val sysSection = if (remainingForSys > sysHeaderBytes + 4) {
            val sysBody = if (sysRedacted.isEmpty()) {
                "(no process logcat entries in last 10m)"
            } else {
                DiagnosticRingBuffer.truncateNewestPreservingUtf8(sysRedacted, sysBudget)
            }
            sysHeader + sysBody + "\n"
        } else {
            ""
        }

        val combined = header + crashSection + ringSection + sysSection
        return if (combined.toByteArray(Charsets.UTF_8).size <= maxTotalBytes) {
            combined
        } else {
            DiagnosticRingBuffer.truncateUtf8Safe(combined, maxTotalBytes)
        }
    }
}
