import type { AppLanguage } from '@wa2port/engine';
import { STRINGS_EN } from './en.js';
import { STRINGS_JA } from './ja.js';
import { resolveAppLanguage, type ResolvedLocale, type UiStrings } from './strings.js';
import { STRINGS_ZH } from './zh.js';

export { resolveAppLanguage, type ResolvedLocale, type UiStrings };

const DICTIONARIES: Readonly<Record<ResolvedLocale, UiStrings>> = {
  zh: STRINGS_ZH,
  en: STRINGS_EN,
  ja: STRINGS_JA,
};

export function getUiStrings(appLanguage: AppLanguage, navigatorLang?: string): UiStrings {
  return DICTIONARIES[resolveAppLanguage(appLanguage, navigatorLang)];
}
