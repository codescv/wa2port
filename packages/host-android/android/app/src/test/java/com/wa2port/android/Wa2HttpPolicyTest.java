package com.wa2port.android;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileOutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class Wa2HttpPolicyTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private TinyHttpTestServer server;
    private String baseUrl;
    private byte[] payload;
    private String payloadSha256;

    @Before
    public void setUp() throws Exception {
        payload = new byte[4096];
        for (int i = 0; i < payload.length; i++) payload[i] = (byte) (i & 0xFF);
        payloadSha256 = ApkUpdaterSupport.bytesToHexLower(
            MessageDigest.getInstance("SHA-256").digest(payload)
        );

        server = new TinyHttpTestServer(req -> {
            if ("/ok".equals(req.path)) {
                return new TinyHttpTestServer.Response(
                    200,
                    "OK",
                    "hello-android-http".getBytes(StandardCharsets.UTF_8)
                ).header("X-Test-Header", "ok");
            }
            if ("/dav".equals(req.path)) {
                if ("PROPFIND".equals(req.method)) {
                    return new TinyHttpTestServer.Response(
                        207,
                        "Multi-Status",
                        "<d:multistatus xmlns:d=\"DAV:\"/>".getBytes(StandardCharsets.UTF_8)
                    );
                }
                return new TinyHttpTestServer.Response(405, "Method Not Allowed", new byte[0]);
            }
            if ("/redir".equals(req.path)) {
                return new TinyHttpTestServer.Response(302, "Found", new byte[0])
                    .header("Location", "/ok");
            }
            if ("/method-echo".equals(req.path)) {
                return new TinyHttpTestServer.Response(
                    200,
                    "OK",
                    req.method.getBytes(StandardCharsets.UTF_8)
                );
            }
            if ("/post-redir".equals(req.path)) {
                return new TinyHttpTestServer.Response(302, "Found", new byte[0])
                    .header("Location", "/method-echo");
            }
            if ("/misaligned-range".equals(req.path)) {
                String range = req.headers.get("range");
                if (range != null && range.startsWith("bytes=")) {
                    // Intentionally return misaligned Content-Range start=0 while client asked for start=1024.
                    return new TinyHttpTestServer.Response(206, "Partial Content", Arrays.copyOfRange(payload, 0, 1024))
                        .header("Content-Range", "bytes 0-1023/" + payload.length);
                }
                return new TinyHttpTestServer.Response(200, "OK", payload)
                    .header("ETag", "\"v2-etag\"");
            }
            if ("/fail-500".equals(req.path)) {
                return new TinyHttpTestServer.Response(500, "Internal Server Error", new byte[0]);
            }
            if ("/loop".equals(req.path)) {
                return new TinyHttpTestServer.Response(302, "Found", new byte[0])
                    .header("Location", "/loop");
            }
            if ("/big".equals(req.path)) {
                return new TinyHttpTestServer.Response(200, "OK", new byte[2048]);
            }
            if ("/file".equals(req.path)) {
                String range = req.headers.get("range");
                if (range != null && range.startsWith("bytes=")) {
                    int dash = range.indexOf('-');
                    int start = Integer.parseInt(range.substring(6, dash));
                    byte[] slice = Arrays.copyOfRange(payload, start, payload.length);
                    return new TinyHttpTestServer.Response(206, "Partial Content", slice)
                        .header(
                            "Content-Range",
                            "bytes " + start + "-" + (payload.length - 1) + "/" + payload.length
                        );
                }
                return new TinyHttpTestServer.Response(200, "OK", payload);
            }
            if ("/file-redir".equals(req.path)) {
                return new TinyHttpTestServer.Response(302, "Found", new byte[0])
                    .header("Location", "/file");
            }
            return new TinyHttpTestServer.Response(404, "Not Found", new byte[0]);
        });
        baseUrl = server.baseUrl();
    }

    @After
    public void tearDown() throws Exception {
        if (server != null) server.close();
    }

    @Test
    public void validateUrl_enforcesHttpsExceptLocalCleartext() {
        assertEquals("https", Wa2HttpPolicy.validateUrl("https://api.github.com/repos/a/b").getProtocol());
        assertEquals("localhost", Wa2HttpPolicy.validateUrl("http://localhost:8080/a").getHost());
        assertEquals("127.0.0.1", Wa2HttpPolicy.validateUrl("http://127.0.0.1:8080/a").getHost());
        assertEquals("10.0.2.2", Wa2HttpPolicy.validateUrl("http://10.0.2.2:8080/a").getHost());

        assertThrows(SecurityException.class, () -> Wa2HttpPolicy.validateUrl("http://example.com/a"));
        assertThrows(SecurityException.class, () -> Wa2HttpPolicy.validateUrl("file:///etc/passwd"));
        assertThrows(SecurityException.class, () -> Wa2HttpPolicy.validateUrl("https://user:pass@example.com/a"));
        assertThrows(SecurityException.class, () -> Wa2HttpPolicy.validateUrl("https://example.com/a\r\nb"));
    }

    @Test
    public void redirectPolicy_forbidsCredentialRedirectsAndHttpsDowngrade() throws Exception {
        assertTrue(Wa2HttpPolicy.hasCredentialHeaders(Collections.singletonMap("Authorization", "Bearer x")));
        assertTrue(Wa2HttpPolicy.hasCredentialHeaders(Collections.singletonMap("x-goog-api-key", "k")));
        assertTrue(Wa2HttpPolicy.hasCredentialHeaders(Collections.singletonMap("API-Key", "k")));
        assertTrue(Wa2HttpPolicy.hasCredentialHeaders(Collections.singletonMap("Cookie", "a=1")));
        assertFalse(Wa2HttpPolicy.hasCredentialHeaders(Collections.singletonMap("Accept", "application/json")));

        assertThrows(
            SecurityException.class,
            () -> Wa2HttpPolicy.validateRedirectTransition(
                new URL("https://github.com/a"),
                "https://objects.githubusercontent.com/b",
                Collections.singletonMap("Authorization", "Bearer secret")
            )
        );
        assertThrows(
            SecurityException.class,
            () -> Wa2HttpPolicy.validateRedirectTransition(
                new URL("https://github.com/a"),
                "http://127.0.0.1/b",
                null
            )
        );
    }

    @Test
    public void httpClient_handlesMethodsRedirectsSizeCapAndResumableDownload() throws Exception {
        Wa2HttpClient client = new Wa2HttpClient();

        Wa2HttpClient.HttpResult ok = client.executeRequest("GET", baseUrl + "/ok", null, null, false, 10_000, 1024);
        assertEquals(200, ok.status);
        assertEquals("hello-android-http", new String(ok.bodyBytes, StandardCharsets.UTF_8));
        assertEquals("ok", ok.headers.get("x-test-header"));

        // WebDAV PROPFIND supported natively by OkHttp.
        Wa2HttpClient.HttpResult dav = client.executeRequest("PROPFIND", baseUrl + "/dav", null, new byte[0], false, 10_000, 1024);
        assertEquals(207, dav.status);

        // Default followRedirects=false returns 302 directly.
        Wa2HttpClient.HttpResult redir = client.executeRequest("GET", baseUrl + "/redir", null, null, false, 10_000, 1024);
        assertEquals(302, redir.status);

        // followRedirects=true with credentials is forbidden!
        Map<String, String> authHeaders = new HashMap<>();
        authHeaders.put("Authorization", "Bearer secret-token");
        assertThrows(
            SecurityException.class,
            () -> client.executeRequest("GET", baseUrl + "/redir", authHeaders, null, true, 10_000, 1024)
        );

        // maxResponseBytes enforced.
        assertThrows(
            Exception.class,
            () -> client.executeRequest("GET", baseUrl + "/big", null, null, false, 10_000, 512)
        );

        // Resumable .part download across redirect with SHA-256 verification.
        File dest = new File(tmp.getRoot(), "ai_pack/test.bin");
        dest.getParentFile().mkdirs();
        File part = new File(dest.getParentFile(), dest.getName() + ".part");
        try (FileOutputStream fos = new FileOutputStream(part)) {
            fos.write(payload, 0, 1024);
        }
        Wa2HttpClient.FileDownloadResult dl = client.downloadFileWithResume(
            baseUrl + "/file-redir",
            dest,
            true,
            payload.length,
            payloadSha256,
            null,
            new AtomicBoolean(false),
            new AtomicReference<>(),
            null
        );
        assertEquals(payload.length, dl.size);
        assertEquals(payloadSha256, dl.sha256);
        assertArrayEquals(payload, Files.readAllBytes(dest.toPath()));
        assertFalse(part.exists());

        // Download with credentials refuses redirect.
        File dest2 = new File(tmp.getRoot(), "ai_pack/blocked.bin");
        assertThrows(
            SecurityException.class,
            () -> client.downloadFileWithResume(
                baseUrl + "/file-redir",
                dest2,
                false,
                -1,
                null,
                authHeaders,
                new AtomicBoolean(false),
                new AtomicReference<>(),
                null
            )
        );

        // Download loop >5 redirects fails.
        assertThrows(
            Exception.class,
            () -> client.downloadFileWithResume(
                baseUrl + "/loop",
                dest2,
                false,
                -1,
                null,
                null,
                new AtomicBoolean(false),
                new AtomicReference<>(),
                null
            )
        );

        // 301/302 on POST switches method to GET (like 303).
        Wa2HttpClient.HttpResult postRedir = client.executeRequest(
            "POST",
            baseUrl + "/post-redir",
            null,
            "body".getBytes(StandardCharsets.UTF_8),
            true,
            10_000,
            1024
        );
        assertEquals(200, postRedir.status);
        assertEquals("GET", new String(postRedir.bodyBytes, StandardCharsets.UTF_8));

        // Misaligned HTTP 206 Content-Range restarts cleanly from byte 0 instead of corrupting output.
        File destMis = new File(tmp.getRoot(), "ai_pack/misaligned.bin");
        File partMis = new File(destMis.getParentFile(), destMis.getName() + ".part");
        try (FileOutputStream fos = new FileOutputStream(partMis)) {
            fos.write(new byte[1024]);
        }
        Wa2HttpClient.FileDownloadResult misRes = client.downloadFileWithResume(
            baseUrl + "/misaligned-range",
            destMis,
            true,
            payload.length,
            null,
            null,
            new AtomicBoolean(false),
            new AtomicReference<>(),
            null
        );
        assertEquals(payload.length, misRes.size);
        assertArrayEquals(payload, Files.readAllBytes(destMis.toPath()));

        // Wa2HttpPolicy clamps maxResponseBytes <= 64 MiB and timeoutMs <= 300s.
        assertEquals(Wa2HttpPolicy.MAX_ALLOWED_RESPONSE_BYTES, Wa2HttpPolicy.clampMaxResponseBytes(Integer.MAX_VALUE));
        assertEquals(Wa2HttpPolicy.MAX_TIMEOUT_MS, Wa2HttpPolicy.clampTimeoutMs(Integer.MAX_VALUE));
    }

    @Test
    public void filesystemOps_downloadFileEnforcesPolicyAndPreservesTargetOnFailure() throws Exception {
        File filesDir = tmp.newFolder("fsroot");
        Wa2FilesystemOps ops = new Wa2FilesystemOps(filesDir);
        ops.writeFile("saves/slot_01.json", "DATA", "{\"keep\":true}", "utf8", true);

        // Failed download onto an existing target MUST NOT delete existing target!
        assertThrows(
            Wa2FilesystemOps.FilesystemException.class,
            () -> ops.downloadFile(
                baseUrl + "/fail-500",
                "saves/slot_01.json",
                "DATA",
                true,
                null,
                null,
                null,
                null
            )
        );
        assertEquals("{\"keep\":true}", ops.readFile("saves/slot_01.json", "DATA", "utf8"));

        // Credentialed redirect is refused on Filesystem.downloadFile too.
        Map<String, String> authHeaders = Collections.singletonMap("Authorization", "Bearer secret");
        assertThrows(
            Wa2FilesystemOps.FilesystemException.class,
            () -> ops.downloadFile(
                baseUrl + "/redir",
                "saves/other.txt",
                "DATA",
                true,
                authHeaders,
                null,
                null,
                null
            )
        );

        // Cleartext non-localhost URL and userinfo URL are refused.
        assertThrows(
            Wa2FilesystemOps.FilesystemException.class,
            () -> ops.downloadFile("http://example.com/a.bin", "saves/x.bin", "DATA", true, null, null, null, null)
        );
        assertThrows(
            Wa2FilesystemOps.FilesystemException.class,
            () -> ops.downloadFile("https://user:pass@example.com/a.bin", "saves/x.bin", "DATA", true, null, null, null, null)
        );
    }

    @Test
    public void otaManager_throttlesPassiveSyncOncePerLaunchAnd6Hours() throws Exception {
        File otaDir = tmp.newFolder("ota");
        com.wa2port.android.ota.VibeOtaConfig cfg = new com.wa2port.android.ota.VibeOtaConfig(
            "com.wa2port.android",
            "2.0.0",
            1,
            "https://github.com/codescv/wa2port/releases/download/ota-latest/ota-manifest.json",
            "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE5AM9gsz5yQJJhCYNXrglKKusZ/6puH+Kz+h02u4Ir6N/9SZWzjWLcDLIbQWaZvimVNYvHmCdS+SjgMfyJBemtw==",
            Arrays.asList("github.com", "objects.githubusercontent.com"),
            otaDir
        );
        long t0 = 1_700_000_000_000L;
        com.wa2port.android.ota.VibeOtaManager mgr1 = new com.wa2port.android.ota.VibeOtaManager(cfg, null, null);
        // First claim in launch 1 succeeds; second claim in same launch is blocked.
        assertTrue(mgr1.tryClaimPassiveSyncWindow(t0, com.wa2port.android.ota.VibeOtaManager.PASSIVE_SYNC_THROTTLE_MS));
        assertFalse(mgr1.tryClaimPassiveSyncWindow(t0 + 100_000_000L, com.wa2port.android.ota.VibeOtaManager.PASSIVE_SYNC_THROTTLE_MS));

        // Fresh launch within 6 hours is throttled by persisted ota-state.json.
        com.wa2port.android.ota.VibeOtaManager mgr2 = new com.wa2port.android.ota.VibeOtaManager(cfg, null, null);
        assertFalse(mgr2.tryClaimPassiveSyncWindow(t0 + 3L * 3600_000L, com.wa2port.android.ota.VibeOtaManager.PASSIVE_SYNC_THROTTLE_MS));

        // Fresh launch >= 6 hours later is permitted.
        com.wa2port.android.ota.VibeOtaManager mgr3 = new com.wa2port.android.ota.VibeOtaManager(cfg, null, null);
        assertTrue(mgr3.tryClaimPassiveSyncWindow(t0 + 6L * 3600_000L, com.wa2port.android.ota.VibeOtaManager.PASSIVE_SYNC_THROTTLE_MS));
    }
}
