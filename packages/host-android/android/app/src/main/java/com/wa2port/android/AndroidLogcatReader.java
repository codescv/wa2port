package com.wa2port.android;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Pure-Java deadlock-free per-process {@code logcat} collector (port of {@code AndroidLogcatReader.kt}).
 *
 * <p>Drains {@code process.getInputStream()} continuously on the worker thread BEFORE calling
 * {@code waitFor} while a daemon watchdog calls {@code destroyForcibly()} at {@code timeoutMs},
 * and redacts every line through {@link DiagnosticLogRedactor#redact(String)}.
 */
final class AndroidLogcatReader {
    static final int MAX_RAW_LINES = 2000;
    static final int MAX_RAW_BYTES = 512 * 1024;
    static final int MAX_OUTPUT_BYTES = 64 * 1024;
    static final long DEFAULT_TIMEOUT_MS = 2000L;

    interface ProcessStarter {
        Process start(List<String> command) throws IOException;
    }

    private final ProcessStarter starter;

    AndroidLogcatReader() {
        this(cmd -> new ProcessBuilder(cmd).redirectErrorStream(true).start());
    }

    AndroidLogcatReader(ProcessStarter starter) {
        this.starter = starter;
    }

    List<String> readRecent(int pid, int maxLines, long timeoutMs) {
        if (pid <= 0 || maxLines <= 0) return Collections.emptyList();
        long effectiveTimeoutMs = Math.max(100L, timeoutMs);
        List<String> cmd = Arrays.asList(
            "logcat",
            "-d",
            "-v",
            "threadtime",
            "-t",
            Integer.toString(maxLines),
            "--pid=" + pid
        );

        final Process process;
        try {
            process = starter.start(cmd);
        } catch (Throwable ignored) {
            return Collections.emptyList();
        }
        if (process == null) return Collections.emptyList();

        CountDownLatch finished = new CountDownLatch(1);
        AtomicBoolean timedOut = new AtomicBoolean(false);
        Thread watchdog = new Thread(() -> {
            try {
                if (!finished.await(effectiveTimeoutMs, TimeUnit.MILLISECONDS)) {
                    timedOut.set(true);
                    try {
                        process.destroyForcibly();
                    } catch (Throwable ignored) {}
                }
            } catch (InterruptedException ignored) {}
        }, "wa2-logcat-watchdog");
        watchdog.setDaemon(true);
        watchdog.start();

        List<String> rawLines = new ArrayList<>();
        int rawBytes = 0;
        try (BufferedReader reader = new BufferedReader(
            new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8)
        )) {
            String line;
            while (rawLines.size() < MAX_RAW_LINES
                && rawBytes < MAX_RAW_BYTES
                && (line = reader.readLine()) != null) {
                rawLines.add(line);
                rawBytes += line.length() + 1;
            }
            if (!timedOut.get()) {
                try {
                    process.waitFor(200L, TimeUnit.MILLISECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
        } catch (Throwable ignored) {
            // Degrade gracefully when logcat is unavailable or killed by watchdog.
        } finally {
            finished.countDown();
            watchdog.interrupt();
            try { process.getInputStream().close(); } catch (Throwable ignored) {}
            try { process.getOutputStream().close(); } catch (Throwable ignored) {}
            try { process.getErrorStream().close(); } catch (Throwable ignored) {}
            try { process.destroyForcibly(); } catch (Throwable ignored) {}
        }

        List<String> redacted = new ArrayList<>(rawLines.size());
        int outBytes = 0;
        for (int i = rawLines.size() - 1; i >= 0; i--) {
            String safe = DiagnosticLogRedactor.truncateCharsSafe(
                DiagnosticLogRedactor.redact(rawLines.get(i)),
                Wa2DiagLog.MAX_MESSAGE_CHARS
            );
            int bytes = Wa2DiagLog.utf8Length(safe) + 1;
            if (outBytes + bytes > MAX_OUTPUT_BYTES && !redacted.isEmpty()) {
                break;
            }
            redacted.add(safe);
            outBytes += bytes;
        }
        Collections.reverse(redacted);
        return redacted;
    }
}
