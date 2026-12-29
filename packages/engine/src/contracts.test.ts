import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AI_PROVIDER_CONFIG,
  ENGINE_CONTRACT_VERSION,
  MemoryResourceSource,
  emptyRichText,
} from './index.js';

describe('@wa2port/engine contracts', () => {
  it('exports stable contract version and secret-free AI defaults', () => {
    expect(ENGINE_CONTRACT_VERSION).toBe(1);
    expect(DEFAULT_AI_PROVIDER_CONFIG.providerType).toBe('gemini-api');
    expect(DEFAULT_AI_PROVIDER_CONFIG.vertexProject).toBe('');
    expect(emptyRichText().isEmpty).toBe(true);
  });

  it('supports listDir, stat, and readRange on MemoryResourceSource', async () => {
    const src = new MemoryResourceSource({
      'script.pak': new Uint8Array([0x4b, 0x43, 0x41, 0x50, 1, 2, 3, 4]),
      'IC/mv010.pak': new Uint8Array([9, 8, 7]),
    });
    const root = await src.listDir('');
    expect(root.map((e) => e.name)).toEqual(['IC', 'script.pak']);
    expect(await src.stat('script.pak')).toEqual({ size: 8 });
    expect(Array.from(await src.readRange('script.pak', 4, 3))).toEqual([1, 2, 3]);
    await src.close();
  });
});
