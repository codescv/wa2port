// Copyright 2026 Google LLC

#include "wa2_core/text.h"

#include <array>
#include <cstdlib>
#include <utility>

namespace wa2 {
namespace fontmap {
namespace {

// Range table B (inclusive lo, hi), cells assigned consecutively.
constexpr int kRanges[] = {
    0x0020, 0x007D, 0xFFB1, 0xFFDD, 0x8140, 0x81AC, 0x81B8, 0x81BF, 0x81C8,
    0x81CE, 0x81DA, 0x81FC, 0x824F, 0x8258, 0x8260, 0x8279, 0x8281, 0x829A,
    0x829F, 0x82F1, 0x8340, 0x8396, 0x839F, 0x83B6, 0x83BF, 0x83D6, 0x8440,
    0x8460, 0x8470, 0x8491, 0x849F, 0x84BE, 0x8740, 0x875D, 0x875F, 0x8775,
    0x877E, 0x878F, 0x889F, 0x88FC, 0x8940, 0x89FC, 0x8A40, 0x8AFC, 0x8B40,
    0x8BFC, 0x8C40, 0x8CFC, 0x8D40, 0x8DFC, 0x8E40, 0x8EFC, 0x8F40, 0x8FFC,
    0x9040, 0x90FC, 0x9140, 0x91FC, 0x9240, 0x92FC, 0x9340, 0x93FC, 0x9440,
    0x94FC, 0x9540, 0x95FC, 0x9640, 0x96FC, 0x9740, 0x97FC, 0x9840, 0x9872,
    0x989F, 0x98FC, 0x9940, 0x99FC, 0x9A40, 0x9AFC, 0x9B40, 0x9BFC, 0x9C40,
    0x9CFC, 0x9D40, 0x9DFC, 0x9E40, 0x9EFC, 0x9F40, 0x9FFC, 0xE040, 0xE0FC,
    0xE140, 0xE1FC, 0xE240, 0xE2FC, 0xE340, 0xE3FC, 0xE440, 0xE4FC, 0xE540,
    0xE5FC, 0xE640, 0xE6FC, 0xE740, 0xE7FC, 0xE840, 0xE8FC, 0xE940, 0xE9FC,
    0xEA40, 0xEAA4, 0xF040, 0xF0C0, 0xFA40, 0xFAFC, 0xFB40, 0xFBFC, 0xFC40,
    0xFC4B,
};
constexpr int kRangeCount = sizeof(kRanges) / sizeof(kRanges[0]) / 2;

struct Tables {
  std::array<int, kRangeCount> start{};
  std::array<int, kCells> cell_to_code{};
  int mapped = 0;
  Tables() {
    cell_to_code.fill(-1);
    int acc = 0;
    for (int k = 0; k < kRangeCount; ++k) {
      start[k] = acc;
      int lo = kRanges[2 * k], hi = kRanges[2 * k + 1];
      for (int c = lo; c <= hi; ++c) {
        if (acc + (c - lo) < kCells) cell_to_code[acc + (c - lo)] = c;
      }
      acc += hi - lo + 1;
    }
    mapped = acc;
  }
};

const Tables& T() {
  static const Tables* t = new Tables();
  return *t;
}

}  // namespace

bool IsLeadByte(int b) {
  return (b >= 0x81 && b <= 0x9F) || (b >= 0xE0 && b <= 0xFC);
}

int Code16(int code) {
  return (code >= 0x80 && code <= 0xFF) ? (0xFF00 | code) : code;
}

int CellOf(int code) {
  int c = Code16(code);
  const Tables& t = T();
  for (int k = 0; k < kRangeCount; ++k) {
    int lo = kRanges[2 * k], hi = kRanges[2 * k + 1];
    if (c >= lo && c <= hi) return t.start[k] + (c - lo);
  }
  return -1;
}

int CodeOf(int cell) {
  if (cell < 0 || cell >= kCells) return -1;
  int c = T().cell_to_code[cell];
  return (c >= 0xFF00 && c <= 0xFFFF) ? (c & 0xFF) : c;
}

int MappedCells() { return T().mapped; }
int CellX(int cell, int cell_size) { return (cell % kCellsPerRow) * cell_size; }
int CellY(int cell, int cell_size) { return (cell / kCellsPerRow) * cell_size; }

}  // namespace fontmap

std::vector<int> RichText::BaseCodes() const {
  std::vector<int> out;
  for (const TextItem& it : items) {
    if (it.kind == TextItem::Kind::kRun || it.kind == TextItem::Kind::kRuby) {
      out.insert(out.end(), it.codes.begin(), it.codes.end());
    }
  }
  return out;
}

namespace {

class Parser {
 public:
  Parser(const uint8_t* b, size_t n) : b_(b), n_(n) {}

