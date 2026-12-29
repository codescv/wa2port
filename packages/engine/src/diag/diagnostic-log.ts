import { DiagnosticLogRedactor } from './log-redactor.js';
import { formatFileStamp, formatIsoLocalOffset, localToEpochMs, zonedParts } from '../util/time.js';
import { utf8Decode, utf8Encode, utf8Length } from '../util/kt.js';

export interface DiagEntry {
  readonly epochMs: number;
  readonly line: string;
  readonly utf8Bytes: number;
}

export interface DiagSnapshot {
  readonly lines: readonly string[];
  readonly bufferedCount: number;
  readonly droppedCount: number;
}

/**
 * Pure in-memory circular diagnostic log buffer (port of `DiagnosticRingBuffer`): zero disk I/O,
 * bounded by [maxEntries] AND [maxBytes] (UTF-8), redacts before collapsing / truncating, local
 * timestamps with explicit numeric offset.
 */
export class DiagnosticRingBuffer {
  static readonly DEFAULT_MAX_ENTRIES = 2000;
  static readonly DEFAULT_MAX_BYTES = 256 * 1024;
  static readonly DEFAULT_WINDOW_MS = 600_000;
  static readonly MAX_MESSAGE_CHARS = 4000;
  static readonly MAX_EXPORT_BYTES = 192 * 1024;
  static readonly APP_RING_BUDGET_BYTES = 112 * 1024;
  static readonly SYSTEM_LOG_BUDGET_BYTES = 64 * 1024;
  static readonly MAX_CRASH_BYTES = 32 * 1024;
  static readonly CRASH_MAX_AGE_MS = 30 * 60 * 1000;
  static readonly STALE_FILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  static readonly CRASH_RING_LINES = 40;

  private deque: DiagEntry[] = [];
  private currentBytes = 0;
  private dropped = 0;

  constructor(
    readonly maxEntries: number = DiagnosticRingBuffer.DEFAULT_MAX_ENTRIES,
    readonly maxBytes: number = DiagnosticRingBuffer.DEFAULT_MAX_BYTES,
    private readonly clockMs: () => number = Date.now,
    private readonly timeZone: () => string | undefined = () => undefined,
  ) {}

  /** Records one sanitized, redacted breadcrumb line. */
  log(tag: string, message: string, epochMs: number = this.clockMs()): void {
    const cleanTag = DiagnosticRingBuffer.sanitizeTag(tag);
    const redacted = DiagnosticLogRedactor.redact(message);
    const collapsed = DiagnosticRingBuffer.collapseNewlines(redacted);
    const bounded = DiagnosticRingBuffer.truncateCharsSafe(collapsed, DiagnosticRingBuffer.MAX_MESSAGE_CHARS);
    const ts = formatIsoLocalOffset(epochMs, this.timeZone());
    let formatted = `${ts} [${cleanTag}] ${bounded}`;
    let bytes = utf8Length(formatted) + 1;
    if (bytes > this.maxBytes && this.maxBytes > 1) {
      formatted = DiagnosticRingBuffer.truncateUtf8Safe(formatted, this.maxBytes - 1);
      bytes = utf8Length(formatted) + 1;
    }
    while (this.deque.length >= this.maxEntries || (this.deque.length > 0 && this.currentBytes + bytes > this.maxBytes)) {
      const evicted = this.deque.shift()!;
      this.currentBytes -= evicted.utf8Bytes;
      this.dropped++;
    }
    if (bytes <= this.maxBytes) {
      this.deque.push({ epochMs, line: formatted, utf8Bytes: bytes });
      this.currentBytes += bytes;
    } else this.dropped++;
  }

  /** Entries within `[nowMs - windowMs, ∞)` alongside buffer counters. */
  snapshotRecent(windowMs: number = DiagnosticRingBuffer.DEFAULT_WINDOW_MS, nowMs: number = this.clockMs()): DiagSnapshot {
    const cutoff = nowMs - Math.max(windowMs, 0);
    return { lines: this.deque.filter((e) => e.epochMs >= cutoff).map((e) => e.line), bufferedCount: this.deque.length, droppedCount: this.dropped };
  }

