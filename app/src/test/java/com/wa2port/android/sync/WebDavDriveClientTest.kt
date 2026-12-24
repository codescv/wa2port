package com.wa2port.android.sync

import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger

class WebDavDriveClientTest {

    @Test
    fun testConnectionSendsPropfindDepth0UserAgentAndBasicAuthAndStripsTrailingSlashes() = runBlocking {
        MockWebDavServer(basePath = "/dav").use { server ->
            val client = WebDavDriveClient(
                baseUrl = "${server.baseUrl}///",
                username = server.expectedUsername,
                password = server.expectedPassword,
                baseBackoffMs = 1L,
                maxJitterMs = 0L,
            )
            assertEquals(server.baseUrl, client.normalizedBaseUrl)

            client.testConnection()

            val req = server.requests.single()
            assertEquals("PROPFIND", req.method)
            assertEquals("/dav/", req.rawPath)
            assertEquals("0", req.depth)
            assertEquals("WA2Port-WebDAV/1.0", req.userAgent)
            val expectedAuth = "Basic " + Base64.getEncoder()
                .encodeToString("${server.expectedUsername}:${server.expectedPassword}".toByteArray(Charsets.UTF_8))
            assertEquals(expectedAuth, req.authorization)
        }
    }

    @Test
    fun authFailures401And403ThrowClearDriveApiExceptionWithoutLeakingCredentials() = runBlocking {
        MockWebDavServer().use { server ->
            val secretPassword = "super-secret-password-999"
            val badClient = WebDavDriveClient(
                baseUrl = server.baseUrl,
                username = "wrong-user",
                password = secretPassword,
                baseBackoffMs = 1L,
                maxJitterMs = 0L,
            )

            val ex401 = assertThrows(DriveApiException::class.java) {
                runBlocking { badClient.testConnection() }
            }
            assertEquals(401, ex401.status)
            assertFalse(ex401.message.orEmpty().contains(secretPassword))
            assertFalse(ex401.message.orEmpty().contains("wrong-user"))

            server.forceStatus = 403
            val ex403 = assertThrows(DriveApiException::class.java) {
                runBlocking { badClient.testConnection() }
            }
            assertEquals(403, ex403.status)
            assertFalse(ex403.message.orEmpty().contains(secretPassword))
        }
    }

    @Test
    fun findOrCreateFolderHandles201And405And409RecursiveParentCreationAndEncoding() = runBlocking {
        MockWebDavServer(basePath = "/r2").use { server ->
            val client = WebDavDriveClient(
                baseUrl = server.baseUrl,
                username = server.expectedUsername,
                password = server.expectedPassword,
                baseBackoffMs = 1L,
                maxJitterMs = 0L,
            )

            // Directly creating nested "WA2Port Sync/saves" before "WA2Port Sync" exists triggers 409 -> recursive parent MKCOL -> retry!
            val savesFolder = client.findOrCreateFolder("saves", parentId = "WA2Port Sync")
            assertEquals("WA2Port Sync/saves", savesFolder.id)
            assertEquals("saves", savesFolder.name)
            assertEquals(DRIVE_FOLDER_MIME, savesFolder.mimeType)
            assertEquals(listOf("WA2Port Sync"), savesFolder.parents)
            assertTrue("WA2Port Sync" in server.collections)
            assertTrue("WA2Port Sync/saves" in server.collections)

            val mkcolPaths = server.requests.filter { it.method == "MKCOL" }.map { it.rawPath }
            assertEquals(
                listOf("/r2/WA2Port%20Sync/saves/", "/r2/WA2Port%20Sync/", "/r2/WA2Port%20Sync/saves/"),
                mkcolPaths,
            )

            // Second call gets 405 Method Not Allowed and succeeds idempotently.
            val again = client.findOrCreateFolder("WA2Port Sync", parentId = null)
            assertEquals("WA2Port Sync", again.id)
            assertEquals(emptyList<String>(), again.parents)
        }
    }

