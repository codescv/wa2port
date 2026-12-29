import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { AmpLut } from './amp-lut.js';
import { BmpDecoder } from './bmp-decoder.js';
import { TgaDecoder } from './tga-decoder.js';
import { Wa2Image } from './wa2-image.js';
import { TestAssets } from '../__tests__/test-assets.js';

describe('image (synthetic)', () => {
  it('premultiply keeps alpha and scales colour', () => {
    expect(Wa2Image.premultiply(0x02ffffff)).toBe(0x02020202); // α=2 white → near-transparent
    expect(Wa2Image.premultiply(0x00ffffff)).toBe(0);
    const p = Wa2Image.premultiply(0x80ff0000 | 0);
    expect(p >>> 24).toBe(0x80);
    expect((p >>> 16) & 0xff).toBe(0x80);
    expect(Wa2Image.unpremultiply(Wa2Image.premultiply(0xffabcdef | 0))).toBe(0xffabcdef | 0);
  });

  it('decodes bpp=0 32-bit TGA by payload size and premultiplies', () => {
    const w = 2;
    const h = 1;
    const data = new Uint8Array(18 + w * h * 4);
    data[2] = 2;
    data[12] = w;
    data[14] = h;
    data[16] = 0; // char.pak quirk
    data[17] = 0x20; // top-down
    data.set([0x10, 0x20, 0x30, 0xff, 0xff, 0xff, 0xff, 0x02], 18);
    const img = TgaDecoder.decode(data);
    expect(img.hasAlpha && img.premultiplied).toBe(true);
    expect(img.get(0, 0)).toBe(0xff302010 | 0);
    expect(img.alphaAt(1, 0)).toBe(2);
    const straight = TgaDecoder.decode(data, false);
    expect(straight.get(1, 0) >>> 0).toBe(0x02ffffff);
  });

  it('decodes RLE TGA and bottom-up orientation', () => {
    const data = new Uint8Array([0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 0, 0x83, 1, 2, 3]);
    const img = TgaDecoder.decode(data);
    expect(img.width).toBe(2);
    expect(img.get(0, 0)).toBe(0xff030201 | 0);
    expect(img.get(1, 1)).toBe(0xff030201 | 0);
  });

  it('decodes 8-bpp BMP masks (bottom-up) to grey levels', () => {
    const w = 4;
    const h = 2;
    const stride = 4;
    const pal = 256 * 4;
    const off = 14 + 40 + pal;
    const data = new Uint8Array(off + stride * h);
    const dv = new DataView(data.buffer);
    data[0] = 0x42;
    data[1] = 0x4d;
    dv.setInt32(10, off, true);
    dv.setInt32(14, 40, true);
    dv.setInt32(18, w, true);
    dv.setInt32(22, h, true);
    dv.setUint16(28, 8, true);
    for (let g = 0; g < 256; g++) data.set([g, g, g, 0], 54 + g * 4);
    data.set([0, 64, 128, 255], off); // bottom row
    data.set([1, 2, 3, 4], off + stride); // top row
    const m = BmpDecoder.maskLevels(data);
    expect(m.level(0, 0)).toBe(1);
    expect(m.level(3, 1)).toBe(255);
  });

  it('AMP LUT layouts: 256 master, 768 RGB, 1280 master-after-channel', () => {
    const nega = AmpLut.parse('nega.AMP', Uint8Array.from({ length: 256 }, (_, i) => 255 - i));
    expect(nega.apply(0xffff0000 | 0)).toBe(0xff00ffff | 0);
    expect(nega.apply(0x00123456)).toBe(0x00123456);
    const five = new Uint8Array(1280);
    for (let i = 0; i < 256; i++) {
      five[i] = Math.min(255, i * 2); // master
      five[256 + i] = Math.trunc(i / 2); // R
      five[512 + i] = i; // G
      five[768 + i] = 255 - i; // B
    }
    const lut = AmpLut.parse('sepia.AMP', five);
    expect(lut.tables.length).toBe(5);
    expect(lut.red[200]).toBe(200);
    expect(lut.blue[0]).toBe(255);
    expect(lut.toRgbaStrip().length).toBe(1024);
    expect(AmpLut.timeModeDefault(2)).toBe('night.AMP');
    expect(() => AmpLut.parse('bad', new Uint8Array(100))).toThrow();
  });
});

