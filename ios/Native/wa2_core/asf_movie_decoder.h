// Copyright 2026 Google LLC
//
// FFmpeg-backed decoder for raw MS-ASF movie containers (`mv*0.pak`: WMV3/VC-1
// video + WMAv2 audio). Public header stays free of FFmpeg headers via Pimpl.
//
// Threading model: `NextVideoFrameRgba` (video thread) and `ReadAudioStereoS16`
// (audio thread) may execute concurrently; each guards its own codec/converter
// state with `v_mu_` / `a_mu_` and shares the demuxer/packet FIFOs under
// `demux_mu_`. `Close()` may be called safely at any time.

#ifndef WA2PORT_CORE_ASF_MOVIE_DECODER_H_
#define WA2PORT_CORE_ASF_MOVIE_DECODER_H_

#include <cstdint>
#include <memory>
#include <string>

namespace wa2 {

class AsfMovieDecoder {
 public:
  // Opens `path` and initializes video (and optional audio) decoders.
  // Returns nullptr when the file cannot be opened or has no decodable video.
  static std::unique_ptr<AsfMovieDecoder> Open(const std::string& path);

  ~AsfMovieDecoder();
  AsfMovieDecoder(const AsfMovieDecoder&) = delete;
  AsfMovieDecoder& operator=(const AsfMovieDecoder&) = delete;

  int width() const;
  int height() const;
  double display_aspect() const;
  int64_t duration_ms() const;
  int sample_rate() const;
  bool has_audio() const;

  // Decodes video frames until a frame has `pts + frame_ms > drop_before_ms`,
  // discarding non-reference frames when lagging behind. Converts the frame to
  // top-down RGBA8888 into `rgba_out` (`dst_w * dst_h * 4` bytes) using
  // `SWS_FAST_BILINEAR`. Returns `pts_ms >= 0` on success, `-1` on EOF/closed,
  // or `-2` on invalid output parameters / scaler failure.
  int64_t NextVideoFrameRgba(uint8_t* rgba_out, int dst_w, int dst_h,
                             int64_t drop_before_ms);

  // Resamples decoded audio into interleaved stereo signed 16-bit PCM at
  // `sample_rate()`. Returns the number of `int16_t` samples written (> 0,
  // always even), or `-1` on EOF/no audio/closed.
  int ReadAudioStereoS16(int16_t* pcm_out, int max_shorts);

  // Releases all FFmpeg contexts and packet queues. Thread-safe and idempotent.
  void Close();

 private:
  struct Impl;
  explicit AsfMovieDecoder(std::unique_ptr<Impl> impl);
  std::unique_ptr<Impl> impl_;
};

}  // namespace wa2

#endif  // WA2PORT_CORE_ASF_MOVIE_DECODER_H_
