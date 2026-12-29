// Copyright 2026 Google LLC

#include "wa2_core/archive.h"

#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstring>
#include <utility>

#include "wa2_core/bytes.h"

namespace wa2 {
namespace {

class FileSource final : public ByteSource {
 public:
  FileSource(int fd, uint64_t size) : fd_(fd), size_(size) {}
  ~FileSource() override { ::close(fd_); }
  uint64_t size() const override { return size_; }
  bool ReadAt(uint64_t offset, size_t len, uint8_t* out) const override {
    size_t done = 0;
    while (done < len) {
      ssize_t n = ::pread(fd_, out + done, len - done,
                          static_cast<off_t>(offset + done));
      if (n < 0 && errno == EINTR) continue;
      if (n <= 0) break;
      done += static_cast<size_t>(n);
    }
    if (done < len) std::memset(out + done, 0, len - done);
    return done == len;
  }

 private:
  int fd_;
  uint64_t size_;
};

class MemSource final : public ByteSource {
 public:
  explicit MemSource(std::vector<uint8_t> data) : data_(std::move(data)) {}
  uint64_t size() const override { return data_.size(); }
  bool ReadAt(uint64_t offset, size_t len, uint8_t* out) const override {
    size_t avail = 0;
    if (offset < data_.size()) {
      avail = std::min<uint64_t>(len, data_.size() - offset);
      if (avail > 0) std::memcpy(out, data_.data() + offset, avail);
    }
    if (avail < len) std::memset(out + avail, 0, len - avail);
    return avail == len;
  }

 private:
  std::vector<uint8_t> data_;
};

bool HasMagic(const ByteSource& s, const uint8_t* magic, size_t n) {
  if (s.size() < n) return false;
  uint8_t buf[16] = {};
  if (!s.ReadAt(0, n, buf)) return false;
  return std::memcmp(buf, magic, n) == 0;
}

constexpr uint8_t kKcapMagic[4] = {'K', 'C', 'A', 'P'};
constexpr uint8_t kLacMagic[4] = {'L', 'A', 'C', 0};
constexpr uint8_t kAsfMagic[8] = {0x30, 0x26, 0xB2, 0x75,
                                  0x8E, 0x66, 0xCF, 0x11};

bool EndsWith(std::string_view s, std::string_view suffix) {
  return s.size() >= suffix.size() &&
         s.substr(s.size() - suffix.size()) == suffix;
}

std::string JoinPath(const std::string& a, std::string_view b) {
  if (a.empty()) return std::string(b);
  if (a.back() == '/') return a + std::string(b);
  return a + "/" + std::string(b);
}

}  // namespace

std::string AsciiLower(std::string_view s) {
  std::string out(s);
  for (char& c : out) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return out;
}

std::unique_ptr<ByteSource> OpenFileSource(const std::string& path) {
  int fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
  if (fd < 0) return nullptr;
  struct stat st;
  if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
    ::close(fd);
    return nullptr;
  }
  return std::make_unique<FileSource>(fd, static_cast<uint64_t>(st.st_size));
}

std::unique_ptr<ByteSource> MemorySource(std::vector<uint8_t> data) {
  return std::make_unique<MemSource>(std::move(data));
}

std::vector<uint8_t> LzssDecompress(const uint8_t* src, size_t src_len,
                                    size_t usize) {
  constexpr size_t kRingSize = 0x1000;
  constexpr size_t kRingMask = kRingSize - 1;
  std::vector<uint8_t> out(usize, 0);
  uint8_t ring[kRingSize] = {};
  size_t r = 0xFEE;
  size_t o = 0;
  size_t i = 0;
  while (i < src_len && o < usize) {
    unsigned flags = src[i++];
    for (int bit = 0; bit < 8 && o < usize; ++bit, flags >>= 1) {
      if (flags & 1u) {
        if (i >= src_len) return out;
        uint8_t c = src[i++];
        out[o++] = c;
        ring[r] = c;
        r = (r + 1) & kRingMask;
      } else {
        if (i + 1 >= src_len) return out;
        unsigned lo = src[i];
        unsigned hi = src[i + 1];
        i += 2;
        size_t pos = lo | ((hi & 0xF0u) << 4);
        unsigned len = (hi & 0x0Fu) + 3;
        for (unsigned k = 0; k < len && o < usize; ++k) {
          uint8_t c = ring[pos];
          out[o++] = c;
          ring[r] = c;
          r = (r + 1) & kRingMask;
          pos = (pos + 1) & kRingMask;
        }
      }
    }
  }
  return out;
}

