import type {
  AudioState,
  BmpLayer,
  ChoiceOption,
  DialogueLine,
  EngineEvent,
  LineRef,
  SaveData,
  StageState,
  Transition,
  VoiceRef,
  Wa2EngineApi,
} from './types.js';
import type { Value, WaitState } from '../script/types.js';
import type { RichText, SkipMode, TextLang } from '../text/types.js';
import type { Wa2Assets } from '../archive/wa2-assets.js';
import type { FuncSpec } from '../script/function-table.js';
import type { LscrProgram } from '../script/lscr-program.js';
import { LscrVm, Outcome, Wait, type CallOutcome, type VmHost } from '../script/lscr-vm.js';
import { ScenarioStore, type Scene } from '../script/scenario-store.js';
import { V } from '../script/value.js';
import { BilingualTextDecoder, RICH_EMPTY } from '../text/bilingual-text.js';
import { AmpLut } from '../image/amp-lut.js';
import { CUT, DEFAULT_STAGE, Events, SE_ONESHOT_CHANNEL, Stage, bmpLayer, lineRef, spriteState, transition } from './stage-state.js';
import { DEFAULT_AUDIO, SystemData, loopKeys, loopsWith, paramsWith } from './save-data.js';
import { clamp, kotlinTrim, pad } from '../util/kt.js';

export interface Wa2EngineOptions {
  readonly store?: ScenarioStore;
  readonly system?: SystemData;
  readonly decoder?: BilingualTextDecoder;
  /** Wall clock for `SaveData.timestamp` (default `Date.now`). */
  readonly clock?: () => number;
  /** Random source for script opcode `rand` (default `Math.random`). */
  readonly random?: () => number;
}

/**
 * The WA2 engine (port of `Wa2Engine.kt`): owns the LSCR VM and turns engine calls into
 * [StageState], dialogue, choices and [EngineEvent]s. 100% synchronous; drive it from one loop.
 *
 * Host loop: `update(dtMs)` every frame → draw [stage] + [currentLine] / [choices] → play
 * [drainEvents]; on tap `advance()`, on choice `choose(i)`, after a movie `movieFinished()`.
 */
export class Wa2Engine implements VmHost, Wa2EngineApi {
  static readonly BACKLOG_MAX = 500;
  static readonly BACKLOG_SAVE = 200;

  readonly store: ScenarioStore;
  readonly system: SystemData;
  readonly decoder: BilingualTextDecoder;
  readonly vm: LscrVm;
  private readonly clock: () => number;

  nowMs = 0;
  stage: StageState = DEFAULT_STAGE;
  /** The line currently in the message window (null when cleared). */
  currentLine: DialogueLine | null = null;
  choices: readonly ChoiceOption[] = [];
  readonly backlogDeque: LineRef[] = [];
  skipMode: SkipMode = 'OFF';
  /** When true, skipping also passes unread lines (the "skip-all" setting). */
  skipUnread = false;
  /** `WA2.exe` `g_replayMode`: 0 in story play, 1..24 from Scene Replay (opcode 222). */
  replayMode = 0;
  /** `WA2.exe` `g_eroMode`: set by opcode 221. */
  eroMode = 0;

  private events: EngineEvent[] = [];
  private voiceScene = 0;
  private speakerToken = -1;
  private pendingVoice: VoiceRef | null = null;
  private readonly pendingChoiceTokens: number[] = [];
  private timerBase = 0;
  private clickLatch = false;
  private audio: AudioState = DEFAULT_AUDIO;
  private spriteOrder = 0;

  /** Diagnostics: engine opcodes that hit the generic no-op path. */
  readonly unhandledOps = new Map<number, number>();
  readonly missingAssets = new Set<string>();
  readonly logLines: string[] = [];

  constructor(
    readonly assets: Wa2Assets,
    opts: Wa2EngineOptions = {},
  ) {
    this.store = opts.store ?? new ScenarioStore(assets);
    this.system = opts.system ?? new SystemData();
    this.decoder = opts.decoder ?? new BilingualTextDecoder();
    this.clock = opts.clock ?? Date.now;
    this.vm = new LscrVm(this, this.store.functions, 64, opts.random ?? Math.random);
    this.resetGlobals();
  }

  private resetGlobals(): void {
    this.store.globalVars.forEach((g, i) => {
      if (i < this.vm.globals.length) this.vm.globals[i] = V.i(g.init);
    });
  }

  get backlog(): readonly LineRef[] {
    return this.backlogDeque;
  }

  get wait(): WaitState | null {
    return this.vm.wait;
  }

