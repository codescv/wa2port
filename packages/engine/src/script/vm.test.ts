import { beforeAll, describe, expect, it } from 'vitest';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import { HeadlessRunner } from '../engine/headless-runner.js';
import { NEUTRAL_TINT } from '../engine/stage-state.js';
import { saveDataFromJson, saveDataToJson } from '../engine/save-data.js';
import { Wa2Engine } from '../engine/wa2-engine.js';
import { LscrProgram } from './lscr-program.js';
import { LscrVm, Outcome, Wait, type VmHost } from './lscr-vm.js';
import { ScenarioStore } from './scenario-store.js';
import { V } from './value.js';
import { TestAssets } from '../__tests__/test-assets.js';

/** Assembles a synthetic LSCR program from words (labels: entry at headerBytes). */
function program(name: string, body: number[]): LscrProgram {
  const header = [0x5243534c, 20, 1, 0, 20];
  const words = Int32Array.from([...header, ...body]);
  return new LscrProgram(name, words, new Map([[0, 20]]));
}

function hostFor(progs: Record<string, LscrProgram>, calls: string[] = []): VmHost {
  return {
    loadProgram: (n) => progs[n] ?? null,
    call: (_vm, op, _spec, args, resume) => {
      calls.push(`${op}(${args.map((a) => LscrVm.toInt(a)).join(',')})${resume ? '*' : ''}`);
      if (op === 132 && resume === null) return Outcome.block(Wait.CLICK);
      return Outcome.ret(V.i(op));
    },
    tokenString: () => '',
    nowMs: 0,
  };
}

const END = [6, 30];
const pushI = (v: number) => [5, 3, v];

describe('LSCR VM (synthetic)', () => {
  it('evaluates RPN arithmetic with Int32 wrapping and stores globals', () => {
    // G0 = 0x7fffffff + 1 ; G1 = -7 / 2 ; G2 = -7 % 2 ; G3 = 3 * 1.5f
    const f15 = new DataView(new ArrayBuffer(4));
    f15.setFloat32(0, 1.5, true);
    const vm = new LscrVm(hostFor({}), new Map());
    const p = program('t', [
      1, 0, ...pushI(0x7fffffff), ...pushI(1), 6, 16, 6, 0, ...END,
      1, 1, ...pushI(-7), ...pushI(2), 6, 19, 6, 0, ...END,
      1, 2, ...pushI(-7), ...pushI(2), 6, 20, 6, 0, ...END,
      1, 3, ...pushI(3), 5, 4, f15.getInt32(0, true), 6, 18, 6, 0, ...END,
      0, 1,
    ]);
    const vm2 = new LscrVm({ ...hostFor({ t: p }) }, new Map());
    expect(vm2.start('t')).toBe(true);
    expect(vm2.run()).toEqual(Wait.ENDED);
    expect(vm2.globals[0]).toEqual(V.i(-2147483648));
    expect(vm2.globals[1]).toEqual(V.i(-3));
    expect(vm2.globals[2]).toEqual(V.i(-1));
    expect(vm2.globals[3]).toEqual({ type: 'f', v: 4.5 });
    void vm;
  });

  it('blocking calls resume at the statement start and replay earlier results', () => {
    const calls: string[] = [];
    // stmt: 200(1) 132() ; stmt: 201()
    const p = program('t', [...pushI(1), 4, 200, 4, 132, ...END, 4, 201, ...END, 0, 1]);
    const vm = new LscrVm(hostFor({ t: p }, calls), new Map());
    vm.start('t');
    expect(vm.run()).toEqual(Wait.CLICK);
    const snap = vm.snapshot();
    expect(snap.pc).toBe(20);
    vm.resume();
    expect(vm.run()).toEqual(Wait.ENDED);
    // Without a FuncSpec, argc = everything on the stack (the cached 200 result feeds 132).
    expect(calls).toEqual(['200(1)', '132(200)', '132(200)*', '201()']);
  });

  it('if / else jumps and for loops', () => {
    // L0[0] = 0; for (; L0 < 3; L0++) { G0 += 2 }  → G0 = 6
    // layout byte offsets computed below
    const words: number[] = [];
    const at = () => 20 + words.length * 4;
    words.push(2, 0, ...pushI(0), 6, 0, ...END); // L0 = 0
    const forAt = words.length;
    words.push(0, 5, 0, 0, 0, 0); // placeholder (end, cond, incr, body)
    const cond = at();
    words.push(2, 0, ...pushI(3), 6, 9, 0, 14, ...END);
    const incr = at();
    words.push(2, 0, 6, 25, 6, 30);
    words.push(0, 12, cond); // goto cond (after incr)
    const body = at();
    words.push(1, 0, ...pushI(2), 6, 1, ...END);
    words.push(0, 12, incr);
    const end = at();
    words.push(0, 1);
    words[forAt + 2] = end;
    words[forAt + 3] = cond;
    words[forAt + 4] = incr;
    words[forAt + 5] = body;
    const p = program('t', words);
    const vm = new LscrVm(hostFor({ t: p }), new Map());
    vm.start('t');
    expect(vm.run()).toEqual(Wait.ENDED);
    expect(vm.globals[0]).toEqual(V.i(6));
    expect(vm.unknownOps.size).toBe(0);
  });

  it('snapshot / restore round-trips locals in HashMap order', () => {
    const p = program('t', [2, 23, ...pushI(1), 6, 0, ...END, 2, 7, ...pushI(2), 6, 0, ...END, 4, 132, ...END, 0, 1]);
    const vm = new LscrVm(hostFor({ t: p }), new Map());
    vm.start('t');
    vm.run();
    const snap = vm.snapshot();
    const vm2 = new LscrVm(hostFor({ t: p }), new Map());
    vm2.restore(snap);
    expect(vm2.snapshot()).toEqual(snap);
    expect(vm2.deref(V.larr(7))).toEqual(V.i(2));
  });
});

