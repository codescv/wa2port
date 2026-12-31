import {
  emptyRichText,
  type ChoiceOption,
  type DialogueLine,
  type EngineEvent,
  type LineRef,
  type ReadTracker,
  type RichText,
  type SaveData,
  type SkipMode,
  type StageState,
  type SystemData,
  type TextItem,
  type TextLang,
  type VoiceRef,
  type Wa2EngineApi,
  type WaitState,
} from '@wa2port/engine';
import type { Yuv420Frame } from '@wa2port/movie-wasm';
import {
  createMockPlatformServices,
  WA2_APP_VERSION,
  type FolderImportProgress,
  type OtaStatus,
  type PlatformCapabilities,
  type PlatformServices,
  type StageRenderer,
  type Wa2AudioEngine,
} from '@wa2port/platform';
import {
  extractAiSentenceFromRich,
  extractOfficialCnFromRich,
  extractPlainTextFromRich,
  extractSpeakerFromRich,
  type AiBreakdownData,
  type AiTestResult,
  type BgmTrackItem,
  type CgCardEntry,
  type PakPreflightRow,
  type RubyToken,
  type SaveSlotMeta,
  type SceneReplayItem,
  type SyncConflictItem,
  type Wa2UiRuntime,
} from './types.js';

function stringToCodes(text: string): Int32Array {
  const cps: number[] = [];
  for (const ch of text) {
    cps.push(ch.codePointAt(0) ?? 32);
  }
  return Int32Array.from(cps);
}

/** Parses inline synthetic `<Rbase|reading>` tags into a contract `RichText`. */
export function makeRichText(input: string, autoRuby = true): RichText {
  const items: TextItem[] = [];
  let i = 0;
  let buf = '';
  const flush = () => {
    if (buf.length > 0) {
      items.push({ kind: 'run', codes: stringToCodes(buf), size: 30, style: 'normal' });
      buf = '';
    }
  };
  while (i < input.length) {
    if (input[i] === '\n') {
      flush();
      items.push({ kind: 'newline' });
      i += 1;
      continue;
    }
    if (input[i] === '<' && input[i + 1] === 'R') {
      const close = input.indexOf('>', i + 2);
      const bar = input.indexOf('|', i + 2);
      if (close > i + 2 && bar > i + 2 && bar < close) {
        flush();
        const base = input.slice(i + 2, bar);
        const reading = input.slice(bar + 1, close);
        items.push({
          kind: 'ruby',
          base: stringToCodes(base),
          reading: stringToCodes(reading),
          size: 30,
          auto: autoRuby,
        });
        i = close + 1;
        continue;
      }
    }
    buf += input[i]!;
    i += 1;
  }
  flush();
  return {
    items,
    isEmpty: items.length === 0,
    baseCodes: () => {
      const all: number[] = [];
      for (const it of items) {
        if (it.kind === 'run') {
          for (let k = 0; k < it.codes.length; k++) all.push(it.codes[k]!);
        } else if (it.kind === 'ruby') {
          for (let k = 0; k < it.base.length; k++) all.push(it.base[k]!);
        }
      }
      return Int32Array.from(all);
    },
  };
}

export function richTextToRubyTokens(rich: RichText): RubyToken[] {
  const tokens: RubyToken[] = [];
  let charPos = 0;
  for (const item of rich.items) {
    if (item.kind === 'run') {
      let s = '';
      for (let k = 0; k < item.codes.length; k++) s += String.fromCodePoint(item.codes[k]!);
      for (const ch of s) {
        tokens.push({ base: ch, ruby: null, startChar: charPos, endChar: charPos + ch.length });
        charPos += ch.length;
      }
    } else if (item.kind === 'ruby') {
      let base = '';
      let reading = '';
      for (let k = 0; k < item.base.length; k++) base += String.fromCodePoint(item.base[k]!);
      for (let k = 0; k < item.reading.length; k++) reading += String.fromCodePoint(item.reading[k]!);
      tokens.push({ base, ruby: reading, startChar: charPos, endChar: charPos + base.length });
      charPos += base.length;
    } else if (item.kind === 'newline' || item.kind === 'pageBreak') {
      tokens.push({ base: '\n', ruby: null, startChar: charPos, endChar: charPos });
    }
  }
  return tokens;
}

