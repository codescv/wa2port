import type { SaveData } from '@wa2port/engine';
import type { PlatformServices } from './contracts.js';

export const QUICK_SLOT = 0;
export const AUTO_SLOT = -1;
export const UNDO_SLOT = -2;
export const SLOT_COUNT = 36;
export const QUICK_PREV_FILE = 'quick.prev.json';
export const LOCKS_FILE = 'locks.json';

export const CONTINUABLE_SLOTS: readonly number[] = [
  AUTO_SLOT,
  QUICK_SLOT,
  ...Array.from({ length: SLOT_COUNT }, (_, i) => i + 1),
];

export interface SlotMeta {
  readonly slot: number;
  readonly timestamp: number;
  readonly scene: string;
  readonly previewJp: string;
  readonly previewCn: string;
  readonly thumbnailBase64: string | null;
  readonly locked: boolean;
}

export interface SavePreviewMeta {
  readonly timestampMs: number;
  readonly timestampReliable: boolean;
  readonly scene: string;
  readonly previewJp: string;
  readonly previewCn: string;
  readonly thumbnailBase64: string | null;
}

export interface LocksDocument {
  readonly version: number;
  readonly updatedAtMs: number;
  readonly lockedSlots: readonly number[];
}

export function saveFileNameForSlot(slot: number): string {
  if (slot === AUTO_SLOT) return 'auto.json';
  if (slot === UNDO_SLOT) return 'undo.json';
  if (slot === QUICK_SLOT) return 'quick.json';
  if (slot >= 1 && slot <= SLOT_COUNT) {
    return `slot_${String(slot).padStart(2, '0')}.json`;
  }
  throw new RangeError(`Invalid save slot: ${slot}`);
}

export function lockFileNameForSlot(slot: number): string {
  if (slot === QUICK_SLOT) return 'quick.lock';
  if (slot >= 1 && slot <= SLOT_COUNT) {
    return `slot_${String(slot).padStart(2, '0')}.lock`;
  }
  throw new RangeError(`Slot cannot be locked: ${slot}`);
}

export function encodeLocksDocument(doc: LocksDocument): string {
  const slots = [
    ...new Set(doc.lockedSlots.filter((s) => Number.isInteger(s) && s >= QUICK_SLOT && s <= SLOT_COUNT)),
  ].sort((a, b) => a - b);
  return `{"version":${doc.version || 1},"updatedAtMs":${Math.trunc(doc.updatedAtMs)},"lockedSlots":[${slots.join(',')}]}`;
}

export function decodeLocksDocument(raw: string): LocksDocument | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return null;
    const version = typeof obj.version === 'number' && Number.isFinite(obj.version) ? Math.trunc(obj.version) : 1;
    const updatedAtMs =
      typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs) ? Math.trunc(obj.updatedAtMs) : 0;
    const rawSlots = Array.isArray(obj.lockedSlots) ? obj.lockedSlots : [];
    const lockedSlots = [
      ...new Set(
        rawSlots.filter(
          (v): v is number =>
            typeof v === 'number' && Number.isInteger(v) && v >= QUICK_SLOT && v <= SLOT_COUNT,
        ),
      ),
    ].sort((a, b) => a - b);
    return { version, updatedAtMs, lockedSlots };
  } catch {
    return null;
  }
}

export function parseSavePreview(rawJson: string, fallbackTsMs = 0): SavePreviewMeta {
  try {
    const obj = JSON.parse(rawJson) as Record<string, unknown>;
    const rawTs = typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp) ? obj.timestamp : 0;
    const timestampReliable = rawTs > 0;
    return {
      timestampMs: timestampReliable ? Math.trunc(rawTs) : Math.max(0, Math.trunc(fallbackTsMs)),
      timestampReliable,
      scene: typeof obj.scene === 'string' ? obj.scene : '',
      previewJp: typeof obj.previewJp === 'string' ? obj.previewJp : '',
      previewCn: typeof obj.previewCn === 'string' ? obj.previewCn : '',
      thumbnailBase64: typeof obj.thumbnail === 'string' && obj.thumbnail.length > 0 ? obj.thumbnail : null,
    };
  } catch {
    return {
      timestampMs: Math.max(0, Math.trunc(fallbackTsMs)),
      timestampReliable: false,
      scene: '',
      previewJp: '',
      previewCn: '',
      thumbnailBase64: null,
    };
  }
}

export function latestSlotMeta(metas: Iterable<SlotMeta>): SlotMeta | null {
  let best: SlotMeta | null = null;
  for (const m of metas) {
    if (m.slot === UNDO_SLOT) continue;
    if (!best || m.timestamp > best.timestamp) {
      best = m;
    }
  }
  return best;
}

/**
 * Cross-platform SaveStore preserving Android `SaveStore.kt` parity verbatim:
 * - `saves/auto.json`, `saves/quick.json`, `saves/quick.prev.json`, `saves/undo.json`, `saves/slot_01..36.json`
 * - Sidecar `.lock` files + `saves/locks.json` manifest
 * - Atomic writes; locked user slots (`>= 0`) refuse overwrite & delete
 */
export class SaveStore {
  private readonly platform: PlatformServices;
  private readonly dir: string;
  private readonly now: () => number;

  constructor(platform: PlatformServices, dir = 'saves', now: () => number = Date.now) {
    this.platform = platform;
    this.dir = dir.replace(/\/+$/, '');
    this.now = now;
  }

  private rel(name: string): string {
    return `${this.dir}/${name}`;
  }

  async exists(slot: number): Promise<boolean> {
    return (await this.platform.statFile(this.rel(saveFileNameForSlot(slot)))) !== null;
  }

