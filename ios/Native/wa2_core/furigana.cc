// Copyright 2026 Google LLC

#include "wa2_core/furigana.h"

#include <algorithm>
#include <cstring>
#include <limits>
#include <unordered_map>
#include <utility>

#include "wa2_core/bytes.h"
#include "wa2_core/codec.h"
#include "wa2_core/text.h"

namespace wa2 {
namespace {

class FuriIn {
 public:
  FuriIn(const uint8_t* b, size_t n) : b_(b), n_(n) {}
  bool ok() const { return ok_; }
  size_t remaining() const { return n_ - p_; }

  uint8_t Byte() {
    if (p_ >= n_) {
      ok_ = false;
      return 0;
    }
    return b_[p_++];
  }

  int32_t Varint() {
    uint32_t r = 0;
    for (int shift = 0;; shift += 7) {
      if (shift > 28) {
        ok_ = false;
        return 0;
      }
      uint8_t x = Byte();
      if (!ok_) return 0;
      if (shift == 28 && (x & 0xF0) != 0) {
        ok_ = false;
        return 0;
      }
      r |= static_cast<uint32_t>(x & 0x7Fu) << shift;
      if ((x & 0x80u) == 0) break;
    }
    int32_t s;
    std::memcpy(&s, &r, sizeof(s));
    return s;
  }

  int64_t BeInt64() {
    if (p_ + 8 > n_) {
      ok_ = false;
      return 0;
    }
    uint64_t u = LoadBE64(b_ + p_);
    p_ += 8;
    int64_t s;
    std::memcpy(&s, &u, sizeof(s));
    return s;
  }

  std::string Str() {
    int32_t len = Varint();
    if (!ok_ || len < 0 || static_cast<size_t>(len) > remaining()) {
      ok_ = false;
      return std::string();
    }
    std::string s(reinterpret_cast<const char*>(b_ + p_),
                  static_cast<size_t>(len));
    p_ += static_cast<size_t>(len);
    return s;
  }

 private:
  const uint8_t* b_;
  size_t n_;
  size_t p_ = 0;
  bool ok_ = true;
};

class FuriOut {
 public:
  void Varint(int32_t v) {
    uint32_t x = static_cast<uint32_t>(v);
    while (x & ~0x7Fu) {
      bytes.push_back(static_cast<uint8_t>((x & 0x7Fu) | 0x80u));
      x >>= 7;
    }
    bytes.push_back(static_cast<uint8_t>(x));
  }

  void Str(const std::string& s) {
    Varint(static_cast<int32_t>(s.size()));
    bytes.insert(bytes.end(), s.begin(), s.end());
  }

  void U32(uint32_t v) {
    for (int k = 3; k >= 0; --k) {
      bytes.push_back(static_cast<uint8_t>(v >> (k * 8)));
    }
  }

  void BeInt64(int64_t v) {
    uint64_t u = static_cast<uint64_t>(v);
    for (int k = 7; k >= 0; --k) {
      bytes.push_back(static_cast<uint8_t>(u >> (k * 8)));
    }
  }