function createMemoryReadTracker(): ReadTracker {
  const map = new Map<string, Set<number>>();
  return {
    isRead(scene: string, line: number): boolean {
      return map.get(scene.toLowerCase())?.has(line) ?? false;
    },
    markRead(scene: string, line: number): void {
      const key = scene.toLowerCase();
      let set = map.get(key);
      if (!set) {
        set = new Set<number>();
        map.set(key, set);
      }
      set.add(line);
    },
    readCount(scene: string): number {
      return map.get(scene.toLowerCase())?.size ?? 0;
    },
    totalRead(): number {
      let total = 0;
      for (const s of map.values()) total += s.size;
      return total;
    },
    export(): Record<string, string> {
      const out: Record<string, string> = {};
      for (const [k, s] of map.entries()) {
        out[k] = Array.from(s).join(',');
      }
      return out;
    },
    import(data: Readonly<Record<string, string>>): void {
      map.clear();
      for (const [k, v] of Object.entries(data)) {
        const set = new Set<number>();
        for (const part of v.split(',')) {
          const n = Number(part);
          if (Number.isFinite(n)) set.add(n);
        }
        map.set(k.toLowerCase(), set);
      }
    },
  };
}

export function createMemorySystemData(): SystemData {
  const gflags = new Int32Array(1024);
  // Seed a small handful of synthetic unlocks so galleries have visible unlocked & locked items.
  gflags[80] = 1;
  gflags[300] = 1;
  gflags[313] = 1;
  gflags[101] = 1;
  gflags[102] = 1;
  gflags[104] = 1;
  gflags[160] = 1;

  const read = createMemoryReadTracker();
  const cgFlags = new Set<string>(['v100100.tga', 'v100101.tga', 'v100200.tga', 'v200100.tga']);
  const bgmFlags = new Set<number>([1, 2, 4, 60]);

  return {
    gflags,
    read,
    cgFlags,
    bgmFlags,
    toJson(): string {
      return JSON.stringify({
        gflags: Array.from(gflags),
        read: read.export(),
        cgFlags: Array.from(cgFlags),
        bgmFlags: Array.from(bgmFlags),
      });
    },
    loadJson(text: string): void {
      const parsed = JSON.parse(text) as {
        gflags?: number[];
        read?: Record<string, string>;
        cgFlags?: string[];
        bgmFlags?: number[];
      };
      if (parsed.gflags) {
        for (let i = 0; i < Math.min(gflags.length, parsed.gflags.length); i++) {
          gflags[i] = parsed.gflags[i] ?? 0;
        }
      }
      if (parsed.read) read.import(parsed.read);
      if (parsed.cgFlags) {
        cgFlags.clear();
        for (const c of parsed.cgFlags) cgFlags.add(c);
      }
      if (parsed.bgmFlags) {
        bgmFlags.clear();
        for (const b of parsed.bgmFlags) bgmFlags.add(b);
      }
    },
  };
}

interface SyntheticScriptStep {
  readonly speakerJp: string | null;
  readonly speakerCn: string | null;
  readonly jp: string;
  readonly cn: string;
  readonly voice: VoiceRef | null;
  readonly bg: string;
  readonly weather: number | null;
  readonly calendar?: { year: number; month: number; day: number };
  readonly choices?: readonly { jp: string; cn: string }[];
  readonly movieStem?: string;
}

/** 100% synthetic original sample script lines (zero copyrighted game text). */
const SYNTHETIC_SCRIPT: readonly SyntheticScriptStep[] = [
  {
    speakerJp: '雪菜',
    speakerCn: '雪菜',
    jp: '「……あ、<R雪|ゆき>だね。<R今年|ことし>の<R冬|ふゆ>も、きっと<R寒|さむ>くなるね」',
    cn: '「……啊，下雪了呢。今年的冬天，肯定也会很冷吧。」',
    voice: { file: 'SYNTH_001.OGG', charId: 1 },
    bg: 'synthetic_dusk_window',
    weather: 1,
    calendar: { year: 2007, month: 12, day: 18 },
  },
  {
    speakerJp: '和紗',
    speakerCn: '和纱',
    jp: '「<R練習|れんしゅう>の<R時間|じかん>だぞ。<R窓|まど>ばかり<R見|み>てないで、ちゃんと<R譜面|ふめん>を<R追|お>え」',
    cn: '「到练习时间了。别光盯着窗外看，好好跟上乐谱。」',
    voice: { file: 'SYNTH_002.OGG', charId: 2 },
    bg: 'synthetic_music_room',
    weather: null,
  },
  {
    speakerJp: null,
    speakerCn: null,
    jp: '<R夕方|ゆうがた>の<R音楽室|おんがくしつ>に<R鳴|な>り<R響|ひび>くピアノの<R音|おと>は、<R冷|つめ>たい<R空気|くうき>を<R少|すこ>しだけ<R温|あたた>めてくれた。\nいつまでもこの<R放課後|ほうかご>が<R続|つづ>けばいいと、そんな<R願|ねが>いを<R胸|むね>に<R秘|ひ>めながら、<R俺|おれ>は<R弦|げん>を<R押|お>さえ<R直|なお>した。',
    cn: '傍晚音乐室里回荡的钢琴声，让冰冷的空气稍微温暖了一些。\n怀着“如果这样的放学后能永远持续下去就好了”的心愿，我重新按住了琴弦。',
    voice: null,
    bg: 'synthetic_music_room_sunset',
    weather: 1,
  },
  {
    speakerJp: '雪菜',
    speakerCn: '雪菜',
    jp: '「ねぇ、この<R次|つぎ>はどの<R曲|きょく>から<R合|あ>わせようか？」',
    cn: '「呐，接下来我们先合练哪一首曲子呢？」',
    voice: { file: 'SYNTH_004.OGG', charId: 1 },
    bg: 'synthetic_music_room_sunset',
    weather: null,
    choices: [
      { jp: 'アコースティックの<R伴奏|ばんそう>から<R確認|かくにん>する', cn: '先从原声伴奏部分开始确认' },
      { jp: 'サビの<R転調|てんちょう>パートを<R通|とお>して<R弾|ひ>く', cn: '直接合练副歌的转调段落' },
    ],
  },
  {
    speakerJp: '和紗',
    speakerCn: '和纱',
    jp: '「よし、<R今|いま>の<R感|かん>じを<R忘|わす>れるな。<R本番|ほんばん>まであと<R少|すこ>しだ」',
    cn: '「好，别忘了刚才的感觉。离正式演出只剩一点时间了。」',
    voice: { file: 'SYNTH_005.OGG', charId: 2 },
    bg: 'synthetic_snow_evening',
    weather: 1,
    movieStem: 'mv000',
  },
];

