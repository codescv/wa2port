/**
 * Emulates `java.util.HashMap<Int, V>` iteration order for a map populated by `put`s of
 * [keysInInsertionOrder] (duplicates keep their first position, no removals). Kotlin `:core`
 * iterates a few such maps where the order is observable (e.g. `LscrProgram.elseEnd` propagation,
 * `forByCond.values.firstOrNull`), so the TS port reproduces it: buckets by
 * `(h ^ (h >>> 16)) & (capacity - 1)` with the default 16 / 0.75 growth policy, insertion order
 * inside a bucket (tree bins are not modelled; they need ≥ 8 colliding keys).
 */
export function javaIntHashOrder(keysInInsertionOrder: Iterable<number>): number[] {
  const seen = new Set<number>();
  const keys: number[] = [];
  for (const k of keysInInsertionOrder) {
    if (!seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  let cap = 16;
  while (keys.length > cap * 0.75) cap *= 2;
  const mask = cap - 1;
  const bucket = (k: number) => ((k ^ (k >>> 16)) & mask) >>> 0;
  return keys
    .map((k, idx) => ({ k, idx, b: bucket(k | 0) }))
    .sort((x, y) => x.b - y.b || x.idx - y.idx)
    .map((e) => e.k);
}

/** `String.hashCode()` (Java). */
export function javaStringHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

/** Iteration order of a `java.util.HashMap<String, V>` populated in insertion order (no tree bins). */
export function javaStringHashOrder(keysInInsertionOrder: Iterable<string>): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const k of keysInInsertionOrder) {
    if (!seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  let cap = 16;
  while (keys.length > cap * 0.75) cap *= 2;
  const mask = cap - 1;
  return keys
    .map((k, idx) => {
      const h = javaStringHash(k);
      return { k, idx, b: ((h ^ (h >>> 16)) & mask) >>> 0 };
    })
    .sort((x, y) => x.b - y.b || x.idx - y.idx)
    .map((e) => e.k);
}