  std::vector<uint8_t> bytes;
};

}  // namespace

std::unique_ptr<FuriganaPack> FuriganaPack::OpenFile(const std::string& path,
                                                     std::string* error) {
  auto src = OpenFileSource(path);
  if (!src) {
    if (error) *error = "FURIGANA_CANNOT_OPEN: " + path;
    return nullptr;
  }
  return Open(std::move(src), error);
}

std::unique_ptr<FuriganaPack> FuriganaPack::Open(
    std::unique_ptr<ByteSource> src, std::string* error) {
  auto fail = [&](const std::string& msg) -> std::unique_ptr<FuriganaPack> {
    if (error) *error = msg;
    return nullptr;
  };
  if (!src || src->size() < 20) return fail("FURIGANA_FILE_TOO_SMALL");
  uint8_t head[20];
  if (!src->ReadAt(0, 20, head)) return fail("FURIGANA_READ_ERROR");
  if (std::memcmp(head, kMagic, 8) != 0) return fail("FURIGANA_BAD_MAGIC");
  uint32_t version = LoadBE32(head + 8);
  if (version != kFormatVersion) {
    return fail("FURIGANA_UNSUPPORTED_VERSION: " + std::to_string(version));
  }
  uint32_t raw_len = LoadBE32(head + 12);
  uint32_t comp_len = LoadBE32(head + 16);
  if (raw_len < 2 || raw_len > kMaxRawLen || comp_len < 1 ||
      comp_len > kMaxRawLen ||
      20u + static_cast<uint64_t>(comp_len) > src->size()) {
    return fail("FURIGANA_BAD_LENGTHS");
  }
  std::vector<uint8_t> comp(comp_len);
  if (!src->ReadAt(20, comp.size(), comp.data())) {
    return fail("FURIGANA_READ_ERROR");
  }
  std::vector<uint8_t> raw;
  std::string ierr;
  if (!InflateZlib(comp.data(), comp.size(), raw_len, &raw, &ierr)) {
    return fail("FURIGANA_BAD_INFLATE: " + ierr);
  }

  FuriIn in(raw.data(), raw.size());
  int32_t reading_count = in.Varint();
  if (!in.ok() || reading_count < 0 ||
      static_cast<size_t>(reading_count) > in.remaining()) {
    return fail("FURIGANA_BAD_READING_COUNT");
  }
  std::unique_ptr<FuriganaPack> pack(new FuriganaPack());
  pack->readings_.reserve(static_cast<size_t>(reading_count));
  for (int32_t i = 0; i < reading_count; ++i) {
    std::string r = in.Str();
    if (!in.ok()) return fail("FURIGANA_TRUNCATED_READINGS");
    if (r.empty()) return fail("FURIGANA_EMPTY_READING");
    pack->readings_.push_back(std::move(r));
  }

  int32_t entry_count = in.Varint();
  if (!in.ok() || entry_count < 0 ||
      static_cast<size_t>(entry_count) > in.remaining() / 8) {
    return fail("FURIGANA_BAD_ENTRY_COUNT");
  }
  pack->hashes_.reserve(static_cast<size_t>(entry_count));
  pack->utf16_lens_.reserve(static_cast<size_t>(entry_count));
  pack->span_offsets_.reserve(static_cast<size_t>(entry_count) + 1);
  pack->span_offsets_.push_back(0);

  for (int32_t i = 0; i < entry_count; ++i) {
    int64_t hash = in.BeInt64();
    int32_t utf16_len = in.Varint();
    int32_t span_count = in.Varint();
    if (!in.ok() || utf16_len < 0 || span_count < 0 ||
        static_cast<size_t>(span_count) > in.remaining() / 3) {
      return fail("FURIGANA_TRUNCATED_ENTRY");
    }
    if (i > 0 && !(hash > pack->hashes_.back())) {
      return fail("FURIGANA_UNSORTED_HASHES");
    }
    int32_t prev_end = 0;
    for (int32_t s = 0; s < span_count; ++s) {
      int32_t delta = in.Varint();
      int32_t len = in.Varint();
      int32_t rid = in.Varint();
      if (!in.ok() || delta < 0 || len <= 0 || rid < 0 ||
          rid >= reading_count) {
        return fail("FURIGANA_BAD_SPAN");
      }
      if (delta > utf16_len - prev_end) return fail("FURIGANA_SPAN_OVERFLOW");
      int32_t start = prev_end + delta;
      if (len > utf16_len - start) return fail("FURIGANA_SPAN_OUT_OF_BOUNDS");
      int32_t end = start + len;
      pack->spans_.push_back(SpanRef{start, end, rid});
      prev_end = end;
    }
    if (pack->spans_.size() > std::numeric_limits<uint32_t>::max()) {
      return fail("FURIGANA_TOO_MANY_SPANS");
    }
    pack->hashes_.push_back(hash);
    pack->utf16_lens_.push_back(utf16_len);
    pack->span_offsets_.push_back(static_cast<uint32_t>(pack->spans_.size()));
  }
  return pack;
}

std::vector<PackRuby> FuriganaPack::Lookup(
    std::string_view jp_sentence_utf8) const {
  if (jp_sentence_utf8.empty() || hashes_.empty()) return {};
  int64_t h = AiPackHash64(jp_sentence_utf8);
  auto it = std::lower_bound(hashes_.begin(), hashes_.end(), h);
  if (it == hashes_.end() || *it != h) return {};
  size_t idx = static_cast<size_t>(it - hashes_.begin());
  int32_t len = static_cast<int32_t>(Utf16Length(jp_sentence_utf8));
  if (utf16_lens_[idx] != len) return {};

  uint32_t begin = span_offsets_[idx];
  uint32_t end = span_offsets_[idx + 1];
  std::vector<PackRuby> out;
  out.reserve(end - begin);
  int32_t prev_end = 0;
  for (uint32_t k = begin; k < end; ++k) {
    const SpanRef& sp = spans_[k];
    if (sp.start < prev_end || sp.start >= sp.end || sp.end > len ||
        sp.reading_id < 0 ||
        static_cast<size_t>(sp.reading_id) >= readings_.size()) {
      return {};
    }
    out.push_back(PackRuby{sp.start, sp.end, readings_[sp.reading_id]});
    prev_end = sp.end;
  }
  return out;
}

bool WriteFuriganaPack(const std::vector<FuriganaEntry>& entries,
                       std::vector<uint8_t>* out, std::string* error) {
  if (!out) {
    if (error) *error = "null output buffer";
    return false;
  }
  std::vector<const FuriganaEntry*> sorted;
  sorted.reserve(entries.size());
  for (const auto& e : entries) sorted.push_back(&e);
  std::sort(sorted.begin(), sorted.end(),
            [](const FuriganaEntry* a, const FuriganaEntry* b) {
              return a->sentence_hash < b->sentence_hash;
            });
  for (size_t i = 1; i < sorted.size(); ++i) {
    if (sorted[i]->sentence_hash == sorted[i - 1]->sentence_hash) {
      if (error) *error = "duplicate sentence hash";
      return false;
    }
  }

  std::vector<std::string> readings;
  std::unordered_map<std::string, int32_t> reading_ids;
  auto intern = [&](const std::string& r) -> int32_t {
    auto [it, inserted] =
        reading_ids.emplace(r, static_cast<int32_t>(readings.size()));
    if (inserted) readings.push_back(r);
    return it->second;
  };

  struct EncSpan {
    int32_t delta;
    int32_t len;
    int32_t rid;
  };
  struct EncEntry {
    int64_t hash;
    int32_t utf16_len;
    std::vector<EncSpan> spans;
  };
  std::vector<EncEntry> encoded;
  encoded.reserve(sorted.size());

  for (const FuriganaEntry* e : sorted) {
    if (e->sentence_utf16_len < 0) {
      if (error) *error = "negative sentence length";
      return false;
    }
    EncEntry ee;
    ee.hash = e->sentence_hash;
    ee.utf16_len = static_cast<int32_t>(e->sentence_utf16_len);
    int32_t prev_end = 0;
    for (const auto& sp : e->spans) {
      if (sp.start < prev_end || sp.end <= sp.start || sp.end > ee.utf16_len ||
          sp.reading.empty()) {
        if (error) *error = "invalid furigana span";
        return false;
      }
      ee.spans.push_back(EncSpan{static_cast<int32_t>(sp.start - prev_end),
                                 static_cast<int32_t>(sp.end - sp.start),
                                 intern(sp.reading)});
      prev_end = static_cast<int32_t>(sp.end);
    }
    encoded.push_back(std::move(ee));
  }

  FuriOut payload;
  payload.Varint(static_cast<int32_t>(readings.size()));
  for (const auto& r : readings) payload.Str(r);
  payload.Varint(static_cast<int32_t>(encoded.size()));
  for (const auto& e : encoded) {
    payload.BeInt64(e.hash);
    payload.Varint(e.utf16_len);
    payload.Varint(static_cast<int32_t>(e.spans.size()));
    for (const auto& sp : e.spans) {
      payload.Varint(sp.delta);
      payload.Varint(sp.len);
      payload.Varint(sp.rid);
    }
  }

  std::vector<uint8_t> comp =
      ZlibCompressFixed(payload.bytes.data(), payload.bytes.size());
  FuriOut file;
  file.bytes.insert(file.bytes.end(), FuriganaPack::kMagic,
                    FuriganaPack::kMagic + 8);
  file.U32(FuriganaPack::kFormatVersion);
  file.U32(static_cast<uint32_t>(payload.bytes.size()));
  file.U32(static_cast<uint32_t>(comp.size()));
  file.bytes.insert(file.bytes.end(), comp.begin(), comp.end());
  *out = std::move(file.bytes);
  return true;
}

}  // namespace wa2
