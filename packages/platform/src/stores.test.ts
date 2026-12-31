import { describe, expect, it } from 'vitest';
import type { SaveData } from '@wa2port/engine';
import {
  AUTO_SLOT,
  CapacitorResourceSource,
  FileListResourceSource,
  FsaResourceSource,
  OpfsAtomicStorage,
  QUICK_SLOT,
  SaveStore,
  SettingsStore,
  UNDO_SLOT,
  checkLatestApkRelease,
  createCapacitorPlatformServices,
  createMockPlatformServices,
  isNewerVersion,
  nextTextScalePreset,
  parseReleaseJson,
  parseSha256Sums,
  pickApkAsset,
  resolveUpdateEndpoint,
  type FsaDirectoryHandleLike,
  type FsaFileHandleLike,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
} from './index.js';

function fakeSave(scene: string, timestamp: number): SaveData {
  return {
    version: 1,
    timestamp,
    scene,
    previewJp: `JP ${scene}`,
    previewCn: `CN ${scene}`,
    vm: {
      script: scene,
      pc: 0,
      callStack: [],
      switchStack: [],
      globals: [],
      locals: {},
      wait: null,
    },
    stage: {
      bg: null,
      bgDir: 'bak',
      spriteLut: null,
      cg: null,
      sprites: [],
      layers: [],
      lut: null,
      spriteEffectLut: null,
      chroma: 0,
      timeMode: 0,
      weather: null,
      overlayColor: 0,
      overlayFadeMs: 0,
      tint: 0x808080,
      tintFadeMs: 0,
      flashSerial: 0,
      flashColor: 0,
      flashInMs: 0,
      flashOutMs: 0,
      shake: 0,
      transition: { kind: 'CUT', durationMs: 0, mask: null, reverse: false, flipX: false, flipY: false },
      serial: 0,
      windowVisible: true,
      novelMode: false,
      calendar: null,
    },
    audio: { bgmTrack: -1, bgmVolume: 255, loops: {} },
    message: null,
    voiceScene: 0,
    speakerToken: -1,
    pendingChoices: [],
    backlog: [],
    thumbnail: null,
  };
}

function createFakeOpfsDir(name = 'root'): OpfsDirectoryHandleLike & {
  moves: Array<{ from: string; to: string }>;
  filesMap: Map<string, Uint8Array>;
} {
  const filesMap = new Map<string, Uint8Array>();
  const dirsMap = new Map<string, ReturnType<typeof createFakeOpfsDir>>();
  const moves: Array<{ from: string; to: string }> = [];

  const dir: OpfsDirectoryHandleLike & {
    moves: Array<{ from: string; to: string }>;
    filesMap: Map<string, Uint8Array>;
  } = {
    kind: 'directory',
    name,
    moves,
    filesMap,
    async getDirectoryHandle(sub, opts) {
      let child = dirsMap.get(sub);
      if (!child) {
        if (!opts?.create) throw new DOMException('Not found', 'NotFoundError');
        child = createFakeOpfsDir(sub);
        dirsMap.set(sub, child);
      }
      return child;
    },
    async getFileHandle(fileName, opts) {
      if (!filesMap.has(fileName)) {
        if (!opts?.create) throw new DOMException('Not found', 'NotFoundError');
        filesMap.set(fileName, new Uint8Array(0));
      }
      let currentName = fileName;
      const handle: OpfsFileHandleLike = {
        kind: 'file',
        get name() {
          return currentName;
        },
        async getFile() {
          const data = filesMap.get(currentName) ?? new Uint8Array(0);
          return {
            size: data.byteLength,
            lastModified: 1000,
            slice(start = 0, end = data.byteLength) {
              return new Blob([data.slice(start, end)]);
            },
            async arrayBuffer() {
              const copy = new Uint8Array(data.byteLength);
              copy.set(data);
              return copy.buffer;
            },
          };
        },
        async createWritable() {
          const chunks: Uint8Array[] = [];
          return {
            async write(chunk) {
              if (typeof chunk === 'string') chunks.push(new TextEncoder().encode(chunk));
              else if (chunk instanceof Uint8Array) chunks.push(new Uint8Array(chunk));
              else chunks.push(new Uint8Array(chunk));
            },
            async close() {
              const total = chunks.reduce((a, c) => a + c.byteLength, 0);
              const merged = new Uint8Array(total);
              let off = 0;
              for (const c of chunks) {
                merged.set(c, off);
                off += c.byteLength;
              }
              filesMap.set(currentName, merged);
            },
          };
        },
        async move(dest, newName) {
          const data = filesMap.get(currentName) ?? new Uint8Array(0);
          filesMap.delete(currentName);
          (dest as typeof dir).filesMap.set(newName, data);
          moves.push({ from: currentName, to: newName });
          currentName = newName;
        },
      };
      return handle;
    },
    async removeEntry(entryName) {
      filesMap.delete(entryName);
      dirsMap.delete(entryName);
    },
    async *entries() {
      for (const k of filesMap.keys()) {
        yield [k, await dir.getFileHandle(k)] as [string, OpfsFileHandleLike];
      }
      for (const [k, d] of dirsMap.entries()) {
        yield [k, d] as [string, OpfsDirectoryHandleLike];
      }
    },
  };
  return dir;
}