describe.skipIf(!TestAssets.available)('image (real WA2 install)', () => {
  it('bpp0 char sprites decode as premultiplied 32-bit', async () => {
    const assets = await TestAssets.require();
    const char = assets.kcap('char')!;
    let bpp0 = 0;
    let checked = 0;
    for (const e of char.files.filter((f) => f.name.toLowerCase().endsWith('.tga')).slice(0, 400)) {
      const head = await char.readHead(e, 18);
      if (head[16] !== 0) continue;
      bpp0++;
      if (checked >= 12) continue;
      const img = TgaDecoder.decode(await char.read(e));
      checked++;
      expect(img.hasAlpha && img.premultiplied).toBe(true);
      expect(img.width >= 100 && img.width <= 1280 && img.height >= 300 && img.height <= 720).toBe(true);
      const c = img.get(0, 0);
      const a = c >>> 24;
      expect(a).toBeLessThanOrEqual(8);
      expect(((c >>> 16) & 0xff) <= a && (c & 0xff) <= a).toBe(true);
      expect(img.alphaAt(Math.trunc(img.width / 2), Math.trunc(img.height / 2))).toBeGreaterThan(200);
    }
    expect(bpp0).toBeGreaterThan(100);
  });

  it('kaz027100 alpha-2 background premultiplies to near-zero', async () => {
    const assets = await TestAssets.require();
    const data = await assets.read('char', 'kaz027100.tga');
    if (!data) return;
    const img = TgaDecoder.decode(data);
    expect(TgaDecoder.decode(data, false).alphaAt(0, 0)).toBe(2);
    const c = img.get(0, 0);
    expect(((c >>> 16) & 0xff) <= 2 && ((c >>> 8) & 0xff) <= 2 && (c & 0xff) <= 2).toBe(true);
  });

  it('backgrounds masks luts and font atlases decode', async () => {
    const assets = await TestAssets.require();
    const bg = TgaDecoder.decode((await assets.read('bak', 'b100400.tga'))!);
    expect([bg.width, bg.height]).toEqual([1280, 720]);
    const mask = BmpDecoder.maskLevels((await assets.read('grp', 'f0003.bmp'))!);
    expect([mask.width, mask.height]).toEqual([1280, 720]);
    const levels = new Set<number>();
    for (let y = 0; y < 720; y += 37) for (let x = 0; x < 1280; x += 41) levels.add(mask.level(x, y));
    expect(levels.size).toBeGreaterThan(8);
    expect(TgaDecoder.decode((await assets.read('grp', 'v100400.tga'))!).width).toBeGreaterThanOrEqual(1280);
    expect(AmpLut.parse('sepia.AMP', (await assets.read('grp', 'sepia.AMP'))!).tables.length).toBe(5);
    const nega = AmpLut.parse('nega.AMP', (await assets.read('grp', 'nega.AMP'))!);
    expect(nega.apply(0xffff0000 | 0)).toBe(0xff00ffff | 0);
    for (const [pak, name] of [['fon', '本体80.tga'], ['fon', '袋影80.tga'], ['fnt', '本体80.tga']] as const) {
      const atlas = TgaDecoder.decodeIndexed((await assets.read(pak, name))!);
      expect([atlas.width, atlas.height]).toEqual([3200, 3840]);
    }
  });

  it('loose grp override wins over grp pak', async () => {
    const assets = await TestAssets.require();
    const dir = assets.looseDir('grp').get('sys_00011.tga');
    if (!dir) return;
    const loose = new Uint8Array(fs.readFileSync(path.join(TestAssets.root, dir.relPath)));
    expect(Buffer.from((await assets.read('grp', 'sys_00011.tga'))!).equals(Buffer.from(loose))).toBe(true);
  });
});
