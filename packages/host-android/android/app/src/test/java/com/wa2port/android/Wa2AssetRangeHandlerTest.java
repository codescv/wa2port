package com.wa2port.android;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class Wa2AssetRangeHandlerTest {
    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void parseRangeHeader_handlesOver4GiBOffsetsCleanly() {
        long size = 5_000_000_000L; // > 4 GiB (2^32 = 4,294,967,296)
        long start = size - 16L;
        long end = size - 1L;
        Wa2AssetRangeHandler.ByteRange r =
            Wa2AssetRangeHandler.parseRangeHeader("bytes=" + start + "-" + end, size);
        assertEquals(Wa2AssetRangeHandler.ByteRange.KIND_PARTIAL, r.kind);
        assertEquals(start, r.start);
        assertEquals(end, r.end);
        assertEquals(16L, r.length());

        Wa2AssetRangeHandler.ByteRange suffix =
            Wa2AssetRangeHandler.parseRangeHeader("bytes=-32", size);
        assertEquals(Wa2AssetRangeHandler.ByteRange.KIND_PARTIAL, suffix.kind);
        assertEquals(size - 32L, suffix.start);
        assertEquals(size - 1L, suffix.end);

        Wa2AssetRangeHandler.ByteRange oob =
            Wa2AssetRangeHandler.parseRangeHeader("bytes=" + size + "-", size);
        assertEquals(Wa2AssetRangeHandler.ByteRange.KIND_UNSATISFIABLE, oob.kind);

        // RFC 9110 §14.1.1: invalid range (last < first) and multi-range fall back to 200 full.
        Wa2AssetRangeHandler.ByteRange inverted =
            Wa2AssetRangeHandler.parseRangeHeader("bytes=5-3", size);
        assertEquals(Wa2AssetRangeHandler.ByteRange.KIND_FULL, inverted.kind);

        Wa2AssetRangeHandler.ByteRange multi =
            Wa2AssetRangeHandler.parseRangeHeader("bytes=0-3,5-8", size);
        assertEquals(Wa2AssetRangeHandler.ByteRange.KIND_FULL, multi.kind);
    }

    @Test
    public void validateCandidateRoot_rejectsInsideAndAboveAppDataDir() throws Exception {
        File base = tmp.newFolder("env");
        File dataDir = new File(base, "data/user/0/com.wa2port.android");
        File filesDir = new File(dataDir, "files");
        File inside = new File(filesDir, "wa2");
        File outside = new File(base, "external/wa2");
        inside.mkdirs();
        outside.mkdirs();

        // Reject root equal to dataDir, inside dataDir, inside filesDir, or ancestor above dataDir.
        assertNull(Wa2AssetRangeHandler.validateCandidateRoot(dataDir, dataDir, filesDir));
        assertNull(Wa2AssetRangeHandler.validateCandidateRoot(filesDir, dataDir, filesDir));
        assertNull(Wa2AssetRangeHandler.validateCandidateRoot(inside, dataDir, filesDir));
        assertNull(Wa2AssetRangeHandler.validateCandidateRoot(dataDir.getParentFile(), dataDir, filesDir));
        assertNull(Wa2AssetRangeHandler.validateCandidateRoot(base, dataDir, filesDir));

        // Accept sibling/external directory outside dataDir.
        File ok = Wa2AssetRangeHandler.validateCandidateRoot(outside, dataDir, filesDir);
        assertNotNull(ok);
        assertEquals(outside.getCanonicalFile(), ok);
    }

    @Test
    public void resolveSafeChild_rejectsTraversalAndEscapingSymlinks() throws Exception {
        File env = tmp.newFolder("jail");
        File root = new File(env, "wa2");
        File sibling = new File(env, "wa2_evil");
        File dataDir = new File(env, "appdata");
        root.mkdirs();
        sibling.mkdirs();
        dataDir.mkdirs();

        File goodFile = new File(root, "script.pak");
        try (FileOutputStream fos = new FileOutputStream(goodFile)) {
            fos.write("KCAP".getBytes(StandardCharsets.US_ASCII));
        }
        File secretFile = new File(sibling, "secret.txt");
        try (FileOutputStream fos = new FileOutputStream(secretFile)) {
            fos.write("SECRET".getBytes(StandardCharsets.US_ASCII));
        }
        File escapeLink = new File(root, "escape.pak");
        Files.createSymbolicLink(escapeLink.toPath(), secretFile.toPath());

        File canonRoot = root.getCanonicalFile();
        assertNotNull(
            Wa2AssetRangeHandler.resolveSafeChild(canonRoot, "script.pak", "script.pak", dataDir, null, false)
        );
        assertNull(
            Wa2AssetRangeHandler.resolveSafeChild(canonRoot, "../wa2_evil/secret.txt", "../wa2_evil/secret.txt", dataDir, null, false)
        );
        assertNull(
            Wa2AssetRangeHandler.resolveSafeChild(canonRoot, "%2e%2e/wa2_evil/secret.txt", "escape", dataDir, null, false)
        );
        assertNull(
            Wa2AssetRangeHandler.resolveSafeChild(canonRoot, "escape.pak", "escape.pak", dataDir, null, false)
        );
    }

    @Test
    public void fileChannelRangeInputStream_readsExactSliceAbove4GiBSparseFile() throws Exception {
        File sparse = tmp.newFile("spike_sparse.bin");
        long offset = 4_294_967_312L; // 4 GiB + 16 bytes
        byte[] marker = "WA2_GT4GB_MARKER".getBytes(StandardCharsets.US_ASCII);
        try (FileChannel ch = FileChannel.open(
            sparse.toPath(),
            StandardOpenOption.WRITE,
            StandardOpenOption.SPARSE
        )) {
            ch.position(offset);
            ByteBuffer bb = ByteBuffer.wrap(marker);
            while (bb.hasRemaining()) {
                ch.write(bb);
            }
        }
        assertEquals(offset + marker.length, sparse.length());

        byte[] readBack = new byte[marker.length];
        try (InputStream is = new Wa2AssetRangeHandler.FileChannelRangeInputStream(
            sparse,
            offset,
            marker.length
        )) {
            int total = 0;
            while (total < readBack.length) {
                int n = is.read(readBack, total, readBack.length - total);
                if (n < 0) break;
                total += n;
            }
            assertEquals(marker.length, total);
            assertEquals(-1, is.read());
        }
        assertArrayEquals(marker, readBack);
    }

    @Test
    public void resolveEffectiveRangeHeader_supportsQueryParamStartAndEndOver4GiB() throws Exception {
        long size = 5_000_000_000L; // > 4 GiB
        long start = 4_294_967_312L;
        long end = start + 15L;

        // No Range header on the wire -> ?start=&end= maps cleanly to bytes=<start>-<end>.
        String eff = Wa2AssetRangeHandler.resolveEffectiveRangeHeader(
            null,
            Long.toString(start),
            Long.toString(end)
        );
        assertEquals("bytes=" + start + "-" + end, eff);

        Wa2AssetRangeHandler.ByteRange parsed = Wa2AssetRangeHandler.parseRangeHeader(eff, size);
        assertEquals(Wa2AssetRangeHandler.ByteRange.KIND_PARTIAL, parsed.kind);
        assertEquals(start, parsed.start);
        assertEquals(end, parsed.end);
        assertEquals(16L, parsed.length());

        // Open-ended ?start=<n> without end reads to EOF.
        String openEnded = Wa2AssetRangeHandler.resolveEffectiveRangeHeader(null, Long.toString(start), null);
        assertEquals("bytes=" + start + "-", openEnded);
        Wa2AssetRangeHandler.ByteRange openParsed = Wa2AssetRangeHandler.parseRangeHeader(openEnded, size);
        assertEquals(Wa2AssetRangeHandler.ByteRange.KIND_PARTIAL, openParsed.kind);
        assertEquals(size - 1L, openParsed.end);

        // Out-of-bounds ?start= returns unsatisfiable (416).
        String oob = Wa2AssetRangeHandler.resolveEffectiveRangeHeader(null, Long.toString(size), Long.toString(size + 10L));
        assertEquals(
            Wa2AssetRangeHandler.ByteRange.KIND_UNSATISFIABLE,
            Wa2AssetRangeHandler.parseRangeHeader(oob, size).kind
        );

        // Absent both Range header and ?start= returns null (full 200).
        assertNull(Wa2AssetRangeHandler.resolveEffectiveRangeHeader(null, null, null));

        // Explicit Range header takes precedence when present.
        assertEquals(
            "bytes=0-3",
            Wa2AssetRangeHandler.resolveEffectiveRangeHeader("bytes=0-3", "10", "20")
        );

        // End-to-end FileChannel read using the resolved ?start=&end= ByteRange on a >4 GiB sparse file.
        File sparse = tmp.newFile("query_range_sparse.bin");
        byte[] marker = "QUERY_RANGE_4GB!".getBytes(StandardCharsets.US_ASCII);
        try (FileChannel ch = FileChannel.open(
            sparse.toPath(),
            StandardOpenOption.WRITE,
            StandardOpenOption.SPARSE
        )) {
            ch.position(start);
            ByteBuffer bb = ByteBuffer.wrap(marker);
            while (bb.hasRemaining()) ch.write(bb);
        }
        String qHeader = Wa2AssetRangeHandler.resolveEffectiveRangeHeader(
            null,
            Long.toString(start),
            Long.toString(start + marker.length - 1L)
        );
        Wa2AssetRangeHandler.ByteRange qRange =
            Wa2AssetRangeHandler.parseRangeHeader(qHeader, sparse.length());
        assertEquals(Wa2AssetRangeHandler.ByteRange.KIND_PARTIAL, qRange.kind);
        byte[] actual = new byte[(int) qRange.length()];
        try (InputStream is = new Wa2AssetRangeHandler.FileChannelRangeInputStream(
            sparse,
            qRange.start,
            qRange.length()
        )) {
            int off = 0;
            while (off < actual.length) {
                int n = is.read(actual, off, actual.length - off);
                if (n < 0) break;
                off += n;
            }
            assertEquals(actual.length, off);
        }
        assertArrayEquals(marker, actual);
    }
}
