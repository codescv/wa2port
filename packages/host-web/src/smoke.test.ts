import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  WEB_OFFLINE_AI_PACK_REL_PATH,
  WebAppStorage,
  createWebPlatformServices,
} from '@wa2port/platform';

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('@wa2port/host-web PWA invariants', () => {
  it('uses /wa2port/ base and shell-only SW that never caches PAKs or calls skipWaiting', () => {
    const manifest = JSON.parse(readFileSync(resolve(pkgDir, 'public/manifest.webmanifest'), 'utf8'));
    expect(manifest.start_url).toBe('/wa2port/');
    expect(manifest.scope).toBe('/wa2port/');

    const sw = readFileSync(resolve(pkgDir, 'public/sw.js'), 'utf8');
    expect(sw).toContain('pak|wa2ai');
    expect(sw).toContain('/_wa2_asset_/');
    expect(sw).toContain("req.headers.has('range')");
    expect(sw).not.toContain('self.skipWaiting(');
  });

  it('defaults VITE_WA2_WEB_CLIENT_ID to empty string and supports local .wa2ai import & FileList mount', async () => {
    const web = createWebPlatformServices({
      storage: new WebAppStorage({ disableOpfs: true }),
    });
    expect(web.capabilities.platform).toBe('web');
    expect(web.capabilities.defaultGoogleClientId).toBe('');
    expect(web.capabilities.supportsNativeOta).toBe(false);
    expect(web.capabilities.supportsApkUpdate).toBe(false);

    const packFile = new File([new Uint8Array([1, 2, 3, 4])], 'wa2-ai-pack-v1.wa2ai');
    const imported = await web.importLocalAiPack(packFile);
    expect(imported.size).toBe(4);
    expect(imported.sha256).toHaveLength(64);
    const stored = await web.readBinaryFile(WEB_OFFLINE_AI_PACK_REL_PATH);
    expect(Array.from(stored ?? [])).toEqual([1, 2, 3, 4]);

    const pak = new File([new Uint8Array([0x4b, 0x43, 0x41, 0x50])], 'script.pak');
    Object.defineProperty(pak, 'webkitRelativePath', { value: 'WA2/script.pak' });
    const src = web.mountFileListFolder([pak]);
    expect(src.kind).toBe('web-filelist');
    expect(Array.from(await src.readRange('script.pak', 0, 4))).toEqual([0x4b, 0x43, 0x41, 0x50]);
  });
});
