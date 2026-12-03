package com.wa2port.core.sync

import com.wa2port.core.i18n.Wa2StringsEn
import com.wa2port.core.i18n.Wa2StringsJa
import com.wa2port.core.i18n.Wa2StringsZh
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset

class LatestSaveLabelTest {
    private val shanghai: ZoneId = ZoneId.of("Asia/Shanghai")

    private fun ms(y: Int, mo: Int, d: Int, h: Int, mi: Int, zone: ZoneId = shanghai): Long =
        LocalDateTime.of(y, mo, d, h, mi).atZone(zone).toInstant().toEpochMilli()

    @Test
    fun latestTimestampPicksNewestAndIgnoresEmptySlots() {
        assertNull(LatestSaveLabel.latestTimestamp(emptyList()))
        assertNull(LatestSaveLabel.latestTimestamp(listOf(null, 0L, -5L)))
        // auto / quick / manual slots: the newest wins regardless of which slot it is in.
        assertEquals(300L, LatestSaveLabel.latestTimestamp(listOf(100L, 300L, 200L)))
        assertEquals(500L, LatestSaveLabel.latestTimestamp(listOf(null, 500L, 0L, 499L)))
    }

    @Test
    fun formatsSameYearWithoutYearInLocalZone() {
        val now = ms(2026, 12, 3, 18, 0)
        assertEquals("12-03 17:20", LatestSaveLabel.formatTime(ms(2026, 12, 3, 17, 20), now, shanghai))
        assertEquals("01-01 00:05", LatestSaveLabel.formatTime(ms(2026, 1, 1, 0, 5), now, shanghai))
    }

    @Test
    fun formatsOtherYearWithYear() {
        val now = ms(2026, 1, 2, 9, 0)
        assertEquals("2025-12-31 23:59", LatestSaveLabel.formatTime(ms(2025, 12, 31, 23, 59), now, shanghai))
    }

    @Test
    fun usesTheGivenTimeZone() {
        // 2026-12-03 01:30 UTC is still 12-02 in New York and already 09:30 in Shanghai.
        val t = ms(2026, 12, 3, 1, 30, ZoneOffset.UTC)
        val now = ms(2026, 12, 3, 12, 0, ZoneOffset.UTC)
        assertEquals("12-03 09:30", LatestSaveLabel.formatTime(t, now, shanghai))
        assertEquals("12-02 20:30", LatestSaveLabel.formatTime(t, now, ZoneId.of("America/New_York")))
        // Year boundary is decided in the local zone too.
        val nyNewYear = ms(2027, 1, 1, 2, 0, ZoneOffset.UTC) // 2026-12-31 21:00 in New York
        assertEquals("12-31 21:00", LatestSaveLabel.formatTime(nyNewYear, t, ZoneId.of("America/New_York")))
        assertEquals("2027-01-01 10:00", LatestSaveLabel.formatTime(nyNewYear, t, shanghai))
    }

    @Test
    fun subtitleIsLocalizedInAllThreeLanguages() {
        val now = ms(2026, 12, 3, 18, 0)
        val t = ms(2026, 12, 3, 17, 20)
        assertEquals("最新 12-03 17:20", LatestSaveLabel.subtitle(t, now, Wa2StringsZh, zone = shanghai))
        assertEquals("Latest 12-03 17:20", LatestSaveLabel.subtitle(t, now, Wa2StringsEn, zone = shanghai))
        assertEquals("最新 12-03 17:20", LatestSaveLabel.subtitle(t, now, Wa2StringsJa, zone = shanghai))

        assertEquals("暂无存档", LatestSaveLabel.subtitle(null, now, Wa2StringsZh, zone = shanghai))
        assertEquals("No saves", LatestSaveLabel.subtitle(0L, now, Wa2StringsEn, zone = shanghai))
        assertEquals("セーブなし", LatestSaveLabel.subtitle(null, now, Wa2StringsJa, zone = shanghai))

        assertEquals("同步中…", LatestSaveLabel.subtitle(t, now, Wa2StringsZh, syncing = true, zone = shanghai))
        assertEquals("Syncing…", LatestSaveLabel.subtitle(null, now, Wa2StringsEn, syncing = true, zone = shanghai))
        assertEquals("同期中…", LatestSaveLabel.subtitle(t, now, Wa2StringsJa, syncing = true, zone = shanghai))
    }

    @Test
    fun syncButtonLabelsAreSingleLanguage() {
        assertEquals("同步存档", Wa2StringsZh.titleSyncSaves)
        assertEquals("Sync Saves", Wa2StringsEn.titleSyncSaves)
        assertEquals("セーブ同期", Wa2StringsJa.titleSyncSaves)
    }
}
