package com.wa2port.android;

import androidx.annotation.Nullable;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.Call;
import okhttp3.Headers;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Pure-Java OkHttp 4.12 client backing {@code Wa2Native.httpRequest} and
 * {@code Wa2Native.downloadFile}.
 *
 * <p>Never logs headers or request/response bodies. Enforces {@link Wa2HttpPolicy} across every
 * request and redirect hop.
 */
final class Wa2HttpClient {
    private static final int BUFFER_SIZE = 32 * 1024;
    private static final long PROGRESS_THROTTLE_MS = 150L;

    static final class HttpResult {
        final int status;
        final Map<String, String> headers;
        final byte[] bodyBytes;

        HttpResult(int status, Map<String, String> headers, byte[] bodyBytes) {
            this.status = status;
            this.headers = headers;
            this.bodyBytes = bodyBytes;
        }
    }

    static final class FileDownloadResult {
        final long size;
        final String sha256;

        FileDownloadResult(long size, String sha256) {
            this.size = size;
            this.sha256 = sha256;
        }
    }

    interface DownloadProgressListener {
        void onProgress(long bytes, long totalBytes);
    }

    private final OkHttpClient baseClient;

    Wa2HttpClient() {
        this(
            new OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS)
                .writeTimeout(60, TimeUnit.SECONDS)
                .build()
        );
    }

    Wa2HttpClient(OkHttpClient baseClient) {
        this.baseClient = baseClient;
    }

    HttpResult executeRequest(
        String method,
        String rawUrl,
        @Nullable Map<String, String> headers,
        @Nullable byte[] bodyBytes,
        boolean followRedirects,
        int timeoutMs,
        int maxResponseBytes
    ) throws IOException {
        String upperMethod = method == null ? "GET" : method.trim().toUpperCase(Locale.ROOT);
        if (!Wa2HttpPolicy.isAllowedMethod(upperMethod)) {
            throw new IllegalArgumentException("Unsupported HTTP method: " + upperMethod);
        }
        Wa2HttpPolicy.validateHeaders(headers);
        boolean hasCreds = Wa2HttpPolicy.hasCredentialHeaders(headers);
        if (followRedirects && hasCreds) {
            throw new SecurityException("Following redirects is forbidden when credential headers are present");
        }
        URL currentUrl = Wa2HttpPolicy.validateUrl(rawUrl);

        int effectiveTimeout = Wa2HttpPolicy.clampTimeoutMs(timeoutMs);
        int effectiveMaxBytes = Wa2HttpPolicy.clampMaxResponseBytes(maxResponseBytes);

        OkHttpClient client = baseClient.newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(Math.min(effectiveTimeout, 30_000), TimeUnit.MILLISECONDS)
            .readTimeout(effectiveTimeout, TimeUnit.MILLISECONDS)
            .writeTimeout(effectiveTimeout, TimeUnit.MILLISECONDS)
            .build();

        for (int hop = 0; ; hop++) {
            Request request = buildOkHttpRequest(upperMethod, currentUrl.toString(), headers, bodyBytes);
            try (Response response = client.newCall(request).execute()) {
                int status = response.code();
                if (Wa2HttpPolicy.isRedirectStatus(status) && followRedirects && !hasCreds) {
                    if (hop >= Wa2HttpPolicy.MAX_REDIRECTS) {
                        throw new IOException("Too many redirects (>" + Wa2HttpPolicy.MAX_REDIRECTS + ")");
                    }
                    String location = response.header("Location");
                    currentUrl = Wa2HttpPolicy.validateRedirectTransition(currentUrl, location, headers);
                    if ((status == 301 || status == 302 || status == 303)
                        && !"GET".equals(upperMethod)
                        && !"HEAD".equals(upperMethod)) {
                        upperMethod = "GET";
                        bodyBytes = null;
                    }
                    continue;
                }

                Map<String, String> respHeaders = extractLowercaseHeaders(response.headers());
                byte[] respBody = "HEAD".equals(upperMethod)
                    ? new byte[0]
                    : readBoundedBody(response.body(), effectiveMaxBytes);
                return new HttpResult(status, respHeaders, respBody);
            }
        }
    }

    /**
     * Streaming resumable {@code .part} download.
     * Follows {@code <= 5} HTTPS-only (or localhost cleartext) redirects ONLY when no credential
     * headers are present, verifies {@code expectedSize} and optional {@code expectedSha256},
     * and atomically moves {@code .part} -&gt; {@code destFile}.
     */
    FileDownloadResult downloadFileWithResume(
        String rawUrl,
        File destFile,
        boolean resume,
        long expectedSize,
        @Nullable String expectedSha256,
        @Nullable Map<String, String> headers,
        @Nullable AtomicBoolean cancelFlag,
        @Nullable AtomicReference<Call> activeCallRef,
        @Nullable DownloadProgressListener progressListener
    ) throws IOException {
        Wa2HttpPolicy.validateHeaders(headers);
        boolean hasCreds = Wa2HttpPolicy.hasCredentialHeaders(headers);
        URL startUrl = Wa2HttpPolicy.validateUrl(rawUrl);

        if (expectedSha256 != null && !expectedSha256.trim().isEmpty()
            && !ApkUpdaterSupport.isValidHex64(expectedSha256)) {
            throw new SecurityException("Invalid expected SHA-256 digest");
        }

        File parent = destFile.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs() && !parent.exists()) {
            throw new IOException("Cannot create download parent directory");
        }
        File partFile = new File(destFile.getParentFile(), destFile.getName() + ".part");
        File etagFile = new File(destFile.getParentFile(), destFile.getName() + ".part.etag");
        boolean hasExpectedSha = expectedSha256 != null && !expectedSha256.trim().isEmpty();
        long existingBytes = 0L;
        if (resume && partFile.isFile()) {
            long len = partFile.length();
            if (len > 0L && (expectedSize <= 0L || len <= expectedSize)) {
                existingBytes = len;
            } else {
                //noinspection ResultOfMethodCallIgnored
                partFile.delete();
                //noinspection ResultOfMethodCallIgnored
                etagFile.delete();
            }
        } else {
            if (partFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                partFile.delete();
            }
            if (etagFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                etagFile.delete();
            }
        }

        // Fast path: resumed .part already reached exact expectedSize -> ONLY finalize when verified by SHA-256.
        if (resume && expectedSize > 0L && existingBytes == expectedSize) {
            if (hasExpectedSha) {
                String sha = hashFileSha256(partFile);
                try {
                    verifyDigestIfExpected(sha, expectedSha256);
                } catch (SecurityException digestErr) {
                    // Discard corrupt complete .part so retries start cleanly instead of looping forever.
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    //noinspection ResultOfMethodCallIgnored
                    etagFile.delete();
                    throw digestErr;
                }
                Wa2FileAccessGuard.moveReplaceExisting(partFile, destFile);
                //noinspection ResultOfMethodCallIgnored
                etagFile.delete();
                if (progressListener != null) {
                    progressListener.onProgress(expectedSize, expectedSize);
                }
                return new FileDownloadResult(expectedSize, sha);
            }
            // Without SHA-256 we cannot trust a pre-existing complete .part; restart cleanly.
            existingBytes = 0L;
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
            //noinspection ResultOfMethodCallIgnored
            etagFile.delete();
        }

        String savedIfRange = existingBytes > 0L ? readSmallTokenFile(etagFile) : null;

        OkHttpClient client = baseClient.newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build();

        URL currentUrl = startUrl;
        Response finalResponse = null;
        boolean restartedFromZero = false;
        try {
            for (int hop = 0; ; hop++) {
                checkNotCancelled(cancelFlag);
                Map<String, String> reqHeaders = new HashMap<>();
                if (headers != null) {
                    reqHeaders.putAll(headers);
                }
                reqHeaders.put("Accept-Encoding", "identity");
                if (existingBytes > 0L) {
                    reqHeaders.put("Range", "bytes=" + existingBytes + "-");
                    if (savedIfRange != null && !hasHeaderCaseInsensitive(reqHeaders, "If-Range")) {
                        reqHeaders.put("If-Range", savedIfRange);
                    }
                }
                Request req = buildOkHttpRequest("GET", currentUrl.toString(), reqHeaders, null);
                Call call = client.newCall(req);
                if (activeCallRef != null) activeCallRef.set(call);
                Response resp = call.execute();
                int status = resp.code();

                if (Wa2HttpPolicy.isRedirectStatus(status)) {
                    String location = resp.header("Location");
                    resp.close();
                    if (hasCreds) {
                        throw new SecurityException("Refusing redirect when credential headers are present");
                    }
                    if (hop >= Wa2HttpPolicy.MAX_REDIRECTS) {
                        throw new IOException("Too many redirects (>" + Wa2HttpPolicy.MAX_REDIRECTS + ")");
                    }
                    currentUrl = Wa2HttpPolicy.validateRedirectTransition(currentUrl, location, headers);
                    continue;
                }

                if (status == 416 && existingBytes > 0L && !restartedFromZero) {
                    resp.close();
                    // Server rejected Range; restart cleanly from 0.
                    restartedFromZero = true;
                    existingBytes = 0L;
                    savedIfRange = null;
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    //noinspection ResultOfMethodCallIgnored
                    etagFile.delete();
                    hop = -1;
                    continue;
                }

                if (status == 206 && existingBytes > 0L) {
                    ContentRange cr = parseContentRange(resp.header("Content-Range"));
                    boolean rangeAligned = cr != null
                        && cr.start == existingBytes
                        && (expectedSize <= 0L || cr.total <= 0L || cr.total == expectedSize);
                    if (!rangeAligned) {
                        resp.close();
                        if (restartedFromZero) {
                            throw new IOException("Misaligned HTTP 206 Content-Range on resume");
                        }
                        restartedFromZero = true;
                        existingBytes = 0L;
                        savedIfRange = null;
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                        //noinspection ResultOfMethodCallIgnored
                        etagFile.delete();
                        hop = -1;
                        continue;
                    }
                }

                if (status != 200 && status != 206) {
                    resp.close();
                    throw new IOException("Download failed (HTTP " + status + ")");
                }
                finalResponse = resp;
                break;
            }

            int status = finalResponse.code();
            boolean appending = (status == 206 && existingBytes > 0L);
            if (!appending) {
                existingBytes = 0L;
                //noinspection ResultOfMethodCallIgnored
                etagFile.delete();
            }

            String validator = pickIfRangeValidator(
                finalResponse.header("ETag"),
                finalResponse.header("Last-Modified")
            );
            if (validator != null) {
                writeSmallTokenFile(etagFile, validator);
            }

            ResponseBody body = finalResponse.body();
            if (body == null) {
                throw new IOException("Empty download response body");
            }
            long contentLength = body.contentLength();
            long totalBytes = expectedSize > 0L
                ? expectedSize
                : (contentLength > 0L ? existingBytes + contentLength : -1L);

            MessageDigest md = newSha256();
            if (appending && existingBytes > 0L) {
                feedFileToDigest(partFile, md);
            }

            long written = existingBytes;
            long lastNotifyMs = 0L;
            try (InputStream in = body.byteStream();
                 FileOutputStream out = new FileOutputStream(partFile, appending)) {
                byte[] buf = new byte[BUFFER_SIZE];
                int n;
                while ((n = in.read(buf)) >= 0) {
                    checkNotCancelled(cancelFlag);
                    if (n == 0) continue;
                    out.write(buf, 0, n);
                    md.update(buf, 0, n);
                    written += n;
                    if (expectedSize > 0L && written > expectedSize) {
                        throw new IOException("Downloaded bytes exceeded expectedSize (" + expectedSize + ")");
                    }
                    if (progressListener != null) {
                        long now = System.currentTimeMillis();
                        if (now - lastNotifyMs >= PROGRESS_THROTTLE_MS
                            || (totalBytes > 0L && written >= totalBytes)) {
                            lastNotifyMs = now;
                            progressListener.onProgress(written, totalBytes);
                        }
                    }
                }
                out.flush();
                out.getFD().sync();
            }

            checkNotCancelled(cancelFlag);
            if (expectedSize > 0L && written != expectedSize) {
                throw new IOException("Incomplete download (" + written + " of " + expectedSize + " bytes)");
            }
            String actualSha = ApkUpdaterSupport.bytesToHexLower(md.digest());
            try {
                verifyDigestIfExpected(actualSha, expectedSha256);
            } catch (SecurityException digestErr) {
                // Discard corrupt .part on SHA-256 mismatch so next retry starts fresh.
                //noinspection ResultOfMethodCallIgnored
                partFile.delete();
                //noinspection ResultOfMethodCallIgnored
                etagFile.delete();
                throw digestErr;
            }

            Wa2FileAccessGuard.moveReplaceExisting(partFile, destFile);
            //noinspection ResultOfMethodCallIgnored
            etagFile.delete();
            if (progressListener != null) {
                progressListener.onProgress(written, totalBytes > 0L ? totalBytes : written);
            }
            return new FileDownloadResult(written, actualSha);
        } catch (IOException e) {
            if (cancelFlag != null && cancelFlag.get()) {
                throw new IOException("Download cancelled", e);
            }
            throw e;
        } finally {
            if (activeCallRef != null) activeCallRef.set(null);
            if (finalResponse != null) {
                try {
                    finalResponse.close();
                } catch (Throwable ignored) {}
            }
        }
    }

    private static Request buildOkHttpRequest(
        String method,
        String url,
        @Nullable Map<String, String> headers,
        @Nullable byte[] bodyBytes
    ) {
        Request.Builder rb = new Request.Builder().url(url);
        String contentType = null;
        if (headers != null) {
            for (Map.Entry<String, String> entry : headers.entrySet()) {
                if ("content-type".equalsIgnoreCase(entry.getKey())) {
                    contentType = entry.getValue();
                }
                rb.header(entry.getKey(), entry.getValue());
            }
        }
        RequestBody body = null;
        if (bodyBytes != null) {
            MediaType mt = contentType != null ? MediaType.parse(contentType) : null;
            body = RequestBody.create(bodyBytes, mt);
        } else if ("POST".equals(method) || "PUT".equals(method)) {
            body = RequestBody.create(new byte[0], null);
        }
        rb.method(method, body);
        return rb.build();
    }

    private static Map<String, String> extractLowercaseHeaders(Headers headers) {
        Map<String, String> map = new HashMap<>();
        for (int i = 0; i < headers.size(); i++) {
            String name = headers.name(i).toLowerCase(Locale.ROOT);
            String value = headers.value(i);
            String existing = map.get(name);
            map.put(name, existing == null ? value : existing + ", " + value);
        }
        return Collections.unmodifiableMap(map);
    }

    private static byte[] readBoundedBody(@Nullable ResponseBody body, int maxBytes) throws IOException {
        if (body == null) return new byte[0];
        long declared = body.contentLength();
        if (declared > maxBytes) {
            throw new IOException("HTTP response exceeded maxResponseBytes (" + maxBytes + ")");
        }
        try (InputStream in = body.byteStream();
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16 * 1024];
            int total = 0;
            int n;
            while ((n = in.read(buf)) >= 0) {
                if (n == 0) continue;
                total += n;
                if (total > maxBytes) {
                    throw new IOException("HTTP response exceeded maxResponseBytes (" + maxBytes + ")");
                }
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        }
    }

    private static void checkNotCancelled(@Nullable AtomicBoolean cancelFlag) throws IOException {
        if (cancelFlag != null && cancelFlag.get()) {
            throw new IOException("Download cancelled");
        }
    }

    private static void verifyDigestIfExpected(String actualSha, @Nullable String expectedSha) {
        if (expectedSha == null || expectedSha.trim().isEmpty()) return;
        String expectedLower = expectedSha.trim().toLowerCase(Locale.ROOT);
        if (!MessageDigest.isEqual(
            actualSha.getBytes(StandardCharsets.US_ASCII),
            expectedLower.getBytes(StandardCharsets.US_ASCII)
        )) {
            throw new SecurityException("Download SHA-256 verification failed");
        }
    }

    private static String hashFileSha256(File file) throws IOException {
        MessageDigest md = newSha256();
        feedFileToDigest(file, md);
        return ApkUpdaterSupport.bytesToHexLower(md.digest());
    }

    private static void feedFileToDigest(File file, MessageDigest md) throws IOException {
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[BUFFER_SIZE];
            int n;
            while ((n = in.read(buf)) >= 0) {
                if (n > 0) md.update(buf, 0, n);
            }
        }
    }

    static final class ContentRange {
        final long start;
        final long end;
        final long total; // -1 if '*'

        ContentRange(long start, long end, long total) {
            this.start = start;
            this.end = end;
            this.total = total;
        }
    }

    /** Parses RFC 9110 {@code Content-Range: bytes S-E/T} (or {@code /*}). Returns null if malformed. */
    @Nullable
    static ContentRange parseContentRange(@Nullable String header) {
        if (header == null) return null;
        String trimmed = header.trim();
        if (!trimmed.toLowerCase(Locale.ROOT).startsWith("bytes ")) return null;
        String rest = trimmed.substring(6).trim();
        int slash = rest.indexOf('/');
        int dash = rest.indexOf('-');
        if (dash <= 0 || slash <= dash + 1) return null;
        try {
            long start = Long.parseLong(rest.substring(0, dash).trim());
            long end = Long.parseLong(rest.substring(dash + 1, slash).trim());
            String totalStr = rest.substring(slash + 1).trim();
            long total = "*".equals(totalStr) ? -1L : Long.parseLong(totalStr);
            if (start < 0L || end < start) return null;
            if (total >= 0L && end >= total) return null;
            return new ContentRange(start, end, total);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    @Nullable
    private static String pickIfRangeValidator(@Nullable String etag, @Nullable String lastModified) {
        if (etag != null) {
            String t = etag.trim();
            // RFC 9110 §13.1.5: If-Range requires a strong validator (no weak "W/" ETags).
            if (!t.isEmpty() && !t.startsWith("W/") && !Wa2HttpPolicy.hasControlChars(t)) {
                return t;
            }
        }
        if (lastModified != null) {
            String lm = lastModified.trim();
            if (!lm.isEmpty() && !Wa2HttpPolicy.hasControlChars(lm)) {
                return lm;
            }
        }
        return null;
    }

    private static boolean hasHeaderCaseInsensitive(Map<String, String> headers, String name) {
        for (String k : headers.keySet()) {
            if (k != null && k.equalsIgnoreCase(name)) return true;
        }
        return false;
    }

    @Nullable
    private static String readSmallTokenFile(File file) {
        if (!file.isFile() || file.length() <= 0L || file.length() > 512L) return null;
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[(int) file.length()];
            int n = in.read(buf);
            if (n <= 0) return null;
            String s = new String(buf, 0, n, StandardCharsets.UTF_8).trim();
            return s.isEmpty() || Wa2HttpPolicy.hasControlChars(s) ? null : s;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static void writeSmallTokenFile(File file, String value) {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(value.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Throwable ignored) {}
    }

    private static MessageDigest newSha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
