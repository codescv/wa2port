import type { CallFrame, SwitchFrame, Value, VmSnapshot, WaitState } from './types.js';
import type { FuncSpec } from './function-table.js';
import { LscrProgram, wordAtIndex } from './lscr-program.js';
import { V, valueToString } from './value.js';
import { d2i, kotlinTrim, toDoubleOrNull, toIntOrNull } from '../util/kt.js';
import { JHashMap, keyOrderOf, withKeyOrder } from '../util/jhashmap.js';

const WS_PREFIX = 'com.wa2port.core.script.WaitState.';

/** WaitState constructors (canonical Android FQCN `type` tags). */
export const Wait = {
  CLICK: { type: `${WS_PREFIX}Click` } as WaitState,
  FRAME: { type: `${WS_PREFIX}Frame` } as WaitState,
  CHOICE: { type: `${WS_PREFIX}Choice` } as WaitState,
  ENDED: { type: `${WS_PREFIX}Ended` } as WaitState,
  until(untilMs: number, skippable = true): WaitState {
    return { type: `${WS_PREFIX}Until`, untilMs, skippable };
  },
  movie(name: string): WaitState {
    return { type: `${WS_PREFIX}Movie`, name };
  },
  isClick: (w: WaitState | null | undefined): boolean => w?.type === `${WS_PREFIX}Click`,
  isFrame: (w: WaitState | null | undefined): boolean => w?.type === `${WS_PREFIX}Frame`,
  isChoice: (w: WaitState | null | undefined): boolean => w?.type === `${WS_PREFIX}Choice`,
  isEnded: (w: WaitState | null | undefined): boolean => w?.type === `${WS_PREFIX}Ended`,
  isUntil: (w: WaitState | null | undefined): w is Extract<WaitState, { untilMs: number }> => w?.type === `${WS_PREFIX}Until`,
  isMovie: (w: WaitState | null | undefined): w is Extract<WaitState, { name: string }> => w?.type === `${WS_PREFIX}Movie`,
  /** Short kind name (`Click`, `Until`, …). */
  kind: (w: WaitState): string => w.type.slice(WS_PREFIX.length),
};

/** Result of an engine function call. */
export type CallOutcome = { readonly kind: 'ret'; readonly value: Value } | { readonly kind: 'block'; readonly wait: WaitState };

export const Outcome = {
  ret(value: Value): CallOutcome {
    return { kind: 'ret', value };
  },
  block(wait: WaitState): CallOutcome {
    return { kind: 'block', wait };
  },
};

/** Services the VM needs from the engine. */
export interface VmHost {
  loadProgram(name: string): LscrProgram | null;
  /** Opcodes the VM does not implement itself (engine functions 128..238 and unknowns). */
  call(vm: LscrVm, op: number, spec: FuncSpec | null, args: Value[], resume: Value | null): CallOutcome;
  /** JP text of token [token] in the script (used for `SLoad("1002")` style names). */
  tokenString(script: string, token: number): string;
  readonly nowMs: number;
  log?(msg: string): void;
}

const enum CallResult {
  Continue,
  Abort,
}

const DEG2RAD = 0.017453292519943295;
const RAD2DEG = 57.29577951308232;

/**
 * Interpreter for Leaf's `LSCR` bytecode (port of `LscrVm.kt`), statement by statement, 100%
 * synchronous. Blocking engine calls suspend the VM at the start of the current statement; after
 * [resume] the statement re-executes and the blocking call receives the resume value. Calls made
 * before the blocking one replay cached results (no duplicated side effects).
 */
export class LscrVm {
  program: LscrProgram | null = null;
  pc = 0;
  wait: WaitState | null = null;
  readonly callStack: CallFrame[] = [];
  private readonly switchStack: SwitchFrame[] = [];
  readonly globals: Value[];
  readonly locals = JHashMap.ints<JHashMap<number, Value>>();
  private resumeValue: Value | null = null;
  private readonly stack: Value[] = [];

