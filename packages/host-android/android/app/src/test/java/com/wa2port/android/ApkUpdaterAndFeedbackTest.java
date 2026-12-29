package com.wa2port.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class ApkUpdaterAndFeedbackTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void apkUpdaterSupport_downloadsVerifiesSha256AndManifestAndRejectsHtml() throws Exception {
        byte[] validApk = buildFakeApkBytes();
        String sha = ApkUpdaterSupport.bytesToHexLower(
            MessageDigest.getInstance("SHA-256").digest(validApk)
        );
        Map<String, String> parsedSums = ApkUpdaterSupport.parseSha256Sums(
            sha + "  dist/wa2port-v2.0.0-release.apk\n"
        );
        assertEquals(sha, parsedSums.get("wa2port-v2.0.0-release.apk"));

        try (TinyHttpTestServer server = new TinyHttpTestServer(req -> {
            if ("/wa2port-v2.0.0-release.apk".equals(req.path)) {
                return new TinyHttpTestServer.Response(200, "OK", validApk)
                    .header("Content-Type", "application/vnd.android.package-archive");
            }
            if ("/html".equals(req.path)) {
                return new TinyHttpTestServer.Response(
                    200,
                    "OK",
                    "<html>Error</html>".getBytes(StandardCharsets.UTF_8)
                ).header("Content-Type", "text/html; charset=utf-8");
            }
            return new TinyHttpTestServer.Response(404, "Not Found", new byte[0]);
        })) {
            String base = server.baseUrl();
            File updatesDir = tmp.newFolder("updates");
            ApkUpdaterSupport strictSupport = new ApkUpdaterSupport();
            // Enforce ALLOWED_HOSTS: untrusted HTTPS hosts rejected; GitHub release hosts accepted.
            assertThrows(
                SecurityException.class,
                () -> strictSupport.validateAllowedUrl(new java.net.URL("https://evil.example.com/wa2port.apk"))
            );
            strictSupport.validateAllowedUrl(
                new java.net.URL("https://github.com/codescv/wa2port/releases/download/v2.0.0/wa2port-v2.0.0-release.apk")
            );
            strictSupport.validateAllowedUrl(
                new java.net.URL("https://objects.githubusercontent.com/some-asset")
            );

            ApkUpdaterSupport support = new ApkUpdaterSupport(true);
            ApkUpdaterSupport.DownloadResult res = support.downloadAndVerifyApk(
                updatesDir,
                base + "/wa2port-v2.0.0-release.apk",
                "2.0.0",
                validApk.length,
                sha,
                null,
                "wa2port-v2.0.0-release.apk",
                null,
                null
            );
            assertEquals(validApk.length, res.sizeBytes);
            assertEquals(sha, res.sha256Hex);
            assertNotNull(ApkUpdaterSupport.resolveSafeCachedApk(updatesDir, res.apkFile.getAbsolutePath()));
            assertNull(ApkUpdaterSupport.resolveSafeCachedApk(updatesDir, "/etc/passwd"));

            // HTML error page rejected.
            assertThrows(
                Exception.class,
                () -> support.downloadAndVerifyApk(
                    updatesDir,
                    base + "/html",
                    "2.0.0",
                    -1,
                    null,
                    null,
                    null,
                    null,
                    null
                )
            );
        }
    }

    @Test
    public void directInstallCoordinator_managesPermissionHandoffAndRestore() {
        DirectInstallCoordinator coord = new DirectInstallCoordinator();
        assertEquals(
            DirectInstallCoordinator.Action.REQUEST_PERMISSION,
            coord.onApkReady("/cache/updates/wa2port-2.0.0.apk", false)
        );
        assertTrue(coord.hasPending());
        assertNull(coord.consumePendingIfReady(false, p -> true));
        assertEquals("/cache/updates/wa2port-2.0.0.apk", coord.consumePendingIfReady(true, p -> true));
        assertNull(coord.getPendingApkPath());

        coord.restorePendingIfEmpty("/cache/updates/wa2port-2.0.0.apk");
        assertEquals(DirectInstallCoordinator.Action.LAUNCH_INSTALLER, coord.onAppForegrounded(true, true));
    }

    @Test
    public void feedbackEmailTargetResolver_filtersResolversAndSelectsExplicitAction() {
        FeedbackEmailTargetResolver.ResolvedActivity sysResolver =
            new FeedbackEmailTargetResolver.ResolvedActivity("com.oplus.resolver", "OplusResolverActivity");
        FeedbackEmailTargetResolver.ResolvedActivity gmail =
            new FeedbackEmailTargetResolver.ResolvedActivity("com.google.android.gm", "ComposeActivityGmail");
        FeedbackEmailTargetResolver.ResolvedActivity k9 =
            new FeedbackEmailTargetResolver.ResolvedActivity("com.fsck.k9", "MessageCompose");

        assertTrue(FeedbackEmailTargetResolver.isSystemResolver(sysResolver));
        assertNull(FeedbackEmailTargetResolver.defaultEmailPackage(sysResolver, Arrays.asList(gmail, k9)));

        List<FeedbackEmailTargetResolver.ComposeTarget> multi =
            FeedbackEmailTargetResolver.resolveComposeTargets(
                k9,
                Arrays.asList(gmail, k9),
                Arrays.asList("text/plain", "image/png"),
                (pkg, action, mime) -> {
                    if (FeedbackEmailTargetResolver.ACTION_SEND_MULTIPLE.equals(action)
                        && "com.fsck.k9".equals(pkg)) {
                        return Collections.singletonList(k9);
                    }
                    return Collections.emptyList();
                }
            );
        assertEquals(1, multi.size());
        assertEquals("com.fsck.k9", multi.get(0).packageName);
        assertEquals(FeedbackEmailTargetResolver.ACTION_SEND_MULTIPLE, multi.get(0).action);
        assertEquals("*/*", multi.get(0).mimeType);

        // Mailto recipient sanitization blocks query/header injection.
        assertEquals("user@example.com", FeedbackEmailTargetResolver.sanitizeMailtoRecipient(" user@example.com "));
        assertNull(FeedbackEmailTargetResolver.sanitizeMailtoRecipient("user@example.com?cc=evil@example.com"));
        assertNull(FeedbackEmailTargetResolver.sanitizeMailtoRecipient("user@example.com&bcc=evil@example.com"));
        assertNull(FeedbackEmailTargetResolver.sanitizeMailtoRecipient("bad\r\n@example.com"));
    }

    private static byte[] buildFakeApkBytes() throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (ZipOutputStream zos = new ZipOutputStream(bos)) {
            zos.putNextEntry(new ZipEntry("AndroidManifest.xml"));
            byte[] payload = new byte[2048];
            int state = 0x12345678;
            for (int i = 0; i < payload.length; i++) {
                state = state * 1664525 + 1013904223;
                payload[i] = (byte) (state >>> 24);
            }
            zos.write(payload);
            zos.closeEntry();
        }
        return bos.toByteArray();
    }
}