describe('SettingsStore, SaveStore, OPFS, ResourceSources, APK updater support', () => {
  it('SettingsStore strips secrets, migrates portrait default, and cycles textScale presets', async () => {
    const plat = createMockPlatformServices();
    await plat.writeTextFileAtomic(
      'settings.json',
      JSON.stringify({
        orientation: 'LANDSCAPE',
        bgmVolume: 120,
        ai: { geminiApiKey: 'AIzaSyShouldNeverPersist12345678', extraHeaders: 'X: 1', model: 'gemini-2.0-flash' },
      }),
    );
    const store = new SettingsStore(plat);
    const loaded = await store.load();
    expect(loaded.orientation).toBe('PORTRAIT');
    expect(loaded.bgmVolume).toBe(100);
    expect(loaded.ai.model).toBe('gemini-3.5-flash-lite');

    const persisted = await plat.readTextFile('settings.json');
    expect(persisted).not.toContain('AIzaSyShouldNeverPersist');
    expect(persisted).not.toContain('extraHeaders');

    expect(nextTextScalePreset(100)).toBe(115);
    expect(nextTextScalePreset(145)).toBe(85);
    expect(nextTextScalePreset(90)).toBe(100);
  });

  it('SettingsStore.load never wipes legacy secrets on native when migration_v2.json is absent or migrationFailed', async () => {
    const rawLegacy = JSON.stringify({
      orientation: 'LANDSCAPE',
      ai: { geminiApiKey: 'legacy-secret-must-survive', extraHeaders: 'X-Auth: keep-me' },
    });

    const androidPlat = createMockPlatformServices({ platform: 'android' });
    await androidPlat.writeTextFileAtomic('settings.json', rawLegacy);
    const store = new SettingsStore(androidPlat);

    // Without migration_v2.json sentinel, load() returns clean in-memory settings but leaves disk untouched.
    const loadedBefore = await store.load();
    expect(loadedBefore.orientation).toBe('PORTRAIT');
    expect(await androidPlat.readTextFile('settings.json')).toBe(rawLegacy);

    // Explicit migrationFailed / skipAutoPersist also blocks overwrite even on web.
    const webPlat = createMockPlatformServices({ platform: 'web' });
    await webPlat.writeTextFileAtomic('settings.json', rawLegacy);
    await new SettingsStore(webPlat).load({ migrationFailed: true });
    expect(await webPlat.readTextFile('settings.json')).toBe(rawLegacy);

    // Once migration_v2.json confirms completion, auto-persist is allowed on native.
    await androidPlat.writeTextFileAtomic(
      'migration_v2.json',
      JSON.stringify({ schema: 2, completed: true }),
    );
    await store.load();
    const afterMigration = await androidPlat.readTextFile('settings.json');
    expect(afterMigration).not.toContain('legacy-secret-must-survive');
    expect(afterMigration).not.toContain('keep-me');
  });

  it('SaveStore manages quick.prev undo, slot locks, and latestContinuable ignoring undo.json', async () => {
    const plat = createMockPlatformServices();
    const store = new SaveStore(plat, 'saves', () => 5000);

    expect(await store.write(1, fakeSave('1001', 1000))).toBe(true);
    await store.setLocked(1, true);
    expect(await store.isLocked(1)).toBe(true);
    expect(await store.write(1, fakeSave('1002', 2000))).toBe(false);
    expect(await store.delete(1)).toBe(false);

    expect(await store.write(QUICK_SLOT, fakeSave('1001', 1500))).toBe(true);
    expect(await store.write(QUICK_SLOT, fakeSave('1002', 2500))).toBe(true);
    const restored = await store.restoreQuickPrev();
    expect(restored?.scene).toBe('1001');

    expect(await store.write(AUTO_SLOT, fakeSave('2001', 3000))).toBe(true);
    expect(await store.write(UNDO_SLOT, fakeSave('9999', 9999))).toBe(true);
    const latest = await store.latestContinuable();
    expect(latest?.slot).toBe(AUTO_SLOT);
    expect(latest?.scene).toBe('2001');
  });

  it('OpfsAtomicStorage writes via .tmp + move() rename and hides .tmp in listFiles', async () => {
    const fakeRoot = createFakeOpfsDir();
    const opfs = new OpfsAtomicStorage(async () => fakeRoot);

    await opfs.writeTextAtomic('saves/slot_01.json', '{"v":1}');
    expect(await opfs.readText('saves/slot_01.json')).toBe('{"v":1}');
    expect(await opfs.listFiles('saves')).toEqual(['slot_01.json']);

    const savesDir = (await fakeRoot.getDirectoryHandle('saves')) as typeof fakeRoot;
    expect(savesDir.moves.length).toBe(1);
    expect(savesDir.moves[0]!.from).toMatch(/^\.slot_01\.json\..+\.tmp$/);
    expect(savesDir.moves[0]!.to).toBe('slot_01.json');
  });

  it('CapacitorResourceSource uses ?start=&end= (NO Range header) on Android and Range header on iOS', async () => {
    const androidCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const androidSrc = new CapacitorResourceSource({
      platform: 'android',
      rootInfo: {
        available: true,
        displayLabel: '/ext/wa2',
        baseUrl: 'https://localhost/_wa2_asset_/',
        source: 'external-files',
      },
      native: { async listResources() { return { entries: [] }; } },
      fetchImpl: async (url, init) => {
        androidCalls.push({ url, init });
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 206 });
      },
    });
    const androidBytes = await androidSrc.readRange('VOICE.PAK', 4_294_967_312, 4);
    expect(Array.from(androidBytes)).toEqual([1, 2, 3, 4]);
    expect(androidCalls[0]!.url).toBe(
      'https://localhost/_wa2_asset_/VOICE.PAK?start=4294967312&end=4294967315',
    );
    expect(androidCalls[0]!.init?.headers).toBeUndefined();

    const iosCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const iosSrc = new CapacitorResourceSource({
      platform: 'ios',
      rootInfo: {
        available: true,
        displayLabel: 'Documents/wa2',
        baseUrl: 'capacitor://localhost/_wa2_asset_/',
        source: 'documents',
      },
      native: { async listResources() { return { entries: [] }; } },
      fetchImpl: async (url, init) => {
        iosCalls.push({ url, init });
        return new Response(new Uint8Array([9, 8]), { status: 206 });
      },
    });
    const iosBytes = await iosSrc.readRange('IC/MV070.pak', 100, 2);
    expect(Array.from(iosBytes)).toEqual([9, 8]);
    expect(iosCalls[0]!.url).toBe('capacitor://localhost/_wa2_asset_/IC/MV070.pak');
    expect((iosCalls[0]!.init?.headers as Record<string, string>).Range).toBe('bytes=100-101');

    // Rejects NaN / negative length and rejects HTTP 200 fallback when offset > 0.
    await expect(androidSrc.readRange('VOICE.PAK', 0, Number.NaN)).rejects.toThrow(RangeError);
    await expect(androidSrc.readRange('VOICE.PAK', 0, -5)).rejects.toThrow(RangeError);
    const badRangeSrc = new CapacitorResourceSource({
      platform: 'android',
      rootInfo: {
        available: true,
        displayLabel: '/ext/wa2',
        baseUrl: 'https://localhost/_wa2_asset_/',
        source: 'external-files',
      },
      native: { async listResources() { return { entries: [] }; } },
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
    });
    await expect(badRangeSrc.readRange('VOICE.PAK', 64, 4)).rejects.toThrow(/HTTP 200/);
  });

  it('FsaResourceSource and FileListResourceSource read ranges via zero-copy File.slice', async () => {
    const sampleFile = new File([new Uint8Array([10, 20, 30, 40, 50])], 'script.pak');
    Object.defineProperty(sampleFile, 'webkitRelativePath', { value: 'WA2/IC/script.pak' });

    const flSrc = new FileListResourceSource([sampleFile]);
    expect(flSrc.displayLabel).toBe('WA2');
    expect(await flSrc.stat('ic/SCRIPT.PAK')).toEqual({ size: 5 });
    expect(Array.from(await flSrc.readRange('IC/script.pak', 1, 3))).toEqual([20, 30, 40]);

    const fileHandle: FsaFileHandleLike = {
      kind: 'file',
      name: 'script.pak',
      async getFile() {
        return sampleFile;
      },
    };
    const rootHandle: FsaDirectoryHandleLike = {
      kind: 'directory',
      name: 'WA2',
      async *entries() {
        yield ['script.pak', fileHandle];
      },
    };
    const fsaSrc = new FsaResourceSource(rootHandle);
    expect(Array.from(await fsaSrc.readRange('SCRIPT.PAK', 2, 2))).toEqual([30, 40]);
  });

  it('APK updater support resolves endpoints, picks wa2port-*-release.apk, compares semver, and parses SHA256SUMS', async () => {
    expect(isNewerVersion('1.4.23', 'v2.0.0')).toBe(true);
    expect(isNewerVersion('2.0.0', 'v2.0.0-rc.1')).toBe(false);
    expect(isNewerVersion('2.0.0-rc.1', 'v2.0.0')).toBe(true);

    const proxy = resolveUpdateEndpoint('https://ghproxy.net/');
    expect(proxy.apiUrl).toBe('https://ghproxy.net/https://api.github.com/repos/codescv/wa2port/releases/latest');
    expect(proxy.downloadUrl('https://github.com/a/b.apk')).toBe('https://ghproxy.net/https://github.com/a/b.apk');

    const picked = pickApkAsset([
      { name: 'debug.apk', downloadUrl: 'https://x/1', sizeBytes: 1, contentType: '' },
      { name: 'app-release.apk', downloadUrl: 'https://x/2', sizeBytes: 2, contentType: '' },
      { name: 'wa2port-v2.0.0-release.apk', downloadUrl: 'https://x/3', sizeBytes: 3, contentType: '' },
    ]);
    expect(picked?.name).toBe('wa2port-v2.0.0-release.apk');

    const hash = 'a'.repeat(64);
    const sums = parseSha256Sums(`${hash}  dist/wa2port-v2.0.0-release.apk\n`);
    expect(sums.get('wa2port-v2.0.0-release.apk')).toBe(hash);

    const releaseJson = JSON.stringify({
      tag_name: 'v2.1.0',
      body: 'Notes',
      html_url: 'https://github.com/codescv/wa2port/releases/tag/v2.1.0',
      assets: [
        {
          name: 'wa2port-v2.1.0-release.apk',
          browser_download_url: 'https://github.com/codescv/wa2port/releases/download/v2.1.0/wa2port-v2.1.0-release.apk',
          size: 123456,
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url: 'https://github.com/codescv/wa2port/releases/download/v2.1.0/SHA256SUMS.txt',
          size: 128,
        },
      ],
    });
    expect(parseReleaseJson(releaseJson).apkAsset?.name).toBe('wa2port-v2.1.0-release.apk');

    const check = await checkLatestApkRelease(
      {
        async send(req) {
          const text = req.url.endsWith('SHA256SUMS.txt')
            ? `${hash}  wa2port-v2.1.0-release.apk\n`
            : releaseJson;
          return {
            status: 200,
            headers: {},
            bodyBytes: new TextEncoder().encode(text),
            bodyText: text,
          };
        },
      },
      '2.0.0',
    );
    expect(check.hasUpdate).toBe(true);
    expect(check.expectedSha256).toBe(hash);
  });

  it('Capacitor openBinaryRangeSource uses lazy ?start=&end= on Android, Range on iOS, and 200 streaming fallback on legacy Android', async () => {
    const payload = new Uint8Array(64);
    for (let i = 0; i < payload.length; i++) payload[i] = i;

    let readFileCalled = 0;
    const androidCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const androidPlatform = createCapacitorPlatformServices({
      platform: 'android',
      filesystem: {
        async readFile() {
          readFileCalled += 1;
          throw new Error('readFile must not be called when Range source succeeds');
        },
        async writeFile({ path }) { return { uri: `file:///data/user/0/com.wa2port.android/files/${path}` }; },
        async deleteFile() {},
        async rename() {},
        async mkdir() {},
        async readdir() { return { files: [] }; },
        async stat({ path }) {
          return {
            name: path.split('/').pop() ?? path,
            size: payload.length,
            ctime: 1000,
            mtime: 1000,
            type: 'file',
            uri: `file:///data/user/0/com.wa2port.android/files/${path}`,
          };
        },
        async getUri({ path }) {
          return { uri: `file:///data/user/0/com.wa2port.android/files/${path}` };
        },
      },
      convertFileSrc: (uri) =>
        `https://localhost/_capacitor_file_${uri.replace(/^file:\/\//, '')}`,
      fetchImpl: async (url, init) => {
        androidCalls.push({ url, init });
        const u = new URL(url);
        const s = Number(u.searchParams.get('start'));
        const e = Number(u.searchParams.get('end'));
        return new Response(payload.slice(s, e + 1), { status: 206 });
      },
    });

    const androidSrc = await androidPlatform.openBinaryRangeSource!('ai_pack/wa2-ai-pack-v1.wa2ai');
    expect(androidSrc).not.toBeNull();
    expect(androidSrc!.size).toBe(64);
    const slice = await androidSrc!.read(20, 8);
    expect(Array.from(slice)).toEqual([20, 21, 22, 23, 24, 25, 26, 27]);
    expect(readFileCalled).toBe(0);
    expect(androidCalls[1]!.url).toBe(
      'https://localhost/_capacitor_file_/data/user/0/com.wa2port.android/files/ai_pack/wa2-ai-pack-v1.wa2ai?start=20&end=27',
    );
    expect(androidCalls[1]!.init?.headers).toBeUndefined();

    // Legacy Android v2.0.0 shell fallback: HTTP 200 full stream still avoids Base64 readFile().
    let legacyReadFileCalled = 0;
    const legacyAndroid = createCapacitorPlatformServices({
      platform: 'android',
      filesystem: {
        async readFile() {
          legacyReadFileCalled += 1;
          throw new Error('Base64 readFile must not be called on 200 fallback');
        },
        async writeFile({ path }) { return { uri: `file:///data/user/0/com.wa2port.android/files/${path}` }; },
        async deleteFile() {},
        async rename() {},
        async mkdir() {},
        async readdir() { return { files: [] }; },
        async stat({ path }) {
          return {
            name: path.split('/').pop() ?? path,
            size: payload.length,
            ctime: 1000,
            mtime: 1000,
            type: 'file',
            uri: `file:///data/user/0/com.wa2port.android/files/${path}`,
          };
        },
        async getUri({ path }) {
          return { uri: `file:///data/user/0/com.wa2port.android/files/${path}` };
        },
      },
      convertFileSrc: (uri) =>
        `https://localhost/_capacitor_file_${uri.replace(/^file:\/\//, '')}`,
      fetchImpl: async () => new Response(payload, { status: 200 }),
    });
    const legacySrc = await legacyAndroid.openBinaryRangeSource!('ai_pack/wa2-ai-pack-v1.wa2ai');
    expect(legacySrc).not.toBeNull();
    expect(Array.from(await legacySrc!.read(10, 4))).toEqual([10, 11, 12, 13]);
    expect(legacyReadFileCalled).toBe(0);

    // iOS: encodes spaces in Application Support and sends Range: bytes= header.
    const iosCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const iosPlatform = createCapacitorPlatformServices({
      platform: 'ios',
      filesystem: {
        async readFile() {
          throw new Error('readFile must not be called on iOS Range');
        },
        async writeFile({ path }) { return { uri: `file:///var/mobile/Application Support/WA2Port/${path}` }; },
        async deleteFile() {},
        async rename() {},
        async mkdir() {},
        async readdir() { return { files: [] }; },
        async stat({ path }) {
          return {
            name: path.split('/').pop() ?? path,
            size: payload.length,
            ctime: 1000,
            mtime: 1000,
            type: 'file',
            uri: `file:///var/mobile/Application Support/WA2Port/${path}`,
          };
        },
        async getUri({ path }) {
          return { uri: `file:///var/mobile/Application Support/WA2Port/${path}` };
        },
      },
      convertFileSrc: (uri) =>
        `capacitor://localhost/_capacitor_file_${uri.replace(/^file:\/\//, '')}`,
      fetchImpl: async (url, init) => {
        iosCalls.push({ url, init });
        const range = (init?.headers as Record<string, string>)?.Range ?? '';
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        expect(m).not.toBeNull();
        return new Response(payload.slice(Number(m![1]), Number(m![2]) + 1), { status: 206 });
      },
    });
    const iosSrc = await iosPlatform.openBinaryRangeSource!('ai_pack/wa2-ai-pack-v1.wa2ai');
    expect(iosSrc).not.toBeNull();
    expect(Array.from(await iosSrc!.read(32, 4))).toEqual([32, 33, 34, 35]);
    expect(iosCalls[1]!.url).toBe(
      'capacitor://localhost/_capacitor_file_/var/mobile/Application%20Support/WA2Port/ai_pack/wa2-ai-pack-v1.wa2ai',
    );
    expect((iosCalls[1]!.init?.headers as Record<string, string>).Range).toBe('bytes=32-35');
  });

  it('OpfsAtomicStorage.openBinaryRangeSource reads byte slices lazily', async () => {
    const fakeRoot = createFakeOpfsDir();
    const opfs = new OpfsAtomicStorage(async () => fakeRoot);
    await opfs.writeBinaryAtomic('ai_pack/wa2-ai-pack-v1.wa2ai', new Uint8Array([5, 6, 7, 8, 9, 10]));
    const src = await opfs.openBinaryRangeSource('ai_pack/wa2-ai-pack-v1.wa2ai');
    expect(src).not.toBeNull();
    expect(src!.size).toBe(6);
    expect(Array.from(await src!.read(2, 3))).toEqual([7, 8, 9]);
  });
});
