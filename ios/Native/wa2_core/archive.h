// Copyright 2026 Google LLC
//
// Archive layer of the portable White Album 2 engine core: positional byte
// sources, Okumura LZSS, Leaf `KCAP` (.pak) and `LAC\0` (audio .PAK) archives,
// and the engine-faithful asset file system over a WA2 install directory.

#ifndef WA2PORT_CORE_ARCHIVE_H_
#define WA2PORT_CORE_ARCHIVE_H_

#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace wa2 {

// Lower-cases ASCII letters only (archive names are matched case-insensitively
// because the PC install mixes `BGM.PAK` and `bak.pak`).
std::string AsciiLower(std::string_view s);

// Thread-safe positional reader (no shared file pointer).
class ByteSource {
 public:
  virtual ~ByteSource() = default;
  virtual uint64_t size() const = 0;
  // Reads `len` bytes at `offset` into `out`. Bytes past EOF are zero-filled
  // and the call returns false.
  virtual bool ReadAt(uint64_t offset, size_t len, uint8_t* out) const = 0;
};

// Opens `path` read-only; nullptr when it cannot be opened.
std::unique_ptr<ByteSource> OpenFileSource(const std::string& path);
// Wraps an in-memory buffer (used by unit tests and decoded payloads).
std::unique_ptr<ByteSource> MemorySource(std::vector<uint8_t> data);

// Classic Okumura LZSS as used by Leaf's KCAP packer: 4 KiB ring pre-filled
// with zeros, write position 0xFEE, flag bit 1 = literal, bit 0 = 2-byte
// reference `lo | (hi & 0xF0) << 4` with length `(hi & 0x0F) + 3`. Always
// produces exactly `usize` bytes (zero padded when the input runs out); the
// stored compressed size is deliberately ignored (CK-GAL wrote it 8 bytes
// short for 181 entries).
std::vector<uint8_t> LzssDecompress(const uint8_t* src, size_t src_len,
                                    size_t usize);

// One row of a KCAP index.
struct KcapEntry {
  uint32_t flag = 0;
  std::string name;  // raw CP932 bytes up to the first NUL
  uint64_t file_time = 0;
  uint32_t offset = 0;
  uint32_t size = 0;
  // 0xCCCCCCCC (and anything other than 0/1) marks directory / junk rows.
  bool is_file() const { return flag == 0 || flag == 1; }
  bool is_compressed() const { return flag == 1; }
};

// Reader for Leaf `KCAP` archives (char/bak/grp/script/ck-gal/fnt/fon.pak):
// `"KCAP" u32 u32 u32 count` then count x 44-byte entries
// `{u32 flag, char name[24], u64 FILETIME, u32 offset, u32 size}`.
// Compressed payloads start with `u32 csize, u32 usize` + LZSS data.
class KcapArchive {
 public:
  static constexpr size_t kEntrySize = 44;
  static constexpr uint32_t kMaxEntries = 1000000;
  static constexpr uint32_t kMaxUnpacked = 64u << 20;

  static std::unique_ptr<KcapArchive> Open(std::unique_ptr<ByteSource> source,
                                           std::string* error);
  static bool IsKcap(const ByteSource& source);

  const std::vector<KcapEntry>& entries() const { return entries_; }
  std::vector<const KcapEntry*> files() const;
  const KcapEntry* Find(std::string_view name) const;
  bool Contains(std::string_view name) const { return Find(name) != nullptr; }
  // Returns the decompressed payload of `entry`.
  bool Read(const KcapEntry& entry, std::vector<uint8_t>* out) const;
  bool ReadByName(std::string_view name, std::vector<uint8_t>* out) const;
  const ByteSource& source() const { return *source_; }

 private:
  KcapArchive() = default;
  std::unique_ptr<ByteSource> source_;
  std::vector<KcapEntry> entries_;
  std::map<std::string, size_t> by_name_;
};

struct LacEntry {
  std::string name;
  uint64_t offset = 0;
  uint32_t size = 0;
};

