package com.wa2port.android;

import androidx.annotation.Nullable;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Pure-Java uniform HTTP & download security policy for WA2Port Android:
 * <ul>
 *   <li>HTTPS only; cleartext {@code http://} permitted ONLY for {@code localhost},
 *       {@code 127.0.0.1}, and {@code 10.0.2.2} (matching {@code network_security_config.xml}).</li>
 *   <li>Rejects URLs containing userInfo credentials, control chars/CR/LF, or URI/URL host
 *       mismatches.</li>
 *   <li>Hard-forbids following redirects whenever credential headers ({@code Authorization},
 *       {@code x-goog-api-key}, {@code api-key}, {@code x-api-key}, {@code Cookie},
 *       {@code Proxy-Authorization}) are present.</li>
 *   <li>Refuses HTTPS -&gt; HTTP redirect downgrades and caps credential-free redirects at
 *       {@value #MAX_REDIRECTS} hops.</li>
 * </ul>
 */
final class Wa2HttpPolicy {
    static final int MIN_TIMEOUT_MS = 1_000;
    static final int DEFAULT_TIMEOUT_MS = 60_000;
    static final int MAX_TIMEOUT_MS = 300_000;
    static final int DEFAULT_MAX_RESPONSE_BYTES = 33_554_432; // 32 MiB
    static final int MAX_ALLOWED_RESPONSE_BYTES = 67_108_864; // 64 MiB hard ceiling
    static final int MAX_REDIRECTS = 5;

    static int clampTimeoutMs(int requested) {
        if (requested <= 0) return DEFAULT_TIMEOUT_MS;
        return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, requested));
    }

    static int clampMaxResponseBytes(int requested) {
        if (requested <= 0) return DEFAULT_MAX_RESPONSE_BYTES;
        return Math.min(MAX_ALLOWED_RESPONSE_BYTES, requested);
    }

    static final Set<String> LOCAL_CLEARTEXT_HOSTS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("localhost", "127.0.0.1", "10.0.2.2"))
    );

    static final Set<String> SENSITIVE_HEADER_NAMES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(
            "authorization",
            "x-goog-api-key",
            "api-key",
            "x-api-key",
            "cookie",
            "proxy-authorization"
        ))
    );

    private Wa2HttpPolicy() {}

    static boolean hasControlChars(@Nullable String value) {
        if (value == null) return false;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x20 || c == 0x7F) return true;
        }
        return false;
    }

    static URL validateUrl(@Nullable String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            throw new IllegalArgumentException("URL is required");
        }
        String trimmed = rawUrl.trim();
        if (hasControlChars(trimmed)) {
            throw new SecurityException("Refusing URL containing control characters");
        }
        URL url;
        URI uri;
        try {
            url = new URL(trimmed);
            uri = url.toURI();
        } catch (Exception e) {
            throw new SecurityException("Malformed URL");
        }
        if ((url.getUserInfo() != null && !url.getUserInfo().isEmpty())
            || (uri.getRawUserInfo() != null && !uri.getRawUserInfo().isEmpty())) {
            throw new SecurityException("Refusing URL with embedded credentials");
        }

        String protocol = url.getProtocol() != null ? url.getProtocol().toLowerCase(Locale.ROOT) : "";
        String uriScheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
        if (!protocol.equals(uriScheme)) {
            throw new SecurityException("Refusing URL with mismatched URI/URL scheme");
        }
        if (!"https".equals(protocol) && !"http".equals(protocol)) {
            throw new SecurityException("Refusing unsupported URL scheme: " + protocol);
        }

        String urlHost = url.getHost() != null ? url.getHost().toLowerCase(Locale.ROOT) : "";
        String uriHost = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
        if (urlHost.isEmpty() || !urlHost.equals(uriHost)) {
            throw new SecurityException("Refusing URL with empty or mismatched host");
        }

        if ("http".equals(protocol) && !LOCAL_CLEARTEXT_HOSTS.contains(urlHost)) {
            throw new SecurityException(
                "Cleartext HTTP is only allowed for localhost/127.0.0.1/10.0.2.2 (got " + urlHost + ")"
            );
        }
        return url;
    }

    static boolean hasCredentialHeaders(@Nullable Map<String, String> headers) {
        if (headers == null || headers.isEmpty()) return false;
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            String k = entry.getKey();
            String v = entry.getValue();
            if (k == null || v == null || v.isEmpty()) continue;
            if (SENSITIVE_HEADER_NAMES.contains(k.trim().toLowerCase(Locale.ROOT))) {
                return true;
            }
        }
        return false;
    }

    static void validateHeaders(@Nullable Map<String, String> headers) {
        if (headers == null) return;
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            String k = entry.getKey();
            String v = entry.getValue();
            if (k == null || k.trim().isEmpty() || hasControlChars(k) || hasControlChars(v)) {
                throw new SecurityException("Invalid HTTP header name or value");
            }
        }
    }

    static boolean isRedirectStatus(int status) {
        return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
    }

    static URL validateRedirectTransition(
        URL current,
        @Nullable String locationHeader,
        @Nullable Map<String, String> headers
    ) {
        if (hasCredentialHeaders(headers)) {
            throw new SecurityException("Refusing redirect when credential headers are present");
        }
        if (locationHeader == null || locationHeader.trim().isEmpty() || hasControlChars(locationHeader)) {
            throw new SecurityException("Redirect Location header is empty or invalid");
        }
        URL resolved;
        try {
            resolved = new URL(current, locationHeader.trim());
        } catch (Exception e) {
            throw new SecurityException("Malformed redirect Location URL");
        }
        URL next = validateUrl(resolved.toString());
        if ("https".equalsIgnoreCase(current.getProtocol())
            && !"https".equalsIgnoreCase(next.getProtocol())) {
            throw new SecurityException("Refusing HTTPS -> HTTP downgrade redirect");
        }
        return next;
    }

    static boolean isAllowedMethod(@Nullable String method) {
        if (method == null) return false;
        switch (method.toUpperCase(Locale.ROOT)) {
            case "GET":
            case "POST":
            case "PUT":
            case "DELETE":
            case "PROPFIND":
            case "MKCOL":
            case "HEAD":
                return true;
            default:
                return false;
        }
    }
}
