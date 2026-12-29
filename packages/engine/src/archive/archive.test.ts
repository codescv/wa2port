import { describe, expect, it } from 'vitest';
import { OkumuraLzss } from './okumura-lzss.js';
import { KcapArchive } from './kcap-archive.js';
import { LacArchive } from './lac-archive.js';
import { Wa2Assets } from './wa2-assets.js';
import { MemoryResourceSource } from './resource-source.js';
import { TestAssets } from '../__tests__/test-assets.js';

/** Builds a tiny KCAP archive (uncompressed + LZSS-literal entries) for synthetic tests. */
function buildKcap(files: Array<{ name: string; data: Uint8Array; compress?: boolean }>): Uint8Array {
  const header = 16 + files.length * 44;
  const payloads = files.map((f) => {
    if (!f.compress) return f.data;
    // LZSS literal-only stream: 0xFF flag byte per 8 literals.
    const body: number[] = [];
    for (let i = 0; i < f.data.length; i += 8) {
      body.push(0xff);
      for (let k = i; k < Math.min(i + 8, f.data.length); k++) body.push(f.data[k]!);
    }
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setInt32(0, body.length - 8, true); // deliberately wrong csize (CK-GAL quirk)
    dv.setInt32(4, f.data.length, true);
    out.set(body, 8);
    return out;
  });
  const total = header + payloads.reduce((a, p) => a + p.length, 0);
  const buf = new Uint8Array(total);
  const dv = new DataView(buf.buffer);
  buf.set([0x4b, 0x43, 0x41, 0x50]);
  dv.setInt32(12, files.length, true);
  let off = header;
  files.forEach((f, i) => {
    const o = 16 + i * 44;
    dv.setInt32(o, f.compress ? 1 : 0, true);
    for (let k = 0; k < f.name.length; k++) buf[o + 4 + k] = f.name.charCodeAt(k);
    dv.setUint32(o + 36, off, true);
    dv.setInt32(o + 40, payloads[i]!.length, true);
    buf.set(payloads[i]!, off);
    off += payloads[i]!.length;
  });
  return buf;
}

function buildLac(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const header = 8 + files.length * 40;
  const total = header + files.reduce((a, f) => a + f.data.length, 0);
  const buf = new Uint8Array(total);
  const dv = new DataView(buf.buffer);
  buf.set([0x4c, 0x41, 0x43, 0]);
  dv.setInt32(4, files.length, true);
  let off = header;
  files.forEach((f, i) => {
    const o = 8 + i * 40;
    for (let k = 0; k < f.name.length; k++) buf[o + k] = f.name.charCodeAt(k) ^ 0xff;
    dv.setInt32(o + 32, f.data.length, true);
    dv.setUint32(o + 36, off, true);
    buf.set(f.data, off);
    off += f.data.length;
  });
  return buf;
}

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('archive (synthetic)', () => {
  it('lzss decodes literals and back references', () => {
    // flags 0b11111110 → item0 = backref, items 1..7 literals; ring is zero-filled.
    const src = Uint8Array.of(0xfe, 0xee, 0xf0, 0x61, 0x62);
    expect(Array.from(OkumuraLzss.decompress(src, 0, src.length, 5))).toEqual([0, 0, 0, 0x61, 0x62]);
  });

  it('kcap reads stored and lzss entries, ignoring csize', async () => {
    const kcap = KcapArchive.fromBytes('script.pak', buildKcap([
      { name: 'a.txt', data: ascii('hello') },
      { name: 'B.BNR', data: ascii('compressed,1002,'), compress: true },
    ]));
    expect(kcap.files.map((e) => e.name)).toEqual(['a.txt', 'B.BNR']);
    expect(new TextDecoder().decode(kcap.readSync(kcap.find('b.bnr')!))).toBe('compressed,1002,');
    expect(new TextDecoder().decode(await kcap.read(kcap.find('A.TXT')!))).toBe('hello');
  });

  it('lac names are xor-decoded and payload slices exposed', async () => {
    const lac = LacArchive.fromBytes('SE.PAK', buildLac([{ name: 'SE_0000.WAV', data: ascii('RIFF....') }]));
    expect(lac.entries[0]!.name).toBe('SE_0000.WAV');
    expect(new TextDecoder().decode((await lac.readByName('se_0000.wav'))!.subarray(0, 4))).toBe('RIFF');
  });

  it('AssetIndex resolves loose → patch → pak → IC/pak synchronously', async () => {
    const src = new MemoryResourceSource({
      'script.pak': buildKcap([{ name: '1001.txt', data: ascii('x') }]),
      'grp.pak': buildKcap([{ name: 'v100100.tga', data: ascii('pak') }]),
      'IC/grp.pak': buildKcap([{ name: 'v100200.tga', data: ascii('ic') }]),
      'IC/VOICE.PAK': buildLac([{ name: '1002_0000_10.OGG', data: ascii('OggS') }]),
      'grp/v100100.tga': ascii('loose'),
      'mv0000.pak': Uint8Array.of(0x30, 0x26, 0xb2, 0x75),
    });
    const assets = await Wa2Assets.open(src);
    expect(assets.isValid).toBe(true);
    expect(assets.exists('grp', 'V100100.TGA')).toBe(true);
    expect(assets.exists('grp', 'v100200.tga')).toBe(true);
    expect(assets.exists('grp', 'nope.tga')).toBe(false);
    expect(new TextDecoder().decode((await assets.read('grp', 'v100100.tga'))!)).toBe('loose');
    expect(new TextDecoder().decode((await assets.read('grp', 'v100200.tga'))!)).toBe('ic');
    const v = assets.audio('VOICE', '1002_0000_10.OGG')!;
    expect(v.relPath).toBe('IC/VOICE.PAK');
    expect(new TextDecoder().decode((await assets.readAudio('VOICE', '1002_0000_10.ogg'))!)).toBe('OggS');
    expect(assets.movie('mv000', 0)).toEqual({ relPath: 'mv0000.pak', size: 4 });
    expect(assets.readSync('script', '1001.txt')).toBeInstanceOf(Uint8Array);
    expect(assets.readSync('grp', 'v100100.tga')).toBeUndefined();
  });
});