// Reader for `LAC\0` audio archives (BGM/SE/VOICE.PAK): `"LAC\0" u32 count`
// then count x 40-byte entries `{char name[32] (XOR 0xFF, padding raw 0x00),
// u32 size, u32 offset}`. Payloads (OGG/WAV) are stored uncompressed.
class LacArchive {
 public:
  static constexpr size_t kEntrySize = 40;
  static std::unique_ptr<LacArchive> Open(std::unique_ptr<ByteSource> source,
                                          std::string* error);
  static bool IsLac(const ByteSource& source);

  const std::vector<LacEntry>& entries() const { return entries_; }
  const LacEntry* Find(std::string_view name) const;
  bool Read(const LacEntry& entry, std::vector<uint8_t>* out) const;

 private:
  LacArchive() = default;
  std::unique_ptr<ByteSource> source_;
  std::vector<LacEntry> entries_;
  std::map<std::string, size_t> by_name_;
};

// Archive kind detected by magic bytes.
enum class PakKind { kKcap, kLac, kAsf, kUnknown };
const char* PakKindName(PakKind kind);

// Preflight row for one `.pak` found in the install (root or `IC/`).
struct PakInfo {
  std::string file_name;
  std::string path;
  bool in_ic = false;
  PakKind kind = PakKind::kUnknown;
  uint64_t bytes = 0;
  int entries = 0;  // file entries (KCAP/LAC), 0 for movies
};

// A streamable slice of an archive file (audio payloads).
struct FileSlice {
  std::string path;
  uint64_t offset = 0;
  uint64_t length = 0;
  std::string name;
};

// Engine-faithful asset file system over a WA2 install directory. Lookup
// order mirrors WA2.exe: loose `<root>/<dir>/<file>` -> `<root>/patch.pak` ->
// `<root>/<dir>.pak` -> `<root>/IC/<dir>.pak`. All name matching is
// case-insensitive. Thread-safe.
class Assets {
 public:
  explicit Assets(std::string root);
  ~Assets();
  Assets(const Assets&) = delete;
  Assets& operator=(const Assets&) = delete;

  const std::string& root() const { return root_; }
  // True when this looks like a WA2 install (JP or CN scenario archive).
  bool valid() const;
  bool has_jp_script() const;
  bool has_cn_script() const;

  // Top-level (or `IC/`) file path resolved case-insensitively, "" if absent.
  std::string File(std::string_view name) const;
  std::string IcFile(std::string_view name) const;
  bool HasDirectory(std::string_view name) const;

  std::vector<PakInfo> Preflight() const;

  const KcapArchive* Kcap(std::string_view stem, bool ic = false) const;
  const LacArchive* Lac(std::string_view stem, bool ic = false) const;

  bool Read(std::string_view dir, std::string_view name,
            std::vector<uint8_t>* out) const;
  bool Exists(std::string_view dir, std::string_view name) const;
  std::optional<FileSlice> Audio(std::string_view group,
                                 std::string_view name) const;
  bool ReadAudio(std::string_view group, std::string_view name,
                 std::vector<uint8_t>* out) const;
  // Movie container `<stem><variant>.pak` (raw ASF), root first then `IC/`;
  // also accepts user-converted `<stem>.mp4` / `<stem>.mov` / `<stem>.m4v`.
  std::string MoviePath(std::string_view stem, int variant = 0) const;
  std::string ConvertedMoviePath(std::string_view stem) const;
  // Loose files of `<root>/<dir>/` (lower-case name -> path).
  std::map<std::string, std::string> LooseDir(std::string_view dir) const;

 private:
  std::string root_;
  std::map<std::string, std::string> root_listing_;  // lower -> full path
  std::map<std::string, std::string> ic_listing_;
  mutable std::mutex mu_;
  mutable std::map<std::string, std::unique_ptr<KcapArchive>> kcap_cache_;
  mutable std::map<std::string, std::unique_ptr<LacArchive>> lac_cache_;
  mutable std::map<std::string, std::map<std::string, std::string>> loose_;
};

// Lists `dir` (lower-case name -> full path); empty when unreadable.
std::map<std::string, std::string> ListDirectory(const std::string& dir);
bool IsDirectory(const std::string& path);
bool ReadWholeFile(const std::string& path, std::vector<uint8_t>* out);

}  // namespace wa2

#endif  // WA2PORT_CORE_ARCHIVE_H_
