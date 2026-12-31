package com.wa2port.android;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import androidx.annotation.Nullable;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONObject;

/**
 * Serves game assets under {@code https://localhost/_wa2_asset_/<relPath>} with RFC 9110
 * {@code Range} ({@code 206 Partial Content}) streaming backed by {@link FileChannel} 64-bit
 * {@code long} offsets (handling multi-GB / &gt;4 GiB files cleanly).
 *
 * <p>Security invariants:
 * <ul>
 *   <li>Asset root is resolved <strong>natively only</strong> in {@code AssetLocator.candidates}
 *       order (never JS-settable): (1) legacy {@code settings.assetPath} read from
 *       {@code filesDir/settings.json} when valid, (2) {@code externalFilesDir/wa2},
 *       (3) {@code /data/local/tmp/wa2}.</li>
 *   <li>Unconditionally rejects any candidate root equal to, inside, or above app {@code dataDir}
 *       or {@code filesDir}.</li>
 *   <li>Enforces canonical symlink-safe trailing-slash prefix containment inside the resolved
 *       root, rejecting traversal ({@code ..}, {@code \}, NUL, CR/LF) and symlinks escaping root.</li>
 *   <li>Allows strictly {@code GET} and {@code HEAD}; returns {@code 405} otherwise.</li>
 *   <li>Never sets {@code Access-Control-Allow-Origin: *} (same-origin {@code https://localhost}).</li>
 * </ul>
 */
final class Wa2AssetRangeHandler {
    static final String ASSET_PREFIX = "/_wa2_asset_/";
    static final String ASSET_BASE_URL = "https://localhost/_wa2_asset_/";
    static final String LOCAL_TMP_DIR = "/data/local/tmp/wa2";

    private Wa2AssetRangeHandler() {}

    static final class ResolvedRoot {
        final File canonicalRoot;
        final String source;
        final String displayLabel;

        ResolvedRoot(File canonicalRoot, String source, String displayLabel) {
            this.canonicalRoot = canonicalRoot;
            this.source = source;
            this.displayLabel = displayLabel;
        }
    }

    static final class ResourceListItem {
        final String name;
        final String lowerName;
        final boolean isDirectory;
        final long size;

        ResourceListItem(String name, boolean isDirectory, long size) {
            this.name = name;
            this.lowerName = name.toLowerCase(Locale.ROOT);
            this.isDirectory = isDirectory;
            this.size = isDirectory ? 0L : Math.max(0L, size);
        }
    }

    static final class ByteRange {
        static final int KIND_FULL = 0;
        static final int KIND_PARTIAL = 1;
        static final int KIND_UNSATISFIABLE = 2;

        final int kind;
        final long start;
        final long end;

        private ByteRange(int kind, long start, long end) {
            this.kind = kind;
            this.start = start;
            this.end = end;
        }

        long length() {
            return end >= start ? (end - start + 1L) : 0L;
        }

        static ByteRange full(long fileSize) {
            return new ByteRange(KIND_FULL, 0L, fileSize > 0L ? fileSize - 1L : -1L);
        }

        static ByteRange partial(long start, long end) {
            return new ByteRange(KIND_PARTIAL, start, end);
        }

        static ByteRange unsatisfiable() {
            return new ByteRange(KIND_UNSATISFIABLE, 0L, -1L);
        }
    }

    static boolean isAssetRequestPath(@Nullable String encodedPath, @Nullable String decodedPath) {
        String raw = encodedPath != null ? encodedPath : "";
        String dec = decodedPath != null ? decodedPath : "";
        String len = Wa2FileAccessGuard.lenientPercentDecode(raw);
        return raw.startsWith(ASSET_PREFIX)
            || dec.startsWith(ASSET_PREFIX)
            || len.startsWith(ASSET_PREFIX);
    }