  std::vector<TextItem> ParseUntil(bool closer, int size, char style,
                                   int depth) {
    std::vector<TextItem> out;
    std::vector<int> run;
    auto flush = [&] {
      if (!run.empty()) {
        TextItem t;
        t.kind = TextItem::Kind::kRun;
        t.codes = std::move(run);
        t.size = size;
        t.style = style;
        out.push_back(std::move(t));
        run.clear();
      }
    };
    while (i_ < n_) {
      int c = b_[i_];
      if (closer && c == '>') {
        ++i_;
        flush();
        return out;
      }
      if (c == '\\') {
        size_t j = i_;
        while (j < n_ && b_[j] == '\\') ++j;
        int next = j < n_ ? b_[j] : 0;
        if (next == 'n' || next == 'k') {
          flush();
          TextItem t;
          t.kind = next == 'n' ? TextItem::Kind::kNewLine
                               : TextItem::Kind::kPageBreak;
          out.push_back(std::move(t));
          i_ = j + 1;
        } else {
          run.push_back(c);
          ++i_;
        }
        continue;
      }
      if (c == '<' && i_ + 1 < n_) {
        char tag = static_cast<char>(b_[i_ + 1]);
        if (tag == 'R') {
          flush();
          i_ += 2;
          TextItem t;
          t.kind = TextItem::Kind::kRuby;
          t.size = size;
          while (i_ < n_ && b_[i_] != '|' && b_[i_] != '>') {
            t.codes.push_back(ReadCode());
          }
          if (i_ < n_ && b_[i_] == '|') {
            ++i_;
            while (i_ < n_ && b_[i_] != '>') t.reading.push_back(ReadCode());
          }
          if (i_ < n_) ++i_;
          out.push_back(std::move(t));
          continue;
        }
        if (tag == 'W' || tag == 'w') {
          flush();
          i_ += 2;
          TextItem t;
          t.kind = TextItem::Kind::kWait;
          t.wait = ReadNumber();
          t.wait_lower = tag == 'w';
          if (i_ < n_ && b_[i_] == '>') ++i_;
          out.push_back(std::move(t));
          continue;
        }
        if ((tag == 'F' || tag == 'S') && depth < 32) {
          flush();
          i_ += 2;
          int v = ReadNumber();
          auto inner = ParseUntil(true, tag == 'F' ? v : size,
                                  tag == 'S' ? 'S' : style, depth + 1);
          for (auto& it : inner) out.push_back(std::move(it));
          continue;
        }
        run.push_back(ReadCode());
        continue;
      }
      run.push_back(ReadCode());
    }
    flush();
    return out;
  }

