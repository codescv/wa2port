package com.wa2port.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class Wa2SecureAndMigrationTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void secureStore_encryptsWithRandomIvAndFallsBackReadOnlyToLegacySync() throws Exception {
        KeyGenerator kg = KeyGenerator.getInstance("AES");
        kg.init(256);
        SecretKey key = kg.generateKey();

        Map<String, String> backing = new HashMap<>();
        Wa2SecureStore.StorageBackend backend = new Wa2SecureStore.StorageBackend() {
            @Override public String getString(String k) { return backing.get(k); }
            @Override public void putString(String k, String v) { backing.put(k, v); }
            @Override public void remove(String k) { backing.remove(k); }
        };

        Wa2SecureStore store = new Wa2SecureStore(
            () -> key,
            backend,
            () -> "{\"refreshToken\":\"legacy-rt\"}",
            true
        );

        // Read-only legacy fallback before v2 key is written.
        assertEquals("{\"refreshToken\":\"legacy-rt\"}", store.get(Wa2SecureStore.CANONICAL_SYNC_OAUTH_KEY));
        assertFalse(backing.containsKey(Wa2SecureStore.CANONICAL_SYNC_OAUTH_KEY));

        store.set("ai.geminiApiKey", "AIzaSyTestKey12345678901234567890");
        String cipher1 = backing.get("ai.geminiApiKey");
        assertFalse(cipher1.contains("AIzaSyTestKey"));
        assertEquals("AIzaSyTestKey12345678901234567890", store.get("ai.geminiApiKey"));

        // Re-encrypting the same plaintext uses a fresh random IV.
        store.set("ai.geminiApiKey", "AIzaSyTestKey12345678901234567890");
        assertNotEquals(cipher1, backing.get("ai.geminiApiKey"));

        // Tampering with ciphertext fails GCM authentication.
        backing.put("ai.geminiApiKey", "AAAA" + cipher1.substring(4));
        assertThrows(Exception.class, () -> store.get("ai.geminiApiKey"));

        store.remove("ai.geminiApiKey");
        assertNull(store.get("ai.geminiApiKey"));
    }

    @Test
    public void legacyMigrator_exportsReadOnlySecretsWithoutMutatingDisk() throws Exception {
        File filesDir = tmp.newFolder("files");
        String rawSettings = "{\"bgmVolume\":55,\"ai\":{\"geminiApiKey\":\"g-key\",\"extraHeaders\":\"X-A: 1\",\"vertexApiKey\":\"v-key\"}}";
        File settingsFile = new File(filesDir, "settings.json");
        try (FileOutputStream fos = new FileOutputStream(settingsFile)) {
            fos.write(rawSettings.getBytes(StandardCharsets.UTF_8));
        }

        String syncJson = "{\"refreshToken\":\"rt\",\"webDav\":{\"serverUrl\":\"https://dav.example.com\",\"password\":\"pw\",\"connected\":true}}";
        Wa2LegacyMigrator.ExportPayload exp =
            Wa2LegacyMigrator.exportLegacyFromSources(filesDir, syncJson, "agent@example.com");

        assertTrue(exp.hasLegacyData);
        assertEquals(rawSettings, exp.settingsJson);
        assertEquals("g-key", exp.secrets.get("ai.geminiApiKey"));
        assertEquals("X-A: 1", exp.secrets.get("ai.extraHeaders"));
        assertEquals("v-key", exp.secrets.get("ai.vertexApiKey"));
        assertEquals(syncJson, exp.secrets.get("sync.oauthCredentialsJson"));
        assertTrue(exp.secrets.get("sync.webdavCredentialsJson").contains("dav.example.com"));
        assertEquals("agent@example.com", exp.agentFeedbackEmail);

        // Strictly read-only: settings.json on disk is untouched.
        assertEquals(
            rawSettings,
            new String(Files.readAllBytes(settingsFile.toPath()), StandardCharsets.UTF_8)
        );
    }

    @Test
    public void oauthSessionBridge_deliversMatchingSchemeAndRejectsMismatch() {
        AtomicReference<String> gotUrl = new AtomicReference<>();
        AtomicReference<String> cancelledReason = new AtomicReference<>();
        OAuthSessionBridge.begin(
            "com.googleusercontent.apps.test",
            new OAuthSessionBridge.Listener() {
                @Override public void onCallback(String callbackUrl) { gotUrl.set(callbackUrl); }
                @Override public void onCancelled(String reason) { cancelledReason.set(reason); }
            }
        );

        assertFalse(OAuthSessionBridge.deliver("https://evil.example.com/?code=1"));
        assertTrue(OAuthSessionBridge.hasPending());
        assertTrue(OAuthSessionBridge.deliver("com.googleusercontent.apps.test:/oauth2redirect?code=ok&state=s"));
        assertFalse(OAuthSessionBridge.hasPending());
        assertEquals("com.googleusercontent.apps.test:/oauth2redirect?code=ok&state=s", gotUrl.get());
        assertNull(cancelledReason.get());

        assertTrue(Wa2SafImporter.shouldSkipFileName("WA2.exe"));
        assertTrue(Wa2SafImporter.shouldSkipFileName("readme.CHM"));
        assertTrue(Wa2SafImporter.shouldSkipFileName("foo.dll"));
        assertTrue(Wa2SafImporter.shouldSkipFileName("script.pak.part"));
        assertFalse(Wa2SafImporter.shouldSkipFileName("script.pak"));
    }
}
