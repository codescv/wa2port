import { javaStringHash } from './java-hash.js';

/**
 * Order-faithful emulation of `java.util.HashMap` for Int / String keys: tracks the table capacity
 * history (default 16, ×2 when `size > 0.75·capacity`, `clear()` keeps the table, the copy
 * constructor pre-sizes it) so that iteration order — which leaks into kotlinx JSON output — is
 * byte-identical to the JVM. Tree bins (≥ 8 colliding keys) are not modelled.
 */
export class JHashMap<K extends number | string, V> {
  private readonly entries = new Map<K, { v: V; seq: number }>();
  private cap = 0;
  private presetCap = 0;
  private seq = 0;

  constructor(private readonly hashOf: (k: K) => number) {}

  static ints<V>(): JHashMap<number, V> {
    return new JHashMap<number, V>((k) => k | 0);
  }

  static strings<V>(): JHashMap<string, V> {
    return new JHashMap<string, V>(javaStringHash);
  }

  /** `HashMap(m)` copy constructor over [entries] in source iteration order. */
  static copyOf<K extends number | string, V>(hashOf: (k: K) => number, entries: Iterable<readonly [K, V]>): JHashMap<K, V> {
    const list = [...entries];
    const m = new JHashMap<K, V>(hashOf);
    if (list.length > 0) {
      const ft = Math.fround(Math.fround(list.length / 0.75) + 1);
      m.presetCap = tableSizeFor(Math.trunc(ft));
    }
    for (const [k, v] of list) m.set(k, v);
    return m;
  }

  get size(): number {
    return this.entries.size;
  }

  get(k: K): V | undefined {
    return this.entries.get(k)?.v;
  }

  has(k: K): boolean {
    return this.entries.has(k);
  }

  set(k: K, v: V): this {
    const e = this.entries.get(k);
    if (e) {
      e.v = v;
      return this;
    }
    if (this.cap === 0) this.cap = this.presetCap > 0 ? this.presetCap : 16;
    this.entries.set(k, { v, seq: this.seq++ });
    if (this.entries.size > this.cap * 0.75) this.cap *= 2;
    return this;
  }

  delete(k: K): boolean {
    return this.entries.delete(k);
  }

  clear(): void {
    this.entries.clear();
  }

  /** Keys in `HashMap` iteration order. */
  keys(): K[] {
    const mask = Math.max(this.cap, 1) - 1;
    return [...this.entries.entries()]
      .map(([k, e]) => {
        const h = this.hashOf(k);
        return { k, seq: e.seq, b: ((h ^ (h >>> 16)) & mask) >>> 0 };
      })
      .sort((a, b) => a.b - b.b || a.seq - b.seq)
      .map((x) => x.k);
  }

  values(): V[] {
    return this.keys().map((k) => this.entries.get(k)!.v);
  }

  entriesInOrder(): Array<[K, V]> {
    return this.keys().map((k) => [k, this.entries.get(k)!.v]);
  }

  [Symbol.iterator](): IterableIterator<[K, V]> {
    return this.entriesInOrder()[Symbol.iterator]();
  }
}

function tableSizeFor(c: number): number {
  let n = 1;
  while (n < c) n *= 2;
  return Math.min(n, 1 << 30);
}

/** Non-enumerable key-order list attached to int-keyed records (kotlinx `Map` iteration order). */
export const KEY_ORDER: unique symbol = Symbol.for('wa2port.keyOrder');

export function withKeyOrder<T extends object>(rec: T, order: readonly (number | string)[]): T {
  Object.defineProperty(rec, KEY_ORDER, { value: order.map(Number), enumerable: false, configurable: true });
  return rec;
}

export function keyOrderOf(rec: object): number[] {
  const o = (rec as { [KEY_ORDER]?: number[] })[KEY_ORDER];
  return o ? o.slice() : Object.keys(rec).map(Number);
}
