import { beforeAll, describe, expect, it } from 'vitest';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import { HeadlessRunner } from '../engine/headless-runner.js';
import { GFLAG_COUNT, SystemData } from '../engine/save-data.js';
import { Wa2Engine } from '../engine/wa2-engine.js';
import { ScenarioStore } from '../script/scenario-store.js';
import { BgmGallery, bgmPageLabel } from './bgm-gallery.js';
import { SceneReplayGallery, replayCategoryLabel } from './scene-replay.js';
import { Wa2I18n, stringsForLanguage } from '../i18n/strings.js';
import { TestAssets } from '../__tests__/test-assets.js';

describe('BGM gallery & scene replay (catalog)', () => {
  it('SystemData gflags supports 1024 entries and persists BGM and replay flags', () => {
    const sys = new SystemData();
    expect(sys.gflags.length).toBe(GFLAG_COUNT);
    for (const i of [80, 104, 322, 900]) sys.gflags[i] = 1;
    const restored = new SystemData();
    restored.loadJson(sys.toJson());
    for (const i of [80, 104, 322, 900]) expect(restored.gflags[i]).toBe(1);
  });

  it('legacy bgmFlags sync into gflags[100 + id] on load', () => {
    const s = new SystemData();
    s.loadJson('{"gflags":[],"read":{},"cgFlags":[],"bgmFlags":[4,63,250]}');
    expect(s.gflags[104]).toBe(1);
    expect(s.gflags[163]).toBe(1);
    expect(s.bgmFlags.has(250)).toBe(true);
  });

  it('catalog shape, unlock rules and localized labels', () => {
    const tracks = BgmGallery.tracks;
    expect(tracks.length).toBe(63);
    expect(BgmGallery.filter('PAGE_1').length).toBe(31);
    expect(BgmGallery.filter('PAGE_2').length).toBe(32);
    expect(tracks.map((t) => t.slotNumber)).toEqual(Array.from({ length: 63 }, (_, i) => i + 1));
    const sys = new SystemData();
    for (const t of tracks) expect(t.isUnlocked(sys)).toBe(false);
    const slot25 = tracks[24]!;
    expect(slot25.bgmId).toBe(21);
    expect(slot25.effectiveBgmId(sys)).toBe(21);
    sys.gflags[135] = 1;
    expect(slot25.isUnlocked(sys)).toBe(true);
    expect(slot25.effectiveBgmId(sys)).toBe(35);
    expect(slot25.badgeLabel(sys)).toBe('BGM_035');
    const slot31 = tracks[30]!;
    expect(slot31.bgmId).toBe(34);
    expect(slot31.isUnlocked(sys)).toBe(false);
    sys.gflags[104] = 1;
    expect(slot31.isUnlocked(sys)).toBe(false);
    sys.gflags[163] = 1;
    expect(slot31.isUnlocked(sys)).toBe(true);
    BgmGallery.applyAutoUnlocks(sys);
    expect(sys.gflags[134]).toBe(1);
    expect(bgmPageLabel('PAGE_1', stringsForLanguage('EN'))).toBe(stringsForLanguage('EN').bgmPage1Label);
    const entries = SceneReplayGallery.entries;
    expect(entries.length).toBe(24);
    expect(SceneReplayGallery.filter('IC').length).toBe(1);
    expect(SceneReplayGallery.filter('CC').length).toBe(13);
    expect(SceneReplayGallery.filter('CODA').length).toBe(10);
    expect(SceneReplayGallery.bySlot(1)!.thumbFile).toBe('tv101700.tga');
    expect(SceneReplayGallery.bySlot(1)!.cgFile).toBe('v101700.tga');
    expect(SceneReplayGallery.bySlot(25)).toBeNull();
    expect(replayCategoryLabel('CODA', Wa2I18n.s)).toBe(Wa2I18n.s.replayCategoryCoda);
  });
});

describe.skipIf(!TestAssets.available)('BGM gallery & scene replay (real WA2 install)', () => {
  let assets: Wa2Assets;
  let store: ScenarioStore;
  beforeAll(async () => {
    assets = await TestAssets.require();
    store = new ScenarioStore(assets);
  });

  it('all 63 BGM gallery tracks resolve in BGM archives', () => {
    const sys = new SystemData();
    let introLoop = 0;
    let single = 0;
    for (const t of BgmGallery.tracks) {
      const ev = BgmGallery.resolvePlayEvent(assets, t, sys);
      expect(ev).not.toBeNull();
      if (ev && ev.kind === 'PlayBgm') {
        if (ev.intro !== null) introLoop++;
        else single++;
      }
    }
    expect(introLoop > 30 && single > 15).toBe(true);
    sys.gflags[135] = 1;
    const ev35 = BgmGallery.resolvePlayEvent(assets, BgmGallery.tracks[24]!, sys);
    expect(ev35 && ev35.kind === 'PlayBgm' ? ev35.loop : null).toBe('BGM_035.OGG');
  });

  it('all 24 Scene Replay slots have thumbnails and run through 9999 bnr dispatcher', () => {
    const sys = new SystemData();
    for (const entry of SceneReplayGallery.entries) {
      expect(entry.isUnlocked(sys)).toBe(false);
      expect(assets.exists('grp', entry.thumbFile)).toBe(true);
      expect(assets.exists('grp', entry.cgFile)).toBe(true);
      expect(entry.resolveThumbnail(assets)).toBe(entry.thumbFile);
    }
    for (const entry of SceneReplayGallery.entries) {
      const e = new Wa2Engine(assets, { store });
      expect(e.startReplay(entry.slotNumber, entry.scriptName)).toBe(true);
      expect(e.replayMode).toBe(entry.slotNumber);
      const r = new HeadlessRunner(e);
      r.run(25);
      expect([...r.scenesVisited].some((s) => s.toLowerCase() === entry.scriptName.toLowerCase())).toBe(true);
      expect(r.trace.length).toBeGreaterThan(0);
    }
    for (const slot of [1, 3]) {
      const entry = SceneReplayGallery.bySlot(slot)!;
      const e = new Wa2Engine(assets, { store });
      expect(e.startReplay(slot, entry.scriptName)).toBe(true);
      const r = new HeadlessRunner(e);
      r.run(2147483647, 200_000);
      expect(r.trace.length).toBeGreaterThan(20);
      expect(e.isEnded).toBe(true);
    }
  }, 60_000);
});
