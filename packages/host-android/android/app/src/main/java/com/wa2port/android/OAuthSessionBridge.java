package com.wa2port.android;

import androidx.annotation.Nullable;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicReference;

/**
 * In-process handoff coordinator bridging {@link OAuthRedirectActivity} and
 * {@link Wa2NativePlugin#authSession}. Never logs callback URLs or OAuth codes.
 */
final class OAuthSessionBridge {
    interface Listener {
        void onCallback(String callbackUrl);
        void onCancelled(String reason);
    }

    private static final class Pending {
        final String expectedScheme;
        final Listener listener;

        Pending(String expectedScheme, Listener listener) {
            this.expectedScheme = expectedScheme;
            this.listener = listener;
        }
    }

    private static final AtomicReference<Pending> ACTIVE = new AtomicReference<>(null);

    private OAuthSessionBridge() {}

    static void begin(String callbackScheme, Listener listener) {
        String norm = callbackScheme == null ? "" : callbackScheme.trim().toLowerCase(Locale.ROOT);
        Pending prev = ACTIVE.getAndSet(new Pending(norm, listener));
        if (prev != null) {
            prev.listener.onCancelled("Superseded by a new auth session");
        }
    }

    static boolean hasPending() {
        return ACTIVE.get() != null;
    }

    static boolean deliver(@Nullable String callbackUrl) {
        if (callbackUrl == null || callbackUrl.trim().isEmpty()) return false;
        Pending cur = ACTIVE.get();
        if (cur == null) return false;
        if (!cur.expectedScheme.isEmpty()) {
            int colon = callbackUrl.indexOf(':');
            if (colon <= 0) return false;
            String gotScheme = callbackUrl.substring(0, colon).trim().toLowerCase(Locale.ROOT);
            if (!gotScheme.equals(cur.expectedScheme)) return false;
        }
        if (ACTIVE.compareAndSet(cur, null)) {
            cur.listener.onCallback(callbackUrl);
            return true;
        }
        return false;
    }

    static void cancelPending(String reason) {
        Pending cur = ACTIVE.getAndSet(null);
        if (cur != null) {
            cur.listener.onCancelled(reason);
        }
    }
}