    /**
     * Parses RFC 9110 {@code Range: bytes=...} using 64-bit {@code long} offsets (&gt;4 GiB safe).
     */
    static ByteRange parseRangeHeader(@Nullable String header, long fileSize) {
        if (header == null) return ByteRange.full(fileSize);
        String trimmed = header.trim();
        if (trimmed.isEmpty()) return ByteRange.full(fileSize);
        if (!trimmed.toLowerCase(Locale.ROOT).startsWith("bytes=")) {
            return ByteRange.full(fileSize);
        }
        String rest = trimmed.substring("bytes=".length());
        // RFC 9110 §14.1.2: multi-range requests fall back cleanly to 200 full representation.
        if (rest.indexOf(',') >= 0) {
            return ByteRange.full(fileSize);
        }
        String spec = rest.trim();
        int dash = spec.indexOf('-');
        if (dash < 0) return ByteRange.full(fileSize);

        String startText = spec.substring(0, dash).trim();
        String endText = spec.substring(dash + 1).trim();

        if (startText.isEmpty()) {
            if (endText.isEmpty()) return ByteRange.full(fileSize);
            long suffix;
            try {
                suffix = Long.parseLong(endText);
            } catch (NumberFormatException e) {
                return ByteRange.full(fileSize);
            }
            if (suffix <= 0L || fileSize <= 0L) return ByteRange.unsatisfiable();
            long start = Math.max(0L, fileSize - suffix);
            return ByteRange.partial(start, fileSize - 1L);
        }

        long start;
        try {
            start = Long.parseLong(startText);
        } catch (NumberFormatException e) {
            return ByteRange.full(fileSize);
        }
        if (start < 0L) return ByteRange.full(fileSize);

        long end = fileSize - 1L;
        if (!endText.isEmpty()) {
            long requested;
            try {
                requested = Long.parseLong(endText);
            } catch (NumberFormatException e) {
                return ByteRange.full(fileSize);
            }
            // RFC 9110 §14.1.1: last-pos < first-pos is syntactically invalid -> ignore Range (200 full).
            if (requested < start) return ByteRange.full(fileSize);
            if (fileSize <= 0L || start >= fileSize) return ByteRange.unsatisfiable();
            end = Math.min(requested, fileSize - 1L);
        } else {
            if (fileSize <= 0L || start >= fileSize) return ByteRange.unsatisfiable();
        }
        return ByteRange.partial(start, end);
    }

    /**
     * Rejects any root that is null, relative, non-directory, or equal to / inside / above
     * app {@code dataDir} or {@code filesDir}.
     */
    @Nullable
    static File validateCandidateRoot(
        @Nullable File candidate,
        @Nullable File appDataDir,
        @Nullable File appFilesDir
    ) {
        if (candidate == null || !candidate.isAbsolute() || !candidate.isDirectory()) {
            return null;
        }
        File canonCandidate = Wa2FileAccessGuard.canonicalizeFile(candidate);
        if (canonCandidate == null || !canonCandidate.isDirectory()) {
            return null;
        }
        List<File> protectedRoots = new ArrayList<>(3);
        if (appDataDir != null) {
            File c = Wa2FileAccessGuard.canonicalizeFile(appDataDir);
            if (c != null) protectedRoots.add(c);
        }
        if (appFilesDir != null) {
            File c = Wa2FileAccessGuard.canonicalizeFile(appFilesDir);
            if (c != null) protectedRoots.add(c);
            File parent = appFilesDir.getParentFile();
            if (parent != null) {
                File cp = Wa2FileAccessGuard.canonicalizeFile(parent);
                if (cp != null) protectedRoots.add(cp);
            }
        }
        for (File prot : protectedRoots) {
            // Reject candidate inside/equal to dataDir OR above/ancestor of dataDir.
            if (Wa2FileAccessGuard.isEqualOrDescendant(canonCandidate, prot, false)
                || Wa2FileAccessGuard.isEqualOrDescendant(prot, canonCandidate, false)) {
                return null;
            }
        }
        return canonCandidate;
    }

