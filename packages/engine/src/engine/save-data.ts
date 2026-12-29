import type {
  AudioState,
  BmpLayer,
  CalendarCard,
  LineRef,
  ReadTracker as ReadTrackerApi,
  SaveData,
  SpriteState,
  StageState,
  SystemData as SystemDataApi,
  SystemDataJson,
  Transition,
  VoiceRef,
} from './types.js';
import type { CallFrame, SwitchFrame, Value, VmSnapshot, WaitState } from '../script/types.js';
import type { TransitionKind } from '../text/types.js';
import { BitSet } from '../util/bitset.js';
import { base64Decode, base64Encode } from '../util/base64.js';
import { JHashMap, keyOrderOf, withKeyOrder } from '../util/jhashmap.js';
import {
  J,
  JsonArray,
  JsonNull,
  JsonObject,
  JsonPrimitive,
  ObjReader,
  asArray,
  asObject,
  booleanOrNull,
  contentOrNull,
  decInt,
  fail,
  intOrNull,
  isNullEl,
  jfloat,
  longOrNull,
  parseJson,
} from '../util/kjson.js';
import type { JsonElement } from '../util/json.js';
import { floatToIntBits, intBitsToFloat } from '../util/kt.js';
import { DEFAULT_STAGE, NEUTRAL_TINT } from './stage-state.js';

/** Number of global flags in `WA2.exe` (`0x521930`, `Sys.sav` offset `0x268480`: 1024 `i32`s). */
export const GFLAG_COUNT = 1024;

/** Persistent per-scene "already read" bitsets indexed by message line number (port of `ReadTracker`). */
export class ReadTracker implements ReadTrackerApi {
  private readonly sets = JHashMap.strings<BitSet>();

  isRead(scene: string, line: number): boolean {
    return line >= 0 && this.sets.get(scene.toLowerCase())?.get(line) === true;
  }

  markRead(scene: string, line: number): void {
    if (line < 0) return;
    const k = scene.toLowerCase();
    let b = this.sets.get(k);
    if (!b) {
      b = new BitSet();
      this.sets.set(k, b);
    }
    b.set(line);
  }

  readCount(scene: string): number {
    return this.sets.get(scene.toLowerCase())?.cardinality() ?? 0;
  }

  totalRead(): number {
    let n = 0;
    for (const b of this.sets.values()) n += b.cardinality();
    return n;
  }

  /** Base64 of `BitSet.toByteArray()` per scene (in `java.util.HashMap` iteration order). */
  export(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.exportEntries()) out[k] = v;
    return out;
  }

  /** Ordered export entries (`HashMap` order) for the canonical JSON writer. */
  exportEntries(): Array<[string, string]> {
    return this.sets.entriesInOrder().map(([k, b]) => [k, base64Encode(b.toByteArray())]);
  }

  import(data: Readonly<Record<string, string>>): void {
    this.sets.clear();
    for (const [k, v] of Object.entries(data)) this.sets.set(k.toLowerCase(), BitSet.valueOf(base64Decode(v)));
  }
}

/** Parses a `system.json` text into [SystemDataJson] (kotlinx `decodeFromString`, unknown keys ignored). */
export function parseSystemDataJson(text: string): SystemDataJson {
  const r = ObjReader.of(parseJson(text), '');
  return {
    gflags: r.list('gflags', (e, p) => decInt(e, p), []),
    read: r.nested('read', (e, p) => {
      const o = asObject(e, p);
      const m: Record<string, string> = {};
      for (const [k, v] of o.map) {
        if (!(v instanceof JsonPrimitive) || !v.isString) fail(`${p}.${k}`, 'String literal should be quoted');
        m[k] = v.content;
      }
      return m;
    }, { def: {} }),
    cgFlags: r.list('cgFlags', (e, p) => {
      if (!(e instanceof JsonPrimitive) || !e.isString) fail(p, 'String literal should be quoted');
      return e.content;
    }, []),
    bgmFlags: r.list('bgmFlags', (e, p) => decInt(e, p), []),
  };
}

