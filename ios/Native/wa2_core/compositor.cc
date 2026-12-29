// Copyright 2026 Google LLC

#include "wa2_core/compositor.h"

#include <algorithm>
#include <utility>
#include <vector>

namespace wa2 {

StageCompositor::StageCompositor(const Assets* assets, size_t cache_bytes)
    : assets_(assets), budget_(cache_bytes) {}

void StageCompositor::Clear() {
  std::lock_guard<std::mutex> lock(mu_);
  images_.clear();
  lru_.clear();
  luts_.clear();
  masks_.clear();
  bytes_ = 0;
}

size_t StageCompositor::cached_bytes() const {
  std::lock_guard<std::mutex> lock(mu_);
  return bytes_;
}

std::shared_ptr<const AmpLut> StageCompositor::Lut(const std::string& name) {
  if (name.empty()) return nullptr;
  std::string key = AsciiLower(name);
  {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = luts_.find(key);
    if (it != luts_.end()) return it->second;
  }
  std::vector<uint8_t> data;
  std::shared_ptr<const AmpLut> lut;
  if (assets_->Read("grp", name, &data)) {
    auto l = std::make_shared<AmpLut>();
    if (AmpLut::Parse(data.data(), data.size(), l.get(), nullptr)) lut = l;
  }
  std::lock_guard<std::mutex> lock(mu_);
  luts_[key] = lut;
  return lut;
}

void StageCompositor::Touch(const std::string& key,
                            std::shared_ptr<const Image> img) {
  // mu_ held by caller.
  auto it = images_.find(key);
  if (it != images_.end()) {
    lru_.erase(it->second.pos);
    if (it->second.img) bytes_ -= it->second.img->pixels.size() * 4;
    images_.erase(it);
  }
  lru_.push_front(key);
  if (img) bytes_ += img->pixels.size() * 4;
  images_[key] = Slot{std::move(img), lru_.begin()};
  while (bytes_ > budget_ && lru_.size() > 1) {
    const std::string victim = lru_.back();
    lru_.pop_back();
    auto vt = images_.find(victim);
    if (vt != images_.end()) {
      if (vt->second.img) bytes_ -= vt->second.img->pixels.size() * 4;
      images_.erase(vt);
    }
  }
}

std::shared_ptr<const Image> StageCompositor::Graded(const std::string& dir,
                                                     const std::string& name,
                                                     const std::string& lut1,
                                                     const std::string& lut2) {
  if (name.empty()) return nullptr;
  std::string key = AsciiLower(dir + "/" + name + "|" + lut1 + "|" + lut2);
  {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = images_.find(key);
    if (it != images_.end()) {
      lru_.splice(lru_.begin(), lru_, it->second.pos);
      return it->second.img;
    }
  }
  std::shared_ptr<const Image> result;
  if (!lut1.empty() || !lut2.empty()) {
    auto base = Graded(dir, name);
    if (base) {
      auto img = std::make_shared<Image>(*base);
      if (auto l = Lut(lut1)) l->ApplyTo(img.get());
      if (auto l = Lut(lut2)) l->ApplyTo(img.get());
      result = img;
    }
  } else {
    std::vector<uint8_t> data;
    if (assets_->Read(dir, name, &data)) {
      auto img = std::make_shared<Image>();
      if (DecodeImage(data.data(), data.size(), img.get(), nullptr))
        result = img;
    }
  }
  std::lock_guard<std::mutex> lock(mu_);
  Touch(key, result);
  return result;
}

std::shared_ptr<const GrayImage> StageCompositor::Mask(const std::string& name,
                                                       bool flip_x,
                                                       bool flip_y) {
  if (name.empty()) return nullptr;
  std::string key =
      AsciiLower(name) + (flip_x ? "|x" : "|") + (flip_y ? "y" : "");
  {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = masks_.find(key);
    if (it != masks_.end()) return it->second;
  }
  std::shared_ptr<const GrayImage> result;
  std::vector<uint8_t> data;
  GrayImage src;
  if (assets_->Read("grp", name, &data) &&
      DecodeMask(data.data(), data.size(), &src, nullptr) && !src.empty()) {
    auto out = std::make_shared<GrayImage>();
    out->width = stage::kWidth;
    out->height = stage::kHeight;
    out->levels.resize(static_cast<size_t>(stage::kWidth) * stage::kHeight);
    for (int y = 0; y < stage::kHeight; ++y) {
      int sy = y * src.height / stage::kHeight;
      if (flip_y) sy = src.height - 1 - sy;
      for (int x = 0; x < stage::kWidth; ++x) {
        int sx = x * src.width / stage::kWidth;
        if (flip_x) sx = src.width - 1 - sx;
        out->levels[static_cast<size_t>(y) * stage::kWidth + x] =
            src.levels[static_cast<size_t>(sy) * src.width + sx];
      }
    }
    result = out;
  }
  std::lock_guard<std::mutex> lock(mu_);
  masks_[key] = result;
  return result;
}

void DrawFull(const Image& src, Image* dst) {
  float x = src.width < dst->width ? (dst->width - src.width) / 2.f : 0.f;
  float y = src.height < dst->height ? (dst->height - src.height) / 2.f : 0.f;
  BlitOver(src, dst, x, y, 1.f, 255);
}

void StageCompositor::Compose(const StageState& s, Image* out) {
  out->width = stage::kWidth;
  out->height = stage::kHeight;
  out->pixels.assign(static_cast<size_t>(stage::kWidth) * stage::kHeight,
                     0xFF000000u);
  out->has_alpha = false;
  out->premultiplied = true;
  if (auto bg = Graded(s.bg_dir, s.bg, s.lut)) DrawFull(*bg, out);
  std::vector<SpriteState> sprites = s.sprites;
  std::stable_sort(sprites.begin(), sprites.end(),
                   [](const SpriteState& a, const SpriteState& b) {
                     return a.order < b.order;
                   });
  for (const SpriteState& sp : sprites) {
    auto img = Graded("char", sp.image, s.sprite_lut, s.sprite_effect_lut);
    if (!img) continue;
    // Bottom-aligned, centred on the slot x; scale anchored at the feet.
    float scale = std::max(sp.scale, 1) / 256.f;
    float w = img->width * scale, h = img->height * scale;
    float left = sp.center_x() - w / 2.f;
    float top = stage::kHeight - h;
    if (sp.bright != 128) {
      Image tinted = *img;
      for (uint32_t& p : tinted.pixels) p = ApplyBright(p, sp.bright);
      BlitOver(tinted, out, left, top, scale, 255);
    } else {
      BlitOver(*img, out, left, top, scale, 255);
    }
  }
  std::vector<BmpLayer> layers;
  for (const BmpLayer& l : s.layers) {
    if (l.visible && l.alpha > 0) layers.push_back(l);
  }
  std::stable_sort(
      layers.begin(), layers.end(), [](const BmpLayer& a, const BmpLayer& b) {
        return a.layer != b.layer ? a.layer < b.layer : a.slot < b.slot;
      });
  for (const BmpLayer& l : layers) {
    if (auto img = Graded(l.dir, l.image, s.lut)) {
      BlitOver(*img, out, static_cast<float>(l.x), static_cast<float>(l.y),
               l.zoom, l.alpha);
    }
  }
  if (auto cg = Graded("grp", s.cg, s.lut)) DrawFull(*cg, out);
  for (uint32_t& p : out->pixels) p |= 0xFF000000u;
}

}  // namespace wa2
