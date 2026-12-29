// Copyright 2026 Google LLC
//
// Small, bounds-checked codecs used by the offline AI pack: a clean-room
// RFC 1951 DEFLATE / RFC 1950 zlib inflater and FIPS 180-4 SHA-256.

#ifndef WA2PORT_CORE_CODEC_H_
#define WA2PORT_CORE_CODEC_H_

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace wa2 {

// Inflates a raw DEFLATE stream. `expected_size` (if >= 0) bounds the
// output; returns false on malformed data or size mismatch.
bool InflateRaw(const uint8_t* data, size_t size, int64_t expected_size,
                std::vector<uint8_t>* out, std::string* error);
// Inflates a zlib stream (2-byte header, DEFLATE, Adler-32 trailer) as
// produced by java.util.zip.Deflater; `expected_size` must match exactly.
bool InflateZlib(const uint8_t* data, size_t size, size_t expected_size,
                 std::vector<uint8_t>* out, std::string* error);
uint32_t Adler32(const uint8_t* data, size_t size);

// Stored-block zlib encoder (for tests / tooling; no compression).
std::vector<uint8_t> ZlibStore(const uint8_t* data, size_t size);
// Fixed-Huffman zlib encoder with greedy LZ77 (for tests / tooling).
std::vector<uint8_t> ZlibCompressFixed(const uint8_t* data, size_t size);

class Sha256 {
 public:
  Sha256();
  void Update(const uint8_t* data, size_t size);
  void Update(std::string_view s) {
    Update(reinterpret_cast<const uint8_t*>(s.data()), s.size());
  }
  std::array<uint8_t, 32> Final();
  static std::array<uint8_t, 32> Hash(std::string_view s);
  static std::string Hex(const std::array<uint8_t, 32>& d);

 private:
  void Block(const uint8_t* p);
  uint32_t h_[8];
  uint8_t buf_[64];
  size_t buf_len_ = 0;
  uint64_t total_ = 0;
};

}  // namespace wa2

#endif  // WA2PORT_CORE_CODEC_H_
