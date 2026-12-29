package com.wa2port.android;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.wa2port.android.ota.VibeOtaManager;

/**
 * Signed ECDSA P-256 Web OTA plugin ({@code Wa2PortOta}).
 */
@CapacitorPlugin(name = "Wa2PortOta")
public class Wa2PortOtaPlugin extends Plugin {
    @PluginMethod
    public void getStatus(PluginCall call) {
        try {
            VibeOtaManager.Status status = Wa2PortOtaRuntime.getManager(getContext()).getStatus();
            JSObject ret = new JSObject();
            ret.put("bundledVersion", status.bundledVersion);
            ret.put("activeWebVersion", status.activeVersion);
            ret.put("pendingWebVersion", status.pendingVersion != null ? status.pendingVersion : JSObject.NULL);
            ret.put("nativeBridgeVersion", status.nativeBridgeVersion);
            String state = status.pendingVersion != null
                ? "pending-restart"
                : (status.isOtaActive ? "active-ota" : "bundled");
            ret.put("state", state);
            ret.put("lastError", JSObject.NULL);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("getStatus failed: " + e.getMessage(), "ota-error", e);
        }
    }

    @PluginMethod
    public void checkAndDownload(PluginCall call) {
        Wa2PortOtaRuntime.syncExecutor().execute(() -> {
            try {
                VibeOtaManager.SyncResult res = Wa2PortOtaRuntime.getManager(getContext()).sync();
                JSObject ret = new JSObject();
                String mapped;
                if ("staged".equals(res.status) || "downloaded".equals(res.status)) {
                    mapped = "downloaded";
                } else if ("requires-native-update".equals(res.status)) {
                    mapped = "requires-native-update";
                } else if ("error".equals(res.status)) {
                    mapped = "error";
                } else {
                    mapped = "up-to-date";
                }
                ret.put("status", mapped);
                if (res.latestVersion != null) ret.put("webVersion", res.latestVersion);
                if (res.error != null) ret.put("error", res.error);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("checkAndDownload failed: " + e.getMessage(), "ota-error", e);
            }
        });
    }

    @PluginMethod
    public void applyPendingUpdate(PluginCall call) {
        VibeOtaManager.Status status = Wa2PortOtaRuntime.getManager(getContext()).getStatus();
        JSObject ret = new JSObject();
        ret.put("applied", status.pendingVersion != null);
        call.resolve(ret);
    }

    @PluginMethod
    public void confirmBootHealthy(PluginCall call) {
        try {
            Wa2PortOtaRuntime.notifyAppReady(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("confirmBootHealthy failed: " + e.getMessage(), "ota-error", e);
        }
    }

    @PluginMethod
    public void resetToBundled(PluginCall call) {
        try {
            Wa2PortOtaRuntime.resetToBundled(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("resetToBundled failed: " + e.getMessage(), "ota-error", e);
        }
    }
}