    /**
     * Resolves a relative path inside {@code canonicalRoot}, rejecting traversal syntax and
     * verifying canonical symlink-resolved trailing-slash containment.
     */
    @Nullable
    static File resolveSafeChild(
        File canonicalRoot,
        @Nullable String rawEncodedRel,
        @Nullable String decodedRel,
        @Nullable File appDataDir,
        @Nullable File appFilesDir,
        boolean allowRootDir
    ) {
        String raw = rawEncodedRel != null ? rawEncodedRel : (decodedRel != null ? decodedRel : "");
        String dec = decodedRel != null ? decodedRel : Wa2FileAccessGuard.lenientPercentDecode(raw);
        String len = Wa2FileAccessGuard.lenientPercentDecode(raw);

        if (Wa2FileAccessGuard.hasUnsafePathSyntax(raw)
            || Wa2FileAccessGuard.hasUnsafePathSyntax(dec)
            || Wa2FileAccessGuard.hasUnsafePathSyntax(len)) {
            return null;
        }

        String rel = stripLeadingSlashes(dec);
        if (rel.isEmpty()) {
            return allowRootDir ? canonicalRoot : null;
        }

        File candidate = new File(canonicalRoot, rel);
        File canonicalTarget = Wa2FileAccessGuard.canonicalizeFile(candidate);
        if (canonicalTarget == null) {
            return null;
        }
        String rootPrefix = stripTrailingSlash(canonicalRoot.getPath()) + File.separator;
        if (!canonicalTarget.getPath().startsWith(rootPrefix)) {
            return null;
        }
        if (appDataDir != null) {
            File cData = Wa2FileAccessGuard.canonicalizeFile(appDataDir);
            if (cData != null && Wa2FileAccessGuard.isEqualOrDescendant(canonicalTarget, cData, false)) {
                return null;
            }
        }
        if (appFilesDir != null) {
            File cFiles = Wa2FileAccessGuard.canonicalizeFile(appFilesDir);
            if (cFiles != null && Wa2FileAccessGuard.isEqualOrDescendant(canonicalTarget, cFiles, false)) {
                return null;
            }
        }
        return canonicalTarget;
    }

    @Nullable
    static ResolvedRoot resolveAssetRoot(Context context) {
        File dataDir = context.getDataDir();
        File filesDir = context.getFilesDir();
        File extFiles = context.getExternalFilesDir(null);
        File extWa2 = extFiles != null ? new File(extFiles, "wa2") : null;
        File tmpWa2 = new File(LOCAL_TMP_DIR);

        // Pass 1: exact AssetLocator.candidates order for a valid WA2 install (script.pak / ck-gal.pak).
        String legacyPath = readLegacyAssetPathFromSettings(filesDir);
        if (legacyPath != null) {
            File legacyCanon = validateCandidateRoot(new File(legacyPath), dataDir, filesDir);
            if (legacyCanon != null && isValidWa2Directory(legacyCanon)) {
                return new ResolvedRoot(legacyCanon, "legacy-asset-path", legacyCanon.getPath());
            }
        }
        File extCanon = validateCandidateRoot(extWa2, dataDir, filesDir);
        if (extCanon != null && isValidWa2Directory(extCanon)) {
            return new ResolvedRoot(extCanon, "external-files", extCanon.getPath());
        }
        File tmpCanon = validateCandidateRoot(tmpWa2, dataDir, filesDir);
        if (tmpCanon != null && isValidWa2Directory(tmpCanon)) {
            return new ResolvedRoot(tmpCanon, "local-tmp", tmpCanon.getPath());
        }

        // Pass 2: non-empty managed candidate dir (enables M0 spike sparse-file probes before full PAK import).
        if (extCanon != null && hasAnyFile(extCanon)) {
            return new ResolvedRoot(extCanon, "external-files", extCanon.getPath());
        }
        if (tmpCanon != null && hasAnyFile(tmpCanon)) {
            return new ResolvedRoot(tmpCanon, "local-tmp", tmpCanon.getPath());
        }
        return null;
    }

    static List<ResourceListItem> listResources(Context context, @Nullable String subdir)
        throws IOException {
        ResolvedRoot root = resolveAssetRoot(context);
        if (root == null) {
            return new ArrayList<>();
        }
        String cleanSub = subdir == null ? "" : subdir.trim();
        File dir = resolveSafeChild(
            root.canonicalRoot,
            cleanSub,
            cleanSub,
            context.getDataDir(),
            context.getFilesDir(),
            true
        );
        if (dir == null || !dir.isDirectory()) {
            throw new SecurityException("Subdirectory is outside resource root or missing");
        }
        File[] children = dir.listFiles();
        List<ResourceListItem> out = new ArrayList<>();
        if (children == null) return out;
        Arrays.sort(children, Comparator.comparing(File::getName));
        String rootPrefix = stripTrailingSlash(root.canonicalRoot.getPath()) + File.separator;
        for (File child : children) {
            if (child == null) continue;
            File canon = Wa2FileAccessGuard.canonicalizeFile(child);
            if (canon == null || !canon.getPath().startsWith(rootPrefix)) {
                continue;
            }
            boolean isDir = canon.isDirectory();
            out.add(new ResourceListItem(child.getName(), isDir, isDir ? 0L : canon.length()));
        }
        return out;
    }

