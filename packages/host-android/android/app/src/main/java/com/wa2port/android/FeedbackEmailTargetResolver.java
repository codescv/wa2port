package com.wa2port.android;

import androidx.annotation.Nullable;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Pure-Java port of {@code FeedbackEmailTargetResolver.kt}: resolves explicit email client
 * {@code ACTION_SEND} / {@code ACTION_SEND_MULTIPLE} compose activities (zero {@code mailto:}
 * selector, filtering system resolver/chooser packages).
 */
final class FeedbackEmailTargetResolver {
    static final String ACTION_SEND = "android.intent.action.SEND";
    static final String ACTION_SEND_MULTIPLE = "android.intent.action.SEND_MULTIPLE";
    static final String GMAIL_PACKAGE = "com.google.android.gm";
    static final String TEXT_PLAIN_MIME = "text/plain";
    static final String WILDCARD_MIME = "*/*";
    static final String RFC822_MIME = "message/rfc822";

    private static final Set<String> RESOLVER_PACKAGES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(
            "android",
            "com.android.intentresolver",
            "com.google.android.intentresolver",
            "com.android.internal.app",
            "com.android.systemui",
            "com.oplus.resolver",
            "com.coloros.resolver",
            "com.heytap.resolver",
            "com.oneplus.resolver",
            "com.miui.resolver",
            "com.huawei.android.internal.app"
        ))
    );

    private static final List<String> OEM_SYSTEM_PREFIXES = Arrays.asList(
        "com.android.internal.app",
        "com.oplus.",
        "com.coloros.",
        "com.heytap."
    );

    /**
     * Validates and percent-encodes a single {@code mailto:} recipient address, rejecting
     * query/fragment/header-injection characters ({@code ?}, {@code &}, {@code #}, whitespace, CR/LF).
     */
    @Nullable
    static String sanitizeMailtoRecipient(@Nullable String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > 254) return null;
        int at = trimmed.indexOf('@');
        if (at <= 0 || at != trimmed.lastIndexOf('@') || at == trimmed.length() - 1) return null;
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (c <= 0x20 || c == 0x7F || c == '?' || c == '&' || c == '#' || c == ',' || c == ';') {
                return null;
            }
        }
        String local = trimmed.substring(0, at);
        String domain = trimmed.substring(at + 1);
        if (!domain.contains(".") || domain.startsWith(".") || domain.endsWith(".")) return null;
        try {
            String encLocal = URLEncoder.encode(local, "UTF-8").replace("+", "%20");
            String encDomain = URLEncoder.encode(domain, "UTF-8").replace("+", "%20");
            return encLocal + "@" + encDomain;
        } catch (Exception e) {
            return null;
        }
    }

    static final class ResolvedActivity {
        final String packageName;
        final String activityName;

        ResolvedActivity(String packageName, String activityName) {
            this.packageName = packageName != null ? packageName : "";
            this.activityName = activityName != null ? activityName : "";
        }
    }

    static final class ComposeTarget {
        final String packageName;
        final String activityName;
        final String mimeType;
        final String action;

        ComposeTarget(String packageName, String activityName, String mimeType, String action) {
            this.packageName = packageName;
            this.activityName = activityName;
            this.mimeType = mimeType;
            this.action = action;
        }
    }

    interface SendQuery {
        List<ResolvedActivity> query(String packageName, String action, String mimeType);
    }

    private FeedbackEmailTargetResolver() {}

    static boolean isSystemResolver(ResolvedActivity activity) {
        String pkg = activity.packageName.trim();
        if (pkg.isEmpty() || RESOLVER_PACKAGES.contains(pkg)) return true;
        if (pkg.endsWith(".resolver") || pkg.endsWith(".intentresolver")) return true;
        String name = activity.activityName;
        if (name.startsWith("com.android.internal.app.")) return true;
        return name.contains("ResolverActivity") || name.contains("ChooserActivity");
    }

    private static boolean isOemSystemPackage(String pkg) {
        for (String prefix : OEM_SYSTEM_PREFIXES) {
            String bare = prefix.endsWith(".") ? prefix.substring(0, prefix.length() - 1) : prefix;
            if (pkg.equals(bare) || pkg.startsWith(prefix)) return true;
        }
        return false;
    }

    @Nullable
    static String defaultEmailPackage(
        @Nullable ResolvedActivity defaultMailto,
        List<ResolvedActivity> mailtoActivities
    ) {
        if (defaultMailto == null || isSystemResolver(defaultMailto)) return null;
        String pkg = defaultMailto.packageName.trim();
        if (isOemSystemPackage(pkg)) {
            boolean isReal = false;
            for (ResolvedActivity a : mailtoActivities) {
                if (pkg.equals(a.packageName) && !isSystemResolver(a)) {
                    isReal = true;
                    break;
                }
            }
            if (!isReal) return null;
        }
        return pkg;
    }

    static List<String> orderEmailPackages(
        @Nullable ResolvedActivity defaultMailto,
        List<ResolvedActivity> mailtoActivities
    ) {
        LinkedHashSet<String> ordered = new LinkedHashSet<>();
        String def = defaultEmailPackage(defaultMailto, mailtoActivities);
        if (def != null) ordered.add(def);

        List<String> discovered = new ArrayList<>();
        for (ResolvedActivity a : mailtoActivities) {
            if (!isSystemResolver(a)) {
                String p = a.packageName.trim();
                if (!p.isEmpty()) discovered.add(p);
            }
        }
        ordered.add(GMAIL_PACKAGE);
        ordered.addAll(discovered);
        return new ArrayList<>(ordered);
    }

    static String commonMimeType(List<String> mimes) {
        LinkedHashSet<String> distinct = new LinkedHashSet<>();
        for (String m : mimes) {
            if (m != null && !m.trim().isEmpty()) distinct.add(m.trim());
        }
        if (distinct.isEmpty()) return WILDCARD_MIME;
        if (distinct.size() == 1) return distinct.iterator().next();
        LinkedHashSet<String> majors = new LinkedHashSet<>();
        for (String m : distinct) {
            int slash = m.indexOf('/');
            majors.add(slash > 0 ? m.substring(0, slash) : "");
        }
        if (majors.size() == 1) {
            String major = majors.iterator().next();
            if (!major.isEmpty() && !"*".equals(major)) return major + "/*";
        }
        return WILDCARD_MIME;
    }

    static List<String> mimeCandidates(List<String> attachmentMimes) {
        String primary = commonMimeType(attachmentMimes);
        LinkedHashSet<String> out = new LinkedHashSet<>();
        out.add(primary);
        int slash = primary.indexOf('/');
        if (slash > 0 && slash < primary.length() - 1) {
            String major = primary.substring(0, slash);
            String sub = primary.substring(slash + 1);
            if (!"*".equals(major) && !"*".equals(sub)) {
                out.add(major + "/*");
            }
        }
        out.add(WILDCARD_MIME);
        out.add(RFC822_MIME);
        return new ArrayList<>(out);
    }

    static List<ComposeTarget> resolveComposeTargets(
        @Nullable ResolvedActivity defaultMailto,
        List<ResolvedActivity> mailtoActivities,
        List<String> attachmentMimes,
        SendQuery querySend
    ) {
        boolean multiple = attachmentMimes.size() >= 2;
        String action = multiple ? ACTION_SEND_MULTIPLE : ACTION_SEND;
        List<String> candidates = mimeCandidates(attachmentMimes);
        String primaryMime = candidates.isEmpty() ? WILDCARD_MIME : candidates.get(0);

        List<ComposeTarget> targets = new ArrayList<>();
        for (String pkg : orderEmailPackages(defaultMailto, mailtoActivities)) {
            Set<String> mailtoNames = new HashSet<>();
            for (ResolvedActivity a : mailtoActivities) {
                if (pkg.equals(a.packageName)) mailtoNames.add(a.activityName);
            }
            ComposeTarget found = null;
            for (String mime : candidates) {
                List<ResolvedActivity> raw = querySend.query(pkg, action, mime);
                List<ResolvedActivity> valid = new ArrayList<>();
                for (ResolvedActivity a : raw) {
                    if (pkg.equals(a.packageName)
                        && !isSystemResolver(a)
                        && !a.activityName.trim().isEmpty()) {
                        valid.add(a);
                    }
                }
                if (valid.isEmpty()) continue;
                ResolvedActivity best = valid.get(0);
                for (ResolvedActivity a : valid) {
                    if (mailtoNames.contains(a.activityName)) {
                        best = a;
                        break;
                    }
                }
                found = new ComposeTarget(
                    pkg,
                    best.activityName,
                    RFC822_MIME.equals(mime) ? mime : primaryMime,
                    action
                );
                break;
            }
            if (found != null) targets.add(found);
        }
        return targets;
    }
}