// ----------------------------------------------------------------- KCAP

bool KcapArchive::IsKcap(const ByteSource& source) {
  return HasMagic(source, kKcapMagic, 4);
}

std::unique_ptr<KcapArchive> KcapArchive::Open(
    std::unique_ptr<ByteSource> source, std::string* error) {
  auto fail = [&](const char* msg) -> std::unique_ptr<KcapArchive> {
    if (error) *error = msg;
    return nullptr;
  };
  if (!source) return fail("no source");
  uint8_t head[16];
  if (source->size() < 16 || !source->ReadAt(0, 16, head)) {
    return fail("KCAP: file too short");
  }
  if (std::memcmp(head, kKcapMagic, 4) != 0) return fail("not a KCAP archive");
  uint32_t count = LoadLE32(head + 12);
  if (count > kMaxEntries ||
      16 + static_cast<uint64_t>(count) * kEntrySize > source->size()) {
    return fail("KCAP: bad entry count");
  }
  std::vector<uint8_t> idx(static_cast<size_t>(count) * kEntrySize);
  if (!idx.empty() && !source->ReadAt(16, idx.size(), idx.data())) {
    return fail("KCAP: truncated index");
  }
  std::unique_ptr<KcapArchive> a(new KcapArchive());
  a->entries_.reserve(count);
  for (uint32_t k = 0; k < count; ++k) {
    const uint8_t* p = idx.data() + static_cast<size_t>(k) * kEntrySize;
    KcapEntry e;
    e.flag = LoadLE32(p);
    size_t n = 0;
    while (n < 24 && p[4 + n] != 0) ++n;
    e.name.assign(reinterpret_cast<const char*>(p + 4), n);
    e.file_time = LoadLE64(p + 28);
    e.offset = LoadLE32(p + 36);
    e.size = LoadLE32(p + 40);
    if (e.is_file()) {
      a->by_name_.emplace(AsciiLower(e.name), a->entries_.size());
    }
    a->entries_.push_back(std::move(e));
  }
  a->source_ = std::move(source);
  return a;
}

std::vector<const KcapEntry*> KcapArchive::files() const {
  std::vector<const KcapEntry*> out;
  for (const auto& e : entries_) {
    if (e.is_file()) out.push_back(&e);
  }
  return out;
}

const KcapEntry* KcapArchive::Find(std::string_view name) const {
  auto it = by_name_.find(AsciiLower(name));
  return it == by_name_.end() ? nullptr : &entries_[it->second];
}

bool KcapArchive::Read(const KcapEntry& entry,
                       std::vector<uint8_t>* out) const {
  out->clear();
  if (static_cast<uint64_t>(entry.offset) + entry.size > source_->size()) {
    return false;
  }
  std::vector<uint8_t> raw(entry.size);
  if (entry.size > 0 &&
      !source_->ReadAt(entry.offset, entry.size, raw.data())) {
    return false;
  }
  if (!entry.is_compressed()) {
    *out = std::move(raw);
    return true;
  }
  if (raw.size() < 8) return false;
  uint32_t usize = LoadLE32(raw.data() + 4);  // csize (bytes 0..3) ignored
  if (usize > kMaxUnpacked) return false;
  *out = LzssDecompress(raw.data() + 8, raw.size() - 8, usize);
  return true;
}

