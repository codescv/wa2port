// Copyright 2026 Google LLC
//
// Text layer: WA2.exe font cell map (0x401050 / .rdata 0x4a14b8), the
// Shift-JIS-aware scenario token parser (`\n`, `\k`, `<R base|reading>`,
// `<Wn>`, `<Fnn ...>`, `<S ...>`), and the bilingual decoder (JP = CP932,
// CN = pseudo-SJIS cell indices into CK-GAL's `fon.pak` atlas).

#ifndef WA2PORT_CORE_TEXT_H_
#define WA2PORT_CORE_TEXT_H_

#include <cstddef>
#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <vector>

namespace wa2 {

// Engine code -> glyph-atlas cell (59 ranges, 7655 cells, col = cell % 80).
namespace fontmap {
inline constexpr int kCells = 7680;
inline constexpr int kCellsPerRow = 80;
inline constexpr int kKanjiStart = 748;  // 0x889F
inline constexpr int kNoGlyphCell = 7655;
bool IsLeadByte(int b);
// Single byte 0x80..0xFF -> 0xFF00 | b (half-width kana).
int Code16(int code);
// Cell for an engine code, or -1 when unmapped.
int CellOf(int code);
// Code occupying `cell` (half-width kana as 0xB1..0xDD), or -1.
int CodeOf(int cell);
int MappedCells();
int CellX(int cell, int cell_size);
int CellY(int cell, int cell_size);
}  // namespace fontmap

// One parsed item of a scenario token. Codes are raw engine codes (single
// byte or `lead << 8 | trail`).
struct TextItem {
  enum class Kind { kRun, kRuby, kNewLine, kPageBreak, kWait };
  Kind kind = Kind::kRun;
  std::vector<int> codes;    // run glyphs / ruby base
  std::vector<int> reading;  // ruby reading
  int size = 0;              // <Fnn> font size, 0 = default
  char style = ' ';
  int wait = 0;
  bool wait_lower = false;
};

struct RichText {
  std::vector<TextItem> items;
  bool empty() const { return items.empty(); }
  std::vector<int> BaseCodes() const;
};

// Parses one `.txt` token. Accepts trail byte 0x7F (CK-GAL CN text);
// markup is only recognised on lead positions.
RichText ParseScenarioText(const uint8_t* bytes, size_t size);
inline RichText ParseScenarioText(std::string_view s) {
  return ParseScenarioText(reinterpret_cast<const uint8_t*>(s.data()),
                           s.size());
}

enum class TextLang { kJp, kCn };

// A furigana annotation over a plain decoded string (UTF-16 offsets, matching
// Swift `String.utf16` / Java `String` indices used by the AI pack spans).
struct ScriptRuby {
  int start = 0;
  int end = 0;
  std::string reading;
};

// Converts codes to UTF-8 for either language.
class TextDecoder {
 public:
  TextDecoder();
  // JP table: engine code -> UTF-8 (built by the host from CP932). Codes not
  // present fall back to ASCII / `〓`.
  void SetCp932Table(std::map<int, std::string> table);
  // CN: `cn_cells.tsv` (`cell<TAB>U+XXXX...`) + optional render remap.
  bool LoadCnCells(std::string_view tsv);
  void LoadCnRemap(std::string_view tsv);
  int cn_cell_count() const { return static_cast<int>(cn_cells_.size()); }
  int cp932_size() const { return static_cast<int>(cp932_.size()); }

  std::string JpChar(int code) const;
  std::string CnChar(int code) const;
  std::string Char(int code, TextLang lang) const {
    return lang == TextLang::kJp ? JpChar(code) : CnChar(code);
  }
  int AtlasCell(int cn_cell) const;
  // Ruby as `base` or `base(reading)`; `\n` and `\k` -> '\n'.
  std::string ToPlain(const RichText& text, TextLang lang,
                      bool with_ruby = false) const;
  // Plain text plus the script's own `<R..|..>` furigana as UTF-16 spans.
  std::string ToPlainWithRuby(const RichText& text, TextLang lang,
                              std::vector<ScriptRuby>* ruby) const;

 private:
  std::map<int, std::string> cp932_;
  std::map<int, std::string> cn_cells_;
  std::map<int, int> cn_remap_;
};

// UTF-8 helpers.
std::string CodepointToUtf8(uint32_t cp);
// Number of UTF-16 code units of a UTF-8 string.
int Utf16Length(std::string_view utf8);

}  // namespace wa2

#endif  // WA2PORT_CORE_TEXT_H_
