package com.wa2port.android.sync

import com.wa2port.core.sync.CloudSyncSchema
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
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

    @Test
    fun realWebDavClientWith32HexMetadataEtagsAvoidsRedundantGetsAcrossSyncsAndRestarts() = runBlocking {
        MockWebDavServer(
            basePath = "/remote.php/dav/files/u",
            etagMode = MockWebDavServer.EtagMode.METADATA_32HEX,
        ).use { server ->
            val devA = File(tempDir, "realNcA").apply { File(this, "saves").mkdirs() }
            val devB = File(tempDir, "realNcB").apply { File(this, "saves").mkdirs() }
            File(devA, "saves/slot_01.json").writeText(saveJson(100_000L, "1001"))
            File(devA, "system.json").writeText("""{"gflags":[0],"read":{},"cgFlags":["CG_1"],"bgmFlags":[]}""")

            val factoryCalls = AtomicInteger(0)
            val secretsA = InMemorySyncSecretStore(
                StoredOAuthCredentials(
                    activeProvider = SyncProvider.WEBDAV,
                    webDav = StoredWebDavCredentials(
                        serverUrl = server.baseUrl,
                        username = server.expectedUsername,
                        password = server.expectedPassword,
                        connected = true,
                    ),
                ),
            )
            val scope = CoroutineScope(SupervisorJob())
            try {
                val managerA = CloudSyncManager(
                    secretStore = secretsA,
                    isAutoSyncEnabled = { true },
                    filesDir = devA,
                    scope = scope,
                    webDavApiFactory = { url, user, pass ->
                        factoryCalls.incrementAndGet()
                        WebDavDriveClient(url, user, pass, baseBackoffMs = 1L, maxJitterMs = 0L)
                    },
                )

                // Sync 1: uploads slot_01.json + system.json, learns etagMatchesContentMd5=false,
                // and persists both server ETag remoteToken & trust flag in sync_state_webdav.json.
                val a1 = managerA.syncNow()
                assertFalse(a1.hasErrors, "${a1.errors}")
                assertEquals(2, a1.uploaded)
                assertEquals(1, factoryCalls.get(), "Manager should create one cached WebDavDriveClient")

                // Sync 2 (same manager, reusing cached WebDavDriveClient): ZERO GETs, ZERO PUTs!
                val getsBeforeA2 = server.requests.count { it.method == "GET" }
                val putsBeforeA2 = server.requests.count { it.method == "PUT" }
                val a2 = managerA.syncNow()
                assertFalse(a2.hasErrors, "${a2.errors}")
                assertEquals(0, a2.uploaded)
                assertEquals(0, a2.downloaded)
                assertEquals(1, factoryCalls.get(), "WebDavDriveClient must be reused across syncs")
                assertEquals(
                    getsBeforeA2,
                    server.requests.count { it.method == "GET" },
                    "Unchanged files on 32-hex metadata-ETag server must incur 0 redundant GETs",
                )
                assertEquals(putsBeforeA2, server.requests.count { it.method == "PUT" })

                // Sync 3 (fresh manager simulating cold app restart): persisted etagMatchesContentMd5=false
                // & remoteToken still avoid redundant GETs!
                val managerA2 = CloudSyncManager(
                    secretStore = secretsA,
                    isAutoSyncEnabled = { true },
                    filesDir = devA,
                    scope = scope,
                    webDavApiFactory = { url, user, pass ->
                        WebDavDriveClient(url, user, pass, baseBackoffMs = 1L, maxJitterMs = 0L)
                    },
                )
                val getsBeforeA3 = server.requests.count { it.method == "GET" }
                val a3 = managerA2.syncNow()
                assertFalse(a3.hasErrors, "${a3.errors}")
                assertEquals(0, a3.uploaded)
                assertEquals(0, a3.downloaded)
                assertEquals(
                    getsBeforeA3,
                    server.requests.count { it.method == "GET" },
                    "Cold-restarted client must still incur 0 redundant GETs via persisted remoteToken + trust state",
                )

                // Verify Device B syncs cleanly, incurs 0 GETs on its second sync, and fast-forwards
                // when Device A uploads a newer revision (metadata ETag rotates -> triggers GET).
                val clientB = WebDavDriveClient(
                    server.baseUrl, server.expectedUsername, server.expectedPassword,
                    baseBackoffMs = 1L, maxJitterMs = 0L,
                )
                val engineB = CloudSyncEngine(
                    clientB, devB,
                    baselineFileName = CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME,
                    expectedServerUrl = clientB.normalizedBaseUrl,
                )
                val b1 = engineB.syncAll()
                assertEquals(2, b1.downloaded)
                assertEquals(false, clientB.learnedEtagMatchesContentMd5)

                val getsBeforeB2 = server.requests.count { it.method == "GET" }
                val b2 = engineB.syncAll()
                assertEquals(0, b2.downloaded)
                assertEquals(0, b2.uploaded)
                assertEquals(getsBeforeB2, server.requests.count { it.method == "GET" })

                // Modify slot_01 on A -> upload -> B detects rotated metadata ETag and fast-forwards.
                File(devA, "saves/slot_01.json").writeText(saveJson(200_000L, "1002"))
                val a4 = managerA2.syncNow()
                assertEquals(1, a4.uploaded)

                val b3 = engineB.syncAll()
                assertEquals(1, b3.downloaded)
                assertTrue(b3.pendingConflicts.isEmpty())
                assertEquals(saveJson(200_000L, "1002"), File(devB, "saves/slot_01.json").readText())
            } finally {
                scope.cancel()
            }
        }
    }

    @Test
    fun realWebDavClientPreservesZeroGetParityForTrueMd5AndMultipartEtagServers() = runBlocking {
        for (mode in listOf(MockWebDavServer.EtagMode.STRONG_MD5, MockWebDavServer.EtagMode.NON_MD5_MULTIPART)) {
            MockWebDavServer(basePath = "/dav", etagMode = mode).use { server ->
                val dev = File(tempDir, "mode_${mode.name}").apply { File(this, "saves").mkdirs() }
                File(dev, "saves/slot_01.json").writeText(saveJson(150_000L, "1001"))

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
                assertFalse(r1.hasErrors, "mode=$mode errors=${r1.errors}")
                assertEquals(1, r1.uploaded, "mode=$mode")
                if (mode == MockWebDavServer.EtagMode.STRONG_MD5) {
                    assertEquals(true, client.learnedEtagMatchesContentMd5)
                }

                val getsBefore = server.requests.count { it.method == "GET" }
                val putsBefore = server.requests.count { it.method == "PUT" }
                val r2 = engine.syncAll()
                assertFalse(r2.hasErrors, "mode=$mode errors=${r2.errors}")
                assertEquals(0, r2.uploaded, "mode=$mode")
                assertEquals(0, r2.downloaded, "mode=$mode")
                assertEquals(getsBefore, server.requests.count { it.method == "GET" }, "mode=$mode should avoid redundant GET")
                assertEquals(putsBefore, server.requests.count { it.method == "PUT" }, "mode=$mode should avoid redundant PUT")

                // Baseline persisted remoteToken from server response ETag.
                val entry = engine.loadBaselineState().entries["saves/slot_01.json"]
                assertNotNull(entry?.remoteToken, "mode=$mode must persist remoteToken")
            }
        }
    }

    @Test
    fun managerInvalidatesCachedWebDavClientWhenCredentialsOrUrlChange() = runBlocking {
        MockWebDavServer(basePath = "/s1", expectedUsername = "u1", expectedPassword = "p1").use { s1 ->
            MockWebDavServer(basePath = "/s2", expectedUsername = "u2", expectedPassword = "p2").use { s2 ->
                val dev = File(tempDir, "cacheInvalidate").apply { File(this, "saves").mkdirs() }
                File(dev, "saves/slot_01.json").writeText(saveJson(100_000L, "1001"))
                val createdKeys = mutableListOf<Triple<String, String, String>>()
                val secrets = InMemorySyncSecretStore()
                val scope = CoroutineScope(SupervisorJob())
                try {
                    val manager = CloudSyncManager(
                        secretStore = secrets,
                        isAutoSyncEnabled = { true },
                        filesDir = dev,
                        scope = scope,
                        webDavApiFactory = { url, user, pass ->
                            createdKeys += Triple(url, user, pass)
                            WebDavDriveClient(url, user, pass, baseBackoffMs = 1L, maxJitterMs = 0L)
                        },
                    )
                    assertTrue(manager.connectWebDav(s1.baseUrl, "u1", "p1"))
                    assertEquals(1, createdKeys.size)

                    // Subsequent syncs reuse the client created during connectWebDav.
                    assertFalse(manager.syncNow().hasErrors)
                    assertFalse(manager.syncNow().hasErrors)
                    assertEquals(1, createdKeys.size)

                    // Reconnecting to a new server creates a fresh client and invalidates the old one.
                    assertTrue(manager.connectWebDav(s2.baseUrl, "u2", "p2"))
                    assertEquals(2, createdKeys.size)
                    assertFalse(manager.syncNow().hasErrors)
                    assertEquals(2, createdKeys.size)

                    // Disconnecting invalidates cached client so reconnecting later builds a fresh instance.
                    manager.disconnectWebDav()
                    assertTrue(manager.connectWebDav(s2.baseUrl, "u2", "p2"))
                    assertEquals(3, createdKeys.size)
                } finally {
                    scope.cancel()
                }
            }
        }
    }
}