    @Nullable
    static WebResourceResponse handleRequest(Context context, WebResourceRequest request) {
        if (request == null || request.getUrl() == null) return null;
        Uri url = request.getUrl();
        String encodedPath = url.getEncodedPath();
        String decodedPath = url.getPath();
        if (!isAssetRequestPath(encodedPath, decodedPath)) {
            return null;
        }

        String method = request.getMethod() != null ? request.getMethod().toUpperCase(Locale.ROOT) : "GET";
        if (!"GET".equals(method) && !"HEAD".equals(method)) {
            Map<String, String> headers = new HashMap<>();
            headers.put("Allow", "GET, HEAD");
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                405,
                "Method Not Allowed",
                headers,
                new ByteArrayInputStream("Method Not Allowed".getBytes(StandardCharsets.UTF_8))
            );
        }

        ResolvedRoot root = resolveAssetRoot(context);
        if (root == null) {
            return errorResponse(404, "Not Found", "Asset root not configured");
        }

        String rawSub = encodedPath != null && encodedPath.startsWith(ASSET_PREFIX)
            ? encodedPath.substring(ASSET_PREFIX.length())
            : "";
        String decSub = decodedPath != null && decodedPath.startsWith(ASSET_PREFIX)
            ? decodedPath.substring(ASSET_PREFIX.length())
            : "";

        File target = resolveSafeChild(
            root.canonicalRoot,
            rawSub,
            decSub,
            context.getDataDir(),
            context.getFilesDir(),
            false
        );
        if (target == null) {
            return errorResponse(403, "Forbidden", "Forbidden");
        }
        if (!target.exists() || !target.isFile()) {
            return errorResponse(404, "Not Found", "Not Found");
        }

