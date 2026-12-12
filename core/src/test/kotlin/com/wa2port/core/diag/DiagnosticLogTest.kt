package com.wa2port.core.diag

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

class DiagnosticLogTest {

    @Test
    fun redactorScrubsAllSecretClassesAndIsStrictlyIdempotent() {
        val cases = listOf(
            // Wi-Fi QR credentials (including escaped semicolon)
            "WIFI:T:WPA;S:HomeNet;P:sup3r\\;pass;H:false;;" to "WIFI:T:WPA;S:HomeNet;P:<redacted>;H:false;;",
            // Authorization headers (including short values)
            "Authorization: Bearer abc" to "Authorization: Bearer <redacted>",
            "Authorization: Basic dXNlcjpwYXNz" to "Authorization: Basic <redacted>",
            // Standalone Bearer / Basic tokens
            "hdr Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig ok" to "hdr Bearer <redacted> ok",
            "hdr Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ== ok" to "hdr Basic <redacted> ok",
            // URL embedded credentials across schemes
            "https://alice:s3cr3t@dav.example.org/sync" to "https://alice:<redacted>@dav.example.org/sync",
            "webdavs://bob:hunter2@dav.example.org/wa2" to "webdavs://bob:<redacted>@dav.example.org/wa2",
            "ftps://u:p@ftp.example.net/dir" to "ftps://u:<redacted>@ftp.example.net/dir",
            "wss://u:pw@relay.example.net/ws" to "wss://u:<redacted>@relay.example.net/ws",
            // JSON secrets
            """{"webdav_password":"pw1","ftp_password":"pw2","client_secret":"cs3","access_token":"at4","refresh_token":"rt5","id_token":"it6","api_key":"ak7","x_goog_api_key":"gk8","pin":"1234"}""" to
                """{"webdav_password":"<redacted>","ftp_password":"<redacted>","client_secret":"<redacted>","access_token":"<redacted>","refresh_token":"<redacted>","id_token":"<redacted>","api_key":"<redacted>","x_goog_api_key":"<redacted>","pin":"<redacted>"}""",
            // KV / headers / URL query params
            "x-goog-api-key: secret-header-val x-api-key: another-key webdav_password=myPass" to
                "x-goog-api-key: <redacted> x-api-key: <redacted> webdav_password=<redacted>",
            "https://example.com/v1?key=secretKey123&code=oauthCode99&safe=ok#frag" to
                "https://example.com/v1?key=<redacted>&code=<redacted>&safe=ok#frag",
            // Standalone Google API key
            "leaked AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz01 in trace" to "leaked <redacted> in trace",
            // Session / announce tokens (4-char prefix + ellipsis; <=4 chars -> ellipsis)
            """{"tok":"abcdef123456","token":"xy"}""" to """{"tok":"abcd…","token":"…"}""",
            "tok=987654321 token=1234" to "tok=9876… token=…",
            // B2: double- and single-quoted KV secrets and tokens (including after escaped \n)
            """password="hunter2q" api_key='akq123' secret: 'scq456' x-api-key: "xak789"""" to
                """password="<redacted>" api_key='<redacted>' secret: '<redacted>' x-api-key: "<redacted>"""",
            """token="abcdef123456" tok='987654321' err\npassword="nlQuoted" err\ntoken='nlTok999'""" to
                """token="abcd…" tok='9876…' err\npassword="<redacted>" err\ntoken='nlTo…'""",
        )
        for ((input, expected) in cases) {
            val once = DiagnosticLogRedactor.redact(input)
            assertEquals(expected, once, "Redaction mismatch for: $input")
            val twice = DiagnosticLogRedactor.redact(once)
            assertEquals(once, twice, "Redaction must be idempotent for: $input")
        }
    }

