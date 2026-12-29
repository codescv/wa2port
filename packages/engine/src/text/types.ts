export type TextLang = 'JP' | 'CN';
export type DisplayLang = 'BOTH' | 'CN' | 'JP';
export type WindowMode = 'ADV' | 'NOVEL';
export type FuriganaMode = 'ALL' | 'TAP' | 'OFF';
export type OrientationMode = 'PORTRAIT' | 'LANDSCAPE' | 'AUTO';
export type AppLanguage = 'SYSTEM' | 'ZH' | 'EN' | 'JA';
export type SkipMode = 'OFF' | 'READ_ONLY' | 'ALL';
export type TransitionKind = 'CUT' | 'FADE' | 'MASK';

export type TextItem =
  | { readonly kind: 'run'; readonly codes: Int32Array; readonly size: number; readonly style: string }
  | {
      readonly kind: 'ruby';
      readonly base: Int32Array;
      readonly reading: Int32Array;
      readonly size: number;
      readonly auto: boolean;
    }
  | { readonly kind: 'newline' }
  | { readonly kind: 'pageBreak' }
  | { readonly kind: 'wait'; readonly value: number; readonly lower: boolean };

export interface RichText {
  readonly items: readonly TextItem[];
  readonly isEmpty: boolean;
  baseCodes(): Int32Array;
}

export function emptyRichText(): RichText {
  return {
    items: [],
    isEmpty: true,
    baseCodes: () => new Int32Array(0),
  };
}