/** Canonical compact JSON of [SystemDataJson] (field order `gflags, read, cgFlags, bgmFlags`). */
export function systemDataJsonToString(d: SystemDataJson, readEntries?: ReadonlyArray<readonly [string, string]>): string {
  const read = readEntries ?? Object.entries(d.read);
  return J.obj([
    ['gflags', J.arr(d.gflags.map((v) => J.int(v)))],
    ['read', J.obj(read.map(([k, v]) => [k, J.str(v)] as const))],
    ['cgFlags', J.arr(d.cgFlags.map((v) => J.str(v)))],
    ['bgmFlags', J.arr(d.bgmFlags.map((v) => J.int(v)))],
  ]).toString();
}

/** Global, save-independent data (`Sys.sav` equivalent; port of `SystemData`). */
export class SystemData implements SystemDataApi {
  readonly gflags = new Int32Array(GFLAG_COUNT);
  readonly read = new ReadTracker();
  readonly cgFlags = new Set<string>();
  readonly bgmFlags = new Set<number>();

  toJson(): string {
    return systemDataJsonToString(
      { gflags: Array.from(this.gflags), read: {}, cgFlags: [...this.cgFlags], bgmFlags: [...this.bgmFlags] },
      this.read.exportEntries(),
    );
  }

  loadJson(text: string): void {
    const d = parseSystemDataJson(text);
    this.gflags.fill(0);
    d.gflags.forEach((v, i) => {
      if (i < this.gflags.length) this.gflags[i] = v;
    });
    this.read.import(d.read);
    this.cgFlags.clear();
    for (const c of d.cgFlags) this.cgFlags.add(c);
    this.bgmFlags.clear();
    for (const b of d.bgmFlags) this.bgmFlags.add(b);
    // Sync legacy bgmFlags into gflags[100 + id].
    for (const id of this.bgmFlags) {
      if (id >= 1 && id <= 199 && 100 + id < this.gflags.length) this.gflags[100 + id] = 1;
    }
  }
}

export const DEFAULT_AUDIO: AudioState = { bgmTrack: 0, bgmVolume: 255, loops: {} };

// ============================================================================ canonical encoder

const WAIT_PREFIX = 'com.wa2port.core.script.WaitState.';

function valueJson(v: Value): JsonObject {
  switch (v.type) {
    case 'i':
      return J.obj([['type', J.str('i')], ['v', J.int(v.v)]]);
    case 'f':
      return J.obj([['type', J.str('f')], ['v', jfloat(v.v)]]);
    case 't':
      return J.obj([['type', J.str('t')], ['token', J.int(v.token)]]);
    case 's':
      return J.obj([['type', J.str('s')], ['s', J.str(v.s)]]);
    case 'g':
      return J.obj([['type', J.str('g')], ['index', J.int(v.index)]]);
    case 'la':
      return J.obj([['type', J.str('la')], ['index', J.int(v.index)]]);
    case 'lr':
      return J.obj([['type', J.str('lr')], ['index', J.int(v.index)], ['elem', J.int(v.elem)]]);
  }
}

function waitJson(w: WaitState | null): JsonElement {
  if (w === null) return JsonNull;
  if ('untilMs' in w) return J.obj([['type', J.str(w.type)], ['untilMs', J.int(w.untilMs)], ['skippable', J.bool(w.skippable)]]);
  if ('name' in w) return J.obj([['type', J.str(w.type)], ['name', J.str(w.name)]]);
  return J.obj([['type', J.str(w.type)]]);
}

/** Keys of an int-keyed record in its recorded iteration order (`KEY_ORDER`), as strings. */
function intKeyOrder(rec: object): string[] {
  return keyOrderOf(rec).map(String);
}