 private:
  int ReadCode() {
    int c = b_[i_];
    if (fontmap::IsLeadByte(c) && i_ + 1 < n_) {
      int t = b_[i_ + 1];
      i_ += 2;
      return (c << 8) | t;
    }
    ++i_;
    return c;
  }
  int ReadNumber() {
    int v = 0;
    bool any = false, neg = false;
    if (i_ < n_ && b_[i_] == '-') {
      neg = true;
      ++i_;
    }
    while (i_ < n_ && b_[i_] >= '0' && b_[i_] <= '9') {
      if (v < 100000000) v = v * 10 + (b_[i_] - '0');
      ++i_;
      any = true;
    }
    return !any ? 0 : (neg ? -v : v);
  }

  const uint8_t* b_;
  size_t n_;
  size_t i_ = 0;
};

}  // namespace

RichText ParseScenarioText(const uint8_t* bytes, size_t size) {
  Parser p(bytes, size);
  RichText r;
  r.items = p.ParseUntil(false, 0, ' ', 0);
  return r;
}

std::string CodepointToUtf8(uint32_t cp) {
  std::string s;
  if (cp < 0x80) {
    s.push_back(static_cast<char>(cp));
  } else if (cp < 0x800) {
    s.push_back(static_cast<char>(0xC0 | (cp >> 6)));
    s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp < 0x10000) {
    s.push_back(static_cast<char>(0xE0 | (cp >> 12)));
    s.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else {
    s.push_back(static_cast<char>(0xF0 | (cp >> 18)));
    s.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
    s.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    s.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  }
  return s;
}

int Utf16Length(std::string_view s) {
  int n = 0;
  for (size_t i = 0; i < s.size();) {
    unsigned char c = static_cast<unsigned char>(s[i]);
    if (c < 0x80) {
      i += 1;
      n += 1;
    } else if ((c >> 5) == 0x6) {
      i += 2;
      n += 1;
    } else if ((c >> 4) == 0xE) {
      i += 3;
      n += 1;
    } else {
      i += 4;
      n += 2;
    }
  }
  return n;
}

TextDecoder::TextDecoder() {
  // CP932 vs JIS differences pinned explicitly.
  cp932_[0x8160] = "\xEF\xBD\x9E";  // U+FF5E
  cp932_[0x8161] = "\xE2\x88\xA5";  // U+2225
  cp932_[0x817C] = "\xEF\xBC\x8D";  // U+FF0D
  cp932_[0x8191] = "\xEF\xBF\xA0";  // U+FFE0
  cp932_[0x8192] = "\xEF\xBF\xA1";  // U+FFE1
  cp932_[0x81CA] = "\xEF\xBF\xA2";  // U+FFE2
}

void TextDecoder::SetCp932Table(std::map<int, std::string> table) {
  auto fixups = cp932_;
  cp932_ = std::move(table);
  for (auto& [k, v] : fixups) cp932_[k] = v;
}

bool TextDecoder::LoadCnCells(std::string_view tsv) {
  size_t pos = 0;
  while (pos < tsv.size()) {
    size_t eol = tsv.find('\n', pos);
    if (eol == std::string_view::npos) eol = tsv.size();
    std::string_view line = tsv.substr(pos, eol - pos);
    pos = eol + 1;
    if (line.empty() || line[0] == '#') continue;
    size_t tab = line.find('\t');
    if (tab == std::string_view::npos) continue;
    std::string cell_s(line.substr(0, tab));
    std::string_view rest = line.substr(tab + 1);
    size_t tab2 = rest.find('\t');
    std::string cp_s(rest.substr(0, tab2));
    if (cp_s.size() > 2 && (cp_s[0] == 'U' || cp_s[0] == 'u') &&
        cp_s[1] == '+') {
      cp_s = cp_s.substr(2);
    }
    char* end1 = nullptr;
    char* end2 = nullptr;
    long cell = std::strtol(cell_s.c_str(), &end1, 10);
    unsigned long cp = std::strtoul(cp_s.c_str(), &end2, 16);
    if (end1 == cell_s.c_str() || end2 == cp_s.c_str()) continue;
    if (cell < 0 || cell >= fontmap::kCells || cp > 0x10FFFF) continue;
    cn_cells_[static_cast<int>(cell)] =
        CodepointToUtf8(static_cast<uint32_t>(cp));
  }
  return !cn_cells_.empty();
}

void TextDecoder::LoadCnRemap(std::string_view tsv) {
  size_t pos = 0;
  while (pos < tsv.size()) {
    size_t eol = tsv.find('\n', pos);
    if (eol == std::string_view::npos) eol = tsv.size();
    std::string line(tsv.substr(pos, eol - pos));
    pos = eol + 1;
    if (line.empty() || line[0] == '#') continue;
    char* end = nullptr;
    long a = std::strtol(line.c_str(), &end, 10);
    if (end == line.c_str()) continue;
    char* end2 = nullptr;
    long b = std::strtol(end, &end2, 10);
    if (end2 == end) continue;
    cn_remap_[static_cast<int>(a)] = static_cast<int>(b);
  }
}

std::string TextDecoder::JpChar(int code) const {
  auto it = cp932_.find(code);
  if (it != cp932_.end()) return it->second;
  if (code < 0x20) return std::string();
  if (code <= 0x7E) return std::string(1, static_cast<char>(code));
  if (code >= 0xA1 && code <= 0xDF) {
    return CodepointToUtf8(0xFF61 + (code - 0xA1));  // half-width katakana
  }
  if (code > 0xFF && (code & 0xFF) == 0x7F) return "\xE3\x83\xBB";  // ・
  return "\xE3\x80\x93";                                            // 〓
}

std::string TextDecoder::CnChar(int code) const {
  int cell = fontmap::CellOf(code);
  if (cell >= 0) {
    auto it = cn_cells_.find(cell);
    if (it != cn_cells_.end()) return it->second;
  }
  return JpChar(code);
}

int TextDecoder::AtlasCell(int cn_cell) const {
  auto it = cn_remap_.find(cn_cell);
  return it == cn_remap_.end() ? cn_cell : it->second;
}

std::string TextDecoder::ToPlain(const RichText& text, TextLang lang,
                                 bool with_ruby) const {
  std::string s;
  for (const TextItem& it : text.items) {
    switch (it.kind) {
      case TextItem::Kind::kRun:
        for (int c : it.codes) s += Char(c, lang);
        break;
      case TextItem::Kind::kRuby:
        for (int c : it.codes) s += Char(c, lang);
        if (with_ruby && !it.reading.empty()) {
          s += '(';
          for (int c : it.reading) s += Char(c, lang);
          s += ')';
        }
        break;
      case TextItem::Kind::kNewLine:
      case TextItem::Kind::kPageBreak:
        s += '\n';
        break;
      case TextItem::Kind::kWait:
        break;
    }
  }
  return s;
}

std::string TextDecoder::ToPlainWithRuby(const RichText& text, TextLang lang,
                                         std::vector<ScriptRuby>* ruby) const {
  std::string s;
  int u16 = 0;
  for (const TextItem& it : text.items) {
    switch (it.kind) {
      case TextItem::Kind::kRun:
        for (int c : it.codes) {
          std::string ch = Char(c, lang);
          u16 += Utf16Length(ch);
          s += ch;
        }
        break;
      case TextItem::Kind::kRuby: {
        int start = u16;
        for (int c : it.codes) {
          std::string ch = Char(c, lang);
          u16 += Utf16Length(ch);
          s += ch;
        }
        if (ruby != nullptr && !it.reading.empty() && u16 > start) {
          ScriptRuby r;
          r.start = start;
          r.end = u16;
          for (int c : it.reading) r.reading += Char(c, lang);
          ruby->push_back(std::move(r));
        }
        break;
      }
      case TextItem::Kind::kNewLine:
      case TextItem::Kind::kPageBreak:
        s += '\n';
        u16 += 1;
        break;
      case TextItem::Kind::kWait:
        break;
    }
  }
  return s;
}

}  // namespace wa2