function makeInitialStage(bg: string, weather: number | null, calendar: { year: number; month: number; day: number } | null, serial: number): StageState {
  return {
    bg,
    bgDir: 'bak',
    spriteLut: null,
    cg: null,
    sprites: [],
    layers: [],
    lut: null,
    spriteEffectLut: null,
    chroma: 0,
    timeMode: 0,
    weather,
    overlayColor: 0,
    overlayFadeMs: 0,
    tint: 0x808080,
    tintFadeMs: 0,
    flashSerial: 0,
    flashColor: 0,
    flashInMs: 0,
    flashOutMs: 0,
    shake: 0,
    transition: { kind: 'FADE', durationMs: 320, mask: null, reverse: false, flipX: false, flipY: false },
    serial,
    windowVisible: true,
    novelMode: false,
    calendar,
  };
}

export function generateSyntheticSvgDataUrl(label: string, subtitle: string, hue: number, w = 320, h = 180): string {
  const hue2 = (hue + 34) % 360;
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    '<defs>',
    `<linearGradient id="g" x1="0" y1="0" x2="0" y2="1">`,
    `<stop offset="0%" stop-color="hsl(${hue},44%,24%)"/>`,
    `<stop offset="65%" stop-color="hsl(${hue2},40%,14%)"/>`,
    `<stop offset="100%" stop-color="#070b14"/>`,
    '</linearGradient>',
    '</defs>',
    `<rect width="${w}" height="${h}" fill="url(#g)"/>`,
    `<circle cx="${Math.round(w * 0.78)}" cy="${Math.round(h * 0.28)}" r="${Math.round(h * 0.16)}" fill="hsla(${hue},75%,82%,0.16)"/>`,
    `<path d="M0 ${Math.round(h * 0.78)} Q ${Math.round(w * 0.35)} ${Math.round(h * 0.65)} ${w} ${Math.round(h * 0.74)} L ${w} ${h} L 0 ${h} Z" fill="rgba(11,16,32,0.55)"/>`,
    `<text x="16" y="28" fill="#f2f5fa" font-family="sans-serif" font-size="14" font-weight="600">${label}</text>`,
    `<text x="16" y="46" fill="#9fc6ff" font-family="monospace" font-size="11">${subtitle}</text>`,
    '</svg>',
  ].join('');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function createMockStageRenderer(): StageRenderer {
  let canvas: HTMLCanvasElement | null = null;
  let currentStage: StageState = makeInitialStage('synthetic_dusk_window', 1, null, 0);

  const draw2d = (target: HTMLCanvasElement, nowMs: number) => {
    const ctx = target.getContext('2d');
    if (!ctx) return;
    const w = target.width || 1280;
    const h = target.height || 720;
    const bgHash = (currentStage.bg ?? 'default').split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const hue = 208 + (bgHash % 38);

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, `hsl(${hue}, 44%, 22%)`);
    grad.addColorStop(0.58, `hsl(${(hue + 14) % 360}, 38%, 13%)`);
    grad.addColorStop(1, '#080c18');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle winter horizon & architectural window framing (procedural, zero assets)
    ctx.fillStyle = 'rgba(159, 198, 255, 0.10)';
    ctx.beginPath();
    ctx.arc(w * 0.74, h * 0.28, h * 0.16, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(159, 198, 255, 0.14)';
    ctx.lineWidth = Math.max(2, w / 480);
    ctx.strokeRect(w * 0.08, h * 0.08, w * 0.84, h * 0.74);
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h * 0.08);
    ctx.lineTo(w * 0.5, h * 0.82);
    ctx.moveTo(w * 0.08, h * 0.52);
    ctx.lineTo(w * 0.92, h * 0.52);
    ctx.stroke();

    // Soft character silhouette placeholder
    ctx.fillStyle = 'rgba(20, 32, 58, 0.52)';
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.34, h * 0.09, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.68, h * 0.17, h * 0.25, 0, Math.PI, Math.PI * 2);
    ctx.fill();

    // Snow flakes when stage.weather != null
    if (currentStage.weather !== null) {
      ctx.fillStyle = 'rgba(242, 245, 250, 0.55)';
      const t = nowMs * 0.035;
      for (let i = 0; i < 42; i++) {
        const sx = ((i * 97 + Math.sin(t * 0.04 + i) * 28) % w + w) % w;
        const sy = ((i * 53 + t * (0.7 + (i % 4) * 0.25)) % h + h) % h;
        const r = 1.5 + (i % 3);
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };

  return {
    attach(c: HTMLCanvasElement): void {
      canvas = c;
      if (!canvas.width) canvas.width = 1280;
      if (!canvas.height) canvas.height = 720;
      draw2d(canvas, 0);
    },
    detach(): void {
      canvas = null;
    },
    async setStage(stage: StageState): Promise<void> {
      currentStage = stage;
      if (canvas) draw2d(canvas, performance.now());
    },
    renderFrame(nowMs: number): void {
      if (canvas) draw2d(canvas, nowMs);
    },
    renderMovieFrame(_frame: Yuv420Frame): void {},
    clearMovieFrame(): void {},
    captureThumbnail(): string | null {
      if (typeof navigator !== 'undefined' && navigator.userAgent.includes('jsdom')) {
        return null;
      }
      try {
        const off = document.createElement('canvas');
        off.width = 320;
        off.height = 180;
        const ctx = off.getContext('2d');
        if (!ctx) return null;
        draw2d(off, 0);
        const dataUrl = off.toDataURL('image/jpeg', 0.8);
        const comma = dataUrl.indexOf(',');
        return comma >= 0 ? dataUrl.slice(comma + 1) : null;
      } catch {
        return null;
      }
    },
    trimMemory(_targetBytes: number): void {},
    getMemoryStats() {
      return { gpuBytes: 4 * 1024 * 1024, cpuBytes: 1024 * 1024, budgetBytes: 128 * 1024 * 1024, textureCount: 3 };
    },
  };
}

