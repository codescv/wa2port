import type { RichText, TextLang } from '../text/types.js';
import type { BilingualTextDecoder } from '../text/bilingual-text.js';
import type { CharSpan } from './ai-model.js';
import { kotlinTrim } from '../util/kt.js';

/** One script-provided furigana reading over [span] of the sentence. */
export interface ScriptRuby {
  readonly span: CharSpan;
  readonly reading: string;
}

/**
 * Plain Japanese sentence for the AI plus the glyph-index → char-offset map used by tap-to-analyze
 * (port of `JpSentence`). Glyph indices follow `RichText.baseCodes()` order; [glyphCharStart] has
 * `glyphCount + 1` entries, the last one equals `text.length`.
 */
export class JpSentence {
  constructor(
    readonly text: string,
    readonly glyphCharStart: Int32Array,
    /** Script furigana (`<R本気|マジ>` gikun readings), authoritative; spans index into [text]. */
    readonly scriptRuby: readonly ScriptRuby[] = [],
  ) {}

  get glyphCount(): number {
    return this.glyphCharStart.length - 1;
  }

  /** UTF-16 offset in [text] of [glyph] (clamped). */
  charIndexOfGlyph(glyph: number): number {
    if (this.glyphCharStart.length === 0) return 0;
    const g = Math.min(Math.max(glyph, 0), this.glyphCharStart.length - 1);
    return Math.min(Math.max(this.glyphCharStart[g]!, 0), this.text.length);
  }

  /** Walks [rich] in base-code order (Ruby readings skipped; control items produce no char). */
  static fromRich(rich: RichText, decoder: BilingualTextDecoder): JpSentence {
    let sb = '';
    const starts: number[] = [];
    const ruby: ScriptRuby[] = [];
    const add = (code: number) => {
      starts.push(sb.length);
      sb += decoder.jpChar(code);
    };
    for (const item of rich.items) {
      if (item.kind === 'run') item.codes.forEach(add);
      else if (item.kind === 'ruby') {
        const from = sb.length;
        item.base.forEach(add);
        if (!item.auto) {
          let reading = '';
          for (const c of item.reading) reading += decoder.jpChar(c);
          reading = kotlinTrim(reading);
          if (sb.length > from && reading.length > 0) ruby.push({ span: { start: from, end: sb.length }, reading });
        }
      }
    }
    starts.push(sb.length);
    return new JpSentence(sb, Int32Array.from(starts), ruby);
  }

  /** Plain-string sentence (tests / previews): one glyph per UTF-16 unit. */
  static ofText(text: string): JpSentence {
    return new JpSentence(text, Int32Array.from({ length: text.length + 1 }, (_, i) => i));
  }

  /** CK-GAL CN line: plain text with `\n` → space, trimmed; null when empty. */
  static officialCn(cn: RichText | null | undefined, decoder: BilingualTextDecoder): string | null {
    if (!cn || cn.isEmpty) return null;
    const s = kotlinTrim(decoder.toPlain(cn, 'CN').replace(/\n/g, ' ').replace(/ {2,}/g, ' '));
    return s.length > 0 ? s : null;
  }

  /** Speaker name in [lang], trimmed; null when empty. */
  static speaker(rich: RichText | null | undefined, decoder: BilingualTextDecoder, lang: TextLang): string | null {
    if (!rich || rich.isEmpty) return null;
    const s = kotlinTrim(decoder.toPlain(rich, lang).replace(/\n/g, ' '));
    return s.length > 0 ? s : null;
  }
}
