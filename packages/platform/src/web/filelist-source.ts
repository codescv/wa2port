import type { ResourceEntry, ResourceSource } from '@wa2port/engine';

function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/**
 * Zero-copy session-only `<input type="file" webkitdirectory>` `ResourceSource` backed by `File.slice`.
 * Strips the common top-level selected folder prefix from `file.webkitRelativePath`.
 */
export class FileListResourceSource implements ResourceSource {
  readonly kind = 'web-filelist' as const;
  readonly displayLabel: string;
  private readonly filesByLowerPath = new Map<string, { relPath: string; file: File }>();

  constructor(files: Iterable<File>, displayLabel?: string) {
    const list = [...files];
    let rootFolderName = displayLabel ?? '';

    for (const file of list) {
      const rawRel =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const parts = normalizeRelPath(rawRel).split('/').filter(Boolean);
      if (parts.length === 0) continue;
      if (parts.length > 1) {
        if (!rootFolderName) rootFolderName = parts[0]!;
        const inner = parts.slice(1).join('/');
        this.filesByLowerPath.set(inner.toLowerCase(), { relPath: inner, file });
      } else {
        const inner = parts[0]!;
        this.filesByLowerPath.set(inner.toLowerCase(), { relPath: inner, file });
      }
    }
    this.displayLabel = rootFolderName || 'Selected Folder';
  }

  async listDir(relDir: string): Promise<readonly ResourceEntry[]> {
    const prefix = normalizeRelPath(relDir).toLowerCase();
    const prefixSlash = prefix ? `${prefix}/` : '';
    const seenDirs = new Set<string>();
    const out: ResourceEntry[] = [];

    for (const [lowerPath, { relPath, file }] of this.filesByLowerPath.entries()) {
      if (prefixSlash && !lowerPath.startsWith(prefixSlash)) continue;
      const rest = prefixSlash ? relPath.slice(prefixSlash.length) : relPath;
      if (!rest) continue;
      const slash = rest.indexOf('/');
      if (slash >= 0) {
        const dirName = rest.slice(0, slash);
        const dirLower = dirName.toLowerCase();
        if (!seenDirs.has(dirLower)) {
          seenDirs.add(dirLower);
          out.push({ name: dirName, lowerName: dirLower, isDirectory: true, size: 0 });
        }
      } else {
        out.push({ name: rest, lowerName: rest.toLowerCase(), isDirectory: false, size: file.size });
      }
    }

    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async stat(relPath: string): Promise<{ size: number } | null> {
    const hit = this.filesByLowerPath.get(normalizeRelPath(relPath).toLowerCase());
    return hit ? { size: hit.file.size } : null;
  }

  async readRange(relPath: string, offset: number, length: number): Promise<Uint8Array> {
    if (offset < 0 || !Number.isSafeInteger(offset)) {
      throw new RangeError(`Invalid readRange offset: ${offset}`);
    }
    if (length <= 0) return new Uint8Array(0);
    const hit = this.filesByLowerPath.get(normalizeRelPath(relPath).toLowerCase());
    if (!hit) throw new Error(`Resource not found: ${relPath}`);
    const start = Math.min(offset, hit.file.size);
    const end = Math.min(offset + Math.trunc(length), hit.file.size);
    if (end <= start) return new Uint8Array(0);
    const buf = await hit.file.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  }

  toRangeUrl(): null {
    return null;
  }

  async getFileObject(relPath: string): Promise<File | null> {
    return this.filesByLowerPath.get(normalizeRelPath(relPath).toLowerCase())?.file ?? null;
  }

  async close(): Promise<void> {
    this.filesByLowerPath.clear();
  }
}
