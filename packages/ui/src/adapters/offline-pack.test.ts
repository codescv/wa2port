import { describe, expect, it, vi } from 'vitest';
import {
  OfflineAiPack,
  OfflineAiPackWriter,
  PackEntries,
  sha256Hex,
  type DialogueLine,
  type ExplainRequest,
  type HttpRequest,
  type HttpResponse,
  type SentenceExplanation,
} from '@wa2port/engine';
import {
  WEB_OFFLINE_AI_PACK_REL_PATH,
  createMockPlatformServices,
  type BinaryRangeSource,
  type PlatformServices,
} from '@wa2port/platform';
import { makeRichText } from './mock-runtime.js';
import { createRealUiRuntime } from './real-runtime.js';
import {
  extractAiSentenceFromRich,
  extractOfficialCnFromRich,
  extractSpeakerFromRich,
} from './types.js';
import { createWa2AppStore } from '../store/app-store.js';

function buildFixturePack(): {
  bytes: Uint8Array;
  sha256: string;
  multiLineDialogue: DialogueLine;
  gikunDialogue: DialogueLine;
} {
  // Exact 2-line dialogue from user bug report (contains newline item in RichText, NO '\n' in pack).
  const multiLineSentence = '良かった…ほんと良かった。今度こそ、今度こそ…';
  const gikunSentence = '本気でいくぞ';

  const req1: ExplainRequest = {
    sentence: multiLineSentence,
    speakerJp: '雪菜',
    speakerCn: '雪菜',
    officialCnTranslation: '太好了……真的太好了。这一次，这一次一定……',
  };
  const expl1: SentenceExplanation = {
    id: 'e1',
    sentence: multiLineSentence,
    ruby: [
      { base: '良', ruby: 'よ', span: { start: 0, end: 1 } },
      { base: 'かった…ほんと', ruby: null, span: { start: 1, end: 8 } },
      { base: '良', ruby: 'よ', span: { start: 8, end: 9 } },
      { base: 'かった。', ruby: null, span: { start: 9, end: 13 } },
      { base: '今度', ruby: 'こんど', span: { start: 13, end: 15 } },
      { base: 'こそ、', ruby: null, span: { start: 15, end: 18 } },
      { base: '今度', ruby: 'こんど', span: { start: 18, end: 20 } },
      { base: 'こそ…', ruby: null, span: { start: 20, end: 23 } },
    ],
    translation: '太好了……真的太好了。这一次，这一次一定……',
    literalTranslation: '太好了……真的太好了。这次一定，这次一定……',
    officialCnTranslation: req1.officialCnTranslation ?? null,
    officialTranslationNote: null,
    chunks: [
      {
        id: 'c0',
        span: { start: 0, end: 13 },
        alignment: 'EXACT',
        surface: '良かった…ほんと良かった。',
        reading: 'よかった…ほんとよかった。',
        ruby: [],
        textbookForm: '本当に良かった。',
        spokenEvolution: { kind: '口语缩略', derivation: '本当に → ほんと', formality: 0.3 },
        role: '感叹',
        meaning: '松了一口气的感叹',
        nuance: null,
        vocabIds: ['v0'],
      },
      {
        id: 'c1',
        span: { start: 13, end: 23 },
        alignment: 'EXACT',
        surface: '今度こそ、今度こそ…',
        reading: 'こんどこそ、こんどこそ…',
        ruby: [],
        textbookForm: '今度こそ',
        spokenEvolution: null,
        role: '强调',
        meaning: '这一次一定要',
        nuance: '重复强调决心',
        vocabIds: [],
      },
    ],
    vocab: [
      {
        id: 'v0',
        span: { start: 5, end: 8 },
        alignment: 'EXACT',
        surface: 'ほんと',
        lemma: '本当',
        lemmaReading: 'ほんとう',
        lemmaRuby: [],
        partOfSpeech: 'adverb',
        meaning: '真的',
        conjugation: null,
        jlpt: 'N5',
        pitchAccent: 0,
        notes: null,
      },
    ],
    grammar: [
      {
        id: 'g0',
        pattern: '〜こそ',
        chunkIds: ['c1'],
        explanation: '强烈强调“正是这一次”。',
        jlpt: 'N3',
      },
    ],
    register: 'CASUAL',
    tone: '安心与决心',
    speakerJp: '雪菜',
    speakerCn: '雪菜',
    model: 'fixture',
    promptVersion: 'v1',
    createdAt: 1700000000000,
    fromCache: false,
    usage: null,
  };

  const req2: ExplainRequest = {
    sentence: gikunSentence,
  };
  const expl2: SentenceExplanation = {
    id: 'e2',
    sentence: gikunSentence,
    ruby: [
      { base: '本気', ruby: 'ほんき', span: { start: 0, end: 2 } },
      { base: 'でいくぞ', ruby: null, span: { start: 2, end: 6 } },
    ],
    translation: '要认真上了哦',
    literalTranslation: '用真本事去吧',
    officialCnTranslation: null,
    officialTranslationNote: null,
    chunks: [
      {
        id: 'c0',
        span: { start: 0, end: 6 },
        alignment: 'EXACT',
        surface: gikunSentence,
        reading: 'ほんきでいくぞ',
        ruby: [],
        textbookForm: '本気で行くぞ',
        spokenEvolution: null,
        role: '宣誓',
        meaning: '要动真格了',
        nuance: null,
        vocabIds: [],
      },
    ],
    vocab: [],
    grammar: [],
    register: 'ROUGH',
    tone: '认真',
    speakerJp: null,
    speakerCn: null,
    model: 'fixture',
    promptVersion: 'v1',
    createdAt: 1700000000000,
    fromCache: false,
    usage: null,
  };

  const e1 = PackEntries.fromExplanation(expl1, req1);
  const e2 = PackEntries.fromExplanation(expl2, req2);
  const bytes = OfflineAiPackWriter.write(
    {
      packVersion: '1',
      promptVersion: 'v1',
      model: 'gemini-fixture',
      createdAt: 1700000000000,
      sceneCount: 1,
      occurrenceCount: 2,
      entryCount: 2,
      formatVersion: OfflineAiPack.FORMAT_VERSION,
      cleanRoom: true,
      description: 'unit-test fixture',
    },
    [e1, e2],
    [
      { scene: '1001', token: 42, entry: 0 },
      { scene: '1001', token: 43, entry: 1 },
    ],
  );

  const multiLineDialogue: DialogueLine = {
    ref: { scene: '1001', token: 42, lineNo: 10, speakerToken: 1, voice: null },
    jp: makeRichText('良かった…ほんと良かった。\n今度こそ、今度こそ…', true),
    cn: makeRichText('太好了……真的太好了。\n这一次，这一次一定……', false),
    speakerJp: makeRichText('雪菜', false),
    speakerCn: makeRichText('雪菜', false),
    read: false,
  };

  const gikunDialogue: DialogueLine = {
    ref: { scene: '1001', token: 43, lineNo: 11, speakerToken: -1, voice: null },
    jp: makeRichText('<R本気|マジ>でいくぞ', false),
    cn: null,
    speakerJp: null,
    speakerCn: null,
    read: false,
  };

  return { bytes, sha256: sha256Hex(bytes), multiLineDialogue, gikunDialogue };
}

