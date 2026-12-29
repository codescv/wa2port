// Copyright 2026 Google LLC
//
// Clean-room Ogg + Vorbis I decoder written from the Xiph.Org specifications
// (RFC 3533 for Ogg, "Vorbis I specification" for the codec), plus a RIFF WAVE
// reader. See ogg_vorbis.h for the API.
//
// Structure of this file:
//   1. Small utilities (CRC-32, little-endian loads, ilog, float32_unpack).
//   2. Ogg page parsing and packet reassembly (PacketReader).
//   3. LSB-first bit reader with end-of-packet tracking (BitReader).
//   4. Codebooks: Huffman tree from codeword lengths + VQ lookup tables.
//   5. Setup structures: floors 0/1, residues 0/1/2, mappings, modes.
//   6. IMDCT (DCT-IV through an N/4-point complex FFT).
//   7. Audio packet decode, windowing / overlap-add, granule trimming.
//   8. RIFF WAVE decoder and the format-sniffing entry point.

#include "wa2_core/ogg_vorbis.h"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace wa2 {
namespace {

constexpr double kPi = 3.14159265358979323846;

// Upper bound on memory allocated while parsing the setup header (codebook
// lengths, Huffman tables, VQ tables). Real libvorbis streams use < 1 MB.
constexpr size_t kSetupMemoryBudget = 64u << 20;

// Upper bound on the number of int16 samples DecodeOggVorbis() will produce
// (about 23 minutes of 48 kHz stereo), so hostile input cannot exhaust memory.
constexpr size_t kMaxOneShotSamples = size_t{1} << 27;

// Granule positions at or above this are treated as unknown (keeps the
// sample arithmetic far from int64 overflow).
constexpr int64_t kMaxGranule = std::numeric_limits<int64_t>::max() / 4;

void SetError(std::string* error, const char* message) {
  if (error != nullptr) *error = message;
}

// ---------------------------------------------------------------------------
// 1. Utilities.
// ---------------------------------------------------------------------------

struct CrcTable {
  uint32_t v[256];
};

constexpr CrcTable MakeCrcTable() {
  CrcTable table{};
  for (uint32_t i = 0; i < 256; ++i) {
    uint32_t r = i << 24;
    for (int j = 0; j < 8; ++j) {
      r = (r & 0x80000000u) ? (r << 1) ^ 0x04c11db7u : (r << 1);
    }
    table.v[i] = r;
  }
  return table;
}

// Ogg CRC-32: polynomial 0x04c11db7, MSB-first, init 0, no final xor.
constexpr CrcTable kOggCrcTable = MakeCrcTable();

uint32_t OggCrcUpdate(uint32_t crc, const uint8_t* p, size_t n) {
  for (size_t i = 0; i < n; ++i) {
    crc = (crc << 8) ^ kOggCrcTable.v[((crc >> 24) ^ p[i]) & 0xff];
  }
  return crc;
}

inline uint16_t LoadLe16(const uint8_t* p) {
  return static_cast<uint16_t>(p[0] | (p[1] << 8));
}

inline uint32_t LoadLe32(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) |
         (static_cast<uint32_t>(p[3]) << 24);
}

inline uint64_t LoadLe64(const uint8_t* p) {
  return static_cast<uint64_t>(LoadLe32(p)) |
         (static_cast<uint64_t>(LoadLe32(p + 4)) << 32);
}

// Vorbis ilog(): number of bits needed to represent v (ilog(0) == 0).
inline int ILog(uint32_t v) {
  int r = 0;
  while (v != 0) {
    ++r;
    v >>= 1;
  }
  return r;
}

inline uint32_t Reverse32(uint32_t v) {
  v = ((v >> 1) & 0x55555555u) | ((v & 0x55555555u) << 1);
  v = ((v >> 2) & 0x33333333u) | ((v & 0x33333333u) << 2);
  v = ((v >> 4) & 0x0f0f0f0fu) | ((v & 0x0f0f0f0fu) << 4);
  v = ((v >> 8) & 0x00ff00ffu) | ((v & 0x00ff00ffu) << 8);
  return (v >> 16) | (v << 16);
}

// Vorbis float32_unpack(): 21-bit mantissa, 10-bit biased exponent, sign.
double Float32Unpack(uint32_t x) {
  const double mantissa = static_cast<double>(x & 0x1fffffu);
  const int exponent = static_cast<int>((x & 0x7fe00000u) >> 21);
  const double value = std::ldexp(mantissa, exponent - 788);
  return (x & 0x80000000u) ? -value : value;
}

// Float sample in [-1, 1] to int16, round-to-nearest (same as libvorbis'
// vorbisfile and FFmpeg's swresample), NaN-safe.
inline int16_t FloatToS16(float x) {
  float v = x * 32768.0f;
  if (!(v == v)) return 0;  // NaN.
  if (v >= 32767.0f) return 32767;
  if (v <= -32768.0f) return -32768;
  return static_cast<int16_t>(std::lrint(v));
}

// ---------------------------------------------------------------------------
// 2. Ogg pages and packets.
// ---------------------------------------------------------------------------

struct OggPage {
  size_t body = 0;        // Absolute offset of the page body.
  size_t total_size = 0;  // Header + lacing + body.
  const uint8_t* lacing = nullptr;
  int segments = 0;
  uint8_t flags = 0;  // 1 = continued, 2 = BOS, 4 = EOS.
  int64_t granule = -1;
  uint32_t serial = 0;
  uint32_t sequence = 0;
};

constexpr uint8_t kPageContinued = 1;
constexpr uint8_t kPageEos = 4;

// Parses a complete page at `pos`. Fails if there is no structurally valid
// (and, if requested, CRC-correct) page entirely inside the buffer there.
bool ParsePage(const uint8_t* data, size_t size, size_t pos, bool verify_crc,
               OggPage* page) {
  if (pos > size || size - pos < 27) return false;
  const uint8_t* p = data + pos;
  if (p[0] != 'O' || p[1] != 'g' || p[2] != 'g' || p[3] != 'S' || p[4] != 0) {
    return false;
  }
  const int segments = p[26];
  if (size - pos < 27u + segments) return false;
  size_t body_size = 0;
  for (int i = 0; i < segments; ++i) body_size += p[27 + i];
  const size_t total = 27u + segments + body_size;
  if (size - pos < total) return false;
  if (verify_crc) {
    static constexpr uint8_t kZeros[4] = {0, 0, 0, 0};
    uint32_t crc = OggCrcUpdate(0, p, 22);
    crc = OggCrcUpdate(crc, kZeros, 4);
    crc = OggCrcUpdate(crc, p + 26, total - 26);
    if (crc != LoadLe32(p + 22)) return false;
  }
  page->body = pos + 27 + segments;
  page->total_size = total;
  page->lacing = p + 27;
  page->segments = segments;
  page->flags = p[5];
  page->granule = static_cast<int64_t>(LoadLe64(p + 6));
  page->serial = LoadLe32(p + 14);
  page->sequence = LoadLe32(p + 18);
  return true;
}

// Finds the next "OggS" capture pattern at or after `pos`; returns `size` if
// none.
size_t FindCapture(const uint8_t* data, size_t size, size_t pos) {
  while (pos + 4 <= size) {
    const void* hit = std::memchr(data + pos, 'O', size - pos - 3);
    if (hit == nullptr) return size;
    pos = static_cast<size_t>(static_cast<const uint8_t*>(hit) - data);
    if (data[pos + 1] == 'g' && data[pos + 2] == 'g' && data[pos + 3] == 'S') {
      return pos;
    }
    ++pos;
  }
  return size;
}

struct OggPacket {
  const uint8_t* data = nullptr;
  size_t size = 0;
  int64_t granule = -1;  // Page granule if this is the page's last packet.
  bool eos = false;      // Last packet of the EOS page.
};

// Reassembles the packets of the first logical bitstream in a buffer.
class PacketReader {
 public:
  void Init(const uint8_t* data, size_t size, bool verify_crc) {
    data_ = data;
    size_ = size;
    verify_crc_ = verify_crc;
    Reset();
  }

  void Reset() {
    next_page_pos_ = 0;
    have_page_ = false;
    serial_locked_ = false;
    serial_ = 0;
    expected_sequence_ = 0;
    finished_ = false;
    in_partial_ = false;
    skipping_ = false;
    partial_.clear();
  }

  // Returns the next packet, or false at the end of the logical stream. The
  // returned data stays valid until the next call.
  bool Next(OggPacket* packet) {
    if (!in_partial_) partial_.clear();
    for (;;) {
      if (!have_page_) {
        if (finished_ || !LoadNextPage()) {
          finished_ = true;
          return false;
        }
      }
      while (segment_ < page_.segments) {
        const int len = page_.lacing[segment_];
        const uint8_t* src = data_ + page_.body + segment_offset_;
        const int index = segment_;
        ++segment_;
        segment_offset_ += len;
        if (skipping_) {
          // Tail of a packet whose beginning was lost.
          if (len < 255) skipping_ = false;
          continue;
        }
        if (len == 255) {
          partial_.insert(partial_.end(), src, src + len);
          in_partial_ = true;
          continue;
        }
        const bool last = index == last_complete_segment_;
        packet->granule = last ? page_.granule : -1;
        packet->eos = last && (page_.flags & kPageEos) != 0;
        if (in_partial_) {
          partial_.insert(partial_.end(), src, src + len);
          in_partial_ = false;
          packet->data = partial_.data();
          packet->size = partial_.size();
        } else {
          packet->data = src;
          packet->size = static_cast<size_t>(len);
        }
        if (packet->eos) finished_ = true;
        return true;
      }
      have_page_ = false;
      if (page_.flags & kPageEos) finished_ = true;
    }
  }

