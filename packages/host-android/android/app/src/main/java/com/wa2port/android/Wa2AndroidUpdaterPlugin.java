package com.wa2port.android;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Android-only APK updater plugin skeleton for {@code wa2port-v*-release.apk} releases.
 */
@CapacitorPlugin(name = "Wa2AndroidUpdater")
public class Wa2AndroidUpdaterPlugin extends Plugin {
    static final String APK_ASSET_REGEX = "^wa2port-v.*-release\\.apk$";

    @PluginMethod
    public void downloadAndVerifyApk(PluginCall call) {
        call.unimplemented("downloadAndVerifyApk will be wired in M2");
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        call.unimplemented("installApk will be wired in M2");
    }

    @PluginMethod
    public void getPendingApkInstall(PluginCall call) {
        JSObject out = new JSObject();
        out.put("path", JSObject.NULL);
        out.put("version", JSObject.NULL);
        call.resolve(out);
    }
}
