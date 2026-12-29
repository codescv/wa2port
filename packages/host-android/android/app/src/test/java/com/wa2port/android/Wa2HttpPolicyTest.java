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
    }
}