bool KcapArchive::ReadByName(std::string_view name,
                             std::vector<uint8_t>* out) const {
  const KcapEntry* e = Find(name);
  return e != nullptr && Read(*e, out);
}

// ----------------------------------------------------------------- LAC

bool LacArchive::IsLac(const ByteSource& source) {
  return HasMagic(source, kLacMagic, 4);
}

std::unique_ptr<LacArchive> LacArchive::Open(std::unique_ptr<ByteSource> source,
                                             std::string* error) {
  auto fail = [&](const char* msg) -> std::unique_ptr<LacArchive> {
    if (error) *error = msg;
    return nullptr;
  };
  if (!source) return fail("no source");
  uint8_t head[8];
  if (source->size() < 8 || !source->ReadAt(0, 8, head)) {
    return fail("LAC: file too short");
  }
  if (std::memcmp(head, kLacMagic, 4) != 0) return fail("not a LAC archive");
  uint32_t count = LoadLE32(head + 4);
  if (count > KcapArchive::kMaxEntries ||
      8 + static_cast<uint64_t>(count) * kEntrySize > source->size()) {
    return fail("LAC: bad entry count");
  }
  std::vector<uint8_t> idx(static_cast<size_t>(count) * kEntrySize);
  if (!idx.empty() && !source->ReadAt(8, idx.size(), idx.data())) {
    return fail("LAC: truncated index");
  }
  std::unique_ptr<LacArchive> a(new LacArchive());
  a->entries_.reserve(count);
  for (uint32_t k = 0; k < count; ++k) {
    const uint8_t* p = idx.data() + static_cast<size_t>(k) * kEntrySize;
    LacEntry e;
    size_t n = 0;
    while (n < 32 && p[n] != 0) ++n;
    e.name.resize(n);
    for (size_t j = 0; j < n; ++j) {
      e.name[j] = static_cast<char>(p[j] ^ 0xFF);
    }
    e.size = LoadLE32(p + 32);
    e.offset = LoadLE32(p + 36);
    a->by_name_.emplace(AsciiLower(e.name), a->entries_.size());
    a->entries_.push_back(std::move(e));
  }
  a->source_ = std::move(source);
  return a;
}

const LacEntry* LacArchive::Find(std::string_view name) const {
  auto it = by_name_.find(AsciiLower(name));
  return it == by_name_.end() ? nullptr : &entries_[it->second];
}

bool LacArchive::Read(const LacEntry& entry, std::vector<uint8_t>* out) const {
  out->clear();
  if (entry.offset + entry.size > source_->size()) return false;
  out->resize(entry.size);
  return entry.size == 0 ||
         source_->ReadAt(entry.offset, entry.size, out->data());
}

// ----------------------------------------------------------------- Assets

const char* PakKindName(PakKind kind) {
  switch (kind) {
    case PakKind::kKcap:
      return "KCAP";
    case PakKind::kLac:
      return "LAC";
    case PakKind::kAsf:
      return "ASF";
    case PakKind::kUnknown:
      break;
  }
  return "?";
}

std::map<std::string, std::string> ListDirectory(const std::string& dir) {
  std::map<std::string, std::string> out;
  DIR* d = ::opendir(dir.c_str());
  if (d == nullptr) return out;
  while (struct dirent* ent = ::readdir(d)) {
    std::string name = ent->d_name;
    if (name == "." || name == "..") continue;
    out.emplace(AsciiLower(name), JoinPath(dir, name));
  }
  ::closedir(d);
  return out;
}