export function vmSnapshotJson(vm: VmSnapshot): JsonObject {
  return J.obj([
    ['script', J.str(vm.script)],
    ['pc', J.int(vm.pc)],
    ['callStack', J.arr(vm.callStack.map((f) => J.obj([['script', J.str(f.script)], ['returnPc', J.int(f.returnPc)]])))],
    ['switchStack', J.arr(vm.switchStack.map((f) => J.obj([['end', J.int(f.end)]])))],
    ['globals', J.arr(vm.globals.map(valueJson))],
    [
      'locals',
      J.obj(
        intKeyOrder(vm.locals).map((k) => {
          const inner = vm.locals[Number(k)]!;
          return [k, J.obj(intKeyOrder(inner).map((e) => [e, valueJson(inner[Number(e)]!)] as const))] as const;
        }),
      ),
    ],
    ['wait', waitJson(vm.wait)],
  ]);
}

function transitionJson(t: Transition): JsonObject {
  return J.obj([
    ['kind', J.str(t.kind)],
    ['durationMs', J.int(t.durationMs)],
    ['mask', J.str(t.mask)],
    ['reverse', J.bool(t.reverse)],
    ['flipX', J.bool(t.flipX)],
    ['flipY', J.bool(t.flipY)],
  ]);
}

function spriteJson(s: SpriteState): JsonObject {
  return J.obj([
    ['charId', J.int(s.charId)],
    ['prefix', J.str(s.prefix)],
    ['number', J.int(s.number)],
    ['position', J.int(s.position)],
    ['image', J.str(s.image)],
    ['order', J.int(s.order)],
    ['scale', J.int(s.scale)],
    ['bright', J.int(s.bright)],
  ]);
}

function layerJson(l: BmpLayer): JsonObject {
  return J.obj([
    ['slot', J.int(l.slot)],
    ['image', J.str(l.image)],
    ['dir', J.str(l.dir)],
    ['layer', J.int(l.layer)],
    ['visible', J.bool(l.visible)],
    ['alpha', J.int(l.alpha)],
    ['x', J.int(l.x)],
    ['y', J.int(l.y)],
    ['zoom', jfloat(l.zoom)],
    ['params', J.obj(paramKeys(l.params).map((k) => [k, J.int(l.params[Number(k)]!)] as const))],
  ]);
}

/** Layer params keep their insertion order (Kotlin `Map + pair` yields a LinkedHashMap). */
function paramKeys(params: Readonly<Record<number, number>>): string[] {
  return keyOrderOf(params).map(String);
}

/** Builds an insertion-ordered params record (`l.params + (p to v)` semantics). */
export function paramsWith(params: Readonly<Record<number, number>>, key: number, value: number): Readonly<Record<number, number>> {
  const prevOrder = keyOrderOf(params);
  const order = prevOrder.includes(key) ? prevOrder : [...prevOrder, key];
  return withKeyOrder({ ...params, [key]: value }, order);
}

function calendarJson(c: CalendarCard | null): JsonElement {
  return c === null ? JsonNull : J.obj([['year', J.int(c.year)], ['month', J.int(c.month)], ['day', J.int(c.day)]]);
}

export function stageJson(s: StageState): JsonObject {
  return J.obj([
    ['bg', J.str(s.bg)],
    ['bgDir', J.str(s.bgDir)],
    ['spriteLut', J.str(s.spriteLut)],
    ['cg', J.str(s.cg)],
    ['sprites', J.arr(s.sprites.map(spriteJson))],
    ['layers', J.arr(s.layers.map(layerJson))],
    ['lut', J.str(s.lut)],
    ['spriteEffectLut', J.str(s.spriteEffectLut)],
    ['chroma', J.int(s.chroma)],
    ['timeMode', J.int(s.timeMode)],
    ['weather', J.int(s.weather)],
    ['overlayColor', J.int(s.overlayColor)],
    ['overlayFadeMs', J.int(s.overlayFadeMs)],
    ['tint', J.int(s.tint)],
    ['tintFadeMs', J.int(s.tintFadeMs)],
    ['flashSerial', J.int(s.flashSerial)],
    ['flashColor', J.int(s.flashColor)],
    ['flashInMs', J.int(s.flashInMs)],
    ['flashOutMs', J.int(s.flashOutMs)],
    ['shake', J.int(s.shake)],
    ['transition', transitionJson(s.transition)],
    ['serial', J.int(s.serial)],
    ['windowVisible', J.bool(s.windowVisible)],
    ['novelMode', J.bool(s.novelMode)],
    ['calendar', calendarJson(s.calendar)],
  ]);
}

