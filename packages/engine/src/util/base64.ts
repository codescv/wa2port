/** Pure-TS standard Base64 (RFC 4648, `java.util.Base64` basic encoder/decoder semantics). */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const REVERSE = (() => {
  const r = new Int16Array(256).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) r[ALPHABET.charCodeAt(i)] = i;
  return r;
})();

/** Encodes [bytes] with padding and no line wrapping (`Base64.getEncoder()` / `NO_WRAP`). */
export function base64Encode(bytes: Uint8Array): string {
  let out = '';
  const n = bytes.length;
  let i = 0;
  const parts: string[] = [];
  for (; i + 2 < n; i += 3) {
    const v = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += ALPHABET[(v >>> 18) & 63]! + ALPHABET[(v >>> 12) & 63]! + ALPHABET[(v >>> 6) & 63]! + ALPHABET[v & 63]!;
    if (out.length >= 8192) {
      parts.push(out);
      out = '';
    }
  }
  if (i < n) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < n ? bytes[i + 1]! : 0;
    const v = (b0 << 16) | (b1 << 8);
    out += ALPHABET[(v >>> 18) & 63]! + ALPHABET[(v >>> 12) & 63]!;
    out += i + 1 < n ? ALPHABET[(v >>> 6) & 63]! + '=' : '==';
  }
  parts.push(out);
  return parts.join('');
}

/**
 * Strict decoder matching `java.util.Base64.getDecoder()`: rejects characters outside the alphabet
 * (including whitespace) and malformed padding by throwing.
 */
export function base64Decode(text: string): Uint8Array {
  let len = text.length;
  if (len === 0) return new Uint8Array(0);
  let pad = 0;
  if (text.charCodeAt(len - 1) === 61) {
    pad++;
    if (len > 1 && text.charCodeAt(len - 2) === 61) pad++;
  }
  const dataLen = len - pad;
  if (pad > 0 && len % 4 !== 0) throw new Error('Input byte array has incorrect ending byte');
  const rem = dataLen % 4;
  if (rem === 1) throw new Error('Last unit does not have enough valid bits');
  const outLen = Math.floor(dataLen / 4) * 3 + (rem === 0 ? 0 : rem - 1);
  const out = new Uint8Array(outLen);
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < dataLen; i++) {
    const c = text.charCodeAt(i);
    const v = c < 256 ? REVERSE[c]! : -1;
    if (v < 0) throw new Error(`Illegal base64 character ${c.toString(16)}`);
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >>> bits) & 0xff;
    }
  }
  len = o;
  return len === out.length ? out : out.subarray(0, len);
}

/** URL-safe Base64 without padding (JWT segments). */
export function base64UrlEncode(bytes: Uint8Array): string {
  return base64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(text: string): Uint8Array {
  let s = text.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4 !== 0) s += '=';
  return base64Decode(s);
}
