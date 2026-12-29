/**
 * Classic Okumura LZSS as used by Leaf's KCAP packer (port of `OkumuraLzss.kt`).
 *
 * 4 KiB ring buffer pre-filled with zeros, write position starts at 0xFEE, each flag byte covers
 * eight items (LSB first), flag bit 1 = literal byte, flag bit 0 = 2-byte back-reference
 * `lo | (hi & 0xF0) << 4` (12-bit ring offset) with length `(hi & 0x0F) + 3`.
 */
const RING_SIZE = 0x1000;
const RING_MASK = RING_SIZE - 1;
const RING_START = 0xfee;

export const OkumuraLzss = {
  /**
   * Decompresses [srcLen] bytes of [src] starting at [srcOff] until exactly [usize] bytes have been
   * produced (or the input runs out, in which case the output is zero-padded to [usize]).
   * Deliberately ignores any "compressed size" header (CK-GAL wrote `csize = entry.size - 8`).
   */
  decompress(src: Uint8Array, srcOff: number, srcLen: number, usize: number): Uint8Array {
    const out = new Uint8Array(usize);
    const ring = new Uint8Array(RING_SIZE);
    let r = RING_START;
    let o = 0;
    let i = srcOff;
    const end = Math.min(srcOff + srcLen, src.length);
    while (i < end && o < usize) {
      let flags = src[i++]!;
      let bit = 0;
      while (bit < 8 && o < usize) {
        if ((flags & 1) !== 0) {
          if (i >= end) break;
          const c = src[i++]!;
          out[o++] = c;
          ring[r] = c;
          r = (r + 1) & RING_MASK;
        } else {
          if (i + 1 >= end) {
            i = end;
            break;
          }
          const lo = src[i]!;
          const hi = src[i + 1]!;
          i += 2;
          let pos = lo | ((hi & 0xf0) << 4);
          const len = (hi & 0x0f) + 3;
          let k = 0;
          while (k < len && o < usize) {
            const c = ring[pos]!;
            out[o++] = c;
            ring[r] = c;
            r = (r + 1) & RING_MASK;
            pos = (pos + 1) & RING_MASK;
            k++;
          }
        }
        flags >>>= 1;
        bit++;
      }
    }
    return out;
  },
};
