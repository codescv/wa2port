// Copyright 2026 Google LLC
//
// Image layer: TGA / BMP decoders (premultiplied 0xAARRGGBB), dissolve masks,
// `.amp` colour-grading LUTs (WA2.exe 0x438cad), the F/FB stage tint math
// (WA2.exe 0x43b290) and the 1280x720 stage-picture compositor.

#ifndef WA2PORT_CORE_IMAGE_H_
#define WA2PORT_CORE_IMAGE_H_

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace wa2 {

// Top-down `0xAARRGGBB` pixels, premultiplied when `premultiplied`.
struct Image {
  int width = 0;
  int height = 0;
  std::vector<uint32_t> pixels;
  bool has_alpha = false;
  bool premultiplied = true;

  bool empty() const { return width <= 0 || height <= 0; }
  uint32_t at(int x, int y) const { return pixels[y * width + x]; }
  // RGBA8888 byte order (Metal `rgba8Unorm`, CoreGraphics RGBA).
  std::vector<uint8_t> ToRgba() const;
  void ToRgba(uint8_t* out) const;
};

// 8-bit grey image (dissolve masks, font atlases).
struct GrayImage {
  int width = 0;
  int height = 0;
  std::vector<uint8_t> levels;
  bool empty() const { return width <= 0 || height <= 0; }
};

uint32_t Premultiply(uint32_t argb);
uint32_t Unpremultiply(uint32_t argb);

// TGA types 1/2/3 and RLE 9/10/11, any origin. WA2 quirk: 1097 of 1292
// char.pak sprites declare bpp = 0; the depth is inferred from the payload.
bool DecodeTga(const uint8_t* data, size_t size, bool premultiply, Image* out,
               std::string* error);
// BMP: BITMAPINFOHEADER+, 8-bpp palettized / 24 / 32 bpp, BI_RLE8.
bool DecodeBmp(const uint8_t* data, size_t size, Image* out,
               std::string* error);
// Grey level (red channel) per pixel of a BMP/TGA mask (`f0%03d.bmp`).
bool DecodeMask(const uint8_t* data, size_t size, GrayImage* out,
                std::string* error);
// Sniffs `BM` (BMP) vs TGA.
bool DecodeImage(const uint8_t* data, size_t size, Image* out,
                 std::string* error);

// `.AMP` colour-grading LUT. 1280 B = five 256-entry tables T0..T4 with
// per-channel `c' = T0[Tc[c]]` (T1 = R, T2 = G, T3 = B; T4 unused); 768 B =
// R, G, B curves; 256 B = T0 only. Alpha 0 pixels are untouched; partially
// transparent pixels blend the graded colour by alpha on straight colours.
class AmpLut {
 public:
  AmpLut();
  static bool Parse(const uint8_t* data, size_t size, AmpLut* out,
                    std::string* error);
  // Applies to one straight (non-premultiplied) ARGB pixel.
  uint32_t Apply(uint32_t argb) const;
  // Grades `img` in place (premultiplied images are unpremultiplied around
  // the lookup).
  void ApplyTo(Image* img) const;
  const std::array<uint8_t, 256>& red() const { return red_; }
  const std::array<uint8_t, 256>& green() const { return green_; }
  const std::array<uint8_t, 256>& blue() const { return blue_; }
  int table_count() const { return table_count_; }
  // Default sprite LUT per `SetTimeMode` (.data 0x4be328):
  // [none, evening.AMP, night.AMP, indoor.AMP]; nullptr for none.
  static const char* TimeModeDefault(int time_mode);

 private:
  std::array<uint8_t, 256> red_;
  std::array<uint8_t, 256> green_;
  std::array<uint8_t, 256> blue_;
  int table_count_ = 0;
};

// F / FB stage brightness (WA2.exe 0x43b290): per channel value v,
// v < 128 multiplies by 2v/256 (0 = black), v >= 128 keeps 1.0x and adds
// (2v - 256) (255 = white). (128,128,128) is neutral.
struct TintFactors {
  float mul[3] = {1.f, 1.f, 1.f};
  float add[3] = {0.f, 0.f, 0.f};  // in 0..1 units
};
TintFactors TintFor(uint32_t rgb);
// Linear interpolation between two tints (renderer tween), t in [0,1].
uint32_t LerpTint(uint32_t from_rgb, uint32_t to_rgb, float t);
// Applies a tint to one opaque/premultiplied pixel.
uint32_t ApplyTint(uint32_t argb, uint32_t tint_rgb);
// Brightness `bright/128` multiply (sprite `bright` argument).
uint32_t ApplyBright(uint32_t argb_premul, int bright);

// Premultiplied source-over of `src` onto `dst` at integer offset with a
// uniform scale (nearest-neighbour when scale != 1) and extra alpha 0..255.
void BlitOver(const Image& src, Image* dst, float left, float top, float scale,
              int alpha);

// Mask dissolve progress test used by the renderer (WA2.exe 0x40ba5a):
// pixel switches when `level <= progress * 255` (or `>=` when reverse).
bool MaskPixelSwitched(uint8_t level, float progress, bool reverse);

}  // namespace wa2

#endif  // WA2PORT_CORE_IMAGE_H_
