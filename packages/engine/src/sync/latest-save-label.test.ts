import { describe, expect, it } from 'vitest';
import { LatestSaveLabel } from './latest-save-label.js';
import { stringsForLanguage } from '../i18n/strings.js';
import { localToEpochMs } from '../util/time.js';

/** Port of `LatestSaveLabelTest.kt`. */
const SH = 'Asia/Shanghai';
const NY = 'America/New_York';
const zh = stringsForLanguage('ZH');
const en = stringsForLanguage('EN');
const ja = stringsForLanguage('JA');

function ms(y: number, mo: number, d: number, h: number, mi: number, zone: string = SH): number {
  return zone === 'UTC' ? Date.UTC(y, mo - 1, d, h, mi) : localToEpochMs(y, mo, d, h, mi, 0, 0, zone)!;
}

describe('LatestSaveLabel', () => {
  it('ms() helper matches known instants', () => {
    expect(ms(2026, 12, 3, 17, 20)).toBe(Date.UTC(2026, 11, 3, 9, 20));
  });

  it('latestTimestamp picks newest and ignores empty slots', () => {
    expect(LatestSaveLabel.latestTimestamp([])).toBeNull();
    expect(LatestSaveLabel.latestTimestamp([null, 0, -5])).toBeNull();
    expect(LatestSaveLabel.latestTimestamp([100, 300, 200])).toBe(300);
    expect(LatestSaveLabel.latestTimestamp([null, 500, 0, 499])).toBe(500);
  });

  it('formats same year without year in local zone', () => {
    const now = ms(2026, 12, 3, 18, 0);
    expect(LatestSaveLabel.formatTime(ms(2026, 12, 3, 17, 20), now, SH)).toBe('12-03 17:20');
    expect(LatestSaveLabel.formatTime(ms(2026, 1, 1, 0, 5), now, SH)).toBe('01-01 00:05');
  });

  it('formats other year with year', () => {
    const now = ms(2026, 1, 2, 9, 0);
    expect(LatestSaveLabel.formatTime(ms(2025, 12, 31, 23, 59), now, SH)).toBe('2025-12-31 23:59');
  });

  it('uses the given time zone', () => {
    const t = ms(2026, 12, 3, 1, 30, 'UTC');
    const now = ms(2026, 12, 3, 12, 0, 'UTC');
    expect(LatestSaveLabel.formatTime(t, now, SH)).toBe('12-03 09:30');
    expect(LatestSaveLabel.formatTime(t, now, NY)).toBe('12-02 20:30');
    const nyNewYear = ms(2027, 1, 1, 2, 0, 'UTC');
    expect(LatestSaveLabel.formatTime(nyNewYear, t, NY)).toBe('12-31 21:00');
    expect(LatestSaveLabel.formatTime(nyNewYear, t, SH)).toBe('2027-01-01 10:00');
  });

  it('subtitle is localized in all three languages', () => {
    const now = ms(2026, 12, 3, 18, 0);
    const t = ms(2026, 12, 3, 17, 20);
    expect(LatestSaveLabel.subtitle(t, now, zh, false, SH)).toBe('最新 12-03 17:20');
    expect(LatestSaveLabel.subtitle(t, now, en, false, SH)).toBe('Latest 12-03 17:20');
    expect(LatestSaveLabel.subtitle(t, now, ja, false, SH)).toBe('最新 12-03 17:20');
    expect(LatestSaveLabel.subtitle(null, now, zh, false, SH)).toBe('暂无存档');
    expect(LatestSaveLabel.subtitle(0, now, en, false, SH)).toBe('No saves');
    expect(LatestSaveLabel.subtitle(null, now, ja, false, SH)).toBe('セーブなし');
    expect(LatestSaveLabel.subtitle(t, now, zh, true, SH)).toBe('同步中…');
    expect(LatestSaveLabel.subtitle(null, now, en, true, SH)).toBe('Syncing…');
    expect(LatestSaveLabel.subtitle(t, now, ja, true, SH)).toBe('同期中…');
  });

  it('sync button labels are single language', () => {
    expect(zh.titleSyncSaves).toBe('同步存档');
    expect(en.titleSyncSaves).toBe('Sync Saves');
    expect(ja.titleSyncSaves).toBe('セーブ同期');
  });
});