    @Test
    fun listChildrenParsesAllXmlNamespacesHrefStylesDatesAndEtags() = runBlocking {
        val prefixes = listOf("D", "d", "", "davns")
        val hrefModes = MockWebDavServer.HrefMode.entries
        val dateModes = MockWebDavServer.DateMode.entries

        for (pfx in prefixes) {
            for (hrefMode in hrefModes) {
                for (dateMode in dateModes) {
                    MockWebDavServer(
                        basePath = "/dav",
                        namespacePrefix = pfx,
                        hrefMode = hrefMode,
                        etagMode = MockWebDavServer.EtagMode.WEAK_UPPERCASE_MD5,
                        dateMode = dateMode,
                    ).use { server ->
                        val payload = """{"version":1,"scene":"1001"}""".toByteArray(Charsets.UTF_8)
                        server.putDirectFile("WA2Port Sync/system.json", payload, modifiedAtMs = 1_700_000_000_000L)
                        server.putDirectFile("WA2Port Sync/saves/slot_01.json", payload, modifiedAtMs = 1_700_000_010_000L)
                        // Also test filename with space and literal '+' to ensure '+' isn't mangled into space.
                        server.putDirectFile("WA2Port Sync/a+b c.json", payload, modifiedAtMs = 1_700_000_020_000L)

                        val client = WebDavDriveClient(
                            baseUrl = server.baseUrl,
                            username = server.expectedUsername,
                            password = server.expectedPassword,
                            baseBackoffMs = 1L,
                            maxJitterMs = 0L,
                        )
                        val children = client.listChildren("WA2Port Sync")
                        val byName = children.associateBy { it.name }

                        assertEquals(
                            setOf("saves", "system.json", "a+b c.json"),
                            byName.keys,
                            "Failed for prefix='$pfx', hrefMode=$hrefMode, dateMode=$dateMode",
                        )

                        val savesDir = byName.getValue("saves")
                        assertTrue(savesDir.isFolder)
                        assertEquals("WA2Port Sync/saves", savesDir.id)
                        assertEquals(DRIVE_FOLDER_MIME, savesDir.mimeType)

                        val sys = byName.getValue("system.json")
                        assertFalse(sys.isFolder)
                        assertEquals("WA2Port Sync/system.json", sys.id)
                        assertEquals(payload.size.toLong(), sys.size)
                        assertEquals(1_700_000_000_000L, sys.modifiedTimeMs)
                        assertEquals(md5Hex(payload), sys.md5Checksum)

                        val plusFile = byName.getValue("a+b c.json")
                        assertEquals("WA2Port Sync/a+b c.json", plusFile.id)
                    }
                }
            }
        }
    }

    @Test
    fun listChildrenReturnsEmptyOn404AndNullMd5OnNonMd5Etag() = runBlocking {
        MockWebDavServer(etagMode = MockWebDavServer.EtagMode.NON_MD5_MULTIPART).use { server ->
            val client = WebDavDriveClient(
                baseUrl = server.baseUrl,
                username = server.expectedUsername,
                password = server.expectedPassword,
                baseBackoffMs = 1L,
                maxJitterMs = 0L,
            )

            assertEquals(emptyList<DriveFile>(), client.listChildren("WA2Port Sync"))

            server.putDirectFile("WA2Port Sync/system.json", """{"ok":true}""".toByteArray())
            val items = client.listChildren("WA2Port Sync")
            assertEquals(1, items.size)
            assertNull(items[0].md5Checksum)
        }
    }

    @Test
    fun parseMultiStatusRejectsXxeAndDtdPayloads() {
        val xxeXml = """
            <?xml version="1.0" encoding="utf-8"?>
            <!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
            <D:multistatus xmlns:D="DAV:">
              <D:response>
                <D:href>/WA2Port%20Sync/&xxe;</D:href>
              </D:response>
            </D:multistatus>
        """.trimIndent().toByteArray(Charsets.UTF_8)

        assertThrows(IOException::class.java) {
            WebDavDriveClient.parseMultiStatus(xxeXml, baseUrlPath = "", folderId = "WA2Port Sync")
        }
    }