export function createMockAudioEngine(): Wa2AudioEngine {
  let voicePlaying = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    async unlock(): Promise<void> {},
    setVolumes(_bgm: number, _se: number, _voice: number): void {},
    handle(event: EngineEvent): void {
      if (event.kind === 'PlayVoice') {
        voicePlaying = true;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          voicePlaying = false;
        }, 1200);
      } else if (event.kind === 'StopVoice') {
        voicePlaying = false;
        if (timer) clearTimeout(timer);
      }
    },
    replayVoice(_ref: VoiceRef): void {
      voicePlaying = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        voicePlaying = false;
      }, 1200);
    },
    get isVoicePlaying(): boolean {
      return voicePlaying;
    },
    pause(): void {
      voicePlaying = false;
    },
    resume(): void {},
    stopAll(): void {
      voicePlaying = false;
    },
    getMemoryStats() {
      return { pcmLruBytes: 0, streamRingBytes: 0, budgetBytes: 48 * 1024 * 1024 };
    },
    dispose(): void {
      if (timer) clearTimeout(timer);
    },
  };
}

export function createMockEngine(system: SystemData): Wa2EngineApi {
  let scene = '1001';
  let stepIndex = 0;
  let serial = 1;
  let replayMode = 0;
  let eroMode = 0;
  let skipMode: SkipMode = 'OFF';
  let skipUnread = false;
  let ended = false;
  let pendingEvents: EngineEvent[] = [];
  let backlog: LineRef[] = [];
  let wait: WaitState | null = { type: 'com.wa2port.core.script.WaitState.Click' };
  let stage: StageState = makeInitialStage(SYNTHETIC_SCRIPT[0]!.bg, SYNTHETIC_SCRIPT[0]!.weather, SYNTHETIC_SCRIPT[0]!.calendar ?? null, serial);

  const buildLine = (sc: string, idx: number): DialogueLine => {
    const step = SYNTHETIC_SCRIPT[idx % SYNTHETIC_SCRIPT.length]!;
    const ref: LineRef = {
      scene: sc,
      token: idx + 1,
      lineNo: idx + 1,
      speakerToken: step.speakerJp ? idx + 100 : 0,
      voice: step.voice,
    };
    return {
      ref,
      jp: makeRichText(step.jp, true),
      cn: makeRichText(step.cn, false),
      speakerJp: step.speakerJp ? makeRichText(step.speakerJp, false) : null,
      speakerCn: step.speakerCn ? makeRichText(step.speakerCn, false) : null,
      read: system.read.isRead(sc, idx + 1),
    };
  };

  let currentLine: DialogueLine | null = buildLine(scene, stepIndex);
  let choices: ChoiceOption[] = [];

  const applyStep = (idx: number, pushBacklog: boolean) => {
    stepIndex = idx % SYNTHETIC_SCRIPT.length;
    const step = SYNTHETIC_SCRIPT[stepIndex]!;
    serial += 1;
    stage = makeInitialStage(step.bg, step.weather, step.calendar ?? null, serial);
    const line = buildLine(scene, stepIndex);
    currentLine = line;
    system.read.markRead(scene, line.ref.lineNo);
    if (pushBacklog) {
      backlog = [...backlog, line.ref].slice(-120);
    }
    if (step.voice) {
      pendingEvents.push({ kind: 'PlayVoice', voice: step.voice });
    }
    if (step.choices && step.choices.length > 0) {
      choices = step.choices.map((c, ci) => ({
        token: ci + 1,
        jp: makeRichText(c.jp, true),
        cn: makeRichText(c.cn, false),
      }));
      wait = { type: 'com.wa2port.core.script.WaitState.Choice' };
    } else {
      choices = [];
      wait = { type: 'com.wa2port.core.script.WaitState.Click' };
    }
  };

  return {
    start(sceneName: string): boolean {
      scene = sceneName;
      replayMode = 0;
      ended = false;
      backlog = [];
      pendingEvents = [{ kind: 'SceneChanged', scene: sceneName }];
      applyStep(0, true);
      return true;
    },
    startReplay(slotNumber: number, fallbackScript?: string): boolean {
      replayMode = slotNumber;
      scene = fallbackScript ?? '9999';
      ended = false;
      backlog = [];
      pendingEvents = [{ kind: 'SceneChanged', scene }];
      applyStep(0, true);
      return true;
    },
    update(_deltaMs: number): WaitState | null {
      return wait;
    },
    advance(): void {
      if (ended || choices.length > 0) return;
      const curStep = SYNTHETIC_SCRIPT[stepIndex % SYNTHETIC_SCRIPT.length]!;
      if (curStep.movieStem && wait?.type !== 'com.wa2port.core.script.WaitState.Movie') {
        wait = { type: 'com.wa2port.core.script.WaitState.Movie', name: curStep.movieStem };
        pendingEvents.push({ kind: 'PlayMovie', stem: curStep.movieStem });
        return;
      }
      applyStep(stepIndex + 1, true);
    },
    choose(_index: number): void {
      if (choices.length === 0) return;
      choices = [];
      applyStep(stepIndex + 1, true);
    },
    movieFinished(): void {
      if (wait?.type === 'com.wa2port.core.script.WaitState.Movie') {
        applyStep(stepIndex + 1, true);
      }
    },
    drainEvents(): EngineEvent[] {
      const out = pendingEvents;
      pendingEvents = [];
      return out;
    },
    resolve(ref: LineRef): DialogueLine {
      return buildLine(ref.scene, Math.max(0, ref.lineNo - 1));
    },
    plain(text: RichText | null, _lang: TextLang, _ruby?: boolean): string {
      return extractPlainTextFromRich(text);
    },
    save(thumbnailBase64?: string | null): SaveData {
      const jp = currentLine ? extractPlainTextFromRich(currentLine.jp) : '';
      const cn = currentLine ? extractPlainTextFromRich(currentLine.cn) : '';
      return {
        version: 1,
        timestamp: Date.now(),
        scene,
        previewJp: jp,
        previewCn: cn,
        vm: {
          script: scene,
          pc: stepIndex,
          callStack: [],
          switchStack: [],
          globals: [],
          locals: {},
          wait,
        },
        stage,
        audio: { bgmTrack: 4, bgmVolume: 255, loops: {} },
        message: currentLine?.ref ?? null,
        voiceScene: 0,
        speakerToken: currentLine?.ref.speakerToken ?? 0,
        pendingChoices: choices.map((c) => c.token),
        backlog: [...backlog],
        thumbnail: thumbnailBase64 ?? null,
      };
    },
    load(data: SaveData): void {
      scene = data.scene;
      stepIndex = data.vm.pc % SYNTHETIC_SCRIPT.length;
      stage = data.stage;
      backlog = [...data.backlog];
      ended = false;
      applyStep(stepIndex, false);
    },
    get scene() {
      return scene;
    },
    get stage() {
      return stage;
    },
    get currentLine() {
      return currentLine;
    },
    get choices() {
      return choices;
    },
    get backlog() {
      return backlog;
    },
    get wait() {
      return wait;
    },
    get isEnded() {
      return ended;
    },
    get willAutoAdvance() {
      return false;
    },
    get skipMode() {
      return skipMode;
    },
    set skipMode(v: SkipMode) {
      skipMode = v;
    },
    get skipUnread() {
      return skipUnread;
    },
    set skipUnread(v: boolean) {
      skipUnread = v;
    },
    get replayMode() {
      return replayMode;
    },
    set replayMode(v: number) {
      replayMode = v;
    },
    get eroMode() {
      return eroMode;
    },
    set eroMode(v: number) {
      eroMode = v;
    },
    system,
  };
}

