package com.wa2port.android.diag

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.time.Instant
import java.time.ZoneOffset
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class AndroidLogcatReaderTest {

    @Test
    fun drainsLargeOutputBeforeWaitForAndBuildsExactLogcatCommand() {
        val nowMs = Instant.parse("2026-12-12T10:00:00.000Z").toEpochMilli()
        val capturedCmd = AtomicReference<List<String>>()
        val waitCalledAfterDrain = AtomicBoolean(false)
        val drained = AtomicBoolean(false)

        // > 90 KiB payload (larger than typical 64 KiB OS pipe buffer) to verify continuous drain.
        val payload = buildString {
            for (i in 0 until 600) {
                append("12-12 09:59:59.000  4242  4242 I WA2 : line-$i ")
                append("x".repeat(120))
                append('\n')
            }
        }.toByteArray(Charsets.UTF_8)
        assertTrue(payload.size > 80 * 1024)

        val fakeProcess = object : Process() {
            private val input = object : ByteArrayInputStream(payload) {
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    val n = super.read(b, off, len)
                    if (n == -1) drained.set(true)
                    return n
                }
            }
            override fun getOutputStream(): OutputStream = ByteArrayOutputStream()
            override fun getInputStream(): InputStream = input
            override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))
            override fun waitFor(): Int = 0
            override fun waitFor(timeout: Long, unit: TimeUnit): Boolean {
                waitCalledAfterDrain.set(drained.get())
                return true
            }
            override fun exitValue(): Int = 0
            override fun destroy() = Unit
            override fun destroyForcibly(): Process = this
        }

        val reader = AndroidLogcatReader(
            processStarter = { cmd ->
                capturedCmd.set(cmd)
                fakeProcess
            },
            nowMsProvider = { nowMs },
            zoneIdProvider = { ZoneOffset.UTC },
        )

        val result = reader.readRecent(pid = 4242, windowMs = 600_000L, maxLines = 500, timeoutMs = 2_000L)
        assertEquals(
            listOf("logcat", "-d", "-v", "threadtime", "-t", "500", "--pid=4242"),
            capturedCmd.get(),
        )
        assertTrue(drained.get(), "stdout must be drained")
        assertTrue(waitCalledAfterDrain.get(), "waitFor must only be called AFTER stdout is drained")
        assertTrue(result.isNotEmpty())
        assertTrue(result.last().contains("line-599"))
        assertTrue(result.joinToString("\n").toByteArray(Charsets.UTF_8).size <= 64 * 1024)
    }

    @Test
    fun watchdogCallsDestroyForciblyOnStalledProcess() {
        val nowMs = Instant.parse("2026-12-12T10:00:00.000Z").toEpochMilli()
        val destroyed = AtomicBoolean(false)
        val pipeOut = PipedOutputStream()
        val pipeIn = PipedInputStream(pipeOut)

        val hangingProcess = object : Process() {
            override fun getOutputStream(): OutputStream = ByteArrayOutputStream()
            override fun getInputStream(): InputStream = pipeIn
            override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))
            override fun waitFor(): Int = 0
            override fun waitFor(timeout: Long, unit: TimeUnit): Boolean = false
            override fun exitValue(): Int = 137
            override fun destroy() {
                destroyed.set(true)
                runCatching { pipeOut.close() }
                runCatching { pipeIn.close() }
            }
            override fun destroyForcibly(): Process {
                destroy()
                return this
            }
        }

        val reader = AndroidLogcatReader(
            processStarter = { hangingProcess },
            nowMsProvider = { nowMs },
            zoneIdProvider = { ZoneOffset.UTC },
        )

        val start = System.currentTimeMillis()
        val lines = reader.readRecent(pid = 999, windowMs = 600_000L, maxLines = 500, timeoutMs = 200L)
        val elapsed = System.currentTimeMillis() - start

        assertTrue(destroyed.get(), "watchdog must call destroyForcibly()")
        assertTrue(elapsed < 1_500L, "watchdog must unblock stalled read promptly (elapsed=${elapsed}ms)")
        assertTrue(lines.isEmpty())
    }

    @Test
    fun manifestDeclaresCompleteFeedbackQueriesAndFilePathsExposesFeedbackDir() {
        val manifest = listOf(
            File("src/main/AndroidManifest.xml"),
            File("app/src/main/AndroidManifest.xml"),
        ).first { it.isFile }.readText()

        assertTrue(manifest.contains("<queries>"))
        assertTrue(manifest.contains("android.intent.action.SENDTO"))
        assertTrue(manifest.contains("android.intent.action.VIEW"))
        assertTrue(manifest.contains("android:scheme=\"mailto\""))
        assertTrue(manifest.contains("android.intent.action.SEND\""))
        assertTrue(manifest.contains("android.intent.action.SEND_MULTIPLE"))
        assertTrue(manifest.contains("android:mimeType=\"image/*\""))
        assertTrue(manifest.contains("android:mimeType=\"text/plain\""))
        assertTrue(manifest.contains("android:mimeType=\"*/*\""))
        assertTrue(manifest.contains("android:mimeType=\"message/rfc822\""))
        assertTrue(manifest.contains("com.google.android.gm"))

        val filePaths = listOf(
            File("src/main/res/xml/file_paths.xml"),
            File("app/src/main/res/xml/file_paths.xml"),
        ).first { it.isFile }.readText()
        assertTrue(filePaths.contains("path=\"feedback/\""))
    }
}