function voiceJson(v: VoiceRef | null): JsonElement {
  return v === null ? JsonNull : J.obj([['file', J.str(v.file)], ['charId', J.int(v.charId)]]);
}

export function lineRefJson(l: LineRef): JsonObject {
  return J.obj([
    ['scene', J.str(l.scene)],
    ['token', J.int(l.token)],
    ['lineNo', J.int(l.lineNo)],
    ['speakerToken', J.int(l.speakerToken)],
    ['voice', voiceJson(l.voice)],
  ]);
}

/** Loop channels in insertion order (Kotlin `audio.loops + (ch to …)` / `- ch` LinkedHashMap), as strings. */
export function loopKeys(loops: AudioState['loops']): string[] {
  return keyOrderOf(loops).map(String);
}

export function loopsWith(loops: AudioState['loops'], ch: number, value: { first: string; second: number } | null): AudioState['loops'] {
  const prev = keyOrderOf(loops);
  const out: Record<number, { first: string; second: number }> = { ...loops };
  let order: number[];
  if (value === null) {
    delete out[ch];
    order = prev.filter((k) => k !== ch);
  } else {
    out[ch] = value;
    order = prev.includes(ch) ? prev : [...prev, ch];
  }
  return withKeyOrder(out, order);
}

export function audioJson(a: AudioState): JsonObject {
  return J.obj([
    ['bgmTrack', J.int(a.bgmTrack)],
    ['bgmVolume', J.int(a.bgmVolume)],
    [
      'loops',
      J.obj(loopKeys(a.loops).map((k) => {
        const p = a.loops[Number(k)]!;
        return [k, J.obj([['first', J.str(p.first)], ['second', J.int(p.second)]])] as const;
      })),
    ],
  ]);
}

/** Canonical Android `kotlinx.serialization` `SaveData` JSON. */
export function saveDataToJsonElement(s: SaveData): JsonObject {
  return J.obj([
    ['version', J.int(s.version)],
    ['timestamp', J.int(s.timestamp)],
    ['scene', J.str(s.scene)],
    ['previewJp', J.str(s.previewJp)],
    ['previewCn', J.str(s.previewCn)],
    ['vm', vmSnapshotJson(s.vm)],
    ['stage', stageJson(s.stage)],
    ['audio', audioJson(s.audio)],
    ['message', s.message === null ? JsonNull : lineRefJson(s.message)],
    ['voiceScene', J.int(s.voiceScene)],
    ['speakerToken', J.int(s.speakerToken)],
    ['pendingChoices', J.arr(s.pendingChoices.map((v) => J.int(v)))],
    ['backlog', J.arr(s.backlog.map(lineRefJson))],
    ['thumbnail', J.str(s.thumbnail)],
  ]);
}

export function saveDataToJson(s: SaveData): string {
  return saveDataToJsonElement(s).toString();
}

// ============================================================================ decoder

function decodeValue(e: JsonElement, path: string): Value {
  const r = ObjReader.of(e, path);
  const type = r.str('type');
  switch (type) {
    case 'i':
      return { type: 'i', v: r.int('v') };
    case 'f':
      return { type: 'f', v: r.float('v') };
    case 't':
      return { type: 't', token: r.int('token') };
    case 's':
      return { type: 's', s: r.str('s') };
    case 'g':
      return { type: 'g', index: r.int('index') };
    case 'la':
      return { type: 'la', index: r.int('index') };
    case 'lr':
      return { type: 'lr', index: r.int('index'), elem: r.int('elem') };
    default:
      return fail(path, `Serializer for subclass '${type}' is not found in the polymorphic scope of 'Value'`);
  }
}

