// Copyright 2026 Google LLC

#include "wa2_core/codec.h"

#include <algorithm>
#include <cstring>

namespace wa2 {
namespace {

constexpr int kMaxBits = 15;

struct Huffman {
  int16_t count[kMaxBits + 1];
  int16_t symbol[320];
};

// Builds canonical decoding tables; returns <0 if over-subscribed.
int Construct(Huffman* h, const int16_t* length, int n) {
  std::memset(h->count, 0, sizeof(h->count));
  for (int s = 0; s < n; ++s) h->count[length[s]]++;
  if (h->count[0] == n) return 0;
  int left = 1;
  for (int len = 1; len <= kMaxBits; ++len) {
    left <<= 1;
    left -= h->count[len];
    if (left < 0) return left;
  }
  int16_t offs[kMaxBits + 1];
  offs[1] = 0;
  for (int len = 1; len < kMaxBits; ++len)
    offs[len + 1] = offs[len] + h->count[len];
  for (int s = 0; s < n; ++s) {
    if (length[s] != 0) h->symbol[offs[length[s]]++] = static_cast<int16_t>(s);
  }
  return left;
}

class Inflater {
 public:
  Inflater(const uint8_t* in, size_t n, std::vector<uint8_t>* out, size_t limit)
      : in_(in), n_(n), out_(out), limit_(limit) {}

  bool Run(std::string* error) {
    int last;
    do {
      if (!Bits(1, &last)) return Err(error, "truncated");
      int type;
      if (!Bits(2, &type)) return Err(error, "truncated");
      bool ok = false;
      if (type == 0)
        ok = Stored();
      else if (type == 1)
        ok = Fixed();
      else if (type == 2)
        ok = Dynamic();
      else
        return Err(error, "invalid block type");
      if (!ok) return Err(error, err_ ? err_ : "corrupt deflate data");
    } while (!last);
    return true;
  }
  size_t consumed() const { return pos_; }

