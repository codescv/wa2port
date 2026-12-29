// Copyright 2026 Google LLC

#include "wa2_core/aipack.h"

#include <algorithm>
#include <cstring>
#include <map>
#include <utility>

#include "wa2_core/bytes.h"
#include "wa2_core/codec.h"

namespace wa2 {
namespace {

class In {
 public:
  In(const uint8_t* b, size_t n) : b_(b), n_(n) {}
  bool ok() const { return ok_; }
  int Byte() {
    if (p_ >= n_) {
      ok_ = false;
      return 0;
    }
    return b_[p_++];
  }
  int32_t Varint() {
    uint32_t r = 0;
    for (int shift = 0;; shift += 7) {
      if (shift > 28) {
        ok_ = false;
        return 0;
      }
      int x = Byte();
      if (!ok_) return 0;
      r |= static_cast<uint32_t>(x & 0x7F) << shift;
      if ((x & 0x80) == 0) break;
    }
    int32_t s;
    std::memcpy(&s, &r, sizeof(s));
    return s;
  }
  std::string Str() {
    int32_t n = Varint();
    if (!ok_ || n < 0 || static_cast<size_t>(n) > n_ - p_) {
      ok_ = false;
      return std::string();
    }
    std::string s(reinterpret_cast<const char*>(b_ + p_),
                  static_cast<size_t>(n));
    p_ += static_cast<size_t>(n);
    return s;
  }
  int64_t Long() {
    uint64_t v = 0;
    for (int k = 0; k < 8; ++k) v = (v << 8) | static_cast<uint64_t>(Byte());
    int64_t s;
    std::memcpy(&s, &v, sizeof(s));
    return s;
  }
  int32_t Int32() {
    uint32_t v = 0;
    for (int k = 0; k < 4; ++k) v = (v << 8) | static_cast<uint32_t>(Byte());
    int32_t s;
    std::memcpy(&s, &v, sizeof(s));
    return s;
  }
  size_t remaining() const { return n_ - p_; }

 private:
  const uint8_t* b_;
  size_t n_;
  size_t p_ = 0;
  bool ok_ = true;
};

class Out {
 public:
  void Varint(int32_t v) {
    uint32_t x = static_cast<uint32_t>(v);
    while (x & ~0x7Fu) {
      bytes.push_back(static_cast<uint8_t>((x & 0x7F) | 0x80));
      x >>= 7;
    }
    bytes.push_back(static_cast<uint8_t>(x));
  }
  void Str(const std::string& s) {
    Varint(static_cast<int32_t>(s.size()));
    bytes.insert(bytes.end(), s.begin(), s.end());
  }
  void Byte(int v) { bytes.push_back(static_cast<uint8_t>(v)); }
  void Long(int64_t v) {
    uint64_t u = static_cast<uint64_t>(v);
    for (int k = 7; k >= 0; --k)
      bytes.push_back(static_cast<uint8_t>(u >> (k * 8)));
  }
  void Int32(int32_t v) {
    uint32_t u = static_cast<uint32_t>(v);
    for (int k = 3; k >= 0; --k)
      bytes.push_back(static_cast<uint8_t>(u >> (k * 8)));
  }
  void U16(uint16_t v) {
    bytes.push_back(static_cast<uint8_t>(v >> 8));
    bytes.push_back(static_cast<uint8_t>(v));
  }
  std::vector<uint8_t> bytes;
};

SpanAlignment AlignOf(int c) {
  return c == 0   ? SpanAlignment::kExact
         : c == 1 ? SpanAlignment::kFuzzy
                  : SpanAlignment::kUnaligned;
}

int64_t BeLong(const uint8_t* p) {
  uint64_t u = LoadBE64(p);
  int64_t s;
  std::memcpy(&s, &u, sizeof(s));
  return s;
}

int32_t BeInt(const uint8_t* p) {
  uint32_t u = LoadBE32(p);
  int32_t s;
  std::memcpy(&s, &u, sizeof(s));
  return s;
}

// Big-endian cursor over the inflated index (java.io.DataInput).
class DataIn {
 public:
  DataIn(const std::vector<uint8_t>& b) : b_(b) {}
  bool ok() const { return ok_; }
  int32_t Int() {
    if (p_ + 4 > b_.size()) {
      ok_ = false;
      return 0;
    }
    int32_t v = BeInt(b_.data() + p_);
    p_ += 4;
    return v;
  }
  int64_t Long() {
    if (p_ + 8 > b_.size()) {
      ok_ = false;
      return 0;
    }
    int64_t v = BeLong(b_.data() + p_);
    p_ += 8;
    return v;
  }
  std::string Utf() {
    if (p_ + 2 > b_.size()) {
      ok_ = false;
      return std::string();
    }
    size_t n = (static_cast<size_t>(b_[p_]) << 8) | b_[p_ + 1];
    p_ += 2;
    if (p_ + n > b_.size()) {
      ok_ = false;
      return std::string();
    }
    std::string s(reinterpret_cast<const char*>(b_.data() + p_), n);
    p_ += n;
    return s;
  }

