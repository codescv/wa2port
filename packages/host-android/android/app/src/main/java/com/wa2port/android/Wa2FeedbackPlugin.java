package com.wa2port.android;

import android.content.ClipData;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Process;
import android.os.SystemClock;
import androidx.annotation.Nullable;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Android feedback &amp; redacted native diagnostic log plugin:
 * collects per-process logcat + in-memory ring buffer + recent crash file, stages attachments
 * under {@code cacheDir/feedback/} via {@link FileProvider}, and launches an explicit email
 * client compose activity via {@link FeedbackEmailTargetResolver} (zero {@code mailto:} selector).
 */
@CapacitorPlugin(name = "Wa2Feedback")
public class Wa2FeedbackPlugin extends Plugin {
    private static final long STALE_FEEDBACK_MS = 24L * 60L * 60L * 1000L;
    private static final int MAX_ATTACHMENTS = 4;
    private static final int MAX_IMAGE_BYTES = 10 * 1024 * 1024;
    private static final long START_ELAPSED_MS = SystemClock.elapsedRealtime();

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AndroidLogcatReader logcatReader = new AndroidLogcatReader();

    @PluginMethod
    public void collectNativeLogs(PluginCall call) {
        final int minutes = Math.max(1, call.getInt("minutes", 10));
        executor.execute(() -> {
            try {
                Context ctx = getContext();
                List<String> logcatLines = logcatReader.readRecent(
                    Process.myPid(),
                    500,
                    AndroidLogcatReader.DEFAULT_TIMEOUT_MS
                );
                Wa2DiagLog.ExportOptions opts = buildBaseExportOptions(ctx, minutes, null);
                opts.logcatLines = logcatLines;
                String text = Wa2DiagLog.shared().buildExport(opts);
                JSObject out = new JSObject();
                out.put("text", DiagnosticLogRedactor.redact(text));
                call.resolve(out);
            } catch (Exception e) {
                call.reject("collectNativeLogs failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void sendFeedbackEmail(PluginCall call) {
        final String to = call.getString("to", "").trim();
        final String subject = DiagnosticLogRedactor.redact(call.getString("subject", ""));
        final String body = DiagnosticLogRedactor.redact(call.getString("body", ""));
        final String logText = call.getString("logText", "");
        final JSArray rawAttachments = call.getArray("attachmentDataUrls");

        if (to.isEmpty()) {
            call.reject("Recipient email address is required");
            return;
        }

        executor.execute(() -> {
            try {
                Context ctx = getContext();
                File feedbackDir = new File(ctx.getCacheDir(), "feedback");
                if (!feedbackDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    feedbackDir.mkdirs();
                }
                purgeStaleFiles(feedbackDir);

                ArrayList<Uri> streamUris = new ArrayList<>();
                List<String> mimeTypes = new ArrayList<>();
                String authority = ctx.getPackageName() + ".fileprovider";

                // 1. Stage redacted diagnostic log attachment.
                List<String> logcatLines = logcatReader.readRecent(
                    Process.myPid(),
                    500,
                    AndroidLogcatReader.DEFAULT_TIMEOUT_MS
                );
                Wa2DiagLog.ExportOptions opts = buildBaseExportOptions(ctx, 10, logText);
                opts.subject = subject;
                opts.logcatLines = logcatLines;
                String fullLog = DiagnosticLogRedactor.redact(Wa2DiagLog.shared().buildExport(opts));

                if (!fullLog.isEmpty()) {
                    String logName = Wa2DiagLog.buildAttachmentFileName(
                        "wa2port",
                        System.currentTimeMillis(),
                        TimeZone.getDefault()
                    );
                    File logFile = new File(feedbackDir, logName);
                    try (FileOutputStream fos = new FileOutputStream(logFile)) {
                        fos.write(fullLog.getBytes(StandardCharsets.UTF_8));
                        fos.flush();
                    }
                    streamUris.add(FileProvider.getUriForFile(ctx, authority, logFile));
                    mimeTypes.add(FeedbackEmailTargetResolver.TEXT_PLAIN_MIME);
                }

                // 2. Stage optional image attachments from data URLs.
                if (rawAttachments != null) {
                    int count = Math.min(rawAttachments.length(), MAX_ATTACHMENTS);
                    for (int i = 0; i < count; i++) {
                        String dataUrl = rawAttachments.optString(i, "");
                        if (dataUrl == null || dataUrl.trim().isEmpty()) continue;
                        String mime = parseDataUrlMime(dataUrl);
                        String ext = mimeToExtension(mime);
                        byte[] decoded = Wa2FilesystemOps.decodeBase64(dataUrl);
                        if (decoded.length == 0 || decoded.length > MAX_IMAGE_BYTES) continue;
                        File imgFile = new File(
                            feedbackDir,
                            "wa2port-attachment-" + System.currentTimeMillis() + "-" + i + ext
                        );
                        try (FileOutputStream fos = new FileOutputStream(imgFile)) {
                            fos.write(decoded);
                            fos.flush();
                        }
                        streamUris.add(FileProvider.getUriForFile(ctx, authority, imgFile));
                        mimeTypes.add(mime);
                    }
                }

                boolean launched = false;
                String channel = "none";

                if (!streamUris.isEmpty()) {
                    List<FeedbackEmailTargetResolver.ComposeTarget> targets =
                        resolveInstalledEmailTargets(ctx.getPackageManager(), mimeTypes);
                    for (FeedbackEmailTargetResolver.ComposeTarget target : targets) {
                        if (tryLaunchComposeTarget(ctx, target, to, subject, body, streamUris)) {
                            launched = true;
                            channel = target.packageName;
                            break;
                        }
                    }
                }

                if (!launched) {
                    launched = tryLaunchMailtoFallback(ctx, to, subject, body);
                    channel = launched ? "mailto" : "unavailable";
                }

                JSObject out = new JSObject();
                out.put("launched", launched);
                out.put("channel", channel);
                call.resolve(out);
            } catch (Exception e) {
                call.reject(DiagnosticLogRedactor.redact(
                    e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()
                ));
            }
        });
    }

    private static Wa2DiagLog.ExportOptions buildBaseExportOptions(
        Context ctx,
        int minutes,
        @Nullable String webLogText
    ) {
        Wa2DiagLog.ExportOptions opts = new Wa2DiagLog.ExportOptions();
        opts.appDisplayName = "WA2Port";
        opts.projectAlias = "wa2port";
        opts.appVersion = Wa2PortOtaConfig.resolveBundledVersion(ctx);
        opts.osInfo = "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")";
        opts.deviceInfo = Build.MANUFACTURER + " " + Build.MODEL;
        opts.locale = Locale.getDefault().toLanguageTag();
        opts.uptimeMs = Math.max(0L, SystemClock.elapsedRealtime() - START_ELAPSED_MS);
        opts.windowMs = minutes * 60_000L;
        opts.crashFile = new File(new File(ctx.getFilesDir(), "diag"), "last_crash.txt");
        opts.webLogText = webLogText;
        return opts;
    }

    private static List<FeedbackEmailTargetResolver.ComposeTarget> resolveInstalledEmailTargets(
        PackageManager pm,
        List<String> mimeTypes
    ) {
        Intent mailtoProbe = new Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:"));
        ResolveInfo defRi = pm.resolveActivity(mailtoProbe, PackageManager.MATCH_DEFAULT_ONLY);
        FeedbackEmailTargetResolver.ResolvedActivity defaultMailto = toResolvedActivity(defRi);

        List<FeedbackEmailTargetResolver.ResolvedActivity> mailtoList = new ArrayList<>();
        for (ResolveInfo ri : pm.queryIntentActivities(mailtoProbe, PackageManager.MATCH_DEFAULT_ONLY)) {
            FeedbackEmailTargetResolver.ResolvedActivity ra = toResolvedActivity(ri);
            if (ra != null) mailtoList.add(ra);
        }

        return FeedbackEmailTargetResolver.resolveComposeTargets(
            defaultMailto,
            mailtoList,
            mimeTypes,
            (pkg, action, mime) -> {
                Intent probe = new Intent(action);
                probe.setType(mime);
                probe.setPackage(pkg);
                List<FeedbackEmailTargetResolver.ResolvedActivity> out = new ArrayList<>();
                for (ResolveInfo ri : pm.queryIntentActivities(probe, PackageManager.MATCH_DEFAULT_ONLY)) {
                    FeedbackEmailTargetResolver.ResolvedActivity ra = toResolvedActivity(ri);
                    if (ra != null) out.add(ra);
                }
                return out;
            }
        );
    }

    private static boolean tryLaunchComposeTarget(
        Context ctx,
        FeedbackEmailTargetResolver.ComposeTarget target,
        String to,
        String subject,
        String body,
        ArrayList<Uri> streamUris
    ) {
        try {
            boolean multiple = streamUris.size() >= 2;
            Intent intent = new Intent(target.action);
            intent.setType(target.mimeType);
            intent.setComponent(new ComponentName(target.packageName, target.activityName));
            intent.putExtra(Intent.EXTRA_EMAIL, new String[] { to });
            intent.putExtra(Intent.EXTRA_SUBJECT, subject);
            intent.putExtra(Intent.EXTRA_TEXT, body);
            if (multiple) {
                intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, streamUris);
            } else {
                intent.putExtra(Intent.EXTRA_STREAM, streamUris.get(0));
            }
            ClipData clip = ClipData.newUri(ctx.getContentResolver(), "feedback_attachments", streamUris.get(0));
            for (int i = 1; i < streamUris.size(); i++) {
                clip.addItem(new ClipData.Item(streamUris.get(i)));
            }
            intent.setClipData(clip);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean tryLaunchMailtoFallback(
        Context ctx,
        String to,
        String subject,
        String body
    ) {
        try {
            String safeTo = FeedbackEmailTargetResolver.sanitizeMailtoRecipient(to);
            if (safeTo == null) return false;
            String uri = "mailto:" + safeTo
                + "?subject=" + percentEncode(subject)
                + "&body=" + percentEncode(body);
            Intent intent = new Intent(Intent.ACTION_SENDTO, Uri.parse(uri))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @Nullable
    private static FeedbackEmailTargetResolver.ResolvedActivity toResolvedActivity(
        @Nullable ResolveInfo ri
    ) {
        if (ri == null || ri.activityInfo == null) return null;
        return new FeedbackEmailTargetResolver.ResolvedActivity(
            ri.activityInfo.packageName,
            ri.activityInfo.name
        );
    }

    private static String parseDataUrlMime(String dataUrl) {
        if (dataUrl.startsWith("data:")) {
            int semi = dataUrl.indexOf(';');
            int comma = dataUrl.indexOf(',');
            int end = semi > 5 && (comma < 0 || semi < comma) ? semi : comma;
            if (end > 5) {
                String mime = dataUrl.substring(5, end).trim();
                if (!mime.isEmpty()) return mime;
            }
        }
        return "image/png";
    }

    private static String mimeToExtension(String mime) {
        String lower = mime.toLowerCase(Locale.ROOT);
        if (lower.contains("jpeg") || lower.contains("jpg")) return ".jpg";
        if (lower.contains("webp")) return ".webp";
        if (lower.contains("text")) return ".txt";
        return ".png";
    }

    private static String percentEncode(String value) {
        try {
            return URLEncoder.encode(value, "UTF-8").replace("+", "%20");
        } catch (Exception e) {
            return "";
        }
    }

    private static void purgeStaleFiles(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - STALE_FEEDBACK_MS;
        for (File f : files) {
            if (f != null && f.isFile() && f.lastModified() < cutoff) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }
}