    @Test
    fun uploadDownloadAndDeleteHandleMd5FallbackAnd404Idempotency() = runBlocking {
        MockWebDavServer(etagMode = MockWebDavServer.EtagMode.NON_MD5_MULTIPART).use { server ->
            val client = WebDavDriveClient(
                baseUrl = server.baseUrl,
                username = server.expectedUsername,
                password = server.expectedPassword,
                clock = SyncClock { 1_750_000_000_000L },
                baseBackoffMs = 1L,
                maxJitterMs = 0L,
            )

            val folder = client.findOrCreateFolder("saves", parentId = "WA2Port Sync")
            val content = """{"version":1,"timestamp":123456,"scene":"1001"}""".toByteArray(Charsets.UTF_8)
            val uploaded = client.uploadFile(
                parentId = folder.id,
                name = "slot_01.json",
                mimeType = JSON_MIME,
                content = content,
                existingFileId = null,
                modifiedTimeMs = 123_456L,
            )
            assertEquals("WA2Port Sync/saves/slot_01.json", uploaded.id)
            assertEquals("slot_01.json", uploaded.name)
            // Even when server ETag is non-MD5, uploadFile must fall back to computed MD5 of content
            // while preserving the server's actual ETag token in remoteEtag for fast unchanged checks!
            assertEquals(md5Hex(content), uploaded.md5Checksum)
            assertEquals("${md5Hex(content).take(16)}-2", uploaded.remoteEtag)
            assertTrue(uploaded.modifiedTimeMs > 0L)

            val downloaded = client.downloadFile(uploaded.id)
            assertArrayEquals(content, downloaded)

            // Delete existing file -> 204 OK; delete missing file -> 404 treated as success.
            client.deleteFile(uploaded.id)
            client.deleteFile(uploaded.id)

            assertThrows(DriveFileNotFoundException::class.java) {
                runBlocking { client.downloadFile(uploaded.id) }
            }
        }
    }

    @Test
    fun transient503RetriesAndSucceeds() = runBlocking {
        MockWebDavServer().use { server ->
            val attempts = AtomicInteger(0)
            server.customHandler = { _, _ ->
                if (attempts.incrementAndGet() <= 2) {
                    MockWebDavServer.MockResponse(503, "Busy".toByteArray(), "text/plain")
                } else {
                    null
                }
            }
            val client = WebDavDriveClient(
                baseUrl = server.baseUrl,
                username = server.expectedUsername,
                password = server.expectedPassword,
                baseBackoffMs = 1L,
                maxJitterMs = 0L,
            )
            client.testConnection()
            assertEquals(3, attempts.get())
        }
    }

    @Test
    fun redactSecretsMasksBasicAuthPasswordAndUrlUserinfo() {
        val redacted = redactSecrets(
            "Failed: Authorization: Basic dXNlcjpwYXNz password=mySecret123 https://alice:hunter2@dav.example.com/path",
        )
        assertFalse(redacted.contains("dXNlcjpwYXNz"))
        assertFalse(redacted.contains("mySecret123"))
        assertFalse(redacted.contains("hunter2"))
        assertTrue(redacted.contains("<redacted>"))
    }

    @Test
    fun parseMd5FromEtagHandlesStrongWeakUppercaseAndNonMd5() {
        val hex = "0123456789abcdef0123456789abcdef"
        assertEquals(hex, WebDavDriveClient.parseMd5FromEtag("\"$hex\""))
        assertEquals(hex, WebDavDriveClient.parseMd5FromEtag("W/\"${hex.uppercase()}\""))
        assertEquals(hex, WebDavDriveClient.parseMd5FromEtag("w/\"$hex\""))
        assertEquals(hex, WebDavDriveClient.parseMd5FromEtag(hex))
        assertNull(WebDavDriveClient.parseMd5FromEtag("\"$hex-2\""))
        assertNull(WebDavDriveClient.parseMd5FromEtag("\"short\""))
        assertNull(WebDavDriveClient.parseMd5FromEtag(null))
        assertNotNull(WebDavDriveClient.parseWebDavTimestampMs("Wed, 21 Oct 2015 07:28:00 GMT"))
        assertEquals("😀+a b", WebDavDriveClient.percentDecode("😀+a%20b"))
    }
}