function decodeWait(e: JsonElement, path: string): WaitState {
  const r = ObjReader.of(e, path);
  const type = r.str('type');
  switch (type) {
    case `${WAIT_PREFIX}Click`:
    case `${WAIT_PREFIX}Frame`:
    case `${WAIT_PREFIX}Choice`:
    case `${WAIT_PREFIX}Ended`:
      return { type } as WaitState;
    case `${WAIT_PREFIX}Until`:
      return { type, untilMs: r.long('untilMs'), skippable: r.bool('skippable', true) };
    case `${WAIT_PREFIX}Movie`:
      return { type, name: r.str('name') };
    default:
      return fail(path, `Serializer for subclass '${type}' is not found in the polymorphic scope of 'WaitState'`);
  }
}

function decodeIntKeyMap<T>(e: JsonElement, path: string, fn: (v: JsonElement, p: string) => T): Record<number, T> {
  const o = asObject(e, path);
  const out: Record<number, T> = {};
  const order: number[] = [];
  for (const [k, v] of o.map) {
    const key = decInt(new JsonPrimitive(k, true), `${path}.${k}`);
    if (!(key in out)) order.push(key);
    out[key] = fn(v, `${path}.${k}`);
  }
  return withKeyOrder(out, order);
}

export function decodeVmSnapshot(e: JsonElement, path: string): VmSnapshot {
  const r = ObjReader.of(e, path);
  return {
    script: r.str('script'),
    pc: r.int('pc'),
    callStack: r.list('callStack', (x, p): CallFrame => {
      const f = ObjReader.of(x, p);
      return { script: f.str('script'), returnPc: f.int('returnPc') };
    }),
    switchStack: r.list('switchStack', (x, p): SwitchFrame => ({ end: ObjReader.of(x, p).int('end') })),
    globals: r.list('globals', decodeValue),
    locals: r.nested('locals', (x, p) => decodeIntKeyMap(x, p, (inner, ip) => decodeIntKeyMap(inner, ip, decodeValue))),
    wait: r.nested('wait', decodeWait, { nullable: true }),
  };
}

function decodeTransition(e: JsonElement, path: string): Transition {
  const r = ObjReader.of(e, path);
  const kind = r.str('kind');
  if (kind !== 'CUT' && kind !== 'FADE' && kind !== 'MASK') fail(path, `${kind} is not a valid enum TransitionKind`);
  return {
    kind: kind as TransitionKind,
    durationMs: r.long('durationMs'),
    mask: r.strOrNull('mask'),
    reverse: r.bool('reverse', false),
    flipX: r.bool('flipX', false),
    flipY: r.bool('flipY', false),
  };
}

function decodeSprite(e: JsonElement, path: string): SpriteState {
  const r = ObjReader.of(e, path);
  return {
    charId: r.int('charId'),
    prefix: r.str('prefix'),
    number: r.int('number'),
    position: r.int('position'),
    image: r.str('image'),
    order: r.int('order'),
    scale: r.int('scale', 256),
    bright: r.int('bright', 128),
  };
}

function decodeLayer(e: JsonElement, path: string): BmpLayer {
  const r = ObjReader.of(e, path);
  return {
    slot: r.int('slot'),
    image: r.str('image'),
    dir: r.str('dir', 'grp'),
    layer: r.int('layer', 0),
    visible: r.bool('visible', true),
    alpha: r.int('alpha', 255),
    x: r.int('x', 0),
    y: r.int('y', 0),
    zoom: r.float('zoom', 1),
    params: r.nested('params', (x, p) => decodeIntKeyMap(x, p, decInt), { def: {} }),
  };
}