describe.skipIf(!TestAssets.available)('archive (real WA2 install)', () => {
  it('all 47 install archives open and parse', async () => {
    const assets = await TestAssets.require();
    const paks = assets.allPakFiles();
    let kcap = 0;
    let lac = 0;
    let asf = 0;
    for (const f of paks) {
      const head = await assets.readRange(f.relPath, 0, 4);
      if (KcapArchive.isKcap(head)) {
        kcap++;
        const key = f.relPath.toLowerCase();
        const a = [...assets.index.kcaps.values()].find((k) => k.relPath.toLowerCase() === key)!;
        expect(a.files.length).toBeGreaterThan(0);
        for (const e of [a.files[0]!, a.files[a.files.length - 1]!]) {
          const data = await a.read(e);
          expect(data.length > 0 || e.size === 0).toBe(true);
        }
      } else if (LacArchive.isLac(head)) {
        lac++;
        const a = [...assets.index.lacs.values()].find((k) => k.relPath === f.relPath)!;
        expect(a.entries.length).toBeGreaterThan(0);
        const last = a.entries.reduce((m, e) => (e.offset > m.offset ? e : m));
        expect(last.offset + last.size).toBeLessThanOrEqual(f.size);
        const magic = new TextDecoder('latin1').decode((await a.read(a.entries[0]!)).subarray(0, 4));
        expect(['OggS', 'RIFF']).toContain(magic);
      } else {
        expect(Array.from(head)).toEqual([0x30, 0x26, 0xb2, 0x75]);
        asf++;
      }
    }
    expect(paks.length).toBeGreaterThanOrEqual(47);
    expect(lac).toBe(6);
    expect(kcap + lac + asf).toBe(paks.length);
  });

  it('ck-gal csize quirk is handled by decompressing to usize', async () => {
    const assets = await TestAssets.require();
    const cn = assets.kcap('ck-gal')!;
    const data = cn.readSync(cn.find('1001.txt')!);
    const tail = new TextDecoder('latin1').decode(data.subarray(data.length - 8));
    expect(tail).toContain('1002');
  });

  it('lac readers expose audio', async () => {
    const assets = await TestAssets.require();
    expect(assets.lac('BGM')!.entries.length).toBe(108);
    expect(assets.lac('SE')!.entries.length).toBe(1132);
    expect(assets.lac('VOICE')!.entries.length).toBe(38736);
    expect(assets.lac('VOICE', true)!.entries.length).toBe(7271);
    const v = assets.audio('VOICE', '1002_0000_10.OGG')!;
    expect(v.relPath.toLowerCase()).toBe('ic/voice.pak');
    expect(new TextDecoder('latin1').decode((await assets.readAudio('BGM', 'BGM_001_A.OGG'))!.subarray(0, 4))).toBe('OggS');
    expect(new TextDecoder('latin1').decode((await assets.readAudio('SE', 'SE_0000.WAV'))!.subarray(0, 4))).toBe('RIFF');
  });
});
