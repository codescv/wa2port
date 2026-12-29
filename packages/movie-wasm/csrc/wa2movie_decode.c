// Decode-only FFmpeg 7.0.2 WASM wrapper (libavcodec + libavutil only).
// No libavformat, no swscale, no swresample, no AVIOContext, no Asyncify.
// Built strictly as an LGPL v2.1+ module separated from the MIT engine/UI.

#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define WA2_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define WA2_EXPORT
#endif

#include <libavcodec/avcodec.h>
#include <libavutil/channel_layout.h>
#include <libavutil/error.h>
#include <libavutil/frame.h>
#include <libavutil/log.h>
#include <libavutil/mem.h>
#include <libavutil/pixfmt.h>
#include <libavutil/rational.h>
#include <libavutil/samplefmt.h>

static int g_log_initialized = 0;

static void ensure_log_init(void) {
  if (!g_log_initialized) {
    av_log_set_level(AV_LOG_ERROR);
    g_log_initialized = 1;
  }
}

static enum AVCodecID video_codec_id_from_tag(uint32_t tag) {
  switch (tag) {
    case 0x33564D57u:  // 'WMV3'
    case 0x33766D77u:  // 'wmv3'
      return AV_CODEC_ID_WMV3;
    case 0x31435657u:  // 'WVC1'
    case 0x31637677u:  // 'wvc1'
    case 0x41564D57u:  // 'WMVA'
      return AV_CODEC_ID_VC1;
    default:
      return AV_CODEC_ID_NONE;
  }
}

static enum AVCodecID audio_codec_id_from_tag(uint32_t tag) {
  switch (tag) {
    case 0x0161u:  // WAVE_FORMAT_WMAUDIO2 (WMAv2)
      return AV_CODEC_ID_WMAV2;
    default:
      return AV_CODEC_ID_NONE;
  }
}

typedef struct VideoDecoder {
  AVCodecContext *ctx;
  AVFrame *frame;
  AVPacket *pkt;
  int has_frame;
} VideoDecoder;

typedef struct AudioDecoder {
  AVCodecContext *ctx;
  AVFrame *frame;
  AVPacket *pkt;
  int has_frame;
} AudioDecoder;

WA2_EXPORT VideoDecoder *video_init(uint32_t codec_tag, int width, int height,
                                    const uint8_t *extradata,
                                    int extradata_len) {
  ensure_log_init();
  if (width <= 0 || height <= 0 || extradata_len < 0) return NULL;
  enum AVCodecID id = video_codec_id_from_tag(codec_tag);
  if (id == AV_CODEC_ID_NONE) return NULL;
  const AVCodec *codec = avcodec_find_decoder(id);
  if (!codec) return NULL;

  VideoDecoder *d = (VideoDecoder *)calloc(1, sizeof(VideoDecoder));
  if (!d) return NULL;
  d->ctx = avcodec_alloc_context3(codec);
  d->frame = av_frame_alloc();
  d->pkt = av_packet_alloc();
  if (!d->ctx || !d->frame || !d->pkt) goto fail;

  d->ctx->codec_tag = codec_tag;
  d->ctx->width = width;
  d->ctx->height = height;
  d->ctx->coded_width = width;
  d->ctx->coded_height = height;
  d->ctx->pkt_timebase = (AVRational){1, 1000};
  d->ctx->time_base = (AVRational){1, 1000};
  d->ctx->thread_count = 1;
  d->ctx->thread_type = 0;

  if (extradata && extradata_len > 0) {
    d->ctx->extradata =
        (uint8_t *)av_mallocz((size_t)extradata_len + AV_INPUT_BUFFER_PADDING_SIZE);
    if (!d->ctx->extradata) goto fail;
    memcpy(d->ctx->extradata, extradata, (size_t)extradata_len);
    d->ctx->extradata_size = extradata_len;
  }

  if (avcodec_open2(d->ctx, codec, NULL) < 0) goto fail;
  return d;

fail:
  if (d) {
    avcodec_free_context(&d->ctx);
    av_frame_free(&d->frame);
    av_packet_free(&d->pkt);
    free(d);
  }
  return NULL;
}

