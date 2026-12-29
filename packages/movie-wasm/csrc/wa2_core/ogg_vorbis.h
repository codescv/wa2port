// Copyright 2026 Google LLC
//
// Clean-room, portable, dependency-free decoders for the audio formats used by
// the WHITE ALBUM 2 resources:
//   * Ogg container + Vorbis I audio (BGM / VOICE / some SE).
//   * RIFF WAVE (PCM 8/16/24/32-bit integer, IEEE float 32/64).
//
// Everything decodes to interleaved signed 16-bit PCM. The decoders are
// written to be memory-safe on arbitrary (malformed / truncated / hostile)
// input: every read is bounds-checked, allocations derived from header fields
// are capped, and no exceptions are thrown.
//
// Example (streaming, for looping BGM):
//
//   wa2::OggVorbisDecoder dec;
//   std::string error;
//   if (!dec.Open(data, size, &error)) { ... }
//   int16_t buf[4096 * 2];
//   for (;;) {
//     int n = dec.Decode(buf, 4096);   // n frames of dec.channels() samples.
//     if (n == 0) dec.Rewind();         // loop
//     if (n < 0) { ... corrupt packet; calling Decode again resumes ... }
//   }
//
// Example (one shot):
//
//   wa2::PcmBuffer pcm;
//   if (!wa2::DecodeAudio(data, size, &pcm, &error)) { ... }

#ifndef WA2PORT_CORE_OGG_VORBIS_H_
#define WA2PORT_CORE_OGG_VORBIS_H_

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace wa2 {

// Decoded audio: interleaved signed 16-bit samples.
struct PcmBuffer {
  int sample_rate = 0;
  int channels = 0;
  std::vector<int16_t> samples;  // Interleaved, size() == frames() * channels.

  int64_t frames() const {
    return channels > 0 ? static_cast<int64_t>(samples.size()) / channels : 0;
  }
};

// Streaming decoder for an in-memory Ogg Vorbis I stream. Only the first
// logical bitstream (the first BOS page's serial number) is decoded; chained
// streams after its EOS page are ignored.
//
// Output length follows the libvorbis / FFmpeg conventions: the first audio
// packet yields no samples, each following packet yields
// prev_blocksize/4 + cur_blocksize/4 frames, and the end of the final (EOS)
// page is trimmed to its granule position.
//
// Not thread-safe; one instance per stream. Not copyable, movable.
class OggVorbisDecoder {
 public:
  OggVorbisDecoder();
  ~OggVorbisDecoder();
  OggVorbisDecoder(OggVorbisDecoder&&) noexcept;
  OggVorbisDecoder& operator=(OggVorbisDecoder&&) noexcept;
  OggVorbisDecoder(const OggVorbisDecoder&) = delete;
  OggVorbisDecoder& operator=(const OggVorbisDecoder&) = delete;

  // Whether Ogg page CRCs are verified (default: true). Pages with a bad CRC
  // are dropped (and the stream resynchronizes on the next page). Must be
  // called before Open() to take effect. Mostly useful for fuzzing.
  void set_verify_crc(bool verify);

  // Parses the 3 Vorbis headers from an in-memory Ogg stream (data must
  // outlive the decoder). Returns false and fills *error (if non-null) on
  // failure. May be called again to open another stream.
  bool Open(const uint8_t* data, size_t size, std::string* error);

  int sample_rate() const;
  int channels() const;

  // Total frames, from the last page granule position; -1 if unknown.
  int64_t total_frames() const;

  // Decodes up to max_frames interleaved int16 frames into `out` (which must
  // hold max_frames * channels() samples). Returns frames written, 0 at end of
  // stream, -1 on corrupt data (an undecodable audio packet; the packet is
  // skipped, so calling Decode() again resumes with the next one).
  int Decode(int16_t* out, int max_frames);

  // Restarts from the first audio packet (for BGM loops). Returns false if no
  // stream is open.
  bool Rewind();

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

// Decodes a whole in-memory Ogg Vorbis stream. Fails on any corrupt audio
// packet (use OggVorbisDecoder directly to tolerate/skip them).
bool DecodeOggVorbis(const uint8_t* data, size_t size, PcmBuffer* out,
                     std::string* error);

// RIFF WAVE: PCM 8/16/24/32-bit and IEEE float 32/64 (also
// WAVE_FORMAT_EXTENSIBLE wrapping those), any channel count -> int16
// interleaved.
bool DecodeWav(const uint8_t* data, size_t size, PcmBuffer* out,
               std::string* error);

// Sniffs "OggS" vs "RIFF" and dispatches.
bool DecodeAudio(const uint8_t* data, size_t size, PcmBuffer* out,
                 std::string* error);

}  // namespace wa2

#endif  // WA2PORT_CORE_OGG_VORBIS_H_
