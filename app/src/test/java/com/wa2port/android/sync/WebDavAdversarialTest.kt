package com.wa2port.android.sync

import com.wa2port.core.sync.CloudSyncSchema
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Adversarial real-world WebDAV interop tests (wa2-tester).
 *
 * 1. Subpath base URL that does not exist yet (Cloudflare R2 `sync-dav`: `/wa2port/` is a virtual
 *    prefix that 404s on PROPFIND until something is written under it).
 * 2. Nextcloud/ownCloud style 32-hex ETags that are metadata hashes, NOT content MD5.
 * 3. Remote `WA2Port Sync/` folder wiped/recreated at the same URL (or same-URL account switch,
 *    e.g. Nutstore `https://dav.jianguoyun.com/dav`), where path-based IDs defeat the Drive
 *    root-folder-ID guard.
 */
class WebDavAdversarialTest {

    @TempDir
    lateinit var tempDir: File

    private fun saveJson(timestamp: Long, scene: String): String =
        """{"version":1,"timestamp":$timestamp,"scene":"$scene","previewJp":"jp","previewCn":"cn"}"""

    @Test
    fun testConnectionSucceedsOnFreshSubpathBaseThatDoesNotExistYet() = runBlocking {
        MockWebDavServer(basePath = "/wa2port").use { server ->
            val baseCreated = AtomicBoolean(false)
            // Emulate sync-dav: PROPFIND on a not-yet-existing virtual prefix -> 404; MKCOL creates it.
            server.customHandler = { req, _ ->
                val isBase = req.rawPath.trimEnd('/') == "/wa2port"
                when {
                    isBase && req.method == "PROPFIND" && !baseCreated.get() ->
                        MockWebDavServer.MockResponse(404, "Not Found".toByteArray(), "text/plain")
                    isBase && req.method == "MKCOL" && !baseCreated.get() -> {
                        baseCreated.set(true)
                        MockWebDavServer.MockResponse(201)
                    }
                    else -> null
                }
            }
            val client = WebDavDriveClient(
                server.baseUrl, server.expectedUsername, server.expectedPassword,
                baseBackoffMs = 1L, maxJitterMs = 0L,
            )
            val err = runCatching { client.testConnection() }.exceptionOrNull()
            assertEquals(
                null, err,
                "Fresh subpath base URL (e.g. https://sync.example.com/wa2port) must be connectable " +
                    "(auto-MKCOL on 404) instead of failing with: ${err?.message}",
            )
        }
    }

    /** Wraps the real client and replaces 32-hex md5Checksum with a Nextcloud-style metadata ETag. */
    private class MetadataEtagApi(
        private val delegate: DriveApi,
        private val serverTokens: MutableMap<String, String>,
        private val counter: AtomicInteger,
    ) : DriveApi by delegate {
        override suspend fun listChildren(folderId: String): List<DriveFile> =
            delegate.listChildren(folderId).map { f ->
                if (f.isFolder) f else f.copy(md5Checksum = serverTokens[f.id] ?: md5Hex("meta|${f.id}".toByteArray()))
            }

        override suspend fun uploadFile(
            parentId: String,
            name: String,
            mimeType: String,
            content: ByteArray,
            existingFileId: String?,
            modifiedTimeMs: Long?,
        ): DriveFile {
            val up = delegate.uploadFile(parentId, name, mimeType, content, existingFileId, modifiedTimeMs)
            // Nextcloud: ETag = md5(mtime . ino . dev . size) -> 32 hex, changes on every write.
            val token = md5Hex("meta|${up.id}|${counter.incrementAndGet()}".toByteArray())
            serverTokens[up.id] = token
            return up.copy(md5Checksum = token)
        }
    }

    @Test
    fun nextcloudStyleMetadataEtagsDoNotCauseReuploadOrConflictLoops() = runBlocking {
        MockWebDavServer(basePath = "/remote.php/dav/files/u").use { server ->
            val tokens = java.util.concurrent.ConcurrentHashMap<String, String>()
            val counter = AtomicInteger(0)
            fun engineFor(dir: File): CloudSyncEngine {
                val real = WebDavDriveClient(
                    server.baseUrl, server.expectedUsername, server.expectedPassword,
                    baseBackoffMs = 1L, maxJitterMs = 0L,
                )
                return CloudSyncEngine(
                    MetadataEtagApi(real, tokens, counter), dir,
                    baselineFileName = CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME,
                    expectedServerUrl = real.normalizedBaseUrl,
                )
            }
            val devA = File(tempDir, "ncA").apply { File(this, "saves").mkdirs() }
            val devB = File(tempDir, "ncB").apply { File(this, "saves").mkdirs() }
            File(devA, "saves/slot_01.json").writeText(saveJson(100_000L, "1001"))
            val a = engineFor(devA)
            val b = engineFor(devB)

            val a1 = a.syncAll()
            assertFalse(a1.hasErrors, "${a1.errors}")
            val a2 = a.syncAll()
            assertEquals(0, a2.uploaded, "Unchanged device A must not re-upload on every sync (Nextcloud ETag != MD5)")

            val b1 = b.syncAll()
            assertTrue(b1.pendingConflicts.isEmpty(), "First sync of B must not conflict: ${b1.pendingConflicts}")

            File(devA, "saves/slot_01.json").writeText(saveJson(200_000L, "1002"))
            a.syncAll()
            val b2 = b.syncAll()
            assertTrue(b2.pendingConflicts.isEmpty(), "Remote-only change must fast-forward, not conflict: ${b2.pendingConflicts}")
            assertEquals(saveJson(200_000L, "1002"), File(devB, "saves/slot_01.json").readText())
        }
    }

    @Test
    fun wipedRemoteFolderAtSameUrlNeverDeletesLocalSaves() = runBlocking {
        MockWebDavServer(basePath = "/dav").use { server ->
            val dev = File(tempDir, "wipe").apply { File(this, "saves").mkdirs() }
            val slot = File(dev, "saves/slot_01.json").apply { writeText(saveJson(100_000L, "1001")) }
            val client = WebDavDriveClient(
                server.baseUrl, server.expectedUsername, server.expectedPassword,
                baseBackoffMs = 1L, maxJitterMs = 0L,
            )
            val engine = CloudSyncEngine(
                client, dev,
                baselineFileName = CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME,
                expectedServerUrl = client.normalizedBaseUrl,
            )
            val r1 = engine.syncAll()
            assertFalse(r1.hasErrors, "${r1.errors}")

            // User wipes `WA2Port Sync/` on the server (or logs into a different account at the same URL).
            synchronized(server) {
                server.files.clear()
                server.collections.clear()
                server.collections.add("")
            }

            val r2 = engine.syncAll()
            assertTrue(slot.isFile, "Local save must survive an empty/recreated remote folder (deletedLocal=${r2.deletedLocal})")
            assertEquals(0, r2.deletedLocal)
        }
    }
}
