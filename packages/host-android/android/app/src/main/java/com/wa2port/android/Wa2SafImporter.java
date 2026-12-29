package com.wa2port.android;

import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import androidx.annotation.Nullable;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Port of Android {@code SafImporter.kt}: copies a user-picked SAF tree
 * ({@code ACTION_OPEN_DOCUMENT_TREE}) into {@code externalFilesDir/wa2}.
 *
 * <p>Resumable: matching-size files are skipped, partial copies resume from {@code .part} via
 * {@link ParcelFileDescriptor} + 64-bit {@code FileChannel.position(offset)}, PC-only binaries
 * ({@code *.exe}, {@code *.chm}, {@code *.dll}) are skipped, and progress is emitted at most
 * every ~100 ms.
 */
final class Wa2SafImporter {
    static final String TRANSFER_ID = "game-folder-import";
    private static final int COPY_BUFFER_BYTES = 1 << 20; // 1 MiB
    private static final long PROGRESS_THROTTLE_MS = 100L;
    private static final int MAX_WALK_DEPTH = 32;

    interface ProgressCallback {
        void onProgress(
            String phase,
            String currentFile,
            int filesDone,
            int filesTotal,
            long bytesDone,
            long bytesTotal
        );
    }

    private static final class Entry {
        final Uri uri;
        final String relPath;
        final long size;

        Entry(Uri uri, String relPath, long size) {
            this.uri = uri;
            this.relPath = relPath;
            this.size = size;
        }
    }

    private final Context context;

    Wa2SafImporter(Context context) {
        this.context = context.getApplicationContext();
    }

    static boolean shouldSkipFileName(@Nullable String name) {
        if (name == null || name.isEmpty()) return true;
        String lower = name.toLowerCase(Locale.ROOT);
        return lower.endsWith(".exe")
            || lower.endsWith(".chm")
            || lower.endsWith(".dll")
            || lower.endsWith(".part");
    }

    void importTree(
        Uri treeUri,
        File destDir,
        AtomicBoolean cancelled,
        @Nullable ProgressCallback progress
    ) throws IOException {
        emit(progress, "scanning", "", 0, 0, 0L, 0L);

        List<Entry> entries = new ArrayList<>();
        String rootId = DocumentsContract.getTreeDocumentId(treeUri);
        Set<String> visitedDocIds = new HashSet<>();
        walk(treeUri, rootId, "", entries, cancelled, visitedDocIds, 0);

        long totalBytes = 0L;
        long alreadyThere = 0L;
        for (Entry e : entries) {
            totalBytes += e.size;
            alreadyThere += existingBytes(new File(destDir, e.relPath), e.size);
        }
        long needed = Math.max(0L, totalBytes - alreadyThere);
        if (!destDir.exists() && !destDir.mkdirs() && !destDir.exists()) {
            throw new IOException("Cannot create game folder destination");
        }
        long usable = destDir.getUsableSpace();
        if (usable > 0L && usable < needed) {
            throw new IOException(
                String.format(
                    Locale.US,
                    "Not enough free storage (need %.1f GB, available %.1f GB)",
                    needed / 1e9,
                    usable / 1e9
                )
            );
        }

        long doneBytes = 0L;
        long lastEmitMs = 0L;
        int totalFiles = entries.size();

        for (int idx = 0; idx < totalFiles; idx++) {
            if (cancelled.get()) {
                emit(progress, "cancelled", "", idx, totalFiles, doneBytes, totalBytes);
                throw new IOException("Import cancelled");
            }
            Entry e = entries.get(idx);
            File target = safeDestFile(destDir, e.relPath);
            if (target.isFile() && target.length() == e.size) {
                doneBytes += e.size;
                continue;
            }
            File parent = target.getParentFile();
            if (parent != null && !parent.exists()) {
                //noinspection ResultOfMethodCallIgnored
                parent.mkdirs();
            }
            File part = new File(target.getParentFile(), target.getName() + ".part");
            long offset = (part.isFile() && part.length() <= e.size) ? part.length() : 0L;
            if (offset == 0L && part.exists()) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
            }
            doneBytes += offset;

            try (InputStream in = openAt(e.uri, offset);
                 FileOutputStream out = new FileOutputStream(part, offset > 0L)) {
                byte[] buf = new byte[COPY_BUFFER_BYTES];
                int n;
                while ((n = in.read(buf)) >= 0) {
                    if (cancelled.get()) {
                        emit(progress, "cancelled", e.relPath, idx, totalFiles, doneBytes, totalBytes);
                        throw new IOException("Import cancelled");
                    }
                    if (n == 0) continue;
                    out.write(buf, 0, n);
                    doneBytes += n;
                    long now = SystemClock.uptimeMillis();
                    if (now - lastEmitMs >= PROGRESS_THROTTLE_MS) {
                        lastEmitMs = now;
                        emit(progress, "copying", e.relPath, idx, totalFiles, doneBytes, totalBytes);
                    }
                }
                out.flush();
            }

            if (e.size > 0L && part.length() != e.size) {
                throw new IOException(
                    "Size mismatch for " + e.relPath + " (" + part.length() + " != " + e.size + ")"
                );
            }
            Wa2FileAccessGuard.moveReplaceExisting(part, target);
        }

