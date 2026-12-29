// Copyright 2026 Google LLC

#include "wa2_core/layout.h"

#include <algorithm>
#include <cmath>

namespace wa2 {
namespace message_layout {

float LineCap(float avail_px, float size_px, float max_chars) {
  if (size_px <= 0.f) return max_chars;
  return std::min(max_chars, std::max(std::floor(avail_px / size_px), 1.f));
}

float BalancedCap(float chars, float max_chars) {
  if (max_chars <= 0.f || chars <= max_chars) return max_chars;
  float lines = std::ceil(chars / max_chars);
  float even = std::ceil(chars / lines);
  float last_with_slack = chars - (lines - 1.f) * (even + 1.f);
  float slack = last_with_slack >= std::max(4.f, even / 2.f) ? 1.f : 0.f;
  return std::min(max_chars, even + slack);
}

float AdvTextAvail(float top_frac) {
  float top = top_frac * kStageH;
  float bottom = kAdvBottom * kStageH;
  float text_top = top + kAdvPad * 1.25f;
  return bottom - kAdvPad * 0.6f - text_top;
}

float AdvTop(float text_scale, bool two_col) {
  int lines = two_col ? kAdvTwoColLines : kAdvMinLines;
  float glyph = two_col ? kTwoColPx : kMainPx;
  float need = lines * kLinePitch * glyph * text_scale + kAdvFitMargin;
  float top = (kAdvBottom * kStageH - kAdvPad * 0.6f - kAdvPad * 1.25f - need) /
              kStageH;
  return std::clamp(top, kAdvTopMin, kAdvTop);
}

float AdvColumnGapFor(float glyph_px) {
  return kAdvColGap * std::max(1.f, glyph_px / kTwoColPx);
}

float AdvSingleWidth() {
  return (kAdvRight - kAdvLeft) * kStageW - kAdvPad * 2;
}

float AdvColumnWidthFor(float glyph_px) {
  return (AdvSingleWidth() - AdvColumnGapFor(glyph_px)) / 2.f;
}

float AdvColumnGap(float text_scale) {
  return AdvColumnGapFor(kTwoColPx * text_scale);
}
float AdvColumnWidth(float text_scale) {
  return AdvColumnWidthFor(kTwoColPx * text_scale);
}

float NovelColumnWidth(float width, float scale) {
  return (width - kNovelColGap * std::max(scale, 0.01f)) / 2.f;
}

float NovelLineCap(float width, float scale) {
  float size = kNovelTwoColPx * scale;
  if (size <= 0.f) return kTwoColMaxChars;
  return std::max(std::floor(NovelColumnWidth(width, scale) / size),
                  kNovelMinChars);
}

}  // namespace message_layout

namespace deck_layout {

float Em(float stage_px, float text_scale, float s) {
  return stage_px * s * text_scale;
}
float Pad(float s) { return message_layout::kAdvPad * s; }
float TextWidth(float frame_width, float s) {
  return frame_width - 2.f * Pad(s);
}
float CapWidth(float text_width, float em, float s) {
  return text_width - std::max(0.f, em - Pad(s));
}
float LineCap(float text_width, float em, float s) {
  return message_layout::LineCap(CapWidth(text_width, em, s), em,
                                 message_layout::kSingleMaxChars);
}
float ColumnGap(float text_scale, float s) {
  return message_layout::AdvColumnGap(text_scale) * s;
}

BothMode ChooseBothMode(float text_width, float text_scale, float s) {
  float em = Em(message_layout::kTwoColPx, text_scale, s);
  float col_w = (text_width - ColumnGap(text_scale, s)) / 2.f;
  return col_w >= message_layout::kTwoColMaxChars * em ? BothMode::kTwoCol
                                                       : BothMode::kStacked;
}

namespace {
float BlockHeight(int lines, float em) {
  return lines * message_layout::kLinePitch * em;
}
float BlockEm(float text_scale, bool stacked, float s) {
  return Em(stacked ? message_layout::kTwoColPx : message_layout::kMainPx,
            text_scale, s);
}
}  // namespace

float MinDeckDp(float text_scale, bool stacked) {
  float s = kDeckScale;
  float em = BlockEm(text_scale, stacked, s);
  float name_overhang = 0.55f * message_layout::kNamePx * 1.5f * s * text_scale;
  float chrome = (1.25f + 0.6f) * Pad(s);
  float second = stacked ? kStackedGapDp + BlockHeight(kDeckLines, em) : 0.f;
  return kDeckGapDp + name_overhang + chrome + BlockHeight(kDeckLines, em) +
         second + kDeckBottomDp;
}

float PromptDeckDp(float text_scale, bool stacked) {
  float s = kDeckScale;
  float em = BlockEm(text_scale, stacked, s);
  float chrome = (1.25f + 0.6f) * Pad(s);
  float second = stacked ? kStackedGapDp + BlockHeight(kPromptLines, em) : 0.f;
  return chrome + BlockHeight(kPromptLines, em) + second;
}

float PromptHeight(float deck_height, float text_scale, bool stacked) {
  return std::min(kPromptMaxFrac * deck_height,
                  PromptDeckDp(text_scale, stacked));
}

float TextAvail(float frame_height, float s) {
  return frame_height - (1.25f + 0.6f) * Pad(s);
}

int NovelCapacityLines(float frame_height, float text_scale) {
  float pitch = message_layout::kLinePitch *
                Em(message_layout::kNovelTwoColPx, text_scale);
  if (pitch <= 0.f) return 0;
  return std::max(
      0, static_cast<int>(std::floor(TextAvail(frame_height) / pitch)));
}

int NovelParagraphCapacity(float frame_height, float text_scale) {
  return NovelCapacityLines(frame_height, text_scale) / kNovelMinParagraphLines;
}

PortraitFrame ComputePortraitFrame(float width, float height, float inset_top,
                                   float inset_bottom) {
  PortraitFrame f;
  f.stage_x = 0;
  f.stage_y = inset_top;
  f.stage_w = width;
  f.stage_h = width * 9.f / 16.f;
  f.hud_h = kHudHeightDp;
  f.hud_y = height - inset_bottom - kHudHeightDp;
  f.deck_x = kDeckSideDp;
  f.deck_w = std::max(0.f, width - 2 * kDeckSideDp);
  f.deck_y = f.stage_y + f.stage_h + kDeckGapDp;
  f.deck_h = std::max(0.f, f.hud_y - kDeckBottomDp - f.deck_y);
  return f;
}

}  // namespace deck_layout

namespace text_scale {

const std::vector<std::pair<int, std::string>>& Presets() {
  static const auto* p =
      new std::vector<std::pair<int, std::string>>{{85, "small"},
                                                   {100, "standard"},
                                                   {115, "medium"},
                                                   {130, "large"},
                                                   {145, "xlarge"}};
  return *p;
}

int Clamp(int percent) { return std::clamp(percent, kMin, kMax); }
float Factor(int percent) { return Clamp(percent) / 100.f; }

std::string PresetLabel(int percent) {
  for (const auto& [p, l] : Presets()) {
    if (p == percent) return l;
  }
  return std::string();
}

int NextPreset(int percent) {
  for (const auto& [p, l] : Presets()) {
    if (p > percent) return p;
  }
  return Presets().front().first;
}

int Step(int percent, bool up) {
  int p = Clamp(percent);
  int next =
      up ? (p / kStep + 1) * kStep : ((p + kStep - 1) / kStep - 1) * kStep;
  return Clamp(next);
}

}  // namespace text_scale

DisplayLang ToggleJpBoth(DisplayLang lang) {
  return lang == DisplayLang::kBoth ? DisplayLang::kJp : DisplayLang::kBoth;
}

DisplayLang CycleLang(DisplayLang lang) {
  switch (lang) {
    case DisplayLang::kJp:
      return DisplayLang::kCn;
    case DisplayLang::kCn:
      return DisplayLang::kBoth;
    case DisplayLang::kBoth:
      return DisplayLang::kJp;
  }
  return DisplayLang::kJp;
}

const char* DisplayLangLabel(DisplayLang lang) {
  switch (lang) {
    case DisplayLang::kJp:
      return "jp";
    case DisplayLang::kCn:
      return "cn";
    case DisplayLang::kBoth:
      return "both";
  }
  return "";
}

bool IsPortraitWindow(float width, float height) { return height > width; }

std::vector<QuickKey> QuickBarKeys(bool portrait, bool novel_mode,
                                   bool has_voice) {
  if (portrait) {
    return {QuickKey::kLog, QuickKey::kAuto, QuickKey::kSkip,
            QuickKey::kAi,  QuickKey::kLang, QuickKey::kQuickSave,
            QuickKey::kMenu};
  }
  std::vector<QuickKey> keys = {QuickKey::kAuto, QuickKey::kSkip,
                                QuickKey::kLog};
  bool shows_ai = novel_mode;  // showsAiKey = isNovelMode || portrait
  bool shows_voice = novel_mode && has_voice;
  if (shows_ai) keys.push_back(QuickKey::kAi);
  if (shows_voice) keys.push_back(QuickKey::kVoice);
  keys.push_back(QuickKey::kLang);
  keys.push_back(QuickKey::kQuickSave);
  keys.push_back(QuickKey::kMenu);
  return keys;
}

const char* QuickKeyLabel(QuickKey key) {
  switch (key) {
    case QuickKey::kLog:
      return "LOG";
    case QuickKey::kAuto:
      return "AUTO";
    case QuickKey::kSkip:
      return "SKIP";
    case QuickKey::kAi:
      return "✨ AI";
    case QuickKey::kVoice:
      return "🔊";
    case QuickKey::kLang:
      return "日⇄双";
    case QuickKey::kQuickSave:
      return "Q.SAVE";
    case QuickKey::kMenu:
      return "MENU";
  }
  return "";
}

}  // namespace wa2