export function decodeStage(e: JsonElement, path: string): StageState {
  const r = ObjReader.of(e, path);
  const d = DEFAULT_STAGE;
  return {
    bg: r.strOrNull('bg'),
    bgDir: r.str('bgDir', d.bgDir),
    spriteLut: r.strOrNull('spriteLut'),
    cg: r.strOrNull('cg'),
    sprites: r.list('sprites', decodeSprite, []),
    layers: r.list('layers', decodeLayer, []),
    lut: r.strOrNull('lut'),
    spriteEffectLut: r.strOrNull('spriteEffectLut'),
    chroma: r.int('chroma', 0),
    timeMode: r.int('timeMode', 0),
    weather: r.intOrNull('weather'),
    overlayColor: r.int('overlayColor', 0),
    overlayFadeMs: r.long('overlayFadeMs', 0),
    tint: r.int('tint', NEUTRAL_TINT),
    tintFadeMs: r.long('tintFadeMs', 0),
    flashSerial: r.int('flashSerial', 0),
    flashColor: r.int('flashColor', NEUTRAL_TINT),
    flashInMs: r.long('flashInMs', 0),
    flashOutMs: r.long('flashOutMs', 0),
    shake: r.int('shake', 0),
    transition: r.nested('transition', decodeTransition, { def: d.transition }),
    serial: r.int('serial', 0),
    windowVisible: r.bool('windowVisible', false),
    novelMode: r.bool('novelMode', false),
    calendar: r.nested(
      'calendar',
      (x, p): CalendarCard => {
        const c = ObjReader.of(x, p);
        return { year: c.int('year'), month: c.int('month'), day: c.int('day') };
      },
      { def: null, nullable: true },
    ),
  };
}

function decodeVoice(e: JsonElement, path: string): VoiceRef {
  const r = ObjReader.of(e, path);
  return { file: r.str('file'), charId: r.int('charId') };
}

export function decodeLineRef(e: JsonElement, path: string): LineRef {
  const r = ObjReader.of(e, path);
  return {
    scene: r.str('scene'),
    token: r.int('token'),
    lineNo: r.int('lineNo'),
    speakerToken: r.int('speakerToken', -1),
    voice: r.nested('voice', decodeVoice, { def: null, nullable: true }),
  };
}

export function decodeAudio(e: JsonElement, path: string): AudioState {
  const r = ObjReader.of(e, path);
  return {
    bgmTrack: r.int('bgmTrack', 0),
    bgmVolume: r.int('bgmVolume', 255),
    loops: r.nested(
      'loops',
      (x, p) =>
        decodeIntKeyMap(x, p, (pe, pp) => {
          const pr = ObjReader.of(pe, pp);
          return { first: pr.str('first'), second: pr.int('second') };
        }),
      { def: {} },
    ),
  };
}

export function decodeSaveData(e: JsonElement): SaveData {
  const r = ObjReader.of(e, '');
  return {
    version: r.int('version', 1),
    timestamp: r.long('timestamp'),
    scene: r.str('scene'),
    previewJp: r.str('previewJp', ''),
    previewCn: r.str('previewCn', ''),
    vm: r.nested('vm', decodeVmSnapshot),
    stage: r.nested('stage', decodeStage),
    audio: r.nested('audio', decodeAudio),
    message: r.nested('message', decodeLineRef, { def: null, nullable: true }),
    voiceScene: r.int('voiceScene', 0),
    speakerToken: r.int('speakerToken', -1),
    pendingChoices: r.list('pendingChoices', decInt, []),
    backlog: r.list('backlog', decodeLineRef, []),
    thumbnail: r.strOrNull('thumbnail'),
  };
}

/** `SaveData.fromJson`: accepts Android and legacy iOS (`core/engine.cc`) payloads. */
export function saveDataFromJson(text: string): SaveData {
  const root = parseJson(text);
  const normalized = root instanceof JsonObject ? normalizeCrossPlatformSaveJson(root) : root;
  return decodeSaveData(normalized);
}

export const SaveDataCodec = {
  toJson: saveDataToJson,
  fromJson: saveDataFromJson,
};

// ============================================================================ normalizer

/**
 * Tolerant reader adapter (verbatim port of `normalizeCrossPlatformSaveJson`, `SaveData.kt:125-321`)
 * that accepts both Android (kotlinx.serialization) and iOS (`core/engine.cc`) `SaveData` JSON.
 */