export function buildSyntheticCgCatalog(): readonly CgCardEntry[] {
  // Exact 149 cards (27 IC + 122 CC/Coda) matching WA2.exe card count with zero game assets.
  const cards: CgCardEntry[] = [];
  for (let i = 0; i < 149; i++) {
    const isIc = i < 27;
    const prefix = isIc ? 100100 + i * 100 : 200100 + (i - 27) * 100;
    const id = `v${prefix}`;
    const varCount = (i % 3) + 1;
    const variations = Array.from({ length: varCount }, (_, v) => `v${prefix + v}.tga`);
    cards.push({
      id,
      record: i,
      category: isIc ? 'IC' : 'CC',
      variations,
      accentHue: (195 + i * 17) % 360,
    });
  }
  return cards;
}

export function buildSyntheticBgmCatalog(): readonly BgmTrackItem[] {
  // Exact 63 tracks: Page 1 (1..31), Page 2 (32..63) — zero copyrighted strings.
  return Array.from({ length: 63 }, (_, i) => {
    const slotNumber = i + 1;
    const page = slotNumber <= 31 ? 'PAGE_1' : 'PAGE_2';
    const bgmId = slotNumber === 1 ? 4 : slotNumber === 32 ? 60 : slotNumber;
    return {
      slotNumber,
      bgmId,
      page,
      titleJp: `WA2 Sound Track #${String(slotNumber).padStart(2, '0')} · ${page === 'PAGE_1' ? 'Winter Prelude' : 'Snow Epilogue'}`,
      creditsJp: page === 'PAGE_1' ? 'Synthetic Audio Catalog · Page 1' : 'Synthetic Audio Catalog · Page 2',
      hasIntroLoop: slotNumber % 2 === 1,
    };
  });
}

