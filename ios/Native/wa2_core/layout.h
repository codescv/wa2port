// Copyright 2026 Google LLC
//
// Pure layout geometry shared by the SwiftUI host and the unit tests:
// landscape message window / NOVEL page (`MessageLayout`, 1280x720 stage px),
// the Split-Stage Theater portrait reading deck (`DeckLayout`, dp), font
// scaling presets (`TextScale`), bilingual display modes and the quick-bar
// key sets for landscape ADV / NOVEL and the portrait thumb dock.

#ifndef WA2PORT_CORE_LAYOUT_H_
#define WA2PORT_CORE_LAYOUT_H_

#include <string>
#include <utility>
#include <vector>

namespace wa2 {

namespace message_layout {
inline constexpr float kStageW = 1280.f;
inline constexpr float kStageH = 720.f;
inline constexpr float kMainPx = 30.f;
inline constexpr float kSecondaryPx = 22.f;
inline constexpr float kNamePx = 25.f;
inline constexpr float kTwoColPx = 28.f;
inline constexpr float kTwoColMaxChars = 19.f;
inline constexpr float kSingleMaxChars = 34.f;
inline constexpr float kNovelTwoColPx = 26.f;
inline constexpr float kLinePitch = 1.5f;
inline constexpr float kAdvLeft = 0.05f;
inline constexpr float kAdvRight = 0.95f;
inline constexpr float kAdvTop = 0.715f;
inline constexpr float kAdvBottom = 0.975f;
inline constexpr float kAdvPad = 22.f;
inline constexpr float kAdvColGap = 30.f;
inline constexpr float kAdvTopMin = 0.56f;
inline constexpr int kAdvMinLines = 3;
inline constexpr int kAdvTwoColLines = 4;
inline constexpr float kAdvFitMargin = 1.f;
inline constexpr float kNovelLeft = 0.08f;
inline constexpr float kNovelWidth = 0.84f;
inline constexpr float kNovelColGap = 36.f;
inline constexpr float kNovelMinChars = 8.f;

float LineCap(float avail_px, float size_px, float max_chars);
float BalancedCap(float chars, float max_chars);
float AdvTextAvail(float top_frac);
float AdvTop(float text_scale, bool two_col);
float AdvColumnGapFor(float glyph_px);
float AdvSingleWidth();
float AdvColumnWidthFor(float glyph_px);
float AdvColumnGap(float text_scale);
float AdvColumnWidth(float text_scale);
float NovelColumnWidth(float width, float scale);
float NovelLineCap(float width, float scale);
}  // namespace message_layout

namespace deck_layout {
inline constexpr float kDeckScale = 412.f / 720.f;
inline constexpr float kStackedGapDp = 18.f;
inline constexpr float kDeckGapDp = 20.f;
inline constexpr float kDeckSideDp = 16.f;
inline constexpr float kDeckBottomDp = 8.f;
inline constexpr float kChoiceGapDp = 8.f;
inline constexpr float kPromptMaxFrac = 0.45f;
inline constexpr int kDeckLines = 3;
inline constexpr int kPromptLines = 2;
inline constexpr int kNovelMinParagraphLines = 3;
inline constexpr float kHudHeightDp = 48.f;

enum class BothMode { kTwoCol, kStacked };

float Em(float stage_px, float text_scale, float s = kDeckScale);
float Pad(float s = kDeckScale);
float TextWidth(float frame_width, float s = kDeckScale);
float CapWidth(float text_width, float em, float s = kDeckScale);
float LineCap(float text_width, float em, float s = kDeckScale);
float ColumnGap(float text_scale, float s = kDeckScale);
BothMode ChooseBothMode(float text_width, float text_scale,
                        float s = kDeckScale);
float MinDeckDp(float text_scale, bool stacked);
float PromptDeckDp(float text_scale, bool stacked);
float PromptHeight(float deck_height, float text_scale, bool stacked);
float TextAvail(float frame_height, float s = kDeckScale);
int NovelCapacityLines(float frame_height, float text_scale);
int NovelParagraphCapacity(float frame_height, float text_scale);

// Split-Stage Theater portrait frame: full uncropped 16:9 stage below the
// top inset, reading deck below it, 48 dp thumb dock at the bottom.
struct PortraitFrame {
  float stage_x = 0, stage_y = 0, stage_w = 0, stage_h = 0;
  float deck_x = 0, deck_y = 0, deck_w = 0, deck_h = 0;
  float hud_y = 0, hud_h = 0;
};
PortraitFrame ComputePortraitFrame(float width, float height, float inset_top,
                                   float inset_bottom);
}  // namespace deck_layout

namespace text_scale {
inline constexpr int kMin = 70;
inline constexpr int kMax = 150;
inline constexpr int kDefault = 100;
inline constexpr int kStep = 5;
const std::vector<std::pair<int, std::string>>& Presets();
int Clamp(int percent);
float Factor(int percent);
std::string PresetLabel(int percent);  // "" when not a preset
int NextPreset(int percent);
int Step(int percent, bool up);
}  // namespace text_scale

// 3-way language display (`DisplayLang`), with the 2-state JP <-> BOTH
// quick toggle (`toggleJpBoth`).
enum class DisplayLang { kJp, kCn, kBoth };
DisplayLang ToggleJpBoth(DisplayLang lang);
DisplayLang CycleLang(DisplayLang lang);
const char* DisplayLangLabel(DisplayLang lang);

// Orientation preference; layout itself is always driven by the measured
// window (`portrait = height > width`).
enum class OrientationMode { kPortrait, kLandscape, kAuto };
bool IsPortraitWindow(float width, float height);

// Quick-bar key sets (QuickBar.kt): 6 keys in landscape ADV, 8 in voiced
// landscape NOVEL, 7 in the portrait bottom thumb dock.
enum class QuickKey {
  kLog,
  kAuto,
  kSkip,
  kAi,
  kVoice,
  kLang,
  kQuickSave,
  kMenu
};
std::vector<QuickKey> QuickBarKeys(bool portrait, bool novel_mode,
                                   bool has_voice);
const char* QuickKeyLabel(QuickKey key);

}  // namespace wa2

#endif  // WA2PORT_CORE_LAYOUT_H_