// Pass data == NULL to enter drain (flush-to-EOF) mode.
// Returns 0 on success, 1 on EAGAIN, negative on error/EOF.
WA2_EXPORT int video_send(VideoDecoder *d, const uint8_t *data, int len,
                          double pts_ms, int is_keyframe) {
  if (!d || !d->ctx) return -1;
  if (!data) {
    int r = avcodec_send_packet(d->ctx, NULL);
    return (r == 0 || r == AVERROR_EOF) ? 0 : r;
  }
  if (len < 0) return -1;
  av_packet_unref(d->pkt);
  if (av_new_packet(d->pkt, len) < 0) return -1;
  if (len > 0) {
    memcpy(d->pkt->data, data, (size_t)len);
  }
  int64_t pts = isnan(pts_ms) ? AV_NOPTS_VALUE : (int64_t)llround(pts_ms);
  d->pkt->pts = pts;
  d->pkt->dts = pts;
  d->pkt->flags = is_keyframe ? AV_PKT_FLAG_KEY : 0;
  int r = avcodec_send_packet(d->ctx, d->pkt);
  av_packet_unref(d->pkt);
  if (r == 0) return 0;
  if (r == AVERROR(EAGAIN)) return 1;
  return r;
}

// Returns: 1 = frame decoded, 0 = EAGAIN (need more input), -1 = EOF, < -1 = error.
WA2_EXPORT int video_receive(VideoDecoder *d) {
  if (!d || !d->ctx || !d->frame) return -2;
  d->has_frame = 0;
  av_frame_unref(d->frame);
  int r = avcodec_receive_frame(d->ctx, d->frame);
  if (r == 0) {
    d->has_frame = 1;
    return 1;
  }
  if (r == AVERROR(EAGAIN)) return 0;
  if (r == AVERROR_EOF) return -1;
  return -2;
}

// Convenience 1-shot send + receive for callers expecting one frame per packet.
WA2_EXPORT int video_decode(VideoDecoder *d, const uint8_t *data, int len,
                            double pts_ms) {
  int sr = video_send(d, data, len, pts_ms, 0);
  if (sr < 0) return -2;
  return video_receive(d);
}

WA2_EXPORT void video_flush(VideoDecoder *d) {
  if (!d || !d->ctx) return;
  d->has_frame = 0;
  av_frame_unref(d->frame);
  avcodec_flush_buffers(d->ctx);
}

WA2_EXPORT void video_close(VideoDecoder *d) {
  if (!d) return;
  avcodec_free_context(&d->ctx);
  av_frame_free(&d->frame);
  av_packet_free(&d->pkt);
  free(d);
}

WA2_EXPORT int video_width(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->width : 0;
}
WA2_EXPORT int video_height(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->height : 0;
}
WA2_EXPORT int video_pix_fmt(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->format : -1;
}
WA2_EXPORT int video_is_yuv420p(const VideoDecoder *d) {
  return (d && d->has_frame &&
          (d->frame->format == AV_PIX_FMT_YUV420P ||
           d->frame->format == AV_PIX_FMT_YUVJ420P))
             ? 1
             : 0;
}
WA2_EXPORT const uint8_t *video_y_ptr(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->data[0] : NULL;
}
WA2_EXPORT const uint8_t *video_u_ptr(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->data[1] : NULL;
}
WA2_EXPORT const uint8_t *video_v_ptr(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->data[2] : NULL;
}
WA2_EXPORT int video_y_stride(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->linesize[0] : 0;
}
WA2_EXPORT int video_u_stride(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->linesize[1] : 0;
}
WA2_EXPORT int video_v_stride(const VideoDecoder *d) {
  return (d && d->has_frame) ? d->frame->linesize[2] : 0;
}
WA2_EXPORT double video_pts_ms(const VideoDecoder *d) {
  if (!d || !d->has_frame) return NAN;
  int64_t ts = d->frame->best_effort_timestamp;
  if (ts == AV_NOPTS_VALUE) ts = d->frame->pts;
  return ts == AV_NOPTS_VALUE ? NAN : (double)ts;
}
WA2_EXPORT int video_is_keyframe(const VideoDecoder *d) {
  return (d && d->has_frame && (d->frame->flags & AV_FRAME_FLAG_KEY)) ? 1 : 0;
}
WA2_EXPORT int video_sar_num(const VideoDecoder *d) {
  return (d && d->has_frame && d->frame->sample_aspect_ratio.num > 0)
             ? d->frame->sample_aspect_ratio.num
             : 0;
}
WA2_EXPORT int video_sar_den(const VideoDecoder *d) {
  return (d && d->has_frame && d->frame->sample_aspect_ratio.den > 0)
             ? d->frame->sample_aspect_ratio.den
             : 0;
}

