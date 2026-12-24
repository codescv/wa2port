package com.wa2port.android.sync

import com.wa2port.core.i18n.Wa2I18n
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.w3c.dom.Element
import org.w3c.dom.Node
import org.xml.sax.InputSource
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.SocketTimeoutException
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ThreadLocalRandom
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import javax.xml.parsers.DocumentBuilderFactory
import javax.xml.parsers.ParserConfigurationException

/** Extended [DriveApi] for WebDAV backends adding an explicit connection / credential probe. */
interface WebDavApi : DriveApi {
    suspend fun testConnection()

    /**
     * Learned server ETag-vs-MD5 trust state (`true` = 32-hex ETags match content MD5,
     * `false` = 32-hex metadata ETags, `null` = unknown). Persisted across restarts in
     * `sync_state_webdav.json` (matching iOS `WebDavETagMd5Trust`).
     */
    var etagMatchesContentMd5State: Boolean?
        get() = null
        set(_) {}
}

/**
 * RFC 4918 WebDAV adapter implementing [DriveApi] (and [WebDavApi]) over OkHttp.
 *
 * Uses relative paths under the configured WebDAV base URL as [DriveFile.id] (e.g.
 * `WA2Port Sync`, `WA2Port Sync/saves`, `WA2Port Sync/system.json`, `WA2Port Sync/saves/slot_01.json`)
 * so [CloudSyncEngine] operates identically across Google Drive and WebDAV servers (Nextcloud,
 * Nutstore, Cloudflare R2 WebDAV workers, Nginx/Apache DAV, etc.).
 */