export function buildSyntheticReplayCatalog(): readonly SceneReplayItem[] {
  // Exact 24 replay slots: 1 IC, 13 CC, 10 CODA via 9999.bnr dispatcher.
  const heroines = [
    { jp: '冬馬かずさ', cn: '冬马和纱' },
    { jp: '小木曽雪菜', cn: '小木曾雪菜' },
    { jp: '杉浦小春', cn: '杉浦小春' },
    { jp: '和泉千晶', cn: '和泉千晶' },
    { jp: '風岡麻理', cn: '风冈麻理' },
  ] as const;
  return Array.from({ length: 24 }, (_, i) => {
    const slotNumber = i + 1;
    const category = slotNumber === 1 ? 'IC' : slotNumber <= 14 ? 'CC' : 'CODA';
    const gflagId = slotNumber === 1 ? 80 : 298 + slotNumber;
    const h = heroines[i % heroines.length]!;
    return {
      slotNumber,
      scriptName: slotNumber === 1 ? '1012_030_2' : slotNumber <= 14 ? `${2030 + slotNumber}` : `${3000 + slotNumber}`,
      gflagId,
      thumbCgId: (category === 'IC' ? 100000 : 200000) + slotNumber * 100,
      category,
      heroineJp: h.jp,
      heroineCn: h.cn,
      titleJp: `回想シーン #${String(slotNumber).padStart(2, '0')} (${category})`,
      titleCn: `场景回想 #${String(slotNumber).padStart(2, '0')} (${category})`,
      accentHue: (205 + i * 19) % 360,
    };
  });
}

export function buildSyntheticPreflightRows(present = true): readonly PakPreflightRow[] {
  const mk = (
    id: string,
    fileName: string,
    descKey: PakPreflightRow['descKey'],
    required: boolean,
    sizeMb: number,
    entries: number,
    isPresent: boolean,
  ): PakPreflightRow => ({
    id,
    fileName,
    descKey,
    required,
    present: isPresent,
    sizeBytes: isPresent ? Math.round(sizeMb * 1024 * 1024) : 0,
    entryCount: isPresent ? entries : 0,
    detail: isPresent ? `KCAP · ${entries} entries · ${sizeMb.toFixed(1)} MB` : 'Missing',
  });

  return [
    mk('script', 'script.pak', 'pakDescScriptJp', true, 5.2, 187, present),
    mk('ck-gal', 'ck-gal.pak', 'pakDescScriptCn', false, 4.9, 187, present),
    mk('bak', 'bak.pak', 'pakDescBak', true, 184.0, 412, present),
    mk('grp', 'grp.pak', 'pakDescGrp', true, 420.5, 920, present),
    mk('char', 'char.pak', 'pakDescChar', true, 512.0, 1280, present),
    mk('bgm', 'BGM.PAK', 'pakDescBgm', true, 390.2, 108, present),
    mk('se', 'SE.PAK', 'pakDescSe', true, 165.4, 1132, present),
    mk('font', 'fnt.pak / fon.pak', 'pakDescFont', true, 8.4, 12, present),
    mk('voice', 'VOICE.PAK', 'pakDescVoice', false, 2410.0, 18420, present),
    mk('ic', 'IC/*.pak', 'pakDescIc', false, 640.0, 8, present),
    mk('mv', 'mv*.pak', 'pakDescMovies', false, 1520.0, 32, present),
  ];
}

