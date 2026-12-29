import { describe, expect, it } from 'vitest';
import { resolveAppLanguage } from './app-language.js';
import { Wa2I18n, stringsForLanguage, type Wa2Strings } from './strings.js';
import { Wa2StringsEn } from './strings-en.js';
import { Wa2StringsJa } from './strings-ja.js';
import { Wa2StringsZh } from './strings-zh.js';

/** Port of `Wa2I18nTest.kt` (reflection over `get*` String properties → string-valued keys). */
type Bundle = Record<string, unknown>;

/** Every String property of a bundle (the Kotlin `language` enum and methods are excluded). */
function stringKeys(b: Bundle): string[] {
  return Object.keys(b)
    .filter((k) => k !== 'language' && typeof b[k] === 'string')
    .sort();
}

describe('Wa2I18n', () => {
  it('system language resolves from OS locale', () => {
    const sys = (l: string) => resolveAppLanguage('SYSTEM', l);
    for (const l of ['zh-CN', 'zh-TW', 'zh-HK', 'zh', 'zh_CN']) expect(sys(l), l).toBe('ZH');
    for (const l of ['ja', 'ja-JP', 'ja_JP']) expect(sys(l), l).toBe('JA');
    for (const l of ['en-US', 'en-GB', 'fr-FR', 'de-DE', 'ko-KR', '']) expect(sys(l), l).toBe('EN');
  });

  it('explicit overrides ignore system locale', () => {
    for (const locale of ['en-US', 'zh-CN', 'ja-JP', 'fr-FR']) {
      expect(resolveAppLanguage('ZH', locale)).toBe('ZH');
      expect(resolveAppLanguage('EN', locale)).toBe('EN');
      expect(resolveAppLanguage('JA', locale)).toBe('JA');
    }
  });

  it('applyPreference and withLanguage update and restore', () => {
    const prev = Wa2I18n.currentLanguage;
    try {
      expect(Wa2I18n.applyPreference('SYSTEM', 'ja-JP')).toBe('JA');
      expect(Wa2I18n.s).toBe(stringsForLanguage('JA'));
      expect(Wa2I18n.s.langSystemDefault).toBe(Wa2StringsJa.langSystemDefault);
      expect(Wa2I18n.applyPreference('EN', 'zh-CN')).toBe('EN');
      expect(Wa2I18n.s).toBe(stringsForLanguage('EN'));
      const inside = Wa2I18n.withLanguage('ZH', () => {
        expect(Wa2I18n.s).toBe(stringsForLanguage('ZH'));
        return Wa2I18n.s.langSystemDefault;
      });
      expect(inside).toBe('跟随系统');
      expect(Wa2I18n.currentLanguage).toBe('EN');
      expect(Wa2I18n.s.langSystemDefault).toBe('System Default');
      expect(Wa2StringsJa.langSystemDefault).toBe('システムに従う');
    } finally {
      Wa2I18n.currentLanguage = prev;
    }
  });

  it('all string properties are non-blank across all languages', () => {
    const keys = stringKeys(Wa2StringsZh as unknown as Bundle);
    expect(keys.length).toBeGreaterThanOrEqual(300);
    // Key parity: every bundle has exactly the same string keys.
    expect(stringKeys(Wa2StringsEn as unknown as Bundle)).toEqual(keys);
    expect(stringKeys(Wa2StringsJa as unknown as Bundle)).toEqual(keys);
    // Function-valued keys match too.
    const fnKeys = (b: Bundle) => Object.keys(b).filter((k) => typeof b[k] === 'function').sort();
    expect(fnKeys(Wa2StringsEn as unknown as Bundle)).toEqual(fnKeys(Wa2StringsZh as unknown as Bundle));
    expect(fnKeys(Wa2StringsJa as unknown as Bundle)).toEqual(fnKeys(Wa2StringsZh as unknown as Bundle));
    const blanks: string[] = [];
    for (const [lang, bundle] of [['ZH', Wa2StringsZh], ['EN', Wa2StringsEn], ['JA', Wa2StringsJa]] as const) {
      const b = bundle as unknown as Bundle;
      for (const k of keys) if (String(b[k]).trim().length === 0) blanks.push(`${lang}.${k}`);
    }
    expect(blanks).toEqual([]);
  });

  it('English bundle contains no CJK leakage', () => {
    const cjk = /[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF]/;
    const b = Wa2StringsEn as unknown as Bundle;
    const leaks = stringKeys(b).filter((k) => cjk.test(String(b[k])));
    expect(leaks).toEqual([]);
  });

  it('zh and ja bundles contain no bilingual chrome artifacts', () => {
    const chromeWords =
      'Cancel|Retry|Close|Back|Settings|Config|Load|Save|Delete|Download|Update|Confirm|Feedback|Title|Language|Display|Reset|Clear|Copy|Sign in|Sign out|Account|Gallery|Replay|Offline|Online|Support|About|Check|Enable|Disable|Yes|No|OK';
    // JVM `\b` treats any Unicode letter/digit as a word character.
    const B0 = '(?<![\\p{L}\\p{N}_])';
    const B1 = '(?![\\p{L}\\p{N}_])';
    const pairs = [
      new RegExp(`[\\u4E00-\\u9FFF\\u3040-\\u30FF].*${B0}(${chromeWords})${B1}`, 'u'),
      new RegExp(`${B0}(${chromeWords})${B1}.*[\\u4E00-\\u9FFF\\u3040-\\u30FF]`, 'u'),
    ];
    const offenders: string[] = [];
    for (const [lang, bundle] of [['ZH', Wa2StringsZh], ['JA', Wa2StringsJa]] as const) {
      const b = bundle as unknown as Bundle;
      for (const k of stringKeys(b)) {
        const v = String(b[k]);
        if (pairs.some((rx) => rx.test(v))) offenders.push(`${lang}.${k}=${v}`);
      }
    }
    expect(offenders).toEqual([]);
    for (const b of [Wa2StringsZh, Wa2StringsEn, Wa2StringsJa] as Array<Pick<Wa2Strings, 'configAppLanguage' | 'configScriptLanguage'>>) {
      expect(b.configAppLanguage).not.toBe(b.configScriptLanguage);
    }
  });
});
