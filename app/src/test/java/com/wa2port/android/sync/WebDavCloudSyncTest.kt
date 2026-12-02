package com.wa2port.android.sync

import com.wa2port.core.engine.SystemData
import com.wa2port.core.sync.CloudSyncSchema
import com.wa2port.core.sync.ConflictReason
import com.wa2port.core.sync.LocksCodec
import com.wa2port.core.sync.LocksDocument
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

class WebDavCloudSyncTest {

    @TempDir
    lateinit var tempDir: File

    private fun saveJson(
        timestamp: Long,
        scene: String = "1001",
        previewCn: String = "中文台词",
        previewJp: String = "日本語",
    ): String = """{"version":1,"timestamp":$timestamp,"scene":"$scene","previewJp":"$previewJp","previewCn":"$previewCn"}"""

    @Test
    fun fullThreeWaySyncOverRealHttpWebDavServerWithTwoDevices() = runBlocking {
        MockWebDavServer(basePath = "/wa2", etagMode = MockWebDavServer.EtagMode.STRONG_MD5).use { server ->
            val deviceA = File(tempDir, "deviceA").apply { mkdirs() }
            val deviceB = File(tempDir, "deviceB").apply { mkdirs() }
            val savesA = File(deviceA, "saves").apply { mkdirs() }
            val savesB = File(deviceB, "saves").apply { mkdirs() }

            var now = 1_700_000_000_000L
            val clientA = WebDavDriveClient(server.baseUrl, server.expectedUsername, server.expectedPassword, clock = SyncClock { now }, baseBackoffMs = 1L, maxJitterMs = 0L)
            val clientB = WebDavDriveClient(server.baseUrl, server.expectedUsername, server.expectedPassword, clock = SyncClock { now }, baseBackoffMs = 1L, maxJitterMs = 0L)
            val engineA = CloudSyncEngine(clientA, deviceA, clock = SyncClock { now }, baselineFileName = CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME, expectedServerUrl = clientA.normalizedBaseUrl)
            val engineB = CloudSyncEngine(clientB, deviceB, clock = SyncClock { now }, baselineFileName = CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME, expectedServerUrl = clientB.normalizedBaseUrl)

            // Device A writes saves, locks, system.json, plus excluded files.
            File(savesA, "auto.json").writeText(saveJson(100_000L, "1001", "自动存档"))
            File(savesA, "quick.json").writeText(saveJson(110_000L, "1002", "快速存档"))
            File(savesA, "slot_01.json").writeText(saveJson(120_000L, "1003", "槽位1"))
            File(savesA, "slot_01.lock").writeText("1")
            File(savesA, "undo.json").writeText(saveJson(999_000L, "9999"))
            File(savesA, "quick.prev.json").writeText(saveJson(998_000L, "9998"))
            val sysA = SystemData().apply { gflags[80] = 1; read.markRead("1001", 3); cgFlags.add("CG_01") }
            File(deviceA, "system.json").writeText(sysA.toJson())

            val r1 = engineA.syncAll()
            assertFalse(r1.hasErrors, "Unexpected errors: ${r1.errors}")
            assertEquals(5, r1.uploaded) // system.json, auto.json, quick.json, slot_01.json, locks.json
            assertNotNull(server.getDirectFile("WA2Port Sync/system.json"))
            assertNotNull(server.getDirectFile("WA2Port Sync/saves/auto.json"))
            assertNotNull(server.getDirectFile("WA2Port Sync/saves/quick.json"))
            assertNotNull(server.getDirectFile("WA2Port Sync/saves/slot_01.json"))
            assertNotNull(server.getDirectFile("WA2Port Sync/saves/locks.json"))
            assertNull(server.getDirectFile("WA2Port Sync/saves/undo.json"))
            assertNull(server.getDirectFile("WA2Port Sync/saves/quick.prev.json"))

            // Second sync on A must be a zero-GET, zero-PUT no-op thanks to 32-hex ETag matching!
            val getsBefore = server.requests.count { it.method == "GET" }
            val putsBefore = server.requests.count { it.method == "PUT" }
            val r2 = engineA.syncAll()
            assertEquals(0, r2.uploaded)
            assertEquals(0, r2.downloaded)
            assertEquals(getsBefore, server.requests.count { it.method == "GET" })
            assertEquals(putsBefore, server.requests.count { it.method == "PUT" })

            // Fresh Device B downloads everything + materializes slot_01.lock.
            val rb1 = engineB.syncAll()
            assertFalse(rb1.hasErrors, "Unexpected errors: ${rb1.errors}")
            assertEquals(5, rb1.downloaded)
            assertTrue(File(savesB, "slot_01.json").isFile)
            assertTrue(File(savesB, "slot_01.lock").isFile)
            val loadedSysB = SystemData().apply { loadJson(File(deviceB, "system.json").readText()) }
            assertEquals(1, loadedSysB.gflags[80])
            assertTrue(loadedSysB.read.isRead("1001", 3))
            assertTrue("CG_01" in loadedSysB.cgFlags)

            // Both devices modify system.json concurrently -> lossless union merge!
            now += 10_000L
            val sysA2 = SystemData().apply { loadJson(File(deviceA, "system.json").readText()); gflags[81] = 1; cgFlags.add("CG_A2") }
            File(deviceA, "system.json").writeText(sysA2.toJson())
            engineA.syncAll()

            val sysB2 = SystemData().apply { loadJson(File(deviceB, "system.json").readText()); gflags[82] = 1; cgFlags.add("CG_B2") }
            File(deviceB, "system.json").writeText(sysB2.toJson())
            val rbMerge = engineB.syncAll()
            assertTrue(rbMerge.pendingConflicts.isEmpty())
            assertTrue(rbMerge.systemUpdated)
            val mergedB = SystemData().apply { loadJson(File(deviceB, "system.json").readText()) }
            assertEquals(1, mergedB.gflags[80])
            assertEquals(1, mergedB.gflags[81])
            assertEquals(1, mergedB.gflags[82])
            assertEquals(setOf("CG_01", "CG_A2", "CG_B2"), mergedB.cgFlags)

            // Interactive tie conflict on slot_02 (< 5s diff) + resolution with USE_CLOUD writes .conflict-*.bak!
            File(savesA, "slot_02.json").writeText(saveJson(500_000L, "2001", "A版本"))
            engineA.syncAll()
            File(savesB, "slot_02.json").writeText(saveJson(501_000L, "2002", "B版本"))
            val rbConflict = engineB.syncAll()
            assertEquals(1, rbConflict.pendingConflicts.size)
            val conflict = rbConflict.pendingConflicts.single()
            assertEquals(ConflictReason.TIMESTAMP_TIE, conflict.reason)

            val resolved = engineB.resolveConflict(conflict, ConflictChoice.USE_CLOUD)
            assertEquals(1, resolved.downloaded)
            assertTrue(File(savesB, "slot_02.json").readText().contains("A版本"))
            val backups = File(deviceB, CloudSyncSchema.CONFLICTS_BACKUP_DIR_NAME).listFiles().orEmpty()
            assertEquals(1, backups.size)
            assertTrue(backups[0].name.startsWith("slot_02.json.conflict-"))
            assertTrue(backups[0].readText().contains("B版本"))
        }
    }

