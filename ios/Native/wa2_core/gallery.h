// Copyright 2026 Google LLC
//
// Gallery catalogs lifted from WA2.exe: the 149-card CG table (.data
// 0x4c01b0), the 63-track BGM Gallery (.data 0x4c1dd0, 0x428400) and the
// 24-slot Scene Replay table (.data 0x4c1bf0, launched through `9999.bnr`),
// all unlocked from SystemData (gflags / cgFlags).

#ifndef WA2PORT_CORE_GALLERY_H_
#define WA2PORT_CORE_GALLERY_H_

#include <map>
#include <string>
#include <vector>

#include "wa2_core/archive.h"
#include "wa2_core/engine.h"

namespace wa2 {

enum class CgCategory { kIc, kCc, kOther };
const char* CgCategoryLabel(CgCategory c);

struct CgCardRow {
  int record;
  CgCategory category;
  std::vector<int> stems;
};
// The exact 149-card WA2.exe table (272 variation ids).
const std::vector<CgCardRow>& CgCardTable();

struct CgGroup {
  std::string id;  // "v100100"
  CgCategory category = CgCategory::kOther;
  std::vector<std::string> variations;  // "v100100.tga"
  std::map<std::string, std::string> variation_archives;
  int record = -1;
  bool IsUnlocked(const SystemData& system) const;
  int UnlockedCount(const SystemData& system) const;
  std::string CoverFor(const SystemData& system, bool show_all) const;
};

class CgGallery {
 public:
  // Indexes event CGs across loose grp/, patch.pak, grp.pak and IC/grp.pak
  // organised by the card table (falls back to 5-digit stem grouping).
  static CgGallery FromAssets(const Assets& assets);
  static CgGallery FromSources(
      const std::map<std::string, std::string>& sources,
      bool use_card_table = true);
  const std::vector<CgGroup>& groups() const { return groups_; }
  std::vector<const CgGroup*> GroupsFor(const CgCategory* category) const;
  std::string ArchiveOf(const std::string& variation) const;
  // Whether a variation or stem (`v100100`, `v100100.tga`, `v10010`) is seen.
  static bool IsUnlocked(const std::string& name, const SystemData& system);
  // 8 archive files that belong to no card and stay hidden.
  static bool IsHiddenStem(int stem);

 private:
  std::vector<CgGroup> groups_;
  std::map<std::string, std::string> variation_archives_;
};

struct BgmTrack {
  int slot;    // 1..63
  int bgm_id;  // BGM_%03d
  int page;    // 0 = Page 1 (IC), 1 = Page 2 (CC / Coda)
  const char* title_jp;
  const char* credits_jp;
  // gflags[100 + id] (+ special rules for #25 and #31, WA2.exe 0x428453).
  bool IsUnlocked(const SystemData& system) const;
  // Slot #25 plays BGM_035 once gflags[135] is set (0x428b49).
  int EffectiveBgmId(const SystemData& system) const;
};
const std::vector<BgmTrack>& BgmTracks();
// Unlocks BGM_034 (Full Version) when both OPs (104, 163) are unlocked.
void ApplyBgmAutoUnlocks(SystemData* system);

enum class ReplayCategory { kIc, kCc, kCoda };
const char* ReplayCategoryLabel(ReplayCategory c);

struct ReplayEntry {
  int slot;  // 1..24 = GetReplayMode()
  const char* script;
  int gflag;
  int thumb_cg;
  ReplayCategory category;
  const char* heroine_jp;
  const char* heroine_cn;
  const char* title_jp;
  const char* title_cn;
  bool IsUnlocked(const SystemData& system) const {
    return system.Gflag(gflag) != 0;
  }
  std::string ThumbFile() const;  // tv%06d.tga (272x160)
  std::string CgFile() const;     // v%06d.tga
  std::string ResolveThumbnail(const Assets& assets) const;
};
const std::vector<ReplayEntry>& ReplayEntries();
const ReplayEntry* ReplayBySlot(int slot);

}  // namespace wa2

#endif  // WA2PORT_CORE_GALLERY_H_