    @Test
    fun multiLineAndEscapedNewlineSecretsAreRedactedInRingAndRedactorWithoutStackOverflow() {
        val now = Instant.parse("2026-12-12T08:00:00.000Z").toEpochMilli()
        val ring = DiagnosticRingBuffer(
            maxEntries = 100,
            maxBytes = 64 * 1024,
            clockMs = { now },
            zoneIdProvider = { ZoneOffset.UTC },
        )
        val multiLineInputs = listOf(
            "err\npassword=nlPw" to listOf("nlPw"),
            "err\nBearer abcdefghijkl" to listOf("abcdefghijkl"),
            "err\nBasic dXNlcjpwYXNz" to listOf("dXNlcjpwYXNz"),
            "err\nAuthorization: Bearer short" to listOf("short"),
            "err\ntoken=nlTok12345" to listOf("nlTok12345"),
            "err\nhttps://u:pw@dav.example.org/sync" to listOf(":pw@"),
            "err\nAIzaSyAbCdEfGhIjKlMnOpQrStUvWx" to listOf("AIzaSyAbCdEfGhIjKlMnOpQrStUvWx"),
        )
        for ((raw, forbidden) in multiLineInputs) {
            ring.log("SYNC", raw)
            val line = ring.recentLines(1).single()
            for (secret in forbidden) {
                assertFalse(line.contains(secret), "Leaked '$secret' in ring line: $line")
            }
            // Defensive re-redaction on already-escaped literal \n strings must also catch all classes & stay idempotent.
            val escaped = raw.replace("\n", "\\n")
            val redactedEscaped = DiagnosticLogRedactor.redact(escaped)
            for (secret in forbidden) {
                assertFalse(redactedEscaped.contains(secret), "Leaked '$secret' in escaped redaction: $redactedEscaped")
            }
            assertEquals(redactedEscaped, DiagnosticLogRedactor.redact(redactedEscaped))
        }
        // Verify non-secret word ending in 'n' before password is not falsely matched, while escaped \npassword IS.
        assertEquals("runpassword=keep", DiagnosticLogRedactor.redact("runpassword=keep"))
        assertEquals("err\\npassword=<redacted>", DiagnosticLogRedactor.redact("err\\npassword=nlPw"))
        assertEquals("err\\ntoken=nlTo…", DiagnosticLogRedactor.redact("err\\ntoken=nlTok12345"))

        // N1: Long 10,000-char JSON secret, Wi-Fi P: secret, and JSON token values must not StackOverflowError on JVM.
        val longVal = "A".repeat(10_000)
        assertEquals("""{"password":"<redacted>"}""", DiagnosticLogRedactor.redact("""{"password":"$longVal"}"""))
        assertEquals("WIFI:T:WPA;S:Net;P:<redacted>;H:false;;", DiagnosticLogRedactor.redact("WIFI:T:WPA;S:Net;P:$longVal;H:false;;"))
        assertEquals("""{"token":"AAAA…"}""", DiagnosticLogRedactor.redact("""{"token":"$longVal"}"""))
    }

    @Test
    fun ringBufferEnforcesBoundsFormatsLocalOffsetNeverZAndRedactsBeforeTruncating() {
        var now = Instant.parse("2026-12-12T08:00:00.123Z").toEpochMilli()
        val ring = DiagnosticRingBuffer(
            maxEntries = 2000,
            maxBytes = 256 * 1024,
            clockMs = { now },
            zoneIdProvider = { ZoneOffset.UTC },
        )

        // Check UTC formats +00:00 (never Z), tag sanitization, newline collapse, and redact-before-truncate.
        val tailSecret = "A".repeat(4100) + " password=superSecretPassword123"
        ring.log("ai / tutor!", "line1\r\nline2\n$tailSecret")
        val firstLine = ring.recentLines(1).single()
        assertTrue(firstLine.startsWith("2026-12-12T08:00:00.123+00:00 [AITUTOR] "), firstLine)
        assertFalse(firstLine.contains("Z ["), "Must never emit Z offset")
        assertTrue(firstLine.contains("line1\\nline2\\n"), firstLine)
        assertFalse(firstLine.contains("superSecretPassword123"))

        // Blank / symbol-only tag falls back to APP.
        ring.log("!!!", "fallback tag")
        assertTrue(ring.recentLines(1).single().contains(" [APP] fallback tag"))

        // High-volume stress: 5,000 entries > 512 KiB stay strictly <= 2000 entries and <= 256 KiB.
        val payload = "x".repeat(160)
        for (i in 0 until 5000) {
            now += 10L
            ring.log("ENGINE", "step=$i $payload")
        }
        assertTrue(ring.size() <= 2000, "size=${ring.size()}")
        assertTrue(ring.totalBytes() <= 256 * 1024, "bytes=${ring.totalBytes()}")
        assertTrue(ring.droppedCount() >= 3000L, "dropped=${ring.droppedCount()}")
        assertTrue(ring.recentLines(1).single().contains("step=4999"))
    }