bool IsDirectory(const std::string& path) {
  struct stat st;
  return ::stat(path.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
}

bool ReadWholeFile(const std::string& path, std::vector<uint8_t>* out) {
  auto src = OpenFileSource(path);
  if (!src) return false;
  if (src->size() > (1ull << 31)) return false;
  out->resize(static_cast<size_t>(src->size()));
  return out->empty() || src->ReadAt(0, out->size(), out->data());
}

Assets::Assets(std::string root) : root_(std::move(root)) {
  root_listing_ = ListDirectory(root_);
  auto it = root_listing_.find("ic");
  if (it != root_listing_.end() && IsDirectory(it->second)) {
    ic_listing_ = ListDirectory(it->second);
  }
}

Assets::~Assets() = default;

std::string Assets::File(std::string_view name) const {
  auto it = root_listing_.find(AsciiLower(name));
  return it == root_listing_.end() ? std::string() : it->second;
}

std::string Assets::IcFile(std::string_view name) const {
  auto it = ic_listing_.find(AsciiLower(name));
  return it == ic_listing_.end() ? std::string() : it->second;
}

bool Assets::HasDirectory(std::string_view name) const {
  std::string p = File(name);
  return !p.empty() && IsDirectory(p);
}

bool Assets::has_jp_script() const {
  return Kcap("script") != nullptr || Kcap("script", true) != nullptr;
}

bool Assets::has_cn_script() const {
  return Kcap("ck-gal") != nullptr || Kcap("ck-gal", true) != nullptr;
}

bool Assets::valid() const { return has_jp_script() || has_cn_script(); }

std::vector<PakInfo> Assets::Preflight() const {
  std::vector<PakInfo> out;
  auto scan = [&](const std::map<std::string, std::string>& listing, bool ic) {
    for (const auto& [lower, path] : listing) {
      if (!EndsWith(lower, ".pak")) continue;
      auto src = OpenFileSource(path);
      if (!src) continue;
      PakInfo info;
      info.file_name = path.substr(path.find_last_of('/') + 1);
      info.path = path;
      info.in_ic = ic;
      info.bytes = src->size();
      std::string stem = lower.substr(0, lower.size() - 4);
      if (KcapArchive::IsKcap(*src)) {
        info.kind = PakKind::kKcap;
        const KcapArchive* a = Kcap(stem, ic);
        info.entries = a ? static_cast<int>(a->files().size()) : 0;
      } else if (LacArchive::IsLac(*src)) {
        info.kind = PakKind::kLac;
        const LacArchive* a = Lac(stem, ic);
        info.entries = a ? static_cast<int>(a->entries().size()) : 0;
      } else if (HasMagic(*src, kAsfMagic, 8)) {
        info.kind = PakKind::kAsf;
      }
      out.push_back(std::move(info));
    }
  };
  scan(root_listing_, false);
  scan(ic_listing_, true);
  return out;
}

const KcapArchive* Assets::Kcap(std::string_view stem, bool ic) const {
  std::string key = (ic ? "ic/" : "") + AsciiLower(stem);
  std::lock_guard<std::mutex> lock(mu_);
  auto it = kcap_cache_.find(key);
  if (it != kcap_cache_.end()) return it->second.get();
  std::string file_name = std::string(stem) + ".pak";
  std::string path = ic ? IcFile(file_name) : File(file_name);
  std::unique_ptr<KcapArchive> a;
  if (!path.empty()) {
    auto src = OpenFileSource(path);
    if (src && KcapArchive::IsKcap(*src)) {
      a = KcapArchive::Open(std::move(src), nullptr);
    }
  }
  const KcapArchive* raw = a.get();
  kcap_cache_.emplace(key, std::move(a));
  return raw;
}

const LacArchive* Assets::Lac(std::string_view stem, bool ic) const {
  std::string key = (ic ? "ic/" : "") + AsciiLower(stem);
  std::lock_guard<std::mutex> lock(mu_);
  auto it = lac_cache_.find(key);
  if (it != lac_cache_.end()) return it->second.get();
  std::string file_name = std::string(stem) + ".pak";
  std::string path = ic ? IcFile(file_name) : File(file_name);
  std::unique_ptr<LacArchive> a;
  if (!path.empty()) {
    auto src = OpenFileSource(path);
    if (src && LacArchive::IsLac(*src)) {
      a = LacArchive::Open(std::move(src), nullptr);
    }
  }
  const LacArchive* raw = a.get();
  lac_cache_.emplace(key, std::move(a));
  return raw;
}

std::map<std::string, std::string> Assets::LooseDir(
    std::string_view dir) const {
  std::string key = AsciiLower(dir);
  {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = loose_.find(key);
    if (it != loose_.end()) return it->second;
  }
  std::map<std::string, std::string> listing;
  auto it = root_listing_.find(key);
  if (it != root_listing_.end() && IsDirectory(it->second)) {
    listing = ListDirectory(it->second);
  }
  std::lock_guard<std::mutex> lock(mu_);
  loose_[key] = listing;
  return listing;
}

bool Assets::Read(std::string_view dir, std::string_view name,
                  std::vector<uint8_t>* out) const {
  auto loose = LooseDir(dir);
  auto it = loose.find(AsciiLower(name));
  if (it != loose.end() && ReadWholeFile(it->second, out)) return true;
  for (const KcapArchive* a : {Kcap("patch"), Kcap(dir), Kcap(dir, true)}) {
    if (a == nullptr) continue;
    if (const KcapEntry* e = a->Find(name)) return a->Read(*e, out);
  }
  out->clear();
  return false;
}

bool Assets::Exists(std::string_view dir, std::string_view name) const {
  auto loose = LooseDir(dir);
  if (loose.count(AsciiLower(name))) return true;
  for (const KcapArchive* a : {Kcap("patch"), Kcap(dir), Kcap(dir, true)}) {
    if (a != nullptr && a->Contains(name)) return true;
  }
  return false;
}

std::optional<FileSlice> Assets::Audio(std::string_view group,
                                       std::string_view name) const {
  auto loose = LooseDir(group);
  auto it = loose.find(AsciiLower(name));
  if (it != loose.end()) {
    auto src = OpenFileSource(it->second);
    if (src) return FileSlice{it->second, 0, src->size(), std::string(name)};
  }
  for (bool ic : {false, true}) {
    const LacArchive* a = Lac(group, ic);
    if (a == nullptr) continue;
    if (const LacEntry* e = a->Find(name)) {
      std::string path = ic ? IcFile(std::string(group) + ".pak")
                            : File(std::string(group) + ".pak");
      return FileSlice{path, e->offset, e->size, e->name};
    }
  }
  return std::nullopt;
}

bool Assets::ReadAudio(std::string_view group, std::string_view name,
                       std::vector<uint8_t>* out) const {
  auto loose = LooseDir(group);
  auto it = loose.find(AsciiLower(name));
  if (it != loose.end() && ReadWholeFile(it->second, out)) return true;
  for (bool ic : {false, true}) {
    const LacArchive* a = Lac(group, ic);
    if (a == nullptr) continue;
    if (const LacEntry* e = a->Find(name)) return a->Read(*e, out);
  }
  out->clear();
  return false;
}

std::string Assets::MoviePath(std::string_view stem, int variant) const {
  std::string name = std::string(stem) + std::to_string(variant) + ".pak";
  std::string p = File(name);
  return p.empty() ? IcFile(name) : p;
}

std::string Assets::ConvertedMoviePath(std::string_view stem) const {
  for (const char* ext : {".mp4", ".m4v", ".mov"}) {
    for (const std::string& name :
         {std::string(stem) + ext, std::string(stem) + "0" + ext}) {
      std::string p = File(name);
      if (p.empty()) p = IcFile(name);
      if (p.empty()) {
        auto movies = LooseDir("movie");
        auto it = movies.find(AsciiLower(name));
        if (it != movies.end()) p = it->second;
      }
      if (!p.empty()) return p;
    }
  }
  return std::string();
}

}  // namespace wa2
