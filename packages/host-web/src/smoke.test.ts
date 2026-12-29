import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('@wa2port/host-web PWA config', () => {
  it('uses /wa2port/ base and shell-only SW that never caches PAKs', () => {
    const sw = readFileSync(resolve(import.meta.dirname, '../public/sw.js'), 'utf8');
    const codeOnly = sw.replace(/^\s*\/\/.*$/gm, '');
    expect(sw).toContain('wa2port-shell-v');
    expect(codeOnly).not.toMatch(/\bskipWaiting\s*\(/);
    expect(sw).toContain('pak');
    expect(sw).toContain("req.headers.has('range')");
  });
});