 private:
  bool LoadNextPage() {
    while (next_page_pos_ < size_) {
      OggPage page;
      if (!ParsePage(data_, size_, next_page_pos_, verify_crc_, &page)) {
        next_page_pos_ = FindCapture(data_, size_, next_page_pos_ + 1);
        continue;
      }
      next_page_pos_ += page.total_size;
      if (!serial_locked_) {
        serial_locked_ = true;
        serial_ = page.serial;
        expected_sequence_ = page.sequence;
      } else if (page.serial != serial_) {
        continue;  // Other logical stream (multiplexed or chained).
      }
      const bool gap = page.sequence != expected_sequence_;
      expected_sequence_ = page.sequence + 1;
      if (gap && in_partial_) {
        // Lost the rest of the pending packet.
        in_partial_ = false;
        partial_.clear();
      }
      if (page.flags & kPageContinued) {
        // Leading segments continue a packet; if we do not hold its start,
        // drop them.
        skipping_ = !in_partial_;
      } else {
        skipping_ = false;
        if (in_partial_) {
          in_partial_ = false;
          partial_.clear();
        }
      }
      page_ = page;
      segment_ = 0;
      segment_offset_ = 0;
      last_complete_segment_ = -1;
      for (int i = 0; i < page.segments; ++i) {
        if (page.lacing[i] < 255) last_complete_segment_ = i;
      }
      have_page_ = true;
      return true;
    }
    return false;
  }

  const uint8_t* data_ = nullptr;
  size_t size_ = 0;
  bool verify_crc_ = true;
  size_t next_page_pos_ = 0;
  bool have_page_ = false;
  OggPage page_;
  int segment_ = 0;
  size_t segment_offset_ = 0;
  int last_complete_segment_ = -1;
  bool serial_locked_ = false;
  uint32_t serial_ = 0;
  uint32_t expected_sequence_ = 0;
  bool finished_ = false;
  bool in_partial_ = false;
  bool skipping_ = false;
  std::vector<uint8_t> partial_;
};