 private:
  bool Err(std::string* error, const char* m) {
    if (error) *error = m;
    return false;
  }
  bool Bits(int need, int* v) {
    uint32_t val = bitbuf_;
    while (bitcnt_ < need) {
      if (pos_ >= n_) return false;
      val |= static_cast<uint32_t>(in_[pos_++]) << bitcnt_;
      bitcnt_ += 8;
    }
    bitbuf_ = val >> need;
    bitcnt_ -= need;
    *v = static_cast<int>(val & ((1u << need) - 1));
    return true;
  }
  bool Put(uint8_t b) {
    if (out_->size() >= limit_) {
      err_ = "output exceeds expected size";
      return false;
    }
    out_->push_back(b);
    return true;
  }
  bool Stored() {
    bitbuf_ = 0;
    bitcnt_ = 0;
    if (pos_ + 4 > n_) return false;
    unsigned len = in_[pos_] | (in_[pos_ + 1] << 8);
    unsigned nlen = in_[pos_ + 2] | (in_[pos_ + 3] << 8);
    pos_ += 4;
    if (len != (~nlen & 0xFFFF)) {
      err_ = "stored length mismatch";
      return false;
    }
    if (pos_ + len > n_) return false;
    for (unsigned k = 0; k < len; ++k) {
      if (!Put(in_[pos_++])) return false;
    }
    return true;
  }
  int Decode(const Huffman& h) {
    int code = 0, first = 0, index = 0;
    for (int len = 1; len <= kMaxBits; ++len) {
      int b;
      if (!Bits(1, &b)) return -1;
      code |= b;
      int count = h.count[len];
      if (code - count < first) return h.symbol[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    return -2;
  }
  bool Codes(const Huffman& lencode, const Huffman& distcode) {
    static constexpr int16_t kLBase[29] = {
        3,  4,  5,  6,  7,  8,  9,  10, 11,  13,  15,  17,  19,  23, 27,
        31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258};
    static constexpr int16_t kLExt[29] = {0, 0, 0, 0, 0, 0, 0, 0, 1, 1,
                                          1, 1, 2, 2, 2, 2, 3, 3, 3, 3,
                                          4, 4, 4, 4, 5, 5, 5, 5, 0};
    static constexpr int16_t kDBase[30] = {
        1,    2,    3,    4,    5,    7,    9,    13,    17,    25,
        33,   49,   65,   97,   129,  193,  257,  385,   513,   769,
        1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577};
    static constexpr int16_t kDExt[30] = {0, 0, 0,  0,  1,  1,  2,  2,  3,  3,
                                          4, 4, 5,  5,  6,  6,  7,  7,  8,  8,
                                          9, 9, 10, 10, 11, 11, 12, 12, 13, 13};
    while (true) {
      int sym = Decode(lencode);
      if (sym < 0) return false;
      if (sym < 256) {
        if (!Put(static_cast<uint8_t>(sym))) return false;
        continue;
      }
      if (sym == 256) return true;
      sym -= 257;
      if (sym >= 29) {
        err_ = "invalid length symbol";
        return false;
      }
      int extra;
      if (!Bits(kLExt[sym], &extra)) return false;
      int len = kLBase[sym] + extra;
      int dsym = Decode(distcode);
      if (dsym < 0) return false;
      if (dsym >= 30) {
        err_ = "invalid distance symbol";
        return false;
      }
      if (!Bits(kDExt[dsym], &extra)) return false;
      size_t dist = static_cast<size_t>(kDBase[dsym] + extra);
      if (dist > out_->size()) {
        err_ = "distance too far back";
        return false;
      }
      for (int k = 0; k < len; ++k) {
        uint8_t b = (*out_)[out_->size() - dist];
        if (!Put(b)) return false;
      }
    }
  }
  struct FixedTables {
    Huffman lencode;
    Huffman distcode;
    FixedTables() {
      int16_t lengths[288];
      int s = 0;
      for (; s < 144; ++s) lengths[s] = 8;
      for (; s < 256; ++s) lengths[s] = 9;
      for (; s < 280; ++s) lengths[s] = 7;
      for (; s < 288; ++s) lengths[s] = 8;
      Construct(&lencode, lengths, 288);
      for (s = 0; s < 30; ++s) lengths[s] = 5;
      Construct(&distcode, lengths, 30);
    }
  };
  bool Fixed() {
    // C++11 magic static: initialised exactly once, thread-safe, immutable.
    static const FixedTables* const kTables = new FixedTables();
    return Codes(kTables->lencode, kTables->distcode);
  }
  bool Dynamic() {
    static constexpr int16_t kOrder[19] = {16, 17, 18, 0, 8,  7, 9,  6, 10, 5,
                                           11, 4,  12, 3, 13, 2, 14, 1, 15};
    int nlen, ndist, ncode;
    if (!Bits(5, &nlen) || !Bits(5, &ndist) || !Bits(4, &ncode)) return false;
    nlen += 257;
    ndist += 1;
    ncode += 4;
    if (nlen > 286 || ndist > 30) {
      err_ = "bad counts";
      return false;
    }
    int16_t lengths[320] = {};
    for (int k = 0; k < ncode; ++k) {
      int v;
      if (!Bits(3, &v)) return false;
      lengths[kOrder[k]] = static_cast<int16_t>(v);
    }
    Huffman lencode, distcode;
    if (Construct(&lencode, lengths, 19) != 0) {
      err_ = "incomplete code-length code";
      return false;
    }
    int index = 0;
    while (index < nlen + ndist) {
      int sym = Decode(lencode);
      if (sym < 0) return false;
      if (sym < 16) {
        lengths[index++] = static_cast<int16_t>(sym);
        continue;
      }
      int len = 0, rep;
      if (sym == 16) {
        if (index == 0) {
          err_ = "repeat with no first length";
          return false;
        }
        len = lengths[index - 1];
        if (!Bits(2, &rep)) return false;
        rep += 3;
      } else if (sym == 17) {
        if (!Bits(3, &rep)) return false;
        rep += 3;
      } else {
        if (!Bits(7, &rep)) return false;
        rep += 11;
      }
      if (index + rep > nlen + ndist) {
        err_ = "too many lengths";
        return false;
      }
      while (rep--) lengths[index++] = static_cast<int16_t>(len);
    }
    if (lengths[256] == 0) {
      err_ = "no end-of-block code";
      return false;
    }
    if (Construct(&lencode, lengths, nlen) < 0) {
      err_ = "over-subscribed literal/length code";
      return false;
    }
    if (Construct(&distcode, lengths + nlen, ndist) < 0) {
      err_ = "over-subscribed distance code";
      return false;
    }
    return Codes(lencode, distcode);
  }

  const uint8_t* in_;
  size_t n_;
  size_t pos_ = 0;
  uint32_t bitbuf_ = 0;
  int bitcnt_ = 0;
  std::vector<uint8_t>* out_;
  size_t limit_;
  const char* err_ = nullptr;
};

class BitWriter {
 public:
  void Put(uint32_t value, int bits) {  // LSB-first
    acc_ |= static_cast<uint64_t>(value) << n_;
    n_ += bits;
    while (n_ >= 8) {
      out.push_back(static_cast<uint8_t>(acc_));
      acc_ >>= 8;
      n_ -= 8;
    }
  }
  void PutCode(uint32_t code, int bits) {  // Huffman codes are MSB-first
    uint32_t rev = 0;
    for (int i = 0; i < bits; ++i) rev |= ((code >> i) & 1u) << (bits - 1 - i);
    Put(rev, bits);
  }
  void Flush() {
    if (n_ > 0) out.push_back(static_cast<uint8_t>(acc_));
    acc_ = 0;
    n_ = 0;
  }
  std::vector<uint8_t> out;

 private:
  uint64_t acc_ = 0;
  int n_ = 0;
};

void FixedLiteral(BitWriter* w, int sym) {
  if (sym < 144)
    w->PutCode(0x30 + sym, 8);
  else if (sym < 256)
    w->PutCode(0x190 + (sym - 144), 9);
  else if (sym < 280)
    w->PutCode(sym - 256, 7);
  else
    w->PutCode(0xC0 + (sym - 280), 8);
}

void AppendAdler(std::vector<uint8_t>* out, uint32_t a) {
  out->push_back(static_cast<uint8_t>(a >> 24));
  out->push_back(static_cast<uint8_t>(a >> 16));
  out->push_back(static_cast<uint8_t>(a >> 8));
  out->push_back(static_cast<uint8_t>(a));
}

}  // namespace

bool InflateRaw(const uint8_t* data, size_t size, int64_t expected_size,
                std::vector<uint8_t>* out, std::string* error) {
  out->clear();
  size_t limit =
      expected_size >= 0 ? static_cast<size_t>(expected_size) : (512u << 20);
  if (expected_size >= 0) out->reserve(limit);
  Inflater inf(data, size, out, limit);
  if (!inf.Run(error)) return false;
  if (expected_size >= 0 && out->size() != static_cast<size_t>(expected_size)) {
    if (error) *error = "inflate size mismatch";
    return false;
  }
  return true;
}

uint32_t Adler32(const uint8_t* data, size_t size) {
  uint32_t a = 1, b = 0;
  for (size_t i = 0; i < size; ++i) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return (b << 16) | a;
}

bool InflateZlib(const uint8_t* data, size_t size, size_t expected_size,
                 std::vector<uint8_t>* out, std::string* error) {
  if (size < 6) {
    if (error) *error = "zlib stream too short";
    return false;
  }
  unsigned cmf = data[0], flg = data[1];
  if ((cmf & 0x0F) != 8 || ((cmf << 8) | flg) % 31 != 0 || (flg & 0x20)) {
    if (error) *error = "bad zlib header";
    return false;
  }
  out->clear();
  out->reserve(std::min(expected_size, std::max<size_t>(size * 4, 65536)));
  Inflater inf(data + 2, size - 2, out, expected_size);
  if (!inf.Run(error)) return false;
  if (out->size() != expected_size) {
    if (error) *error = "inflate size mismatch";
    return false;
  }
  size_t trailer = 2 + inf.consumed();
  if (trailer + 4 > size) {
    if (error) *error = "truncated zlib stream (missing adler32)";
    return false;
  }
  uint32_t want = (static_cast<uint32_t>(data[trailer]) << 24) |
                  (static_cast<uint32_t>(data[trailer + 1]) << 16) |
                  (static_cast<uint32_t>(data[trailer + 2]) << 8) |
                  data[trailer + 3];
  if (want != Adler32(out->data(), out->size())) {
    if (error) *error = "adler32 mismatch";
    return false;
  }
  return true;
}

std::vector<uint8_t> ZlibStore(const uint8_t* data, size_t size) {
  std::vector<uint8_t> out = {0x78, 0x01};
  size_t pos = 0;
  do {
    size_t n = std::min<size_t>(size - pos, 65535);
    bool last = pos + n >= size;
    out.push_back(last ? 1 : 0);
    out.push_back(static_cast<uint8_t>(n));
    out.push_back(static_cast<uint8_t>(n >> 8));
    out.push_back(static_cast<uint8_t>(~n));
    out.push_back(static_cast<uint8_t>((~n) >> 8));
    out.insert(out.end(), data + pos, data + pos + n);
    pos += n;
  } while (pos < size);
  AppendAdler(&out, Adler32(data, size));
  return out;
}

std::vector<uint8_t> ZlibCompressFixed(const uint8_t* data, size_t size) {
  static constexpr int kLBase[29] = {
      3,  4,  5,  6,  7,  8,  9,  10, 11,  13,  15,  17,  19,  23, 27,
      31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258};
  static constexpr int kLExt[29] = {0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2,
                                    2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0};
  static constexpr int kDBase[30] = {
      1,    2,    3,    4,    5,    7,    9,    13,    17,    25,
      33,   49,   65,   97,   129,  193,  257,  385,   513,   769,
      1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577};
  static constexpr int kDExt[30] = {0, 0, 0,  0,  1,  1,  2,  2,  3,  3,
                                    4, 4, 5,  5,  6,  6,  7,  7,  8,  8,
                                    9, 9, 10, 10, 11, 11, 12, 12, 13, 13};
  BitWriter w;
  w.Put(0x78, 8);
  w.Put(0x01, 8);
  w.Put(1, 1);  // final
  w.Put(1, 2);  // fixed Huffman
  std::vector<int> head(1 << 15, -1);
  size_t i = 0;
  while (i < size) {
    int best_len = 0;
    size_t best_dist = 0;
    if (i + 3 <= size) {
      uint32_t h =
          ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & 0x7FFF;
      int cand = head[h];
      head[h] = static_cast<int>(i);
      if (cand >= 0 && i - cand <= 32768) {
        size_t maxlen = std::min<size_t>(258, size - i);
        size_t l = 0;
        while (l < maxlen && data[cand + l] == data[i + l]) ++l;
        if (l >= 3) {
          best_len = static_cast<int>(l);
          best_dist = i - cand;
        }
      }
    }
    if (best_len >= 3) {
      int ls = 28;
      while (ls > 0 && kLBase[ls] > best_len) --ls;
      FixedLiteral(&w, 257 + ls);
      w.Put(static_cast<uint32_t>(best_len - kLBase[ls]), kLExt[ls]);
      int ds = 29;
      while (ds > 0 && kDBase[ds] > static_cast<int>(best_dist)) --ds;
      w.PutCode(static_cast<uint32_t>(ds), 5);
      w.Put(static_cast<uint32_t>(best_dist - kDBase[ds]), kDExt[ds]);
      i += best_len;
    } else {
      FixedLiteral(&w, data[i]);
      ++i;
    }
  }
  FixedLiteral(&w, 256);
  w.Flush();
  AppendAdler(&w.out, Adler32(data, size));
  return w.out;
}

// ---------------------------------------------------------------- SHA-256

namespace {
constexpr uint32_t kK[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
inline uint32_t Rotr(uint32_t x, int n) { return (x >> n) | (x << (32 - n)); }
}  // namespace

Sha256::Sha256() {
  static constexpr uint32_t kInit[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372,
                                        0xa54ff53a, 0x510e527f, 0x9b05688c,
                                        0x1f83d9ab, 0x5be0cd19};
  std::memcpy(h_, kInit, sizeof(h_));
}

void Sha256::Block(const uint8_t* p) {
  uint32_t w[64];
  for (int i = 0; i < 16; ++i) {
    w[i] = (static_cast<uint32_t>(p[4 * i]) << 24) |
           (static_cast<uint32_t>(p[4 * i + 1]) << 16) |
           (static_cast<uint32_t>(p[4 * i + 2]) << 8) | p[4 * i + 3];
  }
  for (int i = 16; i < 64; ++i) {
    uint32_t s0 = Rotr(w[i - 15], 7) ^ Rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
    uint32_t s1 = Rotr(w[i - 2], 17) ^ Rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }
  uint32_t a = h_[0], b = h_[1], c = h_[2], d = h_[3], e = h_[4], f = h_[5],
           g = h_[6], h = h_[7];
  for (int i = 0; i < 64; ++i) {
    uint32_t s1 = Rotr(e, 6) ^ Rotr(e, 11) ^ Rotr(e, 25);
    uint32_t ch = (e & f) ^ (~e & g);
    uint32_t t1 = h + s1 + ch + kK[i] + w[i];
    uint32_t s0 = Rotr(a, 2) ^ Rotr(a, 13) ^ Rotr(a, 22);
    uint32_t mj = (a & b) ^ (a & c) ^ (b & c);
    uint32_t t2 = s0 + mj;
    h = g;
    g = f;
    f = e;
    e = d + t1;
    d = c;
    c = b;
    b = a;
    a = t1 + t2;
  }
  h_[0] += a;
  h_[1] += b;
  h_[2] += c;
  h_[3] += d;
  h_[4] += e;
  h_[5] += f;
  h_[6] += g;
  h_[7] += h;
}

void Sha256::Update(const uint8_t* data, size_t size) {
  total_ += size;
  while (size > 0) {
    size_t n = std::min(size, sizeof(buf_) - buf_len_);
    std::memcpy(buf_ + buf_len_, data, n);
    buf_len_ += n;
    data += n;
    size -= n;
    if (buf_len_ == 64) {
      Block(buf_);
      buf_len_ = 0;
    }
  }
}

std::array<uint8_t, 32> Sha256::Final() {
  uint64_t bits = total_ * 8;
  uint8_t pad = 0x80;
  Update(&pad, 1);
  uint8_t zero = 0;
  while (buf_len_ != 56) Update(&zero, 1);
  uint8_t len[8];
  for (int i = 0; i < 8; ++i)
    len[i] = static_cast<uint8_t>(bits >> (56 - 8 * i));
  Update(len, 8);
  std::array<uint8_t, 32> out;
  for (int i = 0; i < 8; ++i) {
    out[4 * i] = static_cast<uint8_t>(h_[i] >> 24);
    out[4 * i + 1] = static_cast<uint8_t>(h_[i] >> 16);
    out[4 * i + 2] = static_cast<uint8_t>(h_[i] >> 8);
    out[4 * i + 3] = static_cast<uint8_t>(h_[i]);
  }
  return out;
}

std::array<uint8_t, 32> Sha256::Hash(std::string_view s) {
  Sha256 h;
  h.Update(s);
  return h.Final();
}

std::string Sha256::Hex(const std::array<uint8_t, 32>& d) {
  static constexpr char kHex[] = "0123456789abcdef";
  std::string s;
  for (uint8_t b : d) {
    s.push_back(kHex[b >> 4]);
    s.push_back(kHex[b & 15]);
  }
  return s;
}

}  // namespace wa2
