import type { EngineEvent } from '../engine/types.js';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import type { SystemData } from '../engine/save-data.js';
import { Events, Stage } from '../engine/stage-state.js';
import { Wa2I18n, type Wa2Strings } from '../i18n/strings.js';
import { pad } from '../util/kt.js';

/** Page grouping in the BGM Gallery (`WA2.exe` `0x428400`). */
export type BgmPage = 'PAGE_1' | 'PAGE_2';

export const BgmPages: Readonly<Record<BgmPage, { readonly pageIndex: number; readonly label: string }>> = {
  PAGE_1: { pageIndex: 0, label: 'Page 1 · IC' },
  PAGE_2: { pageIndex: 1, label: 'Page 2 · CC / Coda' },
};

export function bgmPageLabel(page: BgmPage, strings: Wa2Strings = Wa2I18n.s): string {
  return page === 'PAGE_1' ? strings.bgmPage1Label : strings.bgmPage2Label;
}

/** One entry in `WA2.exe`'s 63-track BGM Gallery table (`.data 0x4c1dd0`). */
export class BgmTrackEntry {
  constructor(
    readonly slotNumber: number,
    readonly bgmId: number,
    readonly page: BgmPage,
    readonly titleJp: string,
    readonly creditsJp: string,
  ) {}

  /** Unlock rule (`WA2.exe` `0x428453`), incl. the slot #25 / #31 special cases. */
  isUnlocked(system: SystemData): boolean {
    const gf = system.gflags;
    const flag = (idx: number) => idx >= 0 && idx < gf.length && gf[idx] !== 0;
    if (this.bgmId === 21) return flag(121) || flag(135) || system.bgmFlags.has(21) || system.bgmFlags.has(35);
    if (this.bgmId === 34 && flag(104) && flag(163)) return true;
    return flag(100 + this.bgmId) || system.bgmFlags.has(this.bgmId);
  }

  /** Effective BGM ID played for this slot (`WA2.exe` `0x428b49..0x428b9c`). */
  effectiveBgmId(system: SystemData): number {
    if (this.bgmId === 21) {
      const gf = system.gflags;
      if ((135 < gf.length && gf[135] !== 0) || system.bgmFlags.has(35)) return 35;
    }
    return this.bgmId;
  }

  /** Badge label (e.g. `"BGM_004"`). */
  badgeLabel(system: SystemData): string {
    return `BGM_${pad(this.effectiveBgmId(system), 3)}`;
  }
}

const track = (a: number, b: number, p: BgmPage, t: string, c: string) => new BgmTrackEntry(a, b, p, t, c);