  private callIndex = 0;
  private blockedCallIndex = -1;
  private blockedPc = -1;
  private cachedResults: Value[] = [];
  private stmtResults: Value[] = [];
  /** Address set when a false condition enters an `else if` header (not taken as fall-through). */
  private elseEntry = -1;

  /** Unknown operator / opcode counters (diagnostics). */
  readonly unknownOps = new Map<string, number>();
  statementsExecuted = 0;

  constructor(
    private readonly host: VmHost,
    readonly functions: ReadonlyMap<number, FuncSpec>,
    globalCount = 64,
    /** `Math.random()` seam for opcode 8 (`rand`). */
    readonly random: () => number = Math.random,
  ) {
    this.globals = new Array<Value>(globalCount).fill(V.ZERO);
  }

  get scriptName(): string {
    return this.program?.name ?? '';
  }

  get isEnded(): boolean {
    return Wait.isEnded(this.wait);
  }

  /** Starts [name] at its entry label, discarding call frames. */
  start(name: string): boolean {
    const p = this.host.loadProgram(name);
    if (!p) return false;
    this.program = p;
    this.pc = p.entry;
    this.callStack.length = 0;
    this.switchStack.length = 0;
    this.wait = null;
    this.resumeValue = null;
    return true;
  }

  /** Satisfies the current wait; the blocked statement re-executes with [value] as its call result. */
  resume(value: Value = V.ZERO): void {
    if (this.wait === null || Wait.isEnded(this.wait)) return;
    this.wait = null;
    this.resumeValue = value;
  }

  /** Forces the VM to stop (e.g. back to title). */
  end(): void {
    this.wait = Wait.ENDED;
  }

  /** Runs until the VM blocks or [maxStatements] statements executed (runaway loops yield a frame). */
  run(maxStatements = 200_000): WaitState | null {
    let n = 0;
    while (this.wait === null) {
      if (this.program === null) {
        this.wait = Wait.ENDED;
        break;
      }
      this.step();
      if (++n >= maxStatements) {
        if (this.wait === null) this.wait = Wait.FRAME;
        break;
      }
    }
    return this.wait;
  }

  snapshot(): VmSnapshot {
    const locals: Record<number, Record<number, Value>> = {};
    const outerOrder = this.locals.keys();
    for (const k of outerOrder) {
      const m = this.locals.get(k)!;
      const inner: Record<number, Value> = {};
      const innerOrder = m.keys();
      for (const e of innerOrder) inner[e] = m.get(e)!;
      locals[k] = withKeyOrder(inner, innerOrder);
    }
    withKeyOrder(locals, outerOrder);
    return {
      script: this.scriptName,
      pc: this.pc,
      callStack: this.callStack.map((f) => ({ script: f.script, returnPc: f.returnPc })),
      switchStack: this.switchStack.map((f) => ({ end: f.end })),
      globals: this.globals.slice(),
      locals,
      wait: Wait.isEnded(this.wait) ? this.wait : null,
    };
  }

  restore(s: VmSnapshot): void {
    this.program = this.host.loadProgram(s.script);
    this.pc = s.pc;
    this.callStack.length = 0;
    for (const f of s.callStack) this.callStack.push({ script: f.script, returnPc: f.returnPc });
    this.switchStack.length = 0;
    for (const f of s.switchStack) this.switchStack.push({ end: f.end });
    s.globals.forEach((v, i) => {
      if (i < this.globals.length) this.globals[i] = v;
    });
    this.locals.clear();
    for (const k of keyOrderOf(s.locals)) {
      const m = s.locals[k]!;
      this.locals.set(k, JHashMap.copyOf<number, Value>((x) => x | 0, keyOrderOf(m).map((e) => [e, m[e]!] as const)));
    }
    this.wait = s.wait;
    this.resumeValue = null;
  }

  // -------------------------------------------------------------------------------------------