export function normalizeCrossPlatformSaveJson(root: JsonObject): JsonObject {
  const out = new Map(root.map);
  const thumb = out.get('thumbnail');
  if (thumb instanceof JsonPrimitive && thumb.isString && thumb.content.length === 0) out.set('thumbnail', JsonNull);
  const vm = out.get('vm');
  if (vm instanceof JsonObject) out.set('vm', normalizeVmJson(vm));
  const stage = out.get('stage');
  if (stage instanceof JsonObject) out.set('stage', normalizeStageJson(stage));
  const audio = out.get('audio');
  if (audio instanceof JsonObject) out.set('audio', normalizeAudioJson(audio));
  return new JsonObject(out);
}

function normalizeVmJson(vm: JsonObject): JsonObject {
  const out = new Map(vm.map);
  // switchStack: Android `[{"end":N}]` vs iOS `[N]`.
  const ss = out.get('switchStack');
  if (ss instanceof JsonArray) {
    out.set('switchStack', new JsonArray(ss.items.map((el) => (el instanceof JsonPrimitive ? J.obj([['end', J.int(intOrNull(el) ?? 0)]]) : el))));
  }
  // globals: Value array (Android `{"type":...}` vs iOS `{"k":...}`).
  const globals = out.get('globals');
  if (globals instanceof JsonArray) out.set('globals', new JsonArray(globals.items.map(normalizeValueJson)));
  // locals: Android `{"a":{"e":Value}}` vs iOS `[{"a":a,"e":e,"v":Value}]`.
  const locals = out.get('locals');
  if (locals instanceof JsonArray) {
    const nested = new Map<string, Map<string, JsonElement>>();
    for (const item of locals.items) {
      if (!(item instanceof JsonObject)) continue;
      const arrKey = contentOrNull(item.get('a') instanceof JsonPrimitive ? item.get('a') : undefined);
      if (arrKey === null) continue;
      const elemKey = contentOrNull(item.get('e') instanceof JsonPrimitive ? item.get('e') : undefined);
      if (elemKey === null) continue;
      const valueEl = item.get('v');
      if (valueEl === undefined) continue;
      let m = nested.get(arrKey);
      if (!m) {
        m = new Map();
        nested.set(arrKey, m);
      }
      m.set(elemKey, normalizeValueJson(valueEl));
    }
    out.set('locals', new JsonObject([...nested].map(([k, m]) => [k, new JsonObject(m)] as const)));
  } else if (locals instanceof JsonObject) {
    const normalized = new Map<string, JsonElement>();
    for (const [arrKey, elemMapEl] of locals.map) {
      if (elemMapEl instanceof JsonObject) {
        normalized.set(arrKey, new JsonObject([...elemMapEl.map].map(([k, v]) => [k, normalizeValueJson(v)] as const)));
      } else normalized.set(arrKey, elemMapEl);
    }
    out.set('locals', new JsonObject(normalized));
  }
  // wait: Android requires `"wait"`; iOS omits it and writes `"ended": bool`.
  if (!out.has('wait')) {
    const endedEl = out.get('ended');
    const ended = endedEl instanceof JsonPrimitive && booleanOrNull(endedEl) === true;
    out.set('wait', ended ? J.obj([['type', J.str(`${WAIT_PREFIX}Ended`)]]) : JsonNull);
  }
  return new JsonObject(out);
}

function primOf(e: JsonElement | undefined): JsonPrimitive | undefined {
  return e instanceof JsonPrimitive ? e : undefined;
}

