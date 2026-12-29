import { describe, expect, it } from 'vitest';
import {
  CloudSyncSchema,
  LocksCodec,
  SaveConflictEvaluator,
  SavePreviewParser,
  SystemDataMerger,
  normalizeSyncStateJson,
  syncStateToJson,
  type LocksDocument,
  type SavePreviewMeta,
} from './cloud-sync-core.js';
import { Md5, md5Hex } from './md5.js';
import { SystemData, saveDataFromJson, saveDataToJson } from '../engine/save-data.js';
import { DEFAULT_STAGE, bmpLayer, calendarCard } from '../engine/stage-state.js';
import type { SaveData } from '../engine/types.js';
import { V } from '../script/value.js';
import { utf8Encode } from '../util/kt.js';

/** Port of `CloudSyncCoreTest.kt` + RFC 1321 MD5 vectors + iOS `sync_state` normalizer. */
const meta = (timestampMs: number, timestampReliable: boolean, scene: string): SavePreviewMeta => ({
  timestampMs,
  timestampReliable,
  scene,
  previewJp: '',
  previewCn: '',
  thumbnailBase64: null,
});

function floatBits(f: number): number {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, f);
  return dv.getUint32(0);
}

describe('CloudSyncCore', () => {
  it('schema accepts valid slots and rejects excluded files', () => {
    expect(CloudSyncSchema.slotForSaveFileName('auto.json')).toBe(-1);
    expect(CloudSyncSchema.slotForSaveFileName('quick.json')).toBe(0);
    expect(CloudSyncSchema.slotForSaveFileName('slot_01.json')).toBe(1);
    expect(CloudSyncSchema.slotForSaveFileName('slot_36.json')).toBe(36);
    expect(CloudSyncSchema.relativePathForSlot(7)).toBe('saves/slot_07.json');
    for (const n of ['undo.json', 'quick.prev.json', 'slot_00.json', 'slot_37.json', 'slot_01.lock', 'slot_01.json.tmp']) {
      expect(CloudSyncSchema.isSyncedSaveFileName(n), n).toBe(false);
    }
    expect(CloudSyncSchema.relativePathForSlot(-2)).toBeNull();
    expect(CloudSyncSchema.relativePathForSlot(37)).toBeNull();
  });

  it('SystemDataMerger performs lossless union and rejects unparseable JSON', () => {
    const local = new SystemData();
    local.gflags[80] = 1;
    local.gflags[200] = 2;
    local.read.markRead('1001', 0);
    local.read.markRead('1001', 5);
    local.read.markRead('1002', 12);
    local.cgFlags.add('EV_001');
    local.bgmFlags.add(4);
    const remote = new SystemData();
    remote.gflags[81] = 1;
    remote.gflags[200] = 5;
    remote.read.markRead('1001', 5);
    remote.read.markRead('1001', 10);
    remote.read.markRead('2001', 3);
    remote.cgFlags.add('EV_002');
    remote.bgmFlags.add(63);

    const mergedJson = SystemDataMerger.mergeJson(local.toJson(), remote.toJson());
    expect(mergedJson).not.toBeNull();
    const restored = new SystemData();
    restored.loadJson(mergedJson!);
    expect(restored.gflags[80]).toBe(1);
    expect(restored.gflags[81]).toBe(1);
    expect(restored.gflags[200]).toBe(5);
    expect(restored.gflags[104]).toBe(1);
    expect(restored.gflags[163]).toBe(1);
    expect(restored.read.isRead('1001', 0)).toBe(true);
    expect(restored.read.isRead('1001', 5)).toBe(true);
    expect(restored.read.isRead('1001', 10)).toBe(true);
    expect(restored.read.isRead('1002', 12)).toBe(true);
    expect(restored.read.isRead('2001', 3)).toBe(true);
    expect(restored.cgFlags).toEqual(new Set(['EV_001', 'EV_002']));
    expect(restored.bgmFlags).toEqual(new Set([4, 63]));

    expect(SystemDataMerger.mergeJson('{broken json', remote.toJson())).toBeNull();
    expect(SystemDataMerger.mergeJson(local.toJson(), '[1, 2, 3]')).toBeNull();
  });

  it('LocksCodec resolves by timestamp or union on tie', () => {
    const local: LocksDocument = { version: 1, updatedAtMs: 100_000, lockedSlots: [5, 1] };
    const remoteNewer: LocksDocument = { version: 1, updatedAtMs: 106_000, lockedSlots: [2] };
    const resolvedNewer = LocksCodec.resolveConflict(local, remoteNewer, 200_000);
    expect(resolvedNewer.lockedSlots).toEqual([2]);
    expect(resolvedNewer.updatedAtMs).toBe(106_000);
    const remoteTie: LocksDocument = { version: 1, updatedAtMs: 103_000, lockedSlots: [0, 2] };
    const resolvedUnion = LocksCodec.resolveConflict(local, remoteTie, 200_000);
    expect(resolvedUnion.lockedSlots).toEqual([0, 1, 2, 5]);
    expect(resolvedUnion.updatedAtMs).toBe(200_000);
  });

  it('LocksCodec encodes canonical JSON and decodes leniently', () => {
    const json = LocksCodec.encode({ version: 1, updatedAtMs: 5, lockedSlots: [3, 1, 3, 99] });
    const back = LocksCodec.decodeOrNull(json);
    expect(back).not.toBeNull();
    expect(back!.lockedSlots).toEqual([1, 3]);
    expect(LocksCodec.decodeOrNull('not json')).toBeNull();
  });

  it('SaveConflictEvaluator enforces tie guard, missing ts and lock protection', () => {
    const t1 = meta(100_000, true, '1001');
    const t2Newer = meta(105_000, true, '1002');
    const t2Tie = meta(104_999, true, '1002');
    const tMissing = meta(150_000, false, '1002');
    expect(SaveConflictEvaluator.evaluate(t1, t2Newer, false)).toEqual({ kind: 'AutoRemoteWins' });
    expect(SaveConflictEvaluator.evaluate(t2Newer, t1, false)).toEqual({ kind: 'AutoLocalWins' });
    expect(SaveConflictEvaluator.evaluate(t1, t2Newer, true)).toEqual({ kind: 'NeedsUserChoice', reason: 'LOCAL_LOCKED' });
    expect(SaveConflictEvaluator.evaluate(t2Newer, t1, true)).toEqual({ kind: 'AutoLocalWins' });
    expect(SaveConflictEvaluator.evaluate(t1, t2Tie, false)).toEqual({ kind: 'NeedsUserChoice', reason: 'TIMESTAMP_TIE' });
    expect(SaveConflictEvaluator.evaluate(t1, tMissing, false)).toEqual({
      kind: 'NeedsUserChoice',
      reason: 'MISSING_TIMESTAMP',
    });
  });

  it('SavePreviewParser marks missing or non-positive timestamp unreliable', () => {
    const valid = SavePreviewParser.parse(
      '{"version":1,"timestamp":1700000000000,"scene":"1005","previewJp":"雪だね","previewCn":"下雪了"}',
      1234,
    );
    expect(valid.timestampReliable).toBe(true);
    expect(valid.timestampMs).toBe(1700000000000);
    expect(valid.scene).toBe('1005');
    expect(valid.previewJp).toBe('雪だね');
    expect(valid.previewCn).toBe('下雪了');
    const missing = SavePreviewParser.parse('{"version":1,"scene":"1005"}', 5555);
    expect(missing.timestampReliable).toBe(false);
    expect(missing.timestampMs).toBe(5555);
    const zero = SavePreviewParser.parse('{"version":1,"timestamp":0,"scene":"1005"}', 7777);
    expect(zero.timestampReliable).toBe(false);
    expect(zero.timestampMs).toBe(7777);
  });

  it('SaveData.fromJson loads iOS golden fixture and preserves Android round trip', () => {
    const f15 = floatBits(1.5);
    const f25 = floatBits(2.5);
    const iosGoldenJson = `{
      "version": 1,
      "timestamp": 1732070000123,
      "scene": "1002",
      "previewJp": "雪が降ってきたね",
      "previewCn": "下雪了呢",
      "vm": {
        "script": "1002",
        "pc": 256,
        "callStack": [{"script": "1001", "returnPc": 64}],
        "switchStack": [42, 88],
        "globals": [
          {"k": "i", "v": 123},
          {"k": "f", "b": ${f15}},
          {"k": "t", "v": 9},
          {"k": "s", "s": "kazusa"},
          {"k": "g", "v": 4},
          {"k": "la", "v": 2},
          {"k": "lr", "v": 2, "e": 5}
        ],
        "locals": [
          {"a": 1, "e": 2, "v": {"k": "i", "v": 77}},
          {"a": 1, "e": 3, "v": {"k": "f", "b": ${f25}}}
        ],
        "ended": false
      },
      "stage": {
        "bg": "", "bgDir": "bak", "spriteLut": "", "cg": "", "sprites": [],
        "layers": [
          {"slot": 0, "image": "ef01.tga", "dir": "grp", "layer": 2, "visible": true, "alpha": 200,
           "x": 10, "y": 20, "zoom": 1.25, "params": [[1, 10], [2, 20]]}
        ],
        "lut": "", "spriteEffectLut": "", "chroma": 0, "timeMode": 1, "weather": -1, "tint": 8421504,
        "shake": 0, "serial": 7, "windowVisible": true, "novelMode": false, "flashSerial": 1,
        "calendar": {"year": 2007, "month": 11, "day": 12}
      },
      "audio": {"bgmTrack": 4, "bgmVolume": 220, "loops": [{"ch": 0, "name": "rain.ogg", "vol": 180}]},
      "voiceScene": 1002,
      "speakerToken": 3,
      "pendingChoices": [11, 12],
      "backlog": [],
      "thumbnail": "",
      "replayMode": 0
    }`;
    const loaded = saveDataFromJson(iosGoldenJson);
    expect(loaded.timestamp).toBe(1732070000123);
    expect(loaded.scene).toBe('1002');
    expect(loaded.previewJp).toBe('雪が降ってきたね');
    expect(loaded.previewCn).toBe('下雪了呢');
    expect(loaded.thumbnail).toBeNull();
    expect(loaded.vm.script).toBe('1002');
    expect(loaded.vm.pc).toBe(256);
    expect(loaded.vm.callStack).toEqual([{ script: '1001', returnPc: 64 }]);
    expect(loaded.vm.switchStack).toEqual([{ end: 42 }, { end: 88 }]);
    expect(loaded.vm.globals).toEqual([V.i(123), V.f(1.5), V.text(9), V.str('kazusa'), V.gref(4), V.larr(2), V.lref(2, 5)]);
    expect(loaded.vm.locals[1]?.[2]).toEqual(V.i(77));
    expect(loaded.vm.locals[1]?.[3]).toEqual(V.f(2.5));
    expect(loaded.vm.wait).toBeNull();
    expect(loaded.stage.bg).toBeNull();
    expect(loaded.stage.cg).toBeNull();
    expect(loaded.stage.spriteLut).toBeNull();
    expect(loaded.stage.lut).toBeNull();
    expect(loaded.stage.spriteEffectLut).toBeNull();
    expect(loaded.stage.weather).toBeNull();
    expect(loaded.stage.calendar).toEqual(calendarCard(2007, 11, 12));
    expect(loaded.stage.layers.length).toBe(1);
    expect({ ...loaded.stage.layers[0]!.params }).toEqual({ 1: 10, 2: 20 });
    expect(loaded.audio.bgmTrack).toBe(4);
    expect(loaded.audio.bgmVolume).toBe(220);
    expect(loaded.audio.loops[0]).toEqual({ first: 'rain.ogg', second: 180 });

    const iosEnded = iosGoldenJson.replace('"ended": false', '"ended": true');
    expect(saveDataFromJson(iosEnded).vm.wait).toEqual({ type: 'com.wa2port.core.script.WaitState.Ended' });

    const androidNative: SaveData = {
      version: 1,
      timestamp: 1732070099999,
      scene: '2001',
      previewJp: 'JP',
      previewCn: 'CN',
      vm: {
        script: '2001',
        pc: 12,
        callStack: [{ script: '2000', returnPc: 4 }],
        switchStack: [{ end: 99 }],
        globals: [V.i(7), V.f(3.25), V.text(5)],
        locals: { 2: { 0: V.str('setsuna') } },
        wait: { type: 'com.wa2port.core.script.WaitState.Ended' },
      },
      stage: { ...DEFAULT_STAGE, bg: 'B000100.tga', weather: 4, layers: [bmpLayer(1, 'a.tga', 'grp', 0, true, 255, 0, 0, 1, { 3: 30 })] },
      audio: { bgmTrack: 7, bgmVolume: 255, loops: { 1: { first: 'wind.ogg', second: 120 } } },
      message: null,
      voiceScene: -1,
      speakerToken: -1,
      pendingChoices: [],
      backlog: [],
      thumbnail: null,
    };
    const json = saveDataToJson(androidNative);
    const back = saveDataFromJson(json);
    expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(androidNative)));
    // Canonical wire format is a fixed point.
    expect(saveDataToJson(back)).toBe(json);
    expect(json).toContain('"type":"com.wa2port.core.script.WaitState.Ended"');
  });
});