  get scene(): string {
    return this.vm.scriptName;
  }

  get isWaitingForClick(): boolean {
    return Wait.isClick(this.vm.wait);
  }

  get isEnded(): boolean {
    return this.vm.isEnded;
  }

  get skipping(): boolean {
    return this.skipMode !== 'OFF';
  }

  /** True when the current message will be skipped automatically on the next [update]. */
  get willAutoAdvance(): boolean {
    return Wait.isClick(this.vm.wait) && this.skipping && this.canSkipCurrent();
  }

  currentScene(): Scene | null {
    return this.store.scene(this.scene);
  }

  // ------------------------------------------------------------------------------- host API

  /** Starts a new game at [sceneName] (`1001` = IC prologue, `2001` = CC). */
  start(sceneName: string): boolean {
    this.replayMode = 0;
    this.eroMode = 0;
    return this.startInternal(sceneName);
  }

  /** Starts Scene Replay slot [slotNumber] (`1..24`) via dispatcher `9999` (or [fallbackScript]). */
  startReplay(slotNumber: number, fallbackScript?: string): boolean {
    if (!(slotNumber >= 1 && slotNumber <= 24)) throw new Error(`Invalid replay slot ${slotNumber} (expected 1..24)`);
    this.replayMode = slotNumber;
    this.eroMode = 0;
    const target = this.loadProgram('9999') !== null ? '9999' : fallbackScript ?? '9999';
    return this.startInternal(target);
  }

  private startInternal(sceneName: string): boolean {
    this.stage = DEFAULT_STAGE;
    this.currentLine = null;
    this.choices = [];
    this.backlogDeque.length = 0;
    this.speakerToken = -1;
    this.audio = DEFAULT_AUDIO;
    this.resetGlobals();
    this.vm.locals.clear();
    const ok = this.vm.start(sceneName);
    if (ok) this.events.push(Events.sceneChanged(sceneName));
    return ok;
  }

  /** Advances the clock by [deltaMs] and runs the VM until it blocks. */
  update(deltaMs: number): WaitState | null {
    this.nowMs += Math.max(deltaMs, 0);
    const w = this.vm.wait;
    if (Wait.isFrame(w)) {
      this.vm.resume();
      this.clickLatch = false;
    } else if (Wait.isUntil(w)) {
      if (this.nowMs >= w.untilMs || (this.skipping && w.skippable)) this.vm.resume();
    } else if (Wait.isClick(w)) {
      if (this.skipping && this.canSkipCurrent()) this.advanceInternal();
    }
    if (this.vm.wait === null) {
      const before = this.scene;
      this.vm.run();
      if (this.scene !== before) this.events.push(Events.sceneChanged(this.scene));
      if (this.vm.isEnded) this.events.push(Events.GAME_ENDED);
    }
    return this.vm.wait;
  }

  /** Player tap: completes the current wait (message, timed wait). */
  advance(): void {
    this.clickLatch = true;
    const w = this.vm.wait;
    if (Wait.isClick(w)) this.advanceInternal();
    else if (Wait.isUntil(w)) {
      if (w.skippable) this.vm.resume();
    }
  }

  private advanceInternal(): void {
    const l = this.currentLine;
    if (l) this.system.read.markRead(l.ref.scene, l.ref.lineNo);
    this.vm.resume();
  }

  private canSkipCurrent(): boolean {
    const l = this.currentLine;
    if (!l) return true;
    return this.skipMode === 'ALL' || this.skipUnread || this.replayMode !== 0 || this.system.read.isRead(l.ref.scene, l.ref.lineNo);
  }

  choose(index: number): void {
    if (!Wait.isChoice(this.vm.wait)) return;
    this.choices = [];
    this.vm.resume(V.i(index));
  }

  movieFinished(): void {
    if (Wait.isMovie(this.vm.wait)) this.vm.resume();
  }

  drainEvents(): EngineEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  /** Resolves a backlog/line reference to displayable text. */
  resolve(ref: LineRef): DialogueLine {
    const sc = this.store.scene(ref.scene);
    return {
      ref,
      jp: sc?.jp.rich(ref.token) ?? RICH_EMPTY,
      cn: sc?.cn?.rich(ref.token) ?? null,
      speakerJp: ref.speakerToken >= 0 ? sc?.jp.rich(ref.speakerToken) ?? null : null,
      speakerCn: ref.speakerToken >= 0 ? sc?.cn?.rich(ref.speakerToken) ?? null : null,
      read: this.replayMode !== 0 || this.system.read.isRead(ref.scene, ref.lineNo),
    };
  }

