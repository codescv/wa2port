package com.wa2port.android;

import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.Nullable;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.ServerPath;
import com.getcapacitor.WebViewListener;
import com.wa2port.android.ota.VibeOtaManager;
import com.wa2port.android.ota.VibeOtaWatchdog;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends BridgeActivity {
    private float safeTopDp = 0f;
    private float safeRightDp = 0f;
    private float safeBottomDp = 0f;
    private float safeLeftDp = 0f;
    private boolean immersive = false;
    @Nullable private volatile File activeOtaDir = null;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean otaReadyConfirmed = new AtomicBoolean(false);
    @Nullable private Runnable otaReadyCallback;
    private final VibeOtaWatchdog otaWatchdog = new VibeOtaWatchdog(
        SystemClock::elapsedRealtime,
        new VibeOtaWatchdog.Scheduler() {
            @Override
            public void postDelayed(Runnable runnable, long delayMs) {
                mainHandler.postDelayed(runnable, delayMs);
            }

            @Override
            public void removeCallbacks(Runnable runnable) {
                mainHandler.removeCallbacks(runnable);
            }
        },
        this::handleOtaWatchdogTimeout
    );

    @Override
    public void onCreate(Bundle savedInstanceState) {
        CrashLogRecorder.install(getApplicationContext(), Wa2DiagLog.shared());
        Wa2DiagLog.shared().record("APP", "MainActivity onCreate");

        registerPlugin(Wa2FilesystemPlugin.class);
        registerPlugin(Wa2NativePlugin.class);
        registerPlugin(Wa2PortOtaPlugin.class);
        registerPlugin(Wa2AndroidUpdaterPlugin.class);
        registerPlugin(Wa2FeedbackPlugin.class);

        VibeOtaManager.LaunchDecision otaLaunch =
            Wa2PortOtaRuntime.prepareLaunchOnce(getApplicationContext());
        this.activeOtaDir = otaLaunch.otaDirectory;
        if (otaLaunch.otaDirectory != null) {
            bridgeBuilder.setServerPath(
                new ServerPath(ServerPath.PathType.BASE_PATH, otaLaunch.otaDirectory.getAbsolutePath())
            );
        } else {
            bridgeBuilder.setServerPath(
                new ServerPath(ServerPath.PathType.ASSET_PATH, Bridge.DEFAULT_WEB_ASSET_DIR)
            );
        }
        otaReadyConfirmed.set(!otaLaunch.needsConfirmation);
        otaReadyCallback = () -> {
            otaReadyConfirmed.set(true);
            mainHandler.post(otaWatchdog::disarm);
            Wa2PortOtaRuntime.triggerPassiveSyncOnce(getApplicationContext());
        };
        Wa2PortOtaRuntime.setOnAppReadyCallback(otaReadyCallback);

        super.onCreate(savedInstanceState);

        if (otaLaunch.needsConfirmation && !otaReadyConfirmed.get()) {
            otaWatchdog.arm(
                Wa2PortOtaRuntime.getManager(getApplicationContext()).getConfig().watchdogTimeoutMs
            );
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                dispatchBackToWebView();
            }
        });

        Window window = getWindow();
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, false);
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.setStatusBarContrastEnforced(false);
                window.setNavigationBarContrastEnforced(false);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode =
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                        ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                        : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
            View decorView = window.getDecorView();
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, decorView);
            if (controller != null) {
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
            }
            View content = findViewById(android.R.id.content);
            if (content != null) {
                content.setPadding(0, 0, 0, 0);
            }
            ViewCompat.setOnApplyWindowInsetsListener(decorView, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    this.immersive
                        ? WindowInsetsCompat.Type.displayCutout()
                        : (WindowInsetsCompat.Type.systemBars()
                            | WindowInsetsCompat.Type.displayCutout())
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                boolean kbVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime());
                float density = getResources().getDisplayMetrics().density;
                if (density <= 0f) density = 1f;
                safeTopDp = bars.top / density;
                safeRightDp = bars.right / density;
                safeBottomDp = (kbVisible ? 0 : bars.bottom) / density;
                safeLeftDp = bars.left / density;

                int imePadBottom = kbVisible && ime.bottom > bars.bottom ? ime.bottom : 0;
                v.setPadding(0, 0, 0, imePadBottom);
                if (content != null) {
                    content.setPadding(0, 0, 0, 0);
                }
                syncSafeAreaCssVars();

                return new WindowInsetsCompat.Builder(windowInsets)
                    .setInsets(
                        WindowInsetsCompat.Type.systemBars()
                            | WindowInsetsCompat.Type.displayCutout(),
                        Insets.of(0, 0, 0, 0)
                    )
                    .build();
            });
            ViewCompat.requestApplyInsets(decorView);
            // Match native v1.4.23 immersive full-screen default on launch.
            setImmersiveMode(true);
        }

        if (getBridge() != null) {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public void onPageCommitVisible(WebView view, String url) {
                    syncSafeAreaCssVars();
                }

                @Override
                public void onPageLoaded(WebView view) {
                    syncSafeAreaCssVars();
                }
            });
            if (getBridge().getWebView() != null) {
                WebView webView = getBridge().getWebView();
                webView.postDelayed(this::syncSafeAreaCssVars, 150);
                webView.postDelayed(this::syncSafeAreaCssVars, 600);
            }
        }
    }

    @Override
    protected void load() {
        super.load();
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
                @Override
                public WebResourceResponse shouldInterceptRequest(
                    WebView view,
                    WebResourceRequest request
                ) {
                    WebResourceResponse custom = interceptLocalRequest(request);
                    if (custom != null) {
                        return custom;
                    }
                    return super.shouldInterceptRequest(view, request);
                }
            });
            installGuardedServiceWorkerClient();
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        if (!otaReadyConfirmed.get()) {
            otaWatchdog.resume();
        }
    }

    @Override
    public void onStop() {
        otaWatchdog.pause();
        super.onStop();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (getWindow() != null) {
            ViewCompat.requestApplyInsets(getWindow().getDecorView());
        }
        syncSafeAreaCssVars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && immersive) {
            setImmersiveMode(true);
        }
    }

    @Override
    public void onDestroy() {
        otaWatchdog.disarm();
        Wa2PortOtaRuntime.clearOnAppReadyCallback(otaReadyCallback);
        otaReadyCallback = null;
        super.onDestroy();
    }

    public void setImmersiveMode(boolean on) {
        this.immersive = on;
        Window window = getWindow();
        View decorView = window != null ? window.getDecorView() : null;
        if (window != null && decorView != null) {
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, decorView);
            if (controller != null) {
                controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
                if (on) {
                    controller.hide(WindowInsetsCompat.Type.systemBars());
                } else {
                    controller.show(WindowInsetsCompat.Type.systemBars());
                }
            }
            ViewCompat.requestApplyInsets(decorView);
        }
    }

    private void handleOtaWatchdogTimeout() {
        if (otaReadyConfirmed.get() || isFinishing() || isDestroyed()) return;
        VibeOtaManager mgr = Wa2PortOtaRuntime.getManager(getApplicationContext());
        VibeOtaManager.RollbackResult rb =
            Wa2PortOtaRuntime.rollbackUnconfirmedLaunch(getApplicationContext(), "watchdog-timeout");
        if (rb.rolledBack && getBridge() != null) {
            WebView wv = getBridge().getWebView();
            if (wv != null) {
                wv.clearCache(true);
            }
            if (rb.targetDirectory != null) {
                this.activeOtaDir = rb.targetDirectory;
                getBridge().setServerBasePath(rb.targetDirectory.getAbsolutePath());
            } else {
                this.activeOtaDir = null;
                getBridge().setServerAssetPath(Bridge.DEFAULT_WEB_ASSET_DIR);
            }
            if (rb.needsConfirmation) {
                otaWatchdog.arm(mgr.getConfig().watchdogTimeoutMs);
            } else {
                otaReadyConfirmed.set(true);
                otaWatchdog.disarm();
                otaReadyCallback = null;
            }
        } else if (!rb.needsConfirmation) {
            otaReadyConfirmed.set(true);
            otaWatchdog.disarm();
            otaReadyCallback = null;
        }
    }

    private void syncSafeAreaCssVars() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        String js = String.format(
            Locale.US,
            "(function(){var d=document.documentElement;if(!d||!d.style)return;var r=d.style;"
                + "r.setProperty('--wa2-safe-top','%.2fpx');"
                + "r.setProperty('--wa2-safe-right','%.2fpx');"
                + "r.setProperty('--wa2-safe-bottom','%.2fpx');"
                + "r.setProperty('--wa2-safe-left','%.2fpx');"
                + "r.setProperty('--safe-area-inset-top','%.2fpx');"
                + "r.setProperty('--safe-area-inset-right','%.2fpx');"
                + "r.setProperty('--safe-area-inset-bottom','%.2fpx');"
                + "r.setProperty('--safe-area-inset-left','%.2fpx');"
                + "})();",
            safeTopDp, safeRightDp, safeBottomDp, safeLeftDp,
            safeTopDp, safeRightDp, safeBottomDp, safeLeftDp
        );
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    private void installGuardedServiceWorkerClient() {
        try {
            ServiceWorkerController.getInstance().setServiceWorkerClient(
                new ServiceWorkerClient() {
                    @Nullable
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                        if (request != null && request.getUrl() != null && isLocalBridgeHost(request.getUrl())) {
                            // Never let a Service Worker bypass MainActivity's local-file or asset guards.
                            if (Wa2AssetRangeHandler.isAssetRequestPath(
                                request.getUrl().getEncodedPath(),
                                request.getUrl().getPath()
                            )) {
                                return buildForbiddenResponse();
                            }
                            if (!Wa2FileAccessGuard.isAllowedWebViewLocalPath(
                                request.getUrl().getEncodedPath(),
                                request.getUrl().getPath(),
                                getFilesDir(),
                                getPackageName(),
                                activeOtaDir
                            )) {
                                return buildForbiddenResponse();
                            }
                        }
                        return null;
                    }
                }
            );
        } catch (Throwable ignored) {
            // WebView provider without ServiceWorkerController support.
        }
    }

    private boolean isLocalBridgeHost(Uri url) {
        String host = url.getHost();
        String bridgeHost = getBridge() != null ? getBridge().getHost() : "localhost";
        return host != null
            && ((bridgeHost != null && host.equalsIgnoreCase(bridgeHost))
                || "localhost".equalsIgnoreCase(host)
                || "127.0.0.1".equalsIgnoreCase(host));
    }

    private boolean isAppOrigin(Uri url) {
        String localUrlStr = getBridge() != null ? getBridge().getLocalUrl() : null;
        Uri appOrigin = (localUrlStr != null && !localUrlStr.isEmpty())
            ? Uri.parse(localUrlStr)
            : Uri.parse("https://localhost");
        String expectedScheme = appOrigin.getScheme();
        String expectedHost = appOrigin.getHost();
        if (expectedScheme == null || expectedHost == null) {
            return false;
        }
        String reqScheme = url.getScheme();
        String reqHost = url.getHost();
        if (reqScheme == null || reqHost == null) {
            return false;
        }
        return expectedScheme.equalsIgnoreCase(reqScheme)
            && expectedHost.equalsIgnoreCase(reqHost)
            && effectivePort(appOrigin) == effectivePort(url);
    }

    private static int effectivePort(Uri uri) {
        int port = uri.getPort();
        if (port >= 0) return port;
        String scheme = uri.getScheme();
        if ("https".equalsIgnoreCase(scheme)) return 443;
        if ("http".equalsIgnoreCase(scheme)) return 80;
        return -1;
    }

    @Nullable
    private WebResourceResponse interceptLocalRequest(WebResourceRequest request) {
        if (request == null || request.getUrl() == null) return null;
        Uri url = request.getUrl();
        if (!isLocalBridgeHost(url)) {
            return null;
        }
        // Handle /_wa2_asset_/ via the jailed FileChannel Range handler before local path guard.
        if (Wa2AssetRangeHandler.isAssetRequestPath(url.getEncodedPath(), url.getPath())) {
            return Wa2AssetRangeHandler.handleRequest(this, request);
        }
        if (!Wa2FileAccessGuard.isAllowedWebViewLocalPath(
            url.getEncodedPath(),
            url.getPath(),
            getFilesDir(),
            getPackageName(),
            activeOtaDir
        )) {
            return buildForbiddenResponse();
        }
        // Serve range-addressed jailed filesDir requests (e.g. offline .wa2ai pack) via 64-bit FileChannel,
        // strictly restricted to the exact Capacitor app origin (scheme + host + port).
        if (isAppOrigin(url)) {
            WebResourceResponse localRange = Wa2AssetRangeHandler.handleLocalDataFileRange(this, request);
            if (localRange != null) {
                return localRange;
            }
        }
        return null;
    }

    private static WebResourceResponse buildForbiddenResponse() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(
            "text/plain",
            "UTF-8",
            403,
            "Forbidden",
            headers,
            new ByteArrayInputStream("Forbidden".getBytes(StandardCharsets.UTF_8))
        );
    }

    private void dispatchBackToWebView() {
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.post(() -> webView.evaluateJavascript(
                "(function(){try{return window.__wa2HandleBack?Boolean(window.__wa2HandleBack()):false;}catch(e){return false;}})()",
                result -> {
                    if (!"true".equals(result)) {
                        moveTaskToBack(true);
                    }
                }
            ));
        } else {
            moveTaskToBack(true);
        }
    }
}