describe('RFC 1321 MD5', () => {
  const vectors: Array<[string, string]> = [
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 'd174ab98d277d9f5a5611c2c9f419d9f'],
    ['12345678901234567890123456789012345678901234567890123456789012345678901234567890', '57edf4a22be3c955ac49da2e2107b67a'],
  ];
  it('matches the RFC 1321 appendix A.5 test suite', () => {
    for (const [input, hex] of vectors) expect(md5Hex(utf8Encode(input)), JSON.stringify(input)).toBe(hex);
  });
  it('incremental updates equal one-shot digest', () => {
    const data = utf8Encode('12345678901234567890123456789012345678901234567890123456789012345678901234567890');
    const m = new Md5();
    for (let i = 0; i < data.length; i += 7) m.update(data.subarray(i, i + 7));
    expect(m.hex()).toBe('57edf4a22be3c955ac49da2e2107b67a');
  });
});

describe('sync_state normalizer', () => {
  it('maps iOS files{} to Android entries{} and lower-cases MD5', () => {
    const ios = JSON.stringify({
      schemaVersion: 2,
      serverUrl: 'https://dav.example.com/remote.php',
      username: 'u',
      files: {
        'saves/slot_01.json': { baseMd5: 'ABCDEF0123456789ABCDEF0123456789', remoteFileId: 'id-1', remoteModifiedMs: 42 },
        'saves/bad.json': { remoteFileId: 'missing-md5' },
      },
    });
    const s = normalizeSyncStateJson(ios);
    expect(s).not.toBeNull();
    expect(s!.version).toBe(2);
    expect(Object.keys(s!.entries)).toEqual(['saves/slot_01.json']);
    expect(s!.entries['saves/slot_01.json']!.baseMd5).toBe('abcdef0123456789abcdef0123456789');
    expect(s!.entries['saves/slot_01.json']!.remoteModifiedMs).toBe(42);
    const android = syncStateToJson(s!);
    expect(android).toContain('"entries":{"saves/slot_01.json":');
    expect(android).not.toContain('"files"');
    // Android shape is a fixed point.
    expect(syncStateToJson(normalizeSyncStateJson(android)!)).toBe(android);
  });

  it('keeps Android entries verbatim and rejects garbage', () => {
    const android = JSON.stringify({ version: 1, entries: { 'saves/quick.json': { baseMd5: 'ABC', remoteFileId: 'x' } } });
    expect(normalizeSyncStateJson(android)!.entries['saves/quick.json']!.baseMd5).toBe('ABC');
    expect(normalizeSyncStateJson('nope')).toBeNull();
    expect(normalizeSyncStateJson('[1]')).toBeNull();
  });
});
