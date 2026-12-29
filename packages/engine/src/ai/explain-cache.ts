import type { ExplainRequest, FollowUpMessage, SentenceExplanation } from './ai-model.js';
import type { ScriptRuby } from './sentence-text.js';
import { ExplainJsonCodec } from './explain-json-codec.js';
import { PROMPT_VERSION, TARGET_LANGUAGE } from './wa2-explain-prompts.js';
import { J } from '../util/json.js';
import { kotlinTrim, utf8Encode } from '../util/kt.js';
import { sha256Hex } from '../util/sha256.js';

/** Entry count and storage size of an [ExplainCache]. */
export interface CacheStats {
  readonly entries: number;
  readonly bytes: number;
}

/**
 * Minimal async key/value file store backing the cache (`<dir>/<name>` on native, IDB/OPFS on Web).
 * Implemented by `@wa2port/platform`; [MemoryCacheStore] is the in-memory reference.
 */
export interface CacheFileStore {
  read(name: string): Promise<string | null>;
  /** Atomic write (tmp + rename on file systems). */
  write(name: string, text: string): Promise<void>;
  delete(name: string): Promise<boolean>;
  list(): Promise<readonly { readonly name: string; readonly size: number }[]>;
}

export class MemoryCacheStore implements CacheFileStore {
  readonly files = new Map<string, string>();
  async read(name: string): Promise<string | null> {
    return this.files.get(name) ?? null;
  }
  async write(name: string, text: string): Promise<void> {
    this.files.set(name, text);
  }
  async delete(name: string): Promise<boolean> {
    return this.files.delete(name);
  }
  async list(): Promise<readonly { name: string; size: number }[]> {
    return [...this.files].map(([name, t]) => ({ name, size: utf8Encode(t).length }));
  }
}

/**
 * Persistent explanation cache (port of `ExplainCache.kt`): `<id>.json` (the explanation) plus
 * `<id>.thread.json` (follow-up Q&A), fronted by an in-memory LRU of [MEMORY_ENTRIES]. Corrupt
 * files are deleted on read. Operations are serialized per instance.
 */
export class ExplainCache {
  static readonly MEMORY_ENTRIES = 32;
  private readonly memory = new Map<string, SentenceExplanation>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: CacheFileStore) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private static safe(id: string): string {
    let s = '';
    for (const ch of id) if (/[\p{L}\p{Nd}_-]/u.test(ch)) s += ch;
    return s.length > 0 ? s : 'x';
  }

  private file(id: string): string {
    return `${ExplainCache.safe(id)}.json`;
  }

  private threadFile(id: string): string {
    return `${ExplainCache.safe(id)}.thread.json`;
  }

  private remember(id: string, e: SentenceExplanation): void {
    this.memory.delete(id);
    this.memory.set(id, e);
    while (this.memory.size > ExplainCache.MEMORY_ENTRIES) this.memory.delete(this.memory.keys().next().value!);
  }

  /** Cached explanation (marked `fromCache = true`) or null. */
  get(id: string): Promise<SentenceExplanation | null> {
    return this.serial(async () => {
      const m = this.memory.get(id);
      if (m) {
        this.remember(id, m);
        return { ...m, fromCache: true };
      }
      const text = await this.store.read(this.file(id));
      if (text === null) return null;
      let e: SentenceExplanation | null = null;
      try {
        e = ExplainJsonCodec.decodeExplanation(text);
      } catch {
        e = null;
      }
      if (!e || e.id !== id) {
        await this.store.delete(this.file(id));
        return null;
      }
      this.remember(id, e);
      return { ...e, fromCache: true };
    });
  }

  /** Stores [expl]. */
  put(expl: SentenceExplanation): Promise<void> {
    return this.serial(async () => {
      const stored = { ...expl, fromCache: false };
      this.remember(expl.id, stored);
      await this.store.write(this.file(expl.id), ExplainJsonCodec.encodeExplanation(stored));
    });
  }

  private async readThread(id: string): Promise<FollowUpMessage[]> {
    const text = await this.store.read(this.threadFile(id));
    if (text === null) return [];
    try {
      return ExplainJsonCodec.decodeThread(text);
    } catch {
      await this.store.delete(this.threadFile(id));
      return [];
    }
  }

  /** Follow-up thread of [id], oldest first. */
  thread(id: string): Promise<FollowUpMessage[]> {
    return this.serial(() => this.readThread(id));
  }

  appendThread(id: string, msg: FollowUpMessage): Promise<void> {
    return this.serial(async () => {
      const t = await this.readThread(id);
      await this.store.write(this.threadFile(id), ExplainJsonCodec.encodeThread([...t, msg]));
    });
  }

  clearThread(id: string): Promise<void> {
    return this.serial(async () => {
      await this.store.delete(this.threadFile(id));
    });
  }

  /** Removes every cache file; returns the number removed. */
  clear(): Promise<number> {
    return this.serial(async () => {
      this.memory.clear();
      let n = 0;
      for (const f of await this.store.list()) if (f.name.endsWith('.json') && (await this.store.delete(f.name))) n++;
      return n;
    });
  }

  stats(): Promise<CacheStats> {
    return this.serial(async () => {
      const files = (await this.store.list()).filter((f) => f.name.endsWith('.json'));
      return { entries: files.filter((f) => !f.name.endsWith('.thread.json')).length, bytes: files.reduce((a, f) => a + f.size, 0) };
    });
  }

  /**
   * `ex_` + sha256 of the canonical JSON array
   * `[promptVersion, model, "zh-CN", speakerJp, sentence, officialCn, scriptRuby]`.
   */
  static key(
    sentence: string,
    speakerJp: string | null | undefined,
    model: string,
    promptVersion: string = PROMPT_VERSION,
    officialCn: string | null = null,
    scriptRuby: readonly ScriptRuby[] = [],
  ): string {
    const ruby = scriptRuby.map((r) => `${r.span.start}-${r.span.end}=${r.reading}`).join('|');
    const canonical = J.arr(
      [promptVersion, model, TARGET_LANGUAGE, kotlinTrim(speakerJp ?? ''), sentence, kotlinTrim(officialCn ?? ''), ruby].map((s) => J.str(s)),
    ).toString();
    return `ex_${ExplainCache.sha256Hex(canonical)}`;
  }

  /** Cache key of [req] under [model]. */
  static keyOf(req: ExplainRequest, model: string): string {
    return ExplainCache.key(req.sentence, req.speakerJp ?? null, model, PROMPT_VERSION, req.officialCnTranslation ?? null, req.scriptRuby ?? []);
  }

  static sha256Hex(s: string): string {
    return sha256Hex(utf8Encode(s));
  }
}
