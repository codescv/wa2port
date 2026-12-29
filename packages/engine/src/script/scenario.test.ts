import { beforeAll, describe, expect, it } from 'vitest';
import { LscrProgram } from './lscr-program.js';
import { ScenarioStore } from './scenario-store.js';
import { Wa2FontMap } from '../text/wa2-font-map.js';
import { BilingualTextDecoder, ScenarioTextParser } from '../text/bilingual-text.js';
import { Cp932 } from '../text/cp932.js';
import type { TextItem } from '../text/types.js';
import { TestAssets } from '../__tests__/test-assets.js';

describe('scenario text & font map', () => {
  it('font map anchors', () => {
    const c = Wa2FontMap.cellOf;
    expect(c(0x20)).toBe(0);
    expect(c(0x8140)).toBe(139);
    expect(c(0x8141)).toBe(140);
    expect(c(0x889f)).toBe(748);
    expect(c(0x8940)).toBe(842);
    expect(c(0x897f)).toBe(905);
    expect(c(0x8bc2)).toBe(1350);
    expect(c(0x8bc5)).toBe(1353);
    expect(c(0x9872)).toBe(3727);
    expect(c(0x989f)).toBe(3728);
    expect(c(0x9880)).toBe(-1);
    expect(c(0xeaa4)).toBe(7135);
    expect(c(0xfa40)).toBe(7265);
    expect(c(0xfc4b)).toBe(7654);
    expect(Wa2FontMap.codeOf(1353)).toBe(0x8bc5);
    expect(c(0xf07f)).toBe(7199);
    expect(c(0xf0c0)).toBe(7264);
    expect(c(0xb1)).toBe(94);
    expect(c(0x09)).toBe(-1);
    expect(c(0x7e)).toBe(-1);
    expect(c(0x7f)).toBe(-1);
    expect(Wa2FontMap.mappedCells).toBe(7655);
    expect(Wa2FontMap.codeOf(c(0x817f))).toBe(0x817f);
    expect(c(0x878f)).toBe(747);
  });

  it('cp932 extensions decode', () => {
    const d = new BilingualTextDecoder();
    expect(d.jpChar(0x8160)).toBe('\uFF5E');
    expect(d.jpChar(0x8740)).toBe('①');
    expect(d.jpChar(0x889f)).toBe('亜');
    expect(d.jpChar(0xb1)).toBe('ｱ');
    expect(d.jpChar(0x09)).toBe('');
    expect(d.jpChar(0x817f)).toBe('\u30FB');
  });

  it('ruby and markup parse sjis-aware', () => {
    const t = ScenarioTextParser.parse(Cp932.encode('<R空港|ここ>に着いた\\nよ<W120>。<F14「小声」>'));
    const ruby = t.items[0] as Extract<TextItem, { kind: 'ruby' }>;
    const bytes: number[] = [];
    for (const c of ruby.base) bytes.push(c >> 8, c & 0xff);
    expect(Cp932.decode(Uint8Array.from(bytes))).toBe('空港');
    expect(t.items.some((i) => i.kind === 'newline')).toBe(true);
    expect(t.items.some((i) => i.kind === 'wait' && i.value === 120)).toBe(true);
    expect(t.items.some((i) => i.kind === 'run' && i.size === 14)).toBe(true);
    // Trail byte 0x7C ('|') and 0x5C ('\') inside double-byte chars are not markup.
    expect(ScenarioTextParser.parse(Uint8Array.of(0x95, 0x5c, 0x83, 0x7c)).baseCodes().length).toBe(2);
  });
});

describe.skipIf(!TestAssets.available)('scenario store (real WA2 install)', () => {
  let store: ScenarioStore;
  beforeAll(async () => {
    store = new ScenarioStore(await TestAssets.require());
  });

  it('all 187 scenes parse with exact JP CN token alignment', () => {
    const names = store.sceneNames;
    expect(names.length).toBe(187);
    let code7f = 0;
    let unmapped = 0;
    const badRefs: string[] = [];
    for (const n of names) {
      const sc = store.scene(n)!;
      const cn = sc.cn!;
      expect(cn.size).toBe(sc.jp.size);
      const w = sc.program.words;
      let i = sc.program.headerBytes / 4;
      while (i < w.length) {
        switch (w[i]) {
          case 5:
            i += 3;
            break;
          case 3:
            if (!(w[i + 1]! >= 0 && w[i + 1]! < sc.jp.size)) badRefs.push(`${n}:${w[i + 1]}`);
            i += 2;
            break;
          case 1:
          case 2:
          case 4:
          case 6:
            i += 2;
            break;
          case 0:
            i += LscrProgram.controlLength(w, i);
            break;
          default:
            throw new Error(`${n}: unknown tag ${w[i]} at word ${i}`);
        }
      }
      for (let k = 0; k < cn.size; k++) {
        for (const c of cn.rich(k).baseCodes()) {
          if (c < 0x100) continue;
          if ((c & 0xff) === 0x7f) code7f++;
          if (Wa2FontMap.cellOf(c) < 0) unmapped++;
        }
      }
    }
    expect(badRefs).toEqual([]);
    expect(code7f).toBeGreaterThan(6000);
    expect(unmapped).toBe(0);
  });

  it('function tables and globals load', () => {
    const f = store.functions;
    expect(f.get(0)?.name).toBe('SLoad');
    expect(f.get(131)?.name).toBe('SetMessageE');
    expect(f.get(209)?.name).toBe('SetSelect');
    expect(f.get(238)?.name).toBe('GetSkip2');
    expect(f.get(146)?.argc).toBe(9);
    expect(f.get(146)?.defaults[3]).toEqual({ type: 'i', v: 30 });
    expect(store.globalVars.length).toBe(29);
    expect(store.globalVars[5]!.name).toBe('FLG_かずさ本気度');
    expect(store.gflagNames.length).toBe(62);
    expect(store.gflagNames.every((g) => g.startsWith('_GFLAG'))).toBe(true);
  });
});
