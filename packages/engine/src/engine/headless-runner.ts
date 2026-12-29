import type { ChoiceOption, EngineEvent } from './types.js';
import { Wait } from '../script/lscr-vm.js';
import type { Wa2Engine } from './wa2-engine.js';
import type { StageState } from './types.js';
import { stageJson } from './save-data.js';
import { sha256Hex } from '../util/sha256.js';
import { utf8Encode } from '../util/kt.js';

/** One recorded stop of a headless run. */
export interface TraceLine {
  readonly scene: string;
  readonly lineNo: number;
  readonly speakerJp: string;
  readonly speakerCn: string;
  readonly jp: string;
  readonly cn: string;
  readonly voice: string | null;
  readonly bg: string | null;
  readonly cg: string | null;
  readonly sprites: readonly string[];
  readonly lut: string | null;
  /**
   * SHA-256 (hex) of the full canonical `StageState` JSON (kotlinx / `SaveData` wire encoding:
   * sprite geometry, transitions, tints, flashes, calendar, layers…) at this stop. Parity-only.
   */
  readonly stageSha256: string;
}

/** SHA-256 of the canonical (`SaveData` wire format) JSON of [stage]. */
export function stageSha256(stage: StageState): string {
  return sha256Hex(utf8Encode(stageJson(stage).toString()));
}

/**
 * Drives a [Wa2Engine] without a UI (port of `HeadlessRunner.kt`): advances every message, picks
 * choices with [chooser], and auto-completes movies.
 */
export class HeadlessRunner {
  readonly trace: TraceLine[] = [];
  readonly events: EngineEvent[] = [];
  readonly choicesSeen: string[][] = [];
  readonly scenesVisited = new Set<string>();

  constructor(
    readonly engine: Wa2Engine,
    private readonly frameMs = 16,
    private readonly chooser: (choices: readonly ChoiceOption[]) => number = () => 0,
    /** Also record messages that skip mode advances automatically (parity skip runs). */
    private readonly recordAutoAdvanced = false,
  ) {}

  /** Runs until [maxLines] messages, game end, the scene leaving [stayIn], or [maxFrames]. */
  run(maxLines = 2147483647, maxFrames = 2_000_000, stayIn: string | null = null): number {
    const engine = this.engine;
    let frames = 0;
    let lines = 0;
    while (frames < maxFrames) {
      const w = engine.update(this.frameMs);
      frames++;
      this.scenesVisited.add(engine.scene);
      for (const e of engine.drainEvents()) this.events.push(e);
      if (stayIn !== null && engine.scene.toLowerCase() !== stayIn.toLowerCase() && engine.scene !== '') {
        if (!engine.scene.toLowerCase().startsWith('catch')) break;
      }
      if (Wait.isClick(w)) {
        if (engine.willAutoAdvance) {
          if (this.recordAutoAdvanced) {
            this.record();
            lines++;
            if (lines >= maxLines) return lines;
          }
          continue;
        }
        this.record();
        lines++;
        if (lines >= maxLines) return lines;
        engine.advance();
      } else if (Wait.isChoice(w)) {
        this.choicesSeen.push(engine.choices.map((c) => engine.plain(c.jp, 'JP')));
        const idx = this.chooser(engine.choices);
        const max = Math.max(engine.choices.length - 1, 0);
        engine.choose(Math.min(Math.max(idx, 0), max));
      } else if (Wait.isMovie(w)) {
        engine.movieFinished();
      } else if (Wait.isEnded(w)) {
        break;
      }
    }
    return lines;
  }

  private record(): void {
    const engine = this.engine;
    const l = engine.currentLine;
    if (!l) return;
    const st = engine.stage;
    this.trace.push({
      scene: l.ref.scene,
      lineNo: l.ref.lineNo,
      speakerJp: engine.plain(l.speakerJp, 'JP'),
      speakerCn: engine.plain(l.speakerCn, 'CN'),
      jp: engine.plain(l.jp, 'JP'),
      cn: engine.plain(l.cn, 'CN'),
      voice: l.ref.voice?.file ?? null,
      bg: st.bg,
      cg: st.cg,
      sprites: st.sprites.map((s) => s.image),
      lut: st.lut,
      stageSha256: stageSha256(st),
    });
  }
}
