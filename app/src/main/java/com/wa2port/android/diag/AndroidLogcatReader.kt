package com.wa2port.android.diag

import com.wa2port.core.diag.LogcatThreadtimeParser
import com.wa2port.core.diag.ProcessLogcatReader
import java.io.BufferedReader
import java.io.InputStreamReader
import java.time.ZoneId
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Deadlock-free per-process `logcat` collector for Android (`Dispatchers.IO` only).
 *
 * Drains `process.inputStream` continuously on the calling worker thread BEFORE calling `waitFor`
 * (preventing OS pipe-buffer deadlock when output exceeds 64 KiB) while a separate daemon watchdog
 * thread calls `destroyForcibly()` at [timeoutMs] (default 2000 ms).
 */
class AndroidLogcatReader(
    private val processStarter: (List<String>) -> Process = { cmd ->
        ProcessBuilder(cmd).redirectErrorStream(true).start()
    },
    private val nowMsProvider: () -> Long = System::currentTimeMillis,
    private val zoneIdProvider: () -> ZoneId = ZoneId::systemDefault,
) : ProcessLogcatReader {

    override fun readRecent(
        pid: Int,
        windowMs: Long,
        maxLines: Int,
        timeoutMs: Long,
    ): List<String> {
        if (pid <= 0 || maxLines <= 0) return emptyList()
        val effectiveTimeoutMs = timeoutMs.coerceAtLeast(100L)
        val cmd = listOf(
            "logcat",
            "-d",
            "-v",
            "threadtime",
            "-t",
            maxLines.toString(),
            "--pid=$pid",
        )
        val process = runCatching { processStarter(cmd) }.getOrNull() ?: return emptyList()
        val finished = CountDownLatch(1)
        val timedOut = AtomicBoolean(false)
        val watchdog = Thread(
            {
                try {
                    if (!finished.await(effectiveTimeoutMs, TimeUnit.MILLISECONDS)) {
                        timedOut.set(true)
                        runCatching { process.destroyForcibly() }
                    }
                } catch (_: InterruptedException) {
                    // Normal completion path.
                }
            },
            "wa2-logcat-watchdog",
        ).apply {
            isDaemon = true
            start()
        }

        val rawLines = ArrayList<String>()
        var rawBytes = 0
        try {
            BufferedReader(InputStreamReader(process.inputStream, Charsets.UTF_8)).use { reader ->
                while (rawLines.size < MAX_RAW_LINES && rawBytes < MAX_RAW_BYTES) {
                    val line = reader.readLine() ?: break
                    rawLines += line
                    rawBytes += line.length + 1
                }
            }
            if (!timedOut.get()) {
                runCatching { process.waitFor(200L, TimeUnit.MILLISECONDS) }
            }
        } catch (_: Throwable) {
            // Degrade gracefully when logcat is unavailable or killed by the watchdog.
        } finally {
            finished.countDown()
            watchdog.interrupt()
            runCatching { process.inputStream.close() }
            runCatching { process.outputStream.close() }
            runCatching { process.errorStream.close() }
            runCatching { process.destroyForcibly() }
        }

        return LogcatThreadtimeParser.filterAndRedact(
            rawLines = rawLines,
            nowMs = nowMsProvider(),
            windowMs = windowMs,
            zoneId = zoneIdProvider(),
            maxBytes = ProcessLogcatReader.MAX_OUTPUT_BYTES,
        )
    }

    companion object {
        private const val MAX_RAW_LINES = 2000
        private const val MAX_RAW_BYTES = 512 * 1024
    }
}