  plain(text: RichText | null, lang: TextLang, ruby = false): string {
    return text === null ? '' : this.decoder.toPlain(text, lang, ruby);
  }

  // ------------------------------------------------------------------------------- save/load

  save(thumbnailBase64: string | null = null): SaveData {
    const line = this.currentLine;
    return {
      version: 1,
      timestamp: this.clock(),
      scene: this.scene,
      previewJp: line ? this.plain(line.jp, 'JP') : '',
      previewCn: line ? this.plain(line.cn, 'CN') : '',
      vm: this.vm.snapshot(),
      stage: this.stage,
      audio: this.audio,
      message: line?.ref ?? null,
      voiceScene: this.voiceScene,
      speakerToken: this.speakerToken,
      pendingChoices: this.pendingChoiceTokens.slice(),
      backlog: this.backlogDeque.slice(-Wa2Engine.BACKLOG_SAVE),
      thumbnail: thumbnailBase64,
    };
  }

  load(data: SaveData): void {
    this.vm.restore(data.vm);
    this.stage = { ...data.stage, transition: transition('FADE', 300), serial: data.stage.serial + 1 };
    this.audio = data.audio;
    this.voiceScene = data.voiceScene;
    this.speakerToken = data.speakerToken;
    this.pendingChoiceTokens.length = 0;
    for (const t of data.pendingChoices) this.pendingChoiceTokens.push(t);
    this.currentLine = data.message ? this.resolve(data.message) : null;
    this.choices = [];
    this.backlogDeque.length = 0;
    // No spread: a hand-edited / cloud save may carry a huge array (RangeError). Keep the newest.
    const backlog = data.backlog;
    for (let i = Math.max(0, backlog.length - Wa2Engine.BACKLOG_MAX); i < backlog.length; i++) this.backlogDeque.push(backlog[i]!);
    this.events.push(Events.sceneChanged(this.scene));
    this.events.push(Events.STOP_VOICE);
    if (this.audio.bgmTrack > 0) {
      const ev = this.bgmEvent(this.audio.bgmTrack, 0, this.audio.bgmVolume);
      if (ev) this.events.push(ev);
    } else this.events.push(Events.stopBgm(0));
    for (let ch = 0; ch < 4; ch++) this.events.push(Events.stopSe(ch, 0));
    for (const k of loopKeysOf(this.audio.loops)) {
      const p = this.audio.loops[k]!;
      this.events.push(Events.playSe(k, p.first, true, p.second, 0));
    }
  }

  // ------------------------------------------------------------------------------- VmHost

  loadProgram(name: string): LscrProgram | null {
    return this.store.scene(name)?.program ?? null;
  }

  tokenString(script: string, token: number): string {
    const sc = this.store.scene(script);
    if (!sc) return '';
    return this.decoder.toPlain(sc.jp.rich(token), 'JP');
  }

  log(msg: string): void {
    if (this.logLines.length < 2000) this.logLines.push(`[${this.scene}] ${msg}`);
  }

  private textArg(v: Value | undefined): string {
    if (v === undefined) return '';
    if (v.type === 't') return this.tokenString(this.scene, v.token);
    if (v.type === 's') return v.s;
    if (v.type === 'i') return String(v.v);
    return '';
  }

  private int(args: readonly Value[], i: number, def = 0): number {
    const v = args[i];
    return v !== undefined ? LscrVm.toInt(v) : def;
  }

  private ret(v = 0): CallOutcome {
    return Outcome.ret(V.i(v));
  }

  private textToken(v: Value | undefined): number {
    return v !== undefined && v.type === 't' ? v.token : -1;
  }