        emit(progress, "verifying", "", totalFiles, totalFiles, totalBytes, totalBytes);
        if (!Wa2AssetRangeHandler.isValidWa2Directory(destDir)) {
            throw new IOException(
                "Selected folder is missing required WA2 archives (script.pak / ck-gal.pak)"
            );
        }
        emit(progress, "done", "", totalFiles, totalFiles, totalBytes, totalBytes);
    }

    private void walk(
        Uri treeUri,
        String docId,
        String prefix,
        List<Entry> out,
        AtomicBoolean cancelled,
        Set<String> visitedDocIds,
        int depth
    ) throws IOException {
        if (cancelled.get()) throw new IOException("Import cancelled");
        if (depth > MAX_WALK_DEPTH || docId == null || !visitedDocIds.add(docId)) {
            return;
        }
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId);
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
        };
        List<String[]> subDirs = new ArrayList<>();
        try (Cursor c = context.getContentResolver().query(childrenUri, proj, null, null, null)) {
            if (c != null) {
                while (c.moveToNext()) {
                    if (cancelled.get()) throw new IOException("Import cancelled");
                    String id = c.getString(0);
                    String name = c.getString(1);
                    if (name == null
                        || name.isEmpty()
                        || ".".equals(name)
                        || "..".equals(name)
                        || name.contains("/")
                        || name.contains("\\")) {
                        continue;
                    }
                    String mime = c.getString(2);
                    long size = c.isNull(3) ? 0L : Math.max(0L, c.getLong(3));
                    if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                        subDirs.add(new String[] { id, name });
                    } else if (!shouldSkipFileName(name)) {
                        Uri fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, id);
                        out.add(new Entry(fileUri, prefix + name, size));
                    }
                }
            }
        }
        for (String[] sub : subDirs) {
            walk(treeUri, sub[0], prefix + sub[1] + "/", out, cancelled, visitedDocIds, depth + 1);
        }
    }

    private InputStream openAt(Uri uri, long offset) throws IOException {
        if (offset > 0L) {
            ParcelFileDescriptor pfd = context.getContentResolver().openFileDescriptor(uri, "r");
            if (pfd != null) {
                ParcelInput fis = new ParcelInput(pfd);
                try {
                    fis.getChannel().position(offset);
                    return fis;
                } catch (IOException | RuntimeException e) {
                    try {
                        fis.close();
                    } catch (IOException ignored) {}
                    throw e;
                }
            }
        }
        InputStream input = context.getContentResolver().openInputStream(uri);
        if (input == null) {
            throw new IOException("Cannot open SAF document");
        }
        long skipped = 0L;
        while (skipped < offset) {
            long s = input.skip(offset - skipped);
            if (s <= 0L) {
                input.close();
                throw new IOException("Cannot seek SAF document to resume offset");
            }
            skipped += s;
        }
        return input;
    }

    private static final class ParcelInput extends FileInputStream {
        private final ParcelFileDescriptor pfd;

        ParcelInput(ParcelFileDescriptor pfd) {
            super(pfd.getFileDescriptor());
            this.pfd = pfd;
        }

        @Override
        public void close() throws IOException {
            try {
                super.close();
            } finally {
                pfd.close();
            }
        }
    }

    private static File safeDestFile(File destDir, String relPath) throws IOException {
        File canonRoot = destDir.getCanonicalFile();
        File target = new File(canonRoot, relPath).getCanonicalFile();
        String prefix = canonRoot.getPath() + File.separator;
        if (!target.getPath().startsWith(prefix)) {
            throw new SecurityException("SAF entry path escapes destination: " + relPath);
        }
        return target;
    }

    private static long existingBytes(File target, long expectedSize) {
        if (target.isFile() && target.length() == expectedSize) return expectedSize;
        File part = new File(target.getParentFile(), target.getName() + ".part");
        if (part.isFile() && part.length() <= expectedSize) return part.length();
        return 0L;
    }

    private static void emit(
        @Nullable ProgressCallback cb,
        String phase,
        String currentFile,
        int filesDone,
        int filesTotal,
        long bytesDone,
        long bytesTotal
    ) {
        if (cb != null) {
            cb.onProgress(phase, currentFile, filesDone, filesTotal, bytesDone, bytesTotal);
        }
    }
}
