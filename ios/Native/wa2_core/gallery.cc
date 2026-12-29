// Copyright 2026 Google LLC

#include "wa2_core/gallery.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <set>
#include <utility>

namespace wa2 {
namespace {

std::string StemName(char prefix, int stem) {
  char buf[16];
  std::snprintf(buf, sizeof(buf), "%c%06d", prefix, stem);
  return buf;
}

// `^[vh]\d{6}\.tga$` (case-insensitive) -> canonical lower-case name.
bool CanonicalCgFile(const std::string& raw, std::string* out) {
  std::string s = AsciiLower(raw);
  if (s.size() != 11 || (s[0] != 'v' && s[0] != 'h')) return false;
  for (int i = 1; i <= 6; ++i) {
    if (s[i] < '0' || s[i] > '9') return false;
  }
  if (s.substr(7) != ".tga") return false;
  *out = s;
  return true;
}

std::string StripTga(std::string s) {
  s = AsciiLower(s);
  size_t b = s.find_first_not_of(" \t");
  size_t e = s.find_last_not_of(" \t");
  s = b == std::string::npos ? std::string() : s.substr(b, e - b + 1);
  if (s.size() >= 4 && s.substr(s.size() - 4) == ".tga") s.resize(s.size() - 4);
  return s;
}

// First run of exactly `n` consecutive digits (regex `\d{n}` semantics: the
// first window of n digits).
std::string FindDigits(const std::string& s, size_t n) {
  for (size_t i = 0; i + n <= s.size(); ++i) {
    bool ok = true;
    for (size_t k = 0; k < n; ++k) {
      if (s[i + k] < '0' || s[i + k] > '9') {
        ok = false;
        break;
      }
    }
    if (ok) return s.substr(i, n);
  }
  return std::string();
}

}  // namespace

const char* CgCategoryLabel(CgCategory c) {
  switch (c) {
    case CgCategory::kIc:
      return "ic";
    case CgCategory::kCc:
      return "cc";
    case CgCategory::kOther:
      return "other";
  }
  return "";
}

const std::vector<CgCardRow>& CgCardTable() {
  static const std::vector<CgCardRow>* rows = new std::vector<CgCardRow>{
      {0, CgCategory::kIc, {100100}},
      {1, CgCategory::kIc, {100200}},
      {2, CgCategory::kIc, {100300, 100301}},
      {3, CgCategory::kIc, {100400}},
      {4, CgCategory::kIc, {100500}},
      {5, CgCategory::kIc, {100600}},
      {6, CgCategory::kIc, {102300}},
      {7, CgCategory::kIc, {102500}},
      {8, CgCategory::kIc, {102700}},
      {9, CgCategory::kIc, {100700}},
      {10, CgCategory::kIc, {102600}},
      {11, CgCategory::kIc, {100800, 100801, 100802}},
      {12, CgCategory::kIc, {101000}},
      {13, CgCategory::kIc, {101100}},
      {14, CgCategory::kIc, {103300}},
      {15,
       CgCategory::kIc,
       {101200, 101201, 101202, 101203, 101204, 101205, 101206, 101207}},
      {16, CgCategory::kIc, {101300}},
      {17, CgCategory::kIc, {102400}},
      {18, CgCategory::kIc, {101400}},
      {19, CgCategory::kIc, {101500}},
      {20, CgCategory::kIc, {101600}},
      {21, CgCategory::kIc, {101700, 101701}},
      {22, CgCategory::kIc, {101800}},
      {23, CgCategory::kIc, {101900, 101901}},
      {24, CgCategory::kIc, {102000, 102001}},
      {25, CgCategory::kIc, {102200, 102201, 102202, 102203, 102204}},
      {26, CgCategory::kIc, {103200}},
      {36, CgCategory::kCc, {200000, 200001, 200002}},
      {37, CgCategory::kCc, {200100, 200101, 200102, 200103, 200104}},
      {38, CgCategory::kCc, {200200}},
      {39, CgCategory::kCc, {200300}},
      {40, CgCategory::kCc, {211200, 211201}},
      {41, CgCategory::kCc, {211400}},
      {42, CgCategory::kCc, {200400}},
      {43, CgCategory::kCc, {201800, 201801}},
      {44, CgCategory::kCc, {200500}},
      {45, CgCategory::kCc, {200501}},
      {46, CgCategory::kCc, {200600}},
      {47, CgCategory::kCc, {205600, 205601}},
      {48, CgCategory::kCc, {200700, 200701}},
      {49, CgCategory::kCc, {200201}},
      {50, CgCategory::kCc, {200302}},
      {51, CgCategory::kCc, {200800}},
      {52, CgCategory::kCc, {200801, 200802, 200803, 200804}},
      {53, CgCategory::kCc, {200900, 200901}},
      {54, CgCategory::kCc, {201000, 201001}},
      {55, CgCategory::kCc, {201101, 201100, 201103, 201104, 201102}},
      {56, CgCategory::kCc, {201200}},
      {57, CgCategory::kCc, {201300, 201301}},
      {58, CgCategory::kCc, {201400}},
      {59, CgCategory::kCc, {201500, 201501}},
      {60, CgCategory::kCc, {201600, 201601}},
      {61, CgCategory::kCc, {201700, 201701}},
      {62, CgCategory::kCc, {201900}},
      {63, CgCategory::kCc, {202000}},
      {64, CgCategory::kCc, {202100}},
      {65, CgCategory::kCc, {220000}},
      {66, CgCategory::kCc, {202200, 202201, 202202}},
      {67, CgCategory::kCc, {202300, 202301}},
      {68, CgCategory::kCc, {202400, 202401, 202402}},
      {69, CgCategory::kCc, {202500}},
      {70, CgCategory::kCc, {202600}},
      {71, CgCategory::kCc, {202700, 202701, 202702, 202703, 202704}},
      {72, CgCategory::kCc, {202800, 202801, 202802}},
      {73, CgCategory::kCc, {202900, 202901}},
      {74, CgCategory::kCc, {203000}},
      {75, CgCategory::kCc, {203100}},
      {76, CgCategory::kCc, {203200}},
      {77, CgCategory::kCc, {203300}},
      {78,
       CgCategory::kCc,
       {203400, 203401, 203402, 203403, 203404, 203405, 203406}},
      {79, CgCategory::kCc, {203500}},
      {80, CgCategory::kCc, {203600}},
      {81, CgCategory::kCc, {203700, 203701}},
      {82, CgCategory::kCc, {203800}},
      {83, CgCategory::kCc, {203900, 203901}},
      {84, CgCategory::kCc, {204000, 204001}},
      {85, CgCategory::kCc, {204100, 204101}},
      {86, CgCategory::kCc, {204200}},
      {87, CgCategory::kCc, {204300}},
      {88, CgCategory::kCc, {204400}},
      {89, CgCategory::kCc, {204500}},
      {90, CgCategory::kCc, {204600, 204601}},
      {91, CgCategory::kCc, {204700}},
      {92, CgCategory::kCc, {220400}},
      {93, CgCategory::kCc, {204800}},
      {94, CgCategory::kCc, {211300}},
      {95, CgCategory::kCc, {204900}},
      {96, CgCategory::kCc, {205000, 205001, 205002, 205003}},
      {97, CgCategory::kCc, {205100, 205101, 205102}},
      {98, CgCategory::kCc, {205200, 205201}},
      {99, CgCategory::kCc, {205300, 205301, 205302}},
      {100, CgCategory::kCc, {205400, 205401, 205402}},
      {101, CgCategory::kCc, {205500, 205501}},
      {102, CgCategory::kCc, {205700}},
      {103, CgCategory::kCc, {205800, 205801}},
      {108, CgCategory::kCc, {205900, 205901, 205902, 205903, 205904}},
      {109, CgCategory::kCc, {206000}},
      {110, CgCategory::kCc, {206100, 206101, 206102}},
      {111, CgCategory::kCc, {206200}},
      {112, CgCategory::kCc, {206300}},
      {113, CgCategory::kCc, {206400}},
      {114, CgCategory::kCc, {206500}},
      {115, CgCategory::kCc, {206600, 206601}},
      {116, CgCategory::kCc, {206700, 206800, 206801, 206802}},
      {117, CgCategory::kCc, {206900, 206901}},
      {118, CgCategory::kCc, {207000, 207001, 207002}},
      {119, CgCategory::kCc, {207100}},
      {120, CgCategory::kCc, {207200}},
      {121, CgCategory::kCc, {207300}},
      {122, CgCategory::kCc, {207400}},
      {123, CgCategory::kCc, {220500}},
      {124, CgCategory::kCc, {220100}},
      {125, CgCategory::kCc, {207600}},
      {126, CgCategory::kCc, {220600, 220601}},
      {127, CgCategory::kCc, {208000}},
      {128, CgCategory::kCc, {208100, 208101, 208102}},
      {129, CgCategory::kCc, {208200}},
      {130, CgCategory::kCc, {208300}},
      {131, CgCategory::kCc, {208400}},
      {132, CgCategory::kCc, {208500}},
      {133, CgCategory::kCc, {208600, 208601, 208603, 208602}},
      {134, CgCategory::kCc, {208700, 208702, 208701}},
      {135, CgCategory::kCc, {208800}},
      {136, CgCategory::kCc, {208900}},
      {137, CgCategory::kCc, {209000}},
      {138, CgCategory::kCc, {209100, 209101}},
      {139, CgCategory::kCc, {209200}},
      {140, CgCategory::kCc, {209300}},
      {141, CgCategory::kCc, {209400}},
      {142, CgCategory::kCc, {209500}},
      {143, CgCategory::kCc, {207003, 207004}},
      {144, CgCategory::kCc, {209700}},
      {145, CgCategory::kCc, {209701}},
      {146, CgCategory::kCc, {209702, 209703}},
      {147, CgCategory::kCc, {209800}},
      {148, CgCategory::kCc, {209900, 209901, 209902}},
      {149, CgCategory::kCc, {210000, 210001, 210002}},
      {150, CgCategory::kCc, {210100}},
      {151, CgCategory::kCc, {210200}},
      {152, CgCategory::kCc, {210300, 210301}},
      {153,
       CgCategory::kCc,
       {210400, 210401, 210402, 210403, 210404, 210405, 210406, 210407}},
      {154, CgCategory::kCc, {210500, 210501, 210502, 210503}},
      {155, CgCategory::kCc, {210600, 210601, 210602, 210603, 210604, 210605}},
      {156, CgCategory::kCc, {210700, 210701}},
      {157, CgCategory::kCc, {210800, 210801}},
      {158, CgCategory::kCc, {210900}},
      {159, CgCategory::kCc, {211000, 211001}},
      {160, CgCategory::kCc, {220200, 220201}},
      {161, CgCategory::kCc, {211100}},
  };
  return *rows;
}

bool CgGallery::IsHiddenStem(int stem) {
  static constexpr int kHidden[] = {101301, 101401, 101501, 101601,
                                    102301, 103201, 200301, 220300};
  return std::find(std::begin(kHidden), std::end(kHidden), stem) !=
         std::end(kHidden);
}

bool CgGallery::IsUnlocked(const std::string& name, const SystemData& system) {
  if (system.cg_flags.empty()) return false;
  std::string trimmed = StripTga(name);
  if (trimmed.empty()) return false;
  std::string stem6 = FindDigits(trimmed, 6);
  if (!stem6.empty()) {
    char prefix = trimmed[0] == 'h' ? 'h' : 'v';
    std::string canonical = std::string(1, prefix) + stem6;
    std::string stem5 = stem6.substr(0, 5);
    for (const std::string& raw : system.cg_flags) {
      std::string f = StripTga(raw);
      if (f == canonical || f == stem6 ||
          (f.find(':') != std::string::npos &&
           f.find(stem5) != std::string::npos)) {
        return true;
      }
    }
    return false;
  }
  std::string stem5 = FindDigits(trimmed, 5);
  if (stem5.empty()) stem5 = trimmed;
  for (const std::string& raw : system.cg_flags) {
    std::string f = StripTga(raw);
    if (f == trimmed || f.find(stem5) != std::string::npos) return true;
  }
  return false;
}

bool CgGroup::IsUnlocked(const SystemData& system) const {
  for (const auto& v : variations) {
    if (CgGallery::IsUnlocked(v, system)) return true;
  }
  return CgGallery::IsUnlocked(id, system);
}

int CgGroup::UnlockedCount(const SystemData& system) const {
  int n = 0;
  for (const auto& v : variations)
    n += CgGallery::IsUnlocked(v, system) ? 1 : 0;
  return n;
}

std::string CgGroup::CoverFor(const SystemData& system, bool show_all) const {
  if (variations.empty()) return std::string();
  if (!show_all) {
    for (const auto& v : variations) {
      if (CgGallery::IsUnlocked(v, system)) return v;
    }
  }
  return variations.front();
}

CgGallery CgGallery::FromSources(
    const std::map<std::string, std::string>& sources, bool use_card_table) {
  CgGallery g;
  if (use_card_table) {
    for (const CgCardRow& row : CgCardTable()) {
      CgGroup grp;
      for (int stem : row.stems) {
        std::string v = StemName('v', stem) + ".tga";
        auto it = sources.find(v);
        if (it == sources.end()) continue;
        grp.variations.push_back(v);
        grp.variation_archives[v] = it->second;
        g.variation_archives_[v] = it->second;
      }
      if (grp.variations.empty()) continue;
      grp.id = StemName('v', row.stems.front());
      grp.category = row.category;
      grp.record = row.record;
      g.groups_.push_back(std::move(grp));
    }
    if (!g.groups_.empty()) return g;
  }
  // Fallback: 5-digit stem grouping, hidden stems removed.
  std::map<std::string, std::vector<std::string>> by_group;
  for (const auto& [file, src] : sources) {
    int stem = std::atoi(file.substr(1, 6).c_str());
    if (IsHiddenStem(stem)) continue;
    by_group[file.substr(0, 6)].push_back(file);
    g.variation_archives_[file] = src;
  }
  std::vector<std::string> keys;
  for (const auto& [k, v] : by_group) keys.push_back(k);
  std::stable_sort(keys.begin(), keys.end(),
                   [](const std::string& a, const std::string& b) {
                     std::string sa = a.substr(1, 5), sb = b.substr(1, 5);
                     if (sa != sb) return sa < sb;
                     int pa = a[0] == 'v' ? 0 : 1, pb = b[0] == 'v' ? 0 : 1;
                     if (pa != pb) return pa < pb;
                     return a < b;
                   });
  for (const std::string& k : keys) {
    CgGroup grp;
    grp.id = k;
    char first = k.size() > 1 ? k[1] : '0';
    grp.category = first == '1'                     ? CgCategory::kIc
                   : (first == '2' || first == '3') ? CgCategory::kCc
                                                    : CgCategory::kOther;
    grp.variations = by_group[k];
    std::sort(grp.variations.begin(), grp.variations.end());
    for (const auto& v : grp.variations)
      grp.variation_archives[v] = g.variation_archives_[v];
    g.groups_.push_back(std::move(grp));
  }
  return g;
}

CgGallery CgGallery::FromAssets(const Assets& assets) {
  std::map<std::string, std::string> sources;
  auto record = [&](const std::string& raw, const char* label) {
    std::string c;
    if (CanonicalCgFile(raw, &c)) sources.emplace(c, label);
  };
  for (const auto& [lower, path] : assets.LooseDir("grp")) record(lower, "grp");
  if (const KcapArchive* a = assets.Kcap("patch")) {
    for (const KcapEntry* e : a->files()) record(e->name, "patch.pak");
  }
  if (const KcapArchive* a = assets.Kcap("grp", false)) {
    for (const KcapEntry* e : a->files()) record(e->name, "grp.pak");
  }
  if (const KcapArchive* a = assets.Kcap("grp", true)) {
    for (const KcapEntry* e : a->files()) record(e->name, "IC/grp.pak");
  }
  return FromSources(sources, true);
}

std::vector<const CgGroup*> CgGallery::GroupsFor(
    const CgCategory* category) const {
  std::vector<const CgGroup*> out;
  for (const auto& g : groups_) {
    if (category == nullptr || g.category == *category) out.push_back(&g);
  }
  return out;
}

std::string CgGallery::ArchiveOf(const std::string& variation) const {
  std::string v = AsciiLower(variation);
  if (v.size() < 4 || v.substr(v.size() - 4) != ".tga") v += ".tga";
  auto it = variation_archives_.find(v);
  return it == variation_archives_.end() ? std::string() : it->second;
}

// ---------------------------------------------------------------- BGM

const std::vector<BgmTrack>& BgmTracks() {
  static const std::vector<BgmTrack>* t = new std::vector<BgmTrack>{
      {1, 4, 0, "届かない恋 (introductory chapter Opening Theme)",
       "歌：上原れな / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：松岡純也"},
      {2, 1, 0, "冬の街路樹", "作曲・編曲：衣笠道雄"},
      {3, 2, 0, "Dear Friends", "作曲・編曲：松岡純也"},
      {4, 3, 0, "イルミネーション・タウン", "作曲・編曲：衣笠道雄"},
      {5, 5, 0, "いつか見た景色", "作曲・編曲：松岡純也"},
      {6, 6, 0, "SLAPSTICK STREET", "作曲・編曲：中上和英"},
      {7, 18, 0, "boy meets girl and girl", "作曲・編曲：中上和英"},
      {8, 7, 0, "穏やかに過ぎゆく時", "作曲・編曲：衣笠道雄"},
      {9, 8, 0, "言葉にできない想い", "作曲・編曲：衣笠道雄"},
      {10, 9, 0, "あの頃のように", "作曲：石川真也 / 編曲：松岡純也"},
      {11, 10, 0, "静かな冬の夜", "作曲・編曲：松岡純也"},
      {12, 11, 0, "一途な心", "作曲・編曲：衣笠道雄"},
      {13, 12, 0, "氷の刃", "作曲・編曲：衣笠道雄"},
      {14, 13, 0, "本当の、嘘", "作曲・編曲：衣笠道雄"},
      {15, 14, 0, "WINTER VACATION", "作曲：石川真也 / 編曲：衣笠道雄"},
      {16, 15, 0, "聖夜", "作曲：石川真也 / 編曲：衣笠道雄"},
      {17, 16, 0, "綺麗で儚いもの", "作曲・編曲：松岡純也"},
      {18, 17, 0, "FILL YOU", "作曲：石川真也 / 編曲：衣笠道雄"},
      {19, 27, 0, "POWDER SNOW PIANO 2010", "作曲：下川直哉 / 編曲：松岡純也"},
      {20, 33, 0, "POWDER SNOW PIANO ～kazusa～",
       "作曲：下川直哉 / 編曲：松岡純也"},
      {21, 32, 0, "POWDER SNOW Guitar solo", "作曲：下川直哉 / 編曲：松岡純也"},
      {22, 28, 0, "深愛",
       "歌：小木曽雪菜 / 作詞：水樹奈々 / 作曲：上松範康(Elements Garden) / "
       "編曲：松岡純也"},
      {23, 19, 0, "WHITE ALBUM Live at Campus Fes",
       "歌：小木曽雪菜 / 作詞：森川由綺 / 作曲：石川真也 / "
       "編曲：冬馬かずさ・飯塚武也"},
      {24, 20, 0, "SOUND OF DESTINY Live at Campus Fes",
       "歌：小木曽雪菜 / 作詞：須谷尚子 / 作曲：中上和英 / "
       "編曲：冬馬かずさ・飯塚武也"},
      {25, 21, 0, "届かない恋 Live at Campus Fes",
       "歌：小木曽雪菜 / 作詞：北原春希 / 作曲・編曲：冬馬かずさ"},
      {26, 26, 0, "After All ～綴る想い～ instrumental",
       "作曲：石川真也 / 編曲：衣笠道雄"},
      {27, 29, 0, "After All ～綴る想い～",
       "歌：上原れな / 作詞：未海 / 作曲：石川真也 / 編曲：衣笠道雄"},
      {28, 23, 0, "Twinkle Snow instrumental",
       "作曲：松岡純也 / 編曲：衣笠道雄"},
      {29, 24, 0, "Twinkle Snow Piano quartet", "作曲・編曲：松岡純也"},
      {30, 22, 0, "Twinkle Snow",
       "歌：津田朱里 / 作詞：須谷尚子 / 作曲：松岡純也 / 編曲：衣笠道雄"},
      {31, 34, 0, "届かない恋 (Full Version)",
       "歌：上原れな / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：松岡純也"},
      {32, 60, 1, "幸せな記憶",
       "歌：上原れな / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：衣笠道雄"},
      {33, 31, 1, "Extended Winter", "作曲・編曲：衣笠道雄"},
      {34, 40, 1, "吐露", "作曲・編曲：衣笠道雄"},
      {35, 41, 1, "Snowfalls", "作曲・編曲：石川真也"},
      {36, 42, 1, "キャンドルライト", "作曲・編曲：衣笠道雄"},
      {37, 43, 1, "Honesty", "作曲・編曲：松岡純也"},
      {38, 44, 1, "Answer", "作曲・編曲：衣笠道雄"},
      {39, 45, 1, "最後に残るもの", "作曲・編曲：松岡純也"},
      {40, 46, 1, "溶け合う心", "作曲・編曲：石川真也"},
      {41, 47, 1, "誰かが傷ついても", "作曲・編曲：松岡純也"},
      {42, 69, 1, "届かない恋 Valentine Live",
       "歌：小木曽雪菜 / 作詞：北原春希 / 作曲：冬馬かずさ / 編曲：北原春希"},
      {43, 74, 1, "届かない恋 song by Chiaki",
       "歌：和泉千晶 / 作詞：北原春希 / 作曲・編曲：冬馬かずさ"},
      {44, 52, 1, "優しい嘘 instrumental", "作曲・編曲：松岡純也"},
      {45, 53, 1, "優しい嘘 Piano", "作曲・編曲：松岡純也"},
      {46, 61, 1, "優しい嘘",
       "歌：上原れな / 作詞：須谷尚子 / 作曲・編曲：松岡純也"},
      {47, 50, 1, "愛する心 instrumental", "作曲・編曲：衣笠道雄"},
      {48, 51, 1, "愛する心 Music Box", "作曲・編曲：衣笠道雄"},
      {49, 62, 1, "愛する心",
       "歌：津田朱里 / 作詞：須谷尚子 / 作曲・編曲：衣笠道雄"},
      {50, 63, 1, "届かない恋 (coda Opening Theme)",
       "歌：上原れな / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：松岡純也"},
      {51, 67, 1, "Routes",
       "歌：小木曽雪菜 / 作詞：須谷尚子 / 作曲：M.I.S.N. / 編曲：松岡純也"},
      {52, 68, 1, "あなたを想いたい",
       "歌：小木曽雪菜 / 作詞：須谷尚子 / 作曲：石川真也 / 編曲：松岡純也"},
      {53, 70, 1, "POWDER SNOW (弾き語り)",
       "歌：小木曽雪菜 / 作詞：須谷尚子 / 作曲：下川直哉 / 編曲：小木曽雪菜"},
      {54, 71, 1, "幸せな記憶 Piano", "作曲：石川真也 / 編曲：松岡純也"},
      {55, 54, 1, "時の魔法 instrumental", "作曲：下川直哉 / 編曲：衣笠道雄"},
      {56, 55, 1, "時の魔法 Piano", "作曲：下川直哉 / 編曲：衣笠道雄"},
      {57, 64, 1, "時の魔法",
       "歌：小木曽雪菜 / 作詞：北原春希 / 作曲・編曲：冬馬かずさ"},
      {58, 58, 1, "心はいつもあなたのそばに instrumental",
       "作曲：下川直哉 / 編曲：衣笠道雄"},
      {59, 59, 1, "心はいつもあなたのそばに Piano",
       "作曲：下川直哉 / 編曲：衣笠道雄"},
      {60, 66, 1, "心はいつもあなたのそばに",
       "歌：津田朱里 / 作詞：須谷尚子 / 作曲：下川直哉 / 編曲：衣笠道雄"},
      {61, 56, 1, "closing instrumental", "作曲：下川直哉 / 編曲：衣笠道雄"},
      {62, 57, 1, "closing Acoustic Guitar", "作曲：下川直哉 / 編曲：衣笠道雄"},
      {63, 65, 1, "closing",
       "歌：上原れな / 作詞：下川直哉・須谷尚子 / 作曲：下川直哉 / "
       "編曲：衣笠道雄"},
  };
  return *t;
}

bool BgmTrack::IsUnlocked(const SystemData& system) const {
  auto flag = [&](int i) { return system.Gflag(i) != 0; };
  if (bgm_id == 21) {
    return flag(121) || flag(135) || system.bgm_flags.count(21) ||
           system.bgm_flags.count(35);
  }
  if (bgm_id == 34 && flag(104) && flag(163)) return true;
  return flag(100 + bgm_id) || system.bgm_flags.count(bgm_id);
}

int BgmTrack::EffectiveBgmId(const SystemData& system) const {
  if (bgm_id == 21 && (system.Gflag(135) != 0 || system.bgm_flags.count(35))) {
    return 35;
  }
  return bgm_id;
}

void ApplyBgmAutoUnlocks(SystemData* system) {
  if (system->Gflag(104) != 0 && system->Gflag(163) != 0)
    system->SetGflag(134, 1);
}

// ---------------------------------------------------------------- replay

const char* ReplayCategoryLabel(ReplayCategory c) {
  switch (c) {
    case ReplayCategory::kIc:
      return "ic";
    case ReplayCategory::kCc:
      return "cc";
    case ReplayCategory::kCoda:
      return "coda";
  }
  return "";
}

const std::vector<ReplayEntry>& ReplayEntries() {
  static const std::vector<ReplayEntry>* e = new std::vector<ReplayEntry>{
      {1, "1012_030_2", 80, 101700, ReplayCategory::kIc, "冬馬かずさ",
       "冬马和纱", "初めての、きっと最後の裏切り",
       "最初的、也一定是最后的背叛"},
      {2, "2031", 300, 200800, ReplayCategory::kCc, "小木曽雪菜", "小木曾雪菜",
       "初めての、きっと最後の贖罪", "最初的、也一定是最后的赎罪"},
      {3, "2031", 301, 201200, ReplayCategory::kCc, "小木曽雪菜", "小木曾雪菜",
       "寒いの嫌い。狭いの好き", "讨厌寒冷。喜欢狭窄"},
      {4, "2031", 302, 201700, ReplayCategory::kCc, "小木曽雪菜", "小木曾雪菜",
       "根暗で、恨みがましくて、エッチな女の子", "腹黑且令人怨恨的好色女"},
      {5, "2312", 303, 202200, ReplayCategory::kCc, "杉浦小春", "杉浦小春",
       "あなただけのビッチ", "只成为你的菜"},
      {6, "2313", 304, 202400, ReplayCategory::kCc, "杉浦小春", "杉浦小春",
       "独り占めの週末", "独占的周末"},
      {7, "2313", 305, 202700, ReplayCategory::kCc, "杉浦小春", "杉浦小春",
       "可愛くて、そして残酷な嘘", "可爱、并且残酷的谎言"},
      {8, "2401", 306, 203400, ReplayCategory::kCc, "和泉千晶", "和泉千晶",
       "身代わりはサンタクロース", "圣诞play"},
      {9, "2402", 307, 203500, ReplayCategory::kCc, "和泉千晶", "和泉千晶",
       "温かな泥沼", "温婉的泥沼"},
      {10, "2402", 308, 203800, ReplayCategory::kCc, "和泉千晶", "和泉千晶",
       "冬休みの終わり、楽園の終わり", "冬休的结束、乐园的结束"},
      {11, "2504", 309, 204900, ReplayCategory::kCc, "風岡麻理", "风冈麻理",
       "すれ違いと逆恨みと最低な過ち", "交错与反怨与最低级的过失"},
      {12, "2507", 310, 205100, ReplayCategory::kCc, "風岡麻理", "风冈麻理",
       "淑女の先走りすぎな嗜み", "淑女那爱抢先的嗜好"},
      {13, "2511", 311, 205300, ReplayCategory::kCc, "風岡麻理", "风冈麻理",
       "覆せない主従関係（但しベッドの中）", "无法推翻的主从关系（床上例外）"},
      {14, "2513", 312, 205500, ReplayCategory::kCc, "風岡麻理", "风冈麻理",
       "身代わりが先か、別れが先か", "是替身在先、还是分别在先"},
      {15, "3001", 313, 205900, ReplayCategory::kCoda, "小木曽雪菜",
       "小木曾雪菜", "いつまでも熱いままで", "永远如此热下去"},
      {16, "3015", 314, 206500, ReplayCategory::kCoda, "冬馬かずさ", "冬马和纱",
       "激情の、あってはならない理由", "激情、不需要理由"},
      {17, "3210", 315, 208400, ReplayCategory::kCoda, "小木曽雪菜",
       "小木曾雪菜", "すべてを捧げられるひと", "奉献出所有的一切"},
      {18, "3901", 316, 207003, ReplayCategory::kCoda, "冬馬かずさ", "冬马和纱",
       "ふたたびの裏切り、崩壊の序曲", "再次的背叛、崩坏的序曲"},
      {19, "3902", 317, 209800, ReplayCategory::kCoda, "冬馬かずさ", "冬马和纱",
       "三人で…", "三人游…"},
      {20, "3902", 318, 209900, ReplayCategory::kCoda, "冬馬かずさ", "冬马和纱",
       "本気過ぎる嘘", "太过真实的谎言"},
      {21, "3904", 319, 210200, ReplayCategory::kCoda, "冬馬かずさ", "冬马和纱",
       "誰かに見られてしまえたならば", "会被别人看到的…"},
      {22, "3906", 320, 210500, ReplayCategory::kCoda, "冬馬かずさ", "冬马和纱",
       "世界でたったふたりの獣", "孤寂的世界、两只野兽"},
      {23, "3907", 321, 210600, ReplayCategory::kCoda, "冬馬かずさ", "冬马和纱",
       "全てを、俺のものに", "全部成为我的所有"},
      {24, "3907", 322, 210800, ReplayCategory::kCoda, "冬馬かずさ", "冬马和纱",
       "一生の、けれど一晩だけの誓い", "一生、却也仅限一晚的誓言"},
  };
  return *e;
}

const ReplayEntry* ReplayBySlot(int slot) {
  const auto& all = ReplayEntries();
  if (slot < 1 || static_cast<size_t>(slot) > all.size()) return nullptr;
  return &all[static_cast<size_t>(slot) - 1];
}

std::string ReplayEntry::ThumbFile() const {
  char buf[24];
  std::snprintf(buf, sizeof(buf), "tv%06d.tga", thumb_cg);
  return buf;
}

std::string ReplayEntry::CgFile() const {
  char buf[24];
  std::snprintf(buf, sizeof(buf), "v%06d.tga", thumb_cg);
  return buf;
}

std::string ReplayEntry::ResolveThumbnail(const Assets& assets) const {
  if (assets.Exists("grp", ThumbFile())) return ThumbFile();
  if (assets.Exists("grp", CgFile())) return CgFile();
  return std::string();
}

}  // namespace wa2