  private step(): void {
    const p = this.program!;
    const w = p.words;
    const start = this.pc;
    let i = Math.trunc(start / 4);
    if (i < 0 || i >= w.length) {
      this.doReturn();
      return;
    }
    this.statementsExecuted++;
    this.stack.length = 0;
    this.callIndex = 0;
    this.stmtResults = [];
    if (this.blockedPc !== start) {
      this.blockedPc = -1;
      this.blockedCallIndex = -1;
    }
    const protectBase = LscrVm.isAssignment(w, i) ? 1 : 0;
    let condIf: [number, number] | null = null; // (elseAddr, endAddr)
    let switchInfo: Int32Array | null = null;
    while (i < w.length) {
      const tag = w[i]!;
      switch (tag) {
        case 6: {
          const op = i + 1 < w.length ? w[i + 1]! : 30;
          if (op === 30) {
            this.pc = (i + 2) * 4;
            return;
          }
          this.applyOp(op);
          i += 2;
          break;
        }
        case 5: {
          const sub = i + 1 < w.length ? w[i + 1]! : 3;
          const raw = i + 2 < w.length ? w[i + 2]! : 0;
          this.stack.push(sub === 4 ? V.f(intBitsAsFloat(raw)) : V.i(raw));
          i += 3;
          break;
        }
        case 3:
          this.stack.push(V.text(wordAtIndex(w, i + 1)));
          i += 2;
          break;
        case 1:
          this.stack.push(V.gref(wordAtIndex(w, i + 1)));
          i += 2;
          break;
        case 2:
          this.stack.push(V.larr(wordAtIndex(w, i + 1)));
          i += 2;
          break;
        case 4: {
          const op = wordAtIndex(w, i + 1);
          const nextPc = LscrVm.statementEnd(w, i + 2);
          const r = this.callFunction(op, protectBase, start, nextPc);
          if (r === CallResult.Abort) return;
          i += 2;
          break;
        }
        case 0: {
          const sub = i + 1 < w.length ? w[i + 1]! : -1;
          switch (sub) {
            case 0:
            case 8:
              i += 2;
              break;
            case 1:
              this.doReturn();
              return;
            case 2:
              condIf = [wordAtIndex(w, i + 2), wordAtIndex(w, i + 3)];
              i += 4;
              break;
            case 3: {
              const here = i * 4;
              const end = p.elseEnd.get(here);
              if (end !== undefined && this.elseEntry !== here) {
                // Reached sequentially = end of the previous branch → leave the if-chain.
                this.pc = end;
                return;
              }
              this.elseEntry = -1;
              // An elif whose false-target is 0 has no else: continue at the chain end.
              const t = wordAtIndex(w, i + 2);
              condIf = [0, t !== 0 ? t : end ?? LscrVm.statementEnd(w, i + 3)];
              i += 3;
              break;
            }
            case 6:
              condIf = [0, wordAtIndex(w, i + 2)];
              i += 3;
              break;
            case 13:
            case 15: {
              const v = LscrVm.truthy(this.pop());
              const c = condIf;
              if (c === null || v) {
                i += 2;
              } else {
                this.pc = this.elseTarget(w, c[0] !== 0 ? c[0] : c[1]);
                this.checkJump();
                return;
              }
              break;
            }
            case 4: {
              const end = p.elseEnd.get(i * 4);
              if (end !== undefined) {
                this.pc = end;
                return;
              }
              i += 2;
              break;
            }
            case 5:
              i += 6;
              break;
            case 14: {
              const v = LscrVm.truthy(this.pop());
              const here = i * 4;
              const f = p.forByCond.get(start) ?? p.forValuesJavaOrder.find((it) => here >= it.cond && here <= it.incr) ?? null;
              if (f === null) {
                this.unknown('for-without-frame');
                i += 2;
              } else {
                this.pc = v ? f.body : f.end;
                return;
              }
              break;
            }
            case 7: {
              const n = wordAtIndex(w, i + 2);
              const from = i + 2;
              const to = i + 4 + 2 * n;
              if (to > w.length || to < from) throw new RangeError(`copyOfRange ${from}..${to} of ${w.length}`);
              switchInfo = w.slice(from, to);
              i += 4 + 2 * n;
              break;
            }
            case 16: {
              const v = LscrVm.toInt(this.pop());
              const sw = switchInfo;
              if (sw === null) {
                i += 2;
              } else {
                // sw = [n, (addr, value)×n, default]
                const n = sw[0]!;
                const defIdx = 1 + 2 * n;
                const def = defIdx >= 0 && defIdx < sw.length ? sw[defIdx]! : this.pc;
                let target = def;
                for (let k = 0; k < n; k++) {
                  if (sw[2 + 2 * k] === v) {
                    target = sw[1 + 2 * k]!;
                    break;
                  }
                }
                this.switchStack.push({ end: def });
                this.pc = target;
                return;
              }
              break;
            }
            case 10: {
              const f = this.switchStack.pop();
              if (f !== undefined) {
                this.pc = f.end;
                return;
              }
              i += 2;
              break;
            }
            case 12:
              this.pc = wordAtIndex(w, i + 2);
              this.checkJump();
              return;
            default:
              this.unknown(`ctl${sub}`);
              i += LscrProgram.controlLength(w, i);
          }
          break;
        }
        default:
          this.unknown(`tag${tag}`);
          i += 1;
      }
    }
    this.pc = i * 4;
  }

