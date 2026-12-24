package com.wa2port.android.sync

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.net.InetAddress
import java.net.ServerSocket
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * Pure-`ServerSocket` local HTTP RFC 4918 WebDAV server for JVM/Android unit tests
 * (zero `com.sun.*` dependencies, fully exercised over real TCP sockets by OkHttp).
 */
class MockWebDavServer(
    val basePath: String = "",
    var expectedUsername: String = "davuser",
    var expectedPassword: String = "davpass-secret-123",
    var namespacePrefix: String = "D",
    var hrefMode: HrefMode = HrefMode.PATH_ONLY,
    var etagMode: EtagMode = EtagMode.STRONG_MD5,
    var dateMode: DateMode = DateMode.RFC_1123,
) : Closeable {

    enum class HrefMode {
        PATH_ONLY,
        ABSOLUTE_URL,
        NO_TRAILING_SLASH_ON_SELF,
    }

    enum class EtagMode {
        STRONG_MD5,
        WEAK_UPPERCASE_MD5,
        NON_MD5_MULTIPART,
        METADATA_32HEX,
        NONE,
    }

    enum class DateMode {
        RFC_1123,
        ISO_8601,
    }

    data class RecordedRequest(
        val method: String,
        val rawPath: String,
        val userAgent: String?,
        val authorization: String?,
        val depth: String?,
        val contentType: String?,
    )

    data class MockResponse(
        val status: Int,
        val body: ByteArray = ByteArray(0),
        val contentType: String? = null,
        val extraHeaders: Map<String, String> = emptyMap(),
    )

    data class StoredObject(
        val bytes: ByteArray,
        val contentType: String,
        val modifiedAtMs: Long,
        val metadataTag: String? = null,
    )

    private val serverSocket = ServerSocket(0, 32, InetAddress.getLoopbackAddress())
    private val running = AtomicBoolean(true)
    private val normalizedBasePath = basePath.trim('/').let { if (it.isEmpty()) "" else "/$it" }

    val port: Int get() = serverSocket.localPort
    val baseUrl: String get() = "http://127.0.0.1:$port$normalizedBasePath"

    val collections = linkedSetOf("")
    val files = linkedMapOf<String, StoredObject>()
    val requests = CopyOnWriteArrayList<RecordedRequest>()
    private var metadataSeq = 0L

    @Volatile
    var forceStatus: Int? = null

    @Volatile
    var customHandler: ((RecordedRequest, ByteArray) -> MockResponse?)? = null

    private val acceptThread = thread(isDaemon = true, name = "mock-webdav-server") {
        while (running.get()) {
            val socket = runCatching { serverSocket.accept() }.getOrNull() ?: break
            thread(isDaemon = true, name = "mock-webdav-conn") {
                runCatching {
                    socket.use { client ->
                        client.soTimeout = 10_000
                        val input = BufferedInputStream(client.getInputStream())
                        val headerBytes = ByteArrayOutputStream()
                        var crlfCount = 0
                        while (true) {
                            val b = input.read()
                            if (b < 0) return@use
                            headerBytes.write(b)
                            crlfCount = when {
                                b == '\r'.code && (crlfCount == 0 || crlfCount == 2) -> crlfCount + 1
                                b == '\n'.code && (crlfCount == 1 || crlfCount == 3) -> crlfCount + 1
                                else -> if (b == '\r'.code) 1 else 0
                            }
                            if (crlfCount == 4) break
                        }
                        val headerText = headerBytes.toString(Charsets.ISO_8859_1.name())
                        val lines = headerText.split("\r\n").filter { it.isNotEmpty() }
                        val requestParts = lines.firstOrNull()?.split(' ').orEmpty()
                        val method = requestParts.getOrNull(0) ?: "GET"
                        val rawTarget = requestParts.getOrNull(1) ?: "/"
                        val rawPath = rawTarget.substringBefore('?')

                        val headers = LinkedHashMap<String, String>()
                        for (line in lines.drop(1)) {
                            val idx = line.indexOf(':')
                            if (idx > 0) {
                                headers[line.substring(0, idx).trim().lowercase(Locale.ROOT)] =
                                    line.substring(idx + 1).trim()
                            }
                        }

                        val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
                        val reqBody = if (contentLength > 0) {
                            val buf = ByteArray(contentLength)
                            var offset = 0
                            while (offset < contentLength) {
                                val n = input.read(buf, offset, contentLength - offset)
                                if (n <= 0) break
                                offset += n
                            }
                            if (offset == contentLength) buf else buf.copyOf(offset)
                        } else if (headers["transfer-encoding"]?.contains("chunked", ignoreCase = true) == true) {
                            readChunkedBody(input)
                        } else {
                            ByteArray(0)
                        }

                        val recorded = RecordedRequest(
                            method = method,
                            rawPath = rawPath,
                            userAgent = headers["user-agent"],
                            authorization = headers["authorization"],
                            depth = headers["depth"],
                            contentType = headers["content-type"],
                        )
                        val resp = handle(recorded, reqBody)
                        writeHttpResponse(client.getOutputStream(), resp)
                    }
                }
            }
        }
    }

    @Synchronized
    fun putDirectFile(
        relPath: String,
        content: ByteArray,
        modifiedAtMs: Long = 1_700_000_000_000L,
        contentType: String = JSON_MIME,
    ) {
        val clean = relPath.trim('/')
        val parts = clean.split('/')
        var cur = ""
        for (i in 0 until parts.size - 1) {
            cur = if (cur.isEmpty()) parts[i] else "$cur/${parts[i]}"
            collections.add(cur)
        }
        files[clean] = StoredObject(
            bytes = content.copyOf(),
            contentType = contentType,
            modifiedAtMs = modifiedAtMs,
            metadataTag = md5Hex("meta|$clean|${++metadataSeq}".toByteArray(Charsets.UTF_8)),
        )
    }

    @Synchronized
    fun deleteDirectFile(relPath: String) {
        files.remove(relPath.trim('/'))
    }

    @Synchronized
    fun getDirectFile(relPath: String): StoredObject? = files[relPath.trim('/')]

    private fun handle(req: RecordedRequest, reqBody: ByteArray): MockResponse {
        requests += req

        customHandler?.invoke(req, reqBody)?.let { return it }

        forceStatus?.let { forced ->
            return MockResponse(forced, "Forced HTTP $forced".toByteArray(Charsets.UTF_8), "text/plain")
        }

        val expectedAuth = "Basic " + Base64.getEncoder()
            .encodeToString("$expectedUsername:$expectedPassword".toByteArray(Charsets.UTF_8))
        if (req.authorization != expectedAuth) {
            return MockResponse(
                status = 401,
                body = "Unauthorized".toByteArray(Charsets.UTF_8),
                contentType = "text/plain",
                extraHeaders = mapOf("WWW-Authenticate" to """Basic realm="WA2PortTest""""),
            )
        }

        val relPath = extractRelPath(req.rawPath)
            ?: return MockResponse(404, "Outside base path".toByteArray(Charsets.UTF_8), "text/plain")

        return when (req.method.uppercase(Locale.ROOT)) {
            "PROPFIND" -> handlePropfind(req, relPath)
            "MKCOL" -> handleMkcol(relPath)
            "GET" -> handleGet(relPath)
            "PUT" -> handlePut(req, relPath, reqBody)
            "DELETE" -> handleDelete(relPath)
            else -> MockResponse(405, "Method Not Allowed".toByteArray(Charsets.UTF_8), "text/plain")
        }
    }

    private fun extractRelPath(rawPath: String): String? {
        val decodedSegments = rawPath.split('/').filter { it.isNotEmpty() }.map { WebDavDriveClient.percentDecode(it) }
        val baseSegments = normalizedBasePath.split('/').filter { it.isNotEmpty() }
        if (decodedSegments.size < baseSegments.size) return null
        for (i in baseSegments.indices) {
            if (decodedSegments[i] != baseSegments[i]) return null
        }
        return decodedSegments.drop(baseSegments.size).joinToString("/")
    }

    @Synchronized
    private fun handlePropfind(req: RecordedRequest, relPath: String): MockResponse {
        val depth = req.depth?.trim() ?: "1"
        val isCollection = relPath in collections
        val fileObj = files[relPath]
        if (!isCollection && fileObj == null) {
            return MockResponse(404, "Not Found".toByteArray(Charsets.UTF_8), "text/plain")
        }

        val pfx = if (namespacePrefix.isEmpty()) "" else "$namespacePrefix:"
        val nsAttr = if (namespacePrefix.isEmpty()) """xmlns="DAV:"""" else """xmlns:$namespacePrefix="DAV:""""

        val xml = StringBuilder()
        xml.append("""<?xml version="1.0" encoding="utf-8"?>""")
        xml.append("""<${pfx}multistatus $nsAttr>""")

        fun formatHref(path: String, isDir: Boolean, isSelf: Boolean): String {
            val encodedRel = WebDavDriveClient.encodeRelativePath(path)
            val fullPath = buildString {
                if (normalizedBasePath.isNotEmpty()) append(normalizedBasePath)
                if (encodedRel.isNotEmpty()) append('/').append(encodedRel)
                if (isEmpty()) append('/')
                if (isDir && !endsWith('/') && !(isSelf && hrefMode == HrefMode.NO_TRAILING_SLASH_ON_SELF)) {
                    append('/')
                }
            }
            return if (hrefMode == HrefMode.ABSOLUTE_URL) {
                "http://127.0.0.1:$port$fullPath"
            } else {
                fullPath
            }
        }

        fun appendCollectionResponse(path: String, isSelf: Boolean) {
            xml.append("""<${pfx}response>""")
            xml.append("""<${pfx}href>${xmlEscape(formatHref(path, isDir = true, isSelf = isSelf))}</${pfx}href>""")
            xml.append("""<${pfx}propstat><${pfx}prop>""")
            xml.append("""<${pfx}resourcetype><${pfx}collection/></${pfx}resourcetype>""")
            xml.append("""<${pfx}getlastmodified>${formatDate(1_700_000_000_000L)}</${pfx}getlastmodified>""")
            xml.append("""</${pfx}prop><${pfx}status>HTTP/1.1 200 OK</${pfx}status></${pfx}propstat>""")
            xml.append("""</${pfx}response>""")
        }

        fun appendFileResponse(path: String, obj: StoredObject) {
            val etag = formatEtag(obj)
            xml.append("""<${pfx}response>""")
            xml.append("""<${pfx}href>${xmlEscape(formatHref(path, isDir = false, isSelf = false))}</${pfx}href>""")
            xml.append("""<${pfx}propstat><${pfx}prop>""")
            xml.append("""<${pfx}resourcetype/>""")
            xml.append("""<${pfx}getcontentlength>${obj.bytes.size}</${pfx}getcontentlength>""")
            xml.append("""<${pfx}getlastmodified>${formatDate(obj.modifiedAtMs)}</${pfx}getlastmodified>""")
            xml.append("""<${pfx}getcontenttype>${xmlEscape(obj.contentType)}</${pfx}getcontenttype>""")
            if (etag != null) {
                xml.append("""<${pfx}getetag>${xmlEscape(etag)}</${pfx}getetag>""")
            }
            xml.append("""</${pfx}prop><${pfx}status>HTTP/1.1 200 OK</${pfx}status></${pfx}propstat>""")
            // Add a 404 propstat (just like Apache/Nextcloud do) to verify 404 propstats are ignored.
            xml.append("""<${pfx}propstat><${pfx}prop><${pfx}getetag>invalid-404-prop</${pfx}getetag></${pfx}prop>""")
            xml.append("""<${pfx}status>HTTP/1.1 404 Not Found</${pfx}status></${pfx}propstat>""")
            xml.append("""</${pfx}response>""")
        }

        if (isCollection) {
            appendCollectionResponse(relPath, isSelf = true)
            if (depth != "0") {
                val prefix = if (relPath.isEmpty()) "" else "$relPath/"
                for (col in collections) {
                    if (col == relPath || !col.startsWith(prefix)) continue
                    val rem = col.removePrefix(prefix)
                    if (rem.isNotEmpty() && '/' !in rem) {
                        appendCollectionResponse(col, isSelf = false)
                    }
                }
                for ((path, obj) in files) {
                    if (!path.startsWith(prefix)) continue
                    val rem = path.removePrefix(prefix)
                    if (rem.isNotEmpty() && '/' !in rem) {
                        appendFileResponse(path, obj)
                    }
                }
            }
        } else {
            appendFileResponse(relPath, fileObj!!)
        }

        xml.append("""</${pfx}multistatus>""")
        return MockResponse(207, xml.toString().toByteArray(Charsets.UTF_8), "application/xml; charset=utf-8")
    }

    @Synchronized
    private fun handleMkcol(relPath: String): MockResponse {
        if (relPath.isEmpty() || relPath in collections || relPath in files) {
            return MockResponse(405, "Already Exists".toByteArray(Charsets.UTF_8), "text/plain")
        }
        val parent = if ('/' in relPath) relPath.substringBeforeLast('/') else ""
        if (parent !in collections) {
            return MockResponse(409, "Parent Missing".toByteArray(Charsets.UTF_8), "text/plain")
        }
        collections.add(relPath)
        return MockResponse(201)
    }

    @Synchronized
    private fun handleGet(relPath: String): MockResponse {
        val obj = files[relPath] ?: return MockResponse(404, "Not Found".toByteArray(Charsets.UTF_8), "text/plain")
        val hdrs = linkedMapOf<String, String>()
        formatEtag(obj)?.let { hdrs["ETag"] = it }
        hdrs["Last-Modified"] = formatRfc1123(obj.modifiedAtMs)
        return MockResponse(200, obj.bytes, obj.contentType, hdrs)
    }

    @Synchronized
    private fun handlePut(req: RecordedRequest, relPath: String, body: ByteArray): MockResponse {
        val parent = if ('/' in relPath) relPath.substringBeforeLast('/') else ""
        if (parent !in collections) {
            return MockResponse(409, "Parent Missing".toByteArray(Charsets.UTF_8), "text/plain")
        }
        val existed = relPath in files
        val contentType = req.contentType ?: "application/octet-stream"
        val nowMs = System.currentTimeMillis()
        val stored = StoredObject(
            bytes = body.copyOf(),
            contentType = contentType,
            modifiedAtMs = nowMs,
            metadataTag = md5Hex("meta|$relPath|${++metadataSeq}".toByteArray(Charsets.UTF_8)),
        )
        files[relPath] = stored
        val hdrs = linkedMapOf<String, String>()
        formatEtag(stored)?.let { hdrs["ETag"] = it }
        hdrs["Last-Modified"] = formatRfc1123(nowMs)
        return MockResponse(if (existed) 204 else 201, extraHeaders = hdrs)
    }

    @Synchronized
    private fun handleDelete(relPath: String): MockResponse {
        val removedFile = files.remove(relPath) != null
        val removedCol = if (relPath.isNotEmpty()) collections.remove(relPath) else false
        return if (removedFile || removedCol) MockResponse(204) else MockResponse(404, "Not Found".toByteArray(Charsets.UTF_8), "text/plain")
    }

    private fun formatEtag(obj: StoredObject): String? = when (etagMode) {
        EtagMode.STRONG_MD5 -> "\"${md5Hex(obj.bytes)}\""
        EtagMode.WEAK_UPPERCASE_MD5 -> "W/\"${md5Hex(obj.bytes).uppercase(Locale.ROOT)}\""
        EtagMode.NON_MD5_MULTIPART -> "\"${md5Hex(obj.bytes).take(16)}-2\""
        EtagMode.METADATA_32HEX -> "\"${obj.metadataTag ?: md5Hex("meta|fallback".toByteArray())}\""
        EtagMode.NONE -> null
    }

    private fun formatDate(epochMs: Long): String = when (dateMode) {
        DateMode.RFC_1123 -> formatRfc1123(epochMs)
        DateMode.ISO_8601 -> Instant.ofEpochMilli(epochMs).toString()
    }

    private fun formatRfc1123(epochMs: Long): String =
        DateTimeFormatter.RFC_1123_DATE_TIME.format(Instant.ofEpochMilli(epochMs).atOffset(ZoneOffset.UTC))

    private fun xmlEscape(s: String): String = s
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("\"", "&quot;")

    private fun readChunkedBody(input: BufferedInputStream): ByteArray {
        val out = ByteArrayOutputStream()
        while (true) {
            val line = readCrlfLine(input) ?: break
            val size = line.substringBefore(';').trim().toIntOrNull(16) ?: break
            if (size == 0) {
                readCrlfLine(input)
                break
            }
            val buf = ByteArray(size)
            var off = 0
            while (off < size) {
                val n = input.read(buf, off, size - off)
                if (n <= 0) break
                off += n
            }
            out.write(buf, 0, off)
            readCrlfLine(input)
        }
        return out.toByteArray()
    }

    private fun readCrlfLine(input: BufferedInputStream): String? {
        val out = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0) return if (out.size() == 0) null else out.toString(Charsets.ISO_8859_1.name())
            if (b == '\r'.code) {
                val next = input.read()
                if (next == '\n'.code || next < 0) break
                out.write(b)
                out.write(next)
            } else {
                out.write(b)
            }
        }
        return out.toString(Charsets.ISO_8859_1.name())
    }

    private fun writeHttpResponse(out: java.io.OutputStream, resp: MockResponse) {
        val reason = when (resp.status) {
            200 -> "OK"
            201 -> "Created"
            204 -> "No Content"
            207 -> "Multi-Status"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            405 -> "Method Not Allowed"
            409 -> "Conflict"
            503 -> "Service Unavailable"
            else -> "Status"
        }
        val sb = StringBuilder()
        sb.append("HTTP/1.1 ${resp.status} $reason\r\n")
        resp.contentType?.let { sb.append("Content-Type: $it\r\n") }
        for ((k, v) in resp.extraHeaders) {
            sb.append("$k: $v\r\n")
        }
        if (resp.status != 204) {
            sb.append("Content-Length: ${resp.body.size}\r\n")
        }
        sb.append("Connection: close\r\n\r\n")
        out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
        if (resp.status != 204 && resp.body.isNotEmpty()) {
            out.write(resp.body)
        }
        out.flush()
    }

    override fun close() {
        running.set(false)
        runCatching { serverSocket.close() }
        runCatching { acceptThread.join(1_000L) }
    }
}