function normalizeValueJson(el: JsonElement): JsonElement {
  if (!(el instanceof JsonObject)) return el;
  if (el.has('type')) return el;
  const kind = contentOrNull(primOf(el.get('k')));
  if (kind === null) return el;
  const intVal = intOrNull(primOf(el.get('v'))) ?? 0;
  switch (kind) {
    case 'i':
      return J.obj([['type', J.str('i')], ['v', J.int(intVal)]]);
    case 'f': {
      let floatVal: number;
      if (el.has('b')) {
        const bitsL = longOrNull(primOf(el.get('b')));
        const bits = bitsL === null ? 0 : Number(BigInt.asIntN(32, BigInt(bitsL)));
        const f = intBitsToFloat(bits);
        floatVal = Number.isFinite(f) ? f : 0;
      } else {
        const c = contentOrNull(primOf(el.get('v')));
        const parsed = c === null ? null : parseKotlinFloat(c);
        floatVal = parsed !== null && Number.isFinite(parsed) ? parsed : 0;
      }
      return J.obj([['type', J.str('f')], ['v', jfloat(floatVal)]]);
    }
    case 't':
      return J.obj([['type', J.str('t')], ['token', J.int(intOrNull(primOf(el.get('token'))) ?? intVal)]]);
    case 's':
      return J.obj([['type', J.str('s')], ['s', J.str(contentOrNull(primOf(el.get('s'))) ?? '')]]);
    case 'g':
      return J.obj([['type', J.str('g')], ['index', J.int(intOrNull(primOf(el.get('index'))) ?? intVal)]]);
    case 'la':
      return J.obj([['type', J.str('la')], ['index', J.int(intOrNull(primOf(el.get('index'))) ?? intVal)]]);
    case 'lr':
      return J.obj([
        ['type', J.str('lr')],
        ['index', J.int(intOrNull(primOf(el.get('index'))) ?? intVal)],
        ['elem', J.int(intOrNull(primOf(el.get('elem'))) ?? intOrNull(primOf(el.get('e'))) ?? 0)],
      ]);
    default:
      return J.obj([['type', J.str('i')], ['v', J.int(intVal)]]);
  }
}

/** Kotlin `String.toFloatOrNull()` (JVM `Float.parseFloat` grammar). */
function parseKotlinFloat(s: string): number | null {
  const t = s.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
  if (/^[+-]?(NaN|Infinity)$/.test(t)) return Number(t.replace(/^\+/, ''));
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?[fFdD]?$/.test(t)) return null;
  return Math.fround(Number(t.replace(/[fFdD]$/, '')));
}

function normalizeAudioJson(audio: JsonObject): JsonObject {
  const loops = audio.get('loops');
  if (!(loops instanceof JsonArray)) return audio;
  const out = new Map(audio.map);
  const map = new Map<string, JsonElement>();
  for (const item of loops.items) {
    if (!(item instanceof JsonObject)) continue;
    const ch = contentOrNull(primOf(item.get('ch')));
    if (ch === null) continue;
    const name = contentOrNull(primOf(item.get('name'))) ?? '';
    const vol = intOrNull(primOf(item.get('vol'))) ?? 255;
    map.set(ch, J.obj([['first', J.str(name)], ['second', J.int(vol)]]));
  }
  out.set('loops', new JsonObject(map));
  return new JsonObject(out);
}

function normalizeStageJson(stage: JsonObject): JsonObject {
  const out = new Map(stage.map);
  for (const key of ['bg', 'spriteLut', 'cg', 'lut', 'spriteEffectLut']) {
    const v = out.get(key);
    if (v instanceof JsonPrimitive && v.isString && v.content.length === 0) out.set(key, JsonNull);
  }
  const weather = out.get('weather');
  if (weather instanceof JsonPrimitive && (intOrNull(weather) ?? 0) < 0) out.set('weather', JsonNull);
  const layers = out.get('layers');
  if (layers instanceof JsonArray) {
    out.set(
      'layers',
      new JsonArray(
        layers.items.map((layerEl) => {
          if (!(layerEl instanceof JsonObject)) return layerEl;
          const params = layerEl.get('params');
          if (!(params instanceof JsonArray)) return layerEl;
          const paramMap = new Map<string, JsonElement>();
          for (const pairEl of params.items) {
            if (!(pairEl instanceof JsonArray)) continue;
            if (pairEl.size >= 2) {
              const k = contentOrNull(primOf(pairEl.items[0]));
              if (k === null) continue;
              paramMap.set(k, J.int(intOrNull(primOf(pairEl.items[1])) ?? 0));
            }
          }
          const copy = new Map(layerEl.map);
          copy.set('params', new JsonObject(paramMap));
          return new JsonObject(copy);
        }),
      ),
    );
  }
  return new JsonObject(out);
}

export { asArray, isNullEl, floatToIntBits };
