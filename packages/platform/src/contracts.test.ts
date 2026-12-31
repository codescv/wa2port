import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS_V2,
  WA2_APP_VERSION,
  WA2_BUILD_NUMBER,
  createMockPlatformServices,
} from './index.js';

describe('@wa2port/platform contracts', () => {
  it('matches package.json version, build number >= 200, and Android Settings.kt defaults verbatim', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'),
    ) as { version: string };
    expect(WA2_APP_VERSION).toBe(pkg.version);
    expect(WA2_BUILD_NUMBER).toBeGreaterThanOrEqual(200);
    expect(DEFAULT_SETTINGS_V2.textSpeed).toBe(45);
    expect(DEFAULT_SETTINGS_V2.autoDelayMs).toBe(1500);
    expect(DEFAULT_SETTINGS_V2.bgmVolume).toBe(70);
    expect(DEFAULT_SETTINGS_V2.seVolume).toBe(80);
    expect(DEFAULT_SETTINGS_V2.voiceVolume).toBe(100);
    expect(DEFAULT_SETTINGS_V2.lang).toBe('BOTH');
    expect(DEFAULT_SETTINGS_V2.furiganaMode).toBe('ALL');
    expect(DEFAULT_SETTINGS_V2.windowOpacity).toBe(70);
    expect(DEFAULT_SETTINGS_V2.textScale).toBe(100);
    expect(DEFAULT_SETTINGS_V2.orientation).toBe('PORTRAIT');
    expect(DEFAULT_SETTINGS_V2.cloudSyncAutoEnabled).toBe(true);
    expect(DEFAULT_SETTINGS_V2.ai.vertexProject).toBe('');
  });

  it('supports mock file and secure KV storage', async () => {
    const plat = createMockPlatformServices();
    await plat.writeTextFileAtomic('settings.json', '{"ok":true}');
    expect(await plat.readTextFile('settings.json')).toBe('{"ok":true}');
    await plat.secureSet('k', 'secret');
    expect(await plat.secureGet('k')).toBe('secret');
    await plat.secureRemove('k');
    expect(await plat.secureGet('k')).toBeNull();
  });
});