// Copies the active YUV420p frame into tightly packed caller buffers.
// Returns 1 on success, 0 on failure.
WA2_EXPORT int video_copy_yuv420p(const VideoDecoder *d, uint8_t *y_dst,
                                  uint8_t *u_dst, uint8_t *v_dst) {
  if (!video_is_yuv420p(d) || !y_dst || !u_dst || !v_dst) return 0;
  const int w = d->frame->width;
  const int h = d->frame->height;
  const int cw = (w + 1) >> 1;
  const int ch = (h + 1) >> 1;
  const uint8_t *ys = d->frame->data[0];
  const uint8_t *us = d->frame->data[1];
  const uint8_t *vs = d->frame->data[2];
  const int y_ls = d->frame->linesize[0];
  const int u_ls = d->frame->linesize[1];
  const int v_ls = d->frame->linesize[2];

  if (y_ls == w) {
    memcpy(y_dst, ys, (size_t)w * (size_t)h);
  } else {
    for (int r = 0; r < h; ++r) {
      memcpy(y_dst + (size_t)r * (size_t)w, ys + (size_t)r * (size_t)y_ls,
             (size_t)w);
    }
  }
  if (u_ls == cw) {
    memcpy(u_dst, us, (size_t)cw * (size_t)ch);
  } else {
    for (int r = 0; r < ch; ++r) {
      memcpy(u_dst + (size_t)r * (size_t)cw, us + (size_t)r * (size_t)u_ls,
             (size_t)cw);
    }
  }
  if (v_ls == cw) {
    memcpy(v_dst, vs, (size_t)cw * (size_t)ch);
  } else {
    for (int r = 0; r < ch; ++r) {
      memcpy(v_dst + (size_t)r * (size_t)cw, vs + (size_t)r * (size_t)v_ls,
             (size_t)cw);
    }
  }
  return 1;
}

// ---------------------------------------------------------------------------
// Audio decoder (WMAv2 -> float-planar PCM, optional interleave helper).
// ---------------------------------------------------------------------------

WA2_EXPORT AudioDecoder *audio_init(uint32_t codec_tag, int sample_rate,
                                    int channels, int block_align,
                                    double bit_rate, const uint8_t *extradata,
                                    int extradata_len) {
  ensure_log_init();
  if (sample_rate <= 0 || channels <= 0 || channels > 8 || extradata_len < 0) {
    return NULL;
  }
  enum AVCodecID id = audio_codec_id_from_tag(codec_tag);
  if (id == AV_CODEC_ID_NONE) return NULL;
  const AVCodec *codec = avcodec_find_decoder(id);
  if (!codec) return NULL;

  AudioDecoder *d = (AudioDecoder *)calloc(1, sizeof(AudioDecoder));
  if (!d) return NULL;
  d->ctx = avcodec_alloc_context3(codec);
  d->frame = av_frame_alloc();
  d->pkt = av_packet_alloc();
  if (!d->ctx || !d->frame || !d->pkt) goto fail;

  d->ctx->codec_tag = codec_tag;
  d->ctx->sample_rate = sample_rate;
  av_channel_layout_default(&d->ctx->ch_layout, channels);
  d->ctx->block_align = block_align;
  d->ctx->bit_rate = bit_rate > 0 ? (int64_t)llround(bit_rate) : 0;
  d->ctx->bits_per_coded_sample = 16;
  d->ctx->pkt_timebase = (AVRational){1, 1000};
  d->ctx->time_base = (AVRational){1, sample_rate};
  d->ctx->thread_count = 1;
  d->ctx->thread_type = 0;

  if (extradata && extradata_len > 0) {
    d->ctx->extradata =
        (uint8_t *)av_mallocz((size_t)extradata_len + AV_INPUT_BUFFER_PADDING_SIZE);
    if (!d->ctx->extradata) goto fail;
    memcpy(d->ctx->extradata, extradata, (size_t)extradata_len);
    d->ctx->extradata_size = extradata_len;
  }

  if (avcodec_open2(d->ctx, codec, NULL) < 0) goto fail;
  return d;

fail:
  if (d) {
    avcodec_free_context(&d->ctx);
    av_frame_free(&d->frame);
    av_packet_free(&d->pkt);
    free(d);
  }
  return NULL;
}

WA2_EXPORT int audio_send(AudioDecoder *d, const uint8_t *data, int len,
                          double pts_ms) {
  if (!d || !d->ctx) return -1;
  if (!data) {
    int r = avcodec_send_packet(d->ctx, NULL);
    return (r == 0 || r == AVERROR_EOF) ? 0 : r;
  }
  if (len < 0) return -1;
  av_packet_unref(d->pkt);
  if (av_new_packet(d->pkt, len) < 0) return -1;
  if (len > 0) {
    memcpy(d->pkt->data, data, (size_t)len);
  }
  int64_t pts = isnan(pts_ms) ? AV_NOPTS_VALUE : (int64_t)llround(pts_ms);
  d->pkt->pts = pts;
  d->pkt->dts = pts;
  int r = avcodec_send_packet(d->ctx, d->pkt);
  av_packet_unref(d->pkt);
  if (r == 0) return 0;
  if (r == AVERROR(EAGAIN)) return 1;
  return r;
}

