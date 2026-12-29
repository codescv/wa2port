import type { VmSnapshot, WaitState } from '../script/types.js';
import type { RichText, SkipMode, TextLang, TransitionKind } from '../text/types.js';

export interface SpriteState {
  readonly charId: number;
  readonly prefix: string;
  readonly number: number;
  readonly position: number;
  readonly image: string;
  readonly order: number;
  readonly scale: number; // 256 = 100%
  readonly bright: number; // 128 = neutral
}

export interface BmpLayer {
  readonly slot: number;
  readonly image: string;
  readonly dir: string;
  readonly layer: number;
  readonly visible: boolean;
  readonly alpha: number;
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly params: Readonly<Record<number, number>>;
}

export interface Transition {
  readonly kind: TransitionKind;
  readonly durationMs: number;
  readonly mask: string | null;
  readonly reverse: boolean;
  readonly flipX: boolean;
  readonly flipY: boolean;
}

export interface CalendarCard {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export interface StageState {
  readonly bg: string | null;
  readonly bgDir: string;
  readonly spriteLut: string | null;
  readonly cg: string | null;
  readonly sprites: readonly SpriteState[];
  readonly layers: readonly BmpLayer[];
  readonly lut: string | null;
  readonly spriteEffectLut: string | null;
  readonly chroma: number;
  readonly timeMode: number;
  readonly weather: number | null;
  readonly overlayColor: number;
  readonly overlayFadeMs: number;
  readonly tint: number; // 0xRRGGBB, default 0x808080
  readonly tintFadeMs: number;
  readonly flashSerial: number;
  readonly flashColor: number;
  readonly flashInMs: number;
  readonly flashOutMs: number;
  readonly shake: number;
  readonly transition: Transition;
  readonly serial: number;
  readonly windowVisible: boolean;
  readonly novelMode: boolean;
  readonly calendar: CalendarCard | null;
}

export interface VoiceRef {
  readonly file: string;
  readonly charId: number;
}

export interface LineRef {
  readonly scene: string;
  readonly token: number;
  readonly lineNo: number;
  readonly speakerToken: number;
  readonly voice: VoiceRef | null;
}

export interface DialogueLine {
  readonly ref: LineRef;
  readonly jp: RichText;
  readonly cn: RichText | null;
  readonly speakerJp: RichText | null;
  readonly speakerCn: RichText | null;
  readonly read: boolean;
}

export interface ChoiceOption {
  readonly token: number;
  readonly jp: RichText;
  readonly cn: RichText | null;
}

export interface AudioState {
  readonly bgmTrack: number;
  readonly bgmVolume: number;
  /** Canonical Android kotlinx.serialization wire format: channel -> { first: name, second: vol }. */
  readonly loops: Readonly<Record<number, { readonly first: string; readonly second: number }>>;
}

export interface SaveData {
  readonly version: number; // 1
  readonly timestamp: number; // epoch ms
  readonly scene: string;
  readonly previewJp: string;
  readonly previewCn: string;
  readonly vm: VmSnapshot;
  readonly stage: StageState;
  readonly audio: AudioState;
  readonly message: LineRef | null;
  readonly voiceScene: number;
  readonly speakerToken: number;
  readonly pendingChoices: readonly number[];
  readonly backlog: readonly LineRef[];
  readonly thumbnail: string | null; // Base64 JPEG 320x180 q80 (NO_WRAP)
}

export interface SystemDataJson {
  readonly gflags: readonly number[]; // 1024 i32s
  readonly read: Readonly<Record<string, string>>; // scene.toLowerCase() -> Base64(Java BitSet.toByteArray())
  readonly cgFlags: readonly string[];
  readonly bgmFlags: readonly number[];
}

export interface ReadTracker {
  isRead(scene: string, line: number): boolean;
  markRead(scene: string, line: number): void;
  readCount(scene: string): number;
  totalRead(): number;
  export(): Record<string, string>;
  import(data: Readonly<Record<string, string>>): void;
}

export interface SystemData {
  readonly gflags: Int32Array; // length 1024
  readonly read: ReadTracker;
  readonly cgFlags: Set<string>;
  readonly bgmFlags: Set<number>;
  toJson(): string;
  loadJson(text: string): void;
}

export type EngineEvent =
  | {
      readonly kind: 'PlayBgm';
      readonly track: number;
      readonly intro: string | null;
      readonly loop: string;
      readonly fadeMs: number;
      readonly volume: number;
    }
  | { readonly kind: 'StopBgm'; readonly fadeMs: number }
  | {
      readonly kind: 'PlaySe';
      readonly channel: number;
      readonly name: string;
      readonly loop: boolean;
      readonly volume: number;
      readonly fadeMs: number;
    }
  | { readonly kind: 'StopSe'; readonly channel: number; readonly fadeMs: number }
  | { readonly kind: 'SeVolume'; readonly channel: number; readonly volume: number; readonly fadeMs: number }
  | { readonly kind: 'PlayVoice'; readonly voice: VoiceRef }
  | { readonly kind: 'StopVoice' }
  | { readonly kind: 'PlayMovie'; readonly stem: string }
  | { readonly kind: 'SceneChanged'; readonly scene: string }
  | { readonly kind: 'GameEnded' };

export interface Wa2EngineApi {
  start(sceneName: string): boolean;
  startReplay(slotNumber: number, fallbackScript?: string): boolean;
  update(deltaMs: number): WaitState | null;
  advance(): void;
  choose(index: number): void;
  movieFinished(): void;
  drainEvents(): EngineEvent[];
  resolve(ref: LineRef): DialogueLine;
  plain(text: RichText | null, lang: TextLang, ruby?: boolean): string;
  save(thumbnailBase64?: string | null): SaveData;
  load(data: SaveData): void;

  readonly scene: string;
  readonly stage: StageState;
  readonly currentLine: DialogueLine | null;
  readonly choices: readonly ChoiceOption[];
  readonly backlog: readonly LineRef[];
  readonly wait: WaitState | null;
  readonly isEnded: boolean;
  readonly willAutoAdvance: boolean;
  skipMode: SkipMode;
  skipUnread: boolean;
  replayMode: number;
  eroMode: number;
  readonly system: SystemData;
}
