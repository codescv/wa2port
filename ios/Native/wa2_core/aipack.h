// Copyright 2026 Google LLC
//
// Reader for the Method 3A clean-room full-game offline AI explanation pack
// (`ai-pack-v1`, `wa2-ai-pack-v1.wa2ai`, magic `WA2AIPK1`), byte-compatible
// with the Android `OfflineAiPack.kt` writer:
//
//   "WA2AIPK1" | u32 formatVersion=1 | u32 metaLen, UTF-8 JSON meta |
//   u32 indexRawLen, u32 indexCompLen, zlib(index) | zlib data blocks...
//
// Index (big-endian, java.io.DataOutput): u32 sceneCount { UTF name(upper),
// u32 n, i32 token[n] sorted, i32 entry[n] }, u32 hashCount, i64 hash[] sorted,
// i32 entry[], u32 blockCount, u32 entriesPerBlock { u64 offset (relative to
// the first data byte), u32 compLen, u32 rawLen }. Block payload: varint n,
// varint len[n], entry bytes (PackCodec). The pack stores NO script text:
// surfaces are re-sliced from the player's own sentence at lookup time.

#ifndef WA2PORT_CORE_AIPACK_H_
#define WA2PORT_CORE_AIPACK_H_

#include <cstdint>
#include <list>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "wa2_core/archive.h"
#include "wa2_core/json.h"
#include "wa2_core/text.h"

namespace wa2 {

struct AiPackMeta {
  std::string pack_version;
  std::string prompt_version;
  std::string model;
  int64_t created_at = 0;
  int scene_count = 0;
  int occurrence_count = 0;
  int entry_count = 0;
  int format_version = 1;
  bool clean_room = true;
  std::string description;
  Json ToJson() const;
  static AiPackMeta FromJson(const Json& j);
};

enum class SpanAlignment : uint8_t { kExact = 0, kFuzzy = 1, kUnaligned = 2 };
const char* SpanAlignmentName(SpanAlignment a);

struct PackRuby {
  int start = 0, end = 0;
  std::string reading;
};

struct PackVocab {
  int start = 0, end = 0;
  SpanAlignment alignment = SpanAlignment::kExact;
  std::string unaligned_surface;
  std::string lemma;  // "" = same as surface
  std::string lemma_reading;
  std::string pos;
  std::string meaning;
  std::string conjugation, jlpt, notes;  // "" = absent
  std::optional<int> pitch_accent;
};

struct SpokenEvolution {
  std::string kind;
  std::string derivation;
  std::optional<float> formality;
};

struct PackChunk {
  static constexpr int kReadingExplicit = 0;
  static constexpr int kReadingSurface = 1;
  static constexpr int kReadingHiragana = 2;
  int start = 0, end = 0;
  SpanAlignment alignment = SpanAlignment::kExact;
  std::string unaligned_surface;
  int reading_mode = kReadingExplicit;
  std::string reading;
  std::string textbook_diff;
  std::optional<SpokenEvolution> spoken_evolution;
  std::string role, meaning, nuance;
  std::vector<PackVocab> vocab;
};

struct PackGrammar {
  std::string pattern;
  std::vector<int> chunk_indices;
  std::string explanation;
  std::string jlpt;
};

struct PackEntry {
  int64_t sentence_hash = 0;
  int sentence_length = 0;  // UTF-16 units
  std::string translation, literal_translation, official_translation_note;
  int32_t note_cn_hash = 0;
  std::string register_tag, tone;
  std::vector<PackRuby> ruby;
  std::vector<PackChunk> chunks;
  std::vector<PackGrammar> grammar;

