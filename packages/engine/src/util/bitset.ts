/**
 * `java.util.BitSet` look-alike with byte-exact `toByteArray()` / `valueOf(bytes)` (the sync wire
 * format stores `Base64(BitSet.toByteArray())` per scene in `system.json`).
 */
export class BitSet {
  private bytes: Uint8Array;

  constructor(initialBytes = 8) {
    this.bytes = new Uint8Array(Math.max(1, initialBytes));
  }

  static valueOf(src: Uint8Array): BitSet {
    let n = src.length;
    while (n > 0 && src[n - 1] === 0) n--;
    const b = new BitSet(n);
    b.bytes.set(src.subarray(0, n));
    return b;
  }

  get(i: number): boolean {
    if (i < 0) throw new RangeError(`bitIndex < 0: ${i}`);
    const k = i >>> 3;
    return k < this.bytes.length && (this.bytes[k]! & (1 << (i & 7))) !== 0;
  }

  set(i: number): void {
    if (i < 0) throw new RangeError(`bitIndex < 0: ${i}`);
    const k = i >>> 3;
    if (k >= this.bytes.length) {
      const grown = new Uint8Array(Math.max(k + 1, this.bytes.length * 2));
      grown.set(this.bytes);
      this.bytes = grown;
    }
    this.bytes[k]! |= 1 << (i & 7);
  }

  or(other: BitSet): void {
    const ob = other.bytes;
    if (ob.length > this.bytes.length) {
      const grown = new Uint8Array(ob.length);
      grown.set(this.bytes);
      this.bytes = grown;
    }
    for (let i = 0; i < ob.length; i++) this.bytes[i]! |= ob[i]!;
  }

  cardinality(): number {
    let c = 0;
    for (const x of this.bytes) {
      let v = x;
      while (v) {
        v &= v - 1;
        c++;
      }
    }
    return c;
  }

  /** Highest set bit + 1 (`BitSet.length()`). */
  length(): number {
    for (let k = this.bytes.length - 1; k >= 0; k--) {
      const v = this.bytes[k]!;
      if (v !== 0) return k * 8 + (32 - Math.clz32(v));
    }
    return 0;
  }

  /** Little-endian bytes without trailing zero bytes (`BitSet.toByteArray()`). */
  toByteArray(): Uint8Array {
    const n = (this.length() + 7) >>> 3;
    return this.bytes.slice(0, n);
  }

  clone(): BitSet {
    return BitSet.valueOf(this.toByteArray());
  }
}