  private checkJump(): void {
    const p = this.program;
    if (!p) return;
    if (this.pc < p.headerBytes || this.pc >= p.words.length * 4) this.unknown('jump-out-of-code');
  }

  /** Where a false condition continues: past a `(0,4)` else marker, onto a `(0,3)` elif header, or [t]. */
  private elseTarget(w: Int32Array, t: number): number {
    const wi = Math.trunc(t / 4);
    if (wi >= 0 && wi < w.length && w[wi] === 0) {
      const nx = wi + 1 < w.length ? w[wi + 1] : undefined;
      if (nx === 4) return t + 8;
      if (nx === 3) {
        this.elseEntry = t;
        return t;
      }
    }
    return t;
  }

  private callFunction(op: number, protectBase: number, stmtStart: number, nextPc: number): CallResult {
    const spec = this.functions.get(op) ?? null;
    const avail = Math.max(this.stack.length - protectBase, 0);
    const argc = spec?.argc ?? avail;
    const take = Math.min(argc, avail);
    const raw = this.stack.slice(this.stack.length - take);
    this.stack.length -= take;
    const args = raw.map((v) => this.deref(v));
    if (spec) {
      for (let k = take; k < argc; k++) args.push(spec.defaults[k] ?? V.ZERO);
    }
    switch (op) {
      case 0:
      case 1: {
        // SLoad / SCall
        const name = this.nameOf(args[0]);
        const target = this.host.loadProgram(name);
        if (!target) {
          this.host.log?.(`missing script '${name}'`);
          this.stack.push(V.ZERO);
          return CallResult.Continue;
        }
        if (op === 1) this.callStack.push({ script: this.scriptName, returnPc: nextPc });
        else this.callStack.length = 0;
        this.program = target;
        this.pc = target.entry;
        this.switchStack.length = 0;
        return CallResult.Abort;
      }
      case 2: {
        // call(label)
        const label = LscrVm.toInt(args[0] ?? V.ZERO);
        const addr = this.program?.labels.get(label);
        if (addr === undefined) {
          this.unknown(`label${label}`);
          this.stack.push(V.ZERO);
          return CallResult.Continue;
        }
        this.callStack.push({ script: this.scriptName, returnPc: nextPc });
        this.pc = addr;
        return CallResult.Abort;
      }
      case 3:
        this.stack.push(V.ZERO);
        return CallResult.Continue;
      case 4:
        this.host.log?.(`print ${args[0] !== undefined ? valueToString(args[0]) : 'null'}`);
        this.stack.push(V.ZERO);
        return CallResult.Continue;
      case 5:
        this.doReturn();
        return CallResult.Abort;
      case 6:
        this.stack.push(V.i(d2i(LscrVm.toNum(argAt(args, 0)))));
        return CallResult.Continue;
      case 7:
        this.stack.push(V.f(LscrVm.toNum(argAt(args, 0))));
        return CallResult.Continue;
      case 8: {
        const n = LscrVm.toInt(argAt(args, 0));
        this.stack.push(V.i(n > 0 ? d2i(this.random() * n) : 0));
        return CallResult.Continue;
      }
      case 9:
      case 10:
      case 11:
      case 12:
      case 13:
      case 14:
      case 15:
      case 16:
      case 17: {
        const a = LscrVm.toNum(argAt(args, 0));
        const b = args.length > 1 ? LscrVm.toNum(args[1]!) : 0.0;
        let r: number;
        switch (op) {
          case 9:
            r = Math.sin(a * DEG2RAD);
            break;
          case 10:
            r = Math.cos(a * DEG2RAD);
            break;
          case 11:
            r = Math.tan(a * DEG2RAD);
            break;
          case 12:
            r = Math.asin(a) * RAD2DEG;
            break;
          case 13:
            r = Math.acos(a) * RAD2DEG;
            break;
          case 14:
            r = Math.atan(a) * RAD2DEG;
            break;
          case 15:
            r = Math.atan2(a, b) * RAD2DEG;
            break;
          case 16:
            r = javaPow(a, b);
            break;
          default:
            r = Math.sqrt(a);
        }
        this.stack.push(V.f(r));
        return CallResult.Continue;
      }
      case 18:
        this.stack.push(V.i(this.host.nowMs | 0));
        return CallResult.Continue;
    }
    const idx = this.callIndex++;
    const replaying = this.blockedPc === stmtStart && this.blockedCallIndex >= 0;
    if (replaying && idx < this.blockedCallIndex && idx < this.cachedResults.length) {
      this.stack.push(this.cachedResults[idx]!);
      this.stmtResults.push(this.cachedResults[idx]!);
      return CallResult.Continue;
    }
    const resume = replaying && idx === this.blockedCallIndex ? this.resumeValue : null;
    if (replaying && idx >= this.blockedCallIndex) {
      // The blocked call is being resumed: the statement continues normally from here on.
      this.blockedPc = -1;
      this.blockedCallIndex = -1;
      this.resumeValue = null;
    }
    const out = this.host.call(this, op, spec, args, resume);
    if (out.kind === 'ret') {
      this.stack.push(out.value);
      this.stmtResults.push(out.value);
      return CallResult.Continue;
    }
    this.wait = out.wait;
    this.pc = stmtStart;
    this.blockedPc = stmtStart;
    this.blockedCallIndex = idx;
    this.cachedResults = this.stmtResults.slice();
    return CallResult.Abort;
  }

