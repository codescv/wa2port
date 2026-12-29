// Copyright 2026 Google LLC
//
// Reader and test writer for the clean-room Japanese kanji furigana binary
// (`WA2FURI1`, `wa2_furigana.bin`).
//
// Binary layout (big-endian header + zlib payload):
//   "WA2FURI1" (8B) | u32 formatVersion=1 | u32 rawLen | u32 compLen |
//   zlib(payload)
//
// Uncompressed payload:
//   varint readingCount
//   repeated readingCount: varint byteLen + UTF-8 reading bytes
//   varint entryCount
//   repeated entryCount (sorted strictly ascending by signed int64 hash):
//     i64 (8B big-endian) sentenceHash = AiPackHash64(jpSentenceUtf8)
//     varint sentenceUtf16Len
//     varint spanCount
//     repeated spanCount:
//       varint startDelta (start = prevEnd + startDelta)
//       varint spanLen    (end = start + spanLen; prevEnd = end)
//       varint readingId  (index into readings table)
//
// The pack stores NO script text: lookup hashes the player's own JP sentence
// (`jpSentence`, newlines omitted) and validates UTF-16 length + span bounds.

#ifndef WA2PORT_CORE_FURIGANA_H_
#define WA2PORT_CORE_FURIGANA_H_

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "wa2_core/aipack.h"
#include "wa2_core/archive.h"

namespace wa2 {

struct FuriganaEntry {
  int64_t sentence_hash = 0;
  int sentence_utf16_len = 0;
  std::vector<PackRuby> spans;
};

class FuriganaPack {
 public:
  static constexpr char kMagic[] = "WA2FURI1";
  static constexpr uint32_t kFormatVersion = 1;
  static constexpr uint32_t kMaxRawLen = 64u << 20;

  static std::unique_ptr<FuriganaPack> Open(std::unique_ptr<ByteSource> src,
                                            std::string* error);
  static std::unique_ptr<FuriganaPack> OpenFile(const std::string& path,
                                                std::string* error);

  int entry_count() const { return static_cast<int>(hashes_.size()); }
  int reading_count() const { return static_cast<int>(readings_.size()); }

  // Looks up auto-furigana spans for `jp_sentence_utf8` (plain JP sentence
  // without newlines). Returns an empty vector on miss or bounds mismatch.
  std::vector<PackRuby> Lookup(std::string_view jp_sentence_utf8) const;

 private:
  struct SpanRef {
    int32_t start = 0;
    int32_t end = 0;
    int32_t reading_id = 0;
  };

  std::vector<std::string> readings_;
  std::vector<int64_t> hashes_;
  std::vector<int32_t> utf16_lens_;
  std::vector<uint32_t> span_offsets_;
  std::vector<SpanRef> spans_;
};

// Writer helper for unit tests and tooling. Sorts entries by sentence_hash,
// deduplicates readings, validates span bounds, and writes a valid WA2FURI1
// binary image.
bool WriteFuriganaPack(const std::vector<FuriganaEntry>& entries,
                       std::vector<uint8_t>* out, std::string* error);

}  // namespace wa2

#endif  // WA2PORT_CORE_FURIGANA_H_