  call(vm: LscrVm, op: number, _spec: FuncSpec | null, args: Value[], resume: Value | null): CallOutcome {
    switch (op) {
      // ---- messages
      case 130:
      case 131:
      case 133: {
        // SetMessage / SetMessageE / SetMessage2 (text, lineNo, flag)
        const tok = this.textToken(args[0]);
        const lineNo = this.int(args, 1, -1);
        const ref = lineRef(this.scene, tok, lineNo, this.speakerToken, this.pendingVoice);
        if (this.pendingVoice) this.events.push(Events.playVoice(this.pendingVoice));
        this.pendingVoice = null;
        this.currentLine = this.resolve(ref);
        this.backlogDeque.push(ref);
        while (this.backlogDeque.length > Wa2Engine.BACKLOG_MAX) this.backlogDeque.shift();
        this.setStage((s) => ({ ...s, windowVisible: true }));
        return this.ret();
      }
      case 132:
      case 134:
        // EndMessage / WaitMessage2: block even while skipping (update() advances one line per frame).
        if (resume !== null) return this.ret();
        return Outcome.block(Wait.CLICK);
      case 135:
      case 136:
        return this.ret();
      case 210:
      case 211:
      case 212:
      case 213:
        return this.ret(); // camera effects
      case 233:
      case 234:
        return this.ret(); // novel-mode page box
      case 144:
      case 223:
      case 145:
      case 224:
        this.speakerToken = this.textToken(args[0]);
        return this.ret();
      case 142:
        return this.ret();
      case 143:
        this.currentLine = null;
        this.speakerToken = -1;
        this.setStage((s) => ({ ...s, windowVisible: false }));
        return this.ret();
      case 220:
        this.setStage((s) => ({ ...s, novelMode: this.int(args, 0) !== 0 }));
        return this.ret();

      // ---- voice
      case 137: {
        const v = this.int(args, 1);
        this.voiceScene = v > 0 ? v : this.voiceScene;
        return this.ret();
      }
      case 138: {
        const ch = this.int(args, 0);
        const line = this.int(args, 4);
        this.pendingVoice = this.voiceRef(this.voiceScene, line, ch);
        return this.ret();
      }
      case 139: {
        const ch = this.int(args, 0);
        const line = this.int(args, 1);
        const s = this.int(args, 2);
        const sc = s > 0 ? s : this.voiceScene;
        this.pendingVoice = this.voiceRef(sc, line, ch);
        return this.ret();
      }
      case 235:
        return this.ret();
      case 140:
      case 141:
      case 215:
        if (op === 141) this.events.push(Events.STOP_VOICE);
        return this.ret();

      // ---- pictures
      case 146:
      case 147:
      case 148:
      case 149:
      case 225:
      case 226:
      case 227:
      case 228: {
        if (resume !== null) return this.ret();
        this.picture(op, args);
        const wait = this.int(args, 0) !== -1 && (!(op >= 225 && op <= 228) || this.int(args, 10, 1) !== 0);
        return !wait ? this.ret() : this.effectWait(this.int(args, 3, 30));
      }
      case 150:
      case 231: {
        if (resume !== null) {
          this.setStage((s) => ({ ...s, shake: 0 }));
          return this.ret();
        }
        const a1 = this.int(args, 1);
        const a0 = this.int(args, 0);
        const amp = a1 !== 0 ? a1 : a0 !== 0 ? a0 : 8;
        const frames = this.int(args, 2);
        const wait = op === 150 || this.int(args, 5, 1) !== 0;
        this.setStage((s) => ({ ...s, shake: amp }));
        if (frames <= 0 || !wait) return this.ret();
        const out = this.effectWait(frames);
        if (out.kind === 'ret') this.setStage((s) => ({ ...s, shake: 0 }));
        return out;
      }
      case 151:
      case 214:
        this.setStage((s) => ({ ...s, shake: 0 }));
        return this.ret();
      case 153: {
        // FB(time, r, g, b)
        const t = this.int(args, 0);
        const r = clamp(this.int(args, 1, 128), 0, 255);
        const g = clamp(this.int(args, 2, 128), 0, 255);
        const b = clamp(this.int(args, 3, 128), 0, 255);
        if (resume !== null) return this.ret();
        const ms = this.skipping || t <= 0 ? 0 : Stage.framesToMs(t);
        this.setStage((s) => ({ ...s, tint: (r << 16) | (g << 8) | b, tintFadeMs: ms }));
        return this.effectWait(t);
      }
      case 152: {
        // F(t1, t2, r, g, b)
        if (this.skipping || resume !== null) return this.ret();
        const r = clamp(this.int(args, 2, 128), 0, 255);
        const g = clamp(this.int(args, 3, 128), 0, 255);
        const b = clamp(this.int(args, 4, 128), 0, 255);
        this.setStage((s) => ({
          ...s,
          flashSerial: s.flashSerial + 1,
          flashColor: (r << 16) | (g << 8) | b,
          flashInMs: Stage.framesToMs(this.int(args, 0)),
          flashOutMs: Stage.framesToMs(this.int(args, 1)),
        }));
        return this.effectWait((this.int(args, 0) + this.int(args, 1)) | 0);
      }
      case 154:
      case 216:
        if (resume !== null) return this.ret();
        this.showSprite(op, args);
        return this.effectWait(this.int(args, 5, 15));
      case 155:
        return this.showSprite(op, args);
      case 156:
      case 157:
      case 218: {
        if (resume !== null) return this.ret();
        const ch = this.int(args, 0);
        const fade = op === 156 ? this.int(args, 2, 15) : 15;
        const tr = this.skipping || fade <= 0 ? transition('CUT', 0) : transition('FADE', Stage.framesToMs(fade));
        this.setStage((s) => ({ ...s, sprites: s.sprites.filter((it) => it.charId !== ch) }), tr);
        return op === 156 ? this.effectWait(fade) : this.ret();
      }
      case 217:
        return this.ret();
      case 170:
        this.setStage((s) => ({ ...s, timeMode: this.int(args, 0) }));
        return this.ret();
      case 171:
        this.setStage((s) => ({ ...s, chroma: this.int(args, 0) }));
        return this.ret();
      case 172: {
        const t = kotlinTrim(this.textArg(args[0]));
        const name = t.length > 0 ? t : null;
        if (name !== null && !this.assets.exists('grp', name)) this.missingAssets.add(`grp/${name}`);
        const which = this.int(args, 1);
        this.setStage((s) =>
          which === 1 ? { ...s, lut: name } : which === 2 ? { ...s, spriteEffectLut: name } : { ...s, lut: name, spriteEffectLut: name },
        );
        return this.ret();
      }
      case 173:
      case 229:
        this.setStage((s) => ({ ...s, weather: this.int(args, 0) }));
        return this.ret();
      case 174:
      case 230:
        return this.ret();
      case 175:
        this.setStage((s) => ({ ...s, weather: null }));
        return this.ret();
      case 176:
      case 177:
        return this.loadBmp(op, args);
      case 180: {
        const slot = this.int(args, 0);
        this.setStage((s) => ({ ...s, layers: s.layers.filter((it) => it.slot !== slot) }));
        return this.ret();
      }
      case 183:
        this.layer(this.int(args, 0), (l) => ({ ...l, visible: this.int(args, 1) !== 0 }));
        return this.ret();
      case 184:
        this.layer(this.int(args, 0), (l) => ({ ...l, layer: this.int(args, 1) }));
        return this.ret();
      case 185: {
        const slot = this.int(args, 0);
        const p = this.int(args, 1);
        const v = this.int(args, 2);
        this.layer(slot, (l) =>
          p === 1 ? { ...l, alpha: clamp(v, 0, 255), params: paramsWith(l.params, p, v) } : { ...l, params: paramsWith(l.params, p, v) },
        );
        return this.ret();
      }
      case 187:
        this.layer(this.int(args, 0), (l) => ({ ...l, alpha: clamp(this.int(args, 1), 0, 255) }));
        return this.ret();
      case 188:
      case 189:
        this.layer(this.int(args, 0), (l) => ({ ...l, x: this.int(args, 1), y: this.int(args, 2) }));
        return this.ret();
      case 190:
      case 191:
        this.layer(this.int(args, 0), (l) => {
          const last = args.length > 0 ? args[args.length - 1]! : V.i(100);
          const z = Math.fround(LscrVm.toNum(last) / 100.0);
          return { ...l, zoom: clamp(z, Math.fround(0.01), 100) };
        });
        return this.ret();
      case 178:
      case 179:
      case 181:
      case 182:
      case 186:
      case 192:
        return this.ret();
      case 203:
        this.setStage((s) => ({ ...s, calendar: { year: this.int(args, 0), month: this.int(args, 1), day: this.int(args, 2) } }));
        return this.ret();

      // ---- audio
      case 158:
      case 232: {
        // M(track, fade, loop, vol): also sets gflags[100 + track] = 1 (WA2.exe 0x40fb80)
        const track = this.int(args, 0);
        const fade = this.int(args, 1);
        const vol = this.int(args, 3, 255);
        if (track <= 0) {
          this.audio = { ...this.audio, bgmTrack: 0 };
          this.events.push(Events.stopBgm(Stage.framesToMs(fade)));
        } else {
          if (track >= 1 && track <= 199 && 100 + track < this.system.gflags.length) this.system.gflags[100 + track] = 1;
          this.system.bgmFlags.add(track);
          this.audio = { ...this.audio, bgmTrack: track, bgmVolume: vol };
          const ev = this.bgmEvent(track, fade, vol);
          if (ev) this.events.push(ev);
        }
        return this.ret();
      }
      case 159:
        this.audio = { ...this.audio, bgmTrack: 0 };
        this.events.push(Events.stopBgm(Stage.framesToMs(this.int(args, 0))));
        return this.ret();
      case 160:
      case 161:
      case 162:
      case 163:
        return this.ret();
      case 164: {
        const n = this.seName(this.int(args, 0));
        if (n !== null) this.events.push(Events.playSe(SE_ONESHOT_CHANNEL, n, false, this.int(args, 1, 255), 0));
        return this.ret();
      }
      case 165: {
        // SEP(ch, id, fade, loop, vol, ?)
        const ch = this.int(args, 0);
        const loop = this.int(args, 3) !== 0;
        const vol = this.int(args, 4, 255);
        const name = this.seName(this.int(args, 1));
        if (name !== null) {
          this.events.push(Events.playSe(ch, name, loop, vol, Stage.framesToMs(this.int(args, 2))));
          this.audio = { ...this.audio, loops: loopsWith(this.audio.loops, ch, loop ? { first: name, second: vol } : null) };
        }
        return this.ret();
      }
      case 166: {
        const ch = this.int(args, 0);
        this.events.push(Events.stopSe(ch, Stage.framesToMs(this.int(args, 1))));
        this.audio = { ...this.audio, loops: loopsWith(this.audio.loops, ch, null) };
        return this.ret();
      }
      case 167:
        this.events.push(Events.seVolume(this.int(args, 0), this.int(args, 1), Stage.framesToMs(this.int(args, 2))));
        return this.ret();
      case 168:
      case 169:
        return this.ret();

      // ---- movie
      case 193: {
        if (resume !== null) return this.ret();
        const stem = kotlinTrim(this.textArg(args[0]));
        if (stem.length === 0 || this.skipping) return this.ret();
        this.events.push(Events.playMovie(stem));
        return Outcome.block(Wait.movie(stem));
      }

      // ---- timing
      case 194:
      case 236: {
        if (resume !== null) return this.ret();
        const ms = Stage.framesToMs(this.int(args, 0));
        if (ms <= 0 || this.skipping) return this.ret();
        return Outcome.block(Wait.until(this.nowMs + ms));
      }
      case 195:
        this.timerBase = this.nowMs;
        return this.ret();
      case 196: {
        if (resume !== null) return this.ret();
        const target = this.timerBase + this.int(args, 0);
        if (this.nowMs >= target || this.skipping) return this.ret();
        return Outcome.block(Wait.until(target));
      }
      case 204:
        return this.ret((this.nowMs - this.timerBase) | 0);
      case 205:
      case 238:
        return this.ret(this.skipping ? 1 : 0);
      case 206:
        return this.ret(this.clickLatch ? 1 : 0);
      case 207:
        if (resume !== null) return this.ret();
        return Outcome.block(Wait.FRAME);
      case 237:
        // IfSkip: the engine stops unread skipping before choices
        if (this.skipMode !== 'OFF' && !this.skipUnread && this.skipMode !== 'ALL') this.skipMode = 'OFF';
        return this.ret(this.skipping ? 1 : 0);
      case 219:
        this.skipMode = 'OFF';
        return this.ret();

      // ---- flags
      case 197:
        vm.end();
        return Outcome.block(Wait.ENDED);
      case 198: {
        const i = this.int(args, 0);
        return this.ret(i >= 0 && i < this.system.gflags.length ? this.system.gflags[i]! : 0);
      }
      case 199: {
        const i = this.int(args, 0);
        if (i >= 0 && i < this.system.gflags.length) this.system.gflags[i] = this.int(args, 1);
        return this.ret();
      }
      case 201:
      case 202: {
        // V_Flag / H_Flag(X, Y, flag=1): mark CG stem X*10+Y as seen for the gallery
        const n = (Math.imul(this.int(args, 0), 10) + this.int(args, 1)) | 0;
        const name = `${op === 201 ? 'v' : 'h'}${pad(n, 6)}`;
        if (this.int(args, 2, 1) !== 0) this.system.cgFlags.add(name);
        else this.system.cgFlags.delete(name);
        return this.ret();
      }
      case 200:
      case 128:
      case 129:
        return this.ret();
      case 221:
        this.eroMode = this.int(args, 0);
        return this.ret(0);
      case 222:
        return this.ret(this.replayMode);

      // ---- choices
      case 208: {
        const a = args[0];
        if (a !== undefined && a.type === 't') this.pendingChoiceTokens.push(a.token);
        return this.ret();
      }
      case 209: {
        if (resume !== null) {
          this.pendingChoiceTokens.length = 0;
          this.choices = [];
          return Outcome.ret(V.i(LscrVm.toInt(resume)));
        }
        const sc = this.currentScene();
        this.choices = this.pendingChoiceTokens.map((t) => ({ token: t, jp: sc?.jp.rich(t) ?? RICH_EMPTY, cn: sc?.cn?.rich(t) ?? null }));
        if (this.skipMode === 'READ_ONLY') this.skipMode = 'OFF';
        return Outcome.block(Wait.CHOICE);
      }
    }
    this.unhandledOps.set(op, (this.unhandledOps.get(op) ?? 0) + 1);
    return this.ret();
  }

