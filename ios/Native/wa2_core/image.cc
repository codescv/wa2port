// Copyright 2026 Google LLC

#include "wa2_core/image.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>

#include "wa2_core/bytes.h"

namespace wa2 {
namespace {

constexpr int kMaxDim = 16384;
constexpr uint64_t kMaxPixels = 64ull << 20;

bool Fail(std::string* error, const char* msg) {
  if (error) *error = msg;
  return false;
}

uint32_t ReadColor(const uint8_t* b, size_t size, size_t i, int bpp) {
  size_t bytes = static_cast<size_t>((bpp + 7) / 8);
  if (i + bytes > size) return 0;
  switch (bpp) {
    case 32:
      return (static_cast<uint32_t>(b[i + 3]) << 24) |
             (static_cast<uint32_t>(b[i + 2]) << 16) |
             (static_cast<uint32_t>(b[i + 1]) << 8) | b[i];
    case 24:
      return 0xFF000000u | (static_cast<uint32_t>(b[i + 2]) << 16) |
             (static_cast<uint32_t>(b[i + 1]) << 8) | b[i];
    case 15:
    case 16: {
      uint32_t v = b[i] | (static_cast<uint32_t>(b[i + 1]) << 8);
      uint32_t r = (v >> 10) & 0x1F, g = (v >> 5) & 0x1F, bl = v & 0x1F;
      return 0xFF000000u | ((r * 255 / 31) << 16) | ((g * 255 / 31) << 8) |
             (bl * 255 / 31);
    }
    case 8: {
      uint32_t g = b[i];
      return 0xFF000000u | (g << 16) | (g << 8) | g;
    }
    default:
      return 0;
  }
}

std::vector<uint8_t> UnRle(const uint8_t* data, size_t size, size_t start,
                           size_t pixels, size_t bpp) {
  std::vector<uint8_t> out(pixels * bpp, 0);
  size_t p = start, o = 0;
  while (o < out.size() && p < size) {
    unsigned hdr = data[p++];
    size_t count = (hdr & 0x7F) + 1;
    if (hdr & 0x80) {
      if (p + bpp > size) break;
      for (size_t k = 0; k < count && o + bpp <= out.size(); ++k, o += bpp) {
        std::copy(data + p, data + p + bpp, out.begin() + o);
      }
      p += bpp;
    } else {
      size_t want = count * bpp;
      size_t len = std::min({want, out.size() - o, size - p});
      std::copy(data + p, data + p + len, out.begin() + o);
      o += want;
      p += want;
    }
  }
  return out;
}

}  // namespace

std::vector<uint8_t> Image::ToRgba() const {
  std::vector<uint8_t> out(pixels.size() * 4);
  ToRgba(out.data());
  return out;
}

void Image::ToRgba(uint8_t* out) const {
  size_t o = 0;
  for (uint32_t p : pixels) {
    out[o++] = static_cast<uint8_t>(p >> 16);
    out[o++] = static_cast<uint8_t>(p >> 8);
    out[o++] = static_cast<uint8_t>(p);
    out[o++] = static_cast<uint8_t>(p >> 24);
  }
}

uint32_t Premultiply(uint32_t argb) {
  uint32_t a = argb >> 24;
  if (a == 255) return argb;
  if (a == 0) return 0;
  uint32_t r = ((argb >> 16) & 0xFF) * a + 127;
  uint32_t g = ((argb >> 8) & 0xFF) * a + 127;
  uint32_t b = (argb & 0xFF) * a + 127;
  return (a << 24) | ((r / 255) << 16) | ((g / 255) << 8) | (b / 255);
}

uint32_t Unpremultiply(uint32_t argb) {
  uint32_t a = argb >> 24;
  if (a == 255 || a == 0) return argb;
  uint32_t r =
      std::min<uint32_t>(255, (((argb >> 16) & 0xFF) * 255 + a / 2) / a);
  uint32_t g =
      std::min<uint32_t>(255, (((argb >> 8) & 0xFF) * 255 + a / 2) / a);
  uint32_t b = std::min<uint32_t>(255, ((argb & 0xFF) * 255 + a / 2) / a);
  return (a << 24) | (r << 16) | (g << 8) | b;
}

bool DecodeTga(const uint8_t* data, size_t size, bool premultiply, Image* out,
               std::string* error) {
  if (size < 18) return Fail(error, "TGA too short");
  int id_len = data[0], cm_type = data[1], type = data[2];
  int cm_first = LoadLE16(data + 3), cm_len = LoadLE16(data + 5);
  int cm_bpp = data[7];
  int w = LoadLE16(data + 12), h = LoadLE16(data + 14);
  int bpp = data[16], desc = data[17];
  if (w <= 0 || h <= 0 || w > kMaxDim || h > kMaxDim ||
      static_cast<uint64_t>(w) * h > kMaxPixels) {
    return Fail(error, "TGA bad size");
  }
  bool rle = type >= 9;
  int base = rle ? type - 8 : type;
  if (base < 1 || base > 3) return Fail(error, "TGA unsupported type");
  size_t pos = 18 + static_cast<size_t>(id_len);
  std::vector<uint32_t> palette;
  if (cm_type == 1) {
    size_t entry = static_cast<size_t>((cm_bpp + 7) / 8);
    palette.assign(static_cast<size_t>(cm_first + cm_len), 0xFF000000u);
    for (int i = 0; i < cm_len; ++i) {
      palette[cm_first + i] = ReadColor(data, size, pos + i * entry, cm_bpp);
    }
    pos += static_cast<size_t>(cm_len) * entry;
  }
  size_t n = static_cast<size_t>(w) * h;
  if (bpp == 0) {
    // char.pak quirk: infer bits-per-pixel from the payload size.
    uint64_t avail = size > pos ? size - pos : 0;
    uint64_t bits = avail * 8 / n;
    bpp = bits >= 32 ? 32 : bits >= 24 ? 24 : bits >= 16 ? 16 : 8;
  }
  if (bpp != 8 && bpp != 15 && bpp != 16 && bpp != 24 && bpp != 32) {
    return Fail(error, "TGA unsupported depth");
  }
  size_t bytes_pp = static_cast<size_t>((bpp + 7) / 8);
  std::vector<uint8_t> raw;
  if (rle) {
    raw = UnRle(data, size, pos, n, bytes_pp);
  } else {
    raw.assign(n * bytes_pp, 0);
    if (pos < size) {
      size_t len = std::min(raw.size(), size - pos);
      std::copy(data + pos, data + pos + len, raw.begin());
    }
  }
  std::vector<uint32_t> px(n);
  for (size_t i = 0; i < n; ++i) {
    if (base == 1) {
      size_t idx = raw[i];
      px[i] = idx < palette.size() ? palette[idx] : 0xFF000000u;
    } else if (base == 3) {
      uint32_t g = raw[i * bytes_pp];
      px[i] = 0xFF000000u | (g << 16) | (g << 8) | g;
    } else {
      px[i] = ReadColor(raw.data(), raw.size(), i * bytes_pp, bpp);
    }
  }
  bool has_alpha = bpp == 32 || (base == 1 && cm_bpp == 32);
  bool top_down = (desc & 0x20) != 0;
  bool rtl = (desc & 0x10) != 0;
  out->width = w;
  out->height = h;
  out->pixels.assign(n, 0);
  for (int y = 0; y < h; ++y) {
    int sy = top_down ? y : h - 1 - y;
    for (int x = 0; x < w; ++x) {
      int sx = rtl ? w - 1 - x : x;
      out->pixels[static_cast<size_t>(y) * w + x] =
          px[static_cast<size_t>(sy) * w + sx];
    }
  }
  if (has_alpha && premultiply) {
    for (uint32_t& p : out->pixels) p = Premultiply(p);
  }
  out->has_alpha = has_alpha;
  out->premultiplied = premultiply || !has_alpha;
  return true;
}

namespace {

struct BmpDecoded {
  int w = 0, h = 0;
  std::vector<uint32_t> argb;
};

bool ParseBmp(const uint8_t* d, size_t size, BmpDecoded* out,
              std::string* error) {
  if (size < 54 || d[0] != 'B' || d[1] != 'M') return Fail(error, "not a BMP");
  uint32_t data_off = LoadLE32(d + 10);
  uint32_t hdr_size = LoadLE32(d + 14);
  int32_t w = LoadLE32s(d + 18);
  int32_t raw_h = LoadLE32s(d + 22);
  int bpp = LoadLE16(d + 28);
  uint32_t compression = LoadLE32(d + 30);
  uint32_t colors = LoadLE32(d + 46);
  bool top_down = raw_h < 0;
  int64_t h64 = raw_h < 0 ? -static_cast<int64_t>(raw_h) : raw_h;
  if (w <= 0 || h64 <= 0 || w > kMaxDim || h64 > kMaxDim ||
      static_cast<uint64_t>(w) * static_cast<uint64_t>(h64) > kMaxPixels) {
    return Fail(error, "BMP bad size");
  }
  int h = static_cast<int>(h64);
  uint64_t pal_off = 14ull + hdr_size;
  if (bpp <= 8 && colors == 0) colors = 1u << bpp;
  uint32_t palette[256] = {};
  for (uint32_t i = 0; i < std::min<uint32_t>(colors, 256); ++i) {
    uint64_t p = pal_off + i * 4ull;
    if (p + 3 < size) {
      palette[i] = 0xFF000000u | (static_cast<uint32_t>(d[p + 2]) << 16) |
                   (static_cast<uint32_t>(d[p + 1]) << 8) | d[p];
    }
  }
  out->w = w;
  out->h = h;
  out->argb.assign(static_cast<size_t>(w) * h, 0);
  auto put = [&](int x, int row, uint32_t c) {
    int y = top_down ? row : h - 1 - row;
    if (x >= 0 && x < w && y >= 0 && y < h) {
      out->argb[static_cast<size_t>(y) * w + x] = c;
    }
  };
  if (compression == 1 && bpp == 8) {
    size_t p = data_off;
    int x = 0, row = 0;
    while (p + 1 < size && row < h) {
      unsigned a = d[p], b = d[p + 1];
      p += 2;
      if (a > 0) {
        for (unsigned k = 0; k < a; ++k) put(x++, row, palette[b]);
      } else if (b == 0) {
        x = 0;
        ++row;
      } else if (b == 1) {
        break;
      } else if (b == 2) {
        if (p + 1 >= size) break;
        x += d[p];
        row += d[p + 1];
        p += 2;
      } else {
        for (unsigned k = 0; k < b && p + k < size; ++k) {
          put(x++, row, palette[d[p + k]]);
        }
        p += b + (b & 1);
      }
    }
    return true;
  }
  if (bpp != 8 && bpp != 24 && bpp != 32) return Fail(error, "BMP depth");
  uint64_t stride = ((static_cast<uint64_t>(w) * bpp + 31) / 32) * 4;
  for (int row = 0; row < h; ++row) {
    uint64_t base = data_off + row * stride;
    for (int x = 0; x < w; ++x) {
      uint32_t c = 0;
      if (bpp == 8) {
        uint64_t p = base + x;
        if (p < size) c = palette[d[p]];
      } else {
        uint64_t p = base + static_cast<uint64_t>(x) * (bpp / 8);
        if (p + 2 < size) {
          c = 0xFF000000u | (static_cast<uint32_t>(d[p + 2]) << 16) |
              (static_cast<uint32_t>(d[p + 1]) << 8) | d[p];
        }
      }
      put(x, row, c);
    }
  }
  return true;
}

}  // namespace

bool DecodeBmp(const uint8_t* data, size_t size, Image* out,
               std::string* error) {
  BmpDecoded d;
  if (!ParseBmp(data, size, &d, error)) return false;
  out->width = d.w;
  out->height = d.h;
  out->pixels = std::move(d.argb);
  out->has_alpha = false;
  out->premultiplied = true;
  return true;
}

bool DecodeMask(const uint8_t* data, size_t size, GrayImage* out,
                std::string* error) {
  Image img;
  if (!DecodeImage(data, size, &img, error)) return false;
  out->width = img.width;
  out->height = img.height;
  out->levels.resize(img.pixels.size());
  for (size_t i = 0; i < img.pixels.size(); ++i) {
    out->levels[i] = static_cast<uint8_t>(img.pixels[i] >> 16);
  }
  return true;
}

bool DecodeImage(const uint8_t* data, size_t size, Image* out,
                 std::string* error) {
  if (size >= 2 && data[0] == 'B' && data[1] == 'M') {
    return DecodeBmp(data, size, out, error);
  }
  return DecodeTga(data, size, /*premultiply=*/true, out, error);
}

// ----------------------------------------------------------------- AMP

AmpLut::AmpLut() {
  for (int i = 0; i < 256; ++i) {
    red_[i] = green_[i] = blue_[i] = static_cast<uint8_t>(i);
  }
}

bool AmpLut::Parse(const uint8_t* data, size_t size, AmpLut* out,
                   std::string* error) {
  if (size < 256 || size % 256 != 0) return Fail(error, "bad AMP size");
  int tables = static_cast<int>(size / 256);
  out->table_count_ = tables;
  auto t = [&](int k, int i) { return data[k * 256 + i]; };
  for (int i = 0; i < 256; ++i) {
    if (tables >= 4) {
      out->red_[i] = t(0, t(1, i));
      out->green_[i] = t(0, t(2, i));
      out->blue_[i] = t(0, t(3, i));
    } else if (tables == 3) {
      out->red_[i] = t(0, i);
      out->green_[i] = t(1, i);
      out->blue_[i] = t(2, i);
    } else {
      out->red_[i] = out->green_[i] = out->blue_[i] = t(0, i);
    }
  }
  return true;
}

uint32_t AmpLut::Apply(uint32_t argb) const {
  uint32_t a = argb >> 24;
  if (a == 0) return argb;
  uint32_t r = (argb >> 16) & 0xFF, g = (argb >> 8) & 0xFF, b = argb & 0xFF;
  if (a == 255) {
    return (argb & 0xFF000000u) | (static_cast<uint32_t>(red_[r]) << 16) |
           (static_cast<uint32_t>(green_[g]) << 8) | blue_[b];
  }
  uint32_t r2 = (red_[r] * a + r * (255 - a)) >> 8;
  uint32_t g2 = (green_[g] * a + g * (255 - a)) >> 8;
  uint32_t b2 = (blue_[b] * a + b * (255 - a)) >> 8;
  return (a << 24) | (r2 << 16) | (g2 << 8) | b2;
}

void AmpLut::ApplyTo(Image* img) const {
  for (uint32_t& p : img->pixels) {
    uint32_t a = p >> 24;
    if (!img->premultiplied || a == 255) {
      p = Apply(p);
    } else if (a != 0) {
      p = Premultiply(Apply(Unpremultiply(p)));
    }
  }
}

const char* AmpLut::TimeModeDefault(int time_mode) {
  switch (time_mode) {
    case 1:
      return "evening.AMP";
    case 2:
      return "night.AMP";
    case 3:
      return "indoor.AMP";
    default:
      return nullptr;
  }
}

// ----------------------------------------------------------------- tint

TintFactors TintFor(uint32_t rgb) {
  TintFactors f;
  for (int c = 0; c < 3; ++c) {
    int v = static_cast<int>((rgb >> (16 - 8 * c)) & 0xFF);
    if (v < 128) {
      f.mul[c] = 2.0f * v / 256.0f;
      f.add[c] = 0.f;
    } else {
      f.mul[c] = 1.0f;
      f.add[c] = (2.0f * v - 256.0f) / 255.0f;
    }
  }
  return f;
}

uint32_t LerpTint(uint32_t from_rgb, uint32_t to_rgb, float t) {
  t = std::clamp(t, 0.f, 1.f);
  uint32_t out = 0;
  for (int shift = 16; shift >= 0; shift -= 8) {
    float a = static_cast<float>((from_rgb >> shift) & 0xFF);
    float b = static_cast<float>((to_rgb >> shift) & 0xFF);
    uint32_t v = static_cast<uint32_t>(std::lround(a + (b - a) * t));
    out |= std::min<uint32_t>(v, 255) << shift;
  }
  return out;
}

uint32_t ApplyTint(uint32_t argb, uint32_t tint_rgb) {
  if ((tint_rgb & 0xFFFFFF) == 0x808080) return argb;
  TintFactors f = TintFor(tint_rgb);
  uint32_t a = argb >> 24;
  uint32_t out = argb & 0xFF000000u;
  for (int c = 0; c < 3; ++c) {
    int shift = 16 - 8 * c;
    float v = static_cast<float>((argb >> shift) & 0xFF);
    // Premultiplied: the additive term scales with coverage.
    float r = v * f.mul[c] + f.add[c] * static_cast<float>(a);
    uint32_t q = static_cast<uint32_t>(
        std::clamp(std::lround(r), 0L, static_cast<long>(a)));
    out |= q << shift;
  }
  return out;
}

uint32_t ApplyBright(uint32_t argb, int bright) {
  bright = std::clamp(bright, 0, 255);
  if (bright == 128) return argb;
  uint32_t a = argb >> 24;
  uint32_t out = argb & 0xFF000000u;
  for (int shift = 16; shift >= 0; shift -= 8) {
    uint32_t v = ((argb >> shift) & 0xFF) * static_cast<uint32_t>(bright) / 128;
    out |= std::min(v, a) << shift;
  }
  return out;
}

void BlitOver(const Image& src, Image* dst, float left, float top, float scale,
              int alpha) {
  if (src.empty() || dst->empty() || alpha <= 0 || scale <= 0.f) return;
  alpha = std::min(alpha, 255);
  float w = src.width * scale, h = src.height * scale;
  int x0 = std::max(0, static_cast<int>(std::floor(left)));
  int y0 = std::max(0, static_cast<int>(std::floor(top)));
  int x1 = std::min(dst->width, static_cast<int>(std::ceil(left + w)));
  int y1 = std::min(dst->height, static_cast<int>(std::ceil(top + h)));
  for (int y = y0; y < y1; ++y) {
    int sy = static_cast<int>((y - top) / scale);
    if (sy < 0 || sy >= src.height) continue;
    uint32_t* row = &dst->pixels[static_cast<size_t>(y) * dst->width];
    for (int x = x0; x < x1; ++x) {
      int sx = static_cast<int>((x - left) / scale);
      if (sx < 0 || sx >= src.width) continue;
      uint32_t s = src.pixels[static_cast<size_t>(sy) * src.width + sx];
      if (!src.premultiplied) s = Premultiply(s);
      uint32_t sa = s >> 24;
      if (alpha < 255) {
        uint32_t r = ((s >> 16) & 0xFF) * alpha / 255;
        uint32_t g = ((s >> 8) & 0xFF) * alpha / 255;
        uint32_t b = (s & 0xFF) * alpha / 255;
        sa = sa * alpha / 255;
        s = (sa << 24) | (r << 16) | (g << 8) | b;
      }
      if (sa == 0) continue;
      if (sa == 255) {
        row[x] = s;
        continue;
      }
      uint32_t d = row[x];
      uint32_t inv = 255 - sa;
      uint32_t oa = sa + ((d >> 24) * inv + 127) / 255;
      uint32_t orr =
          ((s >> 16) & 0xFF) + (((d >> 16) & 0xFF) * inv + 127) / 255;
      uint32_t og = ((s >> 8) & 0xFF) + (((d >> 8) & 0xFF) * inv + 127) / 255;
      uint32_t ob = (s & 0xFF) + ((d & 0xFF) * inv + 127) / 255;
      row[x] = (std::min<uint32_t>(oa, 255) << 24) |
               (std::min<uint32_t>(orr, 255) << 16) |
               (std::min<uint32_t>(og, 255) << 8) | std::min<uint32_t>(ob, 255);
    }
  }
}

bool MaskPixelSwitched(uint8_t level, float progress, bool reverse) {
  progress = std::clamp(progress, 0.f, 1.f);
  if (progress >= 1.f) return true;
  if (reverse) return level >= (1.f - progress) * 255.f && progress > 0.f;
  return level <= progress * 255.f && progress > 0.f;
}

}  // namespace wa2
