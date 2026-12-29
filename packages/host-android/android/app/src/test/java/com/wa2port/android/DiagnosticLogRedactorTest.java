package com.wa2port.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.TimeZone;
import org.junit.Test;

public class DiagnosticLogRedactorTest {
    @Test
    public void redact_isIdempotentAndStripsAllSensitiveCredentials() {
        String raw = "Authorization: Bearer super_secret_oauth_token_123456\n"
            + "Basic dXNlcjpwYXNzd29yZA==\n"
            + "https://alice:hunter2@dav.example.com/wa2port/\n"
            + "{\"geminiApiKey\":\"AIzaSyDummyKey1234567890abcdefg\",\"refresh_token\":\"1//0gSecretRefresh\"}\n"
            + "x-goog-api-key: my-proxy-secret-value\n"
            + "https://api.example.com/v1?key=secretQueryKey&code=oauthAuthCode123&ok=1\n"
            + "-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKY=\n-----END PRIVATE KEY-----";

        String once = DiagnosticLogRedactor.redact(raw);
        String twice = DiagnosticLogRedactor.redact(once);

        assertEquals(once, twice);
        assertFalse(once.contains("super_secret_oauth_token_123456"));
        assertFalse(once.contains("dXNlcjpwYXNzd29yZA=="));
        assertFalse(once.contains("hunter2"));
        assertFalse(once.contains("AIzaSyDummyKey1234567890abcdefg"));
        assertFalse(once.contains("1//0gSecretRefresh"));
        assertFalse(once.contains("my-proxy-secret-value"));
        assertFalse(once.contains("secretQueryKey"));
        assertFalse(once.contains("oauthAuthCode123"));
        assertFalse(once.contains("MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKY="));
        assertTrue(once.contains("ok=1"));
        assertTrue(once.contains("<redacted-private-key>"));
    }

    @Test
    public void diagLog_redactsEntriesAndRespectsExportBounds() {
        Wa2DiagLog log = new Wa2DiagLog(50, 16 * 1024, () -> 1_700_000_000_000L, TimeZone.getTimeZone("UTC"));
        log.record("NET", "Failed Authorization: Bearer topSecretBearerValue999");
        Wa2DiagLog.ExportOptions opts = new Wa2DiagLog.ExportOptions();
        opts.appVersion = "2.0.0";
        String exported = log.buildExport(opts, 1_700_000_000_000L);
        assertFalse(exported.contains("topSecretBearerValue999"));
        assertTrue(exported.contains("<redacted>"));
    }

    @Test
    public void logcatReader_drainsAndRedactsProcessOutput() {
        String fakeLogcat = "12-29 12:00:00.000  123  123 I WA2: ok\n"
            + "12-29 12:00:01.000  123  123 W WA2: token failed api_key=AIzaSySecretLogcatKey1234567890\n";
        AndroidLogcatReader reader = new AndroidLogcatReader(cmd -> new FakeProcess(fakeLogcat));
        List<String> lines = reader.readRecent(123, 100, 1000L);
        assertEquals(2, lines.size());
        assertFalse(lines.get(1).contains("AIzaSySecretLogcatKey1234567890"));
        assertTrue(lines.get(1).contains("<redacted>"));
    }

    private static final class FakeProcess extends Process {
        private final InputStream in;

        FakeProcess(String text) {
            this.in = new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8));
        }

        @Override public OutputStream getOutputStream() { return OutputStream.nullOutputStream(); }
        @Override public InputStream getInputStream() { return in; }
        @Override public InputStream getErrorStream() { return new ByteArrayInputStream(new byte[0]); }
        @Override public int waitFor() { return 0; }
        @Override public int exitValue() { return 0; }
        @Override public void destroy() {}
    }
}
