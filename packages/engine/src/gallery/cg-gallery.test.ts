import { beforeAll, describe, expect, it } from 'vitest';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import { SystemData } from '../engine/save-data.js';
import { CgGallery, HIDDEN_FILES, cgCategoryFromStem } from './cg-gallery.js';
import { TestAssets } from '../__tests__/test-assets.js';

describe('CG gallery (synthetic)', () => {
  it('unlock matching accepts stems, files and legacy flag shapes', () => {
    const sys = new SystemData();
    expect(CgGallery.isUnlocked('v100100', sys)).toBe(false);
    sys.cgFlags.add('v100100');
    expect(CgGallery.isUnlocked('V100100.TGA', sys)).toBe(true);
    expect(CgGallery.isUnlocked('v100101.tga', sys)).toBe(false);
    expect(CgGallery.isUnlocked('v10010', sys)).toBe(true);
    sys.cgFlags.add('cg:20030');
    expect(CgGallery.isUnlocked('v200301', sys)).toBe(true);
    expect(cgCategoryFromStem('100100')).toBe('IC');
    expect(cgCategoryFromStem('300100')).toBe('CC');
    expect(cgCategoryFromStem('900100')).toBe('OTHER');
  });

  it('stem fallback groups variants and hides unreferenced CGs', () => {
    const g = CgGallery.fromStemFallback(
      new Map([
        ['v100100.tga', 'grp.pak'],
        ['v100101.tga', 'grp.pak'],
        ['h100100.tga', 'grp.pak'],
        ['v101301.tga', 'grp.pak'],
      ]),
    );
    expect(g.groups.map((x) => x.id)).toEqual(['v10010', 'h10010']);
    expect(g.groups[0]!.variations).toEqual(['v100100.tga', 'v100101.tga']);
    expect(g.archiveOf('V100101')).toBe('grp.pak');
    expect(g.variationArchives.has('v101301.tga')).toBe(false);
  });
});

describe.skipIf(!TestAssets.available)('CG gallery (real WA2 install)', () => {
  let assets: Wa2Assets;
  beforeAll(async () => {
    assets = await TestAssets.require();
  });

  it('indexes 149 cards and 272 variants from exe card table excluding layer parts and hidden CGs', () => {
    const gallery = CgGallery.fromAssets(assets);
    const byCat = new Map<string, number>();
    for (const g of gallery.groups) byCat.set(g.category, (byCat.get(g.category) ?? 0) + 1);
    expect(gallery.groups.length).toBe(149);
    expect(byCat.get('IC') ?? 0).toBe(27);
    expect(byCat.get('CC') ?? 0).toBe(122);
    expect(gallery.groups.reduce((a, g) => a + g.variations.length, 0)).toBe(272);
    for (const group of gallery.groups) {
      expect(group.variations.length).toBeGreaterThan(0);
      for (const v of group.variations) {
        expect(/_bg|_chr|_eff/i.test(v)).toBe(false);
        expect(HIDDEN_FILES.has(v)).toBe(false);
        expect(gallery.archiveOf(v)).not.toBeNull();
        expect(assets.exists('grp', v)).toBe(true);
      }
    }
    for (const hidden of HIDDEN_FILES) expect(gallery.variationArchives.has(hidden)).toBe(false);
    const fallback = CgGallery.fromAssets(assets, null);
    expect(fallback.groups.length).toBeGreaterThanOrEqual(100);
    for (const hidden of HIDDEN_FILES) expect(fallback.variationArchives.has(hidden)).toBe(false);
  });

  it('unlock state checks per-variant cgFlags and unlocks card when any variant is seen', () => {
    const gallery = CgGallery.fromAssets(assets);
    const multi = gallery.groups.find((g) => g.variations.length >= 2)!;
    const sys = new SystemData();
    expect(multi.isUnlocked(sys)).toBe(false);
    expect(CgGallery.isUnlocked(multi.variations[0]!, sys)).toBe(false);
    expect(CgGallery.isUnlocked(multi.variations[1]!, sys)).toBe(false);
    sys.cgFlags.add(multi.variations[1]!.replace(/\.tga$/, ''));
    expect(multi.isUnlocked(sys)).toBe(true);
    expect(CgGallery.isUnlocked(multi.variations[0]!, sys)).toBe(false);
    expect(CgGallery.isUnlocked(multi.variations[1]!, sys)).toBe(true);
    expect(multi.coverFor(sys, false)).toBe(multi.variations[1]);
    expect(multi.coverFor(sys, true)).toBe(multi.variations[0]);
  });
});