  // ------------------------------------------------------------------------------- helpers

  /** Blocking effect wait for [frames] (none while skipping). */
  private effectWait(frames: number): CallOutcome {
    const ms = Stage.framesToMs(frames);
    if (ms <= 0 || this.skipping) return this.ret();
    return Outcome.block(Wait.until(this.nowMs + ms));
  }

  private setStage(f: (s: StageState) => StageState, tr: Transition | null = null): void {
    const next = f(this.stage);
    this.stage = tr !== null ? { ...next, transition: tr, serial: this.stage.serial + 1 } : next;
  }

  private layer(slot: number, f: (l: BmpLayer) => BmpLayer): void {
    this.setStage((s) => ({ ...s, layers: s.layers.map((it) => (it.slot === slot ? f(it) : it)) }));
  }

  private voiceRef(sceneId: number, line: number, ch: number): VoiceRef | null {
    const name = `${pad(sceneId, 4)}_${pad(line, 4)}_${pad(ch, 2)}.OGG`;
    if (this.assets.audio('VOICE', name) === null) {
      this.missingAssets.add(`voice/${name}`);
      return null;
    }
    return { file: name, charId: ch };
  }

  private seName(id: number): string | null {
    for (const ext of ['WAV', 'OGG']) {
      const n = `SE_${pad(id, 4)}.${ext}`;
      if (this.assets.audio('SE', n) !== null) return n;
    }
    this.missingAssets.add(`se/SE_${pad(id, 4)}`);
    return null;
  }