  recentLines(limit: number = DiagnosticRingBuffer.CRASH_RING_LINES): string[] {
    if (limit <= 0 || this.deque.length === 0) return [];
    return this.deque.slice(this.deque.length - Math.min(limit, this.deque.length)).map((e) => e.line);
  }

  size(): number {
    return this.deque.length;
  }

  totalBytes(): number {
    return this.currentBytes;
  }

  droppedCount(): number {
    return this.dropped;
  }

  clear(): void {
    this.deque = [];
    this.currentBytes = 0;
    this.dropped = 0;
  }

  static formatIsoLocalOffset(epochMs: number, timeZone?: string): string {
    return formatIsoLocalOffset(epochMs, timeZone);
  }

  /** `<slug>-<platform>-diag-YYYYMMDD-HHmmss.txt`. */
  static formatAttachmentFilename(slug: string, epochMs: number, timeZone?: string, platform = 'android'): string {
    return `${slug}-${platform}-diag-${formatFileStamp(epochMs, timeZone)}.txt`;
  }

  static sanitizeTag(raw: string): string {
    let cleaned = '';
    for (const ch of raw) {
      const u = ch.toUpperCase();
      if (u.length === 1 && /[A-Z0-9_-]/.test(u)) cleaned += u;
    }
    return cleaned.length > 0 ? cleaned : 'APP';
  }

  static collapseNewlines(raw: string): string {
    return raw.split('\r\n').join('\\n').split('\r').join('\\n').split('\n').join('\\n');
  }

  /** Surrogate-pair-safe character truncation. */
  static truncateCharsSafe(s: string, maxChars: number): string {
    if (s.length <= maxChars) return s;
    if (maxChars <= 1) return '\u2026'.slice(0, Math.max(maxChars, 0));
    let cut = maxChars - 1;
    const c = s.charCodeAt(cut - 1);
    if (cut > 0 && c >= 0xd800 && c <= 0xdbff) cut--;
    return `${s.substring(0, cut)}\u2026`;
  }

  /** UTF-8 boundary-safe head truncation. */
  static truncateUtf8Safe(s: string, maxBytes: number): string {
    if (maxBytes <= 0) return '';
    const bytes = utf8Encode(s);
    if (bytes.length <= maxBytes) return s;
    let end = maxBytes;
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
    return utf8Decode(bytes, 0, end);
  }

  /** Newest-preserving truncation with a `# … truncated <N> earlier bytes …` marker. */
  static truncateNewestPreservingUtf8(lines: readonly string[], maxBytes: number): string {
    if (lines.length === 0 || maxBytes <= 0) return '';
    const fullText = lines.join('\n');
    const fullBytes = utf8Length(fullText);
    if (fullBytes <= maxBytes) return fullText;
    let keptBytes = 0;
    let startIdx = lines.length;
    for (let i = lines.length - 1; i >= 0; i--) {
      const lineBytes = utf8Length(lines[i]!);
      const sep = startIdx < lines.length ? 1 : 0;
      const candidateKept = keptBytes + lineBytes + sep;
      const dropped = Math.max(fullBytes - candidateKept, 0);
      const markerBytes = utf8Length(truncationMarker(dropped));
      if (markerBytes + candidateKept > maxBytes) break;
      keptBytes = candidateKept;
      startIdx = i;
    }
    if (startIdx >= lines.length) {
      const marker = truncationMarker(fullBytes);
      const markerBytes = utf8Length(marker);
      if (markerBytes >= maxBytes) return DiagnosticRingBuffer.truncateUtf8Safe(marker.replace(/\n+$/, ''), maxBytes);
      return marker + DiagnosticRingBuffer.truncateUtf8Safe(lines[lines.length - 1]!, maxBytes - markerBytes);
    }
    const keptText = lines.slice(startIdx).join('\n');
    return truncationMarker(Math.max(fullBytes - keptBytes, 1)) + keptText;
  }
}

function truncationMarker(earlierBytes: number): string {
  return `# \u2026 truncated ${earlierBytes} earlier bytes \u2026\n`;
}