export interface CreateMockRuntimeOptions {
  readonly platformCapabilities?: Partial<PlatformCapabilities>;
  readonly platform?: PlatformServices;
  readonly assetsReady?: boolean;
  readonly otaStatus?: OtaStatus | null;
}

export function createMockUiRuntime(options: CreateMockRuntimeOptions = {}): Wa2UiRuntime {
  const platform =
    options.platform ??
    createMockPlatformServices({
      platform: 'web',
      supportsNativeOta: false,
      supportsApkUpdate: false,
      supportsOrientationLock: false,
      supportsImmersiveMode: false,
      supportsNativeFeedbackSheet: false,
      supportsNativeFeedbackEmail: false,
      supportsCorsBypassHttp: false,
      defaultGoogleClientId: '',
      ...options.platformCapabilities,
    });

  const system = createMemorySystemData();
  const engine = createMockEngine(system);
  const renderer = createMockStageRenderer();
  const audio = createMockAudioEngine();
  const cgCatalog = buildSyntheticCgCatalog();
  const bgmCatalog = buildSyntheticBgmCatalog();
  const replayCatalog = buildSyntheticReplayCatalog();
  const assetsReady = options.assetsReady ?? true;

  const initialOtaStatus: OtaStatus | null =
    options.otaStatus !== undefined
      ? options.otaStatus
      : platform.capabilities.supportsNativeOta
        ? {
            bundledVersion: WA2_APP_VERSION,
            activeWebVersion: WA2_APP_VERSION,
            pendingWebVersion: null,
            nativeBridgeVersion: 1,
            state: 'bundled',
            lastError: null,
          }
        : null;

  return {
    platform,
    engine,
    renderer,
    audio,
    cgCatalog,
    bgmCatalog,
    replayCatalog,
    initialPreflight: buildSyntheticPreflightRows(assetsReady),
    initialResourceLabel: assetsReady
      ? platform.capabilities.platform === 'android'
        ? '/Android/data/com.wa2port.android/files/wa2'
        : platform.capabilities.platform === 'ios'
          ? 'On My iPhone / WA2Port / wa2'
          : 'Local Folder: WA2 (Zero-Copy FSA)'
      : null,
    initialOtaStatus,
    getCgPreviewUrl(card, variationIndex) {
      const file = card.variations[variationIndex] ?? card.id;
      return generateSyntheticSvgDataUrl(
        `${card.id} · ${card.category}`,
        `${file} (${variationIndex + 1}/${card.variations.length})`,
        (card.accentHue + variationIndex * 22) % 360,
      );
    },
    getReplayPreviewUrl(item) {
      return generateSyntheticSvgDataUrl(
        `#${String(item.slotNumber).padStart(2, '0')} ${item.heroineCn}`,
        `${item.scriptName}.bnr · ${item.category}`,
        item.accentHue,
      );
    },
    async explainLine(line, opts): Promise<AiBreakdownData> {
      const jpText = extractAiSentenceFromRich(line.jp).text;
      const cnText = extractOfficialCnFromRich(line.cn) ?? '';
      const speakerJp = extractSpeakerFromRich(line.speakerJp);
      const speakerCn = extractSpeakerFromRich(line.speakerCn);
      const ruby = richTextToRubyTokens(line.jp);
      const source = !opts.forceOnline && opts.hasOfflinePack ? 'offline-pack' : opts.forceOnline ? 'online' : 'cached';

      // AI output strictly stays Simplified Chinese per spec!
      const len = jpText.length;
      const split1 = Math.max(1, Math.min(len, Math.floor(len * 0.45)));
      const surface1 = jpText.slice(0, split1);
      const surface2 = jpText.slice(split1) || jpText;
      return {
        lineKey: `${line.ref.scene}:${line.ref.token}`,
        jpText,
        cnText: cnText || null,
        speakerJp,
        speakerCn,
        ruby,
        translationCn: cnText || '这是一句带有细腻冬季氛围的日常日语台词。',
        literalCn: '字面结构：场景感受陈述 + 语气助词确认共鸣。',
        chunks: [
          {
            id: 'c1',
            surface: surface1,
            startChar: 0,
            endChar: split1,
            textbookForm: '雪が降っていますね。',
            spokenEvolution: '「雪だね」省略了动词「降る」，用断定助动词「だ」+ 终助词「ね」直接表达眼前发现。',
            formality: 2,
            explanationCn: '日常熟人之间的自然口语，语气轻柔并寻求对方共鸣。',
          },
          {
            id: 'c2',
            surface: surface2,
            startChar: split1,
            endChar: len,
            textbookForm: '今年の冬も、きっと寒くなりますね。',
            spokenEvolution: '句尾使用简体「〜くなるね」替代敬体「〜くなりますね」，拉近对话距离。',
            formality: 2,
            explanationCn: '形容词连用形「寒く」+「なる」表示气候变化趋势，「きっと」加强推测语气。',
          },
        ],
        vocab: [
          { word: '今年', reading: 'ことし', partOfSpeech: '名词', meaningCn: '今年' },
          { word: '寒くなる', reading: 'さむくなる', partOfSpeech: '连语', meaningCn: '变冷' },
          { word: 'きっと', reading: 'きっと', partOfSpeech: '副词', meaningCn: '一定、肯定' },
        ],
        grammar: [
          {
            pattern: '形容词い → く + なる',
            meaningCn: '表示状态自然变化为“变得……”',
            nuanceCn: '常与「きっと」搭配用于对即将到来的季节或心情作出预测。',
          },
          {
            pattern: '终助词「ね」',
            meaningCn: '征求认同、共享当下感受',
            nuanceCn: '在冬日场景对话中带有柔和、亲近的情感温度。',
          },
        ],
        source,
      };
    },
    async askFollowUp(question, _data, personaId): Promise<string> {
      // AI output always stays Simplified Chinese.
      const voiceNote =
        personaId === 'kazusa'
          ? '听好了，这句的重点是语气干脆自然，不要死背课本敬体。'
          : personaId === 'setsuna'
            ? '这个问题问得很细致呢，我们一步步来看这里的语气差别吧。'
            : '结合当前语境，这里的表达强调的是说话人与听话人之间的亲近感。';
      return `${voiceNote}针对你问的「${question}」，在口语中常省略主语与明显动词，只保留核心名词与终助词「ね」来传达情绪。`;
    },
    async testAiConnection(model): Promise<AiTestResult> {
      return { ok: true, model, latencyMs: 142, message: 'OK (200)' };
    },
    async importFolderMock(onProgress: (p: FolderImportProgress) => void): Promise<readonly PakPreflightRow[]> {
      onProgress({
        transferId: 'game-folder-import',
        phase: 'scanning',
        currentFile: '',
        filesDone: 0,
        filesTotal: 11,
        bytesDone: 0,
        bytesTotal: 6_200_000_000,
      });
      onProgress({
        transferId: 'game-folder-import',
        phase: 'copying',
        currentFile: 'script.pak',
        filesDone: 6,
        filesTotal: 11,
        bytesDone: 3_100_000_000,
        bytesTotal: 6_200_000_000,
      });
      onProgress({
        transferId: 'game-folder-import',
        phase: 'done',
        currentFile: 'mv*.pak',
        filesDone: 11,
        filesTotal: 11,
        bytesDone: 6_200_000_000,
        bytesTotal: 6_200_000_000,
      });
      return buildSyntheticPreflightRows(true);
    },
    createDemoConflict(localSlot: SaveSlotMeta | null): SyncConflictItem {
      const now = Date.now();
      return {
        id: 'conflict-slot-01',
        relativePath: 'saves/slot_01.json',
        displayLabel: 'No.01',
        reason: 'Local and cloud modified independently beyond 5s tie guard',
        local: {
          exists: true,
          timestampMs: localSlot?.timestamp ?? now - 120_000,
          timestampReliable: true,
          scene: localSlot?.scene ?? '1001',
          previewJp: localSlot?.previewJp ?? '「……あ、雪だね。今年の冬も、きっと寒くなるね」',
          previewCn: localSlot?.previewCn ?? '「……啊，下雪了呢。今年的冬天，肯定也会很冷吧。」',
          thumbnailBase64: localSlot?.thumbnail ?? null,
          isLocked: localSlot?.locked ?? true,
        },
        remote: {
          exists: true,
          timestampMs: now - 45_000,
          timestampReliable: true,
          scene: '1002',
          previewJp: '「練習の時間だぞ。窓ばかり見てないで、ちゃんと譜面を追え」',
          previewCn: '「到练习时间了。别光盯着窗外看，好好跟上乐谱。」',
          thumbnailBase64: generateSyntheticSvgDataUrl('Scene 1002 · Cloud', 'Music Room Sunset', 248),
          isLocked: false,
        },
      };
    },
  };
}