class WebDavDriveClient(
    baseUrl: String,
    private val username: String,
    private val password: String,
    private val httpClient: OkHttpClient = defaultHttpClient(),
    private val clock: SyncClock = SyncClock.SYSTEM,
    private val baseBackoffMs: Long = 500L,
    private val maxJitterMs: Long = 250L,
) : WebDavApi {

    companion object {
        const val USER_AGENT = "WA2Port-WebDAV/1.0"
        const val MAX_ATTEMPTS = 4
        private const val MAX_MKCOL_DEPTH = 16
        private const val FEATURE_DISALLOW_DOCTYPE_DECL =
            "http://apache.org/xml/features/disallow-doctype-decl"
        private const val FEATURE_EXTERNAL_GENERAL_ENTITIES =
            "http://xml.org/sax/features/external-general-entities"
        private const val FEATURE_EXTERNAL_PARAMETER_ENTITIES =
            "http://xml.org/sax/features/external-parameter-entities"
        private const val FEATURE_LOAD_EXTERNAL_DTD =
            "http://apache.org/xml/features/nonvalidating/load-external-dtd"

        private val XML_MEDIA_TYPE = "application/xml; charset=utf-8".toMediaType()
        private val MD5_HEX_REGEX = Regex("^[0-9a-fA-F]{32}$")
        private val DOCTYPE_OR_ENTITY_REGEX = Regex("(?i)<!\\s*(DOCTYPE|ENTITY)\\b")
        private val RETRYABLE_STATUSES = setOf(429, 500, 502, 503, 504)
        private val MKCOL_OK_STATUSES = setOf(200, 201, 204, 405)
        private val DELETE_OK_STATUSES = setOf(200, 202, 204, 404)
        private val LOCAL_CLEARTEXT_HOSTS = setOf("localhost", "127.0.0.1", "10.0.2.2")

        private val PROPFIND_TEST_BODY = (
            """<?xml version="1.0" encoding="utf-8"?>""" +
                """<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"""
            ).toByteArray(Charsets.UTF_8)

        private val PROPFIND_LIST_BODY = (
            """<?xml version="1.0" encoding="utf-8"?>""" +
                """<d:propfind xmlns:d="DAV:"><d:prop>""" +
                """<d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/><d:getcontenttype/>""" +
                """</d:prop></d:propfind>"""
            ).toByteArray(Charsets.UTF_8)

        private val FALLBACK_DATE_FORMATTERS = listOf(
            DateTimeFormatter.RFC_1123_DATE_TIME,
            DateTimeFormatter.ofPattern("EEE, dd MMM yyyy HH:mm:ss z", Locale.US),
            DateTimeFormatter.ofPattern("EEE, d MMM yyyy HH:mm:ss z", Locale.US),
            DateTimeFormatter.ofPattern("EEE, dd MMM yyyy HH:mm:ss Z", Locale.US),
            DateTimeFormatter.ofPattern("EEEE, dd-MMM-yy HH:mm:ss z", Locale.US),
        )

        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()

        fun normalizeBaseUrl(raw: String): String = raw.trim().trimEnd('/')

        fun isValidBaseUrl(raw: String): Boolean {
            val normalized = normalizeBaseUrl(raw)
            if (normalized.isEmpty() || normalized.any { it.isWhitespace() }) return false
            val lower = normalized.lowercase(Locale.ROOT)
            if (!lower.startsWith("https://") && !lower.startsWith("http://")) return false
            val parsed = normalized.toHttpUrlOrNull() ?: return false
            return parsed.host.isNotBlank()
        }

        fun isCleartextDisallowed(raw: String): Boolean {
            val normalized = normalizeBaseUrl(raw)
            if (!normalized.lowercase(Locale.ROOT).startsWith("http://")) return false
            val host = normalized.toHttpUrlOrNull()?.host?.lowercase(Locale.ROOT) ?: return true
            return host !in LOCAL_CLEARTEXT_HOSTS
        }

        /** RFC 3986 path-segment percent encoding (UTF-8 bytes; spaces -> `%20`). */
        internal fun encodePathSegment(segment: String): String {
            val bytes = segment.toByteArray(Charsets.UTF_8)
            val sb = StringBuilder(bytes.size)
            for (b in bytes) {
                val u = b.toInt() and 0xFF
                val isUnreserved = (u in 'A'.code..'Z'.code) ||
                    (u in 'a'.code..'z'.code) ||
                    (u in '0'.code..'9'.code) ||
                    u == '-'.code || u == '.'.code || u == '_'.code || u == '~'.code
                if (isUnreserved) {
                    sb.append(u.toChar())
                } else {
                    sb.append('%')
                    sb.append(HEX_DIGITS[u ushr 4])
                    sb.append(HEX_DIGITS[u and 0x0F])
                }
            }
            return sb.toString()
        }

        /** Encodes each non-empty segment of a relative path (`WA2Port Sync/saves` -> `WA2Port%20Sync/saves`). */
        internal fun encodeRelativePath(relPath: String): String =
            relPath.split('/')
                .filter { it.isNotEmpty() }
                .joinToString("/") { encodePathSegment(it) }

        /** Percent-decodes UTF-8 `%XX` sequences without altering literal `+` or corrupting surrogate pairs. */
        internal fun percentDecode(raw: String): String {
            val out = ByteArrayOutputStream(raw.length)
            var i = 0
            while (i < raw.length) {
                val c = raw[i]
                if (c == '%' && i + 2 < raw.length) {
                    val hi = hexVal(raw[i + 1])
                    val lo = hexVal(raw[i + 2])
                    if (hi >= 0 && lo >= 0) {
                        out.write((hi shl 4) or lo)
                        i += 3
                        continue
                    }
                }
                val start = i
                i++
                while (i < raw.length && raw[i] != '%') {
                    i++
                }
                out.write(raw.substring(start, i).toByteArray(Charsets.UTF_8))
            }
            return out.toString(Charsets.UTF_8.name())
        }

        /**
         * Normalizes a raw HTTP/WebDAV ETag into a stable opaque token (trimming whitespace,
         * weak `W/` prefix, and surrounding quotes). Returns `null` when absent/empty.
         */
        internal fun normalizeEtagToken(rawEtag: String?): String? {
            if (rawEtag.isNullOrBlank()) return null
            var cleaned = rawEtag.trim()
            if (cleaned.startsWith("W/", ignoreCase = true)) {
                cleaned = cleaned.substring(2).trim()
            }
            if (cleaned.length >= 2 && cleaned.startsWith("\"") && cleaned.endsWith("\"")) {
                cleaned = cleaned.substring(1, cleaned.length - 1).trim()
            }
            return cleaned.takeIf { it.isNotEmpty() }
        }

        /**
         * Extracts a lowercase 32-hex MD5 from a WebDAV/HTTP ETag (`"abc..."` or `W/"abc..."`).
         * Returns `null` if the ETag is absent or not a 32-hex MD5 string (e.g. multipart/custom ETags).
         */
        internal fun parseMd5FromEtag(rawEtag: String?): String? {
            val cleaned = normalizeEtagToken(rawEtag) ?: return null
            return if (MD5_HEX_REGEX.matches(cleaned)) cleaned.lowercase(Locale.ROOT) else null
        }

        /** Parses RFC 1123 (`getlastmodified` / `Last-Modified`) or ISO-8601 timestamps into epoch millis. */
        internal fun parseWebDavTimestampMs(raw: String?): Long {
            if (raw.isNullOrBlank()) return 0L
            val trimmed = raw.trim()
            for (fmt in FALLBACK_DATE_FORMATTERS) {
                runCatching {
                    return ZonedDateTime.parse(trimmed, fmt).toInstant().toEpochMilli()
                }
            }
            val rfc3339 = parseRfc3339Ms(trimmed)
            if (rfc3339 > 0L) return rfc3339
            runCatching {
                return LocalDateTime.parse(trimmed, DateTimeFormatter.ISO_LOCAL_DATE_TIME)
                    .toInstant(ZoneOffset.UTC)
                    .toEpochMilli()
            }
            return 0L
        }

        /**
         * Parses a `207 Multi-Status` XML body namespace-agnostically (local-name matching) with
         * DTD/XXE disabled, skipping the self-folder entry and returning direct children.
         */
        internal fun parseMultiStatus(
            xmlBytes: ByteArray,
            baseUrlPath: String,
            folderId: String,
        ): List<DriveFile> {
            if (xmlBytes.isEmpty()) return emptyList()
            val dbf = DocumentBuilderFactory.newInstance().apply {
                isNamespaceAware = true
                isExpandEntityReferences = false
            }
            var dtdFeatureEnabled = false
            try {
                dbf.setFeature(FEATURE_DISALLOW_DOCTYPE_DECL, true)
                dtdFeatureEnabled = true
            } catch (_: ParserConfigurationException) {
                // Some Android Harmony DOM builds reject Xerces-specific feature URIs;
                // enforce explicit DOCTYPE/ENTITY rejection before parsing below.
            }
            runCatching { dbf.setFeature(FEATURE_EXTERNAL_GENERAL_ENTITIES, false) }
            runCatching { dbf.setFeature(FEATURE_EXTERNAL_PARAMETER_ENTITIES, false) }
            runCatching { dbf.setFeature(FEATURE_LOAD_EXTERNAL_DTD, false) }
            runCatching { dbf.isXIncludeAware = false }

            if (!dtdFeatureEnabled) {
                val preview = xmlBytes.toString(Charsets.UTF_8)
                if (DOCTYPE_OR_ENTITY_REGEX.containsMatchIn(preview)) {
                    throw IOException("WebDAV XML rejected: DTD/ENTITY declarations are disallowed")
                }
            }

            val doc = try {
                val builder = dbf.newDocumentBuilder()
                builder.setEntityResolver { _, _ ->
                    throw IOException("External XML entities are disallowed")
                }
                builder.parse(InputSource(ByteArrayInputStream(xmlBytes)))
            } catch (e: IOException) {
                throw e
            } catch (e: Exception) {
                throw IOException("Failed to parse WebDAV Multi-Status XML: ${e.message ?: e.javaClass.simpleName}", e)
            }

            val root = doc.documentElement ?: return emptyList()
            val cleanFolderId = folderId.trim('/')
            val normalizedBasePath = normalizeDecodedPath(baseUrlPath)
            val normalizedFolderId = normalizeDecodedPath(cleanFolderId)
            val expectedFolderPath = joinNonEmptyPaths(normalizedBasePath, normalizedFolderId)

            val responses = findElementsByLocalName(root, "response")
            val children = ArrayList<DriveFile>(responses.size)

            for (respEl in responses) {
                val rawHref = findFirstChildText(respEl, "href")?.trim() ?: continue
                if (rawHref.isEmpty()) continue

                val decodedHrefPath = extractDecodedPathFromHref(rawHref)
                // Skip self-folder (and root).
                if (decodedHrefPath.isEmpty() || decodedHrefPath == expectedFolderPath) {
                    continue
                }

                val childName = extractDirectChildName(
                    decodedHrefPath = decodedHrefPath,
                    expectedFolderPath = expectedFolderPath,
                    normalizedFolderId = normalizedFolderId,
                ) ?: continue

                var isFolder = false
                var size = 0L
                var modifiedMs = 0L
                var md5: String? = null
                var rawEtagToken: String? = null
                var contentType: String? = null

                val propstats = findDirectChildrenByLocalName(respEl, "propstat")
                for (ps in propstats) {
                    val statusText = findFirstChildText(ps, "status")?.trim()
                    if (statusText != null && !isOkPropstatStatus(statusText)) {
                        continue
                    }
                    val props = findDirectChildrenByLocalName(ps, "prop")
                    for (prop in props) {
                        for (child in childElements(prop)) {
                            when (localNameOf(child)) {
                                "resourcetype" -> {
                                    if (findElementsByLocalName(child, "collection").isNotEmpty()) {
                                        isFolder = true
                                    }
                                }
                                "getcontentlength" -> {
                                    child.textContent?.trim()?.toLongOrNull()?.let { len ->
                                        size = len.coerceAtLeast(0L)
                                    }
                                }
                                "getlastmodified" -> {
                                    val parsed = parseWebDavTimestampMs(child.textContent)
                                    if (parsed > 0L) modifiedMs = parsed
                                }
                                "getetag" -> {
                                    normalizeEtagToken(child.textContent)?.let { token ->
                                        rawEtagToken = token
                                        parseMd5FromEtag(token)?.let { md5 = it }
                                    }
                                }
                                "getcontenttype" -> {
                                    child.textContent?.trim()?.takeIf { it.isNotEmpty() }?.let {
                                        contentType = it.substringBefore(';').trim()
                                    }
                                }
                            }
                        }
                    }
                }

                val childId = if (cleanFolderId.isEmpty()) childName else "$cleanFolderId/$childName"
                val mimeType = if (isFolder) {
                    DRIVE_FOLDER_MIME
                } else {
                    contentType?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
                }

                children += DriveFile(
                    id = childId,
                    name = childName,
                    mimeType = mimeType,
                    md5Checksum = if (isFolder) null else md5,
                    modifiedTimeMs = modifiedMs,
                    size = if (isFolder) 0L else size,
                    parents = if (cleanFolderId.isEmpty()) emptyList() else listOf(cleanFolderId),
                    remoteEtag = if (isFolder) null else rawEtagToken,
                )
            }
            return children
        }

        private fun isOkPropstatStatus(statusLine: String): Boolean {
            // e.g. "HTTP/1.1 200 OK" or "HTTP/2 200"
            val parts = statusLine.trim().split(Regex("\\s+"))
            val code = parts.getOrNull(1)?.toIntOrNull() ?: return true
            return code in 200..299
        }

        private fun extractDecodedPathFromHref(rawHref: String): String {
            val withoutFrag = rawHref.substringBefore('#').substringBefore('?')
            val rawPath = if (
                withoutFrag.startsWith("http://", ignoreCase = true) ||
                withoutFrag.startsWith("https://", ignoreCase = true)
            ) {
                val afterScheme = withoutFrag.substringAfter("://")
                val slashIdx = afterScheme.indexOf('/')
                if (slashIdx >= 0) afterScheme.substring(slashIdx) else ""
            } else {
                withoutFrag
            }
            return normalizeDecodedPath(rawPath)
        }

        private fun normalizeDecodedPath(rawPath: String): String =
            rawPath.split('/')
                .filter { it.isNotEmpty() }
                .joinToString("/") { percentDecode(it) }

        private fun joinNonEmptyPaths(a: String, b: String): String = when {
            a.isEmpty() -> b
            b.isEmpty() -> a
            else -> "$a/$b"
        }

        private fun extractDirectChildName(
            decodedHrefPath: String,
            expectedFolderPath: String,
            normalizedFolderId: String,
        ): String? {
            if (expectedFolderPath.isEmpty()) {
                return if ('/' in decodedHrefPath) null else decodedHrefPath
            }
            if (decodedHrefPath.startsWith("$expectedFolderPath/")) {
                val rel = decodedHrefPath.removePrefix("$expectedFolderPath/")
                return if (rel.isEmpty() || '/' in rel) null else rel
            }
            // Fallback when a reverse proxy alters the base path prefix in <href>:
            if (normalizedFolderId.isNotEmpty()) {
                if (decodedHrefPath == normalizedFolderId || decodedHrefPath.endsWith("/$normalizedFolderId")) {
                    return null
                }
                val marker = "/$normalizedFolderId/"
                val idx = decodedHrefPath.indexOf(marker)
                val rel = when {
                    idx >= 0 -> decodedHrefPath.substring(idx + marker.length)
                    decodedHrefPath.startsWith("$normalizedFolderId/") ->
                        decodedHrefPath.removePrefix("$normalizedFolderId/")
                    else -> null
                }
                if (rel != null) {
                    return if (rel.isEmpty() || '/' in rel) null else rel
                }
            }
            return null
        }

        private fun localNameOf(el: Element): String =
            (el.localName ?: el.nodeName.substringAfter(':')).lowercase(Locale.ROOT)

        private fun childElements(parent: Node): List<Element> {
            val out = ArrayList<Element>()
            val nodes = parent.childNodes
            for (i in 0 until nodes.length) {
                val n = nodes.item(i)
                if (n is Element) out.add(n)
            }
            return out
        }

        private fun findDirectChildrenByLocalName(parent: Element, localName: String): List<Element> =
            childElements(parent).filter { localNameOf(it) == localName }

        private fun findFirstChildText(parent: Element, localName: String): String? =
            findDirectChildrenByLocalName(parent, localName).firstOrNull()?.textContent
                ?: findElementsByLocalName(parent, localName).firstOrNull()?.textContent

        private fun findElementsByLocalName(root: Element, localName: String): List<Element> {
            val out = ArrayList<Element>()
            fun walk(el: Element) {
                if (localNameOf(el) == localName) {
                    out.add(el)
                }
                val nodes = el.childNodes
                for (i in 0 until nodes.length) {
                    val n = nodes.item(i)
                    if (n is Element) walk(n)
                }
            }
            walk(root)
            return out
        }

        private fun hexVal(c: Char): Int = when (c) {
            in '0'..'9' -> c - '0'
            in 'a'..'f' -> 10 + (c - 'a')
            in 'A'..'F' -> 10 + (c - 'A')
            else -> -1
        }

        private val HEX_DIGITS = "0123456789ABCDEF".toCharArray()
    }

    val normalizedBaseUrl: String = normalizeBaseUrl(baseUrl).also { url ->
        require(isValidBaseUrl(url)) { Wa2I18n.s.syncErrWebDavInvalidUrl }
    }

    private val baseUrlPath: String = normalizedBaseUrl.toHttpUrlOrNull()?.encodedPath ?: ""

    private val basicToken: String =
        Base64.getEncoder().encodeToString("$username:$password".toByteArray(Charsets.UTF_8))

    private val authorizationHeader: String = "Basic $basicToken"

    /**
     * Learned per-client flag tracking whether 32-hex ETags from this server match true content MD5
     * (`true` on Cloudflare R2 / sync-dav, `false` on Nextcloud/ownCloud metadata ETags, `null` until observed).
     */
    private val etagMatchesContentMd5 = AtomicReference<Boolean?>(null)

    override var etagMatchesContentMd5State: Boolean?
        get() = etagMatchesContentMd5.get()
        set(value) {
            if (value == null) {
                etagMatchesContentMd5.set(null)
            } else if (value == false) {
                // Mismatch (false) always wins over a stale optimistic true.
                etagMatchesContentMd5.set(false)
            } else {
                etagMatchesContentMd5.compareAndSet(null, true)
            }
        }

    internal val learnedEtagMatchesContentMd5: Boolean?
        get() = etagMatchesContentMd5.get()

    private fun observeServerEtag(rawEtag: String?, contentBytes: ByteArray) {
        val etagHex = parseMd5FromEtag(rawEtag) ?: return
        val contentMd5 = md5Hex(contentBytes)
        if (etagHex.equals(contentMd5, ignoreCase = true)) {
            etagMatchesContentMd5.compareAndSet(null, true)
        } else {
            etagMatchesContentMd5.set(false)
        }
    }

    override suspend fun testConnection() {
        val baseCollectionUrl = "$normalizedBaseUrl/"
        var resp = executeWithRetry(
            method = "PROPFIND",
            url = baseCollectionUrl,
            body = PROPFIND_TEST_BODY.toRequestBody(XML_MEDIA_TYPE),
            extraHeaders = listOf("Depth" to "0"),
        )
        if (resp.code in setOf(200, 204, 207)) return

        // Fresh subpath base URLs (e.g. Cloudflare R2 sync-dav `/wa2port/`) return 404 on PROPFIND
        // until the prefix exists: attempt MKCOL on the base URL and re-verify with PROPFIND Depth: 0.
        if (resp.code == 404) {
            val mkcol = executeWithRetry(
                method = "MKCOL",
                url = baseCollectionUrl,
                body = null,
            )
            if (mkcol.code in MKCOL_OK_STATUSES) {
                resp = executeWithRetry(
                    method = "PROPFIND",
                    url = baseCollectionUrl,
                    body = PROPFIND_TEST_BODY.toRequestBody(XML_MEDIA_TYPE),
                    extraHeaders = listOf("Depth" to "0"),
                )
                if (resp.code in setOf(200, 204, 207)) return
            } else if (mkcol.code == 401 || mkcol.code == 403) {
                throw mapHttpError(mkcol.code, mkcol.bodyBytes)
            }
        }
        throw mapHttpError(resp.code, resp.bodyBytes)
    }

    override suspend fun findOrCreateFolder(name: String, parentId: String?): DriveFile {
        val cleanParent = parentId?.trim('/')?.takeIf { it.isNotEmpty() }
        val cleanName = name.trim('/')
        val relPath = if (cleanParent == null) cleanName else "$cleanParent/$cleanName"
        ensureFolderRecursive(relPath, depth = 0)
        return DriveFile(
            id = relPath,
            name = cleanName,
            mimeType = DRIVE_FOLDER_MIME,
            parents = listOfNotNull(cleanParent),
        )
    }

    override suspend fun listChildren(folderId: String): List<DriveFile> {
        val cleanFolderId = folderId.trim('/')
        val resp = executeWithRetry(
            method = "PROPFIND",
            url = buildCollectionUrl(cleanFolderId),
            body = PROPFIND_LIST_BODY.toRequestBody(XML_MEDIA_TYPE),
            extraHeaders = listOf("Depth" to "1"),
        )
        if (resp.code == 404) return emptyList()
        if (resp.code == 207 || resp.code in 200..299) {
            val parsed = parseMultiStatus(
                xmlBytes = resp.bodyBytes,
                baseUrlPath = baseUrlPath,
                folderId = cleanFolderId,
            )
            return if (etagMatchesContentMd5.get() == false) {
                parsed.map { if (it.isFolder) it else it.copy(md5Checksum = null) }
            } else {
                parsed
            }
        }
        throw mapHttpError(resp.code, resp.bodyBytes)
    }

    override suspend fun downloadFile(fileId: String): ByteArray {
        val cleanId = fileId.trim('/')
        val resp = executeWithRetry(
            method = "GET",
            url = buildResourceUrl(cleanId),
            body = null,
        )
        if (resp.code == 404) {
            throw DriveFileNotFoundException("WebDAV item not found: ${redact(cleanId)}")
        }
        if (resp.code in 200..299) {
            observeServerEtag(resp.etag, resp.bodyBytes)
            return resp.bodyBytes
        }
        throw mapHttpError(resp.code, resp.bodyBytes)
    }

    override suspend fun uploadFile(
        parentId: String,
        name: String,
        mimeType: String,
        content: ByteArray,
        existingFileId: String?,
        modifiedTimeMs: Long?,
    ): DriveFile {
        val cleanParent = parentId.trim('/')
        val cleanName = name.trim('/')
        val relPath = existingFileId?.trim('/')?.takeIf { it.isNotEmpty() }
            ?: if (cleanParent.isEmpty()) cleanName else "$cleanParent/$cleanName"
        val url = buildResourceUrl(relPath)
        val mediaType = mimeType.toMediaTypeOrNull()

        var resp = executeWithRetry(
            method = "PUT",
            url = url,
            body = content.toRequestBody(mediaType),
            extraHeaders = listOf("Content-Type" to mimeType),
        )
        if (resp.code == 409 && '/' in relPath) {
            ensureFolderRecursive(relPath.substringBeforeLast('/'), depth = 0)
            resp = executeWithRetry(
                method = "PUT",
                url = url,
                body = content.toRequestBody(mediaType),
                extraHeaders = listOf("Content-Type" to mimeType),
            )
        }
        if (resp.code !in 200..299) {
            throw mapHttpError(resp.code, resp.bodyBytes)
        }

        // Learn whether this server's 32-hex ETag matches true content MD5 while preserving the
        // actual server ETag in [DriveFile.remoteEtag] so future syncs can fast-skip unchanged
        // files without redundant GETs on both true-MD5 (sync-dav/R2) and metadata-ETag
        // (Nextcloud/ownCloud) or multipart-ETag servers.
        observeServerEtag(resp.etag, content)
        val serverEtagToken = normalizeEtagToken(resp.etag)
        val resolvedMd5 = md5Hex(content)
        val resolvedModifiedMs = parseWebDavTimestampMs(resp.lastModified)
            .takeIf { it > 0L }
            ?: modifiedTimeMs
            ?: clock.nowMs()

        return DriveFile(
            id = relPath,
            name = cleanName,
            mimeType = mimeType,
            md5Checksum = resolvedMd5,
            modifiedTimeMs = resolvedModifiedMs,
            size = content.size.toLong(),
            parents = if (cleanParent.isEmpty()) emptyList() else listOf(cleanParent),
            remoteEtag = serverEtagToken,
        )
    }

    override suspend fun deleteFile(fileId: String) {
        val cleanId = fileId.trim('/')
        val resp = executeWithRetry(
            method = "DELETE",
            url = buildResourceUrl(cleanId),
            body = null,
        )
        if (resp.code in DELETE_OK_STATUSES) return
        throw mapHttpError(resp.code, resp.bodyBytes)
    }

    // ------------------------------------------------------------------ internals

    private suspend fun ensureFolderRecursive(relPath: String, depth: Int) {
        val clean = relPath.trim('/')
        if (clean.isEmpty()) return
        val url = buildCollectionUrl(clean)
        val resp = executeWithRetry(method = "MKCOL", url = url, body = null)
        if (resp.code in MKCOL_OK_STATUSES) return
        if (resp.code == 409 && '/' in clean && depth < MAX_MKCOL_DEPTH) {
            val parent = clean.substringBeforeLast('/')
            ensureFolderRecursive(parent, depth + 1)
            val retry = executeWithRetry(method = "MKCOL", url = url, body = null)
            if (retry.code in MKCOL_OK_STATUSES) return
            throw mapHttpError(retry.code, retry.bodyBytes)
        }
        throw mapHttpError(resp.code, resp.bodyBytes)
    }

    private fun buildCollectionUrl(relPath: String): String {
        val encoded = encodeRelativePath(relPath)
        return if (encoded.isEmpty()) "$normalizedBaseUrl/" else "$normalizedBaseUrl/$encoded/"
    }

    private fun buildResourceUrl(relPath: String): String {
        val encoded = encodeRelativePath(relPath)
        return if (encoded.isEmpty()) normalizedBaseUrl else "$normalizedBaseUrl/$encoded"
    }

    private data class RawResponse(
        val code: Int,
        val bodyBytes: ByteArray,
        val etag: String?,
        val lastModified: String?,
    )

    private suspend fun executeWithRetry(
        method: String,
        url: String,
        body: RequestBody?,
        extraHeaders: List<Pair<String, String>> = emptyList(),
    ): RawResponse = withContext(Dispatchers.IO) {
        var attempt = 0
        while (true) {
            val builder = Request.Builder()
                .url(url)
                .method(method, body)
                .header("User-Agent", USER_AGENT)
                .header("Authorization", authorizationHeader)
            for ((k, v) in extraHeaders) {
                builder.header(k, v)
            }
            val request = builder.build()

            val outcome = try {
                httpClient.newCall(request).execute().use { resp ->
                    RawResponse(
                        code = resp.code,
                        bodyBytes = resp.body?.bytes() ?: ByteArray(0),
                        etag = resp.header("ETag"),
                        lastModified = resp.header("Last-Modified"),
                    )
                }
            } catch (timeout: SocketTimeoutException) {
                if (attempt + 1 >= MAX_ATTEMPTS) {
                    throw IOException(redact(timeout.message ?: "WebDAV request timed out"), timeout)
                }
                delay(computeBackoffMs(attempt))
                attempt++
                continue
            } catch (io: IOException) {
                throw IOException(redact(io.message ?: io.javaClass.simpleName), io)
            }

            if (outcome.code in RETRYABLE_STATUSES && attempt + 1 < MAX_ATTEMPTS) {
                delay(computeBackoffMs(attempt))
                attempt++
                continue
            }
            return@withContext outcome
        }
        @Suppress("UNREACHABLE_CODE")
        error("Unreachable")
    }

    private fun computeBackoffMs(attempt: Int): Long {
        val exp = baseBackoffMs * (1L shl attempt.coerceIn(0, 6))
        val jitter = if (maxJitterMs > 0L) ThreadLocalRandom.current().nextLong(0L, maxJitterMs + 1L) else 0L
        return exp + jitter
    }

    private fun mapHttpError(status: Int, bodyBytes: ByteArray): IOException = when (status) {
        401 -> DriveApiException(
            status = 401,
            reason = "unauthorized",
            message = Wa2I18n.s.syncErrWebDavAuth(401),
        )
        403 -> DriveApiException(
            status = 403,
            reason = "forbidden",
            message = Wa2I18n.s.syncErrWebDavForbidden(403),
        )
        404 -> DriveFileNotFoundException("WebDAV item not found (HTTP 404)")
        else -> {
            val snippet = bodyBytes.toString(Charsets.UTF_8)
                .replace(Regex("\\s+"), " ")
                .trim()
                .take(160)
            val detail = if (snippet.isNotEmpty() && !snippet.startsWith("<")) {
                "WebDAV HTTP $status: ${redact(snippet)}"
            } else {
                "WebDAV HTTP $status"
            }
            DriveApiException(status = status, reason = null, message = detail)
        }
    }

    private fun redact(input: String): String {
        var s = redactSecrets(input)
        if (password.isNotEmpty()) {
            s = s.replace(password, "<redacted>")
        }
        if (basicToken.isNotEmpty()) {
            s = s.replace(basicToken, "<redacted>")
        }
        return s
    }
}