/** Catalog of all 63 tracks in the WA2 BGM Gallery (`音楽モード`) (port of `BgmGallery.kt`). */
export const BgmGallery = {
  tracks: [
    track(1, 4, 'PAGE_1', "届かない恋 (introductory chapter Opening Theme)", "歌：上原れな / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：松岡純也"),
    track(2, 1, 'PAGE_1', "冬の街路樹", "作曲・編曲：衣笠道雄"),
    track(3, 2, 'PAGE_1', "Dear Friends", "作曲・編曲：松岡純也"),
    track(4, 3, 'PAGE_1', "イルミネーション・タウン", "作曲・編曲：衣笠道雄"),
    track(5, 5, 'PAGE_1', "いつか見た景色", "作曲・編曲：松岡純也"),
    track(6, 6, 'PAGE_1', "SLAPSTICK STREET", "作曲・編曲：中上和英"),
    track(7, 18, 'PAGE_1', "boy meets girl and girl", "作曲・編曲：中上和英"),
    track(8, 7, 'PAGE_1', "穏やかに過ぎゆく時", "作曲・編曲：衣笠道雄"),
    track(9, 8, 'PAGE_1', "言葉にできない想い", "作曲・編曲：衣笠道雄"),
    track(10, 9, 'PAGE_1', "あの頃のように", "作曲：石川真也 / 編曲：松岡純也"),
    track(11, 10, 'PAGE_1', "静かな冬の夜", "作曲・編曲：松岡純也"),
    track(12, 11, 'PAGE_1', "一途な心", "作曲・編曲：衣笠道雄"),
    track(13, 12, 'PAGE_1', "氷の刃", "作曲・編曲：衣笠道雄"),
    track(14, 13, 'PAGE_1', "本当の、嘘", "作曲・編曲：衣笠道雄"),
    track(15, 14, 'PAGE_1', "WINTER VACATION", "作曲：石川真也 / 編曲：衣笠道雄"),
    track(16, 15, 'PAGE_1', "聖夜", "作曲：石川真也 / 編曲：衣笠道雄"),
    track(17, 16, 'PAGE_1', "綺麗で儚いもの", "作曲・編曲：松岡純也"),
    track(18, 17, 'PAGE_1', "FILL YOU", "作曲：石川真也 / 編曲：衣笠道雄"),
    track(19, 27, 'PAGE_1', "POWDER SNOW PIANO 2010", "作曲：下川直哉 / 編曲：松岡純也"),
    track(20, 33, 'PAGE_1', "POWDER SNOW PIANO ～kazusa～", "作曲：下川直哉 / 編曲：松岡純也"),
    track(21, 32, 'PAGE_1', "POWDER SNOW Guitar solo", "作曲：下川直哉 / 編曲：松岡純也"),
    track(22, 28, 'PAGE_1', "深愛", "歌：小木曽雪菜 / 作詞：水樹奈々 / 作曲：上松範康(Elements Garden) / 編曲：松岡純也"),
    track(23, 19, 'PAGE_1', "WHITE ALBUM Live at Campus Fes", "歌：小木曽雪菜 / 作詞：森川由綺 / 作曲：石川真也 / 編曲：冬馬かずさ・飯塚武也"),
    track(24, 20, 'PAGE_1', "SOUND OF DESTINY Live at Campus Fes", "歌：小木曽雪菜 / 作詞：須谷尚子 / 作曲：中上和英 / 編曲：冬馬かずさ・飯塚武也"),
    track(25, 21, 'PAGE_1', "届かない恋 Live at Campus Fes", "歌：小木曽雪菜 / 作詞：北原春希 / 作曲・編曲：冬馬かずさ"),
    track(26, 26, 'PAGE_1', "After All ～綴る想い～ instrumental", "作曲：石川真也 / 編曲：衣笠道雄"),
    track(27, 29, 'PAGE_1', "After All ～綴る想い～", "歌：上原れな / 作詞：未海 / 作曲：石川真也 / 編曲：衣笠道雄"),
    track(28, 23, 'PAGE_1', "Twinkle Snow instrumental", "作曲：松岡純也 / 編曲：衣笠道雄"),
    track(29, 24, 'PAGE_1', "Twinkle Snow Piano quartet", "作曲・編曲：松岡純也"),
    track(30, 22, 'PAGE_1', "Twinkle Snow", "歌：津田朱里 / 作詞：須谷尚子 / 作曲：松岡純也 / 編曲：衣笠道雄"),
    track(31, 34, 'PAGE_1', "届かない恋 (Full Version)", "歌：上原れな / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：松岡純也"),
    track(32, 60, 'PAGE_2', "幸せな記憶", "歌：上原れな / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：衣笠道雄"),
    track(33, 31, 'PAGE_2', "Extended Winter", "作曲・編曲：衣笠道雄"),
    track(34, 40, 'PAGE_2', "吐露", "作曲・編曲：衣笠道雄"),
    track(35, 41, 'PAGE_2', "Snowfalls", "作曲・編曲：石川真也"),
    track(36, 42, 'PAGE_2', "キャンドルライト", "作曲・編曲：衣笠道雄"),
    track(37, 43, 'PAGE_2', "Honesty", "作曲・編曲：松岡純也"),
    track(38, 44, 'PAGE_2', "Answer", "作曲・編曲：衣笠道雄"),
    track(39, 45, 'PAGE_2', "最後に残るもの", "作曲・編曲：松岡純也"),
    track(40, 46, 'PAGE_2', "溶け合う心", "作曲・編曲：石川真也"),
    track(41, 47, 'PAGE_2', "誰かが傷ついても", "作曲・編曲：松岡純也"),
    track(42, 69, 'PAGE_2', "届かない恋 Valentine Live", "歌：小木曽雪菜 / 作詞：北原春希 / 作曲：冬馬かずさ / 編曲：北原春希"),
    track(43, 74, 'PAGE_2', "届かない恋 song by Chiaki", "歌：和泉千晶 / 作詞：北原春希 / 作曲・編曲：冬馬かずさ"),
    track(44, 52, 'PAGE_2', "優しい嘘 instrumental", "作曲・編曲：松岡純也"),
    track(45, 53, 'PAGE_2', "優しい嘘 Piano", "作曲・編曲：松岡純也"),
    track(46, 61, 'PAGE_2', "優しい嘘", "歌：上原れな / 作詞：須谷尚子 / 作曲・編曲：松岡純也"),
    track(47, 50, 'PAGE_2', "愛する心 instrumental", "作曲・編曲：衣笠道雄"),
    track(48, 51, 'PAGE_2', "愛する心 Music Box", "作曲・編曲：衣笠道雄"),
    track(49, 62, 'PAGE_2', "愛する心", "歌：津田朱里 / 作詞：須谷尚子 / 作曲・編曲：衣笠道雄"),
    track(50, 63, 'PAGE_2', "届かない恋 (coda Opening Theme)", "歌：上原れな / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：松岡純也"),
    track(51, 67, 'PAGE_2', "Routes", "歌：小木曽雪菜 / 作詞：須谷尚子 / 作曲：M.I.S.N. / 編曲：松岡純也"),
    track(52, 68, 'PAGE_2', "あなたを想いたい", "歌：小木曽雪菜 / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：松岡純也"),
    track(53, 70, 'PAGE_2', "POWDER SNOW (弾き語り)", "歌：小木曽雪菜 / 作詞：須谷尚子 / 作曲：下川直哉 / 編曲：小木曽雪菜"),
    track(54, 71, 'PAGE_2', "幸せな記憶 Piano", "作曲：石川真也 / 編曲：松岡純也"),
    track(55, 54, 'PAGE_2', "時の魔法 instrumental", "作曲：下川直哉 / 編曲：衣笠道雄"),
    track(56, 55, 'PAGE_2', "時の魔法 Piano", "作曲：下川直哉 / 編曲：衣笠道雄"),
    track(57, 64, 'PAGE_2', "時の魔法", "歌：小木曽雪菜 / 作詞：北原春希 / 作曲・編曲：冬馬かずさ"),
    track(58, 58, 'PAGE_2', "心はいつもあなたのそばに instrumental", "作曲：下川直哉 / 編曲：衣笠道雄"),
    track(59, 59, 'PAGE_2', "心はいつもあなたのそばに Piano", "作曲：下川直哉 / 編曲：衣笠道雄"),
    track(60, 66, 'PAGE_2', "心はいつもあなたのそばに", "歌：津田朱里 / 作詞：須谷尚子 / 作曲：下川直哉 / 編曲：衣笠道雄"),
    track(61, 56, 'PAGE_2', "closing instrumental", "作曲：下川直哉 / 編曲：衣笠道雄"),
    track(62, 57, 'PAGE_2', "closing Acoustic Guitar", "作曲：下川直哉 / 編曲：衣笠道雄"),
    track(63, 65, 'PAGE_2', "closing", "歌：上原れな / 作詞：下川直哉・須谷尚子 / 作曲：下川直哉 / 編曲：衣笠道雄"),
  ] as readonly BgmTrackEntry[],

  /** When both `gflags[104]` and `gflags[163]` are set, `gflags[134]` is auto-unlocked. */
  applyAutoUnlocks(system: SystemData): void {
    const gf = system.gflags;
    if (104 < gf.length && 163 < gf.length && 134 < gf.length) {
      if (gf[104] !== 0 && gf[163] !== 0) gf[134] = 1;
    }
  },

  filter(page: BgmPage | null): readonly BgmTrackEntry[] {
    return page === null ? BgmGallery.tracks : BgmGallery.tracks.filter((t) => t.page === page);
  },

  /** Resolves [trackId] to a `PlayBgm` event with optional `_A` intro and `_B` loop (`WA2.exe` `0x4068a0`). */
  resolvePlayBgm(assets: Wa2Assets, trackId: number, fadeFrames = 0, vol = 255): EngineEvent | null {
    const a = `BGM_${pad(trackId, 3)}_A.OGG`;
    const b = `BGM_${pad(trackId, 3)}_B.OGG`;
    const single = `BGM_${pad(trackId, 3)}.OGG`;
    const fade = Stage.framesToMs(fadeFrames);
    if (assets.audio('BGM', b) !== null) return Events.playBgm(trackId, assets.audio('BGM', a) !== null ? a : null, b, fade, vol);
    if (assets.audio('BGM', single) !== null) return Events.playBgm(trackId, null, single, fade, vol);
    return null;
  },

  resolvePlayEvent(assets: Wa2Assets, entry: BgmTrackEntry, system: SystemData, fadeFrames = 0, vol = 255): EngineEvent | null {
    return BgmGallery.resolvePlayBgm(assets, entry.effectiveBgmId(system), fadeFrames, vol);
  },
};

export { track as bgmTrack };