  bool SpansValidFor(int len) const;
  // Raw clean-room entry as JSON (spans only; host re-hydrates surfaces).
  Json ToJson() const;
};

// Compact varint / UTF-8 entry codec (PackCodec.kt).
bool DecodePackEntry(const uint8_t* data, size_t size, PackEntry* out,
                     std::string* error);
std::vector<uint8_t> EncodePackEntry(const PackEntry& e);

// First 8 bytes (big-endian) of SHA-256 over the UTF-8 sentence.
int64_t AiPackHash64(std::string_view utf8);
// First 4 bytes of SHA-256 (never 0).
int32_t AiPackHash32(std::string_view utf8);
// hash32 of the CK-GAL line with all whitespace (incl. U+3000) removed.
int32_t AiPackNoteScopeHash(std::string_view cn_utf8);

struct AiPackStats {
  std::string pack_version;
  int scene_count = 0;
  int occurrence_count = 0;
  int entry_count = 0;
  uint64_t file_bytes = 0;
  std::string model;
  int64_t created_at = 0;
};

class OfflineAiPack {
 public:
  static constexpr char kMagic[] = "WA2AIPK1";
  static constexpr int kFormatVersion = 1;
  static constexpr int kEntriesPerBlock = 64;
  static constexpr int kBlockCache = 4;
  // Largest accepted inflated block (64 entries; real blocks are ~40 KiB).
  static constexpr int32_t kMaxBlockRaw = 32 << 20;
  static constexpr char kModelPrefix[] = "offline-pack:";
  static constexpr char kFileName[] = "wa2-ai-pack-v1.wa2ai";

  static std::unique_ptr<OfflineAiPack> Open(std::unique_ptr<ByteSource> src,
                                             std::string* error);
  static std::unique_ptr<OfflineAiPack> OpenFile(const std::string& path,
                                                 std::string* error);

  const AiPackMeta& meta() const { return meta_; }
  AiPackStats stats() const;
  int entry_count() const { return static_cast<int>(entry_hash_.size()); }
  int occurrence_count() const;
  const std::vector<std::string>& scenes() const { return scene_names_; }
  std::string model_label() const;

  // Primary (scene, token) index when its entry hashes to `sentence`, else
  // the secondary sentence-hash index; -1 when not covered.
  int EntryIndexFor(std::string_view scene, int token,
                    std::string_view sentence) const;
  bool Contains(std::string_view scene, int token,
                std::string_view sentence) const {
    return EntryIndexFor(scene, token, sentence) >= 0;
  }
  bool Entry(int index, PackEntry* out) const;
  // Lookup + validation against the sentence (length / hash / spans).
  bool Lookup(std::string_view scene, int token, std::string_view sentence,
              PackEntry* out) const;

 private:
  struct DecodedBlock {
    std::vector<uint8_t> raw;
    std::vector<size_t> offsets;
    std::vector<size_t> lengths;
  };
  std::shared_ptr<const DecodedBlock> Block(int bi) const;

  std::unique_ptr<ByteSource> src_;
  AiPackMeta meta_;
  std::vector<std::string> scene_names_;
  std::vector<std::vector<int32_t>> scene_tokens_;
  std::vector<std::vector<int32_t>> scene_entries_;
  std::vector<int64_t> hashes_;
  std::vector<int32_t> hash_entries_;
  std::vector<int64_t> entry_hash_;
  std::vector<uint64_t> block_offset_;
  std::vector<uint32_t> block_comp_;
  std::vector<uint32_t> block_raw_;
  int entries_per_block_ = kEntriesPerBlock;
  mutable std::mutex mu_;
  mutable std::list<std::pair<int, std::shared_ptr<const DecodedBlock>>> cache_;
};

// Writer (tests / tooling): entries indexed by position; tokens map
// (scene, token) -> entry. Returns the full file image.
struct AiPackTokenRef {
  std::string scene;
  int token = 0;
  int entry = 0;
};
bool WriteAiPack(const AiPackMeta& meta, const std::vector<PackEntry>& entries,
                 const std::vector<AiPackTokenRef>& tokens,
                 std::vector<uint8_t>* out, std::string* error);

// The plain Japanese sentence used as the AI-pack key: Run codes and Ruby
// base codes decoded with JpChar, readings skipped, \n / \k / waits produce
// nothing (JpSentence.fromRich). `ruby` receives the script furigana spans.
std::string JpSentenceFromRich(const RichText& rich, const TextDecoder& decoder,
                               std::vector<ScriptRuby>* ruby);
// CK-GAL line: plain text, `\n` -> space, runs of spaces collapsed, trimmed.
std::string OfficialCnFromRich(const RichText& rich,
                               const TextDecoder& decoder);

}  // namespace wa2

#endif  // WA2PORT_CORE_AIPACK_H_