describe.skipIf(!TestAssets.available)('LSCR VM + engine (real WA2 install)', () => {
  let assets: Wa2Assets;
  let store: ScenarioStore;
  beforeAll(async () => {
    assets = await TestAssets.require();
    store = new ScenarioStore(assets);
  });
  const engine = () => new Wa2Engine(assets, { store });

  it('load() tolerates huge backlog / pendingChoices arrays (no spread RangeError)', () => {
    const e = engine();
    expect(e.start('1001')).toBe(true);
    new HeadlessRunner(e).run(5, 2_000_000, '1001');
    const save = e.save(null);
    const ref = save.backlog[0]!;
    const huge = { ...save, backlog: Array.from({ length: 300_000 }, () => ref), pendingChoices: Array.from({ length: 300_000 }, () => 1) };
    const e2 = engine();
    expect(() => e2.load(huge)).not.toThrow();
    expect(e2.backlog.length).toBe(Wa2Engine.BACKLOG_MAX);
  });

  it('skip mode ALL auto-advances and the runner can record skipped stops with stage hashes', () => {
    const e = engine();
    e.skipMode = 'ALL';
    expect(e.start('1001')).toBe(true);
    const r = new HeadlessRunner(e, 16, () => 0, true);
    const n = r.run(40, 2_000_000, '1001');
    expect(n).toBe(40);
    expect(r.trace.every((l) => /^[0-9a-f]{64}$/.test(l.stageSha256))).toBe(true);
    expect(new Set(r.trace.map((l) => l.stageSha256)).size).toBeGreaterThan(1);
    // Without recording, skip mode never stops on a message.
    const e2 = engine();
    e2.skipMode = 'ALL';
    e2.start('1001');
    expect(new HeadlessRunner(e2).run(40, 200_000, '1001')).toBe(0);
  });

  it('IC prologue 1001 produces paired bilingual lines and stage state', () => {
    const e = engine();
    expect(e.start('1001')).toBe(true);
    const r = new HeadlessRunner(e);
    r.run(500, 2_000_000, '1001');
    const t = r.trace;
    expect(t.length).toBe(63);
    expect(t[0]!.jp).toBe('「あ…」');
    expect(r.events.some((ev) => ev.kind === 'PlayMovie' && ev.stem === 'mv01')).toBe(true);
    expect(t.some((l) => l.lut === 'sepia.AMP')).toBe(true);
    expect(t.some((l) => l.bg !== null)).toBe(true);
    expect(t.every((l) => l.jp.length > 0 && l.cn.length > 0)).toBe(true);
    expect(t.some((l) => l.speakerJp === '？？？')).toBe(true);
    expect(r.events.some((ev) => ev.kind === 'PlaySe' && ev.loop)).toBe(true);
    expect(r.events.some((ev) => ev.kind === 'PlayBgm')).toBe(true);
    expect(r.scenesVisited.has('1002')).toBe(true);
  });

  it('IC 1002 has voices sprites and event CG', () => {
    const e = engine();
    expect(e.start('1002')).toBe(true);
    const r = new HeadlessRunner(e);
    r.run(2147483647, 2_000_000, '1002');
    const t = r.trace;
    expect(t.length).toBeGreaterThan(300);
    expect(t.find((l) => l.voice !== null)!.voice).toBe('1002_0000_10.OGG');
    expect(t.filter((l) => l.voice !== null).length).toBeGreaterThan(200);
    expect(t.some((l) => l.sprites.length > 0)).toBe(true);
    const firstCg = t.find((l) => l.cg !== null)!.cg!.split('.')[0]!.toLowerCase();
    expect(e.system.cgFlags.has(firstCg)).toBe(true);
  });

  it('IC 1002 character sprite transitions yield across frames instead of collapsing', () => {
    const e = engine();
    e.start('1002');
    const seen: string[] = [];
    let clicks = 0;
    let frames = 0;
    while (clicks < 35 && frames < 5000) {
      e.update(16);
      frames++;
      const spr = e.stage.sprites.map((s) => s.image);
      const w = e.wait;
      if (Wait.isUntil(w)) {
        if (spr.length > 0) seen.push(`${w.untilMs}:${spr.join(',')}:${e.stage.transition.kind}`);
      } else if (Wait.isClick(w)) {
        clicks++;
        e.advance();
      }
    }
    expect(seen.some((s) => s.includes('tak001111.tga'))).toBe(true);
    expect(seen.some((s) => s.includes('tak001103.tga'))).toBe(true);
    expect(seen.some((s) => s.includes('tak001107.tga'))).toBe(true);
  });

  it('CC 2003 choice branches and affection flags', () => {
    const e = engine();
    e.start('2003');
    const r = new HeadlessRunner(e, 16, () => 1);
    r.run(2147483647, 2_000_000, '2003');
    expect(r.choicesSeen.length).toBeGreaterThan(0);
    expect(r.choicesSeen[0]!.length).toBe(2);
    expect(e.vm.globals[14]).toEqual(V.i(2));
    expect(LscrVm.toInt(e.vm.globals[9]!)).toBeGreaterThanOrEqual(1);
  });

  it('2018 if-elif-else chain takes exactly one branch', () => {
    const tokens = (g12: number, g13: number) => {
      const e = engine();
      e.start('2018');
      e.vm.globals[12] = V.i(g12);
      e.vm.globals[13] = V.i(g13);
      new HeadlessRunner(e).run(2147483647, 2_000_000, '2018');
      expect(e.vm.unknownOps.size).toBe(0);
      return new Set(e.backlog.map((b) => b.token));
    };
    const a = tokens(0, 0);
    expect(a.has(206) && !a.has(242) && !a.has(274)).toBe(true);
    const b = tokens(1, 0);
    expect(!b.has(206) && b.has(242) && !b.has(274)).toBe(true);
    const c = tokens(1, 1);
    expect(!c.has(206) && !c.has(242) && c.has(274)).toBe(true);
  });

  it('2019 elif with zero target falls through to the chain end', () => {
    for (const [choice, expectScene] of [[0, '2401'], [1, '2501'], [2, '2301']] as const) {
      const e = engine();
      e.start('2019');
      let first: string[] | null = null;
      const r = new HeadlessRunner(e, 16, (opts) => {
        if (first === null) {
          first = opts.map((o) => e.plain(o.jp, 'JP'));
          return choice;
        }
        return 0;
      });
      r.run(2147483647, 2_000_000, '2019');
      expect(e.vm.unknownOps.size).toBe(0);
      expect((first as string[] | null)?.length).toBe(3);
      expect(r.scenesVisited.has(expectScene)).toBe(true);
      if (choice === 2) expect(r.scenesVisited.has('CATCH2')).toBe(true);
    }
  });

  it('asset names are locale independent', () => {
    const e = engine();
    e.start('1002');
    const r = new HeadlessRunner(e);
    r.run(5);
    expect(r.trace[0]!.voice).toBe('1002_0000_10.OGG');
    expect(/^B\d{6}\.tga$/.test(r.trace[0]!.bg ?? '')).toBe(true);
    expect(r.events.some((ev) => ev.kind === 'PlayBgm')).toBe(true);
    expect(e.missingAssets.size).toBe(0);
  });

  it('FB defaults are a neutral tint, never a grey overlay', () => {
    const e = engine();
    e.start('1002');
    const r = new HeadlessRunner(e);
    let nonNeutral = 0;
    for (let k = 0; k < 40; k++) {
      r.run(1);
      if (e.stage.tint !== NEUTRAL_TINT) nonNeutral++;
      expect(e.stage.overlayColor).toBe(0);
    }
    expect(nonNeutral).toBe(0);
  });

  it('background falls back to the closest earlier time variant', () => {
    expect(engine().backgroundName(1033, 0, 3)?.toUpperCase().replace('.TGA', '.tga')).toBe('B103302.tga');
  });

  it('save and load roundtrip resumes at the same line', () => {
    const e = engine();
    e.start('1002');
    const r = new HeadlessRunner(e);
    r.run(40);
    const line = e.currentLine!;
    const json = saveDataToJson(e.save());
    expect(json.length).toBeGreaterThan(100);
    r.run(10);
    const e2 = engine();
    e2.load(saveDataFromJson(json));
    expect(e2.currentLine!.ref).toEqual(line.ref);
    e2.update(16);
    expect(e2.wait).toEqual(Wait.CLICK);
    const r2 = new HeadlessRunner(e2);
    r2.run(2);
    const e3 = engine();
    e3.load(saveDataFromJson(json));
    const r3 = new HeadlessRunner(e3);
    r3.run(2);
    expect(r2.trace.map((t) => t.jp)).toEqual(r3.trace.map((t) => t.jp));
    expect(r2.trace[0]!.lineNo).toBe(line.ref.lineNo);
    expect(r2.trace[0]!.jp).toBe(e.plain(line.jp, 'JP'));
  });

  it('read tracker marks lines and skip honours it', () => {
    const e = engine();
    e.start('1001');
    new HeadlessRunner(e).run(10);
    expect(e.system.read.isRead('1001', 0)).toBe(true);
    const sys = e.system.toJson();
    const e2 = engine();
    e2.system.loadJson(sys);
    e2.start('1001');
    e2.skipMode = 'READ_ONLY';
    const r = new HeadlessRunner(e2);
    r.run(1);
    expect(r.trace[0]!.lineNo).toBeGreaterThanOrEqual(9);
  });

  it('every scene runs headless without VM errors', () => {
    let lines = 0;
    let voiced = 0;
    const stuck: string[] = [];
    const unknown = new Map<string, number>();
    const missing: string[] = [];
    for (const n of store.sceneNames) {
      const e = engine();
      if (!e.start(n)) {
        stuck.push(`${n}:nostart`);
        continue;
      }
      const r = new HeadlessRunner(e);
      r.run(2147483647, 400_000, n);
      lines += r.trace.length;
      voiced += r.trace.filter((t) => t.voice !== null).length;
      if (e.scene.toLowerCase() === n.toLowerCase() && !e.isEnded) stuck.push(`${n}:${e.wait?.type}@${e.vm.pc}`);
      for (const [k, v] of e.vm.unknownOps) unknown.set(k, (unknown.get(k) ?? 0) + v);
      for (const m of e.missingAssets) if (!n.startsWith('LF3')) missing.push(`${n}:${m}`);
    }
    expect(lines).toBeGreaterThan(60_000);
    expect(voiced).toBeGreaterThan(40_000);
    expect(stuck.filter((s) => !s.startsWith('LF3'))).toEqual([]);
    expect(missing).toEqual([]);
    expect([...unknown.keys()].filter((k) => k.startsWith('tag') || k === 'stack-underflow')).toEqual([]);
  }, 120_000);
});
