// Copyright 2026 Google LLC

#include "wa2_core/asf_movie_decoder.h"

#include <algorithm>
#include <atomic>
#include <cstring>
#include <mutex>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/fifo.h>
#include <libavutil/imgutils.h>
#include <libavutil/log.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>
}

namespace wa2 {
namespace {

constexpr size_t kMaxQueuedPackets = 4096;

void FreePacketQueue(AVFifo** q) {
  if (!q || !*q) return;
  AVPacket* pkt = nullptr;
  while (av_fifo_read(*q, &pkt, 1) >= 0) {
    av_packet_free(&pkt);
  }
  av_fifo_freep2(q);
}

AVCodecContext* OpenCodecDecoder(AVStream* st, int threads) {
  if (!st || !st->codecpar) return nullptr;
  const AVCodec* codec = avcodec_find_decoder(st->codecpar->codec_id);
  if (!codec) return nullptr;
  AVCodecContext* ctx = avcodec_alloc_context3(codec);
  if (!ctx) return nullptr;
  if (avcodec_parameters_to_context(ctx, st->codecpar) < 0) {
    avcodec_free_context(&ctx);
    return nullptr;
  }
  ctx->pkt_timebase = st->time_base;
  ctx->thread_count = std::max(1, threads);
  if (avcodec_open2(ctx, codec, nullptr) < 0) {
    avcodec_free_context(&ctx);
    return nullptr;
  }
  return ctx;
}

}  // namespace

struct AsfMovieDecoder::Impl {
  // Immutable stream metadata populated during Open().
  int width = 0;
  int height = 0;
  double display_aspect = 16.0 / 9.0;
  int64_t duration_ms = -1;
  int out_rate = 0;

  // Synchronization: lock hierarchy is v_mu -> demux_mu and a_mu -> demux_mu.
  // Close() locks all three in order {v_mu, a_mu, demux_mu}.
  std::mutex demux_mu;
  std::mutex v_mu;
  std::mutex a_mu;

  std::atomic<bool> closed{false};
  bool demux_eof = false;
  AVFormatContext* fmt = nullptr;

  // Video state (guarded by v_mu).
  int vidx = -1;
  AVCodecContext* vdec = nullptr;
  AVFifo* vq = nullptr;  // guarded by demux_mu
  AVFrame* vframe = nullptr;
  SwsContext* sws = nullptr;
  AVRational vtb{1, 1000};
  int64_t first_vpts_ms = -1;
  int64_t last_vpts_ms = -1;
  int64_t frame_ms = 33;
  bool vflushed = false;

  // Audio state (guarded by a_mu).
  int aidx = -1;
  AVCodecContext* adec = nullptr;
  AVFifo* aq = nullptr;  // guarded by demux_mu
  AVFrame* aframe = nullptr;
  SwrContext* swr = nullptr;
  int16_t* abuf = nullptr;
  int abuf_cap = 0;  // stereo frames capacity
  int abuf_len = 0;  // int16_t elements currently valid
  int abuf_pos = 0;  // int16_t read cursor
  bool aflushed = false;
  bool adone = false;

  ~Impl() {
    std::scoped_lock lock(v_mu, a_mu, demux_mu);
    ResetLocked();
  }

  void ResetLocked() {
    closed.store(true, std::memory_order_release);
    FreePacketQueue(&vq);
    FreePacketQueue(&aq);
    avcodec_free_context(&vdec);
    avcodec_free_context(&adec);
    av_frame_free(&vframe);
    av_frame_free(&aframe);
    if (sws) {
      sws_freeContext(sws);
      sws = nullptr;
    }
    swr_free(&swr);
    if (abuf) {
      av_free(abuf);
      abuf = nullptr;
    }
    abuf_cap = 0;
    abuf_len = 0;
    abuf_pos = 0;
    first_vpts_ms = -1;
    last_vpts_ms = -1;
    avformat_close_input(&fmt);
  }

  // Reads one packet from `fmt` and appends it to `vq` or `aq`.
  // Caller must hold `demux_mu`. Returns false on EOF / closed / error.
  bool DemuxStepLocked(bool /*want_video*/) {
    if (closed.load(std::memory_order_acquire) || demux_eof || !fmt) {
      return false;
    }
    AVPacket* pkt = av_packet_alloc();
    if (!pkt) return false;
    int r = av_read_frame(fmt, pkt);
    if (r < 0) {
      av_packet_free(&pkt);
      demux_eof = true;
      return false;
    }
    AVFifo* dst = nullptr;
    if (pkt->stream_index == vidx && vdec) {
      dst = vq;
    } else if (pkt->stream_index == aidx && adec) {
      dst = aq;
    }
    if (!dst) {
      av_packet_free(&pkt);
      return true;
    }
    if (av_fifo_can_read(dst) >= kMaxQueuedPackets) {
      AVPacket* old = nullptr;
      if (av_fifo_read(dst, &old, 1) >= 0) {
        av_packet_free(&old);
      }
    }
    if (av_fifo_write(dst, &pkt, 1) < 0) {
      av_packet_free(&pkt);
    }
    return true;
  }

