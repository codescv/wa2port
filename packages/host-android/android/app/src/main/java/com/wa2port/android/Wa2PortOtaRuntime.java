package com.wa2port.android;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.Nullable;
import com.getcapacitor.plugin.WebView;
import com.wa2port.android.ota.VibeOtaManager;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class Wa2PortOtaRuntime {
    private static final Object LOCK = new Object();
    private static final ExecutorService SYNC_EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "wa2port-ota-sync");
        t.setDaemon(true);
        return t;
    });
    @Nullable private static VibeOtaManager manager;
    private static boolean launchPrepared = false;
    @Nullable private static Runnable readyCallback;

    private Wa2PortOtaRuntime() {}

    static VibeOtaManager getManager(Context context) {
        synchronized (LOCK) {
            if (manager == null) {
                manager = Wa2PortOtaConfig.createManager(context);
            }
            return manager;
        }
    }

    static ExecutorService syncExecutor() {
        return SYNC_EXECUTOR;
    }

    /**
     * Triggers at most one passive background OTA sync per app launch, throttled to
     * {@code >= 6 hours} via persisted {@code ota-state.json}.
     */
    static boolean triggerPassiveSyncOnce(Context context) {
        Context appCtx = context.getApplicationContext();
        VibeOtaManager mgr = getManager(appCtx);
        if (!mgr.tryClaimPassiveSyncWindow(
            System.currentTimeMillis(),
            VibeOtaManager.PASSIVE_SYNC_THROTTLE_MS
        )) {
            return false;
        }
        SYNC_EXECUTOR.execute(() -> {
            try {
                mgr.sync();
            } catch (Throwable ignored) {}
        });
        return true;
    }

    static VibeOtaManager.LaunchDecision prepareLaunchOnce(Context context) {
        synchronized (LOCK) {
            VibeOtaManager mgr = getManager(context);
            if (!launchPrepared) {
                clearCapacitorPersistedServerPath(context);
                VibeOtaManager.LaunchDecision decision = mgr.prepareLaunch();
                launchPrepared = true;
                return decision;
            }
            return mgr.currentLaunchDecision();
        }
    }

    private static void clearCapacitorPersistedServerPath(Context context) {
        SharedPreferences prefs = context.getApplicationContext()
            .getSharedPreferences(WebView.WEBVIEW_PREFS_NAME, Activity.MODE_PRIVATE);
        if (prefs.contains(WebView.CAP_SERVER_PATH)) {
            prefs.edit().remove(WebView.CAP_SERVER_PATH).apply();
        }
    }

    static void setOnAppReadyCallback(@Nullable Runnable callback) {
        synchronized (LOCK) {
            readyCallback = callback;
        }
    }

    static void clearOnAppReadyCallback(@Nullable Runnable expected) {
        synchronized (LOCK) {
            if (expected != null && readyCallback == expected) {
                readyCallback = null;
            }
        }
    }

    static VibeOtaManager.Status notifyAppReady(Context context) {
        Runnable cb;
        VibeOtaManager.Status status;
        synchronized (LOCK) {
            status = getManager(context).notifyAppReady();
            cb = readyCallback;
            readyCallback = null;
        }
        if (cb != null) {
            cb.run();
        }
        return status;
    }

    static VibeOtaManager.RollbackResult rollbackUnconfirmedLaunch(Context context, String reason) {
        synchronized (LOCK) {
            VibeOtaManager.RollbackResult result =
                getManager(context).rollbackUnconfirmedLaunch(reason);
            if (!result.needsConfirmation) {
                readyCallback = null;
            }
            return result;
        }
    }

    static void resetToBundled(Context context) {
        Runnable cb;
        synchronized (LOCK) {
            getManager(context).resetToBundled();
            cb = readyCallback;
            readyCallback = null;
        }
        if (cb != null) {
            cb.run();
        }
    }
}