  bgmEvent(track: number, fadeFrames = 0, vol = 255): EngineEvent | null {
    const a = `BGM_${pad(track, 3)}_A.OGG`;
    const b = `BGM_${pad(track, 3)}_B.OGG`;
    const single = `BGM_${pad(track, 3)}.OGG`;
    const fade = Stage.framesToMs(fadeFrames);
    if (this.assets.audio('BGM', b) !== null) return Events.playBgm(track, this.assets.audio('BGM', a) !== null ? a : null, b, fade, vol);
    if (this.assets.audio('BGM', single) !== null) return Events.playBgm(track, null, single, fade, vol);
    this.missingAssets.add(`bgm/${single}`);
    return null;
  }

  /** Background `B{X:04d}{Y:1d}{T:1d}.tga` with T = current time mode (closest earlier variant first). */
  backgroundName(x: number, y: number, time: number = this.stage.timeMode): string | null {
    const t0 = clamp(time, 0, 9);
    const order: number[] = [];
    for (let t = t0; t >= 0; t--) order.push(t);
    for (let t = t0 + 1; t <= 9; t++) order.push(t);
    for (const t of order) {
      const n = `B${pad(x, 4)}${y}${t}.tga`;
      if (this.assets.exists('bak', n)) return n;
    }
    const fallback = `B${pad(x, 4)}00.tga`;
    return this.assets.exists('bak', fallback) ? fallback : null;
  }