// Granule position of the last page of the first logical stream, or -1.
int64_t FindLastGranule(const uint8_t* data, size_t size, bool verify_crc) {
  OggPage first;
  const size_t first_pos = FindCapture(data, size, 0);
  size_t pos = first_pos;
  while (pos < size && !ParsePage(data, size, pos, verify_crc, &first)) {
    pos = FindCapture(data, size, pos + 1);
  }
  if (pos >= size) return -1;
  const uint32_t serial = first.serial;
  // Scan backwards from the end for the last complete page of this stream
  // carrying a granule position.
  if (size < 27) return -1;
  size_t i = size - 27;
  for (;;) {
    if (data[i] == 'O' && data[i + 1] == 'g' && data[i + 2] == 'g' &&
        data[i + 3] == 'S') {
      OggPage page;
      if (ParsePage(data, size, i, verify_crc, &page) &&
          page.serial == serial && page.granule != -1) {
        return page.granule;
      }
    }
    if (i == pos) break;
    --i;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// 3. Bit reader (Vorbis packs bits LSB-first).
// ---------------------------------------------------------------------------

class BitReader {
 public:
  BitReader(const uint8_t* data, size_t size) : data_(data), size_(size) {}

  // Reads `bits` (0..32) bits. Past the end of the packet, returns 0 and
  // latches the end-of-packet flag.
  uint32_t Read(int bits) {
    if (bits <= 0) return 0;
    Refill();
    if (bits > acc_bits_) {
      MarkEnd();
      return 0;
    }
    const uint32_t v =
        static_cast<uint32_t>(acc_ & ((uint64_t{1} << bits) - 1));
    acc_ >>= bits;
    acc_bits_ -= bits;
    return v;
  }

  bool ReadFlag() { return Read(1) != 0; }

  // Next 32 bits without consuming them (zero-padded past the end).
  uint32_t Peek32() {
    Refill();
    return static_cast<uint32_t>(acc_);
  }

  // Consumes `bits` previously peeked. Returns false (and latches the
  // end-of-packet flag) if fewer bits remain.
  bool Skip(int bits) {
    if (bits > acc_bits_) {
      MarkEnd();
      return false;
    }
    acc_ >>= bits;
    acc_bits_ -= bits;
    return true;
  }

  bool end() const { return end_; }

  uint64_t bits_left() const {
    return static_cast<uint64_t>(acc_bits_) +
           8 * static_cast<uint64_t>(size_ - pos_);
  }

 private:
  void Refill() {
    while (acc_bits_ <= 56 && pos_ < size_) {
      acc_ |= static_cast<uint64_t>(data_[pos_++]) << acc_bits_;
      acc_bits_ += 8;
    }
  }

  void MarkEnd() {
    end_ = true;
    acc_ = 0;
    acc_bits_ = 0;
    pos_ = size_;
  }

  const uint8_t* data_;
  size_t size_;
  size_t pos_ = 0;
  uint64_t acc_ = 0;
  int acc_bits_ = 0;
  bool end_ = false;
};

// ---------------------------------------------------------------------------
// 4. Codebooks.
// ---------------------------------------------------------------------------

constexpr int kFastBits = 10;

struct Codebook {
  int dims = 0;
  int entries = 0;
  int lookup_type = 0;
  int used_entries = 0;
  int single_entry = -1;  // Index of the only used entry, if exactly one.
  int single_length = 0;
  // Fast table indexed by the next kFastBits stream bits: entry (-1 = slow
  // path or invalid) and codeword length.
  std::vector<int32_t> fast_entry;
  std::vector<uint8_t> fast_length;
  // Codewords longer than kFastBits, left-aligned MSB-first, sorted.
  std::vector<uint32_t> long_codes;
  std::vector<int32_t> long_entries;
  std::vector<uint8_t> long_lengths;
  // VQ vectors, entries * dims (only if lookup_type != 0).
  std::vector<float> vq;

  // Decodes one entry number; -1 on end-of-packet or invalid codeword.
  int DecodeScalar(BitReader* br) const {
    if (single_entry >= 0) {
      return br->Skip(single_length) ? single_entry : -1;
    }
    if (used_entries == 0) return -1;
    const uint32_t bits = br->Peek32();
    const uint32_t fi = bits & ((1u << kFastBits) - 1);
    const int32_t fast = fast_entry[fi];
    if (fast >= 0) {
      return br->Skip(fast_length[fi]) ? fast : -1;
    }
    if (long_codes.empty()) return -1;
    const uint32_t v = Reverse32(bits);
    // Largest codeword <= v.
    auto it = std::upper_bound(long_codes.begin(), long_codes.end(), v);
    if (it == long_codes.begin()) return -1;
    const size_t idx = static_cast<size_t>(it - long_codes.begin()) - 1;
    const int len = long_lengths[idx];
    const uint32_t diff = v - long_codes[idx];
    if (len < 32 && (diff >> (32 - len)) != 0) return -1;
    if (len == 32 && diff != 0) return -1;
    return br->Skip(len) ? long_entries[idx] : -1;
  }

  // Decodes one VQ vector (dims floats); nullptr on end-of-packet.
  const float* DecodeVector(BitReader* br) const {
    const int e = DecodeScalar(br);
    if (e < 0) return nullptr;
    return vq.data() + static_cast<size_t>(e) * dims;
  }
};

// Tracks the memory charged against kSetupMemoryBudget.
class Budget {
 public:
  bool Charge(uint64_t bytes) {
    if (bytes > kSetupMemoryBudget - used_) return false;
    used_ += bytes;
    return true;
  }

 private:
  uint64_t used_ = 0;
};

// Number of VQ lookup values for lookup type 1: the greatest r with
// r^dims <= entries.
uint32_t Lookup1Values(uint32_t entries, uint32_t dims) {
  auto pow_le = [&](uint64_t r) {
    uint64_t acc = 1;
    for (uint32_t i = 0; i < dims; ++i) {
      acc *= r;
      if (acc > entries) return false;
    }
    return true;
  };
  uint64_t r = static_cast<uint64_t>(
      std::floor(std::pow(static_cast<double>(entries), 1.0 / dims)));
  while (r > 0 && !pow_le(r)) --r;
  while (pow_le(r + 1)) ++r;
  return static_cast<uint32_t>(r);
}

bool BuildHuffman(const std::vector<uint8_t>& lengths, Codebook* cb,
                  Budget* budget) {
  int used = 0;
  int last_used = -1;
  for (size_t i = 0; i < lengths.size(); ++i) {
    if (lengths[i] != 0) {
      ++used;
      last_used = static_cast<int>(i);
    }
  }
  cb->used_entries = used;
  if (used == 0) return true;
  if (used == 1) {
    cb->single_entry = last_used;
    cb->single_length = lengths[last_used];
    return true;
  }
  if (!budget->Charge((1u << kFastBits) * 5)) return false;
  cb->fast_entry.assign(1u << kFastBits, -1);
  cb->fast_length.assign(1u << kFastBits, 0);

  // Assign codewords in entry order, each taking the lowest available node
  // of its length (Vorbis I spec, section 3.2.1).
  uint64_t marker[33] = {0};
  struct LongCode {
    uint32_t code;
    int32_t entry;
    uint8_t length;
  };
  std::vector<LongCode> longs;
  for (size_t i = 0; i < lengths.size(); ++i) {
    const int len = lengths[i];
    if (len == 0) continue;
    uint64_t code = marker[len];
    if ((code >> len) != 0) return false;  // Over-specified tree.
    // Mark the node used: bump this level and propagate to ancestors.
    for (int j = len; j > 0; --j) {
      if (marker[j] & 1) {
        marker[j] = (j == 1) ? marker[1] + 1 : marker[j - 1] << 1;
        break;
      }
      ++marker[j];
    }
    // Descendants of the new codeword are no longer available.
    uint64_t entry = code;
    for (int j = len + 1; j < 33; ++j) {
      if ((marker[j] >> 1) == entry) {
        entry = marker[j];
        marker[j] = marker[j - 1] << 1;
      } else {
        break;
      }
    }
    const uint32_t code32 = static_cast<uint32_t>(code);
    if (len <= kFastBits) {
      // Stream order is MSB of the codeword first; table index is LSB-first.
      const uint32_t rev = Reverse32(code32) >> (32 - len);
      for (uint32_t fill = 0; fill < (1u << (kFastBits - len)); ++fill) {
        const uint32_t idx = rev | (fill << len);
        cb->fast_entry[idx] = static_cast<int32_t>(i);
        cb->fast_length[idx] = static_cast<uint8_t>(len);
      }
    } else {
      longs.push_back({len == 32 ? code32 : code32 << (32 - len),
                       static_cast<int32_t>(i), static_cast<uint8_t>(len)});
    }
  }
  if (!budget->Charge(static_cast<uint64_t>(longs.size()) * 9)) return false;
  std::sort(
      longs.begin(), longs.end(),
      [](const LongCode& a, const LongCode& b) { return a.code < b.code; });
  cb->long_codes.reserve(longs.size());
  cb->long_entries.reserve(longs.size());
  cb->long_lengths.reserve(longs.size());
  for (const LongCode& lc : longs) {
    cb->long_codes.push_back(lc.code);
    cb->long_entries.push_back(lc.entry);
    cb->long_lengths.push_back(lc.length);
  }
  return true;
}

bool ParseCodebook(BitReader* br, Codebook* cb, Budget* budget) {
  if (br->Read(24) != 0x564342) return false;
  cb->dims = static_cast<int>(br->Read(16));
  cb->entries = static_cast<int>(br->Read(24));
  if (br->end() || cb->dims == 0 || cb->entries == 0) return false;
  const uint32_t entries = static_cast<uint32_t>(cb->entries);
  if (!budget->Charge(entries)) return false;
  std::vector<uint8_t> lengths(entries, 0);
  const bool ordered = br->ReadFlag();
  if (!ordered) {
    const bool sparse = br->ReadFlag();
    // Each entry costs at least one bit, which bounds work on garbage input.
    if (br->bits_left() < entries) return false;
    for (uint32_t i = 0; i < entries; ++i) {
      if (!sparse || br->ReadFlag()) {
        lengths[i] = static_cast<uint8_t>(br->Read(5) + 1);
      }
    }
  } else {
    uint32_t current = 0;
    int length = static_cast<int>(br->Read(5)) + 1;
    while (current < entries) {
      if (length > 32) return false;
      const uint32_t number = br->Read(ILog(entries - current));
      if (br->end() || number > entries - current) return false;
      std::fill(lengths.begin() + current, lengths.begin() + current + number,
                static_cast<uint8_t>(length));
      current += number;
      ++length;
    }
  }
  if (br->end()) return false;
  if (!BuildHuffman(lengths, cb, budget)) return false;

  cb->lookup_type = static_cast<int>(br->Read(4));
  if (cb->lookup_type == 0) return !br->end();
  if (cb->lookup_type > 2) return false;
  const double minimum = Float32Unpack(br->Read(32));
  const double delta = Float32Unpack(br->Read(32));
  const int value_bits = static_cast<int>(br->Read(4)) + 1;
  const bool sequence_p = br->ReadFlag();
  if (br->end()) return false;
  const uint64_t dims = static_cast<uint64_t>(cb->dims);
  const uint64_t lookup_values =
      cb->lookup_type == 1 ? Lookup1Values(entries, static_cast<uint32_t>(dims))
                           : static_cast<uint64_t>(entries) * dims;
  if (lookup_values == 0) return false;
  if (lookup_values * value_bits > br->bits_left()) return false;
  const uint64_t table_size = static_cast<uint64_t>(entries) * dims;
  if (!budget->Charge(lookup_values * 4 + table_size * 4)) return false;
  std::vector<uint32_t> multiplicands(lookup_values);
  for (auto& m : multiplicands) m = br->Read(value_bits);
  if (br->end()) return false;

  cb->vq.assign(table_size, 0.0f);
  for (uint32_t e = 0; e < entries; ++e) {
    if (lengths[e] == 0) continue;
    float* out = cb->vq.data() + static_cast<size_t>(e) * dims;
    double last = 0.0;
    if (cb->lookup_type == 1) {
      uint64_t index_divisor = 1;
      for (uint64_t i = 0; i < dims; ++i) {
        const uint64_t offset = (e / index_divisor) % lookup_values;
        const double value = multiplicands[offset] * delta + minimum + last;
        out[i] = static_cast<float>(value);
        if (sequence_p) last = value;
        // Once the divisor exceeds `entries` all further offsets are 0;
        // saturate to avoid overflow.
        if (index_divisor <= entries) index_divisor *= lookup_values;
      }
    } else {
      for (uint64_t i = 0; i < dims; ++i) {
        const double value =
            multiplicands[e * dims + i] * delta + minimum + last;
        out[i] = static_cast<float>(value);
        if (sequence_p) last = value;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// 5. Setup structures.
// ---------------------------------------------------------------------------

struct Floor0 {
  int order = 0;
  int rate = 0;
  int bark_map_size = 0;
  int amplitude_bits = 0;
  int amplitude_offset = 0;
  std::vector<int> books;
  std::vector<int> map[2];  // Per blockflag, blocksize/2 entries.
};

struct Floor1 {
  std::vector<int> partition_class;
  int class_dims[16] = {};
  int class_subclasses[16] = {};
  int class_masterbook[16] = {};
  int subclass_books[16][8] = {};
  int multiplier = 1;
  std::vector<int> x;              // X list (unsorted, as transmitted).
  std::vector<int> sorted;         // Indices into x, ascending by x.
  std::vector<int> low_neighbor;   // Per index >= 2.
  std::vector<int> high_neighbor;  // Per index >= 2.
};

struct Floor {
  int type = 0;
  Floor0 f0;
  Floor1 f1;
};

struct Residue {
  int type = 0;
  int begin = 0;
  int end = 0;
  int partition_size = 0;
  int classifications = 0;
  int classbook = 0;
  int books[64][8] = {};
  // Classification digits for each classbook entry (entries * dims).
  std::vector<uint8_t> classwords;
};

struct Mapping {
  int submaps = 1;
  std::vector<int> magnitude;
  std::vector<int> angle;
  std::vector<int> mux;  // Per channel.
  int submap_floor[16] = {};
  int submap_residue[16] = {};
};

struct Mode {
  int blockflag = 0;
  int mapping = 0;
};

// ---------------------------------------------------------------------------
// 6. IMDCT.
// ---------------------------------------------------------------------------

// Computes y[i] = sum_k X[k] cos(2*pi/n * (i + 1/2 + n/4) * (k + 1/2)) for
// i in [0, n), k in [0, n/2) -- the (unscaled) Vorbis inverse MDCT -- in
// O(n log n): a DCT-IV of size n/2 evaluated with an n/4-point complex FFT,
// followed by the IMDCT symmetries.
class Imdct {
 public:
  void Init(int n) {
    n_ = n;
    const int m = n / 2;
    const int q = n / 4;
    twiddle_re_.resize(q);
    twiddle_im_.resize(q);
    for (int k = 0; k < q; ++k) {
      const double phi = kPi * (k + 0.125) / m;
      twiddle_re_[k] = static_cast<float>(std::cos(phi));
      twiddle_im_[k] = static_cast<float>(std::sin(phi));
    }
    fft_re_.resize(q / 2);
    fft_im_.resize(q / 2);
    for (int k = 0; k < q / 2; ++k) {
      const double phi = 2.0 * kPi * k / q;
      fft_re_[k] = static_cast<float>(std::cos(phi));
      fft_im_[k] = static_cast<float>(std::sin(phi));
    }
    bitrev_.resize(q);
    const int bits = ILog(static_cast<uint32_t>(q)) - 1;
    for (int k = 0; k < q; ++k) {
      bitrev_[k] =
          static_cast<int>(Reverse32(static_cast<uint32_t>(k)) >> (32 - bits));
    }
    re_.resize(q);
    im_.resize(q);
    y_.resize(m);
  }

  // in: n/2 coefficients; out: n samples.
  void Inverse(const float* in, float* out) {
    const int m = n_ / 2;
    const int q = n_ / 4;
    // Pre-twiddle: u[k] = (X[2k] + i X[m-1-2k]) * exp(-i pi (k + 1/8) / m).
    for (int k = 0; k < q; ++k) {
      const float a = in[2 * k];
      const float b = in[m - 1 - 2 * k];
      const float c = twiddle_re_[k];
      const float s = twiddle_im_[k];
      const int d = bitrev_[k];
      re_[d] = a * c + b * s;
      im_[d] = b * c - a * s;
    }
    // In-place radix-2 DIT FFT, forward (exp(-2 pi i / q)).
    for (int len = 2; len <= q; len <<= 1) {
      const int half = len >> 1;
      const int step = q / len;
      for (int i = 0; i < q; i += len) {
        for (int j = 0; j < half; ++j) {
          const float wr = fft_re_[j * step];
          const float wi = -fft_im_[j * step];
          const int a = i + j;
          const int b = a + half;
          const float tr = re_[b] * wr - im_[b] * wi;
          const float ti = re_[b] * wi + im_[b] * wr;
          re_[b] = re_[a] - tr;
          im_[b] = im_[a] - ti;
          re_[a] += tr;
          im_[a] += ti;
        }
      }
    }
    // Post-twiddle: W[p] = Z[p] * exp(-i pi (p + 1/8) / m);
    // Y[2p] = Re W[p], Y[m-1-2p] = -Im W[p].
    float* y = y_.data();
    for (int p = 0; p < q; ++p) {
      const float c = twiddle_re_[p];
      const float s = twiddle_im_[p];
      const float wr = re_[p] * c + im_[p] * s;
      const float wi = im_[p] * c - re_[p] * s;
      y[2 * p] = wr;
      y[m - 1 - 2 * p] = -wi;
    }
    // IMDCT from DCT-IV: y_imdct[i] = Y(i + m/2) with Y's odd extensions.
    const int h = m / 2;
    for (int i = 0; i < h; ++i) out[i] = y[i + h];
    for (int i = h; i < 3 * h; ++i) out[i] = -y[3 * h - 1 - i];
    for (int i = 3 * h; i < 2 * m; ++i) out[i] = -y[i - 3 * h];
  }

 private:
  int n_ = 0;
  std::vector<float> twiddle_re_, twiddle_im_;
  std::vector<float> fft_re_, fft_im_;
  std::vector<int> bitrev_;
  std::vector<float> re_, im_, y_;
};

}  // namespace

// ---------------------------------------------------------------------------
// 7. The decoder.
// ---------------------------------------------------------------------------

struct OggVorbisDecoder::Impl {
  enum class PacketResult { kAudio, kSkip, kCorrupt };

  bool verify_crc = true;
  bool open = false;
  const uint8_t* data = nullptr;
  size_t size = 0;
  PacketReader reader;

  // Identification header.
  int channels = 0;
  int sample_rate = 0;
  int blocksize[2] = {0, 0};
  int64_t total_frames = -1;

  // Setup header.
  std::vector<Codebook> codebooks;
  std::vector<Floor> floors;
  std::vector<Residue> residues;
  std::vector<Mapping> mappings;
  std::vector<Mode> modes;
  int mode_bits = 0;

  float inverse_db[256] = {};
  Imdct imdct[2];
  std::vector<float> slope[2];  // Rising window slope, blocksize[i]/2 long.

  // Per-channel working buffers.
  std::vector<std::vector<float>> floor_buf;    // blocksize[1]/2
  std::vector<std::vector<float>> residue_buf;  // blocksize[1]/2
  std::vector<std::vector<float>> time_buf;     // blocksize[1]
  std::vector<std::vector<float>> overlap;      // blocksize[1]/2
  std::vector<uint8_t> floor_unused;
  std::vector<uint8_t> no_residue;
  std::vector<float> interleaved;  // Residue type 2 scratch.
  std::vector<uint8_t> classes;    // Residue classification scratch.
  std::vector<int> floor1_y;
  std::vector<int> floor1_final;
  std::vector<uint8_t> floor1_step2;
  std::vector<float> floor0_coeffs;

  // Stream state.
  int prev_blocksize = 0;  // 0 = no previous block.
  int64_t granule = -1;
  int64_t samples_before_granule = 0;
  int64_t skip_frames = 0;  // Leading frames still to drop.
  bool ended = false;
  bool corrupt_pending = false;
  std::vector<int16_t> pending;  // Interleaved frames not yet returned.
  size_t pending_pos = 0;        // In samples.

  // Resets the decode state; `reader` must be positioned at the first audio
  // packet.
  void ResetStream() {
    prev_blocksize = 0;
    granule = -1;
    samples_before_granule = 0;
    ended = false;
    corrupt_pending = false;
    pending.clear();
    pending_pos = 0;
    skip_frames = ComputeInitialSkip();
  }

  // If the first page carrying a granule position (normally the first audio
  // page) ends before the number of samples its packets decode to, the
  // excess leading samples are to be discarded (Vorbis I spec, A.2). Only the
  // packets' mode bits are needed to count samples.
  int64_t ComputeInitialSkip() const {
    PacketReader probe = reader;
    OggPacket packet;
    int prev = 0;
    int64_t produced = 0;
    for (int i = 0; i < 4096 && probe.Next(&packet); ++i) {
      BitReader br(packet.data, packet.size);
      if (br.Read(1) == 0) {
        const uint32_t mode = br.Read(mode_bits);
        if (!br.end() && mode < modes.size()) {
          const int n = blocksize[modes[mode].blockflag];
          if (prev > 0) produced += prev / 4 + n / 4;
          prev = n;
        }
      }
      if (packet.granule >= 0 && packet.granule < kMaxGranule) {
        // On a single-page stream the end is trimmed instead.
        if (packet.eos || produced <= packet.granule) return 0;
        return produced - packet.granule;
      }
      if (packet.eos) break;
    }
    return 0;
  }

  bool ParseIdentification(const OggPacket& p, std::string* error);
  bool ParseComment(const OggPacket& p, std::string* error);
  bool ParseSetup(const OggPacket& p, std::string* error);
  bool ParseFloor(BitReader* br, Floor* floor);
  bool ParseResidue(BitReader* br, Residue* r, Budget* budget);
  bool ParseMapping(BitReader* br, Mapping* m);
  void InitDecodeState();

  bool DecodeFloor0(BitReader* br, const Floor0& f, int blockflag, float* out,
                    bool* unused);
  void DecodeFloor1(BitReader* br, const Floor1& f, int n2, float* out,
                    bool* unused);
  void DecodeResidue(BitReader* br, const Residue& r, float** vectors,
                     const uint8_t* do_not_decode, int count, int n2);
  void DecodeResidueVectors(BitReader* br, const Residue& r, int format,
                            float** vectors, const uint8_t* do_not_decode,
                            int count, int length);
  PacketResult DecodePacket(const OggPacket& packet);
};

namespace {

bool CheckHeaderSignature(BitReader* br, int type) {
  if (br->Read(8) != static_cast<uint32_t>(type)) return false;
  static constexpr char kVorbis[] = "vorbis";
  for (int i = 0; i < 6; ++i) {
    if (br->Read(8) != static_cast<uint8_t>(kVorbis[i])) return false;
  }
  return !br->end();
}

double Bark(double x) {
  return 13.1 * std::atan(0.00074 * x) +
         2.24 * std::atan(0.0000000185 * x * x) + 0.0001 * x;
}

}  // namespace

bool OggVorbisDecoder::Impl::ParseIdentification(const OggPacket& p,
                                                 std::string* error) {
  BitReader br(p.data, p.size);
  if (!CheckHeaderSignature(&br, 1)) {
    SetError(error, "not a Vorbis stream (bad identification header)");
    return false;
  }
  const uint32_t version = br.Read(32);
  channels = static_cast<int>(br.Read(8));
  const uint32_t rate = br.Read(32);
  br.Read(32);  // bitrate_maximum
  br.Read(32);  // bitrate_nominal
  br.Read(32);  // bitrate_minimum
  const int bs0 = static_cast<int>(br.Read(4));
  const int bs1 = static_cast<int>(br.Read(4));
  const bool framing = br.ReadFlag();
  if (br.end() || version != 0 || channels == 0 || rate == 0 ||
      rate > static_cast<uint32_t>(std::numeric_limits<int>::max()) ||
      bs0 < 6 || bs0 > 13 || bs1 < 6 || bs1 > 13 || bs0 > bs1 || !framing) {
    SetError(error, "invalid Vorbis identification header");
    return false;
  }
  sample_rate = static_cast<int>(rate);
  blocksize[0] = 1 << bs0;
  blocksize[1] = 1 << bs1;
  return true;
}

bool OggVorbisDecoder::Impl::ParseComment(const OggPacket& p,
                                          std::string* error) {
  BitReader br(p.data, p.size);
  if (!CheckHeaderSignature(&br, 3)) {
    SetError(error, "invalid Vorbis comment header");
    return false;
  }
  return true;  // Contents (vendor string, tags) are not needed.
}

bool OggVorbisDecoder::Impl::ParseFloor(BitReader* br, Floor* floor) {
  floor->type = static_cast<int>(br->Read(16));
  const int num_books = static_cast<int>(codebooks.size());
  if (floor->type == 0) {
    Floor0& f = floor->f0;
    f.order = static_cast<int>(br->Read(8));
    f.rate = static_cast<int>(br->Read(16));
    f.bark_map_size = static_cast<int>(br->Read(16));
    f.amplitude_bits = static_cast<int>(br->Read(6));
    f.amplitude_offset = static_cast<int>(br->Read(8));
    const int count = static_cast<int>(br->Read(4)) + 1;
    for (int i = 0; i < count; ++i) {
      const int book = static_cast<int>(br->Read(8));
      if (book >= num_books) return false;
      f.books.push_back(book);
    }
    if (br->end() || f.rate == 0 || f.bark_map_size == 0) return false;
    for (int b = 0; b < 2; ++b) {
      const int n2 = blocksize[b] / 2;
      f.map[b].resize(n2);
      const double scale = f.bark_map_size / Bark(0.5 * f.rate);
      for (int i = 0; i < n2; ++i) {
        const double v = std::floor(
            Bark(static_cast<double>(f.rate) * i / (2.0 * n2)) * scale);
        f.map[b][i] = static_cast<int>(std::min(
            static_cast<double>(f.bark_map_size - 1), std::max(0.0, v)));
      }
    }
    return true;
  }
  if (floor->type != 1) return false;
  Floor1& f = floor->f1;
  const int partitions = static_cast<int>(br->Read(5));
  int max_class = -1;
  f.partition_class.resize(partitions);
  for (int i = 0; i < partitions; ++i) {
    f.partition_class[i] = static_cast<int>(br->Read(4));
    max_class = std::max(max_class, f.partition_class[i]);
  }
  for (int c = 0; c <= max_class; ++c) {
    f.class_dims[c] = static_cast<int>(br->Read(3)) + 1;
    f.class_subclasses[c] = static_cast<int>(br->Read(2));
    f.class_masterbook[c] = 0;
    if (f.class_subclasses[c] != 0) {
      f.class_masterbook[c] = static_cast<int>(br->Read(8));
      if (f.class_masterbook[c] >= num_books) return false;
    }
    for (int j = 0; j < (1 << f.class_subclasses[c]); ++j) {
      f.subclass_books[c][j] = static_cast<int>(br->Read(8)) - 1;
      if (f.subclass_books[c][j] >= num_books) return false;
    }
  }
  f.multiplier = static_cast<int>(br->Read(2)) + 1;
  const int rangebits = static_cast<int>(br->Read(4));
  f.x.push_back(0);
  f.x.push_back(1 << rangebits);
  for (int i = 0; i < partitions; ++i) {
    const int c = f.partition_class[i];
    for (int j = 0; j < f.class_dims[c]; ++j) {
      f.x.push_back(static_cast<int>(br->Read(rangebits)));
    }
  }
  if (br->end()) return false;
  const int values = static_cast<int>(f.x.size());
  f.sorted.resize(values);
  for (int i = 0; i < values; ++i) f.sorted[i] = i;
  std::sort(f.sorted.begin(), f.sorted.end(),
            [&](int a, int b) { return f.x[a] < f.x[b]; });
  for (int i = 1; i < values; ++i) {
    if (f.x[f.sorted[i]] == f.x[f.sorted[i - 1]]) return false;  // Duplicate.
  }
  f.low_neighbor.assign(values, 0);
  f.high_neighbor.assign(values, 1);
  for (int i = 2; i < values; ++i) {
    int low = -1;
    int high = -1;
    for (int j = 0; j < i; ++j) {
      if (f.x[j] < f.x[i] && (low < 0 || f.x[j] > f.x[low])) low = j;
      if (f.x[j] > f.x[i] && (high < 0 || f.x[j] < f.x[high])) high = j;
    }
    if (low < 0 || high < 0) return false;
    f.low_neighbor[i] = low;
    f.high_neighbor[i] = high;
  }
  return true;
}

bool OggVorbisDecoder::Impl::ParseResidue(BitReader* br, Residue* r,
                                          Budget* budget) {
  r->type = static_cast<int>(br->Read(16));
  if (r->type > 2) return false;
  r->begin = static_cast<int>(br->Read(24));
  r->end = static_cast<int>(br->Read(24));
  r->partition_size = static_cast<int>(br->Read(24)) + 1;
  r->classifications = static_cast<int>(br->Read(6)) + 1;
  r->classbook = static_cast<int>(br->Read(8));
  const int num_books = static_cast<int>(codebooks.size());
  if (br->end() || r->classbook >= num_books) return false;
  int cascade[64];
  for (int i = 0; i < r->classifications; ++i) {
    const int low = static_cast<int>(br->Read(3));
    const int high = br->ReadFlag() ? static_cast<int>(br->Read(5)) : 0;
    cascade[i] = high * 8 + low;
  }
  for (int i = 0; i < r->classifications; ++i) {
    for (int j = 0; j < 8; ++j) {
      r->books[i][j] = -1;
      if (cascade[i] & (1 << j)) {
        const int book = static_cast<int>(br->Read(8));
        if (book >= num_books) return false;
        // Residue books must be VQ books.
        if (codebooks[book].lookup_type == 0) return false;
        r->books[i][j] = book;
      }
    }
  }
  if (br->end()) return false;
  const Codebook& cb = codebooks[r->classbook];
  const uint64_t cells = static_cast<uint64_t>(cb.entries) * cb.dims;
  if (!budget->Charge(cells)) return false;
  r->classwords.resize(cells);
  for (int e = 0; e < cb.entries; ++e) {
    uint32_t temp = static_cast<uint32_t>(e);
    for (int i = cb.dims - 1; i >= 0; --i) {
      r->classwords[static_cast<size_t>(e) * cb.dims + i] =
          static_cast<uint8_t>(temp % r->classifications);
      temp /= r->classifications;
    }
  }
  return true;
}

bool OggVorbisDecoder::Impl::ParseMapping(BitReader* br, Mapping* m) {
  if (br->Read(16) != 0) return false;
  m->submaps = br->ReadFlag() ? static_cast<int>(br->Read(4)) + 1 : 1;
  if (br->ReadFlag()) {
    const int steps = static_cast<int>(br->Read(8)) + 1;
    const int bits = ILog(static_cast<uint32_t>(channels - 1));
    for (int i = 0; i < steps; ++i) {
      const int mag = static_cast<int>(br->Read(bits));
      const int ang = static_cast<int>(br->Read(bits));
      if (mag == ang || mag >= channels || ang >= channels) return false;
      m->magnitude.push_back(mag);
      m->angle.push_back(ang);
    }
  }
  if (br->Read(2) != 0) return false;
  m->mux.assign(channels, 0);
  if (m->submaps > 1) {
    for (int c = 0; c < channels; ++c) {
      m->mux[c] = static_cast<int>(br->Read(4));
      if (m->mux[c] >= m->submaps) return false;
    }
  }
  for (int s = 0; s < m->submaps; ++s) {
    br->Read(8);  // Unused time configuration.
    m->submap_floor[s] = static_cast<int>(br->Read(8));
    m->submap_residue[s] = static_cast<int>(br->Read(8));
    if (m->submap_floor[s] >= static_cast<int>(floors.size()) ||
        m->submap_residue[s] >= static_cast<int>(residues.size())) {
      return false;
    }
  }
  return !br->end();
}

bool OggVorbisDecoder::Impl::ParseSetup(const OggPacket& p,
                                        std::string* error) {
  BitReader br(p.data, p.size);
  if (!CheckHeaderSignature(&br, 5)) {
    SetError(error, "invalid Vorbis setup header");
    return false;
  }
  Budget budget;
  const int num_codebooks = static_cast<int>(br.Read(8)) + 1;
  codebooks.resize(num_codebooks);
  for (int i = 0; i < num_codebooks; ++i) {
    if (!ParseCodebook(&br, &codebooks[i], &budget)) {
      SetError(error, "invalid Vorbis codebook");
      return false;
    }
  }
  const int num_times = static_cast<int>(br.Read(6)) + 1;
  for (int i = 0; i < num_times; ++i) {
    if (br.Read(16) != 0) {
      SetError(error, "invalid Vorbis time domain transform");
      return false;
    }
  }
  const int num_floors = static_cast<int>(br.Read(6)) + 1;
  floors.resize(num_floors);
  for (int i = 0; i < num_floors; ++i) {
    if (!ParseFloor(&br, &floors[i])) {
      SetError(error, "invalid Vorbis floor");
      return false;
    }
  }
  const int num_residues = static_cast<int>(br.Read(6)) + 1;
  residues.resize(num_residues);
  for (int i = 0; i < num_residues; ++i) {
    if (!ParseResidue(&br, &residues[i], &budget)) {
      SetError(error, "invalid Vorbis residue");
      return false;
    }
  }
  const int num_mappings = static_cast<int>(br.Read(6)) + 1;
  mappings.resize(num_mappings);
  for (int i = 0; i < num_mappings; ++i) {
    if (!ParseMapping(&br, &mappings[i])) {
      SetError(error, "invalid Vorbis mapping");
      return false;
    }
  }
  const int num_modes = static_cast<int>(br.Read(6)) + 1;
  modes.resize(num_modes);
  for (int i = 0; i < num_modes; ++i) {
    modes[i].blockflag = br.ReadFlag() ? 1 : 0;
    const uint32_t window_type = br.Read(16);
    const uint32_t transform_type = br.Read(16);
    modes[i].mapping = static_cast<int>(br.Read(8));
    if (window_type != 0 || transform_type != 0 ||
        modes[i].mapping >= num_mappings) {
      SetError(error, "invalid Vorbis mode");
      return false;
    }
  }
  if (!br.ReadFlag() || br.end()) {
    SetError(error, "invalid Vorbis setup header framing");
    return false;
  }
  mode_bits = ILog(static_cast<uint32_t>(num_modes - 1));
  return true;
}

void OggVorbisDecoder::Impl::InitDecodeState() {
  for (int i = 0; i < 256; ++i) {
    // 0.546875 dB steps (140 dB over 256 values), 1.0 at index 255.
    inverse_db[i] =
        static_cast<float>(std::pow(10.0, (i - 255) * (140.0 / 256.0) / 20.0));
  }
  for (int b = 0; b < 2; ++b) {
    imdct[b].Init(blocksize[b]);
    const int len = blocksize[b] / 2;
    slope[b].resize(len);
    for (int i = 0; i < len; ++i) {
      const double s = std::sin((i + 0.5) / len * kPi / 2);
      slope[b][i] = static_cast<float>(std::sin(kPi / 2 * s * s));
    }
  }
  const int n = blocksize[1];
  floor_buf.assign(channels, std::vector<float>(n / 2));
  residue_buf.assign(channels, std::vector<float>(n / 2));
  time_buf.assign(channels, std::vector<float>(n));
  overlap.assign(channels, std::vector<float>(n / 2));
  floor_unused.assign(channels, 0);
  no_residue.assign(channels, 0);
}

bool OggVorbisDecoder::Impl::DecodeFloor0(BitReader* br, const Floor0& f,
                                          int blockflag, float* out,
                                          bool* unused) {
  *unused = true;
  const uint32_t amplitude = br->Read(f.amplitude_bits);
  if (br->end() || amplitude == 0) return true;
  const int num_books = static_cast<int>(f.books.size());
  const uint32_t book_number = br->Read(ILog(static_cast<uint32_t>(num_books)));
  if (br->end()) return true;
  if (book_number >= static_cast<uint32_t>(num_books)) return false;
  const Codebook& cb = codebooks[f.books[book_number]];
  if (cb.lookup_type == 0) return false;
  floor0_coeffs.clear();
  float last = 0.0f;
  while (static_cast<int>(floor0_coeffs.size()) < f.order) {
    const float* v = cb.DecodeVector(br);
    if (v == nullptr) return true;  // End of packet: floor unused.
    for (int k = 0; k < cb.dims; ++k) floor0_coeffs.push_back(v[k] + last);
    last = floor0_coeffs.back();
  }
  *unused = false;
  const int n2 = blocksize[blockflag] / 2;
  const std::vector<int>& map = f.map[blockflag];
  const double amp_scale =
      static_cast<double>(amplitude) * f.amplitude_offset /
      static_cast<double>((uint64_t{1} << f.amplitude_bits) - 1);
  int i = 0;
  while (i < n2) {
    const int m = map[i];
    const double omega = kPi * m / f.bark_map_size;
    const double cw = std::cos(omega);
    double p;
    double q;
    if (f.order & 1) {
      p = 1.0 - cw * cw;
      q = 0.25;
      for (int j = 0; j + 1 < f.order; j += 2) {
        const double d = std::cos(floor0_coeffs[j + 1]) - cw;
        p *= 4.0 * d * d;
      }
      for (int j = 0; j < f.order; j += 2) {
        const double d = std::cos(floor0_coeffs[j]) - cw;
        q *= 4.0 * d * d;
      }
    } else {
      p = (1.0 - cw) / 2.0;
      q = (1.0 + cw) / 2.0;
      for (int j = 0; j + 1 < f.order; j += 2) {
        const double dp = std::cos(floor0_coeffs[j + 1]) - cw;
        const double dq = std::cos(floor0_coeffs[j]) - cw;
        p *= 4.0 * dp * dp;
        q *= 4.0 * dq * dq;
      }
    }
    const double root = std::sqrt(p + q);
    float value = 0.0f;
    if (root > 0.0 && std::isfinite(root)) {
      const double e = 0.11512925 * (amp_scale / root -
                                     static_cast<double>(f.amplitude_offset));
      value = static_cast<float>(std::exp(std::min(e, 80.0)));
    }
    while (i < n2 && map[i] == m) out[i++] = value;
  }
  return true;
}

namespace {

inline int RenderPoint(int x0, int y0, int x1, int y1, int x) {
  const int dy = y1 - y0;
  const int adx = x1 - x0;
  const int64_t err = static_cast<int64_t>(std::abs(dy)) * (x - x0);
  const int off = static_cast<int>(err / adx);
  return dy < 0 ? y0 - off : y0 + off;
}

// Draws the integer line (x0,y0)-(x1,y1) for x in [x0, min(x1, n)) as
// inverse-dB lookups. y values are pre-clamped to [0, 255].
inline void RenderLine(int x0, int y0, int x1, int y1, const float* inverse_db,
                       float* out, int n) {
  const int dy = y1 - y0;
  const int adx = x1 - x0;
  const int base = dy / adx;
  const int sy = dy < 0 ? base - 1 : base + 1;
  const int ady = std::abs(dy) - std::abs(base) * adx;
  int y = y0;
  int err = 0;
  const int end = std::min(x1, n);
  if (x0 >= end) return;
  out[x0] = inverse_db[std::clamp(y, 0, 255)];
  for (int x = x0 + 1; x < end; ++x) {
    err += ady;
    if (err >= adx) {
      err -= adx;
      y += sy;
    } else {
      y += base;
    }
    out[x] = inverse_db[std::clamp(y, 0, 255)];
  }
}

}  // namespace

void OggVorbisDecoder::Impl::DecodeFloor1(BitReader* br, const Floor1& f,
                                          int n2, float* out, bool* unused) {
  *unused = true;
  if (!br->ReadFlag()) return;
  static constexpr int kRanges[4] = {256, 128, 86, 64};
  const int range = kRanges[f.multiplier - 1];
  const int range_bits = ILog(static_cast<uint32_t>(range - 1));
  const int values = static_cast<int>(f.x.size());
  floor1_y.assign(values, 0);
  floor1_y[0] = static_cast<int>(br->Read(range_bits));
  floor1_y[1] = static_cast<int>(br->Read(range_bits));
  int offset = 2;
  for (int c : f.partition_class) {
    const int cdim = f.class_dims[c];
    const int cbits = f.class_subclasses[c];
    const int csub = (1 << cbits) - 1;
    int cval = 0;
    if (cbits > 0) {
      cval = codebooks[f.class_masterbook[c]].DecodeScalar(br);
      if (cval < 0) return;
    }
    for (int j = 0; j < cdim; ++j) {
      const int book = f.subclass_books[c][cval & csub];
      cval >>= cbits;
      int v = 0;
      if (book >= 0) {
        v = codebooks[book].DecodeScalar(br);
        if (v < 0) return;
      }
      floor1_y[offset + j] = v;
    }
    offset += cdim;
  }
  if (br->end()) return;
  *unused = false;

  // Amplitude value synthesis (spec 7.2.4 step 1).
  floor1_final.assign(values, 0);
  floor1_step2.assign(values, 0);
  floor1_final[0] = std::min(floor1_y[0], range - 1);
  floor1_final[1] = std::min(floor1_y[1], range - 1);
  floor1_step2[0] = floor1_step2[1] = 1;
  for (int i = 2; i < values; ++i) {
    const int lo = f.low_neighbor[i];
    const int hi = f.high_neighbor[i];
    const int predicted = RenderPoint(f.x[lo], floor1_final[lo], f.x[hi],
                                      floor1_final[hi], f.x[i]);
    const int val = floor1_y[i];
    const int highroom = range - predicted;
    const int lowroom = predicted;
    const int room = std::min(highroom, lowroom) * 2;
    int result;
    if (val != 0) {
      floor1_step2[lo] = floor1_step2[hi] = floor1_step2[i] = 1;
      if (val >= room) {
        result = highroom > lowroom ? val - lowroom + predicted
                                    : predicted - val + highroom - 1;
      } else {
        result = (val & 1) ? predicted - (val + 1) / 2 : predicted + val / 2;
      }
    } else {
      floor1_step2[i] = 0;
      result = predicted;
    }
    floor1_final[i] = std::clamp(result, 0, range - 1);
  }

  // Curve synthesis (step 2), over points sorted by x.
  int hx = 0;
  int hy = 0;
  int lx = 0;
  int ly = floor1_final[f.sorted[0]] * f.multiplier;
  for (int s = 1; s < values; ++s) {
    const int i = f.sorted[s];
    if (!floor1_step2[i]) continue;
    hy = floor1_final[i] * f.multiplier;
    hx = f.x[i];
    RenderLine(lx, ly, hx, hy, inverse_db, out, n2);
    lx = hx;
    ly = hy;
  }
  if (hx < n2) RenderLine(hx, hy, n2, hy, inverse_db, out, n2);
}

void OggVorbisDecoder::Impl::DecodeResidueVectors(BitReader* br,
                                                  const Residue& r, int format,
                                                  float** vectors,
                                                  const uint8_t* do_not_decode,
                                                  int count, int length) {
  const int limit_begin = std::min(r.begin, length);
  const int limit_end = std::min(r.end, length);
  if (limit_end <= limit_begin) return;
  const int psize = r.partition_size;
  const int partitions = (limit_end - limit_begin) / psize;
  if (partitions == 0) return;
  const Codebook& classbook = codebooks[r.classbook];
  const int cpc = classbook.dims;
  const size_t stride = static_cast<size_t>(partitions) + cpc;
  classes.assign(stride * count, 0);
  for (int pass = 0; pass < 8; ++pass) {
    int pc = 0;
    while (pc < partitions) {
      if (pass == 0) {
        for (int j = 0; j < count; ++j) {
          if (do_not_decode[j]) continue;
          const int e = classbook.DecodeScalar(br);
          if (e < 0) return;
          const uint8_t* cw = &r.classwords[static_cast<size_t>(e) * cpc];
          std::memcpy(&classes[j * stride + pc], cw, cpc);
        }
      }
      for (int i = 0; i < cpc && pc < partitions; ++i, ++pc) {
        const int offset = limit_begin + pc * psize;
        for (int j = 0; j < count; ++j) {
          if (do_not_decode[j]) continue;
          const int book = r.books[classes[j * stride + pc]][pass];
          if (book < 0) continue;
          const Codebook& cb = codebooks[book];
          const int dims = cb.dims;
          float* v = vectors[j] + offset;
          if (format == 0) {
            const int step = psize / dims;
            for (int k = 0; k < step; ++k) {
              const float* q = cb.DecodeVector(br);
              if (q == nullptr) return;
              for (int d = 0; d < dims; ++d) v[k + d * step] += q[d];
            }
          } else {
            const int max_len = length - offset;
            int k = 0;
            while (k < psize) {
              const float* q = cb.DecodeVector(br);
              if (q == nullptr) return;
              for (int d = 0; d < dims; ++d, ++k) {
                if (k < max_len) v[k] += q[d];
              }
            }
          }
        }
      }
    }
  }
}

void OggVorbisDecoder::Impl::DecodeResidue(BitReader* br, const Residue& r,
                                           float** vectors,
                                           const uint8_t* do_not_decode,
                                           int count, int n2) {
  if (r.type != 2) {
    DecodeResidueVectors(br, r, r.type, vectors, do_not_decode, count, n2);
    return;
  }
  bool any = false;
  for (int j = 0; j < count; ++j) any = any || !do_not_decode[j];
  if (!any) return;
  const int length = n2 * count;
  interleaved.assign(length, 0.0f);
  float* single = interleaved.data();
  const uint8_t decode_flag = 0;
  DecodeResidueVectors(br, r, 1, &single, &decode_flag, 1, length);
  if (count == 1) {
    std::memcpy(vectors[0], single, sizeof(float) * n2);
    return;
  }
  if (count == 2) {
    float* a = vectors[0];
    float* b = vectors[1];
    for (int i = 0; i < n2; ++i) {
      a[i] = single[2 * i];
      b[i] = single[2 * i + 1];
    }
    return;
  }
  for (int i = 0; i < length; ++i) vectors[i % count][i / count] = single[i];
}

OggVorbisDecoder::Impl::PacketResult OggVorbisDecoder::Impl::DecodePacket(
    const OggPacket& packet) {
  BitReader br(packet.data, packet.size);
  if (br.Read(1) != 0) return PacketResult::kSkip;  // Not an audio packet.
  const uint32_t mode_number = br.Read(mode_bits);
  if (br.end()) return PacketResult::kSkip;  // Empty / truncated packet.
  if (mode_number >= modes.size()) return PacketResult::kCorrupt;
  const Mode& mode = modes[mode_number];
  const Mapping& mapping = mappings[mode.mapping];
  const int blockflag = mode.blockflag;
  const int n = blocksize[blockflag];
  const int n2 = n / 2;
  if (blockflag) {
    // previous_window_flag / next_window_flag: the window shapes are derived
    // from the actual neighbouring block sizes instead (identical for valid
    // streams, more robust after packet loss).
    br.Read(2);
  }

  // Floors.
  for (int c = 0; c < channels; ++c) {
    const Floor& floor = floors[mapping.submap_floor[mapping.mux[c]]];
    bool unused = true;
    if (floor.type == 0) {
      if (!DecodeFloor0(&br, floor.f0, blockflag, floor_buf[c].data(),
                        &unused)) {
        return PacketResult::kCorrupt;
      }
    } else {
      DecodeFloor1(&br, floor.f1, n2, floor_buf[c].data(), &unused);
    }
    floor_unused[c] = unused ? 1 : 0;
    no_residue[c] = floor_unused[c];
  }
  // Nonzero vector propagation through coupling.
  for (size_t i = 0; i < mapping.magnitude.size(); ++i) {
    const int m = mapping.magnitude[i];
    const int a = mapping.angle[i];
    if (!no_residue[m] || !no_residue[a]) no_residue[m] = no_residue[a] = 0;
  }
  // Residues, per submap.
  for (int c = 0; c < channels; ++c) {
    std::fill(residue_buf[c].begin(), residue_buf[c].begin() + n2, 0.0f);
  }
  float* vectors[256];
  uint8_t do_not_decode[256];
  for (int s = 0; s < mapping.submaps; ++s) {
    int count = 0;
    for (int c = 0; c < channels; ++c) {
      if (mapping.mux[c] != s) continue;
      vectors[count] = residue_buf[c].data();
      do_not_decode[count] = no_residue[c];
      ++count;
    }
    if (count == 0) continue;
    DecodeResidue(&br, residues[mapping.submap_residue[s]], vectors,
                  do_not_decode, count, n2);
  }
  // Inverse coupling.
  for (size_t i = mapping.magnitude.size(); i-- > 0;) {
    float* mag = residue_buf[mapping.magnitude[i]].data();
    float* ang = residue_buf[mapping.angle[i]].data();
    for (int j = 0; j < n2; ++j) {
      const float m = mag[j];
      const float a = ang[j];
      if (m > 0) {
        if (a > 0) {
          ang[j] = m - a;
        } else {
          ang[j] = m;
          mag[j] = m + a;
        }
      } else {
        if (a > 0) {
          ang[j] = m + a;
        } else {
          ang[j] = m;
          mag[j] = m - a;
        }
      }
    }
  }
  // Floor * residue, then IMDCT.
  for (int c = 0; c < channels; ++c) {
    float* t = time_buf[c].data();
    if (floor_unused[c]) {
      std::fill(t, t + n, 0.0f);
      continue;
    }
    float* spec = residue_buf[c].data();
    const float* fl = floor_buf[c].data();
    for (int j = 0; j < n2; ++j) spec[j] *= fl[j];
    imdct[blockflag].Inverse(spec, t);
  }

  // Overlap-add with the previous block. The previous block's right half is
  // windowed now that the overlap length min(pn, n)/2 is known.
  const int pn = prev_blocksize;
  int produced = 0;
  if (pn > 0) {
    produced = pn / 4 + n / 4;
    const int slope_len = std::min(pn, n) / 2;
    const float* w = slope[std::min(pn, n) == blocksize[1] ? 1 : 0].data();
    const int rs = pn / 4 - slope_len / 2;  // Slope start, output coords.
    const int shift = n / 4 - pn / 4;       // cur index = k + shift.
    // Interleave and convert to int16 straight into the pending buffer.
    pending.resize(static_cast<size_t>(produced) * channels);
    pending_pos = 0;
    for (int c = 0; c < channels; ++c) {
      const float* cur = time_buf[c].data();
      const float* prev = overlap[c].data();
      int16_t* dst = pending.data() + c;
      int k = 0;
      for (; k < rs; ++k) dst[k * channels] = FloatToS16(prev[k]);
      for (int i = 0; i < slope_len; ++i, ++k) {
        dst[k * channels] =
            FloatToS16(cur[k + shift] * w[i] + prev[k] * w[slope_len - 1 - i]);
      }
      for (; k < produced; ++k) dst[k * channels] = FloatToS16(cur[k + shift]);
    }
  } else {
    pending.clear();
    pending_pos = 0;
  }
  for (int c = 0; c < channels; ++c) {
    std::memcpy(overlap[c].data(), time_buf[c].data() + n2, sizeof(float) * n2);
  }
  prev_blocksize = n;

  // Granule position bookkeeping: drop the samples a short first audio page
  // says precede the stream start (computed up front, see
  // ComputeInitialSkip()), and trim the end of the final EOS page.
  int64_t trim_front = 0;
  int64_t trim_back = 0;
  if (skip_frames > 0) {
    trim_front = std::min<int64_t>(skip_frames, produced);
    skip_frames -= trim_front;
  }
  const bool known = packet.granule >= 0 && packet.granule < kMaxGranule;
  if (granule < 0) {
    samples_before_granule =
        std::min(samples_before_granule + produced, kMaxGranule);
    if (known) {
      granule = packet.granule;
      // A first audio page that is also the last one: the spec says the end
      // is cut, not the beginning.
      if (packet.eos && samples_before_granule > packet.granule) {
        trim_back = std::min<int64_t>(samples_before_granule - packet.granule,
                                      produced - trim_front);
      }
    }
  } else {
    granule = std::min(granule + produced, kMaxGranule);
    if (known && granule != packet.granule) {
      if (granule > packet.granule && packet.eos) {
        trim_back =
            std::min<int64_t>(granule - packet.granule, produced - trim_front);
      }
      granule = packet.granule;
    }
  }
  if (trim_back > 0) {
    pending.resize(pending.size() - static_cast<size_t>(trim_back) * channels);
  }
  if (trim_front > 0) {
    pending_pos =
        std::min(pending.size(), static_cast<size_t>(trim_front) * channels);
  }
  return PacketResult::kAudio;
}

OggVorbisDecoder::OggVorbisDecoder() : impl_(std::make_unique<Impl>()) {}
OggVorbisDecoder::~OggVorbisDecoder() = default;
OggVorbisDecoder::OggVorbisDecoder(OggVorbisDecoder&&) noexcept = default;
OggVorbisDecoder& OggVorbisDecoder::operator=(OggVorbisDecoder&&) noexcept =
    default;

void OggVorbisDecoder::set_verify_crc(bool verify) {
  if (!impl_) impl_ = std::make_unique<Impl>();
  impl_->verify_crc = verify;
}

bool OggVorbisDecoder::Open(const uint8_t* data, size_t size,
                            std::string* error) {
  const bool verify = impl_ ? impl_->verify_crc : true;
  impl_ = std::make_unique<Impl>();
  impl_->verify_crc = verify;
  Impl& d = *impl_;
  if (data == nullptr || size == 0) {
    SetError(error, "empty input");
    return false;
  }
  d.data = data;
  d.size = size;
  d.reader.Init(data, size, verify);
  OggPacket packet;
  if (!d.reader.Next(&packet)) {
    SetError(error, "no Ogg packets found");
    return false;
  }
  if (!d.ParseIdentification(packet, error)) return false;
  if (!d.reader.Next(&packet)) {
    SetError(error, "missing Vorbis comment header");
    return false;
  }
  if (!d.ParseComment(packet, error)) return false;
  if (!d.reader.Next(&packet)) {
    SetError(error, "missing Vorbis setup header");
    return false;
  }
  if (!d.ParseSetup(packet, error)) return false;
  d.InitDecodeState();
  d.total_frames = FindLastGranule(data, size, verify);
  d.ResetStream();
  d.open = true;
  return true;
}

int OggVorbisDecoder::sample_rate() const {
  return impl_ && impl_->open ? impl_->sample_rate : 0;
}

int OggVorbisDecoder::channels() const {
  return impl_ && impl_->open ? impl_->channels : 0;
}

int64_t OggVorbisDecoder::total_frames() const {
  return impl_ && impl_->open ? impl_->total_frames : -1;
}

int OggVorbisDecoder::Decode(int16_t* out, int max_frames) {
  if (!impl_ || !impl_->open || out == nullptr) return -1;
  Impl& d = *impl_;
  if (d.corrupt_pending) {
    d.corrupt_pending = false;
    return -1;
  }
  if (max_frames <= 0) return 0;
  const size_t channels = static_cast<size_t>(d.channels);
  int written = 0;
  while (written < max_frames) {
    if (d.pending_pos < d.pending.size()) {
      const size_t avail = (d.pending.size() - d.pending_pos) / channels;
      const size_t n =
          std::min(avail, static_cast<size_t>(max_frames - written));
      std::memcpy(out + static_cast<size_t>(written) * channels,
                  d.pending.data() + d.pending_pos,
                  n * channels * sizeof(int16_t));
      d.pending_pos += n * channels;
      written += static_cast<int>(n);
      continue;
    }
    if (d.ended) break;
    OggPacket packet;
    if (!d.reader.Next(&packet)) {
      d.ended = true;
      break;
    }
    const Impl::PacketResult result = d.DecodePacket(packet);
    if (packet.eos) d.ended = true;
    if (result == Impl::PacketResult::kCorrupt) {
      if (written > 0) {
        d.corrupt_pending = true;
        return written;
      }
      return -1;
    }
  }
  return written;
}

bool OggVorbisDecoder::Rewind() {
  if (!impl_ || !impl_->open) return false;
  Impl& d = *impl_;
  d.reader.Reset();
  OggPacket packet;
  for (int i = 0; i < 3; ++i) {
    if (!d.reader.Next(&packet)) return false;
  }
  d.ResetStream();
  return true;
}

bool DecodeOggVorbis(const uint8_t* data, size_t size, PcmBuffer* out,
                     std::string* error) {
  if (out == nullptr) {
    SetError(error, "null output");
    return false;
  }
  OggVorbisDecoder decoder;
  if (!decoder.Open(data, size, error)) return false;
  const int channels = decoder.channels();
  PcmBuffer pcm;
  pcm.sample_rate = decoder.sample_rate();
  pcm.channels = channels;
  const int64_t total = decoder.total_frames();
  if (total > 0) {
    // The granule is untrusted; cap the up-front reservation.
    const uint64_t cap = static_cast<uint64_t>(size) * 16;
    const uint64_t frames =
        std::min<uint64_t>(static_cast<uint64_t>(total), cap);
    pcm.samples.reserve(static_cast<size_t>(
        std::min<uint64_t>(frames * channels, kMaxOneShotSamples)));
  }
  constexpr int kChunk = 4096;
  std::vector<int16_t> chunk(static_cast<size_t>(kChunk) * channels);
  for (;;) {
    const int n = decoder.Decode(chunk.data(), kChunk);
    if (n == 0) break;
    if (n < 0) {
      SetError(error, "corrupt Vorbis audio packet");
      return false;
    }
    const size_t count = static_cast<size_t>(n) * channels;
    if (pcm.samples.size() + count > kMaxOneShotSamples) {
      SetError(error, "decoded audio too long");
      return false;
    }
    pcm.samples.insert(pcm.samples.end(), chunk.begin(), chunk.begin() + count);
  }
  *out = std::move(pcm);
  return true;
}

// ---------------------------------------------------------------------------
// 8. RIFF WAVE.
// ---------------------------------------------------------------------------

bool DecodeWav(const uint8_t* data, size_t size, PcmBuffer* out,
               std::string* error) {
  if (out == nullptr) {
    SetError(error, "null output");
    return false;
  }
  if (data == nullptr || size < 12 || std::memcmp(data, "RIFF", 4) != 0 ||
      std::memcmp(data + 8, "WAVE", 4) != 0) {
    SetError(error, "not a RIFF WAVE file");
    return false;
  }
  bool have_fmt = false;
  int format = 0;
  int channels = 0;
  uint32_t rate = 0;
  int bits = 0;
  const uint8_t* samples = nullptr;
  size_t samples_size = 0;
  size_t pos = 12;
  while (size - pos >= 8) {
    const uint8_t* chunk = data + pos;
    const uint32_t chunk_size = LoadLe32(chunk + 4);
    const size_t body = pos + 8;
    const size_t avail = std::min<size_t>(chunk_size, size - body);
    if (std::memcmp(chunk, "fmt ", 4) == 0 && avail >= 16) {
      have_fmt = true;
      format = LoadLe16(data + body);
      channels = LoadLe16(data + body + 2);
      rate = LoadLe32(data + body + 4);
      bits = LoadLe16(data + body + 14);
      if (format == 0xFFFE && avail >= 26) {
        format = LoadLe16(data + body + 24);  // SubFormat GUID's first field.
      }
    } else if (std::memcmp(chunk, "data", 4) == 0 && samples == nullptr) {
      samples = data + body;
      samples_size = avail;
    }
    if (chunk_size > size - body) break;
    const size_t next = static_cast<size_t>(chunk_size) + (chunk_size & 1);
    if (next > size - body) break;
    pos = body + next;
  }
  if (!have_fmt || samples == nullptr) {
    SetError(error, "WAVE file lacks fmt or data chunk");
    return false;
  }
  const bool pcm_ok =
      format == 1 && (bits == 8 || bits == 16 || bits == 24 || bits == 32);
  const bool float_ok = format == 3 && (bits == 32 || bits == 64);
  if (!(pcm_ok || float_ok) || channels <= 0 || channels > 255 || rate == 0 ||
      rate > static_cast<uint32_t>(std::numeric_limits<int>::max())) {
    SetError(error, "unsupported WAVE format");
    return false;
  }
  const size_t bytes_per_sample = static_cast<size_t>(bits) / 8;
  const size_t frame_bytes = bytes_per_sample * channels;
  const size_t frames = samples_size / frame_bytes;
  const size_t count = frames * channels;
  PcmBuffer pcm;
  pcm.sample_rate = static_cast<int>(rate);
  pcm.channels = channels;
  pcm.samples.resize(count);
  const uint8_t* p = samples;
  for (size_t i = 0; i < count; ++i, p += bytes_per_sample) {
    int16_t v = 0;
    if (format == 1) {
      switch (bits) {
        case 8:
          v = static_cast<int16_t>((p[0] - 128) * 256);
          break;
        case 16:
          v = static_cast<int16_t>(LoadLe16(p));
          break;
        case 24: {
          // Top 16 of 24 bits (arithmetic shift, like FFmpeg's s32->s16).
          const int32_t s =
              static_cast<int32_t>((static_cast<uint32_t>(p[0]) << 8) |
                                   (static_cast<uint32_t>(p[1]) << 16) |
                                   (static_cast<uint32_t>(p[2]) << 24));
          v = static_cast<int16_t>(s >> 16);
          break;
        }
        default:
          v = static_cast<int16_t>(static_cast<int32_t>(LoadLe32(p)) >> 16);
          break;
      }
    } else if (bits == 32) {
      float f;
      const uint32_t u = LoadLe32(p);
      std::memcpy(&f, &u, sizeof(f));
      v = FloatToS16(f);
    } else {
      double f;
      const uint64_t u = LoadLe64(p);
      std::memcpy(&f, &u, sizeof(f));
      v = FloatToS16(static_cast<float>(
          std::isfinite(f) ? std::clamp(f, -2.0, 2.0) : 0.0));
    }
    pcm.samples[i] = v;
  }
  *out = std::move(pcm);
  return true;
}

bool DecodeAudio(const uint8_t* data, size_t size, PcmBuffer* out,
                 std::string* error) {
  if (data != nullptr && size >= 4) {
    if (std::memcmp(data, "OggS", 4) == 0) {
      return DecodeOggVorbis(data, size, out, error);
    }
    if (std::memcmp(data, "RIFF", 4) == 0) {
      return DecodeWav(data, size, out, error);
    }
  }
  SetError(error, "unrecognized audio format (expected OggS or RIFF)");
  return false;
}

}  // namespace wa2
