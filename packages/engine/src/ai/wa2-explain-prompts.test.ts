import { describe, expect, it } from 'vitest';
import { buildExplainPrompt, buildFollowUpPrompt, formatContextLine, summariseExplanation } from './wa2-explain-prompts.js';
import { AiPersonas, type ExplainRequest, type FollowUpMessage } from './ai-model.js';
import { AiSampleExplanation } from './ai-sample.js';

/** Port of `Wa2ExplainPromptsTest.kt`. */
const user = (req: ExplainRequest): string => {
  const c = buildExplainPrompt(req).contents;
  expect(c.length).toBe(1);
  return c[0]!.text;
};
const msg = (id: string, role: string, text: string, createdAt: number): FollowUpMessage => ({ id, role, text, createdAt, usage: null });
const after = (s: string, d: string) => (s.indexOf(d) < 0 ? s : s.slice(s.indexOf(d) + d.length));
const before = (s: string, d: string) => (s.indexOf(d) < 0 ? s : s.slice(0, s.indexOf(d)));

describe('Wa2ExplainPrompts', () => {
  it('target sentence is quoted verbatim', () => {
    const p = buildExplainPrompt({ sentence: '雪だね' });
    expect(p.contents.length).toBe(1);
    expect(p.contents[0]!.role).toBe('user');
    expect(p.contents[0]!.text.endsWith('<<<\n雪だね\n>>>')).toBe(true);
    expect(p.systemInstruction).toContain('WHITE ALBUM 2');
    expect(p.systemInstruction).toContain('officialTranslationNote');
    expect(p.systemInstruction).toContain('Simplified Chinese');
  });

  it('focusCharIndex bounds', () => {
    expect(user({ sentence: '雪だね', focusCharIndex: 0 })).toContain('tapped the character 「雪」');
    expect(user({ sentence: '雪だね', focusCharIndex: 2 })).toContain('「ね」');
    expect(user({ sentence: '雪だね', focusCharIndex: 3 })).not.toContain('tapped');
    expect(user({ sentence: '雪だね', focusCharIndex: -1 })).not.toContain('tapped');
    expect(user({ sentence: '雪だね' })).not.toContain('tapped');
    expect(user({ sentence: '𠮷野家', focusCharIndex: 0 })).toContain('「𠮷」');
  });

  it('speaker vs narration', () => {
    expect(user({ sentence: 'x', speakerJp: '雪菜', speakerCn: '雪菜' })).toContain('Speaker: 雪菜\n');
    expect(user({ sentence: 'x', speakerJp: 'かずさ', speakerCn: '和纱' })).toContain('Speaker: かずさ (和纱)');
    expect(user({ sentence: 'x' })).toContain('Speaker: (narration / inner monologue)');
  });

  it('backlog context and official translation', () => {
    const u = user({
      sentence: 'x',
      contextBefore: ['a: 1', 'b: 2', '', 'c: 3', 'd: 4'],
      officialCnTranslation: '官方译文',
      sceneHint: 'WHITE ALBUM 2 · IC',
      scriptRuby: [{ span: { start: 0, end: 1 }, reading: 'エックス' }],
    });
    expect(before(after(u, 'Context before (do not explain):\n'), '\nOfficial')).toBe('- b: 2\n- c: 3\n- d: 4');
    expect(u).toContain('Official Chinese translation (CK-GAL, reference only): 官方译文');
    expect(u.startsWith('Scene: WHITE ALBUM 2 · IC\n')).toBe(true);
    expect(u).toContain('Script furigana (authoritative, keep these readings): x=エックス');
    expect(u.indexOf('Context before')).toBeLessThan(u.indexOf('TARGET sentence'));
  });

  it('follow-up persona and history', () => {
    const expl = AiSampleExplanation.build();
    const history = [msg('1', 'user', 'Q1', 1), msg('2', 'model', 'A1', 2), msg('3', 'user', '  ', 3)];
    const p = buildFollowUpPrompt(expl, history, 'Q2', AiPersonas.KAZUSA);
    expect(p.systemInstruction).toContain('冬马和纱');
    expect(p.systemInstruction).toContain(AiPersonas.KAZUSA.soul);
    expect(p.systemInstruction).toContain(AiPersonas.ACCURACY_CLAUSE);
    expect(p.systemInstruction).toContain(AiSampleExplanation.SENTENCE);
    expect(p.systemInstruction).toContain('officialCnTranslation');
    expect(p.contents.map((c) => [c.role, c.text])).toEqual([
      ['user', 'Q1'],
      ['model', 'A1'],
      ['user', 'Q2'],
    ]);
    expect(buildFollowUpPrompt(expl, [], 'Q', AiPersonas.byId('unknown')).systemInstruction).toContain('小鳥');
  });

  it('custom persona resolution', () => {
    const c = AiPersonas.resolve('custom', '千冬', '毒舌但靠谱的青梅竹马日语老师');
    expect(c.id).toBe(AiPersonas.ID_CUSTOM);
    expect(c.name).toBe('千冬');
    expect(c.soul).toBe('毒舌但靠谱的青梅竹马日语老师');
    expect(AiPersonas.resolve('kotori', ' 千冬 ', '毒舌但靠谱的青梅竹马日语老师')).toEqual(c);
    expect(AiPersonas.resolve(null, '千冬', '毒舌但靠谱的青梅竹马日语老师')).toEqual(c);
    expect(AiPersonas.resolve('kotori', '  ', '')).toEqual(AiPersonas.CUSTOM);
    expect(AiPersonas.KOTORI).toEqual(AiPersonas.CUSTOM);
    expect(AiPersonas.resolve('kazusa', '千冬', 'x')).toEqual(AiPersonas.KAZUSA);
    expect(AiPersonas.resolve('setsuna', '千冬', 'x')).toEqual(AiPersonas.SETSUNA);
    expect(AiPersonas.PRESETS.map((p) => p.id)).toEqual(['kazusa', 'setsuna', 'custom']);
    const p = buildFollowUpPrompt(AiSampleExplanation.build(), [], 'Q', c);
    expect(p.systemInstruction).toContain('千冬');
    expect(p.systemInstruction).toContain('毒舌但靠谱的青梅竹马日语老师');
    expect(p.systemInstruction).toContain(AiPersonas.ACCURACY_CLAUSE);
  });

  it('summary is compact JSON', () => {
    const s = summariseExplanation(AiSampleExplanation.build());
    expect(JSON.stringify(JSON.parse(s))).toContain('雪ですね');
    expect(before(formatContextLine(' 雪菜 ', 'x'), ':')).toBe('雪菜');
    expect(formatContextLine(null, '台詞\n続き')).toBe('台詞 続き');
  });
});