  /** Event CG `v%05d%1d.tga` (X is a 5-digit stem). */
  eventCgName(prefix: string, x: number, y: number): string | null {
    const candidates = [`${prefix}${pad(x, 5)}${y}.tga`, `${prefix}${pad(x, 5)}0.tga`, `${prefix}${pad(x, 6)}.tga`];
    return candidates.find((c) => this.assets.exists('grp', c)) ?? null;
  }

  /** Transition for the B/BC/V primitive (`WA2.exe` 0x4171dd). */
  private transitionFor(mode: number, frames: number): Transition {
    const ms = Stage.framesToMs(frames);
    if (ms <= 0 || this.skipping || mode === -1) return transition('CUT', 0);
    if (mode >= 128) {
      const mask = `f0${pad(mode & 0x7f, 3)}.bmp`;
      if (this.assets.exists('grp', mask)) {
        return transition('MASK', ms, mask, (mode & 0x100) !== 0, (mode & 0x800) !== 0, (mode & 0x1000) !== 0);
      }
      return transition('FADE', ms);
    }
    if (mode === 1 || (mode >= 11 && mode <= 19)) return transition('FADE', ms);
    return transition('CUT', 0);
  }

  private picture(op: number, args: readonly Value[]): void {
    const mode = this.int(args, 0);
    const x = this.int(args, 1);
    const y = this.int(args, 2);
    const frames = this.int(args, 3);
    const tr = this.transitionFor(mode, frames);
    if (op === 146 || op === 225 || op === 147 || op === 226) {
      const keepChars = op === 147 || op === 226;
      if (x < 0) {
        this.setStage((s) => s, tr);
      } else {
        const name = this.backgroundName(x, y);
        if (name === null) this.missingAssets.add(`bak/B${pad(x, 4)}${y}${this.stage.timeMode}`);
        let amp: string | null = null;
        if (name !== null) {
          const cand = `${name.slice(0, -4)}.amp`;
          if (this.assets.exists('grp', cand)) amp = cand;
        }
        if (amp === null) {
          const def = AmpLut.timeModeDefault(this.stage.timeMode);
          if (def !== null && this.assets.exists('grp', def)) amp = def;
        }
        this.setStage(
          (s) => ({ ...s, bg: name, bgDir: 'bak', spriteLut: amp, cg: null, sprites: keepChars ? s.sprites : [], layers: [] }),
          tr,
        );
      }
    } else {
      // V / V2 / H / H2: event CG (grp), clears standing sprites
      const prefix = op === 149 || op === 228 ? 'h' : 'v';
      const name = x > 0 ? this.eventCgName(prefix, x, y) : null;
      if (x > 0 && name === null) this.missingAssets.add(`grp/${prefix}${pad(x, 5)}${y}`);
      if (name !== null) {
        const dot = name.indexOf('.');
        this.system.cgFlags.add((dot >= 0 ? name.slice(0, dot) : name).toLowerCase());
      }
      this.setStage((s) => ({ ...s, cg: name, sprites: [] }), tr);
    }
  }

