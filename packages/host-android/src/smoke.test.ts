import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOST_ANDROID_APP_ID } from './index.js';

describe('@wa2port/host-android config', () => {
  it('matches WA2Port appId, SPKI, and disabled CapacitorHttp', () => {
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
  });
});
