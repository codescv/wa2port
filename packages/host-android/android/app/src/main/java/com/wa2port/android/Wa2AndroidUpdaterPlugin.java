package com.wa2port.android;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.provider.Settings;
import androidx.annotation.Nullable;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Android-only APK updater plugin for {@code wa2port-v*-release.apk} releases:
 * downloads into {@code cacheDir/updates/}, verifies ZIP/manifest + optional SHA-256 +
 * signing certificate match ({@link ApkSignatureValidator}), and manages unknown-sources
 * permission handoff &amp; post-process-death restore ({@link DirectInstallCoordinator}).
 */
@CapacitorPlugin(name = "Wa2AndroidUpdater")
public class Wa2AndroidUpdaterPlugin extends Plugin {
    static final String APK_ASSET_REGEX = "^wa2port-v.*-release\\.apk$";
    static final String PREFS_NAME = "wa2port_update";
    static final String KEY_PENDING_INSTALL = "pending_install_after_permission";
    static final String KEY_PENDING_PATH = "pending_install_path";
    static final String KEY_PENDING_VERSION = "pending_install_version";
    private static final String APK_MIME = "application/vnd.android.package-archive";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final DirectInstallCoordinator coordinator = new DirectInstallCoordinator();
    private final ApkUpdaterSupport support = new ApkUpdaterSupport();

    private File updatesDir() {
        return new File(getContext().getCacheDir(), "updates");
    }