  /** `C(char, num, pos, 0, 0, fade=15, scale=256, bright=128)` / `CW(char, num, pos, 0, scale, bright)`. */
  private showSprite(op: number, args: readonly Value[]): CallOutcome {
    const ch = this.int(args, 0);
    const number = this.int(args, 1);
    const pos = this.int(args, 2);
    const isC = op !== 155;
    const fade = isC ? this.int(args, 5, 15) : 15;
    const scale = this.int(args, isC ? 6 : 4, 256);
    const bright = this.int(args, isC ? 7 : 5, 128);
    const prefix = Stage.CHAR_PREFIX.get(ch);
    const tr = this.skipping || fade <= 0 ? transition('CUT', 0) : transition('FADE', Stage.framesToMs(fade));
    if (prefix === undefined || number === 4000) {
      this.setStage((s) => ({ ...s, sprites: s.sprites.filter((it) => it.charId !== ch) }), tr);
      return this.ret();
    }
    const image = `${prefix}${pad(number, 6)}.tga`;
    if (!this.assets.exists('char', image)) this.missingAssets.add(`char/${image}`);
    const existing = this.stage.sprites.find((it) => it.charId === ch);
    const order = existing ? existing.order : ++this.spriteOrder;
    const sp = spriteState(ch, prefix, number, pos, image, order, scale, bright);
    this.setStage((s) => {
      const list = [...s.sprites.filter((it) => it.charId !== ch), sp];
      // Kotlin sortedBy is stable.
      const sorted = list.map((it, i) => ({ it, i })).sort((a, b) => a.it.order - b.it.order || a.i - b.i).map((e) => e.it);
      return { ...s, sprites: sorted.slice(0, 8) };
    }, tr);
    return this.ret();
  }

  private loadBmp(op: number, args: readonly Value[]): CallOutcome {
    const slot = this.int(args, 0);
    const name = kotlinTrim(this.textArg(args[1]));
    const layerNo = this.int(args, 2);
    const d = kotlinTrim(this.textArg(args[op === 177 ? 5 : 6]));
    const dir = d.length === 0 ? 'grp' : d;
    if (name.length === 0) return this.ret();
    if (!this.assets.exists(dir, name)) this.missingAssets.add(`${dir}/${name}`);
    this.setStage((s) => ({ ...s, layers: [...s.layers.filter((it) => it.slot !== slot), bmpLayer(slot, name, dir, layerNo)] }), transition('FADE', 300));
    return this.ret();
  }
}

function loopKeysOf(loops: AudioState['loops']): number[] {
  return loopKeys(loops).map(Number);
}

export { CUT };