  AVPacket* NextPacket(bool video) {
    std::lock_guard<std::mutex> lock(demux_mu);
    AVPacket* out = nullptr;
    for (;;) {
      if (closed.load(std::memory_order_acquire)) return nullptr;
      AVFifo* q = video ? vq : aq;
      if (q && av_fifo_read(q, &out, 1) >= 0) {
        return out;
      }
      if (demux_eof) return nullptr;
      if (!DemuxStepLocked(video) && demux_eof) {
        // Loop once more to drain any packet queued right before EOF.
        continue;
      }
    }
  }

  // Caller holds `v_mu`. Returns 0 when `vframe` has a decoded frame, -1 at
  // EOF.
  int DecodeVideoLocked() {
    for (;;) {
      if (closed.load(std::memory_order_acquire) || !vdec || !vframe) return -1;
      int r = avcodec_receive_frame(vdec, vframe);
      if (r == 0) return 0;
      if (r != AVERROR(EAGAIN)) return -1;
      if (vflushed) return -1;
      AVPacket* pkt = NextPacket(true);
      if (!pkt) vflushed = true;
      r = avcodec_send_packet(vdec, pkt);
      av_packet_free(&pkt);
      (void)r;
    }
  }

  // Caller holds `v_mu`.
  int64_t FramePtsMsLocked(const AVFrame* f) const {
    int64_t ts = f->best_effort_timestamp;
    if (ts == AV_NOPTS_VALUE) ts = f->pts;
    if (ts == AV_NOPTS_VALUE) {
      return last_vpts_ms < 0 ? 0 : last_vpts_ms + frame_ms;
    }
    int64_t ms = av_rescale_q(ts, vtb, AVRational{1, 1000});
    return ms < 0 ? 0 : ms;
  }

  // Caller holds `a_mu`.
  bool EnsureAbufCapacityLocked(int frames_needed) {
    if (frames_needed <= abuf_cap) return true;
    av_free(abuf);
    abuf_cap = frames_needed + 256;
    abuf = static_cast<int16_t*>(
        av_malloc(static_cast<size_t>(abuf_cap) * 2 * sizeof(int16_t)));
    if (!abuf) {
      abuf_cap = 0;
      return false;
    }
    return true;
  }

