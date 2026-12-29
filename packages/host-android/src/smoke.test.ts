import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOST_ANDROID_APP_ID } from './index.js';

const EXPECTED_WA2_NATIVE_METHODS = [
  'importGameFolder',
  'getResourceRoot',
  'listResources',
  'setKeepAwake',
  'setOrientation',
  'setImmersive',
  'authSession',
  'secureGet',
  'secureSet',
  'secureRemove',
  'legacyExport',
  'markLegacyMigrated',
  'httpRequest',
  'downloadFile',
  'cancelDownload',
];

describe('@wa2port/host-android config & plugin parity', () => {
  it('matches WA2Port appId, SPKI, OAuth scheme, and disabled CapacitorHttp', () => {
    expect(HOST_ANDROID_APP_ID).toBe('com.wa2port.android');
    const ota = JSON.parse(readFileSync(resolve(import.meta.dirname, '../ota-config.json'), 'utf8'));
    expect(ota.appId).toBe('com.wa2port.android');
    expect(ota.manifestUrl).toBe(
      'https://github.com/codescv/wa2port/releases/download/ota-latest/ota-manifest.json',
    );
    expect(ota.publicKeySpkiBase64).toBe(
      'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE5AM9gsz5yQJJhCYNXrglKKusZ/6puH+Kz+h02u4Ir6N/9SZWzjWLcDLIbQWaZvimVNYvHmCdS+SjgMfyJBemtw==',
    );
    const webMain = readFileSync(resolve(import.meta.dirname, '../web/main.tsx'), 'utf8');
    expect(webMain).not.toContain('serviceWorker');

    const manifest = readFileSync(
      resolve(import.meta.dirname, '../android/app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    expect(manifest).toContain(
      'com.googleusercontent.apps.304560912778-cnl01d27bu8jrunpdf5rjfuj3blh9v9a',
    );
  });

  it('exposes the exact 15-method Wa2Native plugin surface and nothing else', () => {
    const javaSrc = readFileSync(
      resolve(
        import.meta.dirname,
        '../android/app/src/main/java/com/wa2port/android/Wa2NativePlugin.java',
      ),
      'utf8',
    );
    const methods = [...javaSrc.matchAll(/@PluginMethod\s+public\s+void\s+(\w+)\s*\(/g)].map(
      (m) => m[1],
    );
    expect(methods).toEqual(EXPECTED_WA2_NATIVE_METHODS);
  });
});