    private SharedPreferences updatePrefs() {
        return getContext().getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @Override
    public void load() {
        super.load();
        SharedPreferences prefs = updatePrefs();
        if (prefs.getBoolean(KEY_PENDING_INSTALL, false)) {
            String savedPath = prefs.getString(KEY_PENDING_PATH, null);
            coordinator.restorePendingIfEmpty(savedPath);
        }
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (!coordinator.hasPending()) return;
        Context ctx = getContext();
        boolean canInstall = ctx.getPackageManager().canRequestPackageInstalls();
        String readyPath = coordinator.consumePendingIfReady(canInstall, path -> {
            try {
                File f = ApkUpdaterSupport.resolveSafeCachedApk(updatesDir(), path);
                if (f == null) return false;
                ApkSignatureValidator.validate(ctx, f);
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        });
        if (readyPath != null) {
            clearPersistedPending();
            try {
                launchSystemInstaller(ctx, new File(readyPath));
            } catch (Throwable t) {
                Wa2DiagLog.shared().record("UPDATER", "Auto-launch installer failed: " + t.getMessage());
            }
        }
    }

    @PluginMethod
    public void downloadAndVerifyApk(PluginCall call) {
        final String url = call.getString("url");
        final String version = call.getString("version", "latest");
        final Long expectedSizeObj = call.getLong("expectedSize");
        final long expectedSize = expectedSizeObj != null ? expectedSizeObj : -1L;
        final String expectedSha256 = call.getString("expectedSha256");

        if (url == null || url.trim().isEmpty()) {
            call.reject("url is required");
            return;
        }

        executor.execute(() -> {
            try {
                Context ctx = getContext();
                ApkUpdaterSupport.DownloadResult res = support.downloadAndVerifyApk(
                    updatesDir(),
                    url,
                    version,
                    expectedSize,
                    expectedSha256,
                    null,
                    null,
                    apkFile -> ApkSignatureValidator.validate(ctx, apkFile),
                    (downloadedBytes, totalBytes, percent) -> {
                        JSObject ev = new JSObject();
                        ev.put("bytes", downloadedBytes);
                        ev.put("totalBytes", totalBytes);
                        notifyListenersSafe("apkDownloadProgress", ev);
                    }
                );
                JSObject out = new JSObject();
                out.put("path", res.apkFile.getAbsolutePath());
                out.put("sha256", res.sha256Hex);
                call.resolve(out);
            } catch (Exception e) {
                String msg = DiagnosticLogRedactor.redact(
                    e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()
                );
                Wa2DiagLog.shared().record("UPDATER", "downloadAndVerifyApk failed: " + msg);
                call.reject(msg);
            }
        });
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        final String path = call.getString("path");
        if (path == null || path.trim().isEmpty()) {
            call.reject("path is required");
            return;
        }

        executor.execute(() -> {
            try {
                Context ctx = getContext();
                File apk = ApkUpdaterSupport.resolveSafeCachedApk(updatesDir(), path);
                if (apk == null) {
                    call.reject("APK path is missing or outside updates cache");
                    return;
                }
                ApkSignatureValidator.validate(ctx, apk);
                String version = extractApkVersionName(ctx, apk);
                boolean canInstall = ctx.getPackageManager().canRequestPackageInstalls();
                DirectInstallCoordinator.Action action =
                    coordinator.onApkReady(apk.getAbsolutePath(), canInstall);

                if (action == DirectInstallCoordinator.Action.LAUNCH_INSTALLER) {
                    clearPersistedPending();
                    launchSystemInstaller(ctx, apk);
                    JSObject out = new JSObject();
                    out.put("status", "launched");
                    call.resolve(out);
                } else if (action == DirectInstallCoordinator.Action.REQUEST_PERMISSION) {
                    persistPending(apk.getAbsolutePath(), version);
                    openUnknownAppSourcesSettings(ctx);
                    JSObject out = new JSObject();
                    out.put("status", "needs_permission");
                    call.resolve(out);
                } else {
                    call.reject("No valid APK to install");
                }
            } catch (Exception e) {
                call.reject(
                    DiagnosticLogRedactor.redact(
                        e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()
                    )
                );
            }
        });
    }

    @PluginMethod
    public void getPendingApkInstall(PluginCall call) {
        executor.execute(() -> {
            try {
                Context ctx = getContext();
                File dir = updatesDir();
                File best = null;
                long bestVersionCode = -1L;
                String bestVersionName = null;

                File[] files = dir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        if (f == null || !f.isFile()) continue;
                        String lower = f.getName().toLowerCase(Locale.ROOT);
                        if (lower.endsWith(".tmp")) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                            continue;
                        }
                        if (!lower.endsWith(".apk")) continue;
                        try {
                            ApkSignatureValidator.validate(ctx, f);
                            PackageInfo info =
                                ctx.getPackageManager().getPackageArchiveInfo(f.getAbsolutePath(), 0);
                            if (info == null) continue;
                            long code = PackageInfoCompat.getLongVersionCode(info);
                            if (code > bestVersionCode) {
                                bestVersionCode = code;
                                best = f;
                                bestVersionName = info.versionName;
                            }
                        } catch (Throwable ignored) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                }

                JSObject out = new JSObject();
                if (best != null) {
                    out.put("path", best.getAbsolutePath());
                    out.put("version", bestVersionName != null ? bestVersionName : JSObject.NULL);
                } else {
                    clearPersistedPending();
                    out.put("path", JSObject.NULL);
                    out.put("version", JSObject.NULL);
                }
                call.resolve(out);
            } catch (Exception e) {
                JSObject out = new JSObject();
                out.put("path", JSObject.NULL);
                out.put("version", JSObject.NULL);
                call.resolve(out);
            }
        });
    }

    private void launchSystemInstaller(Context ctx, File apkFile) {
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
        Intent intent = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, APK_MIME)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
    }

    private void openUnknownAppSourcesSettings(Context ctx) {
        Intent intent = new Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + ctx.getPackageName())
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(intent);
        } catch (Exception e) {
            ctx.startActivity(
                new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            );
        }
    }

    @Nullable
    private static String extractApkVersionName(Context ctx, File apk) {
        try {
            PackageInfo info = ctx.getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), 0);
            return info != null ? info.versionName : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void persistPending(String path, @Nullable String version) {
        updatePrefs()
            .edit()
            .putBoolean(KEY_PENDING_INSTALL, true)
            .putString(KEY_PENDING_PATH, path)
            .putString(KEY_PENDING_VERSION, version)
            .apply();
    }

    private void clearPersistedPending() {
        updatePrefs()
            .edit()
            .putBoolean(KEY_PENDING_INSTALL, false)
            .remove(KEY_PENDING_PATH)
            .remove(KEY_PENDING_VERSION)
            .apply();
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
}
