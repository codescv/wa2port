// Copyright 2026 Google LLC
//
// Lightweight MS-ASF (.pak movie) header parser for White Album 2 movies.
// Extracts container duration, video stream dimensions + FourCC (WMV3/WVC1),
// and audio stream codec (WMAv2 0x0161) + sample rate + channels without
// linking FFmpeg or reading past the ASF Header Object.

#ifndef WA2PORT_CORE_ASF_PROBE_H_
#define WA2PORT_CORE_ASF_PROBE_H_

#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>

#include "wa2_core/archive.h"

namespace wa2 {

// GUID constants (little-endian byte order as stored in MS-ASF files).
inline constexpr uint8_t kAsfHeaderGuid[16] = {
    0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11,
    0xA6, 0xD9, 0x00, 0xAA, 0x00, 0x62, 0xCE, 0x6C};
inline constexpr uint8_t kAsfFilePropertiesGuid[16] = {
    0xA1, 0xDC, 0xAB, 0x8C, 0x47, 0xA9, 0xCF, 0x11,
    0x8E, 0xE4, 0x00, 0xC0, 0x0C, 0x20, 0x53, 0x65};
inline constexpr uint8_t kAsfStreamPropertiesGuid[16] = {
    0x91, 0x07, 0xDC, 0xB7, 0xB7, 0xA9, 0xCF, 0x11,
    0x8E, 0xE6, 0x00, 0xC0, 0x0C, 0x20, 0x53, 0x65};
inline constexpr uint8_t kAsfHeaderExtensionGuid[16] = {
    0xB5, 0x03, 0xBF, 0x5F, 0x2E, 0xA9, 0xCF, 0x11,
    0x8E, 0xE3, 0x00, 0xC0, 0x0C, 0x20, 0x53, 0x65};
inline constexpr uint8_t kAsfExtendedStreamPropertiesGuid[16] = {
    0xCB, 0xA5, 0xE6, 0x14, 0x72, 0xC6, 0x32, 0x43,
    0x83, 0x99, 0xA9, 0x69, 0x52, 0x06, 0x5B, 0x5A};
inline constexpr uint8_t kAsfVideoMediaGuid[16] = {
    0xC0, 0xEF, 0x19, 0xBC, 0x4D, 0x5B, 0xCF, 0x11,
    0xA8, 0xFD, 0x00, 0x80, 0x5F, 0x5C, 0x44, 0x2B};
inline constexpr uint8_t kAsfAudioMediaGuid[16] = {
    0x40, 0x9E, 0x69, 0xF8, 0x4D, 0x5B, 0xCF, 0x11,
    0xA8, 0xFD, 0x00, 0x80, 0x5F, 0x5C, 0x44, 0x2B};

struct AsfMovieInfo {
  bool exists = false;
  bool valid = false;
  int width = 0;
  int height = 0;
  int64_t duration_ms = 0;
  std::string video_codec;
  std::string audio_codec;
  int sample_rate = 0;
  int channels = 0;
  std::string pak_path;

  explicit operator bool() const { return exists || valid; }
  // Human-readable summary, e.g. "1280×720 · WMV3 + WMAv2 · 1:48".
  std::string Summary() const;
};

// Parses an in-memory ASF header buffer.
AsfMovieInfo ProbeAsfMovie(std::span<const uint8_t> bytes);
AsfMovieInfo ProbeAsfMovie(const uint8_t* data, size_t size);

// Reads and parses only the ASF Header Object from a positional ByteSource or
// file path.
AsfMovieInfo ProbeAsfMovie(const ByteSource& source);
AsfMovieInfo ProbeAsfMovieFile(const std::string& path);
AsfMovieInfo ProbeAsfMovie(const std::string& path);

// Searches `assets` (root, IC/, movies/, movie/) for `<stem>0.pak`,
// `<stem>.pak`, or `<stem>1.pak` and probes the first match.
AsfMovieInfo ProbeAsfMovieInAssets(const Assets& assets, std::string_view stem);

}  // namespace wa2

#endif  // WA2PORT_CORE_ASF_PROBE_H_