  // Caller holds `a_mu`. Returns 0 on success (possibly 0 samples), -1 at EOF.
  int DecodeAudioLocked() {
    for (;;) {
      if (closed.load(std::memory_order_acquire) || !adec || !aframe || !swr) {
        return -1;
      }
      int r = avcodec_receive_frame(adec, aframe);
      if (r == 0) break;
      if (r == AVERROR(EAGAIN) && !aflushed) {
        AVPacket* pkt = NextPacket(false);
        if (!pkt) aflushed = true;
        avcodec_send_packet(adec, pkt);
        av_packet_free(&pkt);
        continue;
      }
      // End of stream: drain buffered samples from swresample once.
      int need = swr_get_out_samples(swr, 0);
      if (need <= 0) return -1;
      if (!EnsureAbufCapacityLocked(need)) return -1;
      auto* out = reinterpret_cast<uint8_t*>(abuf);
      int got = swr_convert(swr, &out, need, nullptr, 0);
      if (got <= 0) return -1;
      abuf_len = got * 2;
      abuf_pos = 0;
      return 0;
    }

    int need = swr_get_out_samples(swr, aframe->nb_samples);
    if (need > 0 && !EnsureAbufCapacityLocked(need)) {
      av_frame_unref(aframe);
      return -1;
    }
    if (abuf_cap <= 0 && !EnsureAbufCapacityLocked(1024)) {
      av_frame_unref(aframe);
      return -1;
    }
    auto* out = reinterpret_cast<uint8_t*>(abuf);
    int got = swr_convert(swr, &out, abuf_cap,
                          const_cast<const uint8_t**>(aframe->extended_data),
                          aframe->nb_samples);
    av_frame_unref(aframe);
    if (got < 0) return -1;
    abuf_len = got * 2;
    abuf_pos = 0;
    return 0;
  }
};

AsfMovieDecoder::AsfMovieDecoder(std::unique_ptr<Impl> impl)
    : impl_(std::move(impl)) {}

AsfMovieDecoder::~AsfMovieDecoder() = default;

std::unique_ptr<AsfMovieDecoder> AsfMovieDecoder::Open(
    const std::string& path) {
  if (path.empty()) return nullptr;

  static std::once_flag log_once;
  std::call_once(log_once, [] { av_log_set_level(AV_LOG_WARNING); });

  auto impl = std::make_unique<Impl>();
  if (avformat_open_input(&impl->fmt, path.c_str(), nullptr, nullptr) < 0) {
    return nullptr;
  }
  impl->fmt->probesize = 256 * 1024;
  impl->fmt->max_analyze_duration = AV_TIME_BASE;
  avformat_find_stream_info(impl->fmt, nullptr);

  impl->vidx =
      av_find_best_stream(impl->fmt, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
  if (impl->vidx >= 0) {
    impl->vdec = OpenCodecDecoder(impl->fmt->streams[impl->vidx], 1);
  }
  if (!impl->vdec) return nullptr;

  AVStream* vs = impl->fmt->streams[impl->vidx];
  impl->width = impl->vdec->width > 0 ? impl->vdec->width : vs->codecpar->width;
  impl->height =
      impl->vdec->height > 0 ? impl->vdec->height : vs->codecpar->height;
  if (impl->width <= 0 || impl->height <= 0) return nullptr;

  AVRational sar = av_guess_sample_aspect_ratio(impl->fmt, vs, nullptr);
  double sar_ratio =
      (sar.num > 0 && sar.den > 0)
          ? static_cast<double>(sar.num) / static_cast<double>(sar.den)
          : 1.0;
  impl->display_aspect = (static_cast<double>(impl->width) * sar_ratio) /
                         static_cast<double>(impl->height);
  impl->duration_ms =
      impl->fmt->duration != AV_NOPTS_VALUE ? impl->fmt->duration / 1000 : -1;
  impl->vtb = vs->time_base;
  AVRational fr = av_guess_frame_rate(impl->fmt, vs, nullptr);
  impl->frame_ms = (fr.num > 0 && fr.den > 0 && fr.num / fr.den < 120)
                       ? static_cast<int64_t>(1000LL * fr.den / fr.num)
                       : 33;

  impl->aidx =
      av_find_best_stream(impl->fmt, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
  if (impl->aidx >= 0) {
    impl->adec = OpenCodecDecoder(impl->fmt->streams[impl->aidx], 1);
  }
  if (impl->adec) {
    AVChannelLayout stereo{};
    av_channel_layout_default(&stereo, 2);

    AVChannelLayout in_layout{};
    if (impl->adec->ch_layout.nb_channels > 0 &&
        impl->adec->ch_layout.order != AV_CHANNEL_ORDER_UNSPEC) {
      av_channel_layout_copy(&in_layout, &impl->adec->ch_layout);
    } else {
      int ch = impl->adec->ch_layout.nb_channels > 0
                   ? impl->adec->ch_layout.nb_channels
                   : 2;
      av_channel_layout_default(&in_layout, ch);
    }

    int rate = impl->adec->sample_rate > 0 ? impl->adec->sample_rate : 48000;
    if (swr_alloc_set_opts2(&impl->swr, &stereo, AV_SAMPLE_FMT_S16, rate,
                            &in_layout, impl->adec->sample_fmt,
                            impl->adec->sample_rate, 0, nullptr) >= 0 &&
        swr_init(impl->swr) >= 0) {
      impl->out_rate = rate;
    } else {
      swr_free(&impl->swr);
      avcodec_free_context(&impl->adec);
      impl->out_rate = 0;
    }
    av_channel_layout_uninit(&in_layout);
    av_channel_layout_uninit(&stereo);
  }
  if (!impl->adec) impl->adone = true;

  impl->vq = av_fifo_alloc2(64, sizeof(AVPacket*), AV_FIFO_FLAG_AUTO_GROW);
  impl->aq = av_fifo_alloc2(64, sizeof(AVPacket*), AV_FIFO_FLAG_AUTO_GROW);
  impl->vframe = av_frame_alloc();
  impl->aframe = av_frame_alloc();
  if (!impl->vq || !impl->aq || !impl->vframe || !impl->aframe) {
    return nullptr;
  }

  return std::unique_ptr<AsfMovieDecoder>(new AsfMovieDecoder(std::move(impl)));
}

int AsfMovieDecoder::width() const { return impl_ ? impl_->width : 0; }
int AsfMovieDecoder::height() const { return impl_ ? impl_->height : 0; }
double AsfMovieDecoder::display_aspect() const {
  return impl_ ? impl_->display_aspect : (16.0 / 9.0);
}
int64_t AsfMovieDecoder::duration_ms() const {
  return impl_ ? impl_->duration_ms : -1;
}
int AsfMovieDecoder::sample_rate() const { return impl_ ? impl_->out_rate : 0; }
bool AsfMovieDecoder::has_audio() const { return impl_ && impl_->out_rate > 0; }

int64_t AsfMovieDecoder::NextVideoFrameRgba(uint8_t* rgba_out, int dst_w,
                                            int dst_h, int64_t drop_before_ms) {
  if (!impl_ || !rgba_out || dst_w <= 0 || dst_h <= 0) return -2;
  if (impl_->closed.load(std::memory_order_acquire)) return -1;
  std::lock_guard<std::mutex> lock(impl_->v_mu);
  if (impl_->closed.load(std::memory_order_acquire) || !impl_->vdec ||
      !impl_->vframe) {
    return -1;
  }

  int64_t pts = -1;
  for (;;) {
    if (impl_->closed.load(std::memory_order_acquire)) {
      if (impl_->vdec) impl_->vdec->skip_frame = AVDISCARD_DEFAULT;
      return -1;
    }
    if (impl_->DecodeVideoLocked() < 0) {
      if (impl_->vdec) impl_->vdec->skip_frame = AVDISCARD_DEFAULT;
      return -1;
    }
    int64_t raw_pts = impl_->FramePtsMsLocked(impl_->vframe);
    if (impl_->first_vpts_ms < 0) impl_->first_vpts_ms = raw_pts;
    pts = std::max<int64_t>(0, raw_pts - impl_->first_vpts_ms);
    impl_->last_vpts_ms = raw_pts;
    if (pts + impl_->frame_ms > drop_before_ms) break;
    impl_->vdec->skip_frame = AVDISCARD_NONREF;
    av_frame_unref(impl_->vframe);
  }
  impl_->vdec->skip_frame = AVDISCARD_DEFAULT;

  AVFrame* f = impl_->vframe;
  impl_->sws = sws_getCachedContext(
      impl_->sws, f->width, f->height, static_cast<AVPixelFormat>(f->format),
      dst_w, dst_h, AV_PIX_FMT_RGBA, SWS_FAST_BILINEAR, nullptr, nullptr,
      nullptr);
  if (!impl_->sws) {
    av_frame_unref(f);
    return -2;
  }

  uint8_t* dst[4] = {rgba_out, nullptr, nullptr, nullptr};
  int dst_linesize[4] = {dst_w * 4, 0, 0, 0};
  int scaled = sws_scale(impl_->sws, f->data, f->linesize, 0, f->height, dst,
                         dst_linesize);
  av_frame_unref(f);
  if (scaled <= 0) return -2;
  return pts;
}

int AsfMovieDecoder::ReadAudioStereoS16(int16_t* pcm_out, int max_shorts) {
  if (!impl_ || !pcm_out || max_shorts < 2) return -1;
  if (impl_->closed.load(std::memory_order_acquire)) return -1;
  std::lock_guard<std::mutex> lock(impl_->a_mu);
  if (impl_->closed.load(std::memory_order_acquire) || !impl_->adec ||
      !impl_->swr) {
    return -1;
  }

  const int cap = max_shorts & ~1;
  int filled = 0;
  while (filled < cap) {
    if (impl_->closed.load(std::memory_order_acquire)) break;
    if (impl_->abuf_pos < impl_->abuf_len) {
      int n = std::min(impl_->abuf_len - impl_->abuf_pos, cap - filled);
      std::memcpy(pcm_out + filled, impl_->abuf + impl_->abuf_pos,
                  static_cast<size_t>(n) * sizeof(int16_t));
      impl_->abuf_pos += n;
      filled += n;
      continue;
    }
    if (impl_->adone) break;
    if (impl_->DecodeAudioLocked() < 0) {
      impl_->adone = true;
    }
  }
  return filled > 0 ? filled : -1;
}

void AsfMovieDecoder::Close() {
  if (!impl_) return;
  impl_->closed.store(true, std::memory_order_release);
  std::scoped_lock lock(impl_->v_mu, impl_->a_mu, impl_->demux_mu);
  impl_->ResetLocked();
}

}  // namespace wa2
