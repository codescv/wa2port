import type { Wa2Strings } from '../i18n/strings.js';
import { pad2, zonedParts } from '../util/time.js';

/**
 * Title-screen "Sync Saves" button subtitle (port of `LatestSaveLabel.kt`): the newest local save
 * time (auto, quick and manual slots), a syncing label, or "no saves".
 */
export const LatestSaveLabel = {
  /** Newest positive timestamp (null / non-positive entries are empty slots), or null. */
  latestTimestamp(timestamps: Iterable<number | null | undefined>): number | null {
    let best: number | null = null;
    for (const t of timestamps) {
      if (t == null || t <= 0) continue;
      if (best === null || t > best) best = t;
    }
    return best;
  },

  /** `MM-dd HH:mm` in [timeZone], with the year (`yyyy-MM-dd HH:mm`) when not in [nowMs]'s year. */
  formatTime(timestampMs: number, nowMs: number, timeZone?: string): string {
    const t = zonedParts(timestampMs, timeZone);
    const now = zonedParts(nowMs, timeZone);
    const md = `${pad2(t.month)}-${pad2(t.day)} ${pad2(t.hour)}:${pad2(t.minute)}`;
    return t.year === now.year ? md : `${String(t.year).padStart(4, '0')}-${md}`;
  },

  subtitle(latestSaveMs: number | null, nowMs: number, strings: Wa2Strings, syncing = false, timeZone?: string): string {
    if (syncing) return strings.titleSyncSyncing;
    if (latestSaveMs === null || latestSaveMs <= 0) return strings.titleSyncNoSaves;
    return strings.titleSyncLatest(LatestSaveLabel.formatTime(latestSaveMs, nowMs, timeZone));
  },
};