    @Test
    fun exportFilters10MinWindowAndTruncatesNewestPreservingWithin192KiB() {
        val base = Instant.parse("2026-12-12T10:00:00.000Z").toEpochMilli()
        val ring = DiagnosticRingBuffer(
            maxEntries = 2000,
            maxBytes = 256 * 1024,
            clockMs = { base },
            zoneIdProvider = { ZoneOffset.ofHours(8) },
        )
        // Old entry (> 10 min ago) must be excluded.
        ring.log("APP", "too-old-event", epochMs = base - 600_001L)
        // Boundary entry (exactly 10 min ago) must be included.
        ring.log("APP", "boundary-event", epochMs = base - 600_000L)
        ring.log("SYNC", "recent-event", epochMs = base - 1_000L)

        val smallReport = Wa2DiagLog.buildExportReport(
            subject = "wa2port: [v1.4.22] Audio crackle",
            versionName = "1.4.22",
            versionCode = 31,
            osInfo = "Android 15 (SDK 35)",
            deviceInfo = "Pixel 9",
            locale = "zh-CN",
            userTitle = "Audio crackle",
            userDescription = "Happens after scene 1002 with https://user:pw@dav.example.org",
            stateLines = listOf("scene=1002 line=42"),
            ringBuffer = ring,
            nowMs = base,
            uptimeSec = 42,
            zoneId = ZoneOffset.ofHours(8),
        )
        assertTrue(smallReport.contains("Subject: wa2port: [v1.4.22] Audio crackle"))
        assertTrue(smallReport.contains("Project: wa2port"))
        assertTrue(smallReport.contains("User Title: Audio crackle"))
        assertTrue(smallReport.contains("https://user:<redacted>@dav.example.org"))
        assertFalse(smallReport.contains("too-old-event"))
        assertTrue(smallReport.contains("boundary-event"))
        assertTrue(smallReport.contains("recent-event"))
        assertTrue(smallReport.contains("+08:00"))

        // Oversized ring + logcat must stay <= 192 KiB UTF-8, preserving newest lines with truncation marker.
        val bigRing = DiagnosticRingBuffer(
            maxEntries = 2000,
            maxBytes = 256 * 1024,
            clockMs = { base },
            zoneIdProvider = { ZoneOffset.UTC },
        )
        for (i in 0 until 700) {
            bigRing.log("ENGINE", "entry-$i " + "z".repeat(240), epochMs = base - 10_000L + i)
        }
        val bigSys = (0 until 400).map { i -> "12-12 09:59:59.000  100  100 I WA2 : sys-$i " + "y".repeat(220) }
        val bigReport = Wa2DiagLog.buildExportReport(
            subject = "wa2port: [v1.4.22] Big report",
            versionName = "1.4.22",
            versionCode = 31,
            osInfo = "Android 15 (SDK 35)",
            deviceInfo = "Pixel 9",
            locale = "en-US",
            ringBuffer = bigRing,
            systemLogLines = bigSys,
            nowMs = base,
            uptimeSec = 120,
            zoneId = ZoneOffset.UTC,
        )
        val utf8Size = bigReport.toByteArray(Charsets.UTF_8).size
        assertTrue(utf8Size <= DiagnosticRingBuffer.MAX_EXPORT_BYTES, "utf8Size=$utf8Size")
        assertTrue(bigReport.contains("# … truncated "), bigReport.take(2000))
        assertTrue(bigReport.contains("entry-699"))
        assertTrue(bigReport.contains("sys-399"))
        assertFalse(bigReport.contains("entry-0 "))
    }

