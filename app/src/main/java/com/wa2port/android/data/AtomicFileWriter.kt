package com.wa2port.android.data

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Shared per-path synchronized, crash-safe atomic file persistence helper used across
 * [SaveStore], [com.wa2port.android.game.GameSession], [com.wa2port.android.AppViewModel],
 * and [com.wa2port.android.sync.CloudSyncEngine].
 *
 * Writes go to a unique per-write hidden temp file in the target's parent directory, call
 * [java.io.FileDescriptor.sync], and perform an atomic POSIX `renameTo(target)` WITHOUT
 * pre-deleting [target] (falling back to delete+rename only if `renameTo` returns `false` on a
 * non-POSIX filesystem). Per-canonical-path locking guarantees concurrent writers/mergers to the
 * same save slot, `locks.json`, or `system.json` never interleave or clobber one another.
 */
object AtomicFileWriter {
    private val pathLocks = ConcurrentHashMap<String, Any>()

    fun lockKey(target: File): String = runCatching { target.canonicalPath }.getOrElse { target.absolutePath }

    /** Runs [block] while holding the process-wide lock for [target]'s canonical path. */
    fun <T> withFileLock(target: File, block: () -> T): T {
        val lock = pathLocks.computeIfAbsent(lockKey(target)) { Any() }
        return synchronized(lock, block)
    }

    /** Atomically writes [bytes] to [target] while holding [target]'s per-path lock. */
    fun writeBytes(target: File, bytes: ByteArray) {
        withFileLock(target) {
            writeBytesLocked(target, bytes)
        }
    }

    /** Atomically writes UTF-8 [text] to [target] while holding [target]'s per-path lock. */
    fun writeText(target: File, text: String) {
        writeBytes(target, text.toByteArray(Charsets.UTF_8))
    }

    /**
     * Atomically writes [bytes] to [target]. Callers MUST hold [withFileLock] for [target] (or call
     * [writeBytes] instead).
     */
    internal fun writeBytesLocked(target: File, bytes: ByteArray) {
        val parent = target.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        val tmp = File(parent, ".${target.name}.${UUID.randomUUID()}.tmp")
        var moved = false
        try {
            FileOutputStream(tmp).use { fos ->
                fos.write(bytes)
                fos.flush()
                runCatching { fos.fd.sync() }
            }
            if (tmp.renameTo(target)) {
                moved = true
                return
            }
            // Fallback for non-POSIX filesystems (e.g. FAT/Windows) where rename cannot overwrite.
            if (target.exists() && !target.delete()) {
                throw IOException("Failed to replace existing target file: ${target.path}")
            }
            if (!tmp.renameTo(target)) {
                throw IOException("Failed to rename temp file to target: ${target.path}")
            }
            moved = true
        } finally {
            if (!moved) {
                runCatching { tmp.delete() }
            }
        }
    }

    /**
     * Reads [target] if present, transforms it via [transform], and atomically writes back the
     * resulting bytes (if non-null) under a single [withFileLock] critical section.
     */
    fun updateBytes(target: File, transform: (existingBytes: ByteArray?) -> ByteArray?): ByteArray? =
        withFileLock(target) {
            val existing = if (target.isFile) runCatching { target.readBytes() }.getOrNull() else null
            val next = transform(existing) ?: return@withFileLock null
            writeBytesLocked(target, next)
            next
        }
}