// Returns: 1 = frame decoded, 0 = EAGAIN, -1 = EOF, < -1 = error.
// Call in a loop after audio_send since a single WMAv2 packet can yield
// multiple superframes.
WA2_EXPORT int audio_receive(AudioDecoder *d) {
  if (!d || !d->ctx || !d->frame) return -2;
  d->has_frame = 0;
  av_frame_unref(d->frame);
  int r = avcodec_receive_frame(d->ctx, d->frame);
  if (r == 0) {
    d->has_frame = 1;
    return 1;
  }
  if (r == AVERROR(EAGAIN)) return 0;
  if (r == AVERROR_EOF) return -1;
  return -2;
}

WA2_EXPORT int audio_decode(AudioDecoder *d, const uint8_t *data, int len,
                            double pts_ms) {
  int sr = audio_send(d, data, len, pts_ms);
  if (sr < 0) return -2;
  return audio_receive(d);
}

WA2_EXPORT void audio_flush(AudioDecoder *d) {
  if (!d || !d->ctx) return;
  d->has_frame = 0;
  av_frame_unref(d->frame);
  avcodec_flush_buffers(d->ctx);
}

WA2_EXPORT void audio_close(AudioDecoder *d) {
  if (!d) return;
  avcodec_free_context(&d->ctx);
  av_frame_free(&d->frame);
  av_packet_free(&d->pkt);
  free(d);
}

WA2_EXPORT int audio_nb_samples(const AudioDecoder *d) {
  return (d && d->has_frame) ? d->frame->nb_samples : 0;
}
WA2_EXPORT int audio_channels(const AudioDecoder *d) {
  return (d && d->has_frame) ? d->frame->ch_layout.nb_channels : 0;
}
WA2_EXPORT int audio_sample_rate(const AudioDecoder *d) {
  return (d && d->has_frame) ? d->frame->sample_rate : 0;
}
WA2_EXPORT int audio_sample_fmt(const AudioDecoder *d) {
  return (d && d->has_frame) ? d->frame->format : -1;
}
WA2_EXPORT const float *audio_plane_f32(const AudioDecoder *d, int ch) {
  if (!d || !d->has_frame || d->frame->format != AV_SAMPLE_FMT_FLTP) return NULL;
  if (ch < 0 || ch >= d->frame->ch_layout.nb_channels) return NULL;
  return (const float *)d->frame->extended_data[ch];
}
WA2_EXPORT double audio_pts_ms(const AudioDecoder *d) {
  if (!d || !d->has_frame) return NAN;
  int64_t ts = d->frame->best_effort_timestamp;
  if (ts == AV_NOPTS_VALUE) ts = d->frame->pts;
  return ts == AV_NOPTS_VALUE ? NAN : (double)ts;
}

// Interleaves the active audio frame into dst (max_frames * channels floats).
// Supports FLTP (WMAv2 native), FLT, S16P, and S16 without libswresample.
// Returns frames written, or -1 on unsupported sample format.
WA2_EXPORT int audio_copy_interleaved_f32(const AudioDecoder *d, float *dst,
                                          int max_frames) {
  if (!d || !d->has_frame || !dst || max_frames <= 0) return 0;
  const int ch = d->frame->ch_layout.nb_channels;
  int n = d->frame->nb_samples;
  if (n > max_frames) n = max_frames;
  if (ch <= 0 || n <= 0) return 0;

  switch (d->frame->format) {
    case AV_SAMPLE_FMT_FLTP:
      if (ch == 2) {
        const float *l = (const float *)d->frame->extended_data[0];
        const float *r = (const float *)d->frame->extended_data[1];
        for (int i = 0; i < n; ++i) {
          dst[2 * i] = l[i];
          dst[2 * i + 1] = r[i];
        }
      } else {
        for (int c = 0; c < ch; ++c) {
          const float *src = (const float *)d->frame->extended_data[c];
          for (int i = 0; i < n; ++i) {
            dst[i * ch + c] = src[i];
          }
        }
      }
      return n;
    case AV_SAMPLE_FMT_FLT:
      memcpy(dst, d->frame->data[0], (size_t)n * (size_t)ch * sizeof(float));
      return n;
    case AV_SAMPLE_FMT_S16P:
      for (int c = 0; c < ch; ++c) {
        const int16_t *src = (const int16_t *)d->frame->extended_data[c];
        for (int i = 0; i < n; ++i) {
          dst[i * ch + c] = (float)src[i] * (1.0f / 32768.0f);
        }
      }
      return n;
    case AV_SAMPLE_FMT_S16: {
      const int16_t *src = (const int16_t *)d->frame->data[0];
      const int total = n * ch;
      for (int i = 0; i < total; ++i) {
        dst[i] = (float)src[i] * (1.0f / 32768.0f);
      }
      return n;
    }
    default:
      return -1;
  }
}
