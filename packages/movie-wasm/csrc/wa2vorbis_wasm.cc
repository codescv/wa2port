// Streaming Ogg Vorbis WASM wrapper over the clean-room wa2::OggVorbisDecoder
// (zero FFmpeg headers or linkage). Exposes Open / Decode / Rewind / Close.

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define WA2_EXPORT extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define WA2_EXPORT extern "C"
#endif

#include "wa2_core/ogg_vorbis.h"

namespace {

struct VorbisStream {
  wa2::OggVorbisDecoder decoder;
  std::vector<int16_t> scratch;
};

char g_last_error[256] = {0};

void SetLastError(const std::string& msg) {
  size_t n = msg.size();
  if (n >= sizeof(g_last_error)) n = sizeof(g_last_error) - 1;
  std::memcpy(g_last_error, msg.data(), n);
  g_last_error[n] = '\0';
}

}  // namespace

// Opens an in-memory Ogg Vorbis stream. Caller retains ownership of `data` and
// must keep it alive (and unmoved in WASM linear memory) until vorbis_close().
// Returns an opaque handle, or nullptr on failure (see vorbis_last_error()).
WA2_EXPORT void* vorbis_open(const uint8_t* data, int size) {
  g_last_error[0] = '\0';
  if (data == nullptr || size <= 0) {
    SetLastError("empty input");
    return nullptr;
  }
  auto* stream = new VorbisStream();
  std::string err;
  if (!stream->decoder.Open(data, static_cast<size_t>(size), &err)) {
    SetLastError(err.empty() ? "failed to open Ogg Vorbis stream" : err);
    delete stream;
    return nullptr;
  }
  return stream;
}

WA2_EXPORT int vorbis_sample_rate(const void* handle) {
  if (!handle) return 0;
  return static_cast<const VorbisStream*>(handle)->decoder.sample_rate();
}

WA2_EXPORT int vorbis_channels(const void* handle) {
  if (!handle) return 0;
  return static_cast<const VorbisStream*>(handle)->decoder.channels();
}

WA2_EXPORT double vorbis_total_frames(const void* handle) {
  if (!handle) return -1.0;
  return static_cast<double>(
      static_cast<const VorbisStream*>(handle)->decoder.total_frames());
}

// Decodes up to max_frames interleaved int16 frames.
// Returns frames written (> 0), 0 at EOF, or -1 on corrupt packet.
WA2_EXPORT int vorbis_decode_s16(void* handle, int16_t* out, int max_frames) {
  if (!handle || !out || max_frames <= 0) return -1;
  return static_cast<VorbisStream*>(handle)->decoder.Decode(out, max_frames);
}

// Decodes up to max_frames interleaved float32 frames in [-1.0, 1.0].
// Returns frames written (> 0), 0 at EOF, or -1 on corrupt packet.
WA2_EXPORT int vorbis_decode_f32(void* handle, float* out, int max_frames) {
  if (!handle || !out || max_frames <= 0) return -1;
  auto* stream = static_cast<VorbisStream*>(handle);
  const int ch = stream->decoder.channels();
  if (ch <= 0) return -1;
  const size_t need = static_cast<size_t>(max_frames) * static_cast<size_t>(ch);
  if (stream->scratch.size() < need) {
    stream->scratch.resize(need);
  }
  const int frames = stream->decoder.Decode(stream->scratch.data(), max_frames);
  if (frames <= 0) return frames;
  const size_t samples = static_cast<size_t>(frames) * static_cast<size_t>(ch);
  constexpr float kScale = 1.0f / 32768.0f;
  for (size_t i = 0; i < samples; ++i) {
    out[i] = static_cast<float>(stream->scratch[i]) * kScale;
  }
  return frames;
}

// Restarts decoding from the first audio packet (for seamless BGM loops).
// Returns 1 on success, 0 on failure.
WA2_EXPORT int vorbis_rewind(void* handle) {
  if (!handle) return 0;
  return static_cast<VorbisStream*>(handle)->decoder.Rewind() ? 1 : 0;
}

WA2_EXPORT void vorbis_close(void* handle) {
  delete static_cast<VorbisStream*>(handle);
}

WA2_EXPORT const char* vorbis_last_error(void) { return g_last_error; }