  async isLocked(slot: number): Promise<boolean> {
    if (slot < QUICK_SLOT || slot > SLOT_COUNT) return false;
    const sidecar = await this.platform.statFile(this.rel(lockFileNameForSlot(slot)));
    if (sidecar !== null) return true;
    const rawLocks = await this.platform.readTextFile(this.rel(LOCKS_FILE));
    if (!rawLocks) return false;
    const doc = decodeLocksDocument(rawLocks);
    return doc ? doc.lockedSlots.includes(slot) : false;
  }

  async lockedSlots(): Promise<number[]> {
    const locked = new Set<number>();
    const files = await this.platform.listFiles(this.dir);
    for (const f of files) {
      if (f === 'quick.lock') locked.add(QUICK_SLOT);
      else {
        const m = /^slot_(\d{2})\.lock$/.exec(f);
        if (m) {
          const n = Number(m[1]);
          if (n >= 1 && n <= SLOT_COUNT) locked.add(n);
        }
      }
    }
    const rawLocks = await this.platform.readTextFile(this.rel(LOCKS_FILE));
    if (rawLocks) {
      const doc = decodeLocksDocument(rawLocks);
      if (doc) {
        for (const s of doc.lockedSlots) locked.add(s);
      }
    }
    return [...locked].sort((a, b) => a - b);
  }

  async setLocked(slot: number, locked: boolean): Promise<void> {
    if (slot < QUICK_SLOT || slot > SLOT_COUNT) return;
    const lockRel = this.rel(lockFileNameForSlot(slot));
    const current = new Set(await this.lockedSlots());
    if (locked) {
      await this.platform.writeTextFileAtomic(lockRel, '1');
      current.add(slot);
    } else {
      await this.platform.deleteFile(lockRel);
      current.delete(slot);
    }
    const doc: LocksDocument = {
      version: 1,
      updatedAtMs: this.now(),
      lockedSlots: [...current].sort((a, b) => a - b),
    };
    await this.platform.writeTextFileAtomic(this.rel(LOCKS_FILE), encodeLocksDocument(doc));
  }

  async write(slot: number, data: SaveData): Promise<boolean> {
    if (slot >= QUICK_SLOT && (await this.isLocked(slot))) {
      return false;
    }
    const targetRel = this.rel(saveFileNameForSlot(slot));
    if (slot === QUICK_SLOT) {
      const existing = await this.platform.readTextFile(targetRel);
      if (existing !== null) {
        await this.platform.writeTextFileAtomic(this.rel(QUICK_PREV_FILE), existing);
      } else {
        await this.platform.deleteFile(this.rel(QUICK_PREV_FILE));
      }
    }
    await this.platform.writeTextFileAtomic(targetRel, JSON.stringify(data));
    return true;
  }

  async read(slot: number): Promise<SaveData | null> {
    const raw = await this.platform.readTextFile(this.rel(saveFileNameForSlot(slot)));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SaveData;
    } catch {
      return null;
    }
  }

  async delete(slot: number): Promise<boolean> {
    if (slot >= QUICK_SLOT && (await this.isLocked(slot))) {
      return false;
    }
    const targetRel = this.rel(saveFileNameForSlot(slot));
    const existed = (await this.platform.statFile(targetRel)) !== null;
    if (!existed) return false;
    await this.platform.deleteFile(targetRel);
    return true;
  }

  async restoreQuickPrev(): Promise<SaveData | null> {
    const prevRel = this.rel(QUICK_PREV_FILE);
    const quickRel = this.rel(saveFileNameForSlot(QUICK_SLOT));
    const raw = await this.platform.readTextFile(prevRel);
    if (!raw) {
      await this.platform.deleteFile(quickRel);
      return null;
    }
    let parsed: SaveData | null = null;
    try {
      parsed = JSON.parse(raw) as SaveData;
    } catch {
      parsed = null;
    }
    if (parsed) {
      await this.platform.writeTextFileAtomic(quickRel, raw);
    } else {
      await this.platform.deleteFile(quickRel);
    }
    await this.platform.deleteFile(prevRel);
    return parsed;
  }

  async listMeta(): Promise<Map<number, SlotMeta>> {
    const locked = new Set(await this.lockedSlots());
    const out = new Map<number, SlotMeta>();
    for (const slot of CONTINUABLE_SLOTS) {
      const rel = this.rel(saveFileNameForSlot(slot));
      const raw = await this.platform.readTextFile(rel);
      if (!raw) continue;
      const st = await this.platform.statFile(rel);
      const preview = parseSavePreview(raw, st?.mtimeMs ?? 0);
      out.set(slot, {
        slot,
        timestamp: preview.timestampMs,
        scene: preview.scene,
        previewJp: preview.previewJp,
        previewCn: preview.previewCn,
        thumbnailBase64: preview.thumbnailBase64,
        locked: slot >= QUICK_SLOT && locked.has(slot),
      });
    }
    return out;
  }

  async readAuto(): Promise<SlotMeta | null> {
    const rel = this.rel(saveFileNameForSlot(AUTO_SLOT));
    const raw = await this.platform.readTextFile(rel);
    if (!raw) return null;
    const st = await this.platform.statFile(rel);
    const preview = parseSavePreview(raw, st?.mtimeMs ?? 0);
    return {
      slot: AUTO_SLOT,
      timestamp: preview.timestampMs,
      scene: preview.scene,
      previewJp: preview.previewJp,
      previewCn: preview.previewCn,
      thumbnailBase64: preview.thumbnailBase64,
      locked: false,
    };
  }

  async latestContinuable(): Promise<SlotMeta | null> {
    const metas = await this.listMeta();
    return latestSlotMeta(metas.values());
  }
}
