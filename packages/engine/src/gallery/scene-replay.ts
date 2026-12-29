import type { Wa2Assets } from '../archive/wa2-assets.js';
import type { SystemData } from '../engine/save-data.js';
import { Wa2I18n, type Wa2Strings } from '../i18n/strings.js';
import { pad } from '../util/kt.js';

/** Chapter filter for Scene Replay (`WA2.exe` `0x42e300`, `.data 0x4c1bf0`). */
export type ReplayCategory = 'IC' | 'CC' | 'CODA';

export const ReplayCategories: Readonly<Record<ReplayCategory, { readonly id: number; readonly label: string }>> = {
  IC: { id: 0, label: 'IC 序章' },
  CC: { id: 1, label: 'CC 终章' },
  CODA: { id: 2, label: 'Coda' },
};

export function replayCategoryLabel(c: ReplayCategory, strings: Wa2Strings = Wa2I18n.s): string {
  return c === 'IC' ? strings.replayCategoryIc : c === 'CC' ? strings.replayCategoryCc : strings.replayCategoryCoda;
}

/** One record of `WA2.exe`'s 24-slot Scene Replay table (port of `SceneReplayEntry`). */
export class SceneReplayEntry {
  constructor(
    readonly slotNumber: number,
    readonly scriptName: string,
    readonly gflagId: number,
    readonly thumbCgId: number,
    readonly category: ReplayCategory,
    readonly heroineJp: string,
    readonly heroineCn: string,
    readonly titleJp: string,
    readonly titleCn: string,
  ) {}

  /** Pre-baked 272×160 thumbnail filename (`tv%06d.tga`). */
  get thumbFile(): string {
    return `tv${pad(this.thumbCgId, 6)}.tga`;
  }

  /** Full-resolution event CG filename (`v%06d.tga`). */
  get cgFile(): string {
    return `v${pad(this.thumbCgId, 6)}.tga`;
  }

  isUnlocked(system: SystemData): boolean {
    return this.gflagId >= 0 && this.gflagId < system.gflags.length && system.gflags[this.gflagId] !== 0;
  }

  resolveThumbnail(assets: Wa2Assets): string | null {
    if (assets.exists('grp', this.thumbFile)) return this.thumbFile;
    if (assets.exists('grp', this.cgFile)) return this.cgFile;
    return null;
  }
}

const entry = (
  slot: number,
  script: string,
  gflag: number,
  thumb: number,
  cat: ReplayCategory,
  hJp: string,
  hCn: string,
  tJp: string,
  tCn: string,
) => new SceneReplayEntry(slot, script, gflag, thumb, cat, hJp, hCn, tJp, tCn);

/** Catalog of all 24 Scene Replay slots (`回想モード`) (port of `SceneReplayGallery.kt`). */
export const SceneReplayGallery = {
  entries: [
    entry(1, "1012_030_2", 80, 101700, 'IC', "冬馬かずさ", "冬马和纱", "初めての、きっと最後の裏切り", "最初的、也一定是最后的背叛"),
    entry(2, "2031", 300, 200800, 'CC', "小木曽雪菜", "小木曾雪菜", "初めての、きっと最後の贖罪", "最初的、也一定是最后的赎罪"),
    entry(3, "2031", 301, 201200, 'CC', "小木曽雪菜", "小木曾雪菜", "寒いの嫌い。狭いの好き", "讨厌寒冷。喜欢狭窄"),
    entry(4, "2031", 302, 201700, 'CC', "小木曽雪菜", "小木曾雪菜", "根暗で、恨みがましくて、エッチな女の子", "腹黑且令人怨恨的好色女"),
    entry(5, "2312", 303, 202200, 'CC', "杉浦小春", "杉浦小春", "あなただけのビッチ", "只成为你的菜"),
    entry(6, "2313", 304, 202400, 'CC', "杉浦小春", "杉浦小春", "独り占めの週末", "独占的周末"),
    entry(7, "2313", 305, 202700, 'CC', "杉浦小春", "杉浦小春", "可愛くて、そして残酷な嘘", "可爱、并且残酷的谎言"),
    entry(8, "2401", 306, 203400, 'CC', "和泉千晶", "和泉千晶", "身代わりはサンタクロース", "圣诞play"),
    entry(9, "2402", 307, 203500, 'CC', "和泉千晶", "和泉千晶", "温かな泥沼", "温婉的泥沼"),
    entry(10, "2402", 308, 203800, 'CC', "和泉千晶", "和泉千晶", "冬休みの終わり、楽園の終わり", "冬休的结束、乐园的结束"),
    entry(11, "2504", 309, 204900, 'CC', "風岡麻理", "风冈麻理", "すれ違いと逆恨みと最低な過ち", "交错与反怨与最低级的过失"),
    entry(12, "2507", 310, 205100, 'CC', "風岡麻理", "风冈麻理", "淑女の先走りすぎな嗜み", "淑女那爱抢先的嗜好"),
    entry(13, "2511", 311, 205300, 'CC', "風岡麻理", "风冈麻理", "覆せない主従関係（但しベッドの中）", "无法推翻的主从关系（床上例外）"),
    entry(14, "2513", 312, 205500, 'CC', "風岡麻理", "风冈麻理", "身代わりが先か、別れが先か", "是替身在先、还是分别在先"),
    entry(15, "3001", 313, 205900, 'CODA', "小木曽雪菜", "小木曾雪菜", "いつまでも熱いままで", "永远如此热下去"),
    entry(16, "3015", 314, 206500, 'CODA', "冬馬かずさ", "冬马和纱", "激情の、あってはならない理由", "激情、不需要理由"),
    entry(17, "3210", 315, 208400, 'CODA', "小木曽雪菜", "小木曾雪菜", "すべてを捧げられるひと", "奉献出所有的一切"),
    entry(18, "3901", 316, 207003, 'CODA', "冬馬かずさ", "冬马和纱", "ふたたびの裏切り、崩壊の序曲", "再次的背叛、崩坏的序曲"),
    entry(19, "3902", 317, 209800, 'CODA', "冬馬かずさ", "冬马和纱", "三人で…", "三人游…"),
    entry(20, "3902", 318, 209900, 'CODA', "冬馬かずさ", "冬马和纱", "本気過ぎる嘘", "太过真实的谎言"),
    entry(21, "3904", 319, 210200, 'CODA', "冬馬かずさ", "冬马和纱", "誰かに見られてしまえたならば", "会被别人看到的…"),
    entry(22, "3906", 320, 210500, 'CODA', "冬馬かずさ", "冬马和纱", "世界でたったふたりの獣", "孤寂的世界、两只野兽"),
    entry(23, "3907", 321, 210600, 'CODA', "冬馬かずさ", "冬马和纱", "全てを、俺のものに", "全部成为我的所有"),
    entry(24, "3907", 322, 210800, 'CODA', "冬馬かずさ", "冬马和纱", "一生の、けれど一晩だけの誓い", "一生、却也仅限一晚的誓言"),
  ] as readonly SceneReplayEntry[],

  filter(category: ReplayCategory | null): readonly SceneReplayEntry[] {
    return category === null ? SceneReplayGallery.entries : SceneReplayGallery.entries.filter((e) => e.category === category);
  },

  bySlot(slotNumber: number): SceneReplayEntry | null {
    return SceneReplayGallery.entries[slotNumber - 1] ?? null;
  },
};