function capHeadAtNewlineUtf8(text: string, maxBytes: number): string {
  if (utf8Length(text) <= maxBytes) return text;
  const suffix = '\n# \u2026 crash truncated \u2026';
  const suffixBytes = utf8Length(suffix);
  if (maxBytes <= suffixBytes) return DiagnosticRingBuffer.truncateUtf8Safe(text, maxBytes);
  const head = DiagnosticRingBuffer.truncateUtf8Safe(text, maxBytes - suffixBytes);
  const nl = head.lastIndexOf('\n');
  const cleanHead = nl > Math.trunc(head.length / 2) ? head.substring(0, nl) : head;
  return cleanHead + suffix;
}

/** Crash file codec shared by crash capture and feedback staging (port of `CrashLogStorage`, I/O-free). */
export const CrashLogStorage = {
  CRASH_SUBDIR: 'diag',
  CRASH_FILENAME: 'last_crash.txt',

  /** Formats, redacts and caps (≤ 32 KiB) the `last_crash.txt` payload (the host writes it). */
  formatCrash(
    threadName: string,
    stackTrace: string,
    recentRingLines: readonly string[],
    nowMs: number = Date.now(),
    timeZone?: string,
    maxBytes: number = DiagnosticRingBuffer.MAX_CRASH_BYTES,
  ): string {
    let raw = `time: ${formatIsoLocalOffset(nowMs, timeZone)}\nthread: ${threadName}\n${stackTrace.replace(/\s+$/, '')}\n`;
    if (recentRingLines.length > 0) {
      raw += `--- recent ring buffer (last ${recentRingLines.length}) ---\n`;
      for (const l of recentRingLines) raw += `${l}\n`;
    }
    return capHeadAtNewlineUtf8(DiagnosticLogRedactor.redact(raw), maxBytes);
  },

  /**
   * Decides what to do with a stored crash file: `delete` when older than 24 h, `ignore` when older
   * than 30 min or blank, otherwise the redacted, capped text.
   */
  readRecentCrashIfFresh(
    text: string | null,
    lastModifiedMs: number,
    nowMs: number = Date.now(),
    maxAgeMs: number = DiagnosticRingBuffer.CRASH_MAX_AGE_MS,
    staleDeleteAgeMs: number = DiagnosticRingBuffer.STALE_FILE_MAX_AGE_MS,
    maxBytes: number = DiagnosticRingBuffer.MAX_CRASH_BYTES,
  ): { action: 'delete' | 'ignore' } | { action: 'use'; text: string } {
    if (text === null) return { action: 'ignore' };
    const age = nowMs - lastModifiedMs;
    if (age > staleDeleteAgeMs) return { action: 'delete' };
    if (age > maxAgeMs) return { action: 'ignore' };
    if (/^\s*$/.test(text)) return { action: 'ignore' };
    return { action: 'use', text: capHeadAtNewlineUtf8(DiagnosticLogRedactor.redact(text.replace(/\s+$/, '')), maxBytes) };
  },

  /** Names of staged files older than [maxAgeMs] (the host deletes them). */
  staleFiles(files: readonly { name: string; lastModifiedMs: number }[], nowMs: number = Date.now(), maxAgeMs: number = DiagnosticRingBuffer.STALE_FILE_MAX_AGE_MS): string[] {
    const cutoff = nowMs - Math.max(maxAgeMs, 0);
    return files.filter((f) => f.lastModifiedMs < cutoff).map((f) => f.name);
  },
};

export interface ExportReportArgs {
  readonly subject: string;
  readonly versionName: string;
  readonly versionCode: number;
  readonly osInfo: string;
  readonly deviceInfo: string;
  readonly locale: string;
  readonly userTitle?: string;
  readonly userDescription?: string;
  readonly stateLines?: readonly string[];
  readonly previousCrash?: string | null;
  readonly systemLogLines?: readonly string[];
  readonly ringBuffer?: DiagnosticRingBuffer;
  readonly nowMs?: number;
  readonly uptimeSec?: number;
  readonly windowMs?: number;
  readonly timeZone?: string;
  readonly maxTotalBytes?: number;
}

const processStartMs = Date.now();
const sharedRing = new DiagnosticRingBuffer();

