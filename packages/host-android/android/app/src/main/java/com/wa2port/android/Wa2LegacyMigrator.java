package com.wa2port.android;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.Nullable;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONObject;

/**
 * Strictly read-only Android v1.x legacy exporter + post-commit cleanup ({@code markLegacyMigrated}).
 *
 * <p>Never mutates files, Keystore keys, or SharedPreferences during {@link #exportLegacy}.
 * Never logs exported secrets or settings payloads.
 */
final class Wa2LegacyMigrator {
    static final String LEGACY_FEEDBACK_PREFS = "wa2port_agent_feedback";
    static final String LEGACY_FEEDBACK_EMAIL_KEY = "agent_feedback_email";
    private static final long MAX_SETTINGS_BYTES = 2L * 1024L * 1024L;

    static final class ExportPayload {
        final boolean hasLegacyData;
        @Nullable final String settingsJson;
        final Map<String, String> secrets;
        @Nullable final String agentFeedbackEmail;

        ExportPayload(
            boolean hasLegacyData,
            @Nullable String settingsJson,
            Map<String, String> secrets,
            @Nullable String agentFeedbackEmail
        ) {
            this.hasLegacyData = hasLegacyData;
            this.settingsJson = settingsJson;
            this.secrets = secrets;
            this.agentFeedbackEmail = agentFeedbackEmail;
        }
    }

    private Wa2LegacyMigrator() {}

    static ExportPayload exportLegacy(Context context) {
        Context appCtx = context.getApplicationContext();
        String legacySyncJson = Wa2SecureStore.readLegacySyncCredentials(appCtx);
        SharedPreferences fbPrefs =
            appCtx.getSharedPreferences(LEGACY_FEEDBACK_PREFS, Context.MODE_PRIVATE);
        String fbEmail = fbPrefs.getString(LEGACY_FEEDBACK_EMAIL_KEY, null);
        return exportLegacyFromSources(appCtx.getFilesDir(), legacySyncJson, fbEmail);
    }

    /** Pure-Java seam for JUnit tests. Strictly read-only. */
    static ExportPayload exportLegacyFromSources(
        File filesDir,
        @Nullable String legacySyncJson,
        @Nullable String legacyFeedbackEmail
    ) {
        String settingsJson = readTextIfSmall(new File(filesDir, "settings.json"));
        Map<String, String> secrets = new LinkedHashMap<>();

        if (settingsJson != null && !settingsJson.trim().isEmpty()) {
            extractAiSecretsFromSettingsJson(settingsJson, secrets);
        }

        if (legacySyncJson != null && !legacySyncJson.trim().isEmpty()) {
            secrets.put(Wa2SecureStore.CANONICAL_SYNC_OAUTH_KEY, legacySyncJson);
            extractWebDavSecretFromSyncJson(legacySyncJson, secrets);
        }

        String trimmedEmail =
            legacyFeedbackEmail != null && !legacyFeedbackEmail.trim().isEmpty()
                ? legacyFeedbackEmail.trim()
                : null;

        boolean hasLegacyData =
            (settingsJson != null && !settingsJson.trim().isEmpty())
                || !secrets.isEmpty()
                || trimmedEmail != null;

        return new ExportPayload(hasLegacyData, settingsJson, secrets, trimmedEmail);
    }

    /** Called ONLY after TS migration Steps 2–5 have verified and committed v2 data + sentinel. */
    static void markLegacyMigrated(Context context) {
        Context appCtx = context.getApplicationContext();
        appCtx
            .getSharedPreferences(Wa2SecureStore.LEGACY_SYNC_PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit();
        appCtx
            .getSharedPreferences(LEGACY_FEEDBACK_PREFS, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit();
    }

    private static void extractAiSecretsFromSettingsJson(
        String settingsJson,
        Map<String, String> out
    ) {
        try {
            JSONObject root = new JSONObject(settingsJson);
            JSONObject ai = root.optJSONObject("ai");
            if (ai == null) return;
            putIfNonBlank(out, "ai.geminiApiKey", ai.optString("geminiApiKey", ""));
            putIfNonBlank(
                out,
                "ai.vertexServiceAccountJson",
                ai.optString("vertexServiceAccountJson", "")
            );
            String token = ai.optString("vertexAccessToken", "");
            if (token.trim().isEmpty()) {
                token = ai.optString("vertexAccessTokenValue", "");
            }
            putIfNonBlank(out, "ai.vertexAccessToken", token);
            putIfNonBlank(out, "ai.vertexApiKey", ai.optString("vertexApiKey", ""));
            putIfNonBlank(out, "ai.openAIApiKey", ai.optString("openAIApiKey", ""));
            putIfNonBlank(out, "ai.extraHeaders", ai.optString("extraHeaders", ""));
        } catch (Throwable ignored) {
            // Malformed settings.json handled gracefully on TS side.
        }
    }

    private static void extractWebDavSecretFromSyncJson(
        String syncJson,
        Map<String, String> out
    ) {
        try {
            JSONObject root = new JSONObject(syncJson);
            JSONObject webDav = root.optJSONObject("webDav");
            if (webDav == null) return;
            String url = webDav.optString("serverUrl", "").trim();
            String pw = webDav.optString("password", "");
            boolean connected = webDav.optBoolean("connected", false);
            if (!url.isEmpty() || !pw.isEmpty() || connected) {
                out.put("sync.webdavCredentialsJson", webDav.toString());
            }
        } catch (Throwable ignored) {}
    }

    private static void putIfNonBlank(Map<String, String> map, String key, @Nullable String value) {
        if (value != null && !value.trim().isEmpty()) {
            map.put(key, value);
        }
    }

    @Nullable
    private static String readTextIfSmall(File file) {
        if (file == null || !file.isFile()) return null;
        long len = file.length();
        if (len <= 0L || len > MAX_SETTINGS_BYTES) return null;
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[(int) len];
            int read = 0;
            while (read < buf.length) {
                int n = in.read(buf, read, buf.length - read);
                if (n <= 0) break;
                read += n;
            }
            return new String(buf, 0, read, StandardCharsets.UTF_8);
        } catch (Throwable ignored) {
            return null;
        }
    }
}