    @Test
    fun crashStorageWritesOnlyOnCrashRedactsCaps32KiBAndHonors30MinWindow(@TempDir tmpDir: File) {
        val crashFile = File(tmpDir, "diag/last_crash.txt")
        val now = Instant.parse("2026-12-12T10:00:00.000Z").toEpochMilli()

        // 0 disk writes when no crash occurred.
        assertNull(CrashLogStorage.readRecentCrashIfFresh(crashFile, nowMs = now))
        assertFalse(crashFile.parentFile.exists())

        val bigMsg = "boom api_key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWx " + "Q".repeat(40_000)
        assertTrue(
            CrashLogStorage.writeCrashFile(
                crashFile = crashFile,
                threadName = "main",
                throwable = IllegalStateException(bigMsg),
                recentRingLines = listOf("2026-12-12T09:59:59.000+00:00 [APP] token=abcdef123456"),
                nowMs = now,
                zoneId = ZoneOffset.UTC,
            ),
        )
        assertTrue(crashFile.isFile)
        assertTrue(crashFile.length() <= DiagnosticRingBuffer.MAX_CRASH_BYTES)
        val raw = crashFile.readText(Charsets.UTF_8)
        assertFalse(raw.contains("AIzaSyAbCdEfGhIjKlMnOpQrStUvWx"))
        assertTrue(raw.contains("<redacted>"))

        // Fresh (10 min old) -> included.
        crashFile.setLastModified(now - 10 * 60 * 1000L)
        assertNotNull(CrashLogStorage.readRecentCrashIfFresh(crashFile, nowMs = now))

        // Expired (31 min old) -> excluded (but not yet deleted until 24h).
        crashFile.setLastModified(now - 31 * 60 * 1000L)
        assertNull(CrashLogStorage.readRecentCrashIfFresh(crashFile, nowMs = now))
        assertTrue(crashFile.isFile)

        // Stale (> 24h old) -> lazily deleted.
        crashFile.setLastModified(now - 25 * 60 * 60 * 1000L)
        assertNull(CrashLogStorage.readRecentCrashIfFresh(crashFile, nowMs = now))
        assertFalse(crashFile.exists())
    }

    @Test
    fun purgeStaleFilesPreservesFreshSiblingImageAndLogFiles(@TempDir tmpDir: File) {
        val now = Instant.parse("2026-12-12T10:00:00.000Z").toEpochMilli()
        val stale = File(tmpDir, "old_image.jpg").apply {
            writeText("old")
            setLastModified(now - 25 * 60 * 60 * 1000L)
        }
        val freshImg = File(tmpDir, "wa2port_feedback_1.png").apply {
            writeText("img")
            setLastModified(now - 5_000L)
        }
        val freshLog = File(tmpDir, "wa2port-android-diag-20261212-100000.txt").apply {
            writeText("log")
            setLastModified(now - 1_000L)
        }
        CrashLogStorage.purgeStaleFiles(tmpDir, nowMs = now)
        assertFalse(stale.exists(), "Stale >24h file should be purged")
        assertTrue(freshImg.isFile, "Fresh image must coexist with log")
        assertTrue(freshLog.isFile, "Fresh log must coexist with image")
    }

    @Test
    fun logcatParserHandlesJan1YearRolloverWindowContinuationAndRedaction() {
        val zone = ZoneId.of("Asia/Tokyo") // UTC+9
        val nowMs = Instant.parse("2026-01-01T00:03:00.000+09:00").toEpochMilli()
        val lines = listOf(
            "--------- beginning of main",
            // 15 minutes earlier on Dec 31, 2025 -> outside 10m window -> dropped (along with continuation).
            "12-31 23:48:00.000  1234  1234 E WA2     : stale error",
            "    at com.wa2port.OldFrame(Old.kt:1)",
            // 3.5 minutes earlier on Dec 31, 2025 -> Jan 1 rollover -> kept + redacted!
            "12-31 23:59:30.500  1234  1234 W WA2     : sync Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret",
            "    at com.wa2port.Sync(Sync.kt:42)",
            // 1 minute earlier on Jan 1, 2026 -> kept!
            "01-01 00:02:00.123  1234  1234 I WA2     : ok",
        )
        val filtered = LogcatThreadtimeParser.filterAndRedact(
            rawLines = lines,
            nowMs = nowMs,
            windowMs = 600_000L,
            zoneId = zone,
        )
        assertEquals(3, filtered.size, "filtered=$filtered")
        assertTrue(filtered[0].contains("12-31 23:59:30.500"))
        assertTrue(filtered[0].contains("Authorization: Bearer <redacted>"))
        assertFalse(filtered[0].contains("eyJhbGciOiJIUzI1NiJ9"))
        assertEquals("    at com.wa2port.Sync(Sync.kt:42)", filtered[1])
        assertTrue(filtered[2].contains("01-01 00:02:00.123"))
    }
}