        String rangeHeader = resolveEffectiveRangeHeader(
            findHeaderCaseInsensitive(request.getRequestHeaders(), "Range"),
            url.getQueryParameter("start"),
            url.getQueryParameter("end")
        );
        return serveFileRange(target, method, rangeHeader);
    }

    /**
     * Resolves a {@code /_capacitor_file_<path>} request strictly inside canonical {@code filesDir}
     * minus {@code vibe_ota} for range serving. Returns {@code null} when not a local file path or
     * when confinement fails.
     */
    @Nullable
    static File resolveLocalDataFileForRange(
        @Nullable File filesDir,
        @Nullable String encodedPath,
        @Nullable String decodedPath
    ) {
        if (filesDir == null) return null;
        String raw = encodedPath != null ? encodedPath : "";
        String dec = decodedPath != null ? decodedPath : Wa2FileAccessGuard.lenientPercentDecode(raw);
        String lenientRaw = Wa2FileAccessGuard.lenientPercentDecode(raw);
        if (Wa2FileAccessGuard.hasUnsafePathSyntax(raw)
            || Wa2FileAccessGuard.hasUnsafePathSyntax(dec)
            || Wa2FileAccessGuard.hasUnsafePathSyntax(lenientRaw)) {
            return null;
        }
        if (!raw.toLowerCase(Locale.ROOT).startsWith(Wa2FileAccessGuard.CAPACITOR_FILE_PREFIX)
            || !dec.toLowerCase(Locale.ROOT).startsWith(Wa2FileAccessGuard.CAPACITOR_FILE_PREFIX)) {
            return null;
        }
        String subPath = dec.substring(Wa2FileAccessGuard.CAPACITOR_FILE_PREFIX.length());
        if (!subPath.startsWith("/")) {
            return null;
        }
        return Wa2FileAccessGuard.resolveFilesystemPath(filesDir, null, subPath, false, false);
    }

    /**
     * Serves explicit byte-range requests ({@code ?start=&end=} or {@code Range:}) against already
     * confinement-approved {@code /_capacitor_file_<filesDir>/...} files (such as the 36 MB offline
     * AI pack {@code ai_pack/wa2-ai-pack-v1.wa2ai}) via 64-bit {@link FileChannel} seeking instead
     * of Capacitor's non-seeking {@code WebViewLocalServer} stream.
     *
     * <p>Returns {@code null} when the request is not a range-addressed {@code /_capacitor_file_}
     * request so standard requests continue through Capacitor's local server unchanged.
     */
    @Nullable
    static WebResourceResponse handleLocalDataFileRange(Context context, WebResourceRequest request) {
        if (request == null || request.getUrl() == null) return null;
        if (request.isForMainFrame()) {
            return null;
        }
        if (findHeaderCaseInsensitive(request.getRequestHeaders(), "Upgrade-Insecure-Requests") != null) {
            return null;
        }
        Uri url = request.getUrl();
        String encodedPath = url.getEncodedPath();
        String decodedPath = url.getPath();
        String rangeHeader = resolveEffectiveRangeHeader(
            findHeaderCaseInsensitive(request.getRequestHeaders(), "Range"),
            url.getQueryParameter("start"),
            url.getQueryParameter("end")
        );
        if (rangeHeader == null) {
            return null;
        }
        File target = resolveLocalDataFileForRange(context.getFilesDir(), encodedPath, decodedPath);
        if (target == null) {
            return null;
        }
        String method = request.getMethod() != null ? request.getMethod().toUpperCase(Locale.ROOT) : "GET";
        if (!"GET".equals(method) && !"HEAD".equals(method)) {
            Map<String, String> headers = new HashMap<>();
            headers.put("Allow", "GET, HEAD");
            headers.put("Cache-Control", "no-store");
            headers.put("Content-Security-Policy", "sandbox; frame-ancestors 'none'");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                405,
                "Method Not Allowed",
                headers,
                new ByteArrayInputStream("Method Not Allowed".getBytes(StandardCharsets.UTF_8))
            );
        }
        if (!target.exists() || !target.isFile()) {
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("Content-Security-Policy", "sandbox; frame-ancestors 'none'");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                404,
                "Not Found",
                headers,
                new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8))
            );
        }
        return serveLocalDataFileRange(target, method, rangeHeader);
    }

    static WebResourceResponse serveLocalDataFileRange(
        File file,
        String method,
        @Nullable String rangeHeader
    ) {
        WebResourceResponse resp = serveFileRange(file, method, rangeHeader);
        Map<String, String> existing = resp.getResponseHeaders();
        Map<String, String> headers = existing != null ? new HashMap<>(existing) : new HashMap<>();
        headers.put("Content-Security-Policy", "sandbox; frame-ancestors 'none'");
        headers.put("X-Content-Type-Options", "nosniff");
        resp.setResponseHeaders(headers);
        return resp;
    }

    /**
     * Resolves an effective {@code Range: bytes=...} header, falling back to query-param
     * {@code ?start=<n>&end=<m>} when no {@code Range:} header is present on the wire.
     *
     * <p>The query-param path bypasses Android WebView's {@code AndroidStreamReaderURLLoader}
     * Range/skip/32-bit {@code available()} limits on &gt;2 GiB files while still returning
     * HTTP 206 + {@code Content-Range} backed by 64-bit {@link FileChannel} seeking.
     */
    @Nullable
    static String resolveEffectiveRangeHeader(
        @Nullable String rangeHeader,
        @Nullable String queryStart,
        @Nullable String queryEnd
    ) {
        if (rangeHeader != null && !rangeHeader.trim().isEmpty()) {
            return rangeHeader.trim();
        }
        if (queryStart != null && !queryStart.trim().isEmpty()) {
            String start = queryStart.trim();
            String end = queryEnd != null ? queryEnd.trim() : "";
            return "bytes=" + start + "-" + end;
        }
        return null;
    }

    static WebResourceResponse serveFileRange(File file, String method, @Nullable String rangeHeader) {
        long fileSize = file.length();
        ByteRange range = parseRangeHeader(rangeHeader, fileSize);

        Map<String, String> headers = new HashMap<>();
        headers.put("Accept-Ranges", "bytes");
        headers.put("Cache-Control", "no-store");

        if (range.kind == ByteRange.KIND_UNSATISFIABLE) {
            headers.put("Content-Range", "bytes */" + fileSize);
            headers.put("Content-Length", "0");
            return new WebResourceResponse(
                "application/octet-stream",
                null,
                416,
                "Range Not Satisfiable",
                headers,
                new ByteArrayInputStream(new byte[0])
            );
        }

        long length = range.length();
        int status = range.kind == ByteRange.KIND_PARTIAL ? 206 : 200;
        String reason = status == 206 ? "Partial Content" : "OK";
        if (status == 206) {
            headers.put("Content-Range", "bytes " + range.start + "-" + range.end + "/" + fileSize);
        }
        headers.put("Content-Length", Long.toString(length));

        if ("HEAD".equals(method) || length <= 0L) {
            return new WebResourceResponse(
                "application/octet-stream",
                null,
                status,
                reason,
                headers,
                new ByteArrayInputStream(new byte[0])
            );
        }

        try {
            InputStream stream = new FileChannelRangeInputStream(file, range.start, length);
            return new WebResourceResponse(
                "application/octet-stream",
                null,
                status,
                reason,
                headers,
                stream
            );
        } catch (IOException e) {
            Wa2DiagLog.shared().record("ASSET", "Range stream open failed: " + e.getMessage());
            return errorResponse(500, "Internal Server Error", "Failed to open asset");
        }
    }

    /**
     * Bounded streaming {@link InputStream} backed by {@link FileChannel#position(long)} so
     * offsets &gt; 4 GiB work cleanly without copying or seeking via 32-bit integers.
     */
    static final class FileChannelRangeInputStream extends InputStream {
        private final FileChannel channel;
        private long remaining;
        private boolean closed = false;

        FileChannelRangeInputStream(File file, long startOffset, long length) throws IOException {
            this.channel = FileChannel.open(file.toPath(), StandardOpenOption.READ);
            try {
                this.channel.position(startOffset);
            } catch (IOException e) {
                try {
                    this.channel.close();
                } catch (IOException ignored) {}
                throw e;
            }
            this.remaining = Math.max(0L, length);
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n <= 0 ? -1 : (one[0] & 0xFF);
        }

        @Override
        public int available() throws IOException {
            return (int) Math.min(Integer.MAX_VALUE, Math.max(0L, remaining));
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (closed) throw new IOException("Stream closed");
            if (len == 0) return 0;
            if (remaining <= 0L) return -1;
            int toRead = (int) Math.min(len, remaining);
            ByteBuffer buf = ByteBuffer.wrap(b, off, toRead);
            int n = channel.read(buf);
            if (n <= 0) return -1;
            remaining -= n;
            return n;
        }

        @Override
        public void close() throws IOException {
            if (!closed) {
                closed = true;
                channel.close();
            }
        }
    }

    @Nullable
    private static String readLegacyAssetPathFromSettings(@Nullable File filesDir) {
        if (filesDir == null) return null;
        File settingsFile = new File(filesDir, "settings.json");
        if (!settingsFile.isFile() || settingsFile.length() > 1024 * 1024) return null;
        try (FileInputStream in = new FileInputStream(settingsFile)) {
            byte[] buf = new byte[(int) settingsFile.length()];
            int read = 0;
            while (read < buf.length) {
                int n = in.read(buf, read, buf.length - read);
                if (n <= 0) break;
                read += n;
            }
            String jsonText = new String(buf, 0, read, StandardCharsets.UTF_8);
            JSONObject obj = new JSONObject(jsonText);
            String path = obj.optString("assetPath", "");
            return path.trim().isEmpty() ? null : path.trim();
        } catch (Throwable ignored) {
            return null;
        }
    }

    static boolean isValidWa2Directory(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return false;
        for (File f : files) {
            if (f == null || !f.isFile()) continue;
            String lower = f.getName().toLowerCase(Locale.ROOT);
            if ("script.pak".equals(lower) || "ck-gal.pak".equals(lower)) {
                return true;
            }
        }
        return false;
    }

    private static boolean hasAnyFile(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return false;
        for (File f : files) {
            if (f != null && f.isFile() && !f.getName().startsWith(".")) {
                return true;
            }
        }
        return false;
    }

    @Nullable
    private static String findHeaderCaseInsensitive(
        @Nullable Map<String, String> headers,
        String target
    ) {
        if (headers == null) return null;
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (entry.getKey() != null && entry.getKey().equalsIgnoreCase(target)) {
                return entry.getValue();
            }
        }
        return null;
    }

    private static WebResourceResponse errorResponse(int status, String reason, String body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(
            "text/plain",
            "UTF-8",
            status,
            reason,
            headers,
            new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8))
        );
    }

    private static String stripLeadingSlashes(String value) {
        int i = 0;
        while (i < value.length() && value.charAt(i) == '/') i++;
        return value.substring(i);
    }

    private static String stripTrailingSlash(String path) {
        String s = path;
        while (s.length() > 1 && s.endsWith(File.separator)) {
            s = s.substring(0, s.length() - 1);
        }
        return s;
    }
}