    @Test
    fun syncWorksCleanlyWithNonMd5EtagServerByFallingBackToDownloadMd5() = runBlocking {
        MockWebDavServer(etagMode = MockWebDavServer.EtagMode.NON_MD5_MULTIPART).use { server ->
            val device = File(tempDir, "nonMd5").apply { mkdirs() }
            val saves = File(device, "saves").apply { mkdirs() }
            File(saves, "slot_03.json").writeText(saveJson(200_000L, "1003", "本地存档"))

            val client = WebDavDriveClient(server.baseUrl, server.expectedUsername, server.expectedPassword, baseBackoffMs = 1L, maxJitterMs = 0L)
            val engine = CloudSyncEngine(client, device, baselineFileName = CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME, expectedServerUrl = client.normalizedBaseUrl)

            val r1 = engine.syncAll()
            assertEquals(1, r1.uploaded)
            assertFalse(r1.hasErrors)

            // Second sync still detects identical content (via fallback download MD5) with zero uploads/conflicts.
            val r2 = engine.syncAll()
            assertEquals(0, r2.uploaded)
            assertEquals(0, r2.downloaded)
            assertTrue(r2.pendingConflicts.isEmpty())
        }
    }

    @Test
    fun providerSwitchIsolatesBaselinesPreservesDriveTokensAndResetsOnServerUrlChange() = runBlocking {
        val fakeDrive = object : DriveApi {
            val folders = linkedMapOf<String, DriveFile>()
            val files = linkedMapOf<String, Pair<DriveFile, ByteArray>>()
            var nextId = 1

            override suspend fun findOrCreateFolder(name: String, parentId: String?): DriveFile {
                folders.values.firstOrNull { f ->
                    f.name == name && (if (parentId == null) f.parents.isEmpty() else parentId in f.parents)
                }?.let { return it }
                val id = "gdrive_folder_${nextId++}"
                return DriveFile(id, name, DRIVE_FOLDER_MIME, parents = listOfNotNull(parentId)).also { folders[id] = it }
            }

            override suspend fun listChildren(folderId: String): List<DriveFile> =
                folders.values.filter { folderId in it.parents } + files.values.map { it.first }.filter { folderId in it.parents }

            override suspend fun downloadFile(fileId: String): ByteArray =
                files[fileId]?.second?.copyOf() ?: throw DriveFileNotFoundException(fileId)

            override suspend fun uploadFile(
                parentId: String,
                name: String,
                mimeType: String,
                content: ByteArray,
                existingFileId: String?,
                modifiedTimeMs: Long?,
            ): DriveFile {
                val id = existingFileId ?: "gdrive_file_${nextId++}"
                val meta = DriveFile(id, name, mimeType, md5Hex(content), modifiedTimeMs ?: 100L, content.size.toLong(), listOf(parentId))
                files[id] = meta to content.copyOf()
                return meta
            }

            override suspend fun deleteFile(fileId: String) {
                files.remove(fileId)
            }
        }

        MockWebDavServer(basePath = "/server1").use { server1 ->
            MockWebDavServer(basePath = "/server2").use { server2 ->
                val filesDir = File(tempDir, "appFiles").apply { mkdirs() }
                val saves = File(filesDir, "saves").apply { mkdirs() }
                val slot1Content = saveJson(300_000L, "1001", "珍贵存档")
                File(saves, "slot_01.json").writeText(slot1Content)

                val secrets = InMemorySyncSecretStore(
                    StoredOAuthCredentials(
                        clientId = "drive-client-id",
                        accessToken = "drive-access-tok",
                        refreshToken = "drive-refresh-tok",
                        expiresAtMs = 9_999_999_999_999L,
                        accountEmail = "user@example.com",
                        accountName = "Test User",
                    ),
                )
                val scope = CoroutineScope(SupervisorJob())
                try {
                    val manager = CloudSyncManager(
                        secretStore = secrets,
                        isAutoSyncEnabled = { true },
                        filesDir = filesDir,
                        scope = scope,
                        clock = SyncClock { 1_000_000L },
                        driveApiFactory = { fakeDrive },
                        webDavApiFactory = { url, user, pass ->
                            WebDavDriveClient(url, user, pass, baseBackoffMs = 1L, maxJitterMs = 0L)
                        },
                    )

                    // 1. Defaults to GOOGLE_DRIVE for backwards compatibility; sync writes sync_state.json.
                    assertEquals(SyncProvider.GOOGLE_DRIVE, manager.uiState.value.activeProvider)
                    val driveRes = manager.syncNow()
                    assertEquals(1, driveRes.uploaded)
                    assertTrue(File(filesDir, CloudSyncSchema.SYNC_STATE_FILE_NAME).isFile)
                    assertFalse(File(filesDir, CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME).exists())

                    // 2. Failed WebDAV connection (bad password) does NOT touch Drive tokens or leak secret.
                    manager.selectProvider(SyncProvider.WEBDAV)
                    val badSecret = "wrong-pw-xyz-789"
                    val failedOk = manager.connectWebDav(server1.baseUrl, server1.expectedUsername, badSecret)
                    assertFalse(failedOk)
                    assertFalse(manager.uiState.value.isWebDavConnected)
                    assertFalse(manager.uiState.value.lastError.orEmpty().contains(badSecret))
                    assertEquals("drive-refresh-tok", secrets.load().refreshToken)

                    // 3. Connect to empty WebDAV server1 -> uploads local saves safely, NEVER deletes them!
                    val ok1 = manager.connectWebDav(server1.baseUrl, server1.expectedUsername, server1.expectedPassword)
                    assertTrue(ok1)
                    assertTrue(manager.uiState.value.isWebDavConnected)
                    assertTrue(manager.uiState.value.hasWebDavPassword)
                    val wdRes1 = manager.syncNow()
                    assertFalse(wdRes1.hasErrors, "WebDAV sync errors: ${wdRes1.errors}")
                    assertEquals(1, wdRes1.uploaded)
                    assertEquals(0, wdRes1.deletedLocal)
                    assertTrue(File(saves, "slot_01.json").isFile)
                    assertEquals(slot1Content, server1.getDirectFile("WA2Port Sync/saves/slot_01.json")!!.bytes.toString(Charsets.UTF_8))
                    assertTrue(File(filesDir, CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME).isFile)
                    // Google Drive credentials and baseline are still 100% intact!
                    assertEquals("drive-refresh-tok", secrets.load().refreshToken)
                    assertTrue(File(filesDir, CloudSyncSchema.SYNC_STATE_FILE_NAME).isFile)

                    // 4. Switch WebDAV URL to empty server2 -> baseline resets and safely uploads local saves!
                    val ok2 = manager.connectWebDav(server2.baseUrl, server2.expectedUsername, server2.expectedPassword)
                    assertTrue(ok2)
                    val wdRes2 = manager.syncNow()
                    assertEquals(1, wdRes2.uploaded)
                    assertEquals(0, wdRes2.deletedLocal)
                    assertTrue(File(saves, "slot_01.json").isFile)
                    assertEquals(slot1Content, server2.getDirectFile("WA2Port Sync/saves/slot_01.json")!!.bytes.toString(Charsets.UTF_8))

                    // 5. Switch back to Google Drive -> still signed in and up to date!
                    manager.selectProvider(SyncProvider.GOOGLE_DRIVE)
                    assertTrue(manager.uiState.value.isSignedIn)
                    val driveRes2 = manager.syncNow()
                    assertEquals(0, driveRes2.uploaded)
                    assertEquals(0, driveRes2.downloaded)
                    assertFalse(driveRes2.hasErrors)

                    // 6. Sign out Google Drive -> clears Drive tokens & sync_state.json, keeps WebDAV intact!
                    manager.signOut()
                    assertFalse(secrets.load().isSignedIn)
                    assertFalse(File(filesDir, CloudSyncSchema.SYNC_STATE_FILE_NAME).exists())
                    assertTrue(secrets.load().webDav.isConfigured)
                    assertEquals(server2.expectedPassword, secrets.load().webDav.password)
                    assertTrue(File(filesDir, CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME).isFile)

                    // 7. Disconnect WebDAV -> clears WebDAV password & sync_state_webdav.json.
                    manager.selectProvider(SyncProvider.WEBDAV)
                    manager.disconnectWebDav()
                    assertFalse(manager.uiState.value.isWebDavConnected)
                    assertFalse(manager.uiState.value.hasWebDavPassword)
                    assertEquals("", secrets.load().webDav.password)
                    assertFalse(File(filesDir, CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME).exists())
                } finally {
                    scope.cancel()
                }
            }
        }
    }

