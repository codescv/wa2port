// Copyright 2026 Google LLC

#include "wa2_core/asf_probe.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <vector>

#include "wa2_core/bytes.h"

namespace wa2 {
namespace {

bool HasGuid(const uint8_t* p, const uint8_t guid[16]) {
  return std::memcmp(p, guid, 16) == 0;
}

std::string AudioCodecName(uint16_t format_tag) {
  switch (format_tag) {
    case 0x0160:
      return "WMAv1";
    case 0x0161:
      return "WMAv2";
    case 0x0162:
      return "WMA9Pro";
    case 0x0163:
      return "WMA9Lossless";
    case 0x0001:
    case 0x0003:
      return "PCM";
    case 0x0055:
      return "MP3";
    case 0x00FF:
    case 0x1600:
    case 0xA106:
      return "AAC";
    default: {
      if (format_tag == 0) return "";
      char buf[16];
      std::snprintf(buf, sizeof(buf), "0x%04X",
                    static_cast<unsigned>(format_tag));
      return buf;
    }
  }
}

void ParseStreamProperties(std::span<const uint8_t> obj, AsfMovieInfo* out) {
  // Object header (24) + Stream Type (16) + Error Correction Type (16) +
  // Time Offset (8) + Type-Specific Data Length (4) +
  // Error Correction Data Length (4) + Flags (2) + Reserved (4) = 78 bytes.
  if (obj.size() < 78) return;
  const uint8_t* stream_type = obj.data() + 24;
  uint32_t ts_len = LoadLE32(obj.data() + 64);
  size_t avail = obj.size() - 78;
  size_t actual_ts_len = ts_len > 0 ? std::min<size_t>(ts_len, avail) : avail;
  std::span<const uint8_t> ts = obj.subspan(78, actual_ts_len);

  if (HasGuid(stream_type, kAsfVideoMediaGuid)) {
    // Video media type-specific data:
    // Encoded Image Width (4), Encoded Image Height (4), Reserved Flags (1),
    // Format Data Size (2), Format Data (BITMAPINFOHEADER, 40 bytes).
    if (ts.size() >= 8) {
      uint32_t ew = LoadLE32(ts.data());
      uint32_t eh = LoadLE32(ts.data() + 4);
      if (ew > 0) out->width = static_cast<int>(ew);
      if (eh > 0) out->height = static_cast<int>(eh);
    }
    if (ts.size() >= 31) {
      int32_t bi_w = LoadLE32s(ts.data() + 15);
      int32_t bi_h = LoadLE32s(ts.data() + 19);
      if (bi_w > 0) out->width = static_cast<int>(bi_w);
      int32_t abs_h = bi_h < 0 ? -bi_h : bi_h;
      if (abs_h > 0) out->height = static_cast<int>(abs_h);

      std::string fourcc;
      for (int i = 0; i < 4; ++i) {
        uint8_t c = ts[27 + i];
        if (c >= 0x20 && c <= 0x7E) {
          fourcc.push_back(static_cast<char>(c));
        }
      }
      while (!fourcc.empty() && fourcc.back() == ' ') fourcc.pop_back();
      if (!fourcc.empty()) out->video_codec = std::move(fourcc);
    }
  } else if (HasGuid(stream_type, kAsfAudioMediaGuid)) {
    // Audio media type-specific data (WAVEFORMATEX):
    // wFormatTag (2), nChannels (2), nSamplesPerSec (4), ...
    if (ts.size() >= 8) {
      uint16_t format_tag = LoadLE16(ts.data());
      uint16_t channels = LoadLE16(ts.data() + 2);
      uint32_t sample_rate = LoadLE32(ts.data() + 4);
      out->audio_codec = AudioCodecName(format_tag);
      out->channels = static_cast<int>(channels);
      out->sample_rate = static_cast<int>(sample_rate);
    }
  }
}

void ParseExtendedStreamProperties(std::span<const uint8_t> obj,
                                   AsfMovieInfo* out) {
  // Object header (24) + fixed fields (64) = 88 bytes minimum.
  if (obj.size() < 88) return;
  uint64_t start_time = LoadLE64(obj.data() + 24);
  uint64_t end_time = LoadLE64(obj.data() + 32);
  if (out->duration_ms <= 0 && end_time > start_time) {
    out->duration_ms = static_cast<int64_t>(end_time - start_time);
  }
  uint16_t name_count = LoadLE16(obj.data() + 84);
  uint16_t ext_count = LoadLE16(obj.data() + 86);
  size_t pos = 88;
  for (uint16_t i = 0; i < name_count; ++i) {
    if (pos + 4 > obj.size()) {
      pos = obj.size();
      break;
    }
    uint16_t name_len = LoadLE16(obj.data() + pos + 2);
    if (pos + 4 + name_len > obj.size()) {
      pos = obj.size();
      break;
    }
    pos += 4 + name_len;
  }
  for (uint16_t i = 0; i < ext_count; ++i) {
    if (pos + 22 > obj.size()) {
      pos = obj.size();
      break;
    }
    uint32_t info_len = LoadLE32(obj.data() + pos + 18);
    if (pos + 22 + info_len > obj.size()) {
      pos = obj.size();
      break;
    }
    pos += 22 + info_len;
  }
  if (pos + 24 <= obj.size() &&
      HasGuid(obj.data() + pos, kAsfStreamPropertiesGuid)) {
    uint64_t sub_size = LoadLE64(obj.data() + pos + 16);
    size_t rem = obj.size() - pos;
    size_t sub_len = sub_size >= 24 ? std::min<uint64_t>(sub_size, rem) : rem;
    ParseStreamProperties(obj.subspan(pos, sub_len), out);
  }
}

void ScanObjects(std::span<const uint8_t> buf, AsfMovieInfo* out, int depth) {
  size_t pos = 0;
  while (pos + 24 <= buf.size()) {
    const uint8_t* p = buf.data() + pos;
    uint64_t obj_size = LoadLE64(p + 16);
    if (obj_size < 24) break;
    size_t avail = std::min<uint64_t>(obj_size, buf.size() - pos);
    std::span<const uint8_t> obj = buf.subspan(pos, avail);

    if (HasGuid(p, kAsfFilePropertiesGuid)) {
      // Object header (24) + File ID (16) + File Size (8) + Creation Date (8) +
      // Data Packets Count (8) + Play Duration (8) + Send Duration (8) +
      // Preroll (8) = 88 bytes needed.
      if (obj.size() >= 88) {
        uint64_t play_duration = LoadLE64(obj.data() + 64);
        uint64_t preroll = LoadLE64(obj.data() + 80);
        int64_t play_ms = static_cast<int64_t>(play_duration / 10000ULL);
        int64_t preroll_ms = static_cast<int64_t>(preroll);
        out->duration_ms = play_ms >= preroll_ms
                               ? (play_ms - preroll_ms)
                               : std::max<int64_t>(0, play_ms);
      }
    } else if (HasGuid(p, kAsfStreamPropertiesGuid)) {
      ParseStreamProperties(obj, out);
    } else if (HasGuid(p, kAsfExtendedStreamPropertiesGuid)) {
      ParseExtendedStreamProperties(obj, out);
    } else if (HasGuid(p, kAsfHeaderExtensionGuid)) {
      // Object header (24) + Reserved1 (16) + Reserved2 (2) +
      // Header Extension Data Size (4) = 46 bytes.
      if (depth < 2 && obj.size() >= 46) {
        uint32_t ext_size = LoadLE32(obj.data() + 42);
        size_t ext_avail = obj.size() - 46;
        size_t ext_len =
            ext_size > 0 ? std::min<size_t>(ext_size, ext_avail) : ext_avail;
        ScanObjects(obj.subspan(46, ext_len), out, depth + 1);
      }
    }

    if (obj_size > buf.size() - pos) break;
    pos += static_cast<size_t>(obj_size);
  }
}

}  // namespace

std::string AsfMovieInfo::Summary() const {
  if (!valid && !exists) return "";
  std::string out;
  if (width > 0 && height > 0) {
    out += std::to_string(width) + "×" + std::to_string(height);
  }
  if (!video_codec.empty() || !audio_codec.empty()) {
    if (!out.empty()) out += " · ";
    if (!video_codec.empty() && !audio_codec.empty()) {
      out += video_codec + " + " + audio_codec;
    } else {
      out += !video_codec.empty() ? video_codec : audio_codec;
    }
  }
  if (duration_ms > 0) {
    if (!out.empty()) out += " · ";
    int64_t total_sec = (duration_ms + 500) / 1000;
    int64_t mins = total_sec / 60;
    int64_t secs = total_sec % 60;
    char tbuf[32];
    std::snprintf(tbuf, sizeof(tbuf), "%lld:%02lld",
                  static_cast<long long>(mins), static_cast<long long>(secs));
    out += tbuf;
  }
  return out;
}

AsfMovieInfo ProbeAsfMovie(std::span<const uint8_t> bytes) {
  AsfMovieInfo info;
  // ASF Header Object: GUID (16) + Size (8) + NumObjects (4) + Reserved (2) =
  // 30
  if (bytes.size() < 30 || !HasGuid(bytes.data(), kAsfHeaderGuid)) {
    return info;
  }
  uint64_t header_size = LoadLE64(bytes.data() + 16);
  if (header_size < 30) return info;

  info.exists = true;
  info.valid = true;
  size_t scan_end =
      std::min<uint64_t>(bytes.size(), std::max<uint64_t>(30, header_size));
  ScanObjects(bytes.subspan(30, scan_end - 30), &info, 0);
  return info;
}

AsfMovieInfo ProbeAsfMovie(const uint8_t* data, size_t size) {
  if (data == nullptr || size == 0) return AsfMovieInfo{};
  return ProbeAsfMovie(std::span<const uint8_t>(data, size));
}

AsfMovieInfo ProbeAsfMovie(const ByteSource& source) {
  if (source.size() < 30) return AsfMovieInfo{};
  uint8_t head[30] = {};
  if (!source.ReadAt(0, sizeof(head), head)) return AsfMovieInfo{};
  if (!HasGuid(head, kAsfHeaderGuid)) return AsfMovieInfo{};
  uint64_t header_size = LoadLE64(head + 16);
  if (header_size < 30) return AsfMovieInfo{};
  constexpr uint64_t kMaxHeaderRead = 1024ULL * 1024ULL;
  size_t to_read = static_cast<size_t>(
      std::min<uint64_t>({source.size(), header_size, kMaxHeaderRead}));
  std::vector<uint8_t> buf(to_read);
  if (!source.ReadAt(0, to_read, buf.data())) return AsfMovieInfo{};
  return ProbeAsfMovie(std::span<const uint8_t>(buf));
}

AsfMovieInfo ProbeAsfMovieFile(const std::string& path) {
  if (path.empty()) return AsfMovieInfo{};
  auto src = OpenFileSource(path);
  if (!src) return AsfMovieInfo{};
  AsfMovieInfo info = ProbeAsfMovie(*src);
  if (info.valid) {
    info.pak_path = path;
  }
  return info;
}

AsfMovieInfo ProbeAsfMovie(const std::string& path) {
  return ProbeAsfMovieFile(path);
}

AsfMovieInfo ProbeAsfMovieInAssets(const Assets& assets,
                                   std::string_view stem) {
  std::string base = AsciiLower(stem);
  if (base.size() > 4 && base.substr(base.size() - 4) == ".pak") {
    base.resize(base.size() - 4);
  }
  if (base.empty()) return AsfMovieInfo{};

  std::vector<std::string> candidates = {
      base + "0.pak",
      base + ".pak",
      base + "1.pak",
  };
  for (const std::string& name : candidates) {
    std::string p = assets.File(name);
    if (p.empty()) p = assets.IcFile(name);
    if (p.empty()) {
      auto movies = assets.LooseDir("movies");
      auto it = movies.find(name);
      if (it != movies.end()) p = it->second;
    }
    if (p.empty()) {
      auto movie = assets.LooseDir("movie");
      auto it = movie.find(name);
      if (it != movie.end()) p = it->second;
    }
    if (!p.empty()) {
      AsfMovieInfo info = ProbeAsfMovieFile(p);
      if (info.valid) return info;
    }
  }
  return AsfMovieInfo{};
}

}  // namespace wa2
