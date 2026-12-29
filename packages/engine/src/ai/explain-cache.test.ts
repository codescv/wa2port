import { describe, expect, it } from 'vitest';
import { ExplainCache, MemoryCacheStore } from './explain-cache.js';
import { AiSampleExplanation } from './ai-sample.js';
import { ExplainJsonCodec } from './explain-json-codec.js';
import type { FollowUpMessage } from './ai-model.js';

/** Port of `ExplainCacheTest.kt` (directory → in-memory [CacheFileStore]). */
const msg = (id: string, role: string, text: string, createdAt: number): FollowUpMessage => ({ id, role, text, createdAt, usage: null });

describe('ExplainCache', () => {
  it('key is a stable SHA-256', () => {
    const canonical = '["wa2-v1","m","zh-CN","雪菜","雪だね","",""]';
    expect(ExplainCache.key('雪だね', '雪菜', 'm')).toBe('ex_' + ExplainCache.sha256Hex(canonical));
    expect(ExplainCache.sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const k = ExplainCache.key('雪だね', '雪菜', 'm');
    expect(k).toMatch(/^ex_[0-9a-f]{64}$/);
    expect(ExplainCache.key('雪だね', '雪菜', 'm')).toBe(k);
    expect(ExplainCache.key('雪だね', null, 'm')).not.toBe(k);
    expect(ExplainCache.key('雪だね', '雪菜', 'm2')).not.toBe(k);
    expect(ExplainCache.key('雪だね', '雪菜', 'm', 'wa2-v2')).not.toBe(k);
    expect(ExplainCache.key('雪だね', null, 'm')).toBe(ExplainCache.key('雪だね', '', 'm'));
    expect(ExplainCache.key('うん', '雪菜', 'm', 'wa2-v1', '嗯')).not.toBe(ExplainCache.key('うん', '雪菜', 'm', 'wa2-v1', '好的'));
    expect(ExplainCache.key('うん', '雪菜', 'm')).not.toBe(ExplainCache.key('うん', '雪菜', 'm', 'wa2-v1', '嗯'));
    expect(ExplainCache.key('本気だ', null, 'm')).not.toBe(
      ExplainCache.key('本気だ', null, 'm', 'wa2-v1', null, [{ span: { start: 0, end: 2 }, reading: 'マジ' }]),
    );
    expect(ExplainCache.keyOf({ sentence: 'うん', speakerJp: '雪菜', officialCnTranslation: ' 嗯 ' }, 'm')).toBe(
      ExplainCache.key('うん', '雪菜', 'm', 'wa2-v1', '嗯'),
    );
  });

  it('put / get persistence', async () => {
    const e = AiSampleExplanation.build(5);
    const store = new MemoryCacheStore();
    const c = new ExplainCache(store);
    expect(await c.get(e.id)).toBeNull();
    await c.put(e);
    expect(await c.get(e.id)).toEqual({ ...e, fromCache: true });
    const c2 = new ExplainCache(store);
    const loaded = (await c2.get(e.id))!;
    expect(loaded.fromCache).toBe(true);
    expect({ ...loaded, fromCache: false }).toEqual(e);
    expect((await c2.stats()).entries).toBe(1);
    expect((await c2.stats()).bytes).toBeGreaterThan(0);
  });

  it('thread append order and clear', async () => {
    const c = new ExplainCache(new MemoryCacheStore());
    const id = 'ex_abc';
    await c.appendThread(id, msg('1', 'user', 'q1', 1));
    await c.appendThread(id, msg('2', 'model', 'a1', 2));
    await c.appendThread(id, msg('3', 'user', 'q2', 3));
    expect((await c.thread(id)).map((m) => m.text)).toEqual(['q1', 'a1', 'q2']);
    expect((await c.stats()).entries).toBe(0);
    await c.put(AiSampleExplanation.build());
    expect((await c.stats()).entries).toBe(1);
    await c.clearThread(id);
    expect(await c.thread(id)).toEqual([]);
    await c.appendThread(id, msg('4', 'user', 'q', 4));
    expect(await c.clear()).toBe(2);
    expect(await c.stats()).toEqual({ entries: 0, bytes: 0 });
    expect(await c.get(AiSampleExplanation.build().id)).toBeNull();
  });

  it('corrupt files tolerated', async () => {
    const store = new MemoryCacheStore();
    const c = new ExplainCache(store);
    const e = AiSampleExplanation.build();
    await store.write(`${e.id}.json`, '{ not json');
    await store.write('ex_t.thread.json', '[[[');
    expect(await c.get(e.id)).toBeNull();
    expect(await store.read(`${e.id}.json`)).toBeNull();
    expect(await c.thread('ex_t')).toEqual([]);
    await store.write('ex_other.json', ExplainJsonCodec.encodeExplanation(e));
    expect(await c.get('ex_other')).toBeNull();
  });

  it('memory LRU bounded', async () => {
    const c = new ExplainCache(new MemoryCacheStore());
    const base = AiSampleExplanation.build();
    for (let i = 0; i < ExplainCache.MEMORY_ENTRIES + 5; i++) await c.put({ ...base, id: `ex_${i}` });
    expect((await c.get('ex_0'))?.id).toBe('ex_0');
    expect((await c.stats()).entries).toBe(ExplainCache.MEMORY_ENTRIES + 5);
  });
});