/** Process-wide diagnostic log + ≤ 192 KiB feedback export builder (port of `Wa2DiagLog`). */
export const Wa2DiagLog = {
  APP_NAME: 'WA2Port',
  PROJECT_ALIAS: 'wa2port',
  ATTACHMENT_SLUG: 'wa2port',
  processStartMs,
  ring: sharedRing,

  log(tag: string, message: string): void {
    sharedRing.log(tag, message);
  },

  formatAttachmentFilename(nowMs: number = Date.now(), timeZone?: string, platform = 'android'): string {
    return DiagnosticRingBuffer.formatAttachmentFilename('wa2port', nowMs, timeZone, platform);
  },

  /** Header + `[PREVIOUS CRASH]` + `[APP RING BUFFER — last 10m]` + `[SYSTEM LOG — last 10m]`, all redacted. */
  buildExportReport(a: ExportReportArgs): string {
    const ring = a.ringBuffer ?? sharedRing;
    const nowMs = a.nowMs ?? Date.now();
    const uptimeSec = a.uptimeSec ?? Math.max(Math.trunc((nowMs - processStartMs) / 1000), 0);
    const windowMs = a.windowMs ?? DiagnosticRingBuffer.DEFAULT_WINDOW_MS;
    const maxTotalBytes = a.maxTotalBytes ?? DiagnosticRingBuffer.MAX_EXPORT_BYTES;
    const red = DiagnosticLogRedactor.redact;
    const snap = ring.snapshotRecent(windowMs, nowMs);
    const cleanSubject = red(a.subject.replace(/\r/g, '').replace(/\n/g, ' ').trim());
    const cleanTitle = red((a.userTitle ?? '').replace(/\r/g, '').replace(/\n/g, ' ').trim());
    const cleanDesc = red((a.userDescription ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim());
    let header = `# WA2Port Diagnostic Log\nSubject: ${cleanSubject}\nProject: wa2port\n`;
    if (cleanTitle.length > 0) header += `User Title: ${cleanTitle}\n`;
    if (cleanDesc.length > 0) header += `User Description:\n${cleanDesc}\n`;
    header += `# generated: ${formatIsoLocalOffset(nowMs, a.timeZone)}\n`;
    header += `# app: wa2port ${a.versionName} (${a.versionCode})\n`;
    header += `# os: ${red(a.osInfo)}\n`;
    header += `# device: ${red(a.deviceInfo)}\n`;
    header += `# locale: ${a.locale}\n`;
    header += `# uptime: ${uptimeSec}s\n`;
    header += `# window: ${Math.trunc(windowMs / 60_000)}m\n`;
    header += `# ring: entries=${snap.bufferedCount} dropped=${snap.droppedCount}\n`;
    for (const line of a.stateLines ?? []) {
      const r = red(line.replace(/\r/g, '').replace(/\n/g, ' ').trim());
      if (r.length > 0) header += `# state: ${r}\n`;
    }
    const crashRaw = a.previousCrash?.trim() ?? '';
    let crashSection = '';
    if (crashRaw.length > 0) {
      const prefix = '\n[PREVIOUS CRASH]\n';
      const maxBody = Math.max(DiagnosticRingBuffer.MAX_CRASH_BYTES - utf8Length(prefix), 0);
      crashSection = `${prefix}${DiagnosticRingBuffer.truncateUtf8Safe(red(crashRaw), maxBody)}\n`;
    }
    const headerBytes = utf8Length(header);
    const crashBytes = utf8Length(crashSection);
    const remainingAfterFixed = Math.max(maxTotalBytes - headerBytes - crashBytes, 0);
    const ringHeader = '\n[APP RING BUFFER \u2014 last 10m]\n';
    const ringHeaderBytes = utf8Length(ringHeader);
    const ringBudget = Math.min(DiagnosticRingBuffer.APP_RING_BUDGET_BYTES, Math.max(remainingAfterFixed - ringHeaderBytes - 1, 0));
    const ringRedacted = snap.lines.map((l) => red(l));
    const ringBody = ringRedacted.length === 0 ? '(no entries in last 10m)' : DiagnosticRingBuffer.truncateNewestPreservingUtf8(ringRedacted, ringBudget);
    const ringSection = remainingAfterFixed > ringHeaderBytes + 4 ? `${ringHeader}${ringBody}\n` : '';
    const usedSoFar = headerBytes + crashBytes + utf8Length(ringSection);
    const remainingForSys = Math.max(maxTotalBytes - usedSoFar, 0);
    const sysHeader = '\n[SYSTEM LOG \u2014 last 10m]\n';
    const sysHeaderBytes = utf8Length(sysHeader);
    const sysBudget = Math.min(DiagnosticRingBuffer.SYSTEM_LOG_BUDGET_BYTES, Math.max(remainingForSys - sysHeaderBytes - 1, 0));
    const sysRedacted = (a.systemLogLines ?? []).map((l) => l.replace(/\r+$/, '')).filter((l) => l.length > 0).map((l) => red(l));
    let sysSection = '';
    if (remainingForSys > sysHeaderBytes + 4) {
      const body = sysRedacted.length === 0 ? '(no process logcat entries in last 10m)' : DiagnosticRingBuffer.truncateNewestPreservingUtf8(sysRedacted, sysBudget);
      sysSection = `${sysHeader}${body}\n`;
    }
    const combined = header + crashSection + ringSection + sysSection;
    return utf8Length(combined) <= maxTotalBytes ? combined : DiagnosticRingBuffer.truncateUtf8Safe(combined, maxTotalBytes);
  },
};

/** Parser & filter for `logcat -d -v threadtime` lines (port of `LogcatThreadtimeParser`). */
export const LogcatThreadtimeParser = {
  DEFAULT_WINDOW_MS: 600_000,
  MAX_OUTPUT_BYTES: 64 * 1024,

  parseTimestampMs(line: string, nowMs: number, timeZone?: string): number | null {
    const m = /^(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})\s+.*$/.exec(line);
    if (!m) return null;
    const [month, day, hour, minute, second, millis] = m.slice(1).map(Number) as [number, number, number, number, number, number];
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    const currentYear = zonedParts(nowMs, timeZone).year;
    const primary = localToEpochMs(currentYear, month, day, hour, minute, second, millis, timeZone);
    if (primary !== null && primary <= nowMs + 24 * 60 * 60 * 1000) return primary;
    const prev = localToEpochMs(currentYear - 1, month, day, hour, minute, second, millis, timeZone);
    return prev ?? primary;
  },

  filterAndRedact(rawLines: readonly string[], nowMs: number, windowMs = 600_000, timeZone?: string, maxBytes = 64 * 1024): string[] {
    if (rawLines.length === 0 || maxBytes <= 0) return [];
    const cutoff = nowMs - Math.max(windowMs, 0);
    const kept: string[] = [];
    let lastKept = false;
    for (const raw of rawLines) {
      const line = raw.replace(/\r+$/, '');
      if (line.length === 0) continue;
      if (/^-{5,}\s+beginning of\b.*$/.test(line)) {
        lastKept = false;
        continue;
      }
      const ts = LogcatThreadtimeParser.parseTimestampMs(line, nowMs, timeZone);
      if (ts !== null) {
        lastKept = ts >= cutoff;
        if (lastKept) kept.push(DiagnosticLogRedactor.redact(line));
      } else if (lastKept) kept.push(DiagnosticLogRedactor.redact(line));
    }
    return LogcatThreadtimeParser.capNewestLinesUtf8(kept, maxBytes);
  },

  capNewestLinesUtf8(lines: readonly string[], maxBytes: number): string[] {
    if (lines.length === 0 || maxBytes <= 0) return [];
    let total = 0;
    let startIdx = lines.length;
    for (let i = lines.length - 1; i >= 0; i--) {
      const lineBytes = utf8Length(lines[i]!);
      const sep = startIdx < lines.length ? 1 : 0;
      if (total + lineBytes + sep > maxBytes) break;
      total += lineBytes + sep;
      startIdx = i;
    }
    return startIdx === 0 ? lines.slice() : lines.slice(startIdx);
  },
};