function makeTextHttpResponse(status: number, text: string): HttpResponse {
  return {
    status,
    headers: {},
    bodyBytes: new TextEncoder().encode(text),
    bodyText: text,
  };
}

describe('Offline AI pack download, Range opening, multi-line matching & error semantics', () => {
  it('extractAiSentenceFromRich omits newlines and preserves author gikun rubies', () => {
    const rich = makeRichText('<R本気|マジ>で\n<R雪|ゆき>を見る', false);
    const extracted = extractAiSentenceFromRich(rich);
    expect(extracted.text).toBe('本気で雪を見る');
    expect(extracted.scriptRuby).toEqual([
      { span: { start: 0, end: 2 }, reading: 'マジ' },
      { span: { start: 3, end: 4 }, reading: 'ゆき' },
    ]);
    expect(extractOfficialCnFromRich(makeRichText('第一行\n  第二行 ', false))).toBe('第一行 第二行');
    expect(extractSpeakerFromRich(makeRichText(' 冬马\n和纱 ', false))).toBe('冬马 和纱');
  });

  it('downloads real .wa2ai via platform.downloadFileWithResume, opens lazily via openBinaryRangeSource, and matches multi-line & gikun lines offline without online AI calls', async () => {
    const fixture = buildFixturePack();
    const httpCalls: HttpRequest[] = [];
    const rangeReads: Array<{ offset: number; length: number }> = [];
    let readBinaryCalls = 0;

    const base = createMockPlatformServices({ platform: 'android' });
    const platform: PlatformServices = {
      ...base,
      http: {
        async send(req) {
          httpCalls.push(req);
          if (req.url.includes('/releases/tags/ai-pack-v1')) {
            return makeTextHttpResponse(
              200,
              JSON.stringify({
                tag_name: 'ai-pack-v1',
                assets: [
                  {
                    name: OfflineAiPack.FILE_NAME,
                    browser_download_url:
                      'https://github.com/codescv/wa2port/releases/download/ai-pack-v1/wa2-ai-pack-v1.wa2ai',
                    size: fixture.bytes.byteLength,
                    digest: `sha256:${fixture.sha256}`,
                  },
                ],
              }),
            );
          }
          throw new Error(`Unexpected online HTTP request: ${req.url}`);
        },
      },
      async readBinaryFile(relPath) {
        if (relPath === WEB_OFFLINE_AI_PACK_REL_PATH) {
          readBinaryCalls += 1;
        }
        return base.readBinaryFile(relPath);
      },
      async openBinaryRangeSource(relPath): Promise<BinaryRangeSource | null> {
        const bytes = await base.readBinaryFile(relPath);
        if (!bytes || bytes.byteLength === 0) return null;
        return {
          size: bytes.byteLength,
          async read(offset, length) {
            rangeReads.push({ offset, length });
            return bytes.subarray(offset, Math.min(bytes.byteLength, offset + length));
          },
        };
      },
      async downloadFileWithResume(opts) {
        expect(opts.transferId).toBe('offline-ai-pack');
        expect(opts.destRelPath).toBe(WEB_OFFLINE_AI_PACK_REL_PATH);
        expect(opts.expectedSize).toBe(fixture.bytes.byteLength);
        expect(opts.sha256).toBe(fixture.sha256);
        opts.onProgress?.(Math.floor(fixture.bytes.byteLength / 2), fixture.bytes.byteLength);
        await base.writeBinaryFileAtomic(opts.destRelPath, fixture.bytes);
        opts.onProgress?.(fixture.bytes.byteLength, fixture.bytes.byteLength);
        return { size: fixture.bytes.byteLength, sha256: fixture.sha256 };
      },
    };

    const runtime = createRealUiRuntime(platform);
    const store = createWa2AppStore(runtime, { initialScreen: 'config', seedDemoSaves: false });

    // 1. Download offline pack.
    await store.getState().downloadOfflinePack();
    const installed = store.getState().offlinePack;
    expect(installed.kind).toBe('installed');
    if (installed.kind === 'installed') {
      expect(installed.sceneCount).toBe(1);
      expect(installed.lineCount).toBe(2);
      expect(installed.fileBytes).toBe(fixture.bytes.byteLength);
      expect(installed.source).toBe('download');
    }
    expect(readBinaryCalls).toBe(0);
    expect(rangeReads.length).toBeGreaterThan(0);
    expect(runtime.getDiagnostics?.()).toMatchObject({
      offlinePackLoaded: true,
      offlinePackEntries: 2,
      offlinePackScenes: 1,
      offlinePackLastError: null,
    });

    // 2. Explain multi-line dialogue line -> MUST hit offline pack, NEVER call online AI!
    const httpCallsBeforeExplain = httpCalls.length;
    await store.getState().openAiBreakdown(fixture.multiLineDialogue, 14, false);
    const breakdown = store.getState().aiBreakdown;
    expect(breakdown?.status.kind).toBe('ready');
    if (breakdown?.status.kind === 'ready') {
      expect(breakdown.status.data.source).toBe('offline-pack');
      expect(breakdown.status.data.jpText).toBe('良かった…ほんと良かった。今度こそ、今度こそ…');
      // focusCharIndex=14 lands inside second chunk c1 [13, 23).
      expect(breakdown.activeChunkId).toBe('c1');
    }
    expect(httpCalls.length).toBe(httpCallsBeforeExplain);

    // 3. Re-opening same line from cache preserves 'offline-pack' source badge (does not flip to 'cached').
    await store.getState().openAiBreakdown(fixture.multiLineDialogue, 2, false);
    const reopened = store.getState().aiBreakdown;
    expect(reopened?.status.kind).toBe('ready');
    if (reopened?.status.kind === 'ready') {
      expect(reopened.status.data.source).toBe('offline-pack');
      expect(reopened.activeChunkId).toBe('c0');
    }

    // 4. Author gikun `<R本気|マジ>` overlays pack kanji reading cleanly.
    await store.getState().openAiBreakdown(fixture.gikunDialogue, null, false);
    const gikunState = store.getState().aiBreakdown;
    expect(gikunState?.status.kind).toBe('ready');
    if (gikunState?.status.kind === 'ready') {
      expect(gikunState.status.data.source).toBe('offline-pack');
      const honkiToken = gikunState.status.data.ruby.find((t) => t.base === '本気');
      expect(honkiToken?.ruby).toBe('マジ');
    }

    // 5. Regenerating with no API key restores existing offline breakdown and sets toast instead of hanging.
    const spyResolve = vi.spyOn(runtime.engine, 'resolve').mockReturnValue(fixture.multiLineDialogue);
    await store.getState().openAiBreakdown(fixture.multiLineDialogue, null, false);
    await store.getState().regenerateAiBreakdown();
    const afterRegen = store.getState().aiBreakdown;
    expect(afterRegen?.status.kind).toBe('ready');
    if (afterRegen?.status.kind === 'ready') {
      expect(afterRegen.status.data.source).toBe('offline-pack');
    }
    expect(store.getState().toast).toBeTruthy();
    spyResolve.mockRestore();

    // 6. Deleting offline pack evicts offline-pack cache entries and removes pack file.
    store.getState().deleteOfflinePack();
    expect(store.getState().offlinePack).toEqual({ kind: 'not-installed', partialBytes: 0 });
    expect(Object.keys(store.getState().aiCache)).toHaveLength(0);
    runtime.dispose?.();
  });

  it('falls back to fixed asset URL + .sha256 sidecar when GitHub API returns 403, and auto-retries open error breakdown on install', async () => {
    const fixture = buildFixturePack();
    const base = createMockPlatformServices({ platform: 'android' });
    let capturedUrl = '';
    let capturedSha = '';

    const platform: PlatformServices = {
      ...base,
      http: {
        async send(req) {
          if (req.url.includes('/releases/tags/ai-pack-v1')) {
            return makeTextHttpResponse(403, 'API rate limit exceeded');
          }
          if (req.url.endsWith('.wa2ai.sha256')) {
            return makeTextHttpResponse(200, `${fixture.sha256}  wa2-ai-pack-v1.wa2ai\n`);
          }
          throw new Error(`Unexpected URL: ${req.url}`);
        },
      },
      async downloadFileWithResume(opts) {
        capturedUrl = opts.url;
        capturedSha = opts.sha256 ?? '';
        await base.writeBinaryFileAtomic(opts.destRelPath, fixture.bytes);
        return { size: fixture.bytes.byteLength, sha256: fixture.sha256 };
      },
    };

    const runtime = createRealUiRuntime(platform);
    const store = createWa2AppStore(runtime, { initialScreen: 'game', seedDemoSaves: false });
    const spyResolve = vi.spyOn(runtime.engine, 'resolve').mockReturnValue(fixture.multiLineDialogue);

    // Without pack and without API key -> real error (NOT fake 'offline-pack' OfflineExplainer!).
    await store.getState().openAiBreakdown(fixture.multiLineDialogue, null, false);
    const errBreakdown = store.getState().aiBreakdown;
    expect(errBreakdown?.status.kind).toBe('error');
    if (errBreakdown?.status.kind === 'error') {
      expect(errBreakdown.status.code).toBe('NOT_CONFIGURED');
    }

    // Downloading from OfferCard installs pack via fallback URL + sidecar SHA-256 and auto-retries sheet!
    await store.getState().downloadOfflinePack();
    expect(capturedUrl).toContain('/releases/download/ai-pack-v1/wa2-ai-pack-v1.wa2ai');
    expect(capturedSha).toBe(fixture.sha256);

    // Wait a microtask for auto-retry openAiBreakdown triggered on download completion.
    await new Promise((r) => setTimeout(r, 10));
    const retriedBreakdown = store.getState().aiBreakdown;
    expect(retriedBreakdown?.status.kind).toBe('ready');
    if (retriedBreakdown?.status.kind === 'ready') {
      expect(retriedBreakdown.status.data.source).toBe('offline-pack');
    }
    spyResolve.mockRestore();
    runtime.dispose?.();
  });

  it('hydrates existing pack via openBinaryRangeSource on startup and reports .part partialBytes when cancelled', async () => {
    const fixture = buildFixturePack();
    const base = createMockPlatformServices({ platform: 'android' });
    await base.writeBinaryFileAtomic(`${WEB_OFFLINE_AI_PACK_REL_PATH}.part`, new Uint8Array(12345));

    let cancelTriggered = false;
    const platform: PlatformServices = {
      ...base,
      http: {
        async send() {
          return makeTextHttpResponse(403, 'rate limited');
        },
      },
      async downloadFileWithResume(opts) {
        return new Promise((_resolve, reject) => {
          opts.onProgress?.(12345, fixture.bytes.byteLength);
          opts.signal?.addEventListener('abort', () => {
            cancelTriggered = true;
            reject(new DOMException('Download aborted', 'AbortError'));
          });
        });
      },
    };

    const runtime = createRealUiRuntime(platform);
    const store = createWa2AppStore(runtime, { initialScreen: 'title', seedDemoSaves: false });
    const hydrated = await runtime.initialize!({
      getSettings: () => store.getState().settings,
      onHydrated: (p) => store.getState().hydrateFromRealRuntime(p),
      onCloudSyncChange: () => {},
      onFuriganaReady: () => {},
    });
    expect(hydrated.offlinePack).toEqual({ kind: 'not-installed', partialBytes: 12345 });

    // Start download and cancel mid-flight -> aborts and preserves partialBytes.
    const pending = store.getState().downloadOfflinePack();
    await new Promise((r) => setTimeout(r, 10));
    expect(store.getState().offlinePack.kind).toBe('downloading');
    store.getState().cancelOfflinePackDownload();
    await pending;
    expect(cancelTriggered).toBe(true);
    expect(store.getState().offlinePack).toEqual({ kind: 'not-installed', partialBytes: 12345 });

    // Now place valid pack on disk and re-hydrate -> opens via openBinaryRangeSource (zero readBinaryFile).
    await base.writeBinaryFileAtomic(WEB_OFFLINE_AI_PACK_REL_PATH, fixture.bytes);
    let readBinCalls = 0;
    const restartPlatform: PlatformServices = {
      ...base,
      async readBinaryFile(relPath) {
        if (relPath === WEB_OFFLINE_AI_PACK_REL_PATH) readBinCalls += 1;
        return base.readBinaryFile(relPath);
      },
      async openBinaryRangeSource(relPath) {
        const bytes = await base.readBinaryFile(relPath);
        if (!bytes) return null;
        return {
          size: bytes.byteLength,
          read: async (o, l) => bytes.subarray(o, Math.min(bytes.byteLength, o + l)),
        };
      },
    };
    const runtime2 = createRealUiRuntime(restartPlatform);
    const hydrated2 = await runtime2.initialize!({
      getSettings: () => store.getState().settings,
      onHydrated: () => {},
      onCloudSyncChange: () => {},
      onFuriganaReady: () => {},
    });
    expect(hydrated2.offlinePack.kind).toBe('installed');
    expect(readBinCalls).toBe(0);
    runtime.dispose?.();
    runtime2.dispose?.();
  });

  it('cleans corrupt .part on SHA-256 mismatch, preserves installed pack on bad local import, and serializes delete->download', async () => {
    const fixture = buildFixturePack();
    const base = createMockPlatformServices({ platform: 'android' });
    await base.writeBinaryFileAtomic(`${WEB_OFFLINE_AI_PACK_REL_PATH}.part`, new Uint8Array(fixture.bytes.byteLength));

    let attempt = 0;
    const platform: PlatformServices = {
      ...base,
      http: {
        async send(req) {
          if (req.url.includes('/releases/tags/ai-pack-v1')) {
            return makeTextHttpResponse(
              200,
              JSON.stringify({
                tag_name: 'ai-pack-v1',
                assets: [
                  {
                    name: OfflineAiPack.FILE_NAME,
                    browser_download_url:
                      'https://github.com/codescv/wa2port/releases/download/ai-pack-v1/wa2-ai-pack-v1.wa2ai',
                    size: fixture.bytes.byteLength,
                    digest: `sha256:${fixture.sha256}`,
                  },
                ],
              }),
            );
          }
          throw new Error(`Unexpected URL: ${req.url}`);
        },
      },
      async downloadFileWithResume(opts) {
        attempt += 1;
        if (attempt === 1) {
          throw new Error('Download SHA-256 verification failed');
        }
        await base.writeBinaryFileAtomic(opts.destRelPath, fixture.bytes);
        return { size: fixture.bytes.byteLength, sha256: fixture.sha256 };
      },
    };

    const runtime = createRealUiRuntime(platform);
    const store = createWa2AppStore(runtime, { initialScreen: 'config', seedDemoSaves: false });

    // 1. First download hits SHA-256 mismatch -> corrupt .part is deleted so resumableBytes === 0.
    await store.getState().downloadOfflinePack();
    const errPack = store.getState().offlinePack;
    expect(errPack.kind).toBe('error');
    if (errPack.kind === 'error') {
      expect(errPack.resumableBytes).toBe(0);
    }
    expect(await base.statFile(`${WEB_OFFLINE_AI_PACK_REL_PATH}.part`)).toBeNull();

    // 2. Retry succeeds cleanly and installs pack.
    await store.getState().downloadOfflinePack();
    expect(store.getState().offlinePack.kind).toBe('installed');

    // 3. Importing a corrupt local file while already installed preserves installed state and shows toast.
    const badFile = new File([new Uint8Array([1, 2, 3, 4])], 'bad.wa2ai');
    await store.getState().importLocalOfflinePack(badFile);
    expect(store.getState().offlinePack.kind).toBe('installed');
    expect(store.getState().toast).toBeTruthy();

    // 4. Rapid delete followed immediately by download waits for delete before writing new pack.
    store.getState().deleteOfflinePack();
    await store.getState().downloadOfflinePack();
    expect(store.getState().offlinePack.kind).toBe('installed');
    expect(await base.statFile(WEB_OFFLINE_AI_PACK_REL_PATH)).not.toBeNull();
    runtime.dispose?.();
  });
});
