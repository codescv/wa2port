package com.wa2port.android;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Window;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.annotation.Nullable;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.Call;

/**
 * Exact 15-method {@code Wa2Native} Capacitor plugin for Android:
 * {@code importGameFolder, getResourceRoot, listResources, setKeepAwake, setOrientation,
 * setImmersive, authSession, secureGet, secureSet, secureRemove, legacyExport,
 * markLegacyMigrated, httpRequest, downloadFile, cancelDownload}.
 *
 * <p>NEVER logs arguments or return payloads of secret, auth, or HTTP methods.
 */
@CapacitorPlugin(name = "Wa2Native")
public class Wa2NativePlugin extends Plugin {
    private static final String EXTRA_CUSTOM_TABS_SESSION =
        "android.support.customtabs.extra.SESSION";

    private static final class ActiveTransfer {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        final AtomicReference<Call> okHttpCall = new AtomicReference<>();

        void cancel() {
            cancelled.set(true);
            Call call = okHttpCall.getAndSet(null);
            if (call != null) {
                try {
                    call.cancel();
                } catch (Throwable ignored) {}
            }
        }
    }

    private final ExecutorService ioExecutor = Executors.newCachedThreadPool();
    private final Wa2HttpClient httpClient = new Wa2HttpClient();
    private final ConcurrentHashMap<String, ActiveTransfer> activeTransfers =
        new ConcurrentHashMap<>();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    @Nullable private volatile Wa2SecureStore secureStore;
    @Nullable private Runnable pendingAuthResumeCancel;

    private Wa2SecureStore getSecureStore() {
        Wa2SecureStore local = secureStore;
        if (local == null) {
            synchronized (this) {
                local = secureStore;
                if (local == null) {
                    local = Wa2SecureStore.forAndroid(getContext());
                    secureStore = local;
                }
            }
        }
        return local;
    }