    @Test
    fun switchingUsernameAtSameWebDavUrlResetsBaselineAndNeverDeletesLocalSaves() = runBlocking {
        MockWebDavServer(basePath = "/dav", expectedUsername = "alice", expectedPassword = "pw1").use { server ->
            val filesDir = File(tempDir, "sameUrlSwitch").apply { mkdirs() }
            val saves = File(filesDir, "saves").apply { mkdirs() }
            val slot1 = saveJson(400_000L, "1001", "Alice的存档")
            File(saves, "slot_01.json").writeText(slot1)

            val secrets = InMemorySyncSecretStore()
            val scope = CoroutineScope(SupervisorJob())
            try {
                val manager = CloudSyncManager(
                    secretStore = secrets,
                    isAutoSyncEnabled = { true },
                    filesDir = filesDir,
                    scope = scope,
                    clock = SyncClock { 1_000_000L },
                    webDavApiFactory = { url, user, pass ->
                        WebDavDriveClient(url, user, pass, baseBackoffMs = 1L, maxJitterMs = 0L)
                    },
                )

                assertTrue(manager.connectWebDav(server.baseUrl, "alice", "pw1"))
                val r1 = manager.syncNow()
                assertEquals(1, r1.uploaded)
                assertTrue(File(filesDir, CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME).isFile)

                // Security: passing password=null with a different username must NEVER reuse Alice's saved password!
                server.expectedUsername = "bob"
                server.expectedPassword = "pw1" // even if bob had same password, null password must NOT send pw1
                assertFalse(manager.connectWebDav(server.baseUrl, "bob", null))

                // Switch account at the EXACT same server URL (e.g. Nutstore alice -> bob with a different remote account).
                server.expectedUsername = "bob"
                server.expectedPassword = "pw2"
                // Bob's remote account already has system.json (not empty!) but does NOT have slot_01.json.
                synchronized(server) {
                    server.files.clear()
                }
                server.putDirectFile("WA2Port Sync/system.json", SystemData().toJson().toByteArray(Charsets.UTF_8))

                assertTrue(manager.connectWebDav(server.baseUrl, "bob", "pw2"))
                // Baseline must have been reset on username change!
                assertFalse(File(filesDir, CloudSyncSchema.WEBDAV_SYNC_STATE_FILE_NAME).exists())

                val r2 = manager.syncNow()
                assertEquals(0, r2.deletedLocal)
                assertEquals(1, r2.uploaded)
                assertTrue(File(saves, "slot_01.json").isFile)
                assertEquals(slot1, server.getDirectFile("WA2Port Sync/saves/slot_01.json")!!.bytes.toString(Charsets.UTF_8))
            } finally {
                scope.cancel()
            }
        }
    }
}
