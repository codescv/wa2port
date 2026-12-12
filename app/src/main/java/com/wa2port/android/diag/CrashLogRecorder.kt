package com.wa2port.android.diag

import android.content.Context
import com.wa2port.core.diag.CrashLogStorage
import com.wa2port.core.diag.DiagnosticRingBuffer
import com.wa2port.core.diag.Wa2DiagLog
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lightweight crash-only persistence for WA2Port.
 *
 * Writes **0 bytes** at startup or during normal execution; creates `filesDir/diag/last_crash.txt`
 * only when an uncaught exception occurs, redacts secrets, caps to ≤ 32 KiB UTF-8, and always
 * chains to the previous default [Thread.UncaughtExceptionHandler].
 */
object CrashLogRecorder {
    private val installed = AtomicBoolean(false)

    fun crashFile(context: Context): File =
        File(File(context.applicationContext.filesDir, CrashLogStorage.CRASH_SUBDIR), CrashLogStorage.CRASH_FILENAME)

    fun install(
        appContext: Context,
        ringBuffer: DiagnosticRingBuffer = Wa2DiagLog.ring,
    ) {
        if (!installed.compareAndSet(false, true)) return
        val file = crashFile(appContext)
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            try {
                CrashLogStorage.writeCrashFile(
                    crashFile = file,
                    threadName = thread.name,
                    throwable = throwable,
                    recentRingLines = ringBuffer.recentLines(DiagnosticRingBuffer.CRASH_RING_LINES),
                )
            } catch (_: Throwable) {
                // Never mask the original crash.
            } finally {
                previous?.uncaughtException(thread, throwable)
            }
        }
    }

    /** Returns redacted crash text ONLY if `last_crash.txt` exists and is ≤ 30 min old. */
    fun readRecentCrashIfFresh(
        context: Context,
        nowMs: Long = System.currentTimeMillis(),
    ): String? = CrashLogStorage.readRecentCrashIfFresh(crashFile(context), nowMs = nowMs)
}
