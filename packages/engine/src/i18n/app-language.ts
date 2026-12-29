import type { AppLanguage } from '../text/types.js';

/** Concrete resolved UI language (port of `ResolvedLanguage`). */
export type ResolvedLanguage = 'ZH' | 'EN' | 'JA';

export const RESOLVED_LANGUAGE_TAGS: Readonly<Record<ResolvedLanguage, string>> = {
  ZH: 'zh-CN',
  EN: 'en',
  JA: 'ja',
};

export const APP_LANGUAGES: readonly AppLanguage[] = ['SYSTEM', 'ZH', 'EN', 'JA'];

/** Resolves an OS locale / BCP-47 tag: `zh*` → ZH, `ja*` → JA, anything else → EN. */
export function resolvedLanguageFromLocale(locale: string | null | undefined): ResolvedLanguage {
  const raw = (locale ?? '').trim();
  // Kotlin reads `Locale.language` (the primary subtag), lower-cased.
  const lang = raw.split(/[-_]/)[0]!.toLowerCase();
  if (lang === 'zh' || lang.startsWith('zh-') || lang.startsWith('zh_')) return 'ZH';
  if (lang === 'ja' || lang.startsWith('ja-') || lang.startsWith('ja_')) return 'JA';
  return 'EN';
}

/** Resolves a stored preference against [systemLocale] (port of `AppLanguage.resolve`). */
export function resolveAppLanguage(preference: AppLanguage, systemLocale: string | null | undefined): ResolvedLanguage {
  switch (preference) {
    case 'SYSTEM':
      return resolvedLanguageFromLocale(systemLocale);
    case 'ZH':
      return 'ZH';
    case 'EN':
      return 'EN';
    case 'JA':
      return 'JA';
  }
}

/** Parses a persisted `appLanguage` value (unknown → `SYSTEM`). */
export function parseAppLanguage(v: unknown): AppLanguage {
  return v === 'ZH' || v === 'EN' || v === 'JA' || v === 'SYSTEM' ? v : 'SYSTEM';
}