  private doReturn(): void {
    this.switchStack.length = 0;
    const f = this.callStack.pop();
    if (f === undefined) {
      this.wait = Wait.ENDED;
      return;
    }
    if (f.script !== this.scriptName) {
      this.program = this.host.loadProgram(f.script);
    }
    this.pc = f.returnPc;
  }

  private applyOp(op: number): void {
    switch (op) {
      case 27: {
        const idx = LscrVm.toInt(this.deref(this.pop()));
        const arr = this.pop();
        if (arr.type === 'la') this.stack.push(V.lref(arr.index, idx));
        else if (arr.type === 'lr') this.stack.push(V.lref(arr.index, (arr.elem + idx) | 0));
        else {
          this.unknown('index-non-array');
          this.stack.push(V.ZERO);
        }
        return;
      }
      case 23:
        this.stack.push(LscrVm.neg(this.deref(this.pop())));
        return;
      case 24:
        this.stack.push(V.of(!LscrVm.truthy(this.deref(this.pop()))));
        return;
      case 25:
      case 26: {
        const ref = this.pop();
        const old = this.deref(ref);
        this.assign(ref, LscrVm.arith(op === 25 ? 16 : 17, old, V.ONE));
        this.stack.push(old);
        return;
      }
      case 0:
      case 1:
      case 2:
      case 3:
      case 4:
      case 5:
      case 6:
      case 7: {
        const b = this.deref(this.pop());
        const ref = this.pop();
        const v = op === 0 ? b : LscrVm.arith(op + 15, this.deref(ref), b);
        this.assign(ref, v);
        this.stack.push(v);
        return;
      }
      case 8:
      case 9:
      case 10:
      case 11:
      case 12:
      case 15: {
        const b = this.deref(this.pop());
        const a = this.deref(this.pop());
        let r: boolean;
        switch (op) {
          case 8:
            r = LscrVm.equalsV(a, b);
            break;
          case 9:
            r = LscrVm.toNum(a) < LscrVm.toNum(b);
            break;
          case 10:
            r = LscrVm.toNum(a) > LscrVm.toNum(b);
            break;
          case 11:
            r = LscrVm.toNum(a) <= LscrVm.toNum(b);
            break;
          case 12:
            r = LscrVm.toNum(a) >= LscrVm.toNum(b);
            break;
          default:
            r = !LscrVm.equalsV(a, b);
        }
        this.stack.push(V.of(r));
        return;
      }
      case 13:
      case 14: {
        const b = LscrVm.truthy(this.deref(this.pop()));
        const a = LscrVm.truthy(this.deref(this.pop()));
        this.stack.push(V.of(op === 13 ? a && b : a || b));
        return;
      }
      case 16:
      case 17:
      case 18:
      case 19:
      case 20:
      case 21:
      case 22: {
        const b = this.deref(this.pop());
        const a = this.deref(this.pop());
        this.stack.push(LscrVm.arith(op, a, b));
        return;
      }
      default:
        this.unknown(`op${op}`);
    }
  }

