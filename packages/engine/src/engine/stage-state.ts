import type { BmpLayer, CalendarCard, EngineEvent, LineRef, SpriteState, StageState, Transition, VoiceRef } from './types.js';
import type { TransitionKind } from '../text/types.js';

/** Logical stage of the PC game (port of `Stage` in `StageState.kt`). */
export const Stage = {
  WIDTH: 1280,
  HEIGHT: 720,
  /** `WA2.exe` .rdata 0x4be0bc: sprite position index → x offset (px from stage centre). */
  POSITION_X: [-288, 0, 288, -384, 384, -480, 480, -480, -160, 160, 480] as readonly number[],
  /** Sprite-slot prefix table (`WA2.exe` .rdata 0x4a2904; ids 6..9 are unused). */
  CHAR_PREFIX: new Map<number, string>([
    [0, 'har'], [1, 'kaz'], [2, 'set'], [3, 'koh'], [4, 'izu'], [5, 'mar'],
    [10, 'tak'], [11, 'ioo'], [12, 'chi'], [13, 'pap'], [14, 'mam'], [15, 'oto'], [16, 'you'],
    [17, 'tan'], [18, 'shi'], [19, 'tom'], [20, 'sat'], [21, 'hon'], [22, 'nak'], [23, 'say'],
    [24, 'aco'], [25, 'mih'], [26, 'mhh'], [27, 'ueh'], [28, 'yos'], [29, 'tan'], [30, 'ham'],
    [31, 'mat'], [32, 'kiz'], [33, 'suz'], [34, 'saw'], [35, 'miy'], [36, 'yan'], [37, 'mas'],
  ]) as ReadonlyMap<number, string>,
  /** Script timing values are in 60 Hz frames. */
  FRAME_MS: 1000.0 / 60.0,
  framesToMs(frames: number): number {
    return Math.trunc(Math.max(frames, 0) * (1000.0 / 60.0));
  },
};

/** `FB(…, 128, 128, 128)`: neutral screen colour (no tint). */
export const NEUTRAL_TINT = 0x808080;

/** SE channel id used for one-shot `SE()` calls (ambient channels are 0..3). */
export const SE_ONESHOT_CHANNEL = 8;

export function transition(
  kind: TransitionKind,
  durationMs: number,
  mask: string | null = null,
  reverse = false,
  flipX = false,
  flipY = false,
): Transition {
  return { kind, durationMs, mask, reverse, flipX, flipY };
}

export const CUT: Transition = transition('CUT', 0);

export function spriteState(
  charId: number,
  prefix: string,
  number: number,
  position: number,
  image: string,
  order: number,
  scale = 256,
  bright = 128,
): SpriteState {
  return { charId, prefix, number, position, image, order, scale, bright };
}

/** Centre x on the 1280-wide stage. */
export function spriteCenterX(s: SpriteState): number {
  return Stage.WIDTH / 2 + (Stage.POSITION_X[s.position] ?? 0);
}

export function bmpLayer(
  slot: number,
  image: string,
  dir = 'grp',
  layer = 0,
  visible = true,
  alpha = 255,
  x = 0,
  y = 0,
  zoom = 1,
  params: Readonly<Record<number, number>> = {},
): BmpLayer {
  return { slot, image, dir, layer, visible, alpha, x, y, zoom: Math.fround(zoom), params };
}

export function calendarCard(year: number, month: number, day: number): CalendarCard {
  return { year, month, day };
}

/** Default (empty) stage. */
export const DEFAULT_STAGE: StageState = {
  bg: null,
  bgDir: 'bak',
  spriteLut: null,
  cg: null,
  sprites: [],
  layers: [],
  lut: null,
  spriteEffectLut: null,
  chroma: 0,
  timeMode: 0,
  weather: null,
  overlayColor: 0,
  overlayFadeMs: 0,
  tint: NEUTRAL_TINT,
  tintFadeMs: 0,
  flashSerial: 0,
  flashColor: NEUTRAL_TINT,
  flashInMs: 0,
  flashOutMs: 0,
  shake: 0,
  transition: CUT,
  serial: 0,
  windowVisible: false,
  novelMode: false,
  calendar: null,
};

export function voiceRef(file: string, charId: number): VoiceRef {
  return { file, charId };
}

export function lineRef(scene: string, token: number, lineNo: number, speakerToken = -1, voice: VoiceRef | null = null): LineRef {
  return { scene, token, lineNo, speakerToken, voice };
}

/** EngineEvent constructors (port of the Kotlin sealed class). */
export const Events = {
  playBgm(track: number, intro: string | null, loop: string, fadeMs: number, volume: number): EngineEvent {
    return { kind: 'PlayBgm', track, intro, loop, fadeMs, volume };
  },
  stopBgm(fadeMs: number): EngineEvent {
    return { kind: 'StopBgm', fadeMs };
  },
  playSe(channel: number, name: string, loop: boolean, volume: number, fadeMs: number): EngineEvent {
    return { kind: 'PlaySe', channel, name, loop, volume, fadeMs };
  },
  stopSe(channel: number, fadeMs: number): EngineEvent {
    return { kind: 'StopSe', channel, fadeMs };
  },
  seVolume(channel: number, volume: number, fadeMs: number): EngineEvent {
    return { kind: 'SeVolume', channel, volume, fadeMs };
  },
  playVoice(voice: VoiceRef): EngineEvent {
    return { kind: 'PlayVoice', voice };
  },
  STOP_VOICE: { kind: 'StopVoice' } as EngineEvent,
  playMovie(stem: string): EngineEvent {
    return { kind: 'PlayMovie', stem };
  },
  sceneChanged(scene: string): EngineEvent {
    return { kind: 'SceneChanged', scene };
  },
  GAME_ENDED: { kind: 'GameEnded' } as EngineEvent,
};