 private:
  const std::vector<uint8_t>& b_;
  size_t p_ = 0;
  bool ok_ = true;
};

bool IsStrippedSpace(uint32_t cp) {
  return cp == 0x20 || (cp >= 0x09 && cp <= 0x0D) ||
         (cp >= 0x1C && cp <= 0x1F) || cp == 0xA0 || cp == 0x1680 ||
         (cp >= 0x2000 && cp <= 0x200A) || cp == 0x2028 || cp == 0x2029 ||
         cp == 0x202F || cp == 0x205F || cp == 0x3000;
}

}  // namespace

const char* SpanAlignmentName(SpanAlignment a) {
  switch (a) {
    case SpanAlignment::kExact:
      return "EXACT";
    case SpanAlignment::kFuzzy:
      return "FUZZY";
    case SpanAlignment::kUnaligned:
      return "UNALIGNED";
  }
  return "UNALIGNED";
}

Json AiPackMeta::ToJson() const {
  Json j = Json::Object();
  j.Set("packVersion", Json::String(pack_version));
  j.Set("promptVersion", Json::String(prompt_version));
  j.Set("model", Json::String(model));
  j.Set("createdAt", Json::Int(created_at));
  j.Set("sceneCount", Json::Int(scene_count));
  j.Set("occurrenceCount", Json::Int(occurrence_count));
  j.Set("entryCount", Json::Int(entry_count));
  j.Set("formatVersion", Json::Int(format_version));
  j.Set("cleanRoom", Json::Bool(clean_room));
  if (!description.empty()) j.Set("description", Json::String(description));
  return j;
}

AiPackMeta AiPackMeta::FromJson(const Json& j) {
  AiPackMeta m;
  m.pack_version = j.Get("packVersion").AsString();
  m.prompt_version = j.Get("promptVersion").AsString();
  m.model = j.Get("model").AsString();
  m.created_at = j.Get("createdAt").AsInt();
  m.scene_count = static_cast<int>(j.Get("sceneCount").AsInt());
  m.occurrence_count = static_cast<int>(j.Get("occurrenceCount").AsInt());
  m.entry_count = static_cast<int>(j.Get("entryCount").AsInt());
  m.format_version = static_cast<int>(j.Get("formatVersion").AsInt(1));
  m.clean_room = j.Get("cleanRoom").AsBool(true);
  m.description = j.Get("description").AsString();
  return m;
}

bool PackEntry::SpansValidFor(int len) const {
  auto ok = [len](int s, int e) { return s >= 0 && s <= e && e <= len; };
  for (const auto& r : ruby) {
    if (!ok(r.start, r.end) || r.start == r.end) return false;
  }
  for (const auto& c : chunks) {
    if (!ok(c.start, c.end)) return false;
    for (const auto& v : c.vocab) {
      if (!ok(v.start, v.end)) return false;
    }
  }
  for (const auto& g : grammar) {
    for (int i : g.chunk_indices) {
      if (i < 0 || static_cast<size_t>(i) >= chunks.size()) return false;
    }
  }
  return true;
}

Json PackEntry::ToJson() const {
  auto opt = [](Json* o, const char* k, const std::string& v) {
    if (!v.empty()) o->Set(k, Json::String(v));
  };
  Json j = Json::Object();
  j.Set("sentenceLength", Json::Int(sentence_length));
  j.Set("translation", Json::String(translation));
  opt(&j, "literalTranslation", literal_translation);
  opt(&j, "officialTranslationNote", official_translation_note);
  j.Set("noteCnHash", Json::Int(note_cn_hash));
  opt(&j, "register", register_tag);
  opt(&j, "tone", tone);
  Json rb = Json::Array();
  for (const auto& r : ruby) {
    Json o = Json::Object();
    o.Set("start", Json::Int(r.start));
    o.Set("end", Json::Int(r.end));
    o.Set("reading", Json::String(r.reading));
    rb.Push(std::move(o));
  }
  j.Set("ruby", std::move(rb));
  Json ch = Json::Array();
  for (const auto& c : chunks) {
    Json o = Json::Object();
    o.Set("start", Json::Int(c.start));
    o.Set("end", Json::Int(c.end));
    o.Set("alignment", Json::String(SpanAlignmentName(c.alignment)));
    opt(&o, "unalignedSurface", c.unaligned_surface);
    o.Set("readingMode", Json::Int(c.reading_mode));
    opt(&o, "reading", c.reading);
    opt(&o, "textbookDiff", c.textbook_diff);
    if (c.spoken_evolution) {
      Json e = Json::Object();
      e.Set("kind", Json::String(c.spoken_evolution->kind));
      e.Set("derivation", Json::String(c.spoken_evolution->derivation));
      if (c.spoken_evolution->formality) {
        e.Set("formality", Json::Number(*c.spoken_evolution->formality));
      }
      o.Set("spokenEvolution", std::move(e));
    }
    o.Set("role", Json::String(c.role));
    o.Set("meaning", Json::String(c.meaning));
    opt(&o, "nuance", c.nuance);
    Json vs = Json::Array();
    for (const auto& v : c.vocab) {
      Json x = Json::Object();
      x.Set("start", Json::Int(v.start));
      x.Set("end", Json::Int(v.end));
      x.Set("alignment", Json::String(SpanAlignmentName(v.alignment)));
      opt(&x, "unalignedSurface", v.unaligned_surface);
      opt(&x, "lemma", v.lemma);
      x.Set("lemmaReading", Json::String(v.lemma_reading));
      x.Set("pos", Json::String(v.pos));
      x.Set("meaning", Json::String(v.meaning));
      opt(&x, "conjugation", v.conjugation);
      opt(&x, "jlpt", v.jlpt);
      opt(&x, "notes", v.notes);
      if (v.pitch_accent) x.Set("pitchAccent", Json::Int(*v.pitch_accent));
      vs.Push(std::move(x));
    }
    o.Set("vocab", std::move(vs));
    ch.Push(std::move(o));
  }
  j.Set("chunks", std::move(ch));
  Json gr = Json::Array();
  for (const auto& g : grammar) {
    Json o = Json::Object();
    o.Set("pattern", Json::String(g.pattern));
    Json idx = Json::Array();
    for (int i : g.chunk_indices) idx.Push(Json::Int(i));
    o.Set("chunkIndices", std::move(idx));
    o.Set("explanation", Json::String(g.explanation));
    opt(&o, "jlpt", g.jlpt);
    gr.Push(std::move(o));
  }
  j.Set("grammar", std::move(gr));
  return j;
}

bool DecodePackEntry(const uint8_t* data, size_t size, PackEntry* out,
                     std::string* error) {
  In i(data, size);
  PackEntry e;
  e.sentence_hash = i.Long();
  e.sentence_length = i.Varint();
  e.translation = i.Str();
  e.literal_translation = i.Str();
  e.official_translation_note = i.Str();
  e.note_cn_hash = i.Int32();
  e.register_tag = i.Str();
  e.tone = i.Str();
  int32_t nr = i.Varint();
  if (!i.ok() || nr < 0 || static_cast<size_t>(nr) > i.remaining()) {
    if (error) *error = "truncated entry";
    return false;
  }
  for (int32_t k = 0; k < nr && i.ok(); ++k) {
    PackRuby r;
    r.start = i.Varint();
    r.end = i.Varint();
    r.reading = i.Str();
    e.ruby.push_back(std::move(r));
  }
  int32_t nc = i.Varint();
  if (!i.ok() || nc < 0 || static_cast<size_t>(nc) > i.remaining()) {
    if (error) *error = "truncated entry";
    return false;
  }
  for (int32_t k = 0; k < nc && i.ok(); ++k) {
    PackChunk c;
    c.start = i.Varint();
    c.end = i.Varint();
    c.alignment = AlignOf(i.Byte());
    c.unaligned_surface = i.Str();
    c.reading_mode = i.Byte();
    c.reading = i.Str();
    c.textbook_diff = i.Str();
    if (i.Byte() == 1) {
      SpokenEvolution evo;
      evo.kind = i.Str();
      evo.derivation = i.Str();
      int32_t f = i.Varint();
      if (f != 0) evo.formality = static_cast<float>(f - 1) / 1000.f;
      c.spoken_evolution = std::move(evo);
    }
    c.role = i.Str();
    c.meaning = i.Str();
    c.nuance = i.Str();
    int32_t nv = i.Varint();
    if (!i.ok() || nv < 0 || static_cast<size_t>(nv) > i.remaining()) break;
    for (int32_t v = 0; v < nv && i.ok(); ++v) {
      PackVocab x;
      x.start = i.Varint();
      x.end = i.Varint();
      x.alignment = AlignOf(i.Byte());
      x.unaligned_surface = i.Str();
      x.lemma = i.Str();
      x.lemma_reading = i.Str();
      x.pos = i.Str();
      x.meaning = i.Str();
      x.conjugation = i.Str();
      x.jlpt = i.Str();
      int32_t pa = i.Varint();
      if (pa != 0) x.pitch_accent = pa - 1;
      x.notes = i.Str();
      c.vocab.push_back(std::move(x));
    }
    e.chunks.push_back(std::move(c));
  }
  int32_t ng = i.Varint();
  if (!i.ok() || ng < 0 || static_cast<size_t>(ng) > i.remaining() + 1) {
    if (error) *error = "truncated entry";
    return false;
  }
  for (int32_t k = 0; k < ng && i.ok(); ++k) {
    PackGrammar g;
    g.pattern = i.Str();
    int32_t ni = i.Varint();
    if (!i.ok() || ni < 0 || static_cast<size_t>(ni) > i.remaining()) break;
    for (int32_t q = 0; q < ni && i.ok(); ++q)
      g.chunk_indices.push_back(i.Varint());
    g.explanation = i.Str();
    g.jlpt = i.Str();
    e.grammar.push_back(std::move(g));
  }
  if (!i.ok()) {
    if (error) *error = "truncated entry";
    return false;
  }
  *out = std::move(e);
  return true;
}

std::vector<uint8_t> EncodePackEntry(const PackEntry& e) {
  Out o;
  o.Long(e.sentence_hash);
  o.Varint(e.sentence_length);
  o.Str(e.translation);
  o.Str(e.literal_translation);
  o.Str(e.official_translation_note);
  o.Int32(e.note_cn_hash);
  o.Str(e.register_tag);
  o.Str(e.tone);
  o.Varint(static_cast<int32_t>(e.ruby.size()));
  for (const auto& r : e.ruby) {
    o.Varint(r.start);
    o.Varint(r.end);
    o.Str(r.reading);
  }
  o.Varint(static_cast<int32_t>(e.chunks.size()));
  for (const auto& c : e.chunks) {
    o.Varint(c.start);
    o.Varint(c.end);
    o.Byte(static_cast<int>(c.alignment));
    o.Str(c.unaligned_surface);
    o.Byte(c.reading_mode);
    o.Str(c.reading);
    o.Str(c.textbook_diff);
    if (!c.spoken_evolution) {
      o.Byte(0);
    } else {
      o.Byte(1);
      o.Str(c.spoken_evolution->kind);
      o.Str(c.spoken_evolution->derivation);
      int32_t f = 0;
      if (c.spoken_evolution->formality) {
        f = static_cast<int32_t>(
                std::clamp(*c.spoken_evolution->formality, 0.f, 1.f) * 1000.f) +
            1;
      }
      o.Varint(f);
    }
    o.Str(c.role);
    o.Str(c.meaning);
    o.Str(c.nuance);
    o.Varint(static_cast<int32_t>(c.vocab.size()));
    for (const auto& v : c.vocab) {
      o.Varint(v.start);
      o.Varint(v.end);
      o.Byte(static_cast<int>(v.alignment));
      o.Str(v.unaligned_surface);
      o.Str(v.lemma);
      o.Str(v.lemma_reading);
      o.Str(v.pos);
      o.Str(v.meaning);
      o.Str(v.conjugation);
      o.Str(v.jlpt);
      o.Varint(v.pitch_accent ? std::max(*v.pitch_accent + 1, 0) : 0);
      o.Str(v.notes);
    }
  }
  o.Varint(static_cast<int32_t>(e.grammar.size()));
  for (const auto& g : e.grammar) {
    o.Str(g.pattern);
    o.Varint(static_cast<int32_t>(g.chunk_indices.size()));
    for (int i : g.chunk_indices) o.Varint(i);
    o.Str(g.explanation);
    o.Str(g.jlpt);
  }
  return o.bytes;
}

int64_t AiPackHash64(std::string_view utf8) {
  auto d = Sha256::Hash(utf8);
  return BeLong(d.data());
}

int32_t AiPackHash32(std::string_view utf8) {
  auto d = Sha256::Hash(utf8);
  int32_t v = BeInt(d.data());
  return v == 0 ? 1 : v;
}

int32_t AiPackNoteScopeHash(std::string_view cn) {
  std::string key;
  for (size_t i = 0; i < cn.size();) {
    unsigned char c = static_cast<unsigned char>(cn[i]);
    size_t len = c < 0x80 ? 1 : (c >> 5) == 6 ? 2 : (c >> 4) == 14 ? 3 : 4;
    if (i + len > cn.size()) len = cn.size() - i;
    uint32_t cp = c;
    if (len == 2)
      cp = ((c & 0x1F) << 6) | (cn[i + 1] & 0x3F);
    else if (len == 3)
      cp = ((c & 0x0F) << 12) | ((cn[i + 1] & 0x3F) << 6) | (cn[i + 2] & 0x3F);
    else if (len == 4)
      cp = ((c & 0x07) << 18) | ((cn[i + 1] & 0x3F) << 12) |
           ((cn[i + 2] & 0x3F) << 6) | (cn[i + 3] & 0x3F);
    if (!IsStrippedSpace(cp)) key.append(cn.substr(i, len));
    i += len;
  }
  return AiPackHash32(key);
}

// ---------------------------------------------------------------- reader

std::unique_ptr<OfflineAiPack> OfflineAiPack::OpenFile(const std::string& path,
                                                       std::string* error) {
  auto src = OpenFileSource(path);
  if (!src) {
    if (error) *error = "AIPACK_CANNOT_OPEN: " + path;
    return nullptr;
  }
  return Open(std::move(src), error);
}

std::unique_ptr<OfflineAiPack> OfflineAiPack::Open(
    std::unique_ptr<ByteSource> src, std::string* error) {
  auto fail = [&](const std::string& m) -> std::unique_ptr<OfflineAiPack> {
    if (error) *error = m;
    return nullptr;
  };
  if (!src || src->size() < 24) return fail("AIPACK_FILE_TOO_SMALL");
  uint8_t head[16];
  src->ReadAt(0, 16, head);
  if (std::memcmp(head, kMagic, 8) != 0) return fail("AIPACK_BAD_MAGIC");
  int32_t version = BeInt(head + 8);
  if (version != kFormatVersion) {
    return fail("AIPACK_UNSUPPORTED_VERSION: " + std::to_string(version));
  }
  int32_t meta_len = BeInt(head + 12);
  if (meta_len < 2 || meta_len > (1 << 20) ||
      16 + static_cast<uint64_t>(meta_len) > src->size()) {
    return fail("AIPACK_BAD_META_LENGTH");
  }
  std::string meta_text(static_cast<size_t>(meta_len), '\0');
  src->ReadAt(16, meta_text.size(),
              reinterpret_cast<uint8_t*>(meta_text.data()));
  Json meta_json;
  std::string jerr;
  if (!Json::Parse(meta_text, &meta_json, &jerr))
    return fail("AIPACK_BAD_META_JSON: " + jerr);
  std::unique_ptr<OfflineAiPack> pack(new OfflineAiPack());
  pack->meta_ = AiPackMeta::FromJson(meta_json);
  uint64_t idx_pos = 16 + static_cast<uint64_t>(meta_len);
  uint8_t lens[8];
  src->ReadAt(idx_pos, 8, lens);
  int32_t raw_len = BeInt(lens);
  int32_t comp_len = BeInt(lens + 4);
  if (raw_len < 4 || raw_len > (256 << 20) || comp_len < 1 ||
      comp_len > (256 << 20) ||
      idx_pos + 8 + static_cast<uint64_t>(comp_len) > src->size()) {
    return fail("AIPACK_BAD_INDEX");
  }
  std::vector<uint8_t> comp(static_cast<size_t>(comp_len));
  src->ReadAt(idx_pos + 8, comp.size(), comp.data());
  std::vector<uint8_t> raw;
  std::string ierr;
  if (!InflateZlib(comp.data(), comp.size(), static_cast<size_t>(raw_len), &raw,
                   &ierr)) {
    return fail("AIPACK_BAD_INDEX_INFLATE: " + ierr);
  }
  DataIn d(raw);
  int32_t scene_count = d.Int();
  if (!d.ok() || scene_count < 0 || scene_count > 100000)
    return fail("bad scene count");
  for (int32_t s = 0; s < scene_count; ++s) {
    pack->scene_names_.push_back(d.Utf());
    int32_t n = d.Int();
    if (!d.ok() || n < 0 || static_cast<size_t>(n) * 8 > raw.size())
      return fail("bad token count");
    std::vector<int32_t> toks(static_cast<size_t>(n)),
        ents(static_cast<size_t>(n));
    for (auto& t : toks) t = d.Int();
    for (auto& e : ents) e = d.Int();
    pack->scene_tokens_.push_back(std::move(toks));
    pack->scene_entries_.push_back(std::move(ents));
  }
  int32_t hc = d.Int();
  if (!d.ok() || hc < 0 || static_cast<size_t>(hc) * 12 > raw.size())
    return fail("bad hash count");
  pack->hashes_.resize(static_cast<size_t>(hc));
  pack->hash_entries_.resize(static_cast<size_t>(hc));
  for (auto& h : pack->hashes_) h = d.Long();
  for (auto& e : pack->hash_entries_) e = d.Int();
  int32_t bc = d.Int();
  int32_t per = d.Int();
  if (!d.ok() || bc < 0 || bc > 1000000 || per < 1 || per > 4096)
    return fail("bad block table");
  uint64_t data_base = idx_pos + 8 + static_cast<uint64_t>(comp_len);
  for (int32_t b = 0; b < bc; ++b) {
    int64_t off = d.Long();
    int32_t cl = d.Int();
    int32_t rl = d.Int();
    const uint64_t file_size = src->size();
    if (!d.ok() || off < 0 || cl < 0 || rl < 0 || rl > kMaxBlockRaw ||
        static_cast<uint64_t>(off) > file_size || data_base > file_size ||
        static_cast<uint64_t>(cl) > file_size ||
        data_base + static_cast<uint64_t>(off) >
            file_size - static_cast<uint64_t>(cl)) {
      return fail("AIPACK_BLOCK_OUT_OF_FILE: block " + std::to_string(b) +
                  " out of file");
    }
    pack->block_offset_.push_back(data_base + static_cast<uint64_t>(off));
    pack->block_comp_.push_back(static_cast<uint32_t>(cl));
    pack->block_raw_.push_back(static_cast<uint32_t>(rl));
  }
  pack->entries_per_block_ = per;
  if (static_cast<int64_t>(hc) > static_cast<int64_t>(bc) * per) {
    return fail("entry count exceeds blocks");
  }
  pack->entry_hash_.assign(static_cast<size_t>(hc), 0);
  for (int32_t k = 0; k < hc; ++k) {
    int32_t e = pack->hash_entries_[k];
    if (e < 0 || e >= hc) return fail("bad hash entry");
    if (k > 0 && !(pack->hashes_[k] > pack->hashes_[k - 1]))
      return fail("hash index not sorted");
    pack->entry_hash_[e] = pack->hashes_[k];
  }
  for (size_t s = 1; s < pack->scene_names_.size(); ++s) {
    if (!(pack->scene_names_[s] > pack->scene_names_[s - 1]))
      return fail("scene index not sorted");
  }
  for (size_t s = 0; s < pack->scene_tokens_.size(); ++s) {
    const auto& t = pack->scene_tokens_[s];
    for (size_t j = 1; j < t.size(); ++j) {
      if (!(t[j] > t[j - 1])) return fail("token index not sorted");
    }
    for (int32_t e : pack->scene_entries_[s]) {
      if (e < 0 || e >= hc) return fail("bad token entry");
    }
  }
  pack->src_ = std::move(src);
  return pack;
}

int OfflineAiPack::occurrence_count() const {
  size_t n = 0;
  for (const auto& t : scene_tokens_) n += t.size();
  return static_cast<int>(n);
}

std::string OfflineAiPack::model_label() const {
  return std::string(kModelPrefix) + meta_.pack_version + "/" + meta_.model;
}

AiPackStats OfflineAiPack::stats() const {
  AiPackStats s;
  s.pack_version = meta_.pack_version;
  s.scene_count = static_cast<int>(scene_names_.size());
  s.occurrence_count = occurrence_count();
  s.entry_count = entry_count();
  s.file_bytes = src_ ? src_->size() : 0;
  s.model = meta_.model;
  s.created_at = meta_.created_at;
  return s;
}

int OfflineAiPack::EntryIndexFor(std::string_view scene, int token,
                                 std::string_view sentence) const {
  if (sentence.empty()) return -1;
  int64_t h = AiPackHash64(sentence);
  if (!scene.empty()) {
    std::string upper(scene);
    for (char& c : upper) {
      if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
    }
    auto it = std::lower_bound(scene_names_.begin(), scene_names_.end(), upper);
    if (it != scene_names_.end() && *it == upper) {
      size_t si = static_cast<size_t>(it - scene_names_.begin());
      const auto& toks = scene_tokens_[si];
      auto jt = std::lower_bound(toks.begin(), toks.end(), token);
      if (jt != toks.end() && *jt == token) {
        int32_t e = scene_entries_[si][static_cast<size_t>(jt - toks.begin())];
        if (entry_hash_[static_cast<size_t>(e)] == h) return e;
      }
    }
  }
  auto kt = std::lower_bound(hashes_.begin(), hashes_.end(), h);
  if (kt != hashes_.end() && *kt == h) {
    return hash_entries_[static_cast<size_t>(kt - hashes_.begin())];
  }
  return -1;
}

std::shared_ptr<const OfflineAiPack::DecodedBlock> OfflineAiPack::Block(
    int bi) const {
  {
    std::lock_guard<std::mutex> lock(mu_);
    for (auto it = cache_.begin(); it != cache_.end(); ++it) {
      if (it->first == bi) {
        cache_.splice(cache_.begin(), cache_, it);
        return cache_.front().second;
      }
    }
  }
  if (bi < 0 || static_cast<size_t>(bi) >= block_offset_.size()) return nullptr;
  std::vector<uint8_t> comp(block_comp_[bi]);
  if (!comp.empty()) src_->ReadAt(block_offset_[bi], comp.size(), comp.data());
  auto block = std::make_shared<DecodedBlock>();
  if (!InflateZlib(comp.data(), comp.size(), block_raw_[bi], &block->raw,
                   nullptr)) {
    return nullptr;
  }
  In in(block->raw.data(), block->raw.size());
  int32_t n = in.Varint();
  if (!in.ok() || n < 0 || static_cast<size_t>(n) > block->raw.size())
    return nullptr;
  for (int32_t j = 0; j < n; ++j) {
    int32_t len = in.Varint();
    if (!in.ok() || len < 0) return nullptr;
    block->lengths.push_back(static_cast<size_t>(len));
  }
  size_t off = block->raw.size() - in.remaining();
  for (size_t len : block->lengths) {
    if (len > block->raw.size() - off) return nullptr;  // no wrap / overrun
    block->offsets.push_back(off);
    off += len;
  }
  std::lock_guard<std::mutex> lock(mu_);
  cache_.emplace_front(bi, block);
  while (cache_.size() > static_cast<size_t>(kBlockCache)) cache_.pop_back();
  return block;
}

bool OfflineAiPack::Entry(int index, PackEntry* out) const {
  if (index < 0 || static_cast<size_t>(index) >= entry_hash_.size())
    return false;
  int bi = index / entries_per_block_;
  auto block = Block(bi);
  if (!block) return false;
  size_t k = static_cast<size_t>(index - bi * entries_per_block_);
  if (k >= block->offsets.size()) return false;
  return DecodePackEntry(block->raw.data() + block->offsets[k],
                         block->lengths[k], out, nullptr);
}

bool OfflineAiPack::Lookup(std::string_view scene, int token,
                           std::string_view sentence, PackEntry* out) const {
  int idx = EntryIndexFor(scene, token, sentence);
  if (idx < 0) return false;
  PackEntry e;
  if (!Entry(idx, &e)) return false;
  int len = Utf16Length(sentence);
  if (e.sentence_length != len || e.sentence_hash != AiPackHash64(sentence))
    return false;
  if (!e.SpansValidFor(len)) return false;
  *out = std::move(e);
  return true;
}

// ---------------------------------------------------------------- writer

bool WriteAiPack(const AiPackMeta& meta, const std::vector<PackEntry>& entries,
                 const std::vector<AiPackTokenRef>& tokens,
                 std::vector<uint8_t>* out, std::string* error) {
  std::vector<std::pair<int64_t, int>> hashes;
  for (size_t i = 0; i < entries.size(); ++i) {
    hashes.emplace_back(entries[i].sentence_hash, static_cast<int>(i));
  }
  std::sort(hashes.begin(), hashes.end());
  for (size_t k = 1; k < hashes.size(); ++k) {
    if (hashes[k].first == hashes[k - 1].first) {
      if (error) *error = "duplicate sentence hash";
      return false;
    }
  }
  std::map<std::string, std::vector<std::pair<int, int>>> by_scene;
  for (const auto& t : tokens) {
    if (t.entry < 0 || static_cast<size_t>(t.entry) >= entries.size()) {
      if (error) *error = "token -> bad entry";
      return false;
    }
    std::string upper = t.scene;
    for (char& c : upper) {
      if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
    }
    by_scene[upper].emplace_back(t.token, t.entry);
  }
  std::vector<std::pair<std::vector<uint8_t>, uint32_t>> blocks;
  for (size_t k = 0; k < entries.size();
       k += static_cast<size_t>(OfflineAiPack::kEntriesPerBlock)) {
    size_t end =
        std::min(entries.size(),
                 k + static_cast<size_t>(OfflineAiPack::kEntriesPerBlock));
    std::vector<std::vector<uint8_t>> enc;
    for (size_t i = k; i < end; ++i) enc.push_back(EncodePackEntry(entries[i]));
    Out raw;
    raw.Varint(static_cast<int32_t>(enc.size()));
    for (const auto& e : enc) raw.Varint(static_cast<int32_t>(e.size()));
    for (const auto& e : enc)
      raw.bytes.insert(raw.bytes.end(), e.begin(), e.end());
    blocks.emplace_back(ZlibCompressFixed(raw.bytes.data(), raw.bytes.size()),
                        static_cast<uint32_t>(raw.bytes.size()));
  }
  Out idx;
  idx.Int32(static_cast<int32_t>(by_scene.size()));
  for (auto& [scene, rows] : by_scene) {
    std::sort(rows.begin(), rows.end());
    for (size_t j = 1; j < rows.size(); ++j) {
      if (rows[j].first == rows[j - 1].first) {
        if (error) *error = "duplicate token";
        return false;
      }
    }
    idx.U16(static_cast<uint16_t>(scene.size()));
    idx.bytes.insert(idx.bytes.end(), scene.begin(), scene.end());
    idx.Int32(static_cast<int32_t>(rows.size()));
    for (const auto& r : rows) idx.Int32(r.first);
    for (const auto& r : rows) idx.Int32(r.second);
  }
  idx.Int32(static_cast<int32_t>(hashes.size()));
  for (const auto& h : hashes) idx.Long(h.first);
  for (const auto& h : hashes) idx.Int32(h.second);
  idx.Int32(static_cast<int32_t>(blocks.size()));
  idx.Int32(OfflineAiPack::kEntriesPerBlock);
  int64_t off = 0;
  for (const auto& [comp, raw_len] : blocks) {
    idx.Long(off);
    idx.Int32(static_cast<int32_t>(comp.size()));
    idx.Int32(static_cast<int32_t>(raw_len));
    off += static_cast<int64_t>(comp.size());
  }
  std::vector<uint8_t> comp_index =
      ZlibCompressFixed(idx.bytes.data(), idx.bytes.size());
  std::string meta_text = meta.ToJson().Dump();
  Out file;
  file.bytes.insert(file.bytes.end(), OfflineAiPack::kMagic,
                    OfflineAiPack::kMagic + 8);
  file.Int32(OfflineAiPack::kFormatVersion);
  file.Int32(static_cast<int32_t>(meta_text.size()));
  file.bytes.insert(file.bytes.end(), meta_text.begin(), meta_text.end());
  file.Int32(static_cast<int32_t>(idx.bytes.size()));
  file.Int32(static_cast<int32_t>(comp_index.size()));
  file.bytes.insert(file.bytes.end(), comp_index.begin(), comp_index.end());
  for (const auto& [comp, raw_len] : blocks) {
    file.bytes.insert(file.bytes.end(), comp.begin(), comp.end());
  }
  *out = std::move(file.bytes);
  return true;
}

// ---------------------------------------------------------------- sentence

std::string JpSentenceFromRich(const RichText& rich, const TextDecoder& decoder,
                               std::vector<ScriptRuby>* ruby) {
  std::string s;
  int u16 = 0;
  for (const TextItem& it : rich.items) {
    if (it.kind == TextItem::Kind::kRun) {
      for (int c : it.codes) {
        std::string ch = decoder.JpChar(c);
        u16 += Utf16Length(ch);
        s += ch;
      }
    } else if (it.kind == TextItem::Kind::kRuby) {
      int from = u16;
      for (int c : it.codes) {
        std::string ch = decoder.JpChar(c);
        u16 += Utf16Length(ch);
        s += ch;
      }
      std::string reading;
      for (int c : it.reading) reading += decoder.JpChar(c);
      size_t b = reading.find_first_not_of(" \t\r\n");
      size_t e = reading.find_last_not_of(" \t\r\n");
      reading =
          b == std::string::npos ? std::string() : reading.substr(b, e - b + 1);
      if (ruby != nullptr && u16 > from && !reading.empty()) {
        ruby->push_back(ScriptRuby{from, u16, reading});
      }
    }
  }
  return s;
}

std::string OfficialCnFromRich(const RichText& rich,
                               const TextDecoder& decoder) {
  std::string plain = decoder.ToPlain(rich, TextLang::kCn);
  std::string out;
  for (char c : plain) {
    char x = c == '\n' ? ' ' : c;
    if (x == ' ' && !out.empty() && out.back() == ' ') continue;
    out.push_back(x);
  }
  size_t b = out.find_first_not_of(' ');
  size_t e = out.find_last_not_of(' ');
  return b == std::string::npos ? std::string() : out.substr(b, e - b + 1);
}

}  // namespace wa2
