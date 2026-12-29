package com.wa2port.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import androidx.annotation.Nullable;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Android Keystore AES-256/GCM/NoPadding secret store backing {@code Wa2Native.secureGet/Set/Remove}.
 *
 * <p>Storage format: Base64({@code 12B IV || ciphertext}) in private
 * {@code SharedPreferences("wa2port_v2_secrets")}. Also supports strictly read-only decryption of
 * legacy v1.x {@code wa2port_gdrive_sync_secrets/oauth_credentials_v1} using Keystore alias
 * {@code wa2port_gdrive_sync_aes_gcm_v1}.
 *
 * <p>Never logs keys or values.
 */
final class Wa2SecureStore {
    static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    static final String V2_KEY_ALIAS = "wa2port_v2_secrets_aes_gcm_v1";
    static final String V2_PREFS_NAME = "wa2port_v2_secrets";
    static final String LEGACY_SYNC_KEY_ALIAS = "wa2port_gdrive_sync_aes_gcm_v1";
    static final String LEGACY_SYNC_PREFS_NAME = "wa2port_gdrive_sync_secrets";
    static final String LEGACY_SYNC_PAYLOAD_KEY = "oauth_credentials_v1";
    static final String CANONICAL_SYNC_OAUTH_KEY = "sync.oauthCredentialsJson";

    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_IV_BYTES = 12;
    private static final int GCM_TAG_BITS = 128;

    interface KeyProvider {
        SecretKey getOrCreateKey() throws Exception;
    }

    interface StorageBackend {
        @Nullable String getString(String key);
        void putString(String key, String value);
        void remove(String key);
    }

    interface LegacySyncReader {
        @Nullable String readLegacyOAuthJson();
    }

    private final KeyProvider keyProvider;
    private final StorageBackend storage;
    @Nullable private final LegacySyncReader legacySyncReader;
    private final boolean callerSuppliesIv;
    private final SecureRandom random = new SecureRandom();

    Wa2SecureStore(
        KeyProvider keyProvider,
        StorageBackend storage,
        @Nullable LegacySyncReader legacySyncReader,
        boolean callerSuppliesIv
    ) {
        this.keyProvider = keyProvider;
        this.storage = storage;
        this.legacySyncReader = legacySyncReader;
        this.callerSuppliesIv = callerSuppliesIv;
    }

    static Wa2SecureStore forAndroid(Context context) {
        final Context appCtx = context.getApplicationContext();
        final SharedPreferences prefs =
            appCtx.getSharedPreferences(V2_PREFS_NAME, Context.MODE_PRIVATE);
        KeyProvider kp = () -> getOrCreateAndroidKeystoreKey(V2_KEY_ALIAS);
        StorageBackend sb = new StorageBackend() {
            @Override
            @Nullable
            public String getString(String key) {
                return prefs.getString(key, null);
            }

            @Override
            public void putString(String key, String value) {
                prefs.edit().putString(key, value).commit();
            }

            @Override
            public void remove(String key) {
                prefs.edit().remove(key).commit();
            }
        };
        LegacySyncReader legacyReader = () -> readLegacySyncCredentials(appCtx);
        // AndroidKeyStore generates the random IV internally on Cipher.ENCRYPT_MODE.
        return new Wa2SecureStore(kp, sb, legacyReader, false);
    }

    synchronized @Nullable String get(@Nullable String key) throws Exception {
        if (key == null || key.isEmpty()) return null;
        String encoded = storage.getString(key);
        if (encoded == null) {
            if (CANONICAL_SYNC_OAUTH_KEY.equals(key) && legacySyncReader != null) {
                return legacySyncReader.readLegacyOAuthJson();
            }
            return null;
        }
        return decryptBase64(encoded, keyProvider.getOrCreateKey());
    }

    synchronized void set(@Nullable String key, @Nullable String value) throws Exception {
        if (key == null || key.isEmpty()) {
            throw new IllegalArgumentException("Secret key is required");
        }
        if (value == null) {
            storage.remove(key);
            return;
        }
        String encoded = encryptToBase64(value, keyProvider.getOrCreateKey(), callerSuppliesIv ? random : null);
        storage.putString(key, encoded);
    }

    synchronized void remove(@Nullable String key) {
        if (key == null || key.isEmpty()) return;
        storage.remove(key);
    }

    static String encryptToBase64(
        String plaintext,
        SecretKey key,
        @Nullable SecureRandom explicitIvRandom
    ) throws Exception {
        byte[] plainBytes = plaintext.getBytes(StandardCharsets.UTF_8);
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        byte[] iv;
        if (explicitIvRandom != null) {
            iv = new byte[GCM_IV_BYTES];
            explicitIvRandom.nextBytes(iv);
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        } else {
            cipher.init(Cipher.ENCRYPT_MODE, key);
            iv = cipher.getIV();
        }
        byte[] cipherText = cipher.doFinal(plainBytes);
        byte[] combined = new byte[iv.length + cipherText.length];
        System.arraycopy(iv, 0, combined, 0, iv.length);
        System.arraycopy(cipherText, 0, combined, iv.length, cipherText.length);
        return Wa2FilesystemOps.encodeBase64(combined);
    }

    static @Nullable String decryptBase64(String encoded, SecretKey key) throws Exception {
        byte[] raw = Wa2FilesystemOps.decodeBase64(encoded);
        if (raw.length <= GCM_IV_BYTES) return null;
        byte[] iv = new byte[GCM_IV_BYTES];
        byte[] cipherText = new byte[raw.length - GCM_IV_BYTES];
        System.arraycopy(raw, 0, iv, 0, GCM_IV_BYTES);
        System.arraycopy(raw, GCM_IV_BYTES, cipherText, 0, cipherText.length);
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] plain = cipher.doFinal(cipherText);
        return new String(plain, StandardCharsets.UTF_8);
    }

    /** Strictly read-only decryption of legacy Android v1.x sync credentials. */
    static @Nullable String readLegacySyncCredentials(Context context) {
        try {
            SharedPreferences legacyPrefs = context
                .getApplicationContext()
                .getSharedPreferences(LEGACY_SYNC_PREFS_NAME, Context.MODE_PRIVATE);
            String encoded = legacyPrefs.getString(LEGACY_SYNC_PAYLOAD_KEY, null);
            if (encoded == null || encoded.trim().isEmpty()) return null;
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            SecretKey key = (SecretKey) ks.getKey(LEGACY_SYNC_KEY_ALIAS, null);
            if (key == null) return null;
            return decryptBase64(encoded, key);
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static SecretKey getOrCreateAndroidKeystoreKey(String alias) throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        SecretKey existing = (SecretKey) ks.getKey(alias, null);
        if (existing != null) return existing;

        KeyGenerator generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE
        );
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        generator.init(spec);
        return generator.generateKey();
    }
}