  static arith(op: number, a: Value, b: Value): Value {
    if (a.type === 'i' && b.type === 'i') {
      const x = a.v;
      const y = b.v;
      switch (op) {
        case 16:
          return V.i((x + y) | 0);
        case 17:
          return V.i((x - y) | 0);
        case 18:
          return V.i(Math.imul(x, y));
        case 19:
          return V.i(y === 0 ? 0 : (x / y) | 0);
        case 20:
          return V.i(y === 0 ? 0 : (x % y) | 0);
        case 21:
          return V.i(x & y);
        default:
          return V.i(x | y);
      }
    }
    const x = LscrVm.toNum(a);
    const y = LscrVm.toNum(b);
    switch (op) {
      case 16:
        return V.f(x + y);
      case 17:
        return V.f(x - y);
      case 18:
        return V.f(x * y);
      case 19:
        return V.f(y === 0 ? 0 : x / y);
      case 20:
        return V.f(y === 0 ? 0 : x % y);
      case 21:
        return V.i(d2i(x) & d2i(y));
      default:
        return V.i(d2i(x) | d2i(y));
    }
  }

  static neg(v: Value): Value {
    if (v.type === 'i') return V.i(-v.v | 0);
    if (v.type === 'f') return V.f(-v.v);
    return V.i(-LscrVm.toInt(v) | 0);
  }

  static equalsV(a: Value, b: Value): boolean {
    if (a.type === 'i' && b.type === 'i') return a.v === b.v;
    return Math.abs(LscrVm.toNum(a) - LscrVm.toNum(b)) < 1e-6;
  }

  deref(v: Value): Value {
    switch (v.type) {
      case 'g':
        return v.index >= 0 && v.index < this.globals.length ? this.globals[v.index]! : V.ZERO;
      case 'lr':
        return this.locals.get(v.index)?.get(v.elem) ?? V.ZERO;
      case 'la':
        return this.locals.get(v.index)?.get(0) ?? V.ZERO;
      default:
        return v;
    }
  }

