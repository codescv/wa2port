// Copyright 2026 Google LLC
//
// CPU stage-picture compositor: draws bg -> sprites -> layers -> CG into one
// opaque 1280x720 frame with exact per-pixel `.amp` LUT routing (WA2.exe:
// backgrounds/CG/layers get effect slot 1; sprites get the background's
// B....amp (or time-mode default) then effect slot 2). Animated parts
// (transition crossfade / mask dissolve, F/FB tint, flash, shake) are applied
// per frame by the GPU renderer from StageState. Thread-safe.

#ifndef WA2PORT_CORE_COMPOSITOR_H_
#define WA2PORT_CORE_COMPOSITOR_H_

#include <cstddef>
#include <list>
#include <map>
#include <memory>
#include <mutex>
#include <string>

#include "wa2_core/archive.h"
#include "wa2_core/engine.h"
#include "wa2_core/image.h"

namespace wa2 {

class StageCompositor {
 public:
  explicit StageCompositor(const Assets* assets,
                           size_t cache_bytes = 192u << 20);

  // Composes the static stage picture of `s` into `out` (1280x720, opaque).
  void Compose(const StageState& s, Image* out);

  // Decoded image with up to two LUTs applied in order; nullptr if missing.
  std::shared_ptr<const Image> Graded(const std::string& dir,
                                      const std::string& name,
                                      const std::string& lut1 = "",
                                      const std::string& lut2 = "");
  std::shared_ptr<const AmpLut> Lut(const std::string& name);
  // Dissolve mask `grp/<name>` (optionally mirrored), resized to the stage.
  std::shared_ptr<const GrayImage> Mask(const std::string& name, bool flip_x,
                                        bool flip_y);
  void Clear();
  size_t cached_bytes() const;

 private:
  void Touch(const std::string& key, std::shared_ptr<const Image> img);
  const Assets* assets_;
  size_t budget_;
  mutable std::mutex mu_;
  size_t bytes_ = 0;
  std::list<std::string> lru_;
  struct Slot {
    std::shared_ptr<const Image> img;
    std::list<std::string>::iterator pos;
  };
  std::map<std::string, Slot> images_;
  std::map<std::string, std::shared_ptr<const AmpLut>> luts_;
  std::map<std::string, std::shared_ptr<const GrayImage>> masks_;
};

// Draws a background / CG: native size at the origin, centred when smaller.
void DrawFull(const Image& src, Image* dst);

}  // namespace wa2

#endif  // WA2PORT_CORE_COMPOSITOR_H_
