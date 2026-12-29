package com.wa2port.android;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.view.Window;
import android.view.WindowManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Exact 15-method {@code Wa2Native} Capacitor plugin skeleton for Android:
 * {@code importGameFolder, getResourceRoot, listResources, setKeepAwake, setOrientation,
 * setImmersive, authSession, secureGet, secureSet, secureRemove, legacyExport,
 * markLegacyMigrated, httpRequest, downloadFile, cancelDownload}.
 *
 * <p>Never logs arguments or return values of secret/auth/HTTP methods.
 */
@CapacitorPlugin(name = "Wa2Native")
public class Wa2NativePlugin extends Plugin {
    private final ExecutorService ioExecutor = Executors.newCachedThreadPool();

    @PluginMethod
    public void importGameFolder(PluginCall call) {
        call.unimplemented("importGameFolder SAF importer will be wired in M2");
    }

    @PluginMethod
    public void getResourceRoot(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                Wa2AssetRangeHandler.ResolvedRoot root =
                    Wa2AssetRangeHandler.resolveAssetRoot(getContext());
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
                call.resolve(out);
            } catch (Exception e) {
                call.reject("getResourceRoot failed: " + e.getMessage(), e);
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
                call.reject("listResources failed: " + e.getMessage(), e);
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
        call.unimplemented("authSession will be wired in M2");
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        call.unimplemented("secureGet Keystore store will be wired in M2");
    }

    @PluginMethod
    public void secureSet(PluginCall call) {
        call.unimplemented("secureSet Keystore store will be wired in M2");
    }

    @PluginMethod
    public void secureRemove(PluginCall call) {
        call.unimplemented("secureRemove Keystore store will be wired in M2");
    }

    @PluginMethod
    public void legacyExport(PluginCall call) {
        JSObject out = new JSObject();
        out.put("platform", "android");
        out.put("hasLegacyData", false);
        out.put("settingsJson", JSObject.NULL);
        out.put("aiSettingsJson", JSObject.NULL);
        out.put("aiControllerPrefsJson", JSObject.NULL);
        out.put("secrets", new JSObject());
        out.put("prefs", new JSObject());
        call.resolve(out);
    }

    @PluginMethod
    public void markLegacyMigrated(PluginCall call) {
        call.resolve();
    }

    @PluginMethod
    public void httpRequest(PluginCall call) {
        call.unimplemented("httpRequest OkHttp transport will be wired in M2");
    }

    @PluginMethod
    public void downloadFile(PluginCall call) {
        call.unimplemented("downloadFile resumable downloader will be wired in M2");
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        JSObject out = new JSObject();
        out.put("cancelled", false);
        call.resolve(out);
    }
}