  private assign(ref: Value, v: Value): void {
    switch (ref.type) {
      case 'g':
        if (ref.index >= 0 && ref.index < this.globals.length) this.globals[ref.index] = v;
        else this.unknown(`gvar${ref.index}`);
        return;
      case 'lr':
        this.localArray(ref.index).set(ref.elem, v);
        return;
      case 'la':
        this.localArray(ref.index).set(0, v);
        return;
      default:
        this.unknown('assign-non-ref');
    }
  }

  private localArray(index: number): JHashMap<number, Value> {
    let m = this.locals.get(index);
    if (!m) {
      m = JHashMap.ints<Value>();
      this.locals.set(index, m);
    }
    return m;
  }

  private pop(): Value {
    if (this.stack.length === 0) {
      this.unknown('stack-underflow');
      return V.ZERO;
    }
    return this.stack.pop()!;
  }

  private nameOf(v: Value | undefined): string {
    let s: string;
    if (v === undefined) s = '';
    else if (v.type === 't') s = this.host.tokenString(this.scriptName, v.token);
    else if (v.type === 's') s = v.s;
    else if (v.type === 'i') s = String(v.v);
    else s = '';
    return kotlinTrim(s);
  }

  private unknown(key: string): void {
    this.unknownOps.set(key, (this.unknownOps.get(key) ?? 0) + 1);
  }

  static toNum(v: Value): number {
    switch (v.type) {
      case 'i':
      case 'f':
        return v.v;
      case 's':
        return toDoubleOrNull(v.s) ?? 0.0;
      default:
        return 0.0;
    }
  }

  static toInt(v: Value): number {
    switch (v.type) {
      case 'i':
        return v.v;
      case 'f':
        return d2i(v.v);
      case 's':
        return toIntOrNull(v.s) ?? 0;
      default:
        return 0;
    }
  }

  static truthy(v: Value): boolean {
    switch (v.type) {
      case 'i':
        return v.v !== 0;
      case 'f':
        return v.v !== 0;
      case 's':
        return v.s.length > 0;
      case 't':
        return true;
      default:
        return false;
    }
  }

  /** Byte offset just past the `(6,30)` terminating the statement containing word [from]. */
  static statementEnd(w: Int32Array, from: number): number {
    let i = from;
    while (i < w.length) {
      switch (w[i]) {
        case 6:
          if ((i + 1 < w.length ? w[i + 1] : 30) === 30) return (i + 2) * 4;
          i += 2;
          break;
        case 5:
          i += 3;
          break;
        case 1:
        case 2:
        case 3:
        case 4:
          i += 2;
          break;
        case 0:
          i += LscrProgram.controlLength(w, i);
          break;
        default:
          i += 1;
      }
    }
    return w.length * 4;
  }

  /** True when the statement starting at word [from] ends with an assignment operator. */
  static isAssignment(w: Int32Array, from: number): boolean {
    let i = from;
    let last = -1;
    while (i < w.length) {
      switch (w[i]) {
        case 6: {
          const op = i + 1 < w.length ? w[i + 1]! : 30;
          if (op === 30) return last >= 0 && last <= 7;
          last = op;
          i += 2;
          break;
        }
        case 5:
          last = -1;
          i += 3;
          break;
        case 1:
        case 2:
        case 3:
        case 4:
          last = -1;
          i += 2;
          break;
        case 0:
          last = -1;
          i += LscrProgram.controlLength(w, i);
          break;
        default:
          i += 1;
      }
    }
    return false;
  }
}

function argAt(args: Value[], i: number): Value {
  const v = args[i];
  if (v === undefined) throw new RangeError(`Index ${i} out of bounds for length ${args.length}`);
  return v;
}

function intBitsAsFloat(bits: number): number {
  const b = new DataView(new ArrayBuffer(4));
  b.setInt32(0, bits, true);
  return b.getFloat32(0, true);
}

/** `Math.pow` with Java's special cases (JS returns NaN for `pow(±1, ±Infinity)`; Java returns NaN too). */
function javaPow(a: number, b: number): number {
  return Math.pow(a, b);
}