    @PluginMethod
    public void importGameFolder(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "handleImportGameFolderResult");
    }

    @ActivityCallback
    private void handleImportGameFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.resolve(buildResourceRootObject(null));
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            call.resolve(buildResourceRootObject(null));
            return;
        }
        try {
            getContext()
                .getContentResolver()
                .takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Throwable ignored) {
            // Some document providers omit persistable grants; proceed with the granted session URI.
        }

        File extFiles = getContext().getExternalFilesDir(null);
        if (extFiles == null) {
            call.reject("External app storage unavailable");
            return;
        }
        final File destDir = new File(extFiles, "wa2");
        final ActiveTransfer transfer = new ActiveTransfer();
        ActiveTransfer prev = activeTransfers.put(Wa2SafImporter.TRANSFER_ID, transfer);
        if (prev != null) prev.cancel();

        ioExecutor.execute(() -> {
            try {
                Wa2SafImporter importer = new Wa2SafImporter(getContext());
                importer.importTree(
                    treeUri,
                    destDir,
                    transfer.cancelled,
                    (phase, currentFile, filesDone, filesTotal, bytesDone, bytesTotal) -> {
                        JSObject ev = new JSObject();
                        ev.put("transferId", Wa2SafImporter.TRANSFER_ID);
                        ev.put("phase", phase);
                        ev.put("currentFile", currentFile);
                        ev.put("filesDone", filesDone);
                        ev.put("filesTotal", filesTotal);
                        ev.put("bytesDone", bytesDone);
                        ev.put("bytesTotal", bytesTotal);
                        notifyListenersSafe("importProgress", ev);
                    }
                );
                Wa2AssetRangeHandler.ResolvedRoot resolved =
                    Wa2AssetRangeHandler.resolveAssetRoot(getContext());
                call.resolve(buildResourceRootObject(resolved));
            } catch (Exception e) {
                call.reject(DiagnosticLogRedactor.redact(safeErrorMessage(e)));
            } finally {
                activeTransfers.remove(Wa2SafImporter.TRANSFER_ID, transfer);
            }
        });
    }

    @PluginMethod
    public void getResourceRoot(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                Wa2AssetRangeHandler.ResolvedRoot root =
                    Wa2AssetRangeHandler.resolveAssetRoot(getContext());
                call.resolve(buildResourceRootObject(root));
            } catch (Exception e) {
                call.reject("getResourceRoot failed: " + safeErrorMessage(e));
            }
        });
    }

    @PluginMethod
    public void listResources(PluginCall call) {
        String subdir = call.getString("subdir");
        ioExecutor.execute(() -> {
            try {
                List<Wa2AssetRangeHandler.ResourceListItem> items =
                    Wa2AssetRangeHandler.listResources(getContext(), subdir);
                JSArray arr = new JSArray();
                for (Wa2AssetRangeHandler.ResourceListItem item : items) {
                    JSObject obj = new JSObject();
                    obj.put("name", item.name);
                    obj.put("lowerName", item.lowerName);
                    obj.put("isDirectory", item.isDirectory);
                    obj.put("size", item.size);
                    arr.put(obj);
                }
                JSObject out = new JSObject();
                out.put("entries", arr);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("listResources failed: " + safeErrorMessage(e));
            }
        });
    }

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            Window window = activity.getWindow();
            if (window != null) {
                if (enabled) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setOrientation(PluginCall call) {
        String mode = call.getString("mode", "PORTRAIT");
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            int req;
            if ("LANDSCAPE".equalsIgnoreCase(mode)) {
                req = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
            } else if ("AUTO".equalsIgnoreCase(mode)) {
                req = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
            } else {
                req = ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT;
            }
            activity.setRequestedOrientation(req);
            call.resolve();
        });
    }

    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            activity.runOnUiThread(() -> {
                ((MainActivity) activity).setImmersiveMode(enabled);
                call.resolve();
            });
        } else {
            call.resolve();
        }
    }

    @PluginMethod
    public void authSession(PluginCall call) {
        String rawUrl = call.getString("url");
        String callbackScheme = call.getString("callbackScheme");
        if (rawUrl == null || rawUrl.trim().isEmpty()
            || callbackScheme == null || callbackScheme.trim().isEmpty()) {
            call.reject("url and callbackScheme are required");
            return;
        }
        try {
            Wa2HttpPolicy.validateUrl(rawUrl);
        } catch (Exception e) {
            call.reject("Invalid auth URL: " + safeErrorMessage(e));
            return;
        }
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        OAuthSessionBridge.begin(
            callbackScheme,
            new OAuthSessionBridge.Listener() {
                @Override
                public void onCallback(String callbackUrl) {
                    clearAuthResumeCancel();
                    JSObject out = new JSObject();
                    out.put("callbackUrl", callbackUrl);
                    call.resolve(out);
                }

                @Override
                public void onCancelled(String reason) {
                    clearAuthResumeCancel();
                    call.reject(reason, "CANCELLED");
                }
            }
        );

        activity.runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl.trim()));
                // Custom Tabs extra bundle: browsers supporting Custom Tabs open in-app sheet;
                // others seamlessly fall back to standard browser tab.
                Bundle extras = new Bundle();
                extras.putBinder(EXTRA_CUSTOM_TABS_SESSION, null);
                intent.putExtras(extras);
                intent.addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY);
                activity.startActivity(intent);
            } catch (Exception e) {
                OAuthSessionBridge.cancelPending("Unable to launch browser for sign-in");
            }
        });
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("key is required");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                String value = getSecureStore().get(key);
                JSObject out = new JSObject();
                out.put("value", value != null ? value : JSObject.NULL);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("secureGet failed");
            }
        });
    }

    @PluginMethod
    public void secureSet(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.isEmpty() || value == null) {
            call.reject("key and value are required");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                getSecureStore().set(key, value);
                call.resolve();
            } catch (Exception e) {
                call.reject("secureSet failed");
            }
        });
    }

    @PluginMethod
    public void secureRemove(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("key is required");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                getSecureStore().remove(key);
                call.resolve();
            } catch (Exception e) {
                call.reject("secureRemove failed");
            }
        });
    }

    @PluginMethod
    public void legacyExport(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                Wa2LegacyMigrator.ExportPayload payload =
                    Wa2LegacyMigrator.exportLegacy(getContext());
                JSObject secretsObj = new JSObject();
                for (Map.Entry<String, String> entry : payload.secrets.entrySet()) {
                    secretsObj.put(entry.getKey(), entry.getValue());
                }
                JSObject prefsObj = new JSObject();
                if (payload.agentFeedbackEmail != null) {
                    prefsObj.put("agentFeedbackEmail", payload.agentFeedbackEmail);
                }
                JSObject out = new JSObject();
                out.put("platform", "android");
                out.put("hasLegacyData", payload.hasLegacyData);
                out.put(
                    "settingsJson",
                    payload.settingsJson != null ? payload.settingsJson : JSObject.NULL
                );
                out.put("aiSettingsJson", JSObject.NULL);
                out.put("aiControllerPrefsJson", JSObject.NULL);
                out.put("secrets", secretsObj);
                out.put("prefs", prefsObj);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("legacyExport failed");
            }
        });
    }

    @PluginMethod
    public void markLegacyMigrated(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                Wa2LegacyMigrator.markLegacyMigrated(getContext());
                call.resolve();
            } catch (Exception e) {
                call.reject("markLegacyMigrated failed");
            }
        });
    }

    @PluginMethod
    public void httpRequest(PluginCall call) {
        final String method = call.getString("method", "GET");
        final String url = call.getString("url");
        final Map<String, String> headers = parseHeaders(call.getObject("headers"));
        final String bodyBase64 = call.getString("bodyBase64");
        final boolean followRedirects = Boolean.TRUE.equals(call.getBoolean("followRedirects", false));
        final Integer timeoutObj = call.getInt("timeoutMs");
        final Integer maxBytesObj = call.getInt("maxResponseBytes");
        final int timeoutMs = Wa2HttpPolicy.clampTimeoutMs(
            timeoutObj != null ? timeoutObj : Wa2HttpPolicy.DEFAULT_TIMEOUT_MS
        );
        final int maxBytes = Wa2HttpPolicy.clampMaxResponseBytes(
            maxBytesObj != null ? maxBytesObj : Wa2HttpPolicy.DEFAULT_MAX_RESPONSE_BYTES
        );

        ioExecutor.execute(() -> {
            try {
                byte[] bodyBytes = bodyBase64 != null
                    ? Wa2FilesystemOps.decodeBase64(bodyBase64)
                    : null;
                Wa2HttpClient.HttpResult res = httpClient.executeRequest(
                    method,
                    url,
                    headers,
                    bodyBytes,
                    followRedirects,
                    timeoutMs,
                    maxBytes
                );
                JSObject respHeaders = new JSObject();
                for (Map.Entry<String, String> entry : res.headers.entrySet()) {
                    respHeaders.put(entry.getKey(), entry.getValue());
                }
                JSObject out = new JSObject();
                out.put("status", res.status);
                out.put("headers", respHeaders);
                out.put("bodyBase64", Wa2FilesystemOps.encodeBase64(res.bodyBytes));
                call.resolve(out);
            } catch (Exception e) {
                // Redact any secrets from transport errors; never log headers or bodies.
                call.reject(DiagnosticLogRedactor.redact(safeErrorMessage(e)));
            }
        });
    }

    @PluginMethod
    public void downloadFile(PluginCall call) {
        final String transferId = call.getString("transferId");
        final String url = call.getString("url");
        final String destRelPath = call.getString("destRelPath");
        final boolean resume = Boolean.TRUE.equals(call.getBoolean("resume", true));
        final Long expectedSizeObj = call.getLong("expectedSize");
        final long expectedSize = expectedSizeObj != null ? expectedSizeObj : -1L;
        final String sha256 = call.getString("sha256");
        final Map<String, String> headers = parseHeaders(call.getObject("headers"));

        if (transferId == null || transferId.trim().isEmpty()
            || url == null || url.trim().isEmpty()
            || destRelPath == null || destRelPath.trim().isEmpty()) {
            call.reject("transferId, url, and destRelPath are required");
            return;
        }

        final String cleanTransferId = transferId.trim();
        final File target = Wa2FileAccessGuard.resolveFilesystemPath(
            getContext().getFilesDir(),
            "DATA",
            destRelPath,
            false,
            true
        );
        if (target == null) {
            call.reject("destRelPath is outside allowed app data directory", "OS-PLUG-FILE-0005");
            return;
        }

        final ActiveTransfer transfer = new ActiveTransfer();
        ActiveTransfer prev = activeTransfers.put(cleanTransferId, transfer);
        if (prev != null) prev.cancel();

        ioExecutor.execute(() -> {
            try {
                Wa2HttpClient.FileDownloadResult res = httpClient.downloadFileWithResume(
                    url,
                    target,
                    resume,
                    expectedSize,
                    sha256,
                    headers,
                    transfer.cancelled,
                    transfer.okHttpCall,
                    (bytes, totalBytes) -> {
                        JSObject ev = new JSObject();
                        ev.put("transferId", cleanTransferId);
                        ev.put("bytes", bytes);
                        ev.put("totalBytes", totalBytes);
                        notifyListenersSafe("downloadProgress", ev);
                    }
                );
                JSObject out = new JSObject();
                out.put("size", res.size);
                out.put("sha256", res.sha256);
                call.resolve(out);
            } catch (Exception e) {
                call.reject(DiagnosticLogRedactor.redact(safeErrorMessage(e)));
            } finally {
                activeTransfers.remove(cleanTransferId, transfer);
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        String transferId = call.getString("transferId");
        boolean cancelled = false;
        if (transferId != null && !transferId.trim().isEmpty()) {
            ActiveTransfer transfer = activeTransfers.remove(transferId.trim());
            if (transfer != null) {
                transfer.cancel();
                cancelled = true;
            }
        }
        JSObject out = new JSObject();
        out.put("cancelled", cancelled);
        call.resolve(out);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (OAuthSessionBridge.hasPending()) {
            clearAuthResumeCancel();
            pendingAuthResumeCancel = () -> {
                if (OAuthSessionBridge.hasPending()) {
                    OAuthSessionBridge.cancelPending("Google sign-in was cancelled");
                }
            };
            // Brief grace period in case OAuthRedirectActivity trampoline is still delivering.
            mainHandler.postDelayed(pendingAuthResumeCancel, 750L);
        }
    }

    @Override
    protected void handleOnDestroy() {
        clearAuthResumeCancel();
        OAuthSessionBridge.cancelPending("Activity destroyed");
        for (ActiveTransfer transfer : activeTransfers.values()) {
            transfer.cancel();
        }
        activeTransfers.clear();
        super.handleOnDestroy();
    }

    private void clearAuthResumeCancel() {
        Runnable r = pendingAuthResumeCancel;
        if (r != null) {
            mainHandler.removeCallbacks(r);
            pendingAuthResumeCancel = null;
        }
    }

    private static JSObject buildResourceRootObject(
        @Nullable Wa2AssetRangeHandler.ResolvedRoot root
    ) {
        JSObject out = new JSObject();
        if (root != null) {
            out.put("available", true);
            out.put("displayLabel", root.displayLabel);
            out.put("baseUrl", Wa2AssetRangeHandler.ASSET_BASE_URL);
            out.put("source", root.source);
        } else {
            out.put("available", false);
            out.put("displayLabel", JSObject.NULL);
            out.put("baseUrl", JSObject.NULL);
            out.put("source", "none");
        }
        return out;
    }

    private void notifyListenersSafe(String eventName, JSObject payload) {
        if (getBridge() != null) {
            getBridge().execute(() -> {
                try {
                    notifyListeners(eventName, payload);
                } catch (Throwable ignored) {}
            });
        }
    }

    @Nullable
    private static Map<String, String> parseHeaders(@Nullable JSObject headersObj) {
        if (headersObj == null) return null;
        Map<String, String> map = new HashMap<>();
        Iterator<String> keys = headersObj.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            String val = headersObj.getString(key);
            if (key != null && !key.isEmpty() && val != null) {
                map.put(key, val);
            }
        }
        return map.isEmpty() ? null : map;
    }

    private static String safeErrorMessage(Exception e) {
        return e.getMessage() != null && !e.getMessage().isEmpty()
            ? e.getMessage()
            : e.getClass().getSimpleName();
    }
}
